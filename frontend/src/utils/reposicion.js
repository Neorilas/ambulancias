/**
 * utils/reposicion.js — lógica pura de la pantalla «Reposición» (§2.11).
 */

/** Cómo se nombra la ambulancia de un cierre: alias, si no matrícula. */
export function nombreAmbulancia(r) {
  if (r?.vehiculo) return r.vehiculo.alias || r.vehiculo.matricula || 'Ambulancia sin identificar';
  return r?.solo_personal ? 'Solo personal (sin ambulancia)' : 'Sin ambulancia';
}

/** Texto del contador del menú: nada con 0, «99+» por encima. */
export function textoContador(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}
