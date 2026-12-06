import React, { useState, useEffect } from 'react';
import Modal from '../../components/common/Modal.jsx';
import ListaMiembros from '../../components/common/ListaMiembros.jsx';
import HorarioJornadas from '../../components/trabajos/HorarioJornadas.jsx';
import { asignacionesService } from '../../services/asignaciones.service.js';
import { trabajosService } from '../../services/trabajos.service.js';
import { vehiclesService } from '../../services/vehicles.service.js';
import { usersService } from '../../services/users.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import {
  toInputDatetime, toUtcIso, inicioYaPasado, AVISO_INICIO_PASADO, AVISO_INICIO_PASADO_PERSONAL,
} from '../../utils/dateUtils.js';
import { asociadosDeTrabajo } from '../../utils/trabajos.js';
import {
  cruzaDias, horarioDesdeApi, horarioDentro, horarioAPayload, errorHorario, etiquetaDia, textoTramos,
  diasQueFaltanDelTrabajo, diasFueraDeLasFechas,
} from '../../utils/jornadas.js';
import {
  idsElegidos, miembrosIniciales, unSoloConductor, nombreMiembro, textoSolapes, textoVehiculoOcupado,
} from '../../utils/miembrosAsignacion.js';

// El vehículo se puede tocar mientras la asignación no tenga ni una foto ni
// una incidencia registrada, esté programada o ya activa: en cuanto hay algo
// de eso, reasignarlo lo deja mal atribuido (el backend corta lo mismo en
// PUT /asignaciones/:id — esto solo evita el viaje al servidor para
// enterarse).
function motivoVehiculoBloqueado(asig) {
  if ((asig.evidencias || []).length) {
    return 'No se puede cambiar el vehículo: ya hay evidencia fotográfica subida.';
  }
  if ((asig.incidencias || []).length) {
    return 'No se puede cambiar el vehículo: ya hay incidencias registradas en esta asignación.';
  }
  if (asig.revision_material?.inicio) {
    return 'No se puede cambiar el vehículo: ya se ha hecho la revisión de material de la ambulancia.';
  }
  return '';
}

