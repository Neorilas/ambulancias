import React, { useState, useEffect } from 'react';
import Modal from '../common/Modal.jsx';
import ListaMiembros from '../common/ListaMiembros.jsx';
import { trabajosService } from '../../services/trabajos.service.js';
import { vehiclesService } from '../../services/vehicles.service.js';
import { usersService } from '../../services/users.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import {
  formularioInicial, ambulanciaVacia, validarTrabajo, payloadTrabajo, asociadosDeFormulario,
  conductoresDelTrabajo, coordinadoresDe,
} from '../../utils/trabajos.js';
import { payloadEncadenado, padreSinEvento } from '../../utils/encadenados.js';
import { textoSolapes, textoVehiculoOcupado } from '../../utils/miembrosAsignacion.js';
import { esEnlaceGoogleMaps, enlaceBusquedaMaps, MAX_ENLACE_MAPS } from '../../utils/mapas.js';
import { toInputDatetime, toUtcIso, formatHora } from '../../utils/dateUtils.js';
import { TRABAJO_TIPOS, TIPO_LABELS } from '../../utils/constants.js';

/**
 * Alta de un trabajo ENCADENADO (v61, mapa §6.1): otro trabajo, de cualquier
 * tipo, que va tras otro con la misma salida de la ambulancia (una cobertura
 * de 9:00 a 13:00 y un traslado a las 13:30). Sale del botón «+ Trabajo
 * encadenado» de una ambulancia del trabajo padre.
 *
 * Va precargado con todo igual que el padre (tipo, coordinadores, equipo del
 * trabajo, ambulancia, conductor y equipo de la ambulancia) y todo se puede
 * cambiar. Con la MISMA ambulancia es un tramo de su salida (sin fotos entre
 * medias); con otra, un trabajo enlazado con su propia salida y vuelta. Los
 * horarios del formulario son los del evento; la vuelta a base solo se pide
 * si la ambulancia es la del padre.
 */
