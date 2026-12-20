/**
 * Cola en el móvil de las tandas de material gastado (v67, MAPA_CODIGO.md
 * §2.10 «Gasto durante el servicio · Sin cobertura»). Decisión del usuario:
 * sin red, lo apuntado se guarda en el móvil y se envía solo al volver.
 *
 * Mismo patrón que la cola de utils/reporteErrores.js (localStorage con el
 * prefijo del entorno, envío al volver la red o la pestaña), con más cuidado
 * porque aquí se resta stock:
 *   - «Guardar» SIEMPRE mete la tanda en la cola y luego intenta enviar; con
 *     red llega en el acto.
 *   - Cada tanda lleva un `cliente_id` (UUID). El backend es idempotente por
 *     él: un envío que llegó pero cuya respuesta se perdió no descuenta dos
 *     veces (200 `ya_registrada`), y sale de la cola igual.
 *   - Sin respuesta, 401, 408, 429 o 5xx: se queda «pendiente» y se reintenta
 *     (en `online`, `visibilitychange`, al abrir la asignación y cada 30 s).
 *   - Cualquier otro 4xx (409 «solo quedan N», asignación ya finalizada,
 *     lote caducado…): «rechazada», con el motivo. No se reintenta sola: la
 *     tarjeta la enseña en rojo con «Corregir» / «Descartar».
 *   - Una cola por usuario (`gastoPendiente:<userId>`): lo de otro que usó el
 *     mismo móvil no se manda con la sesión de este.
 *
 * Va en el bundle común: no importa nada del almacén.
 */

import { getItem, setItem, removeItem } from './sessionStorage.js';
import api from '../services/api.js';

export const EVENTO_COLA_GASTO = 'vapss:cola-gasto';
export const REINTENTO_MS = 30 * 1000;
const clave = (userId) => `gastoPendiente:${userId}`;
const claveMedicacion = (asignacionId) => `medicacionAmbulancia:${asignacionId}`;

function leer(userId) {
  if (userId == null) return [];
  try {
    const cola = JSON.parse(getItem(clave(userId)) || '[]');
    return Array.isArray(cola) ? cola : [];
  } catch {
    return [];
  }
}

function guardar(userId, cola) {
  if (cola.length) setItem(clave(userId), JSON.stringify(cola));
  else removeItem(clave(userId));
  avisar();
}

function avisar() {
  try { window.dispatchEvent(new Event(EVENTO_COLA_GASTO)); } catch { /* sin window */ }
}

export function nuevoClienteId() {
  try { if (crypto?.randomUUID) return crypto.randomUUID(); } catch { /* sin crypto */ }
  // RFC 4122 v4 a mano (el backend exige un UUID)
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : ((r % 4) + 8)).toString(16);
  });
}

/**
 * Mete una tanda en la cola y devuelve la entrada.
 * Una tanda tiene un solo origen: la ambulancia (`medicacion`) o un botiquín
 * (`botiquin_id` + `botiquin_nombre` + `botiquin`, v68). Una entrada vieja,
 * sin esos campos, sigue siendo «de la ambulancia».
 * @param {{ asignacion_id:number, material:string, medicacion:{lote_id,cantidad,nombre,caducidad}[],
 *           botiquin_id?:number|null, botiquin_nombre?:string, botiquin?:{lote_id,cantidad,nombre,caducidad}[],
 *           momento?:'servicio'|'cierre', usuario?:string }} tanda
 */
export function encolar(userId, tanda) {
  const entrada = {
    cliente_id: nuevoClienteId(),
    asignacion_id: Number(tanda.asignacion_id),
    material: String(tanda.material || '').trim(),
    medicacion: tanda.medicacion || [],
    botiquin_id: tanda.botiquin_id || null,
    botiquin_nombre: tanda.botiquin_id ? (tanda.botiquin_nombre || null) : null,
    botiquin: tanda.botiquin_id ? (tanda.botiquin || []) : [],
    caducidades_revisadas: (tanda.medicacion || []).length > 0 || (tanda.botiquin_id && (tanda.botiquin || []).length > 0) || false,
    momento: tanda.momento === 'cierre' ? 'cierre' : 'servicio',
    apuntado_at: new Date().toISOString(),
    usuario: tanda.usuario || null,
    estado: 'pendiente',
    motivo: null,
  };
  guardar(userId, [...leer(userId), entrada]);
  return entrada;
}

/** Lo que espera (o fue rechazado) de una asignación. */
export function pendientesDe(userId, asignacionId) {
  return leer(userId).filter(e => e.asignacion_id === Number(asignacionId));
}