// ── Formulario principal ──────────────────────────────────────────────────────
// `trabajo` (v33): se está añadiendo una ambulancia a ese trabajo desde su
// ficha. Las fechas salen por defecto las del trabajo y no se ofrecen las
// ambulancias que ya van en él (D5; el backend lo vuelve a comprobar).
export default function AsignacionForm({ asignacion, trabajo = null, onSaved, onClose }) {
  const isEdit = !!asignacion;
  const { notify } = useNotification();
  // El trabajo de la asignación que se edita, o al que se añade
  const trabajoNombre = trabajo?.nombre || asignacion?.trabajo?.nombre || asignacion?.trabajo_nombre || null;
  const yaEnTrabajo = new Set((trabajo?.asignaciones || [])
    .filter(a => a.estado !== 'cancelada').map(a => a.vehicle_id));
  // Al elegir responsables y equipo de la ambulancia, arriba la gente ya
  // asociada al trabajo y debajo la que no; se puede elegir a cualquiera.
  const delEquipo = trabajo ? asociadosDeTrabajo(trabajo) : null;

  const [vehicles, setVehicles] = useState([]);
  const [users,    setUsers]    = useState([]);
  const [saving,   setSaving]   = useState(false);
  const [errors,   setErrors]   = useState({});
  // Bloqueado por defecto en edición hasta saber estado+evidencias de verdad;
  // en creación no aplica.
  const [vehiculoBloqueado, setVehiculoBloqueado] = useState(
    isEdit ? (motivoVehiculoBloqueado(asignacion) || 'Comprobando…') : ''
  );

  // Una ambulancia de un trabajo lleva UN conductor; las libres y los grupos de
  // solo personal siguen con responsables 1..N
  const conConductor = !!(trabajo?.id || asignacion?.trabajo_id) && !asignacion?.solo_personal;
  // Los responsables que tenía antes (las antiguas con varios): al guardar,
  // el primero queda de conductor y el resto pasa al equipo
  const [responsablesOriginales, setResponsablesOriginales] = useState(asignacion?.responsables || []);

  const [form, setForm] = useState({
    // Solo personal (v43): sin ambulancia. Se elige al crearla dentro de un
    // trabajo y ya no cambia (el backend da 400): para eso se borra y se crea
    solo_personal: !!asignacion?.solo_personal,
    vehicle_id:   asignacion?.vehicle_id   || '',
    ...miembrosIniciales(asignacion, { unConductor: conConductor }),
    fecha_inicio: asignacion ? toInputDatetime(asignacion.fecha_inicio) : toInputDatetime(trabajo?.fecha_inicio),
    fecha_fin:    asignacion ? toInputDatetime(asignacion.fecha_fin)    : toInputDatetime(trabajo?.fecha_fin),
    km_inicio:    asignacion?.km_inicio    ?? '',
    notas:        asignacion?.notas        || '',
    // Jornadas por día (v39): sin horario propio, hereda el del trabajo
    horario_propio: !!asignacion?.horario_propio,
    horario:      asignacion?.horario_propio ? horarioDesdeApi(asignacion.jornadas) : [],
  });
  // Las jornadas que tiene ahora (al editar): lo que hereda, o las fichadas
  const [jornadasActuales, setJornadasActuales] = useState(asignacion?.jornadas || []);
  // El horario del trabajo, para enseñar lo que heredaría «igual que el
  // trabajo» con las fechas del formulario. Con el trabajo a mano (al añadirla
  // desde su ficha) ya viene; al editar desde la ambulancia se pide.
  const [horarioTrabajo, setHorarioTrabajo] = useState(trabajo?.horario ?? null);
  const trabajoId = trabajo?.id || asignacion?.trabajo_id || null;
  useEffect(() => {
    if (trabajo?.horario || !trabajoId) return;
    trabajosService.get(trabajoId)
      .then(t => setHorarioTrabajo(t?.horario || []))
      .catch(() => setHorarioTrabajo(null));
  }, [trabajo, trabajoId]);

  useEffect(() => {
    vehiclesService.list({ limit: 100 }).then(r => setVehicles(r.data || [])).catch(console.error);
    usersService.list({ limit: 300 }).then(r => setUsers(r.data || [])).catch(console.error);
  }, []);

  // Desde el listado llega la fila, que no trae ni los ids de los miembros ni
  // las evidencias: se pide la asignación completa para rellenar las listas
  // y para saber si el vehículo se puede tocar.
  useEffect(() => {
    if (!asignacion?.id) return;
    if (asignacion.responsables && asignacion.evidencias !== undefined) {
      setVehiculoBloqueado(motivoVehiculoBloqueado(asignacion));
      return;
    }
    asignacionesService.get(asignacion.id)
      .then(full => {
        if (!asignacion.responsables) {
          setForm(f => ({ ...f, ...miembrosIniciales(full, { unConductor: conConductor }) }));
          setResponsablesOriginales(full.responsables || []);
        }
        setVehiculoBloqueado(motivoVehiculoBloqueado(full));
        setJornadasActuales(full.jornadas || []);
        setForm(f => ({ ...f, horario_propio: !!full.horario_propio,
          horario: full.horario_propio ? horarioDesdeApi(full.jornadas) : [] }));
      })
      .catch(console.error);
  }, [asignacion]);

  // Una nueva, o una programada, con el inicio ya pasado: el cron la activará
  // en cuanto se guarde. A una activa no le pasa nada nuevo.
  const avisoInicioPasado = (!isEdit || asignacion.estado === 'programada')
    && inicioYaPasado(form.fecha_inicio);
  // `vehiculoBloqueado` vacío = ya se sabe que no hay fotos ni incidencias
  const activaSinEmpezar = isEdit && asignacion.estado === 'activa'
    && !asignacion.inicio_real_at && !asignacion.llegada_servicio_at && vehiculoBloqueado === '';

  const setMiembros = campo => lista => {
    setForm(f => ({ ...f, [campo]: lista }));
    setErrors(prev => ({ ...prev, responsables: '' }));
  };

  const set = field => e => {
    setForm(f => ({ ...f, [field]: e.target.value }));
    setErrors(prev => ({ ...prev, [field]: '' }));
  };

  // Con otra ambulancia, los km de inicio de la anterior no valen: se vacían
  // para que no viajen en el PUT (el backend también los descarta). Volver a
  // la original los recupera.
  const setVehiculo = e => {
    const id = e.target.value;
    setForm(f => ({
      ...f,
      vehicle_id: id,
      km_inicio: !isEdit ? f.km_inicio
        : Number(id) === asignacion.vehicle_id ? (asignacion.km_inicio ?? '') : '',
    }));
    setErrors(prev => ({ ...prev, vehicle_id: '' }));
  };

  // ── Horario por días (v39) ──
  // Solo en una ambulancia de un trabajo. Lo que heredaría «igual que el
  // trabajo»: el horario del trabajo en las fechas del formulario (se
  // recalcula si cambian). Mientras llega, lo que tiene ahora si ya lo seguía.
  const enTrabajo = !!trabajoId;
  const heredado = horarioTrabajo
    ? horarioDentro(horarioDesdeApi(horarioTrabajo), form.fecha_inicio, form.fecha_fin)
    : (asignacion?.horario_propio ? [] : horarioDesdeApi(jornadasActuales));
  const conHorario = enTrabajo && (cruzaDias(form.fecha_inicio, form.fecha_fin)
    || heredado.length > 0 || form.horario_propio || jornadasActuales.length > 0);
  // Con horario propio, los días del trabajo que no tiene (se le ha alargado
  // el fin): se copian de un toque. Y los del trabajo fuera de sus fechas: se
  // dice que hay que ampliarlas (2026-10-19, trabajos alargados un día)
  const faltanDelTrabajo = form.horario_propio ? diasQueFaltanDelTrabajo(heredado, form.horario) : [];
  const fueraDeSusFechas = horarioTrabajo && form.fecha_inicio && form.fecha_fin
    ? diasFueraDeLasFechas(horarioDesdeApi(horarioTrabajo), form.fecha_inicio, form.fecha_fin) : [];
  const copiarDelTrabajo = () => {
    setForm(f => ({ ...f, horario: [...f.horario, ...diasQueFaltanDelTrabajo(heredado, f.horario)]
      .sort((a, b) => (a.dia < b.dia ? -1 : 1)) }));
    setErrors(prev => ({ ...prev, horario: '' }));
  };
  const setHorarioPropio = (propio) => {
    setForm(f => ({ ...f, horario_propio: propio,
      // arranca con lo que tenía (las fichadas incluidas) o con lo heredado
      horario: !propio ? [] : (jornadasActuales.length ? horarioDesdeApi(jornadasActuales) : heredado) }));
    setErrors(prev => ({ ...prev, horario: '' }));
  };

  const soloPersonal = form.solo_personal;
  // Conductor (una sola persona) en una ambulancia de trabajo; responsables en el resto
  const esConductor = enTrabajo && !soloPersonal;
  const descolgados = isEdit && conConductor ? responsablesOriginales.slice(1) : [];
  // Cómo se nombra en los textos: un grupo de solo personal (v43) no es una ambulancia
  const estaUnidad = soloPersonal ? 'este grupo' : 'esta ambulancia';
  const setSoloPersonal = e => {
    const marcado = e.target.checked;
    setForm(f => ({ ...f, solo_personal: marcado, vehicle_id: marcado ? '' : f.vehicle_id,
      km_inicio: marcado ? '' : f.km_inicio,
      // Con ambulancia solo hay un conductor: el resto pasa al equipo
      ...(!marcado && enTrabajo ? unSoloConductor(f) : {}) }));
    setErrors(prev => ({ ...prev, vehicle_id: '' }));
  };

  const validate = () => {
    const errs = {};
    if (!soloPersonal && !form.vehicle_id) errs.vehicle_id = 'Selecciona un vehículo';
    if (esConductor) {
      if (idsElegidos(form.responsables).length !== 1) errs.responsables = 'Elige el conductor';
    } else if (!idsElegidos(form.responsables).length) {
      errs.responsables = 'Selecciona al menos un responsable';
    }
    if (!form.fecha_inicio) errs.fecha_inicio = 'Fecha inicio requerida';
    if (!form.fecha_fin)    errs.fecha_fin    = 'Fecha fin requerida';
    if (form.fecha_inicio && form.fecha_fin && new Date(form.fecha_fin) <= new Date(form.fecha_inicio)) {
      errs.fecha_fin = 'Fecha fin debe ser posterior a fecha inicio';
    }
    const malHorario = form.horario_propio && errorHorario(form.horario, form.fecha_inicio, form.fecha_fin);
    if (malHorario) errs.horario = malHorario;
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async e => {
    e.preventDefault();
    if (!validate()) return;
    setSaving(true);
    try {
      const payload = {
        // Solo personal: ni vehículo ni km (el backend los rechaza)
        ...(soloPersonal
          ? (isEdit ? {} : { solo_personal: true })
          : { vehicle_id: parseInt(form.vehicle_id),
              km_inicio:  form.km_inicio !== '' ? parseInt(form.km_inicio) : null }),
        responsables: idsElegidos(form.responsables),
        personal:     idsElegidos(form.personal),
        fecha_inicio: toUtcIso(form.fecha_inicio),
        fecha_fin:    toUtcIso(form.fecha_fin),
        notas:        form.notas || null,
        // Solo al añadirla a un trabajo; al editar, el trabajo no se toca
        ...(!isEdit && trabajo ? { trabajo_id: trabajo.id } : {}),
        // Horario propio (aunque quede vacío), o volver a seguir al del trabajo
        ...(enTrabajo && form.horario_propio ? { horario: horarioAPayload(form.horario) } : {}),
        ...(isEdit && !form.horario_propio && asignacion.horario_propio ? { horario_propio: false } : {}),
      };
      const guardada = isEdit
        ? await asignacionesService.update(asignacion.id, payload)
        : await asignacionesService.create(payload);
      notify.success(isEdit ? 'Asignación actualizada' : 'Asignación creada');
      // Estaba activa sin que nadie empezara y se le ha puesto una hora
      // futura: el backend la devuelve sola a programada (2026-10-16)
      if (guardada?.vuelta_a_programada) {
        notify.info(soloPersonal ? 'El grupo vuelve a estar programado' : 'La ambulancia vuelve a estar programada', 8000);
      }
      // Solape de fechas con otra asignación: se avisa, no se bloquea.
      const aviso = textoSolapes(guardada?.solapes);
      if (aviso) notify.warning(aviso, 10000);
      // La ambulancia, igual: ya está en otra asignación o trabajo esas fechas.
      const avisoVeh = textoVehiculoOcupado(guardada?.vehiculo_ocupado);
      if (avisoVeh) notify.warning(avisoVeh, 10000);
      // D4: las horas de la ambulancia pueden salirse de las del trabajo
      if (guardada?.fuera_del_trabajo) {
        notify.warning(`Aviso: las horas de ${estaUnidad} se salen de las del trabajo`, 10000);
      }
      onSaved();
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al guardar la asignación');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={isEdit ? (soloPersonal ? 'Editar personal sin ambulancia' : 'Editar asignación')
        : trabajo ? `Añadir ${soloPersonal ? 'personal' : 'ambulancia'} a «${trabajo.nombre}»` : 'Nueva asignación de vehículo'}
      size="md"
      footer={
        <>
          <button onClick={onClose} className="btn-secondary" disabled={saving}>Cancelar</button>
          <button onClick={handleSubmit} className="btn-primary" disabled={saving}>
            {saving ? 'Guardando…' : isEdit ? 'Guardar cambios'
              : trabajo ? (soloPersonal ? 'Añadir personal' : 'Añadir ambulancia') : 'Crear asignación'}
          </button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {isEdit && trabajoNombre && (
          <p className="text-sm text-neutral-600">
            Trabajo: <span className="font-medium text-neutral-900">{trabajoNombre}</span>
          </p>
        )}
        {/* Activa sin que nadie haya empezado: la activó el cron al llegar
            su hora (o se activó por error). Se deshace moviendo la hora. */}
        {activaSinEmpezar && (
          <p className="text-xs text-warn-700 bg-warn-50 border border-warn-200 rounded-lg p-2"
            data-testid="activa-sin-empezar">
            Está activa, pero nadie ha empezado el servicio: se activó sola al llegar su hora
            de inicio. Si le pones una hora de inicio futura, vuelve a programada.
          </p>
        )}
        {isEdit && asignacion.estado === 'activa' && !activaSinEmpezar && !soloPersonal && (
          <p className="text-xs text-neutral-600 bg-neutral-50 border border-neutral-200 rounded-lg p-2">
            Servicio en curso. Puedes cambiar {esConductor ? 'el conductor' : 'responsables'}, equipo, notas,
            la fecha de fin (para alargarlo más días) y su horario por días;
            las fotos ya subidas se quedan en la asignación y el nuevo
            {esConductor ? ' conductor' : ' responsable'} sigue desde donde está. El vehículo solo mientras no
            haya fotos ni incidencias; al cambiarlo se avisa al equipo.
          </p>
        )}
        {/* Solo personal (v43): al añadir a un trabajo, se elige; al editar, se dice */}
        {!isEdit && trabajo && (
          <label className="flex items-start gap-2 text-sm" data-testid="check-solo-personal">
            <input type="checkbox" className="mt-0.5" checked={soloPersonal} onChange={setSoloPersonal} />
            <span>
              <span className="font-medium text-neutral-900">Solo personal, sin ambulancia</span>
              <span className="block text-xs text-neutral-500">
                Para un puesto a pie o personal suelto: se ficha igual (inicio, evento y fin) y suma horas,
                pero sin fotos ni km. Lo pueden iniciar y finalizar sus responsables y el coordinador del trabajo.
              </span>
            </span>
          </label>
        )}
        {isEdit && soloPersonal && (
          <p className="text-xs text-neutral-600 bg-neutral-50 border border-neutral-200 rounded-lg p-2"
            data-testid="aviso-solo-personal">
            Solo personal, sin ambulancia: no lleva fotos ni km. Para ponerle ambulancia,
            elimínala y añade una ambulancia al trabajo.
          </p>
        )}

        {/* Vehículo */}
        {!soloPersonal && (
        <div>
          <label className="label">Vehículo <span className="text-bad-500">*</span></label>
          <select
            className={`input ${errors.vehicle_id ? 'input-error' : ''}`}
            value={form.vehicle_id}
            onChange={setVehiculo}
            disabled={isEdit && !!vehiculoBloqueado}
          >
            <option value="">— Seleccionar vehículo —</option>
            {vehicles.filter(v => !yaEnTrabajo.has(v.id)).map(v => (
              <option key={v.id} value={v.id}>
                {v.alias} · {v.matricula}
              </option>
            ))}
          </select>
          {errors.vehicle_id && <p className="field-error">{errors.vehicle_id}</p>}
          {isEdit && vehiculoBloqueado && (
            <p className="text-xs text-neutral-500 mt-1">{vehiculoBloqueado}</p>
          )}
        </div>
        )}

        {/* Conductor (uno) en una ambulancia de trabajo; Responsables (1..N) en el resto */}
        <div>
          <label className="label">
            {esConductor ? 'Conductor' : 'Responsables'} <span className="text-bad-500">*</span>
          </label>
          {descolgados.length > 0 && (
            <p className="text-xs text-warn-700 bg-warn-50 border border-warn-200 rounded-lg p-2 mb-2"
              data-testid="aviso-varios-responsables">
              Esta ambulancia tenía varios responsables. Ahora lleva un solo conductor
              ({nombreMiembro(responsablesOriginales[0])}); {descolgados.map(nombreMiembro).join(', ')} pasan
              a su equipo al guardar.
            </p>
          )}
          <ListaMiembros
            users={users}
            lista={form.responsables}
            ocupados={[...form.responsables, ...form.personal]}
            onChange={setMiembros('responsables')}
            minimo={1}
            maximo={esConductor ? 1 : Infinity}
            textoAnadir="Añadir otro responsable"
            error={!!errors.responsables}
            destacados={delEquipo}
          />
          {errors.responsables && <p className="field-error">{errors.responsables}</p>}
        </div>

        {/* Equipo (0..N) — va con la ambulancia y la ve, pero no la inicia
            ni la finaliza. En BD sigue llamándose `personal` (D8 del plan del
            trabajo padre): renombrar el ENUM obligaría a aceptar los dos
            valores mientras haya frontends viejos. */}
        <div>
          <label className="label">Equipo (opcional)</label>
          <p className="text-xs text-neutral-500 mb-2">
            {soloPersonal
              ? 'Va en el grupo y ve el trabajo, pero no puede iniciarlo ni finalizarlo.'
              : <>Va con la ambulancia y ve {trabajoNombre ? 'el trabajo' : 'la asignación'}, pero no puede iniciarla ni finalizarla.</>}
          </p>
          <ListaMiembros
            users={users}
            lista={form.personal}
            ocupados={[...form.responsables, ...form.personal]}
            onChange={setMiembros('personal')}
            minimo={0}
            textoAnadir="Añadir al equipo"
            destacados={delEquipo}
          />
        </div>

        {/* Fechas */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Fecha inicio <span className="text-bad-500">*</span></label>
            <input
              type="datetime-local"
              className={`input ${errors.fecha_inicio ? 'input-error' : ''}`}
              value={form.fecha_inicio}
              onChange={set('fecha_inicio')}
            />
            {errors.fecha_inicio && <p className="field-error">{errors.fecha_inicio}</p>}
            {avisoInicioPasado && (
              <p className="text-xs text-warn-700 mt-1" data-testid="aviso-inicio-pasado">
                {soloPersonal ? AVISO_INICIO_PASADO_PERSONAL : AVISO_INICIO_PASADO}
              </p>
            )}
          </div>
          <div>
            <label className="label">Fecha fin <span className="text-bad-500">*</span></label>
            <input
              type="datetime-local"
              className={`input ${errors.fecha_fin ? 'input-error' : ''}`}
              value={form.fecha_fin}
              onChange={set('fecha_fin')}
            />
            {errors.fecha_fin && <p className="field-error">{errors.fecha_fin}</p>}
          </div>
        </div>

        {/* Horario por días (v39) */}
        {conHorario && (
          <div data-testid="horario-asignacion">
            <label className="label">Horario por días</label>
            <div className="flex flex-wrap gap-4 text-sm mb-2">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={!form.horario_propio} onChange={() => setHorarioPropio(false)} />
                Igual que el trabajo
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={form.horario_propio} onChange={() => setHorarioPropio(true)} />
                Horario propio de {estaUnidad}
              </label>
            </div>
            {form.horario_propio ? (
              <>
                {faltanDelTrabajo.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 p-2 mb-2 text-xs"
                    data-testid="copiar-del-trabajo">
                    <span className="flex-1 text-neutral-600">
                      El trabajo tiene horario {faltanDelTrabajo.map(d => `el ${etiquetaDia(d.dia)} (${textoTramos(d.tramos)})`).join(', ')},
                      que {estaUnidad} no lleva.
                    </span>
                    <button type="button" className="btn-secondary text-xs px-2 py-1" onClick={copiarDelTrabajo}>
                      {faltanDelTrabajo.length === 1 ? 'Copiar ese día' : `Copiar esos ${faltanDelTrabajo.length} días`}
                    </button>
                  </div>
                )}
                <HorarioJornadas value={form.horario} onChange={h => setForm(f => ({ ...f, horario: h }))}
                  fechaInicio={form.fecha_inicio} fechaFin={form.fecha_fin} error={errors.horario} />
              </>
            ) : (
              <>
                {heredado.length ? (
                  <ul className="text-xs text-neutral-600 space-y-0.5">
                    {heredado.map(d => <li key={d.dia}>{etiquetaDia(d.dia)}: {textoTramos(d.tramos)}</li>)}
                  </ul>
                ) : (
                  <p className="text-xs text-neutral-500">El trabajo no tiene horario por días en estas fechas.</p>
                )}
                <p className="text-xs text-neutral-500 mt-1">
                  Sigue el horario del trabajo en sus fechas: si cambian, sus jornadas se recalculan.
                  Las ya fichadas no se tocan nunca.
                </p>
              </>
            )}
            {fueraDeSusFechas.length > 0 && (
              <p className="text-xs text-neutral-500 mt-2" data-testid="horario-fuera-de-fechas">
                El trabajo también tiene horario {fueraDeSusFechas.map(d => `el ${etiquetaDia(d.dia)}`).join(', ')},
                fuera de las fechas de {estaUnidad}. Si también va {fueraDeSusFechas.length === 1 ? 'ese día' : 'esos días'}, amplía su fecha de
                {' '}{fueraDeSusFechas.some(d => d.dia < (form.fecha_inicio || '').slice(0, 10)) ? 'inicio o de fin' : 'fin'}.
              </p>
            )}
          </div>
        )}

        {/* Km inicio */}
        {!soloPersonal && (
        <div>
          <label className="label">Km inicio (opcional)</label>
          <input
            type="number"
            min="0"
            className="input"
            placeholder="p. ej. 125000"
            value={form.km_inicio}
            onChange={set('km_inicio')}
          />
        </div>
        )}

        {/* Notas */}
        <div>
          <label className="label">Notas (opcional)</label>
          <textarea
            className="input resize-none"
            rows={3}
            placeholder="Observaciones o instrucciones para quien va en la asignación"
            value={form.notas}
            onChange={set('notas')}
          />
        </div>
      </form>
    </Modal>
  );
}
