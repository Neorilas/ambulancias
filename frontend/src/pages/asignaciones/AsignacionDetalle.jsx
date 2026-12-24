import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import Modal from '../../components/common/Modal.jsx';
import { asignacionesService } from '../../services/asignaciones.service.js';
import { vehiclesService } from '../../services/vehicles.service.js';
import { usersService } from '../../services/users.service.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useNotification } from '../../context/NotificationContext.jsx';
import {
  formatDateTime, formatHora, duration, formatMinutos, esProntoParaIniciar, inicioServicioPermitidoDesde,
} from '../../utils/dateUtils.js';
import ConfirmDialog from '../../components/common/ConfirmDialog.jsx';
import { getImageUrl } from '../../utils/imageUtils.js';
import { IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN, PERMISSIONS } from '../../utils/constants.js';
import ComentariosIncidencia from '../../components/common/ComentariosIncidencia.jsx';
import EnlaceMaps from '../../components/common/EnlaceMaps.jsx';
import TelefonoContacto from '../../components/common/TelefonoContacto.jsx';
import RecorridoServicio from '../../components/flota/RecorridoServicio.jsx';
import PasosAsignacion from '../../components/common/PasosAsignacion.jsx';
import { estadoVisible, faltaSoloCarroceria, tocaRevisionMaterial } from '../../utils/pasosAsignacion.js';
import { revisionInicioPendiente } from '../../utils/revisionMaterial.js';
import { ResumenRevisionMaterial } from '../../components/asignaciones/RevisionMaterial.jsx';
import { ResumenComprobacionesFin } from '../../components/asignaciones/ComprobacionesFin.jsx';
import TarjetaGasto from '../../components/asignaciones/TarjetaGasto.jsx';
import InicioAsignacion from './InicioAsignacion.jsx';
import FinalizacionAsignacion from './FinalizacionAsignacion.jsx';
import AsignacionForm from './AsignacionForm.jsx';
import { rolEnAsignacion, nombreMiembro, etiquetaQuienLleva } from '../../utils/miembrosAsignacion.js';
import { errorMotivo } from '../../utils/motivo.js';
import { coordinadoresDe, esCoordinadorDe, nombresDe, finEventoPrevisto, textoEvento, coordinaComoConductor } from '../../utils/trabajos.js';
import { usePanelEnUrl } from '../../hooks/useNavegacion.js';
import useAhora from '../../hooks/useAhora.js';
import {
  accionJornada, finJornadaAnticipado, inicioJornadaDesde, textoJornada, situacionJornada,
} from '../../utils/jornadas.js';
import {
  eventosDeLaCadena, eventoActual, eventoAbierto, eventosSinTerminar, textoFalta, textoTramo,
} from '../../utils/encadenados.js';
import { rutaAsignacion } from '../../utils/enlaceAsignacion.js';

const TIPO_INC_OPTS = [
  ['dano_exterior', 'Daño exterior'],
  ['dano_interior', 'Daño interior'],
  ['mecanico',      'Mecánico'],
  ['fluido',        'Fluido'],
  ['electrico',     'Eléctrico'],
  ['otro',          'Otro'],
];

const TIPO_INC_LABELS = Object.fromEntries(TIPO_INC_OPTS);

// Las jornadas por día (v39) de la ambulancia: previsto, real y en qué quedó.
// «Se cerró sola» es la jornada que se olvidó cerrar: se cerró a su hora
// prevista al iniciar la siguiente y su hora de fin no es real.
const SITUACION_JORNADA = {
  hecha:        null,
  en_curso:     { texto: 'En curso',  clase: 'text-primary-700' },
  pendiente:    { texto: 'Pendiente', clase: 'text-neutral-500' },
  no_consta:    { texto: 'No consta', clase: 'text-neutral-400' },
  cerrada_sola: { texto: 'Se cerró sola · a revisar', clase: 'text-bad-600' },
};

// Minutos de una jornada, redondeados como en el informe (minutosEntre del
// backend): con `duration`, que trunca, la ficha decía 0 min y el informe 1
const minutosJornada = (j) =>
  Math.max(0, Math.round((new Date(j.fin_real_at) - new Date(j.inicio_real_at)) / 60000));

