import api from './api.js';

/**
 * services/botiquines.service.js
 * Botiquines (v68, MAPA_CODIGO.md §2.15). Administradores y gestores
 * (`gestionar_botiquines`); para el resto el backend da 404
 * (routes/botiquines.routes.js).
 *
 * Lo usa también `components/trabajos/BotiquinesAmbulancia.jsx`, que va en el
 * bundle del trabajo: este fichero no importa nada de `utils/almacen.js`.
 */

/** El error con el mensaje del backend (p. ej. «De ese lote solo quedan 2»). */
function conMensaje(err, porDefecto) {
  // `config` y `code` para que `reportarFalloDeCarga` distinga un fallo de red
  return Object.assign(new Error(err.response?.data?.message || porDefecto), {
    status: err.response?.status, config: err.config, code: err.code, response: err.response,
  });
}

async function pedir(promesa, porDefecto) {
  try {
    return (await promesa).data;
  } catch (err) {
    throw conMensaje(err, porDefecto);
  }
}

export const botiquinesService = {
  /** { botiquines, hoy }. `retirados`: incluye los retirados. */
  list({ retirados = false } = {}) {
    return pedir(api.get('/botiquines', { params: retirados ? { retirados: 1 } : {} }), 'No se pudieron cargar los botiquines')
      .then(d => d.data);
  },
  crear(datos) {
    return pedir(api.post('/botiquines', datos), 'No se pudo crear el botiquín').then(d => d.data);
  },
  /** La ficha: stock por lote, dónde está y las últimas asignaciones. */
  get(id) {
    return pedir(api.get(`/botiquines/${id}`), 'No se pudo cargar el botiquín').then(d => d.data);
  },
  guardar(id, datos) {
    return pedir(api.put(`/botiquines/${id}`, datos), 'No se pudo guardar el botiquín').then(d => d.data);
  },
  /** El historial paginado: { data, total, page, limit… }. */
  movimientos(id, { page = 1, limit = 20 } = {}) {
    return pedir(api.get(`/botiquines/${id}/movimientos`, { params: { page, limit } }), 'No se pudo cargar el historial');
  },
  /** Lotes del almacén con stock y sin caducar, para «Añadir del almacén». */
  almacen(buscar = '') {
    return pedir(api.get('/botiquines/almacen', { params: buscar ? { buscar } : {} }), 'No se pudo cargar el almacén')
      .then(d => d.data);
  },
  cargar(id, { lote_id, cantidad }) {
    return pedir(api.post(`/botiquines/${id}/carga`, { lote_id, cantidad }), 'No se pudo añadir el material').then(d => d.data);
  },
  devolver(id, { lote_id, cantidad }) {
    return pedir(api.post(`/botiquines/${id}/devolucion`, { lote_id, cantidad }), 'No se pudo devolver el material').then(d => d.data);
  },
  descartar(id, { lote_id, cantidad, notas }) {
    return pedir(api.post(`/botiquines/${id}/descarte`, { lote_id, cantidad, notas }), 'No se pudo descartar el material').then(d => d.data);
  },
  recontar(id, { lote_id, cantidad_real, notas }) {
    return pedir(api.post(`/botiquines/${id}/recuento`, { lote_id, cantidad_real, notas }), 'No se pudo apuntar el recuento')
      .then(d => d.data);
  },

  /** Botiquines activos para el selector de una ambulancia: [{ id, nombre, ya_lleva, ocupado }]. */
  paraAsignacion(asignacionId) {
    return pedir(api.get(`/botiquines/para-asignacion/${asignacionId}`), 'No se pudieron cargar los botiquines')
      .then(d => d.data);
  },
  asignar(asignacionId, botiquinId) {
    return pedir(api.post(`/botiquines/asignaciones/${asignacionId}`, { botiquin_id: botiquinId }), 'No se pudo añadir el botiquín')
      .then(d => d.data);
  },
  quitar(asignacionId, botiquinId) {
    return pedir(api.delete(`/botiquines/asignaciones/${asignacionId}/${botiquinId}`), 'No se pudo quitar el botiquín')
      .then(d => d.data);
  },
};
