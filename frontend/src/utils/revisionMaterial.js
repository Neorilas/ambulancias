/**
 * utils/revisionMaterial.js
 * Revisión de material de la ambulancia al iniciar y al finalizar (v50,
 * MAPA_CODIGO.md §6.1 «Revisión de material (v50)»). Funciones puras: el
 * estado vive en el asistente que la usa.
 *
 * Estado de la revisión: `{ marcados: { [producto_id]: true }, nota }`. Lo no
 * marcado es lo que falta; no hay «Marcar todos» a propósito (invita a marcar
 * sin mirar).
 */
import { errorMotivo } from './motivo.js';

export const revisionVacia = () => ({ marcados: {}, nota: '' });

/** Productos sin marcar. */
export function faltanDe(rev, productos) {
  return (productos || []).filter(p => !rev?.marcados?.[p.id]);
}

/**
 * ¿Se puede seguir? Con algo sin marcar la nota explica qué ha pasado (misma
 * regla que el motivo de fin anticipado); con todo marcado es opcional.
 * Sin lista cargada no.
 */
export function revisionLista(rev, productos) {
  if (!productos?.length) return false;
  if (!faltanDe(rev, productos).length) return true;
  return !errorMotivo(rev?.nota);
}

/** Error de la nota cuando falta material (null si vale o no hace falta). */
export function errorNotaRevision(rev, productos) {
  if (!faltanDe(rev, productos).length) return null;
  return errorMotivo(rev?.nota) ? 'Explica qué ha pasado con el material que falta (al menos 5 caracteres)' : null;
}

/** El cuerpo que espera la API (inicio y fin). */
export function cuerpoRevision(rev, productos) {
  return {
    items: (productos || []).map(p => ({ producto_id: p.id, presente: !!rev?.marcados?.[p.id] })),
    nota: (rev?.nota || '').trim(),
  };
}

/** Falta la de inicio y la asignación no está exenta (lo calcula el backend). */
export const revisionInicioPendiente = (asig) => !!asig?.revision_material?.inicio_pendiente;