function ListaJornadas({ jornadas, ahora }) {
  return (
    <div className="col-span-2" data-testid="lista-jornadas">
      <p className="text-neutral-400 text-xs mb-1">Jornadas</p>
      <ul className="space-y-1.5">
        {jornadas.map(j => {
          const sit = SITUACION_JORNADA[situacionJornada(j, ahora)];
          return (
            <li key={j.id} className="text-sm">
              <span className="text-neutral-900">{textoJornada(j)}</span>
              {j.inicio_real_at && (
                <span className="data text-neutral-600 ml-2">
                  real {formatHora(j.inicio_real_at)}–{j.fin_real_at ? formatHora(j.fin_real_at) : '…'}
                  {j.fin_real_at && !j.cierre_auto && ` (${formatMinutos(minutosJornada(j))})`}
                </span>
              )}
              {sit && <span className={`text-xs ml-2 ${sit.clase}`}>{sit.texto}</span>}
              {j.motivo_fin && <p className="text-xs text-neutral-500">Motivo de fin anticipado: {j.motivo_fin}</p>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// Trabajos encadenados (v61): los eventos de la salida, cada uno con su
// trabajo, lo previsto y lo real. «Pendiente» es el que aún no se ha marcado.
function ListaEventos({ eventos, actualId }) {
  return (
    <div className="col-span-2" data-testid="lista-eventos">
      <p className="text-neutral-400 text-xs mb-1">Eventos de esta salida</p>
      <ul className="space-y-1.5">
        {eventos.map(e => (
          <li key={e.id} className="text-sm">
            <span className="text-neutral-900">{[e.identificador, e.nombre && `«${e.nombre}»`].filter(Boolean).join(' ')}</span>
            <span className="data text-neutral-500 ml-2">
              prev. {formatHora(e.previsto_inicio)}–{formatHora(e.previsto_fin)}
            </span>
            {e.llegada ? (
              <span className="data text-neutral-600 ml-2">
                real {formatHora(e.llegada)}–{e.fin ? formatHora(e.fin) : '…'}
              </span>
            ) : (
              <span className={`text-xs ml-2 ${e.id === actualId ? 'text-primary-700' : 'text-neutral-500'}`}>Pendiente</span>
            )}
            {e.llegada && !e.fin && <span className="text-xs ml-2 text-primary-700">En curso</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

const GRAVEDAD_BADGE = {
  leve:     'bg-warn-50 text-warn-600',
  moderado: 'bg-warn-50 text-warn-600',
  grave:    'bg-bad-50 text-bad-600',
};

const ESTADO_INC_BADGE = {
  pendiente:   'bg-bad-50 text-bad-600',
  en_revision: 'bg-warn-50 text-warn-600',
  resuelto:    'bg-ok-50 text-ok-600',
};

const ESTADO_INC_LABELS = {
  pendiente:   'Pendiente',
  en_revision: 'En revisión',
  resuelto:    'Resuelto',
};

const nombreCompleto = (u) => (u ? [u.nombre, u.apellidos].filter(Boolean).join(' ') : '—');

// Cabecera de una tanda de fotos omitida (v77): quién y, si llegó a hacer
// alguna, cuántas. Sin esto saldría «0/7» en verde.
const textoOmitidas = (tanda, nombre) =>
  (nombre ? `Omitidas por ${nombre}` : 'Omitidas')
  + (tanda.completado > 0 ? ` · ${tanda.completado}/${tanda.total}` : '');

/**
 * Ficha de una incidencia ya registrada en la asignación.
 * Muestra todos sus datos y, para admin/gestor, permite reclasificarla
 * (tipo / gravedad / estado) y reasignarla a cualquier empleado.
 */
function IncidenciaCard({ inc, vehicleId, users, canManage, onSaved }) {
  const { notify } = useNotification();
  const { user }   = useAuth();
  const [editing, setEditing] = useState(false);
  const [saving,  setSaving]  = useState(false);

  const formInicial = () => ({
    tipo:                inc.tipo,
    gravedad:            inc.gravedad,
    estado:              inc.estado,
    responsable_user_id: inc.responsable?.id ? String(inc.responsable.id) : '',
  });
  const [form, setForm] = useState(formInicial);

  const cancelar = () => { setForm(formInicial()); setEditing(false); };

  const guardar = async () => {
    setSaving(true);
    try {
      await vehiclesService.updateIncidencia(vehicleId, inc.id, {
        tipo:                form.tipo,
        gravedad:            form.gravedad,
        estado:              form.estado,
        responsable_user_id: form.responsable_user_id ? parseInt(form.responsable_user_id) : null,
      });
      notify.success('Incidencia actualizada');
      setEditing(false);
      onSaved?.();
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al actualizar la incidencia');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`card space-y-2 ${inc.estado === 'resuelto' ? 'opacity-70' : ''}`}>
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`badge text-xs ${GRAVEDAD_BADGE[inc.gravedad]}`}>
            {inc.gravedad.charAt(0).toUpperCase() + inc.gravedad.slice(1)}
          </span>
          <span className="text-xs text-neutral-500 font-medium">
            {TIPO_INC_LABELS[inc.tipo] || inc.tipo}
          </span>
          <span className={`badge text-xs ${ESTADO_INC_BADGE[inc.estado]}`}>
            {ESTADO_INC_LABELS[inc.estado] || inc.estado}
          </span>
        </div>
        <span className="text-xs text-neutral-400">{formatDateTime(inc.created_at)}</span>
      </div>

      <p className="text-sm text-neutral-700 whitespace-pre-line">{inc.descripcion}</p>

      <div className="text-xs text-neutral-500 space-y-0.5">
        <p>Reportada por: <strong className="text-neutral-700">{nombreCompleto(inc.reportado_por)}</strong></p>
        <p>
          Asignada a:{' '}
          <strong className="text-neutral-700">
            {inc.responsable ? nombreCompleto(inc.responsable) : 'Sin asignar'}
          </strong>
        </p>
        {inc.resuelto_por && (
          <p>Resuelta por: {nombreCompleto(inc.resuelto_por)} · {formatDateTime(inc.resuelto_at)}</p>
        )}
      </div>

      {/* Comentarios: la vía para aportar información sobre una incidencia ya
          registrada, en lugar de dar de alta otra por el mismo daño. */}
      <ComentariosIncidencia
        inc={inc}
        vehicleId={vehicleId}
        puedeComentar={
          canManage ||
          inc.responsable?.id === user?.id ||
          inc.reportado_por?.id === user?.id
        }
        onSaved={onSaved}
      />

      {canManage && !editing && (
        <div className="pt-1 border-t border-neutral-100">
          <button onClick={() => setEditing(true)} className="btn-secondary text-xs">
            Reclasificar / reasignar
          </button>
        </div>
      )}

      {canManage && editing && (
        <div className="pt-2 border-t border-neutral-100 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-neutral-500 block mb-1">Tipo</label>
              <select className="input text-sm" value={form.tipo}
                onChange={e => setForm(f => ({ ...f, tipo: e.target.value }))}>
                {TIPO_INC_OPTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className="text-xs text-neutral-500 block mb-1">Gravedad</label>
              <select className="input text-sm" value={form.gravedad}
                onChange={e => setForm(f => ({ ...f, gravedad: e.target.value }))}>
                <option value="leve">Leve</option>
                <option value="moderado">Moderado</option>
                <option value="grave">Grave</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-neutral-500 block mb-1">Estado</label>
              <select className="input text-sm" value={form.estado}
                onChange={e => setForm(f => ({ ...f, estado: e.target.value }))}>
                <option value="pendiente">Pendiente</option>
                <option value="en_revision">En revisión</option>
                <option value="resuelto">Resuelto</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-neutral-500 block mb-1">Responsable</label>
              <select className="input text-sm" value={form.responsable_user_id}
                onChange={e => setForm(f => ({ ...f, responsable_user_id: e.target.value }))}>
                <option value="">Sin asignar</option>
                {users.map(u => (
                  <option key={u.id} value={u.id}>
                    {u.nombre} {u.apellidos} (@{u.username})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={cancelar} className="btn-secondary text-sm flex-1">Cancelar</button>
            <button type="button" onClick={guardar} disabled={saving} className="btn-primary text-sm flex-1">
              {saving ? 'Guardando…' : 'Guardar cambios'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// `desdeTrabajo`: se abre desde la ficha de su trabajo, así que sobra el
// enlace «Ver trabajo». `onCambio`: se llama cuando la ficha cambia después de
// la primera carga, para que lo que se ve detrás del panel no se quede viejo.
export default function AsignacionDetalle({ id, onClose, onCambio, desdeTrabajo = false }) {
  const { notify } = useNotification();
  const { user, canManageTrabajos, hasPermission } = useAuth();
  // El recorrido es el dato del mapa de flota mirado hacia atrás: mismo acceso
  // que /flota (VehicleHistory usa la misma condición). Lo que manda es el backend.
  const puedeVerMapa = hasPermission(PERMISSIONS.VER_MAPA_FLOTA);
  const [asig,    setAsig]    = useState(null);
  const [loading, setLoading] = useState(true);
  const [lightbox, setLightbox] = useState(null);
  // La revisión de inicio y la de fin se abren a pantalla completa encima de
  // este panel, con `?paso=inicio|fin` puesto con push: el «atrás» del móvil
  // vuelve a este detalle, no fuera del trabajo. Solo si lo abrió la app: un
  // enlace con `?paso=` no salta a mitad de un flujo. Se salga como se salga
  // (también con «atrás» o «Cancelar») se recarga: puede haber guardado algo. Sin
  // terminar, en silencio: cancelar no debe parpadear ni perder el scroll
  const pasoTerminado = useRef(false);
  const [paso, abrirPaso, cerrarPaso] = usePanelEnUrl('paso', { soloDesdeLaApp: true, alCerrar: () => {
    const silencioso = !pasoTerminado.current;
    pasoTerminado.current = false;
    load({ silencioso });
  } });
  const showInicio = paso === 'inicio';
  const showFin    = paso === 'fin';
  const [showEditar, setShowEditar] = useState(false);
  const [registrandoLlegada, setRegistrandoLlegada] = useState(false);
  // Solo personal (v43): el inicio es un botón, sin asistente de fotos
  const [iniciando, setIniciando] = useState(false);
  const [registrandoFinServicio, setRegistrandoFinServicio] = useState(false);
  const [motivoFin, setMotivoFin] = useState('');
  // Aviso del motivo: solo tras intentar enviarlo, nunca mientras se escribe.
  const [avisoMotivoFin, setAvisoMotivoFin] = useState(null);
  // El servidor exigió el motivo aunque el reloj del móvil decía que ya era la
  // hora prevista: se enseña el campo igual.
  const [forzarMotivo, setForzarMotivo] = useState(false);
  // Jornadas por día (v39): qué jornada se está fichando y su motivo de fin
  const [fichandoJornada, setFichandoJornada] = useState(false);
  const [motivoJornada, setMotivoJornada] = useState('');
  const [avisoMotivoJornada, setAvisoMotivoJornada] = useState(null);
  const [forzarMotivoJornada, setForzarMotivoJornada] = useState(false);
  // «Finalizar asignación» con jornadas aún por fichar: se confirma antes
  const [confirmarFinConJornadas, setConfirmarFinConJornadas] = useState(false);
  // Y con eventos de la cadena (v61) sin marcar: se avisa antes de cerrar
  const [confirmarFinSinEventos, setConfirmarFinSinEventos] = useState(false);
  const ahora = useAhora();
  const [showIncForm, setShowIncForm] = useState(false);
  const emptyIncForm = { tipo: 'dano_exterior', gravedad: 'leve', descripcion: '', responsable_user_id: '' };
  const [incForm, setIncForm] = useState(emptyIncForm);
  const [savingInc, setSavingInc] = useState(false);
  const [users, setUsers] = useState([]);

  const puedeGestionar = canManageTrabajos();

  const load = ({ silencioso = false } = {}) => {
    if (!silencioso) setLoading(true);
    asignacionesService.get(id)
      .then(setAsig)
      .catch(() => { if (!silencioso) notify.error('Error al cargar la asignación'); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, [id]);

  // Al terminar un asistente: cerrarlo ya recarga (`alCerrar`). Si un «atrás» lo
  // cerró mientras aún subía fotos, no queda nada que cerrar y se recarga aquí
  const pasoAbierto = useRef(paso);
  pasoAbierto.current = paso;
  // (si lo abierto ahora es el OTRO asistente, no se toca: se perdería lo hecho)
  const terminarPaso = (cual) => {
    if (pasoAbierto.current === cual) { pasoTerminado.current = true; cerrarPaso(); }
    else if (!pasoAbierto.current) load();
  };

  // La primera ficha de cada `id` no es un cambio; las siguientes, sí
  const onCambioRef = useRef(onCambio);
  onCambioRef.current = onCambio;
  const idVisto = useRef(null);
  useEffect(() => {
    if (!asig) return;
    if (idVisto.current === asig.id) onCambioRef.current?.();
    idVisto.current = asig.id;
  }, [asig]);

  // Empleados a los que se puede atribuir una incidencia (solo admin/gestor)
  useEffect(() => {
    if (!puedeGestionar) return;
    usersService.list({ limit: 300 })
      .then(r => setUsers(r.data || []))
      .catch(() => {/* el selector queda vacío; no bloquea el resto del detalle */});
  }, [puedeGestionar]);

  const handleCrearIncidencia = async (e) => {
    e.preventDefault();
    if (!incForm.descripcion.trim()) return;
    setSavingInc(true);
    try {
      await asignacionesService.crearIncidencia(id, {
        tipo:        incForm.tipo,
        gravedad:    incForm.gravedad,
        descripcion: incForm.descripcion.trim(),
        ...(incForm.responsable_user_id
          ? { responsable_user_id: parseInt(incForm.responsable_user_id) }
          : {}),
      });
      const destino = incForm.responsable_user_id
        ? (users.find(u => String(u.id) === incForm.responsable_user_id)
            ? nombreCompleto(users.find(u => String(u.id) === incForm.responsable_user_id))
            : 'el empleado seleccionado')
        : asig.responsable_nombre;
      notify.success(`Incidencia asignada a ${destino}`);
      setShowIncForm(false);
      setIncForm(emptyIncForm);
      load();
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al registrar la incidencia');
    } finally {
      setSavingInc(false);
    }
  };

  // «Inicio evento/servicio»: la hora la pone el servidor, no el móvil.
  // «Inicio de la asignación» de una de solo personal (v43): sin fotos, el
  // asistente de inicio no tiene nada que enseñar; se marca directamente.
  const handleInicioSinAmbulancia = async () => {
    setIniciando(true);
    try {
      setAsig(await asignacionesService.activar(id));
      notify.success('Inicio registrado');
    } catch (err) {
      notify.error(err.response?.data?.message || 'No se pudo registrar el inicio');
    } finally {
      setIniciando(false);
    }
  };

  // En una cadena de trabajos encadenados (v61) el botón actúa sobre el evento
  // que toca (`objetivo`: la raíz o un tramo) y se recarga la ficha de ésta
  const llamarEvento = async (llamada) => {
    const idEvento = objetivo?.id ?? id;
    const actualizada = await llamada(idEvento);
    setAsig(idEvento === id ? actualizada : await asignacionesService.get(id));
  };

  const handleLlegada = async () => {
    setRegistrandoLlegada(true);
    try {
      await llamarEvento(idEvento => asignacionesService.registrarLlegada(idEvento));
      notify.success('Inicio evento/servicio registrado');
    } catch (err) {
      notify.error(err.response?.data?.message || 'No se pudo registrar la llegada');
    } finally {
      setRegistrandoLlegada(false);
    }
  };

  // «Fin evento/servicio»: la inversa de la llegada, al terminar en el
  // evento y antes de volver a base. También la hora la pone el servidor. Se
  // dice «evento» para no confundirla con «Finalizar asignación» (el cierre).
  // Si se pulsa antes de fecha_fin hay que escribir el motivo: se pide aquí y
  // no al finalizar la asignación (el servidor vuelve a comprobarlo con su reloj).
  const handleFinServicio = async () => {
    const fallo = finAnticipado && errorMotivo(motivoFin);
    if (fallo) { setAvisoMotivoFin(fallo); return; }
    setRegistrandoFinServicio(true);
    try {
      await llamarEvento(idEvento => asignacionesService.registrarFinServicio(idEvento, finAnticipado ? motivoFin.trim() : null));
      setMotivoFin('');
      setForzarMotivo(false);
      notify.success('Fin del evento/servicio registrado');
    } catch (err) {
      if (err.response?.data?.errors?.some(e => e.field === 'motivo_fin')) setForzarMotivo(true);
      notify.error(err.response?.data?.message || 'No se pudo registrar el fin del evento/servicio');
    } finally {
      setRegistrandoFinServicio(false);
    }
  };

  // «Inicio de jornada» / «Fin de jornada» (v39). La hora la pone el
  // servidor; el motivo, solo si termina más de 30 min antes de lo previsto
  // (el servidor lo vuelve a mirar con su reloj y, si discrepa, pide el campo).
  const handleInicioJornada = async (jornada) => {
    setFichandoJornada(true);
    try {
      setAsig(await asignacionesService.iniciarJornada(id, jornada.id));
      notify.success('Jornada iniciada');
    } catch (err) {
      // 409: el horario cambió o la jornada se cerró sola; lo que hay en
      // pantalla ya no vale, se recarga en vez de pedírselo al técnico (y el
      // aviso lo dice así, no «recarga la ficha»)
      if (err.response?.status === 409) {
        notify.warning(`El horario de ${asig?.solo_personal ? 'este grupo' : 'esta ambulancia'} ha cambiado: la ficha se ha actualizado. Revisa la jornada y vuelve a pulsar.`);
        load();
      } else {
        notify.error(err.response?.data?.message || 'No se pudo iniciar la jornada');
      }
    } finally {
      setFichandoJornada(false);
    }
  };
  const handleFinJornada = async (jornada, pideMotivo) => {
    const fallo = pideMotivo && errorMotivo(motivoJornada);
    if (fallo) { setAvisoMotivoJornada(fallo); return; }
    setFichandoJornada(true);
    try {
      setAsig(await asignacionesService.finalizarJornada(id, jornada.id, pideMotivo ? motivoJornada.trim() : null));
      setMotivoJornada('');
      setForzarMotivoJornada(false);
      notify.success('Jornada terminada');
    } catch (err) {
      if (err.response?.data?.errors?.some(e => e.field === 'motivo_fin')) setForzarMotivoJornada(true);
      if (err.response?.status === 409) {
        notify.warning(`${err.response?.data?.message?.includes('se cerró sola') ? 'Esta jornada se cerró sola al iniciar la siguiente'
          : `El horario de ${asig?.solo_personal ? 'este grupo' : 'esta ambulancia'} ha cambiado`}: la ficha se ha actualizado.`);
        load();
      } else {
        notify.error(err.response?.data?.message || 'No se pudo terminar la jornada');
      }
    } finally {
      setFichandoJornada(false);
    }
  };

  // Evidencias indexadas por (momento, tipo)
  const evInicio = {};
  const evFin    = {};
  const evGeneral = [];
  asig?.evidencias?.forEach(e => {
    if (e.momento === 'inicio') evInicio[e.tipo_imagen] = e;
    else if (e.momento === 'fin') evFin[e.tipo_imagen] = e;
    else evGeneral.push(e);
  });

  // Cuándo se tomó cada tanda de fotos. Las miniaturas solo llevan la hora, así
  // que el día tiene que salir aquí: una tanda puede no caer en la fecha
  // prevista de la asignación.
  const rangoFotos = (evs) => {
    const fechas = evs.map(e => e.uploaded_at).filter(Boolean).sort();
    if (!fechas.length) return null;
    const desde = formatDateTime(fechas[0]);
    const hasta = formatHora(fechas[fechas.length - 1]);
    // La comparación va sobre lo que se pinta, no sobre el instante: una tanda
    // de siete fotos seguidas cae en el mismo minuto y «23:22 – 23:22» sobra.
    return { desde, hasta: hasta === desde.slice(-5) ? null : hasta };
  };
  const rangoInicio = rangoFotos(Object.values(evInicio));
  // Fotos de inicio subidas más de N min después de «Inicio de la asignación»: ya
  // no enseñan la ambulancia al recogerla. Lo calcula el backend
  // (`fotos_inicio_tarde`, `ev.tardia`) y solo lo ve gestión: al técnico no le
  // sirve de nada y la marca es para quien revisa la evidencia.
  const inicioTarde = puedeGestionar ? asig?.fotos_inicio_tarde : null;
  const rangoFin    = rangoFotos(Object.values(evFin));

  const incidencias = asig?.incidencias || [];

  // Iniciar y finalizar es de los responsables (o de quien gestiona). El
  // personal ve la asignación pero no la mueve; el backend lo rechaza igual.
  // Solo personal (v43): sin ambulancia; también la opera cualquier
  // coordinador del trabajo («activa y finaliza el coordinador»), como el
  // backend (`puedeOperar`)
  const sinAmbulancia  = !!asig?.solo_personal;
  const coordinaTrabajo = esCoordinadorDe(asig?.trabajo, user?.id);
  const miRol          = rolEnAsignacion(asig, user?.id);
  const soyResponsable = miRol === 'responsable' || canManageTrabajos() || (sinAmbulancia && coordinaTrabajo);
  const soloPersonal   = miRol === 'personal' && !soyResponsable;
  // Cualquier coordinador del trabajo ve la ambulancia entera pero no la opera (D2)
  const soloCoordina   = !miRol && !canManageTrabajos() && !sinAmbulancia && coordinaTrabajo;
  const finalizada     = asig?.estado === 'finalizada' || asig?.estado === 'cancelada';
  // Falta la revisión de material de inicio (v50): cuenta como inicio incompleto
  const faltaRevisionMaterial = revisionInicioPendiente(asig);
  // …y es lo siguiente: la mecánica va antes (solo para los textos de la tarjeta)
  const tocaRevision = tocaRevisionMaterial(asig);
  const inicioIncompleto = (asig?.progreso?.inicio && !asig.progreso.inicio.completo) || faltaRevisionMaterial;
  // Trabajos encadenados (v61): una raíz lleva eventos de otros trabajos y un
  // tramo es solo un evento dentro de la salida de la raíz (sin fotos ni cierre propios)
  const esTramo     = !!asig?.tramo_de;
  const eventos     = eventosDeLaCadena(asig);
  const conTramos   = !esTramo && (asig?.tramos || []).length > 0;
  const objetivo    = esTramo ? eventos.find(e => e.id === asig.id) : conTramos ? eventoActual(eventos) : null;
  const identRaiz   = asig?.raiz?.trabajo_identificador || `#${asig?.tramo_de}`;
  const raizEmpezada = esTramo && asig.raiz?.estado === 'activa' && !!asig.raiz.inicio_real_at
    && asig.raiz.progreso?.inicio?.completo !== false && !asig.raiz.revision_material?.inicio_pendiente;
  const otroAbierto = esTramo ? eventoAbierto(eventos, asig.id) : null;
  const sinTerminar = eventosSinTerminar(asig);
  const puedeInicio      = soyResponsable && !finalizada && inicioIncompleto && !sinAmbulancia && !esTramo;
  // «Continuar sin fotos» (v77): con el permiso y yendo en ESTA asignación
  const puedeOmitirFotos = hasPermission(PERMISSIONS.OMITIR_FOTOS_VEHICULO) && !!miRol && !sinAmbulancia && !esTramo;
  // Mecánica guardada y carrocería pendiente: las fotos de inicio van en dos tandas
  const soloFaltaCarroceria = faltaSoloCarroceria(asig?.progreso?.inicio);
  // Sin ambulancia no hay fotos: «Inicio» es solo el botón, con la misma
  // media hora de margen que el asistente
  const faltaInicioSinAmbulancia = sinAmbulancia && soyResponsable && !finalizada && !asig?.inicio_real_at;
  const prontoSinAmbulancia = faltaInicioSinAmbulancia && esProntoParaIniciar(asig?.fecha_inicio, ahora);
  // Tras las fotos de inicio va el desplazamiento; al llegar se pulsa
  // «Inicio evento/servicio». Es OPCIONAL a propósito: quien se olvide tiene que
  // poder cerrar igual, así que «Finalizar» no espera por ella (§6.1 del mapa).
  // Con horario por días (v39), la jornada sustituye a la pareja del evento
  const conJornadas      = (asig?.jornadas || []).length > 0;
  const faltaLlegada     = esTramo
    ? soyResponsable && !finalizada && !asig.llegada_servicio_at
    : conTramos
      ? soyResponsable && asig?.estado === 'activa' && !inicioIncompleto && !!asig?.inicio_real_at
        && !!objetivo && !objetivo.llegada
      : soyResponsable && asig?.estado === 'activa' && !inicioIncompleto && !conJornadas
        && !!asig?.inicio_real_at && !asig?.llegada_servicio_at;
  // Y al terminar en el sitio, «Fin evento/servicio». Solo tras la llegada (sin
  // ella no hay tiempo en el sitio que medir) e igual de opcional.
  const faltaFinServicio = conTramos
    ? soyResponsable && asig?.estado === 'activa' && !!objetivo?.llegada && !objetivo.fin
    : soyResponsable && asig?.estado === 'activa' && !conJornadas
      && !!asig?.llegada_servicio_at && !asig?.fin_servicio_at;
  // Con evento en el trabajo (v42), su fin; si no, el de la ambulancia
  const finPrevistoEvento = conTramos && objetivo ? objetivo.previsto_fin : finEventoPrevisto(asig);
  const finAnticipado    = faltaFinServicio && (forzarMotivo || new Date() < new Date(finPrevistoEvento));
  // En una cadena, de qué trabajo es el evento que se marca
  const tituloEvento     = conTramos && objetivo
    ? ` · ${[objetivo.identificador, objetivo.nombre && `«${objetivo.nombre}»`].filter(Boolean).join(' ')}` : '';
  // Qué jornada toca: solo con la asignación iniciada y sus fotos de inicio
  const jornadaAhora     = conJornadas && soyResponsable && asig?.estado === 'activa'
                           && !!asig?.inicio_real_at && !inicioIncompleto
                           ? accionJornada(asig.jornadas, ahora) : { principal: null };
  const motivoJornadaPedido = jornadaAhora.principal === 'fin'
    && (forzarMotivoJornada || finJornadaAnticipado(jornadaAhora.abierta, ahora));
  // Con una jornada abierta no se finaliza (el backend da 400): primero su «Fin de jornada»
  // Sin ambulancia, como con ella: hasta el inicio no se ofrece (allí lo
  // impiden las fotos de inicio; aquí, el propio botón)
  const puedeFin         = soyResponsable && !finalizada && !inicioIncompleto && !jornadaAhora.abierta
                           && !faltaInicioSinAmbulancia && !esTramo;
  // Las que aún no han terminado y nadie ha fichado: finalizar ahora las deja
  // sin hacer. Es fácil pulsarlo el primer día por error (lo vio la prueba
  // local del 2026-10-18), así que se pide confirmación.
  const jornadasPendientes = (asig?.jornadas || []).filter(j => !j.inicio_real_at && new Date(j.fin) > ahora);

  return (
    <div className="fixed inset-0 z-50 flex">
      {/* Overlay */}
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />

      {/* Panel derecho */}
      <div className="relative ml-auto w-full max-w-xl bg-superficie h-full shadow-2xl flex flex-col overflow-y-auto animate-slide-up pb-[var(--safe-bottom)] safe-x">
        {/* Header */}
        <div className="sticky top-0 bg-superficie border-b border-neutral-100 px-5 pt-[calc(1rem+var(--safe-top))] pb-4 flex items-center justify-between z-10">
          <div>
            <h2 className="font-semibold text-neutral-900">Detalle de asignación #{id}</h2>
            {asig && (
              <span className={`text-xs ${estadoVisible(asig).clase}`}>
                {estadoVisible(asig).texto}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
          {/* Gestión puede editar mientras siga abierta, también ya activa y
              con las fotos de inicio subidas: cambiar el equipo, el
              responsable o las notas no toca la evidencia (§6.1 del mapa). */}
          {asig && puedeGestionar && !finalizada && (
            <button onClick={() => setShowEditar(true)} className="btn-secondary btn-sm">
              Editar
            </button>
          )}
          <button onClick={onClose} aria-label="Cerrar" className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-600 hover:bg-neutral-100">
            <svg className="w-5 h-5" viewBox="0 0 20 20" fill="currentColor">
              <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
            </svg>
          </button>
          </div>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center text-neutral-400">Cargando…</div>
        ) : !asig ? (
          <div className="flex-1 flex items-center justify-center text-neutral-400">No encontrado</div>
        ) : (
          <div className="flex-1 p-5 space-y-6">
            {/* Lo primero, qué está hecho y qué toca: la barra de pasos y, debajo,
                la acción del momento. Antes la acción iba tras una docena de
                datos y en el móvil había que bajar a buscarla. */}
            <PasosAsignacion asig={asig} />

            {/* Quien va en el equipo ve la asignación, pero no la mueve */}
            {soloPersonal && !finalizada && (
              <div className="card bg-neutral-50 border-neutral-200 text-sm text-neutral-600">
                {sinAmbulancia ? (
                  <>Vas en el <strong>equipo</strong> de este grupo. Lo inician y lo finalizan
                  sus responsables o el {coordinaComoConductor(asig.trabajo) ? 'conductor' : 'coordinador'} del trabajo.</>
                ) : (
                  <>Vas en el <strong>equipo</strong> de esta ambulancia. Solo los
                  responsables pueden iniciarla, documentar el vehículo y finalizarla.</>
                )}
              </div>
            )}

            {/* Solo personal (v43): el inicio, sin fotos */}
            {faltaInicioSinAmbulancia && (
              <div className="card bg-warn-50 border-warn-200 border-2 space-y-2" data-testid="inicio-sin-ambulancia">
                <div>
                  <p className="font-semibold text-warn-700 text-sm">Inicio de la asignación</p>
                  <p className="text-xs text-warn-700 mt-0.5">
                    Púlsalo al empezar: se guarda la hora real. Sin ambulancia no hay fotos ni km.
                  </p>
                </div>
                <button onClick={handleInicioSinAmbulancia} disabled={iniciando || prontoSinAmbulancia}
                  className="btn-primary w-full">
                  {iniciando ? 'Registrando…'
                    : prontoSinAmbulancia ? `Desde ${formatDateTime(inicioServicioPermitidoDesde(asig.fecha_inicio))}`
                    : 'Inicio de la asignación'}
                </button>
              </div>
            )}
            {soloCoordina && !finalizada && (
              <div className="card bg-neutral-50 border-neutral-200 text-sm text-neutral-600">
                {coordinaComoConductor(asig.trabajo) ? 'Eres el conductor de este trabajo' : 'Coordinas este trabajo'}: ves la ambulancia, pero la operan sus responsables.
              </div>
            )}

            {/* Lo que toca: el inicio. Sin pulsar todavía, el asistente empieza
                por el botón «Inicio de la asignación»; pulsado, solo quedan fotos. */}
            {puedeInicio && (
              <div className="card bg-warn-50 border-warn-200 border-2 space-y-2">
                <div className="flex items-start gap-3">
                  <div className="flex-1">
                    <p className="font-semibold text-warn-700 text-sm">
                      {!asig.inicio_real_at ? 'Inicio de la asignación'
                        : tocaRevision ? 'Falta la revisión de material'
                        : soloFaltaCarroceria ? 'Faltan las fotos de la carrocería'
                        : 'Faltan fotos de inicio'}
                    </p>
                    <p className="text-xs text-warn-700 mt-0.5">
                      {!asig.inicio_real_at
                        ? 'En base, al recoger la ambulancia: márcalo y documenta su estado con las fotos'
                        : tocaRevision
                          ? 'Hazla antes de salir: marca lo que está en la ambulancia'
                        : soloFaltaCarroceria
                          ? 'La revisión mecánica ya está guardada. Con la ambulancia fuera, haz las cuatro caras'
                          : 'Antes de poder finalizar, documenta el estado del vehículo al recibirlo'}
                      {!tocaRevision && <>{' '}({asig.progreso?.inicio?.completado || 0}/{asig.progreso?.inicio?.total || 7}).</>}
                    </p>
                  </div>
                  <button
                    onClick={() => abrirPaso('inicio')}
                    className="btn-primary text-xs whitespace-nowrap"
                  >
                    {!asig.inicio_real_at ? 'Empezar' : tocaRevision ? 'Revisar material' : soloFaltaCarroceria ? 'Hacer fotos' : 'Subir ahora'}
                  </button>
                </div>
              </div>
            )}

            {/* Un trabajo encadenado (v61): la salida, las fotos y el cierre van en la raíz */}
            {esTramo && !finalizada && (
              <div className="card bg-neutral-50 border-neutral-200 text-sm text-neutral-700 space-y-1"
                data-testid="aviso-tramo">
                <p>
                  La salida, las fotos y el cierre van en la asignación de la ambulancia ({identRaiz}).
                </p>
                {asig.raiz && (
                  <Link to={rutaAsignacion({ id: asig.raiz.id, trabajo_id: asig.raiz.trabajo_id }, true)}
                    className="text-xs font-medium text-primary-600 hover:underline">
                    Ir a la salida →
                  </Link>
                )}
              </div>
            )}

            {/* Fotos de inicio hechas: al llegar al punto del servicio */}
            {faltaLlegada && (
              <div className="card bg-primary-50 border-primary-200 border-2 space-y-3">
                <div>
                  <p className="font-semibold text-primary-800 text-sm">¿Has llegado al evento/servicio?{tituloEvento}</p>
                  <p className="text-xs text-primary-800 mt-0.5">
                    Púlsalo al llegar al lugar donde se interviene: se guarda la hora real a la
                    que empieza el servicio en el sitio.
                    {sinAmbulancia
                      ? ' Si ya estás allí, púlsalo ahora.'
                      : ' No es el inicio de la asignación, que ya se marcó en base con las fotos.'}
                  </p>
                </div>
                {conTramos && objetivo && (
                  <p className="text-xs text-primary-800" data-testid="siguiente-evento">
                    Siguiente: {textoTramo(objetivo)}
                  </p>
                )}
                {esTramo && (!raizEmpezada || otroAbierto) && (
                  <p className="text-xs text-warn-700" data-testid="tramo-bloqueado">
                    {otroAbierto
                      ? `Primero finaliza el evento anterior (${otroAbierto.identificador})`
                      : `Primero hay que iniciar la asignación de la ambulancia en ${identRaiz}`}
                  </p>
                )}
                <button
                  onClick={handleLlegada}
                  disabled={registrandoLlegada || (esTramo && (!raizEmpezada || !!otroAbierto))}
                  className="btn-primary w-full"
                >
                  {registrandoLlegada ? 'Registrando…' : 'Inicio evento/servicio'}
                </button>
              </div>
            )}

            {/* Tras la llegada: al terminar en el sitio, antes de volver a base */}
            {faltaFinServicio && (
              <div className="card bg-primary-50 border-primary-200 border-2 space-y-3">
                <div>
                  <p className="font-semibold text-primary-800 text-sm">¿Has terminado en el evento/servicio?{tituloEvento}</p>
                  <p className="text-xs text-primary-800 mt-0.5">
                    {sinAmbulancia ? (
                      <>Púlsalo al terminar en el lugar donde se interviene. Después, «Finalizar
                      asignación» cierra el servicio con el material utilizado.</>
                    ) : (
                      <>Púlsalo al abandonar el lugar donde se interviene, antes de volver a base.
                      No es el fin de la asignación: esa se cierra después, en base, con las
                      fotos de fin.</>
                    )}
                  </p>
                </div>
                {finAnticipado && (
                  <div>
                    <p className="text-xs text-warn-600 mb-1">
                      Estaba previsto hasta el {formatDateTime(finPrevistoEvento)}. Terminas antes de esa hora.
                    </p>
                    <label className="label">Motivo <span className="text-bad-500">*</span></label>
                    <textarea
                      className="input resize-none" rows={3}
                      placeholder="Explica por qué terminas antes de lo previsto"
                      value={motivoFin} onChange={e => { setMotivoFin(e.target.value); setAvisoMotivoFin(null); }}
                    />
                    {avisoMotivoFin && <p className="text-xs text-bad-500 mt-1">{avisoMotivoFin}</p>}
                  </div>
                )}
                <button
                  onClick={handleFinServicio}
                  disabled={registrandoFinServicio || (finAnticipado && !motivoFin.trim())}
                  className="btn-primary w-full"
                >
                  {registrandoFinServicio ? 'Registrando…' : 'Fin evento/servicio'}
                </button>
              </div>
            )}

            {/* Jornadas por día (v39): la de ahora, con su botón */}
            {jornadaAhora.principal === 'inicio' && (
              <div className="card bg-primary-50 border-primary-200 border-2 space-y-3" data-testid="jornada-inicio">
                <div>
                  <p className="font-semibold text-primary-800 text-sm">Jornada · {textoJornada(jornadaAhora.siguiente)}</p>
                  <p className="text-xs text-primary-800 mt-0.5">
                    Púlsalo al empezar la jornada en el sitio: se guarda la hora real.
                  </p>
                  {jornadaAhora.abierta && (
                    <p className="text-xs text-warn-700 mt-1">
                      La jornada del {textoJornada(jornadaAhora.abierta)} sigue abierta: al iniciar esta se
                      cerrará sola a su hora prevista y quedará marcada para revisar.
                    </p>
                  )}
                </div>
                <button onClick={() => handleInicioJornada(jornadaAhora.siguiente)} disabled={fichandoJornada}
                  className="btn-primary w-full">
                  {fichandoJornada ? 'Registrando…' : 'Inicio de jornada'}
                </button>
                {/* Quien terminó la anterior unos minutos tarde la cierra él,
                    con su hora real, en vez de dejar que se cierre sola */}
                {jornadaAhora.abierta && (
                  <button onClick={() => handleFinJornada(jornadaAhora.abierta, false)} disabled={fichandoJornada}
                    className="btn-secondary w-full" data-testid="fin-jornada-anterior">
                    Fin de jornada de la anterior ({textoJornada(jornadaAhora.abierta)})
                  </button>
                )}
              </div>
            )}
            {jornadaAhora.principal === 'fin' && (
              <div className="card bg-primary-50 border-primary-200 border-2 space-y-3" data-testid="jornada-fin">
                <div>
                  <p className="font-semibold text-primary-800 text-sm">Jornada en curso · {textoJornada(jornadaAhora.abierta)}</p>
                  <p className="text-xs text-primary-800 mt-0.5">
                    Iniciada a las {formatHora(jornadaAhora.abierta.inicio_real_at)}. Púlsalo al terminar la
                    jornada en el sitio{jornadaAhora.siguiente || sinAmbulancia ? '' : ', antes de volver a base'}.
                  </p>
                </div>
                {motivoJornadaPedido && (
                  <div>
                    <p className="text-xs text-warn-600 mb-1">
                      Estaba prevista hasta las {formatHora(jornadaAhora.abierta.fin)}. Terminas antes de esa hora.
                    </p>
                    <label className="label">Motivo <span className="text-bad-500">*</span></label>
                    <textarea className="input resize-none" rows={3}
                      placeholder="Explica por qué terminas antes de lo previsto"
                      value={motivoJornada}
                      onChange={e => { setMotivoJornada(e.target.value); setAvisoMotivoJornada(null); }} />
                    {avisoMotivoJornada && <p className="text-xs text-bad-500 mt-1">{avisoMotivoJornada}</p>}
                  </div>
                )}
                <button onClick={() => handleFinJornada(jornadaAhora.abierta, motivoJornadaPedido)}
                  disabled={fichandoJornada || (motivoJornadaPedido && !motivoJornada.trim())}
                  className="btn-primary w-full">
                  {fichandoJornada ? 'Registrando…' : 'Fin de jornada'}
                </button>
              </div>
            )}
            {jornadaAhora.principal === 'esperar' && (
              <div className="card bg-neutral-50 border-neutral-200 space-y-2" data-testid="jornada-esperar">
                <p className="text-sm text-neutral-700">
                  Siguiente jornada: <strong>{textoJornada(jornadaAhora.siguiente)}</strong>
                </p>
                <button disabled className="btn-secondary w-full">
                  Inicio de jornada · desde {formatDateTime(inicioJornadaDesde(jornadaAhora.siguiente))}
                </button>
              </div>
            )}

            {/* Un solo botón principal cada vez: mientras esté por marcar el
                evento/servicio, ese es el azul y «Finalizar» queda en secundario.
                Sigue ahí porque el evento es opcional (§6.1): quien lo olvidó
                tiene que poder cerrar igual. */}
            {puedeFin && (
              <div className="flex gap-2">
                <button onClick={() => (jornadasPendientes.length ? setConfirmarFinConJornadas(true)
                    : sinTerminar.length ? setConfirmarFinSinEventos(true) : abrirPaso('fin'))}
                  className={`${faltaLlegada || faltaFinServicio || jornadaAhora.principal || faltaInicioSinAmbulancia ? 'btn-secondary' : 'btn-primary'} flex-1`}>
                  Finalizar asignación
                </button>
              </div>
            )}

            {/* Su trabajo (v33): lo ve todo el que va en la ambulancia */}
            {asig.trabajo && (
              <div className="card bg-neutral-50 border-neutral-200 space-y-1" data-testid="trabajo-de-asignacion">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-neutral-400 text-xs">Trabajo</p>
                    <p className="font-medium text-neutral-900">{asig.trabajo.nombre}</p>
                  </div>
                  {!desdeTrabajo && (
                    <Link to={`/trabajos/${asig.trabajo.id}?asignacion=${asig.id}`}
                      className="text-xs font-medium text-primary-600 hover:underline whitespace-nowrap">
                      Ver trabajo →
                    </Link>
                  )}
                </div>
                {textoEvento(asig.trabajo) && (
                  <p className="text-xs text-neutral-700" data-testid="evento-trabajo">
                    Evento {textoEvento(asig.trabajo)}
                  </p>
                )}
                {asig.trabajo.ubicacion && (
                  <p className="text-xs text-neutral-600">{asig.trabajo.ubicacion}</p>
                )}
                <EnlaceMaps trabajo={asig.trabajo} />
                {asig.trabajo.telefono_contacto && (
                  <p className="text-xs text-neutral-500 flex items-center gap-2 flex-wrap">
                    Contacto del servicio/paciente:
                    <TelefonoContacto telefono={asig.trabajo.telefono_contacto} />
                  </p>
                )}
                {asig.trabajo.descripcion && (
                  <p className="text-sm text-neutral-700 whitespace-pre-line">{asig.trabajo.descripcion}</p>
                )}
                {coordinadoresDe(asig.trabajo).length > 0 && (
                  <p className="text-xs text-neutral-500">
                    {coordinaComoConductor(asig.trabajo)
                      ? (coordinadoresDe(asig.trabajo).length > 1 ? 'Conductores del trabajo:' : 'Conductor del trabajo:')
                      : (coordinadoresDe(asig.trabajo).length > 1 ? 'Coordinan' : 'Coordina')}{' '}
                    {nombresDe(coordinadoresDe(asig.trabajo))}
                  </p>
                )}
              </div>
            )}

            {/* Material gastado durante el servicio (v67, §2.10): lo apuntan los de
                la ambulancia por tandas; el coordinador lo ve. Un tramo encadenado
                lo apunta en la salida (la raíz). */}
            {!esTramo && (asig.inicio_real_at || finalizada) && (miRol || canManageTrabajos() || coordinaTrabajo) && (
              <TarjetaGasto key={asig.id} asignacion={asig} ambulancia={sinAmbulancia ? null : asig.vehiculo_alias} />
            )}

            {/* Info general */}
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-neutral-400 text-xs mb-0.5">Vehículo</p>
                {sinAmbulancia ? (
                  <p className="font-medium text-neutral-900" data-testid="sin-ambulancia">Solo personal</p>
                ) : (<>
                  <p className="font-medium text-neutral-900">{asig.vehiculo_alias}</p>
                  <p className="text-neutral-500 text-xs data">{asig.matricula}</p>
                </>)}
              </div>
              <div>
                <p className="text-neutral-400 text-xs mb-0.5">
                  {etiquetaQuienLleva(asig, asig.responsables?.length || 0)}
                </p>
                {(asig.responsables?.length ? asig.responsables : [{
                  id: asig.user_id, nombre: asig.responsable_nombre, username: asig.responsable_username,
                }]).map(r => (
                  <div key={r.id}>
                    <p className="font-medium text-neutral-900">{nombreMiembro(r)}</p>
                    <p className="text-neutral-500 text-xs">@{r.username}</p>
                  </div>
                ))}
              </div>
              {asig.personal?.length > 0 && (
                <div className="col-span-2">
                  <p className="text-neutral-400 text-xs mb-0.5">Equipo</p>
                  <p className="text-neutral-900">
                    {asig.personal.map(nombreMiembro).join(', ')}
                  </p>
                </div>
              )}
              <div>
                <p className="text-neutral-400 text-xs mb-0.5">{sinAmbulancia ? 'Inicio previsto' : 'Inicio previsto en base'}</p>
                <p className="text-neutral-900">{formatDateTime(asig.fecha_inicio)}</p>
              </div>
              <div>
                <p className="text-neutral-400 text-xs mb-0.5">{sinAmbulancia ? 'Fin previsto' : 'Fin previsto en base'}</p>
                <p className="text-neutral-900">{formatDateTime(asig.fecha_fin)}</p>
              </div>
              {/* Las dos horas reales van en pareja, debajo de las previstas, para
                  que se lean en columna. `finalizado_at` lo sella el cierre del
                  técnico; sin él había que deducir la hora de las fotos de fin. */}
              {(asig.inicio_real_at || asig.finalizado_at) && (
                <>
                  {/* En un tramo (v61) el inicio ES la llegada y el cierre es el de la raíz */}
                  {!esTramo && <>
                  <div>
                    <p className="text-neutral-400 text-xs mb-0.5">{sinAmbulancia ? 'Inicio de la asignación' : 'Inicio en base'}</p>
                    <p className="text-neutral-900">{asig.inicio_real_at ? formatDateTime(asig.inicio_real_at) : '—'}</p>
                  </div>
                  <div>
                    <p className="text-neutral-400 text-xs mb-0.5">{sinAmbulancia ? 'Fin de la asignación' : 'Fin en base'}</p>
                    <p className="text-neutral-900">{asig.finalizado_at ? formatDateTime(asig.finalizado_at) : '—'}</p>
                  </div>
                  </>}
                  {/* Hora a la que se llegó al punto del servicio: el trabajo
                      en el sitio empieza aquí, no en el «Inicio de la asignación».
                      Con jornadas por día (v39) no se usa: van en su lista, abajo. */}
                  {!conJornadas && <>
                  <div className="col-span-2">
                    <p className="text-neutral-400 text-xs mb-0.5">Inicio evento/servicio</p>
                    <p className="text-neutral-900">
                      {asig.llegada_servicio_at ? formatDateTime(asig.llegada_servicio_at) : '—'}
                      {asig.llegada_servicio_at && asig.inicio_real_at && !esTramo && (
                        <span className="text-neutral-500 text-xs ml-2">
                          ({duration(asig.inicio_real_at, asig.llegada_servicio_at)} desde el inicio)
                        </span>
                      )}
                    </p>
                  </div>
                  {/* Fin en el punto del servicio: de la llegada hasta aquí es
                      el tiempo en el sitio; de aquí al cierre, la vuelta. */}
                  <div className="col-span-2">
                    <p className="text-neutral-400 text-xs mb-0.5">Fin evento/servicio</p>
                    <p className="text-neutral-900">
                      {asig.fin_servicio_at ? formatDateTime(asig.fin_servicio_at) : '—'}
                      {asig.fin_servicio_at && asig.llegada_servicio_at && (
                        <span className="text-neutral-500 text-xs ml-2">
                          ({duration(asig.llegada_servicio_at, asig.fin_servicio_at)} en el evento)
                        </span>
                      )}
                    </p>
                    {/* Fin del evento pegado al cierre (probablemente pulsado
                        ya en base) o sin pulsar. Solo llega del backend a
                        administradores, gestores y superadmin que no van en la
                        ambulancia ni coordinan el trabajo (`revisar_fin_evento`);
                        aquí no se filtra nada más. */}
                    {asig.revisar_fin_evento && (
                      <div className="mt-1 rounded-lg border border-bad-200 bg-bad-50 px-3 py-2 text-xs text-bad-600"
                           data-testid="aviso-revisar-fin-evento">
                        <p className="font-semibold">A revisar</p>
                        {asig.revisar_fin_evento.motivo === 'sin_fin' ? (
                          <p>
                            Se finalizó la asignación sin pulsar «Fin evento/servicio»
                            {!asig.llegada_servicio_at && ' (tampoco consta el inicio del evento/servicio)'}.
                            No hay hora real de fin del evento.
                          </p>
                        ) : (
                          <p>
                            Se pulsó {asig.revisar_fin_evento.minutos} min antes de finalizar la asignación
                            (umbral: {asig.revisar_fin_evento.umbral_min} min). Probablemente ya en base:
                            la hora de fin del evento puede no ser la real.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                  </>}
                </>
              )}
              {conJornadas && <ListaJornadas jornadas={asig.jornadas} ahora={ahora} />}
              {eventos.length > 0 && <ListaEventos eventos={eventos} actualId={objetivo?.id} />}
              {/* «A revisar» con jornadas (v39): solo llega a la oficina, como el del evento */}
              {conJornadas && asig.revisar_fin_evento && (
                <div className="col-span-2 rounded-lg border border-bad-200 bg-bad-50 px-3 py-2 text-xs text-bad-600"
                     data-testid="aviso-revisar-jornadas">
                  <p className="font-semibold">A revisar</p>
                  {asig.revisar_fin_evento.motivo === 'jornada_sola' ? (
                    <p>
                      Una jornada se quedó sin «Fin de jornada» y se cerró sola a su hora prevista al iniciar
                      la siguiente: su hora de fin no es la real y sus horas no cuentan en el informe.
                    </p>
                  ) : (
                    <p>
                      El último «Fin de jornada» se pulsó {asig.revisar_fin_evento.minutos} min antes de finalizar
                      la asignación (umbral: {asig.revisar_fin_evento.umbral_min} min). Probablemente ya en base:
                      la hora de fin de esa jornada puede no ser la real.
                    </p>
                  )}
                </div>
              )}
              {!sinAmbulancia && (<>
              <div>
                <p className="text-neutral-400 text-xs mb-0.5">Km inicio</p>
                <p className="text-neutral-900">{asig.km_inicio != null ? `${asig.km_inicio.toLocaleString()} km` : '—'}</p>
              </div>
              <div>
                <p className="text-neutral-400 text-xs mb-0.5">Km fin</p>
                <p className="text-neutral-900">{asig.km_fin != null ? `${asig.km_fin.toLocaleString()} km` : '—'}</p>
              </div>
              </>)}
              {asig.motivo_fin && (
                <div className="col-span-2">
                  <p className="text-neutral-400 text-xs mb-0.5">Motivo de fin anticipado</p>
                  <p className="text-neutral-700 italic">{asig.motivo_fin}</p>
                </div>
              )}
              {/* Con tandas (v67) el texto sale de ellas y ya lo enseña «Material gastado» */}
              {asig.material_usado && !(asig.num_tandas_gasto > 0) && (
                <div className="col-span-2">
                  <p className="text-neutral-400 text-xs mb-0.5">Material utilizado</p>
                  <p className="text-neutral-700 whitespace-pre-line">{asig.material_usado}</p>
                </div>
              )}
              {asig.revision_material?.exigida && (asig.revision_material.inicio || asig.revision_material.fin || asig.revision_material.exenta) && (
                <div className="col-span-2 space-y-2" data-testid="bloque-revision-material">
                  <p className="text-neutral-400 text-xs mb-0.5">Revisión de material</p>
                  {asig.revision_material.inicio ? (
                    <ResumenRevisionMaterial titulo="Inicio" revision={asig.revision_material.inicio} />
                  ) : asig.revision_material.exenta && (
                    <p className="text-sm text-neutral-500">
                      Inicio: no se pedía (servicio ya en marcha al activarse la revisión)
                    </p>
                  )}
                  <ResumenRevisionMaterial titulo="Fin" revision={asig.revision_material.fin} />
                </div>
              )}
              {asig.comprobaciones_fin && (
                <div className="col-span-2" data-testid="bloque-comprobaciones-fin">
                  <p className="text-neutral-400 text-xs mb-0.5">Al dejar la ambulancia</p>
                  <ResumenComprobacionesFin comprobaciones={asig.comprobaciones_fin} />
                </div>
              )}
              {asig.notas && (
                <div className="col-span-2">
                  <p className="text-neutral-400 text-xs mb-0.5">Notas</p>
                  <p className="text-neutral-700">{asig.notas}</p>
                </div>
              )}
            </div>

            {/* Sin ambulancia (v43): ni recorrido, ni incidencias del vehículo, ni fotos */}
            {!sinAmbulancia && (<>
            {/* ── Recorrido (GPS de Cartrack) ────────────────────── */}
            {puedeVerMapa && ['activa', 'finalizada'].includes(asig.estado) && (
              <RecorridoServicio key={asig.id} asignacionId={asig.id} />
            )}

            {/* ── Incidencias de la asignación ───────────────────── */}
            {(incidencias.length > 0 || evGeneral.length > 0 || puedeGestionar) && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-medium text-neutral-900 text-sm">
                    <span className="inline-block bg-warn-50 text-warn-600 text-[10px] font-semibold px-1.5 py-0.5 rounded mr-2">
                      INCIDENCIAS
                    </span>
                    {incidencias.length > 0
                      ? `${incidencias.length} registrada${incidencias.length !== 1 ? 's' : ''}`
                      : 'Sin incidencias registradas'}
                  </h3>
                  {puedeGestionar && !showIncForm && (
                    <button onClick={() => setShowIncForm(true)} className="btn-secondary text-xs whitespace-nowrap">
                      + Registrar
                    </button>
                  )}
                </div>

                {/* Fotos aportadas al reportar (momento «general») */}
                {evGeneral.length > 0 && (
                  <div>
                    <p className="text-xs text-neutral-500 mb-2">Fotos aportadas en la incidencia</p>
                    <div className="grid grid-cols-3 gap-2">
                      {evGeneral.map(ev => (
                        <div key={ev.id} className="relative aspect-[4/3] rounded-lg overflow-hidden border border-neutral-200 bg-neutral-50">
                          <img
                            src={getImageUrl(ev.image_url)}
                            alt="Foto de incidencia"
                            className="w-full h-full object-cover cursor-pointer"
                            onClick={() => setLightbox({
                              url:    getImageUrl(ev.image_url),
                              titulo: 'Foto de la incidencia',
                              fecha:  ev.uploaded_at,
                            })}
                          />
                          <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-xs py-0.5 px-1 truncate">
                            {formatDateTime(ev.uploaded_at)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Listado de incidencias */}
                {incidencias.map(inc => (
                  <IncidenciaCard
                    key={inc.id}
                    inc={inc}
                    vehicleId={asig.vehicle_id}
                    users={users}
                    canManage={puedeGestionar}
                    onSaved={load}
                  />
                ))}

                {/* Alta de una nueva incidencia (admin/gestor) */}
                {puedeGestionar && showIncForm && (
                  <form onSubmit={handleCrearIncidencia} className="card border-warn-200 bg-warn-50/40 space-y-3">
                    <h4 className="font-medium text-neutral-900 text-sm">Nueva incidencia</h4>
                    {incidencias.length > 0 && (
                      <p className="text-xs text-neutral-500">
                        Si es sobre un daño ya registrado, usa «Añadir comentario» en su ficha:
                        así no queda duplicado.
                      </p>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs text-neutral-500 block mb-1">Tipo</label>
                        <select className="input text-sm" value={incForm.tipo}
                          onChange={e => setIncForm(f => ({ ...f, tipo: e.target.value }))}>
                          {TIPO_INC_OPTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs text-neutral-500 block mb-1">Gravedad</label>
                        <select className="input text-sm" value={incForm.gravedad}
                          onChange={e => setIncForm(f => ({ ...f, gravedad: e.target.value }))}>
                          <option value="leve">Leve</option>
                          <option value="moderado">Moderado</option>
                          <option value="grave">Grave</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label className="text-xs text-neutral-500 block mb-1">Responsable</label>
                      <select className="input text-sm" value={incForm.responsable_user_id}
                        onChange={e => setIncForm(f => ({ ...f, responsable_user_id: e.target.value }))}>
                        <option value="">
                          {asig.responsable_nombre} — responsable de la asignación
                        </option>
                        {users.map(u => (
                          <option key={u.id} value={u.id}>
                            {u.nombre} {u.apellidos} (@{u.username})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs text-neutral-500 block mb-1">Descripción *</label>
                      <textarea className="input text-sm" rows={3} required
                        placeholder="Describe el daño o incidencia detectada…"
                        value={incForm.descripcion}
                        onChange={e => setIncForm(f => ({ ...f, descripcion: e.target.value }))} />
                    </div>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => { setShowIncForm(false); setIncForm(emptyIncForm); }}
                        className="btn-secondary text-sm flex-1">Cancelar</button>
                      <button type="submit" disabled={savingInc} className="btn-primary text-sm flex-1">
                        {savingInc ? 'Guardando…' : 'Registrar incidencia'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Evidencias de INICIO */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-medium text-neutral-900 text-sm">
                  <span className="inline-block bg-blue-100 text-blue-700 text-[10px] font-semibold px-1.5 py-0.5 rounded mr-2">INICIO</span>
                  Fotos al recibir el vehículo
                </h3>
                {asig.progreso?.inicio?.omitidas ? (
                  <span className="text-xs font-medium text-warn-600">
                    {textoOmitidas(asig.progreso.inicio, asig.fotos_inicio_omitidas_por_nombre)}
                  </span>
                ) : (
                  <span className={`text-xs font-medium ${asig.progreso?.inicio?.completo ? 'text-ok-600' : 'text-warn-600'}`}>
                    {asig.progreso?.inicio?.completado || 0}/{asig.progreso?.inicio?.total || 7}
                  </span>
                )}
              </div>
              {rangoInicio && (
                <p className="text-xs text-neutral-500 -mt-2 mb-3 font-mono">
                  {rangoInicio.desde}{rangoInicio.hasta ? ` – ${rangoInicio.hasta}` : ''}
                </p>
              )}
              {inicioTarde && (
                <div className="mb-3 rounded-lg border border-warn-200 bg-warn-50 px-3 py-2 text-xs text-warn-600"
                     data-testid="aviso-fotos-inicio-tarde">
                  <p className="font-semibold">Fotos de inicio subidas tarde</p>
                  <p>
                    {inicioTarde.fotos === 1 ? '1 foto se subió' : `${inicioTarde.fotos} fotos se subieron`}{' '}
                    más de {inicioTarde.umbral_min} min después del inicio de la asignación
                    (hasta {formatMinutos(inicioTarde.max_retraso_min)} después). Puede que no muestren
                    el estado del vehículo al recogerlo.
                  </p>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                {IMAGEN_TIPOS_INICIO.map(tipo => {
                  const ev = evInicio[tipo.key];
                  return (
                    <div key={tipo.key} className="relative aspect-[4/3] rounded-lg overflow-hidden border border-neutral-200 bg-neutral-50">
                      {ev ? (
                        <>
                          <img
                            src={getImageUrl(ev.image_url)}
                            alt={tipo.label}
                            className="w-full h-full object-cover cursor-pointer"
                            onClick={() => setLightbox({
                              url:    getImageUrl(ev.image_url),
                              titulo: `Inicio · ${tipo.label}`,
                              fecha:  ev.uploaded_at,
                            })}
                          />
                          {inicioTarde && ev.tardia && (
                            <span className="absolute top-1 right-1 bg-warn-600 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded"
                                  title={`Subida ${formatMinutos(ev.retraso_min)} después del inicio de la asignación`}>
                              +{formatMinutos(ev.retraso_min)}
                            </span>
                          )}
                          <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-xs py-0.5 px-1 flex items-center justify-between gap-1">
                            <span className="truncate">{tipo.label}</span>
                            <span className="font-mono text-[10px] flex-shrink-0">{formatHora(ev.uploaded_at)}</span>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-col items-center justify-center h-full gap-1 text-neutral-300">
                          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                          </svg>
                          <p className="text-xs text-center px-1 text-neutral-400">{tipo.label}</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Evidencias de FIN */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-medium text-neutral-900 text-sm">
                  <span className="inline-block bg-ok-50 text-ok-600 text-[10px] font-semibold px-1.5 py-0.5 rounded mr-2">FIN</span>
                  Fotos al finalizar
                </h3>
                {asig.progreso?.fin?.omitidas ? (
                  <span className="text-xs font-medium text-warn-600">
                    {textoOmitidas(asig.progreso.fin, asig.fotos_fin_omitidas_por_nombre)}
                  </span>
                ) : (
                  <span className={`text-xs font-medium ${asig.progreso?.fin?.completo ? 'text-ok-600' : 'text-warn-600'}`}>
                    {asig.progreso?.fin?.completado || 0}/{asig.progreso?.fin?.total || 5}
                  </span>
                )}
              </div>
              {rangoFin && (
                <p className="text-xs text-neutral-500 -mt-2 mb-3 font-mono">
                  {rangoFin.desde}{rangoFin.hasta ? ` – ${rangoFin.hasta}` : ''}
                </p>
              )}
              <div className="grid grid-cols-3 gap-2">
                {IMAGEN_TIPOS_FIN.map(tipo => {
                  const ev = evFin[tipo.key];
                  return (
                    <div key={tipo.key} className="relative aspect-[4/3] rounded-lg overflow-hidden border border-neutral-200 bg-neutral-50">
                      {ev ? (
                        <>
                          <img
                            src={getImageUrl(ev.image_url)}
                            alt={tipo.label}
                            className="w-full h-full object-cover cursor-pointer"
                            onClick={() => setLightbox({
                              url:    getImageUrl(ev.image_url),
                              titulo: `Fin · ${tipo.label}`,
                              fecha:  ev.uploaded_at,
                            })}
                          />
                          <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-xs py-0.5 px-1 flex items-center justify-between gap-1">
                            <span className="truncate">{tipo.label}</span>
                            <span className="font-mono text-[10px] flex-shrink-0">{formatHora(ev.uploaded_at)}</span>
                          </div>
                        </>
                      ) : (
                        <div className="flex flex-col items-center justify-center h-full gap-1 text-neutral-300">
                          <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                          </svg>
                          <p className="text-xs text-center px-1 text-neutral-400">{tipo.label}</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            </>)}

            {/* Modales inicio / fin */}
            {showInicio && (
              <div className="fixed inset-0 z-[70] bg-superficie overflow-y-auto pl-[max(1.25rem,var(--safe-left))] pr-[max(1.25rem,var(--safe-right))] pt-[calc(1.25rem+var(--safe-top))] pb-[calc(1.25rem+var(--safe-bottom))]">
                <InicioAsignacion
                  asignacion={asig}
                  puedeOmitirFotos={puedeOmitirFotos}
                  onDone={() => terminarPaso('inicio')}
                  onCancel={cerrarPaso}
                />
              </div>
            )}
            {showFin && (
              <div className="fixed inset-0 z-[70] bg-superficie overflow-y-auto pl-[max(1.25rem,var(--safe-left))] pr-[max(1.25rem,var(--safe-right))] pt-[calc(1.25rem+var(--safe-top))] pb-[calc(1.25rem+var(--safe-bottom))]">
                <FinalizacionAsignacion
                  asignacion={asig}
                  puedeOmitirFotos={puedeOmitirFotos}
                  onDone={() => terminarPaso('fin')}
                  onCancel={cerrarPaso}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {showEditar && asig && (
        <AsignacionForm
          asignacion={asig}
          onSaved={() => { setShowEditar(false); load(); }}
          onClose={() => setShowEditar(false)}
        />
      )}

      {/* Lightbox */}
      {lightbox && (
        <div
          className="fixed inset-0 z-[60] bg-black/90 flex flex-col items-center justify-center gap-3 pt-[var(--safe-top)] pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)]"
          onClick={() => setLightbox(null)}
        >
          <img src={lightbox.url} alt={lightbox.titulo} className="max-h-[80dvh] max-w-[90vw] object-contain rounded-lg" />
          <div className="text-center text-white">
            <p className="text-sm font-medium">{lightbox.titulo}</p>
            <p className="text-xs text-neutral-300 font-mono">{formatDateTime(lightbox.fecha)}</p>
          </div>
        </div>
      )}
      {/* Trabajos encadenados (v61): eventos de la salida sin marcar. No bloquea:
          se avisa, se puede volver a marcarlos y, si se confirma, se cierra igual
          (la oficina recibe el aviso) */}
      <Modal isOpen={confirmarFinSinEventos} onClose={() => setConfirmarFinSinEventos(false)}
        title="Quedan eventos por marcar" size="sm"
        footer={
          <>
            <button className="btn-primary w-full sm:w-auto" data-testid="volver-y-marcarlo"
              onClick={() => setConfirmarFinSinEventos(false)}>
              Volver y marcarlo
            </button>
            <button className="btn-secondary w-full sm:w-auto" data-testid="cerrar-igual"
              onClick={() => { setConfirmarFinSinEventos(false); abrirPaso('fin'); }}>
              Cerrar igual
            </button>
          </>
        }>
        <ul className="text-sm text-neutral-700 space-y-1 mb-3" data-testid="eventos-sin-marcar">
          {sinTerminar.map(f => <li key={`${f.id}-${f.falta}`}>{textoFalta(f)}</li>)}
        </ul>
        <p className="text-sm text-neutral-600">Si cierras así, se avisará a la oficina.</p>
      </Modal>

      <ConfirmDialog
        isOpen={confirmarFinConJornadas}
        onClose={() => setConfirmarFinConJornadas(false)}
        onConfirm={() => { setConfirmarFinConJornadas(false); abrirPaso('fin'); }}
        title="Quedan jornadas por fichar"
        message={(jornadasPendientes.length === 1 ? 'Queda 1 jornada' : `Quedan ${jornadasPendientes.length} jornadas`) + ' sin fichar'
          + (jornadasPendientes[0] ? ` (la próxima: ${textoJornada(jornadasPendientes[0])})` : '')
          + (sinAmbulancia
            ? '. «Finalizar asignación» es para el último día, al terminar: después ya no se'
            : '. «Finalizar asignación» es para el último día, al volver a base con las fotos de fin: después ya no se')
          + ' podrán fichar. Para terminar el día de hoy, usa «Fin de jornada».'}
        confirmText="Finalizar igualmente"
        cancelText="No, volver"
        danger
      />
    </div>
  );
}