/** Cuántas tandas quedan sin enviar (para avisar al cerrar sesión). */
export function contarPendientes(userId) {
  return leer(userId).length;
}

export function descartar(userId, clienteId) {
  guardar(userId, leer(userId).filter(e => e.cliente_id !== clienteId));
}

/** Al cerrar sesión, tras avisar: lo de este usuario se pierde. */
export function borrarCola(userId) {
  if (userId != null) removeItem(clave(userId));
  avisar();
}

/** ¿Este fallo es de los que se reintentan solos? */
export function esReintentable(err) {
  const status = err?.response?.status;
  return !status || status === 401 || status === 408 || status === 429 || status >= 500;
}

const cuerpo = (e) => ({
  cliente_id: e.cliente_id,
  material: e.material,
  medicacion: (e.medicacion || []).map(l => ({ lote_id: l.lote_id, cantidad: l.cantidad })),
  // Solo con botiquín: una entrada vieja se manda como siempre
  ...(e.botiquin_id ? {
    botiquin_id: e.botiquin_id,
    botiquin: (e.botiquin || []).map(l => ({ lote_id: l.lote_id, cantidad: l.cantidad })),
  } : {}),
  caducidades_revisadas: e.caducidades_revisadas,
  apuntado_at: e.apuntado_at,
  momento: e.momento,
});

const enviarPorDefecto = (e) => api.post(`/asignaciones/${e.asignacion_id}/gasto`, cuerpo(e));

let enCurso = null;

/**
 * Manda lo pendiente, en orden (de una asignación si se dice). Una sola
 * pasada a la vez: si ya hay una, esta espera a que acabe y hace la suya
 * (la otra leyó la cola antes: una tanda recién encolada no iba en ella).
 * @returns {Promise<{ enviadas:number, pendientes:number, rechazadas:number }>}
 */
export function enviarPendientes(userId, opciones = {}) {
  if (enCurso) return enCurso.catch(() => {}).then(() => enviarPendientes(userId, opciones));
  const { asignacionId = null, enviar = enviarPorDefecto } = opciones;
  enCurso = (async () => {
    let enviadas = 0;
    for (const e of leer(userId)) {
      if (e.estado !== 'pendiente') continue;
      if (asignacionId != null && e.asignacion_id !== Number(asignacionId)) continue;
      try {
        await enviar(e);
        guardar(userId, leer(userId).filter(x => x.cliente_id !== e.cliente_id));
        enviadas++;
      } catch (err) {
        if (esReintentable(err)) break; // sin red: lo demás tampoco saldrá ahora
        const motivo = err.response?.data?.message || 'No se pudo apuntar';
        guardar(userId, leer(userId).map(x => (x.cliente_id === e.cliente_id ? { ...x, estado: 'rechazada', motivo } : x)));
      }
    }
    const cola = leer(userId);
    return {
      enviadas,
      pendientes: cola.filter(e => e.estado === 'pendiente').length,
      rechazadas: cola.filter(e => e.estado === 'rechazada').length,
    };
  })().finally(() => { enCurso = null; });
  return enCurso;
}

/**
 * Reintentos solos: al volver la red, al volver a la pestaña y cada 30 s
 * mientras quede algo. `usuarioId()` da el usuario de la sesión (o null).
 * Devuelve la función que lo desinstala.
 */
export function instalarColaGasto(usuarioId) {
  const intentar = () => {
    const id = usuarioId();
    if (id != null && leer(id).some(e => e.estado === 'pendiente')) enviarPendientes(id).catch(() => {});
  };
  const alVolver = () => { if (document.visibilityState === 'visible') intentar(); };
  window.addEventListener('online', intentar);
  document.addEventListener('visibilitychange', alVolver);
  const reloj = setInterval(intentar, REINTENTO_MS);
  return () => {
    window.removeEventListener('online', intentar);
    document.removeEventListener('visibilitychange', alVolver);
    clearInterval(reloj);
  };
}

/** La lista de medicación de la ambulancia, guardada para usarla sin red. */
export function guardarMedicacion(asignacionId, datos) {
  try {
    setItem(claveMedicacion(asignacionId), JSON.stringify({ ...datos, guardado_at: new Date().toISOString() }));
  } catch { /* almacenamiento lleno: se usará la red */ }
}

export function leerMedicacion(asignacionId) {
  try { return JSON.parse(getItem(claveMedicacion(asignacionId)) || 'null'); } catch { return null; }
}

/** Para los tests. */
export function _reiniciar() { enCurso = null; }