export default function TrabajoEncadenadoForm({ trabajo, ambulancia, onSaved, onClose }) {
  const { notify } = useNotification();
  const [vehicles, setVehicles] = useState([]);
  const [users,    setUsers]    = useState([]);
  const [saving,   setSaving]   = useState(false);
  const [errors,   setErrors]   = useState({});
  const [vuelta,   setVuelta]   = useState(null);   // null = la de por defecto

  const [form, setForm] = useState(() => {
    const base = formularioInicial(null);
    const conductores = conductoresDelTrabajo(trabajo).map(c => c.id);
    return {
      ...base,
      tipo: trabajo.tipo || base.tipo,
      coordinadores: coordinadoresDe(trabajo).length ? coordinadoresDe(trabajo).map(c => c.id) : [''],
      usuarios: (trabajo.usuarios || []).map(u => u.user_id).filter(id => !conductores.includes(id)),
      asignaciones: [{
        ...ambulanciaVacia(),
        vehicle_id: String(ambulancia.vehicle_id),
        responsables: (ambulancia.responsables || []).length ? ambulancia.responsables.map(r => r.id) : [''],
        personal: (ambulancia.personal || []).map(p => p.id),
      }],
    };
  });
  const amb = form.asignaciones[0];
  const misma = String(amb.vehicle_id) === String(ambulancia.vehicle_id);

  useEffect(() => {
    vehiclesService.list({ limit: 100 }).then(r => setVehicles(r.data || [])).catch(console.error);
    usersService.list({ limit: 300 }).then(r => setUsers(r.data || [])).catch(console.error);
  }, []);

  const set = (campo) => (e) => {
    setForm(f => ({ ...f, [campo]: e.target.value }));
    setErrors(er => ({ ...er, [campo]: '' }));
  };
  const setAmb = (campo, valor) => {
    setForm(f => ({ ...f, asignaciones: [{ ...f.asignaciones[0], [campo]: valor }] }));
    setErrors(er => ({ ...er, asignaciones: '' }));
  };

  // La vuelta a base por defecto: el mayor entre la actual de la ambulancia y
  // una hora después de acabar este evento
  const vueltaPorDefecto = () => {
    if (!form.fecha_fin) return toInputDatetime(ambulancia.fecha_fin);
    const finMasHora = new Date(`${toUtcIso(form.fecha_fin)}Z`).getTime() + 3600000;
    return toInputDatetime(new Date(Math.max(finMasHora, new Date(ambulancia.fecha_fin).getTime())));
  };
  const vueltaEfectiva = vuelta ?? vueltaPorDefecto();

  // Avisos (no bloquean)
  const finEventoPadre = trabajo.evento_fin ? toInputDatetime(trabajo.evento_fin) : null;
  const empiezaAntes = misma && !!finEventoPadre && !!form.fecha_inicio && form.fecha_inicio < finEventoPadre;
  const sinEventoPadre = misma && padreSinEvento(trabajo);
  const busquedaMaps = !esEnlaceGoogleMaps(form.ubicacion_url) ? enlaceBusquedaMaps(form.ubicacion) : null;
  const delEquipo = asociadosDeFormulario(form);
  const ocupados = [...amb.responsables, ...amb.personal];

  const handleSubmit = async (ev) => {
    ev?.preventDefault?.();
    const e = validarTrabajo(form, { alta: true });
    if (misma && !e.fecha_fin && vueltaEfectiva < form.fecha_fin) {
      e.vuelta = 'La vuelta a base no puede ser anterior al fin del evento';
    }
    setErrors(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      const payload = payloadEncadenado(payloadTrabajo(form, { alta: true }), {
        padreId: trabajo.id, asignacionId: ambulancia.id,
        vehiculoPadre: ambulancia.vehicle_id, vuelta: vueltaEfectiva,
      });
      const guardado = await trabajosService.create(payload);
      notify.success(misma ? 'Trabajo encadenado creado' : 'Trabajo enlazado creado');
      for (const a of guardado?.avisos_alta || []) {
        const solapes = textoSolapes(a.solapes);
        if (solapes) notify.warning(solapes, 10000);
        const ocupada = textoVehiculoOcupado(a.vehiculo_ocupado);
        if (ocupada) notify.warning(ocupada, 10000);
        for (const texto of a.avisos_encadenado || []) notify.warning(texto, 10000);
      }
      onSaved(guardado);
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al guardar');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Trabajo encadenado tras ${trabajo.identificador}`}
      size="lg"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Cancelar</button>
          <button className="btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? 'Guardando...' : 'Crear trabajo encadenado'}
          </button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5" data-testid="form-encadenado">
        <p className="text-sm text-neutral-600">
          Otro trabajo tras «{trabajo.nombre}». Todo viene igual que el trabajo anterior; cámbialo si no es así.
        </p>

        <div>
          <label className="label">Título <span className="text-bad-500">*</span></label>
          <input type="text" className={`input ${errors.nombre ? 'input-error' : ''}`}
            value={form.nombre} onChange={set('nombre')} placeholder="Ej.: Traslado al hospital" />
          {errors.nombre && <p className="field-error">{errors.nombre}</p>}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Tipo</label>
            <select className="input" value={form.tipo} onChange={set('tipo')}>
              {Object.values(TRABAJO_TIPOS).map(tipo => (
                <option key={tipo} value={tipo}>{TIPO_LABELS[tipo]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Ubicación</label>
            <input type="text" className={`input ${errors.ubicacion ? 'input-error' : ''}`}
              value={form.ubicacion} onChange={set('ubicacion')} maxLength={255}
              placeholder="Nombre del sitio o dirección" />
            {errors.ubicacion && <p className="field-error">{errors.ubicacion}</p>}
          </div>
        </div>

        <div>
          <label className="label">Enlace de Google Maps</label>
          <input type="url" inputMode="url" autoComplete="off"
            className={`input ${errors.ubicacion_url ? 'input-error' : ''}`}
            value={form.ubicacion_url} onChange={set('ubicacion_url')} maxLength={MAX_ENLACE_MAPS}
            placeholder="https://maps.app.goo.gl/…" />
          {errors.ubicacion_url && <p className="field-error">{errors.ubicacion_url}</p>}
          {busquedaMaps && !errors.ubicacion_url && (
            <p className="text-xs text-warn-700 mt-1" data-testid="aviso-ubicacion-imprecisa">
              Sin enlace, se verá una búsqueda con el texto de la ubicación.{' '}
              <a href={busquedaMaps} target="_blank" rel="noopener noreferrer" className="font-medium underline">
                Comprobar en Google Maps
              </a>
            </p>
          )}
        </div>

        <div>
          <label className="label">Descripción</label>
          <textarea className="input min-h-20 resize-y" value={form.descripcion} onChange={set('descripcion')} />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Inicio previsto del evento <span className="text-bad-500">*</span></label>
            <input type="datetime-local" className={`input ${errors.fecha_inicio ? 'input-error' : ''}`}
              value={form.fecha_inicio} onChange={set('fecha_inicio')} />
            {errors.fecha_inicio && <p className="field-error">{errors.fecha_inicio}</p>}
          </div>
          <div>
            <label className="label">Fin previsto del evento <span className="text-bad-500">*</span></label>
            <input type="datetime-local" className={`input ${errors.fecha_fin ? 'input-error' : ''}`}
              value={form.fecha_fin} onChange={set('fecha_fin')} />
            {errors.fecha_fin && <p className="field-error">{errors.fecha_fin}</p>}
          </div>
        </div>
        {empiezaAntes && (
          <p className="text-xs text-warn-700" data-testid="aviso-antes-del-evento">
            Empieza antes de que acabe el evento anterior ({formatHora(trabajo.evento_fin)}): solo se puede
            tener un evento abierto a la vez.
          </p>
        )}
        {sinEventoPadre && (
          <p className="text-xs text-warn-700" data-testid="aviso-padre-sin-evento">
            El trabajo anterior no tiene horas de evento: sus horas previstas se solaparán con este.
            Ponle el evento desde «Editar».
          </p>
        )}

        <div>
          <label className="label">Coordinadores <span className="text-bad-500">*</span></label>
          <ListaMiembros users={users} lista={form.coordinadores} ocupados={form.coordinadores}
            onChange={lista => { setForm(f => ({ ...f, coordinadores: lista })); setErrors(er => ({ ...er, coordinadores: '' })); }}
            minimo={1} textoAnadir="Añadir otro coordinador" error={!!errors.coordinadores} />
          {errors.coordinadores && <p className="field-error">{errors.coordinadores}</p>}
        </div>

        <div>
          <label className="label">Equipo del trabajo</label>
          <ListaMiembros users={users} lista={form.usuarios} ocupados={form.usuarios}
            onChange={lista => setForm(f => ({ ...f, usuarios: lista }))}
            minimo={0} textoAnadir="Añadir al equipo del trabajo" />
        </div>

        <div className="p-3 bg-neutral-50 rounded-lg border border-neutral-200 space-y-3">
          <div>
            <label className="label text-xs">Ambulancia</label>
            <select className="input text-sm" value={amb.vehicle_id}
              onChange={e => setAmb('vehicle_id', e.target.value)}>
              {vehicles.length === 0 && <option value={amb.vehicle_id}>{ambulancia.vehiculo_alias || ambulancia.matricula}</option>}
              {vehicles.map(v => <option key={v.id} value={v.id}>{v.alias} ({v.matricula})</option>)}
            </select>
            <p className="text-xs text-neutral-500 mt-1" data-testid="texto-ambulancia">
              {misma
                ? 'Va en la misma salida: sin fotos entre medias. El cierre es el de la salida.'
                : 'Será un trabajo enlazado con su propia salida y vuelta.'}
            </p>
          </div>
          <div>
            <label className="label text-xs">Conductor <span className="text-bad-500">*</span></label>
            <ListaMiembros users={users} lista={amb.responsables} ocupados={ocupados}
              onChange={lista => setAmb('responsables', lista)} minimo={1} maximo={1}
              textoAnadir="Añadir otro responsable" error={!!errors.asignaciones} destacados={delEquipo} />
            {errors.asignaciones && <p className="field-error">{errors.asignaciones}</p>}
          </div>
          <div>
            <label className="label text-xs">Equipo de la ambulancia (opcional)</label>
            <ListaMiembros users={users} lista={amb.personal} ocupados={ocupados}
              onChange={lista => setAmb('personal', lista)} minimo={0}
              textoAnadir="Añadir al equipo" destacados={delEquipo} />
          </div>
          {misma && (
            <div>
              <label className="label text-xs">Vuelta a base prevista de la ambulancia</label>
              <input type="datetime-local" className={`input text-sm ${errors.vuelta ? 'input-error' : ''}`}
                aria-label="Vuelta a base prevista" value={vueltaEfectiva}
                onChange={e => { setVuelta(e.target.value); setErrors(er => ({ ...er, vuelta: '' })); }} />
              {errors.vuelta && <p className="field-error">{errors.vuelta}</p>}
              <p className="text-xs text-neutral-500 mt-1">
                Ahora vuelve a las {formatHora(ambulancia.fecha_fin)}. Si pones una hora posterior, se retrasa su vuelta.
              </p>
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}
