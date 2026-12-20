/**
 * utils/botiquines.js — lógica pura de la sección Botiquines (v68, MAPA_CODIGO.md §2.15).
 *
 * NO importa `utils/almacen.js` (va en otro chunk): la caducidad se calcula
 * aquí con la misma regla.
 */

// Igual que `CADUCA_PRONTO_DIAS` de utils/almacen.js (copia a propósito)
export const CADUCA_PRONTO_DIAS = 60;
export const MAX_CANTIDAD = 100000;

/** 'YYYY-MM-DD' + n días, en calendario (sin zonas). */
function sumarDias(fecha, dias) {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Estado de un lote por su caducidad: caducado (antes de hoy) | pronto | ok | sin_fecha. */
export function estadoCaducidad(caducidad, hoy) {
  if (!caducidad) return 'sin_fecha';
  if (caducidad < hoy) return 'caducado';
  if (caducidad <= sumarDias(hoy, CADUCA_PRONTO_DIAS)) return 'pronto';
  return 'ok';
}

/** Clase del texto de una caducidad según su estado. */
export function claseCaducidad(estado) {
  if (estado === 'caducado') return 'text-bad-600 font-medium';
  if (estado === 'pronto') return 'text-warn-700';
  return 'text-neutral-600';
}

/** '2027-03-31' → '03/2027'; sin fecha → 'Sin fecha'. */
export function textoCaducidad(caducidad) {
  if (!caducidad) return 'Sin fecha';
  const [a, m] = String(caducidad).split('-');
  return `${m}/${a}`;
}

/** Cantidad entera positiva escrita en un campo, o null. */
export function validarCantidad(t, max = MAX_CANTIDAD) {
  const s = String(t ?? '').trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n <= max ? n : null;
}

/** Cantidad contada (puede ser 0), o null. */
export function validarRecuento(t) {
  const s = String(t ?? '').trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  return Number(s);
}

/** «12 unidades · 3 productos», o «Sin material». */
export function resumenBotiquin(b) {
  if (!b?.unidades) return 'Sin material';
  const u = `${b.unidades} unidad${b.unidades === 1 ? '' : 'es'}`;
  const p = `${b.lineas} lote${b.lineas === 1 ? '' : 's'}`;
  return `${u} · ${p}`;
}

/** Cómo se nombra una ambulancia de una fila de «dónde está». */
export function nombreAmbulancia(a) {
  return a?.ambulancia || 'Solo personal';
}

/** «UVI-07 · TRB-2026-0130» (o solo lo que haya). */
export function textoDonde(a) {
  return [nombreAmbulancia(a), a?.identificador].filter(Boolean).join(' · ');
}

/** «En servicio: UVI-07 · TRB-…», «Próximo: …» o '' si no va en ninguna. */
export function textoDondeEsta(b) {
  if (b?.en_servicio) return `En servicio: ${textoDonde(b.en_servicio)}`;
  if (b?.proxima) return `Próximo: ${textoDonde(b.proxima)}`;
  return '';
}

const ESTADO_ASIGNACION = {
  programada: 'Programada', activa: 'En curso', finalizada: 'Finalizada', cancelada: 'Cancelada',
};
export const estadoAsignacion = (e) => ESTADO_ASIGNACION[e] || e;

/** Las líneas de la tarjeta de Reposición: «3 × Gasas · cad. 05/2028». */
export function textoLinea(l) {
  const cad = l.caducidad ? `cad. ${textoCaducidad(l.caducidad)}` : 'sin fecha';
  return `${l.cantidad} × ${l.nombre} · ${cad}`;
}

export const TIPO_MOVIMIENTO_BOTIQUIN = {
  carga:      { label: 'Añadido del almacén', clase: 'badge-green' },
  devolucion: { label: 'Devuelto al almacén', clase: 'badge-gray' },
  descarte:   { label: 'Descarte',            clase: 'badge-red' },
  uso:        { label: 'Gastado en servicio', clase: 'badge-blue' },
  ajuste:     { label: 'Recuento / corrección', clase: 'badge-yellow' },
};
