import api from './api.js';
import { avisarMedicacion } from './avisosMedicacion.service.js';

/**
 * services/almacen.service.js
 * Almacén de material. Solo admin y superadmin: cualquier otro se lleva el 404
 * del backend (routes/almacen.routes.js).
 */

/** El mensaje del backend, o el de por defecto. */
function conMensaje(err, porDefecto) {
  return Object.assign(new Error(err.response?.data?.message || porDefecto), { status: err.response?.status });
}

async function pedir(promesa, porDefecto) {
  try {
    const r = await promesa;
    return r.data;
  } catch (err) {
    throw conMensaje(err, porDefecto);
  }
}

/** Una escritura de medicación: devuelve el resultado con el mensaje y avisa al menú. */
async function escribir(promesa, porDefecto) {
  const d = await pedir(promesa, porDefecto);
  avisarMedicacion();
  return { ...(d.data || {}), message: d.message };
}

const sinVacios = (params) => Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));

export const almacenService = {
  /** El catálogo entero con el stock de cada producto (sin paginar). */
  productos() {
    return pedir(api.get('/almacen/productos'), 'No se pudo cargar el almacén').then(d => d.data);
  },
  /** Un producto con sus lotes. */
  producto(id) {
    return pedir(api.get(`/almacen/productos/${id}`), 'No se pudo cargar el producto').then(d => d.data);
  },
  crearProducto(datos) {
    return pedir(api.post('/almacen/productos', datos), 'No se pudo guardar el producto').then(d => d.data);
  },
  guardarProducto(id, datos) {
    return pedir(api.put(`/almacen/productos/${id}`, datos), 'No se pudo guardar el producto').then(d => d.data);
  },
  /** { id, lote_id, producto } con el producto ya recalculado. */
  movimiento(datos) {
    return pedir(api.post('/almacen/movimientos', datos), 'No se pudo apuntar el movimiento').then(d => d.data);
  },
  recuento(loteId, stockReal, notas) {
    return pedir(api.post(`/almacen/lotes/${loteId}/recuento`, { stock_real: stockReal, notas }), 'No se pudo apuntar el recuento')
      .then(d => ({ ...d.data, message: d.message }));
  },
  /** Recuento de todos los lotes de un producto: { producto, ajustes, message }. */
  recuentoProducto(productoId, { lotes, nuevos, notas }) {
    return pedir(api.post(`/almacen/productos/${productoId}/recuento`, { lotes, nuevos, notas }), 'No se pudo apuntar el recuento')
      .then(d => ({ ...d.data, message: d.message }));
  },
  corregirCaducidad(loteId, caducidad) {
    return pedir(api.put(`/almacen/lotes/${loteId}`, { caducidad }), 'No se pudo corregir la caducidad').then(d => d.data);
  },
  /** { data, pagination }. Filtros: producto_id, vehicle_id, tipo, page, limit. */
  movimientos(params = {}) {
    const limpios = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== '' && v != null));
    return pedir(api.get('/almacen/movimientos', { params: limpios }), 'No se pudieron cargar los movimientos');
  },

  // ── Medicación de ambulancias y Enfermería (MAPA_CODIGO.md §2.13) ──────────
  /** El catálogo de medicamentos (activos e inactivos). */
  medicamentos() {
    return pedir(api.get('/almacen/medicamentos'), 'No se pudo cargar el catálogo').then(d => d.data);
  },
  crearMedicamento(datos) {
    return escribir(api.post('/almacen/medicamentos', datos), 'No se pudo guardar el medicamento');
  },
  guardarMedicamento(id, datos) {
    return escribir(api.put(`/almacen/medicamentos/${id}`, datos), 'No se pudo guardar el medicamento');
  },
  /** { ubicaciones, dias_aviso, hoy, disponibles? } — `disponibles` = vehículos que aún no son ubicación. */
  medicacionUbicaciones({ disponibles = false } = {}) {
    return pedir(api.get('/almacen/medicacion/ubicaciones', { params: disponibles ? { disponibles: 1 } : {} }),
      'No se pudieron cargar las ubicaciones').then(d => d.data);
  },
  /** { ubicacion, medicamentos, dias_aviso, hoy }. `vacios`: enseña también los lotes a 0. */
  medicacionUbicacion(id, { vacios = false } = {}) {
    return pedir(api.get(`/almacen/medicacion/ubicaciones/${id}`, { params: vacios ? { vacios: 1 } : {} }),
      'No se pudo cargar la medicación').then(d => d.data);
  },
  anadirUbicacion(datos) {
    return escribir(api.post('/almacen/medicacion/ubicaciones', datos), 'No se pudo añadir el vehículo');
  },
  guardarUbicacion(id, datos) {
    return escribir(api.put(`/almacen/medicacion/ubicaciones/${id}`, datos), 'No se pudo guardar');
  },
  quitarUbicacion(id) {
    return escribir(api.delete(`/almacen/medicacion/ubicaciones/${id}`), 'No se pudo quitar de medicación');
  },
  medicacionAlta(ubicacionId, datos) {
    return escribir(api.post(`/almacen/medicacion/ubicaciones/${ubicacionId}/lotes`, datos), 'No se pudo añadir la medicación');
  },
  medicacionUso(loteId, datos) {
    return escribir(api.post(`/almacen/medicacion/lotes/${loteId}/uso`, datos), 'No se pudo apuntar el uso');
  },
  medicacionDescarte(loteId, datos) {
    return escribir(api.post(`/almacen/medicacion/lotes/${loteId}/descarte`, datos), 'No se pudo descartar');
  },
  medicacionRecuento(loteId, stockReal, notas) {
    return escribir(api.post(`/almacen/medicacion/lotes/${loteId}/recuento`, { stock_real: stockReal, notas }), 'No se pudo apuntar el recuento');
  },
  medicacionTraslado(loteId, datos) {
    return escribir(api.post(`/almacen/medicacion/lotes/${loteId}/traslado`, datos), 'No se pudo trasladar');
  },
  medicacionFecha(loteId, datos) {
    return escribir(api.post(`/almacen/medicacion/lotes/${loteId}/fecha`, datos), 'No se pudo poner la fecha');
  },
  reponerMedicacion(datos) {
    return escribir(api.post('/almacen/medicacion/reposiciones', datos), 'No se pudo apuntar la reposición');
  },
  cerrarDescarte(id, motivo) {
    return escribir(api.post(`/almacen/medicacion/descartes/${id}/cerrar`, { motivo }), 'No se pudo cerrar el descarte');
  },
  reabrirDescarte(id) {
    return escribir(api.delete(`/almacen/medicacion/descartes/${id}/cerrar`), 'No se pudo deshacer el cierre');
  },
  /** Carga la lista mínima: { ubicacion_ids } o { todas_vacias: true } → { cargadas, saltadas }. */
  sembrarMedicacion(datos) {
    return escribir(api.post('/almacen/medicacion/sembrar', datos), 'No se pudo cargar la lista mínima');
  },
  /** { dias_aviso, hoy, recuentos, lotes }. Filtros: estado, ubicacion_id. */
  medicacionCaducidades(params = {}) {
    return pedir(api.get('/almacen/medicacion/caducidades', { params: sinVacios(params) }),
      'No se pudieron cargar las caducidades').then(d => d.data);
  },
  /** { dias_aviso, tarjetas }. Filtro: ubicacion_id. */
  medicacionPendientes(params = {}) {
    return pedir(api.get('/almacen/medicacion/pendientes', { params: sinVacios(params) }),
      'No se pudo cargar lo pendiente de reponer').then(d => d.data);
  },
  /** { data, pagination }. Filtros: ubicacion_id, medicamento, tipo, desde, hasta, page, limit. */
  medicacionMovimientos(params = {}) {
    return pedir(api.get('/almacen/medicacion/movimientos', { params: sinVacios(params) }),
      'No se pudo cargar el historial de medicación');
  },

  // ── Ropa (MAPA_CODIGO.md §2.14) ───────────────────────────────────────────
  // Con `pedir`, no `escribir`: la ropa no toca el contador de medicación del menú.
  /** { tallas, prendas } */
  ropaPrendas() {
    return pedir(api.get('/almacen/ropa/prendas'), 'No se pudo cargar la ropa').then(d => d.data);
  },
  crearPrenda(datos) {
    return pedir(api.post('/almacen/ropa/prendas', datos), 'No se pudo guardar la prenda')
      .then(d => ({ ...d.data, message: d.message }));
  },
  guardarPrenda(id, datos) {
    return pedir(api.put(`/almacen/ropa/prendas/${id}`, datos), 'No se pudo guardar la prenda')
      .then(d => ({ ...d.data, message: d.message }));
  },
  /** Entrada, entrega o devolución → { id, prenda, message }. */
  ropaMovimiento(datos) {
    return pedir(api.post('/almacen/ropa/movimientos', datos), 'No se pudo apuntar el movimiento')
      .then(d => ({ ...d.data, message: d.message }));
  },
  /** { prenda, ajustes, message } */
  ropaRecuento(prendaId, { tallas, notas }) {
    return pedir(api.post(`/almacen/ropa/prendas/${prendaId}/recuento`, { tallas, notas }), 'No se pudo apuntar el recuento')
      .then(d => ({ ...d.data, message: d.message }));
  },
  /** { data, pagination }. Filtros: tipo, empleado, prenda_id, page, limit. */
  ropaMovimientos(params = {}) {
    return pedir(api.get('/almacen/ropa/movimientos', { params: sinVacios(params) }),
      'No se pudo cargar el historial de ropa');
  },
  ropaEmpleados() {
    return pedir(api.get('/almacen/ropa/empleados'), 'No se pudo cargar la lista de empleados').then(d => d.data);
  },
  /** Por prenda y talla: entregado, devuelto y neto de un empleado (id u 'otros'). */
  ropaEntregado(empleado) {
    return pedir(api.get('/almacen/ropa/entregado', { params: { empleado } }), 'No se pudo cargar lo entregado')
      .then(d => d.data);
  },
};
