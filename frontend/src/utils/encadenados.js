/**
 * utils/encadenados.js
 * Trabajos encadenados (v61, mapa §6.1): varios eventos en una misma salida de
 * la ambulancia. La asignación «raíz» lleva salida, fotos y cierre; cada
 * trabajo encadenado es un «tramo» (`tramo_de` = id de la raíz) que solo
 * guarda su evento (llegada y fin). Aquí, lo puro: la lista de eventos de una
 * cadena, cuál toca ahora, qué falta al cerrar y el payload del alta.
 *
 * Sin imports de trabajos.js / pasosAsignacion.js para que estos puedan usar
 * este módulo sin ciclos.
 */

import { TIPO_LABELS } from './constants.js';
import { formatHora, toUtcIso } from './dateUtils.js';

const esTramo = (asig) => !!asig?.tramo_de;

/** Un evento de la cadena, con lo que hace falta para pintarlo y para decidir. */
function eventoDeRaiz(r) {
  return {
    id: r.id, trabajo_id: r.trabajo_id, esRaiz: true,
    identificador: r.trabajo_identificador ?? r.trabajo?.identificador ?? null,
    nombre: r.trabajo_nombre ?? r.trabajo?.nombre ?? null,
    tipo: r.trabajo_tipo ?? r.trabajo?.tipo ?? null,
    ubicacion: r.trabajo_ubicacion ?? r.trabajo?.ubicacion ?? null,
    estado: r.estado,
    previsto_inicio: r.evento_inicio ?? r.trabajo?.evento_inicio ?? r.fecha_inicio ?? null,
    previsto_fin: r.evento_fin ?? r.trabajo?.evento_fin ?? r.fecha_fin ?? null,
    llegada: r.llegada_servicio_at || null,
    fin: r.fin_servicio_at || null,
  };
}

function eventoDeTramo(t) {
  return {
    id: t.id, trabajo_id: t.trabajo_id, esRaiz: false,
    identificador: t.identificador ?? null, nombre: t.nombre ?? null,
    tipo: t.tipo ?? null, ubicacion: t.ubicacion ?? null, estado: t.estado,
    previsto_inicio: t.evento_inicio ?? t.fecha_inicio ?? null,
    previsto_fin: t.evento_fin ?? t.fecha_fin ?? null,
    llegada: t.llegada_servicio_at || null,
    fin: t.fin_servicio_at || null,
  };
}

/**
 * Los eventos de la cadena de una ficha, por hora prevista (la raíz primero si
 * empatan): en la raíz, el suyo y los de sus tramos; en un tramo, los mismos
 * (los de `asig.raiz` y `asig.tramos`). Sin cadena, [].
 */
export function eventosDeLaCadena(asig) {
  if (!asig) return [];
  const tramos = (asig.tramos || []).filter(t => t.estado !== 'cancelada');
  if (!esTramo(asig) && !tramos.length) return [];
  const raiz = esTramo(asig) ? asig.raiz : asig;
  if (!raiz) return tramos.map(eventoDeTramo);
  const lista = [eventoDeRaiz(raiz), ...tramos.map(eventoDeTramo)];
  return lista
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (new Date(a.e.previsto_inicio) - new Date(b.e.previsto_inicio)) || (a.i - b.i))
    .map(x => x.e);
}

/** El evento que toca: el abierto (con llegada y sin fin) o el primero sin llegada. */
export function eventoActual(eventos) {
  const vivos = (eventos || []).filter(e => e.estado !== 'cancelada');
  return vivos.find(e => e.llegada && !e.fin) || vivos.find(e => !e.llegada) || null;
}

/** El evento abierto de la cadena, que no sea `exceptoId`: impide iniciar otro. */
export function eventoAbierto(eventos, exceptoId = null) {
  return (eventos || []).find(e => e.id !== exceptoId && e.estado !== 'cancelada' && e.llegada && !e.fin) || null;
}

/**
 * Lo que falta por marcar al cerrar la salida, de la raíz y de sus tramos
 * vivos: `[{ id, trabajo, nombre, falta: 'inicio' | 'fin' }]`. Vacío si todo
 * está marcado o si la asignación no tiene tramos (una normal no avisa).
 */
export function eventosSinTerminar(asig) {
  if (!asig || esTramo(asig)) return [];
  const tramos = (asig.tramos || []).filter(t => t.estado !== 'cancelada');
  if (!tramos.length) return [];
  return eventosDeLaCadena(asig)
    .filter(e => !e.fin)
    .map(e => ({ id: e.id, trabajo: e.identificador, nombre: e.nombre, falta: e.llegada ? 'fin' : 'inicio' }));
}

/** «Falta «Inicio evento/servicio» de TRB-… «nombre»». */
export function textoFalta(f) {
  const boton = f.falta === 'inicio' ? 'Inicio evento/servicio' : 'Fin evento/servicio';
  return `Falta «${boton}» de ${[f.trabajo, f.nombre && `«${f.nombre}»`].filter(Boolean).join(' ')}`;
}

/** «Traslado · TRB-0124 · 13:30 · Hospital»: una línea para el evento siguiente. */
export function textoTramo(t) {
  const hora = t?.previsto_inicio ?? t?.evento_inicio ?? t?.fecha_inicio;
  return [
    TIPO_LABELS[t?.tipo] || t?.tipo,
    t?.identificador,
    hora ? formatHora(hora) : null,
    t?.ubicacion,
  ].filter(Boolean).join(' · ');
}

