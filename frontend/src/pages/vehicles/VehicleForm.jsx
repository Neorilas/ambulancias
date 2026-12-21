import React, { useState } from 'react';
import Modal from '../../components/common/Modal.jsx';
import ConfirmDialog from '../../components/common/ConfirmDialog.jsx';
import { vehiclesService } from '../../services/vehicles.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { toInputDate, sumarMeses, diasHasta, formatDiaCalendario }
  from '../../utils/dateUtils.js';
import { esMatricula, normalizarMatricula, MENSAJE_FORMATO } from '../../utils/matricula.js';
import { parseKm, formatKm } from '../../utils/kmUtils.js';
import { MANTENIMIENTO_INTERVALO_KM } from '../../utils/constants.js';

/**
 * Calcula la próxima fecha de ITV según normativa:
 * - Menos de 5 años desde matriculación: revisión anual
 * - 5 o más años: revisión semestral (cada 6 meses)
 */
// Las caducidades son fechas SIN hora: se trabaja con 'yyyy-MM-dd' y aritmética
// de calendario, nunca convirtiendo de zona. Así un dispositivo al oeste de UTC
// no muestra el día anterior. Ver el contrato en utils/dateUtils.js.
function calcProximaITV(fechaMatriculacion, fechaUltimaITV) {
  if (!fechaUltimaITV) return null;

  let mesesIntervalo = 12;
  if (fechaMatriculacion) {
    const diasDeVida = -diasHasta(fechaMatriculacion);
    if (diasDeVida / 365.25 >= 5) mesesIntervalo = 6;
  }

  return sumarMeses(fechaUltimaITV, mesesIntervalo);
}

function calcProximaITS(fechaUltimaITS) {
  if (!fechaUltimaITS) return null;
  return sumarMeses(fechaUltimaITS, 12);
}

/**
 * Umbral de aviso genérico (por defecto 30 días). La tarjeta de
 * transporte usa 60 días (2 meses) según requisito funcional.
 */
function RevisionBadge({ label, proxima, umbralAviso = 30 }) {
  if (!proxima) return null;
  const diasRestantes = diasHasta(proxima);
  if (diasRestantes === null) return null;
  const vencida  = diasRestantes < 0;
  const proximo  = diasRestantes >= 0 && diasRestantes <= umbralAviso;

  // El estado lo lleva el color, no un icono
  let cls = 'text-ok-600 bg-ok-50 border-ok-200';
  if (vencida) cls = 'text-bad-600 bg-bad-50 border-bad-200';
  if (proximo) cls = 'text-warn-600 bg-warn-50 border-warn-200';

  return (
    <div className={`text-xs border rounded px-2 py-1 ${cls}`}>
      <span className="font-semibold">{label}:</span>{' '}
      {vencida
        ? `Vencida hace ${Math.abs(diasRestantes)} días`
        : `Vence en ${diasRestantes} días (${formatDiaCalendario(proxima)})`}
    </div>
  );
}

