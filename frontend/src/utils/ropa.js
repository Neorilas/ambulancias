/**
 * utils/ropa.js
 * Lógica pura de la pestaña Ropa del almacén (MAPA_CODIGO.md §2.14), sin React.
 * Solo la importan los componentes de ropa (chunk lazy del almacén).
 */

import { TALLAS_ROPA, TIPOS_MOV_ROPA, TIPO_MOV_ROPA_LABELS } from './constants.js';

export { TALLAS_ROPA, TIPO_MOV_ROPA_LABELS };

const MAX_DESTINO = 150;

export const TIPO_MOV_ROPA = {
  entrada:    { label: 'Entrada',    clase: 'badge-green' },
  entrega:    { label: 'Entrega',    clase: 'badge-blue' },
  devolucion: { label: 'Devolución', clase: 'badge-yellow' },
  ajuste:     { label: 'Recuento',   clase: 'badge-gray' },
};

export const FILTROS_TIPO_ROPA = [
  { key: '', label: 'Todos' },
  { key: 'entrada', label: 'Entrada' },
  { key: 'entrega', label: 'Entrega' },
  { key: 'devolucion', label: 'Devolución' },
  { key: 'ajuste', label: 'Recuento' },
];

/** Sin retiradas salvo que se pida; las retiradas con stock salen siempre. */
export function filtrarPrendas(prendas, { retiradas = false } = {}) {
  return prendas.filter(p => p.activo || retiradas || p.total > 0);
}

/** [{ talla, stock }] en el orden de las tallas, solo con stock > 0. */
export function tallasConStock(prenda) {
  return TALLAS_ROPA
    .map(talla => ({ talla, stock: Number(prenda?.stock?.[talla]) || 0 }))
    .filter(t => t.stock > 0);
}

/** Filtro del historial, normalizado desde la URL (claves sin el prefijo `ropa_`). */
export function filtroHistorialRopa({ tipo = '', empleado = '', pagina = '1' } = {}) {
  if (!TIPOS_MOV_ROPA.includes(tipo)) tipo = '';
  const vale = tipo === 'entrega' || tipo === 'devolucion';
  if (!vale || !(empleado === 'otros' || /^\d+$/.test(empleado))) empleado = '';
  return { tipo, empleado, pagina };
}

/** Los parámetros de `almacenService.ropaMovimientos`, sin vacíos. */
export function paramsHistorialRopa(f, pagina, limit) {
  const p = { tipo: f.tipo, empleado: f.empleado, page: pagina, limit };
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== '' && v != null));
}

/** De { XS: '', M: '3' } a { tallas: { M: 3 } } o { error }. En blanco = no contada. */
export function payloadRecuento(casillas) {
  const tallas = {};
  for (const talla of TALLAS_ROPA) {
    const t = String(casillas?.[talla] ?? '').trim();
    if (t === '') continue;
    if (!/^\d{1,5}$/.test(t)) return { error: `En la talla ${talla} pon un número entero, 0 o más` };
    tallas[talla] = Number(t);
  }
  if (Object.keys(tallas).length === 0) return { error: 'No has contado ninguna talla' };
  return { tallas };
}

/** Empleado o destino de texto libre, uno solo. */
function validarDestinatario({ modo = 'empleado', empleadoId, destino }, verbo) {
  if (modo === 'otro') {
    const d = String(destino || '').trim();
    if (!d) return { error: verbo === 'devolucion' ? 'Di quién lo devuelve' : 'Di adónde va' };
    if (d.length > MAX_DESTINO) return { error: `El destino no puede pasar de ${MAX_DESTINO} caracteres` };
    return { campos: { destino: d } };
  }
  if (!empleadoId) return { error: 'Elige un empleado' };
  return { campos: { empleado_id: Number(empleadoId) } };
}

function cantidadEntera(c) {
  const t = String(c ?? '').trim();
  return /^\d{1,5}$/.test(t) && Number(t) > 0 ? Number(t) : null;
}

/** Cuerpo listo para la API de una entrega, o { error }. */
export function validarEntrega(f, prendaElegida) {
  const talla = f.talla;
  if (!TALLAS_ROPA.includes(talla)) return { error: 'Elige la talla' };
  const n = cantidadEntera(f.cantidad);
  if (!n) return { error: 'Pon cuántas unidades salen' };
  const stock = Number(prendaElegida?.stock?.[talla]) || 0;
  if (n > stock) return { error: stock > 0 ? `De esa talla solo quedan ${stock}` : 'De esa talla no queda nada' };
  const dest = validarDestinatario(f, 'entrega');
  if (dest.error) return dest;
  return { datos: { tipo: 'entrega', prenda_id: f.prenda ?? prendaElegida?.id, talla, cantidad: n, notas: f.notas || undefined, ...dest.campos } };
}

/** Cuerpo de una devolución, sin tope de stock (el tope por empleado lo pone el backend). */
export function validarDevolucion(f) {
  const talla = f.talla;
  if (!TALLAS_ROPA.includes(talla)) return { error: 'Elige la talla' };
  const n = cantidadEntera(f.cantidad);
  if (!n) return { error: 'Pon cuántas unidades se devuelven' };
  const dest = validarDestinatario(f, 'devolucion');
  if (dest.error) return dest;
  return { datos: { tipo: 'devolucion', prenda_id: f.prenda, talla, cantidad: n, notas: f.notas || undefined, ...dest.campos } };
}

/** A quién va (o de quién viene) un movimiento. */
export function destinoRopa(m) {
  if (m.tipo !== 'entrega' && m.tipo !== 'devolucion') return '—';
  if (m.empleado_id) return m.empleado || `Empleado #${m.empleado_id}`;
  return m.destino || '—';
}

export function etiquetaEmpleado(e) {
  return e.activo ? e.nombre : `${e.nombre} (baja)`;
}

/** Lo que tiene ahora, agrupado por prenda con el neto: [{ prenda, detalle: 'M × 2 · XL × 1', total }]. */
export function textoEntregado(filas) {
  const porPrenda = new Map();
  for (const f of filas) {
    if (!f.neto) continue;
    const g = porPrenda.get(f.prenda_id) || { prenda: f.prenda, partes: [], total: 0 };
    g.partes.push(`${f.talla} × ${f.neto}`);
    g.total += f.neto;
    porPrenda.set(f.prenda_id, g);
  }
  return [...porPrenda.values()].map(g => ({ prenda: g.prenda, detalle: g.partes.join(' · '), total: g.total }));
}

/** Total devuelto por ese empleado (para «Ha devuelto N»). */
export function devueltoTotal(filas) {
  return filas.reduce((s, f) => s + (f.devuelto || 0), 0);
}