/**
 * ¿Se puede encadenar un trabajo a esta ambulancia de la ficha de un trabajo?
 * Con vehículo (no solo personal), sin horario por días y todavía abierta. Lo
 * demás (la raíz de un tramo, etc.) lo decide el backend.
 */
export function puedeEncadenar(a) {
  return !!a && !a.solo_personal && !!a.vehicle_id && !(a.jornadas || []).length
    && (a.estado === 'programada' || a.estado === 'activa');
}

/** Del padre: lo que no cambia al encadenar (el motivo por el que aparece un aviso). */
export function padreSinEvento(trabajo) {
  return !trabajo?.evento_inicio || !trabajo?.evento_fin;
}

/** Las ambulancias del padre desde las que se puede encadenar (con `puedeEncadenar`). */
export function ambulanciasEncadenables(trabajo) {
  return (trabajo?.asignaciones || []).filter(puedeEncadenar);
}

/**
 * El equipo del trabajo que se precarga en un encadenado: el del padre MENOS
 * cualquiera que vaya en una ambulancia del padre (conductores y personal de
 * TODAS las vivas): esa gente se elige en la fila de su ambulancia. Así, al
 * quitar una ambulancia, su tripulación no aparece en el hijo.
 */
export function equipoPrecargado(trabajo) {
  const enAmbulancias = new Set();
  for (const a of trabajo?.asignaciones || []) {
    if (a.estado === 'cancelada') continue;
    for (const m of [...(a.responsables || []), ...(a.personal || [])]) enAmbulancias.add(m.id);
  }
  return (trabajo?.usuarios || []).map(u => u.user_id).filter(id => !enAmbulancias.has(id));
}

/**
 * El cuerpo del `POST /trabajos` de un trabajo encadenado: el payload normal
 * del alta más de qué trabajo viene (`trabajo_padre_id`) y, por ambulancia que
 * sigue en la misma salida (mismo vehículo que una del padre), desde qué
 * asignación (`encadenar_a`). Con al menos una así, la vuelta a base prevista
 * (una sola, vale para todas). `ambulancias`: las encadenables del padre.
 */
export function payloadEncadenado(payloadBase, { padreId, ambulancias, vuelta }) {
  const libres = [...(ambulancias || [])];
  let hay = false;
  const asignaciones = (payloadBase.asignaciones || []).map(a => {
    const i = libres.findIndex(p => String(p.vehicle_id) === String(a.vehicle_id));
    if (i < 0) return a;
    const [origen] = libres.splice(i, 1);
    hay = true;
    return { ...a, encadenar_a: origen.id };
  });
  return {
    ...payloadBase,
    asignaciones,
    trabajo_padre_id: padreId,
    ...(hay && vuelta ? { vuelta_base: toUtcIso(vuelta) } : {}),
  };
}

/**
 * El aviso al crear o alargar un encadenado que se sale de la vuelta a base de
 * su salida o del fin del trabajo padre: el backend las retrasa (nunca las
 * adelanta) para envolver a los dos. Mismo texto que `MSG_ENCADENADO_ATRASADO`
 * del backend (`trabajos.controller`), que lo devuelve en `avisos_encadenado`.
 */
export const MSG_ENCADENADO_ATRASADO = 'La fecha de fin de asignación se ha atrasado para envolver ambos trabajos. '
  + 'Revisa que esté correcta en el trabajo padre y modifícala si fuera necesario.';

/**
 * Lo que se va a retrasar al guardar, con el mismo criterio que el backend.
 * Todo en 'yyyy-MM-ddTHH:mm' de hora española (lo del formulario o
 * `toInputDatetime`), que se compara como texto.
 * - `raices`: `[{ nombre, finActual, finNuevo }]`, la vuelta a base de cada
 *   salida y la que tendrá el tramo (alta: la vuelta elegida; editar: el fin nuevo).
 * - `fin`: el fin del encadenado. `padreFin`: el del trabajo padre ('' si no se sabe).
 * Devuelve `{ vueltas: [{ nombre, antes, despues }], padre: { antes, despues } | null }`
 * o null si no se retrasa nada.
 */
export function atrasoEncadenado({ raices = [], fin, padreFin }) {
  const conDatos = raices.filter(r => r.finActual && r.finNuevo);
  if (!conDatos.length) return null;
  const vueltas = conDatos.filter(r => r.finNuevo > r.finActual)
    .map(r => ({ nombre: r.nombre, antes: r.finActual, despues: r.finNuevo }));
  const objetivo = [...conDatos.map(r => (r.finNuevo > r.finActual ? r.finNuevo : r.finActual)), fin]
    .filter(Boolean).sort().pop();
  const padre = padreFin && objetivo > padreFin ? { antes: padreFin, despues: objetivo } : null;
  return vueltas.length || padre ? { vueltas, padre } : null;
}

/** 'yyyy-MM-ddTHH:mm' → 'dd/MM HH:mm', sin pasar por la zona del dispositivo. */
export function textoFechaFormulario(valor) {
  if (!valor || valor.length < 16) return valor || '';
  return `${valor.slice(8, 10)}/${valor.slice(5, 7)} ${valor.slice(11, 16)}`;
}
