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

const mismaFalta = (a, b) => {
  if (!a.faltaban?.length || a.faltaban.length !== b.faltaban?.length) return false;
  const x = [...a.faltaban].sort(); const y = [...b.faltaban].sort();
  return x.every((n, i) => n === y[i]);
};

/**
 * Agrupa las faltas de la revisión para la pantalla: si una asignación dejó
 * al iniciar y al finalizar exactamente lo mismo sin marcar, es un solo aviso
 * (petición del usuario, 2026-12-07). Devuelve una lista de grupos
 * `{ clave, revisiones }` en el orden de la lista de entrada (el grupo va donde
 * salía la primera de las dos); `revisiones` va con la de inicio primero.
 * Solo se juntan si están en el mismo estado (las dos sin reponer, o las dos
 * repuestas/descartadas igual): así una acción vale para las dos.
 */
export function agruparFaltas(faltas) {
  const porAsignacion = new Map();
  for (const r of faltas || []) {
    if (!porAsignacion.has(r.asignacion_id)) porAsignacion.set(r.asignacion_id, []);
    porAsignacion.get(r.asignacion_id).push(r);
  }
  const usadas = new Set();
  const grupos = [];
  for (const r of faltas || []) {
    if (usadas.has(r.id)) continue;
    const hermanas = porAsignacion.get(r.asignacion_id);
    const inicio = hermanas.filter(h => h.momento === 'inicio');
    const fin = hermanas.filter(h => h.momento === 'fin');
    let pareja = null;
    if (inicio.length === 1 && fin.length === 1 && (r === inicio[0] || r === fin[0])) {
      const [a, b] = [inicio[0], fin[0]];
      if (mismaFalta(a, b) && !!a.repuesto_at === !!b.repuesto_at && !!a.descartado === !!b.descartado) pareja = [a, b];
    }
    const revisiones = pareja || [r];
    revisiones.forEach(x => usadas.add(x.id));
    grupos.push({ clave: revisiones.map(x => x.id).join('-'), revisiones });
  }
  return grupos;
}

/** El nombre del botiquín de una tarjeta de Reposición (v68). */
export function nombreBotiquinReposicion(r) {
  return r?.botiquin?.nombre || 'Botiquín sin nombre';
}

/** «3 × Gasas · cad. 05/2028» (o «sin fecha»), una línea de lo gastado de un botiquín. */
export function lineasBotiquin(r) {
  return (r?.lineas || []).map((l) => {
    const cad = l.caducidad ? `cad. ${String(l.caducidad).slice(5, 7)}/${String(l.caducidad).slice(0, 4)}` : 'sin fecha';
    return `${l.cantidad} × ${l.nombre} · ${cad}`;
  });
}