export default function VehicleForm({ vehicle, onSaved, onClose }) {
  const isEdit = !!vehicle;
  const { notify } = useNotification();

  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});
  // Payload pendiente de un «sí» del aviso de bajar el kilometraje; null =
  // no hay ningún aviso abierto.
  const [confirmKmPayload, setConfirmKmPayload] = useState(null);
  const [form,   setForm]   = useState({
    matricula:             vehicle?.matricula             || '',
    alias:                 vehicle?.alias                 || '',
    revision_material:     vehicle ? !!Number(vehicle.revision_material ?? 1) : true,
    kilometros_actuales:   vehicle?.kilometros_actuales   ?? '',
    fecha_matriculacion:   toInputDate(vehicle?.fecha_matriculacion),
    fecha_itv:                toInputDate(vehicle?.fecha_itv),
    fecha_its:                toInputDate(vehicle?.fecha_its),
    fecha_tarjeta_transporte: toInputDate(vehicle?.fecha_tarjeta_transporte),
    fecha_ultima_revision:    toInputDate(vehicle?.fecha_ultima_revision),
    fecha_ultimo_servicio: toInputDate(vehicle?.fecha_ultimo_servicio),
    km_proximo_mantenimiento: vehicle?.km_proximo_mantenimiento ?? '',
  });

  const set = (field) => (e) => {
    setForm(f => ({ ...f, [field]: e.target.value }));
    setErrors(er => ({ ...er, [field]: '' }));
  };

  const validate = () => {
    const e = {};
    if (!form.alias.trim())                e.alias     = 'Nombre requerido';
    if (!form.matricula.trim())            e.matricula = 'Matrícula requerida';
    else if (!esMatricula(form.matricula)) e.matricula = MENSAJE_FORMATO;
    if (String(form.km_proximo_mantenimiento).trim() !== '' && !parseKm(form.km_proximo_mantenimiento)) {
      e.km_proximo_mantenimiento = 'Km no válidos';
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const guardar = async (payload) => {
    setSaving(true);
    try {
      if (isEdit) await vehiclesService.update(vehicle.id, payload);
      else        await vehiclesService.create(payload);

      notify.success(isEdit ? 'Vehículo actualizado' : 'Vehículo creado');
      onSaved();
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al guardar');
    } finally {
      setSaving(false);
      setConfirmKmPayload(null);
    }
  };

  const handleSubmit = async (ev) => {
    ev.preventDefault();
    if (!validate()) return;

    const payload = {
      alias:                    form.alias.trim(),
      matricula:                normalizarMatricula(form.matricula),
      fecha_matriculacion:      form.fecha_matriculacion      || null,
      fecha_itv:                form.fecha_itv                || null,
      fecha_its:                form.fecha_its                || null,
      fecha_tarjeta_transporte: form.fecha_tarjeta_transporte || null,
      fecha_ultima_revision:    form.fecha_ultima_revision    || null,
      fecha_ultimo_servicio:    form.fecha_ultimo_servicio    || null,
      revision_material:        !!form.revision_material,
      // En blanco (null) el backend lo calcula con los km: siguiente múltiplo
      // de 15.000 por encima
      km_proximo_mantenimiento: parseKm(form.km_proximo_mantenimiento) || null,
    };

    // Km en blanco es «no hay lectura», no «cero». Al editar, mandarlo como 0
    // borraba el cuentakilómetros real del vehículo; omitido, el controlador
    // deja el campo como estaba. Al crear, la columna ya entra a 0 por defecto.
    if (form.kilometros_actuales !== '') {
      payload.kilometros_actuales = parseKm(form.kilometros_actuales);
    }

    // Bajar el kilometraje solo se hace aquí, a propósito (corregir una
    // lectura anterior mal anotada) — al cerrar un servicio se rechaza. Por
    // ser tan poco frecuente y tan fácil de teclear mal, se avisa antes de
    // guardar en vez de guardarlo sin más.
    const bajaKm = isEdit
      && payload.kilometros_actuales != null
      && vehicle.kilometros_actuales != null
      && payload.kilometros_actuales < vehicle.kilometros_actuales;
    if (bajaKm) { setConfirmKmPayload(payload); return; }

    await guardar(payload);
  };

  const proximaITV = calcProximaITV(form.fecha_matriculacion, form.fecha_itv);
  const proximaITS = calcProximaITS(form.fecha_its);
  // Tarjeta de transporte: vence exactamente en la fecha indicada. Como las
  // otras dos, viaja como 'yyyy-MM-dd' y no como Date: es una fecha sin hora.
  const proximaTarjeta = form.fecha_tarjeta_transporte || null;

  return (
    <>
    <Modal
      isOpen
      onClose={onClose}
      title={isEdit ? `Editar: ${vehicle.alias}` : 'Nueva ambulancia'}
      size="md"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Cancelar</button>
          <button className="btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? 'Guardando...' : (isEdit ? 'Actualizar' : 'Crear vehículo')}
          </button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">

        {/* Nombre y matrícula. El nombre va primero y ocupa toda la fila: es
            el identificador que usa el personal y el que ordena la flota. */}
        <div>
          <label className="label">Nombre de la ambulancia <span className="text-bad-500">*</span></label>
          <input
            type="text"
            className={`input ${errors.alias ? 'input-error' : ''}`}
            value={form.alias}
            onChange={set('alias')}
            placeholder="Ej: Ambulancia 1"
            autoFocus={!isEdit}
          />
          {errors.alias
            ? <p className="field-error">{errors.alias}</p>
            : <p className="hint">Como se conoce el vehículo en el día a día. Es lo que se ve en los listados.</p>}
        </div>

        <div>
          <label className="label">Matrícula <span className="text-bad-500">*</span></label>
          <input
            type="text"
            className={`input uppercase ${errors.matricula ? 'input-error' : ''}`}
            value={form.matricula}
            onChange={set('matricula')}
            placeholder="Ej: 1234BCD"
          />
          {errors.matricula && <p className="field-error">{errors.matricula}</p>}
        </div>

        {/* Kilómetros y Fecha matriculación */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Kilómetros actuales</label>
            <input
              type="number"
              className="input"
              value={form.kilometros_actuales}
              onChange={set('kilometros_actuales')}
              min={0}
              step={1}
            />
          </div>
          <div>
            <label className="label">Fecha de matriculación</label>
            <input
              type="date"
              className="input"
              value={form.fecha_matriculacion}
              onChange={set('fecha_matriculacion')}
            />
            <p className="text-xs text-neutral-400 mt-1">Determina la frecuencia de ITV</p>
          </div>
        </div>

        <div>
          <label className="label">Próximo mantenimiento (km)</label>
          <input
            type="text"
            inputMode="numeric"
            className={`input ${errors.km_proximo_mantenimiento ? 'input-error' : ''}`}
            value={form.km_proximo_mantenimiento}
            onChange={set('km_proximo_mantenimiento')}
            placeholder="Ej: 45.000"
          />
          {errors.km_proximo_mantenimiento
            ? <p className="field-error">{errors.km_proximo_mantenimiento}</p>
            : <p className="hint">
                Cada {formatKm(MANTENIMIENTO_INTERVALO_KM)}. En blanco, se calcula con los kilómetros actuales.
              </p>}
        </div>

        {/* Revisión de material (v76): se desmarca en la VIR y la SVA */}
        <label className="flex items-start gap-2.5 rounded-lg border border-neutral-200 px-3 py-2.5 cursor-pointer"
          data-testid="marcar-revision-material">
          <input type="checkbox" className="mt-0.5" checked={!!form.revision_material}
            onChange={e => setForm(f => ({ ...f, revision_material: e.target.checked }))} />
          <span className="text-sm">
            <span className="font-medium text-neutral-900">Lleva revisión de material</span>
            <span className="hint block">
              Al iniciar y al finalizar se comprueba la lista de equipos (Pulsi, tensiómetros,
              DESA…). Desmárcala para la VIR y la SVA.
            </span>
          </span>
        </label>

        {/* ITV e ITS */}
        <div className="border border-neutral-200 rounded-lg p-3 space-y-3">
          <h4 className="text-sm font-semibold text-neutral-700">Revisiones técnicas</h4>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="label">Última ITV</label>
              <input
                type="date"
                className="input"
                value={form.fecha_itv}
                onChange={set('fecha_itv')}
              />
              {form.fecha_matriculacion && form.fecha_itv && (
                <p className="text-xs text-neutral-400 mt-1">
                  {(() => {
                    const edad = (new Date() - new Date(form.fecha_matriculacion)) / (1000 * 60 * 60 * 24 * 365.25);
                    return edad >= 5 ? 'Semestral (vehículo ≥5 años)' : 'Anual (vehículo <5 años)';
                  })()}
                </p>
              )}
            </div>
            <div>
              <label className="label">Última ITS</label>
              <input
                type="date"
                className="input"
                value={form.fecha_its}
                onChange={set('fecha_its')}
              />
              <p className="text-xs text-neutral-400 mt-1">Anual</p>
            </div>
          </div>

          {(proximaITV || proximaITS) && (
            <div className="space-y-1.5">
              <RevisionBadge label="Próxima ITV" proxima={proximaITV} />
              <RevisionBadge label="Próxima ITS" proxima={proximaITS} />
            </div>
          )}
        </div>

        {/* Tarjeta de transporte */}
        <div className="border border-neutral-200 rounded-lg p-3 space-y-3">
          <h4 className="text-sm font-semibold text-neutral-700">Tarjeta de transporte</h4>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="label">Fecha de caducidad</label>
              <input
                type="date"
                className="input"
                value={form.fecha_tarjeta_transporte}
                onChange={set('fecha_tarjeta_transporte')}
              />
              <p className="text-xs text-neutral-400 mt-1">Vigencia 2 años · aviso 2 meses antes</p>
            </div>
          </div>

          {proximaTarjeta && (
            <div className="space-y-1.5">
              <RevisionBadge
                label="Tarjeta transporte"
                proxima={proximaTarjeta}
                umbralAviso={60}
              />
            </div>
          )}
        </div>

        {/* Revisión general y servicio */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Última revisión general</label>
            <input
              type="date"
              className="input"
              value={form.fecha_ultima_revision}
              onChange={set('fecha_ultima_revision')}
            />
          </div>
          <div>
            <label className="label">Último servicio</label>
            <input
              type="date"
              className="input"
              value={form.fecha_ultimo_servicio}
              onChange={set('fecha_ultimo_servicio')}
            />
          </div>
        </div>

      </form>
    </Modal>

    <ConfirmDialog
      isOpen={!!confirmKmPayload}
      onClose={() => setConfirmKmPayload(null)}
      onConfirm={() => guardar(confirmKmPayload)}
      title="Bajar el kilometraje"
      message={
        `Vas a dejar el kilometraje en ${confirmKmPayload?.kilometros_actuales?.toLocaleString() ?? ''} km, `
        + `por debajo de los ${vehicle?.kilometros_actuales?.toLocaleString() ?? ''} km actuales. `
        + '¿Seguro que quieres continuar?'
      }
      confirmText="Sí, bajar el kilometraje"
      danger
      loading={saving}
    />
    </>
  );
}
