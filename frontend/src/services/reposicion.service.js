import api from './api.js';

/**
 * services/reposicion.service.js
 * Reposición del material gastado en las ambulancias (v48, MAPA_CODIGO.md §2.11).
 * Administración, gestores y superadmin; para el resto el backend da 404
 * (routes/reposicion.routes.js).
 */

/** Evento de ventana con el nuevo recuento: el menú lo escucha para no esperar a la siguiente consulta. */
export const EVENTO_REPOSICION = 'reposicion:pendientes';

function avisarMenu(pendientes) {
  if (typeof pendientes === 'number') {
    window.dispatchEvent(new CustomEvent(EVENTO_REPOSICION, { detail: { pendientes } }));
  }
}

export const reposicionService = {
  /** estado: 'pendiente' (los más antiguos arriba) | 'repuesto' (los últimos 100) */
  list(estado = 'pendiente') {
    return api.get('/reposicion', { params: { estado } }).then(r => r.data.data);
  },

  /** Cuántos cierres con gasto, revisiones con faltas y botiquines con gasto quedan sin reponer (contador del menú). */
  pendientes() {
    return api.get('/reposicion/pendientes').then(r => r.data.data.pendientes);
  },

  async marcarRepuesto(id) {
    const data = (await api.post(`/reposicion/${id}/repuesto`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  /**
   * Revisiones de material con faltas (v51). estado: 'pendiente' | 'repuesto'.
   * El id de las dos acciones de abajo es el de la REVISIÓN, no el de la asignación.
   */
  faltas(estado = 'pendiente') {
    return api.get('/reposicion/faltas', { params: { estado } }).then(r => r.data.data);
  },

  /**
   * Gasto de los botiquines (v68): una tarjeta por (asignación, botiquín).
   * El id de las acciones de abajo es el de `asignacion_botiquines`; no
   * mueven stock (reponer de verdad es «Añadir del almacén» en el botiquín).
   */
  botiquines(estado = 'pendiente') {
    return api.get('/reposicion/botiquines', { params: { estado } }).then(r => r.data.data);
  },

  async marcarBotiquinRepuesto(id) {
    const data = (await api.post(`/reposicion/botiquines/${id}/repuesto`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  async descartarBotiquin(id) {
    const data = (await api.post(`/reposicion/botiquines/${id}/descartado`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  async deshacerBotiquin(id) {
    const data = (await api.delete(`/reposicion/botiquines/${id}/repuesto`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  async marcarFaltaRepuesta(id) {
    const data = (await api.post(`/reposicion/faltas/${id}/repuesto`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  async deshacerFalta(id) {
    const data = (await api.delete(`/reposicion/faltas/${id}/repuesto`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  /** Quita el aviso sin reponer nada (v59). Se deshace con `deshacer`. */
  async descartar(id) {
    const data = (await api.post(`/reposicion/${id}/descartado`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  async descartarFalta(id) {
    const data = (await api.post(`/reposicion/faltas/${id}/descartado`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },

  async deshacer(id) {
    const data = (await api.delete(`/reposicion/${id}/repuesto`)).data.data;
    avisarMenu(data.pendientes);
    return data;
  },
};
