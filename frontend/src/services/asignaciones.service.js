import api from './api.js';
import { conReintentos, SUBIDA_FOTO_TIMEOUT_MS } from '../utils/subidaFotos.js';

export const asignacionesService = {
  list(params = {}) {
    return api.get('/asignaciones', { params }).then(r => r.data);
  },
  /** Asignaciones con la alarma de «sin iniciar» sonando (solo gestión). */
  alarmas() {
    return api.get('/asignaciones/alarmas').then(r => r.data.data);
  },
  /**
   * Gasto por tandas durante el servicio (v67): { tandas, total_medicacion,
   * abierta, puede_apuntar, finalizado_at, finalizado_por }. Las tandas se
   * MANDAN por la cola del móvil (utils/colaGasto.js), no desde aquí.
   */
  gasto(id) {
    return api.get(`/asignaciones/${id}/gasto`).then(r => r.data.data);
  },
  /** Lotes con existencias de la ambulancia, sin caducados: { ubicacion, motivo, lotes, hoy }. */
  medicacionDisponible(id) {
    return api.get(`/asignaciones/${id}/medicacion-disponible`).then(r => r.data.data);
  },
  corregirTandaGasto(id, tandaId, material) {
    return api.put(`/asignaciones/${id}/gasto/tandas/${tandaId}`, { material }).then(r => r.data.data);
  },
  quitarMedicacionGasto(id, lineaId) {
    return api.delete(`/asignaciones/${id}/gasto/medicacion/${lineaId}`).then(r => r.data.data);
  },
  /** Quita una línea de material de un botiquín del gasto (v68); devuelve el gasto. */
  quitarBotiquinGasto(id, lineaId) {
    return api.delete(`/asignaciones/${id}/gasto/botiquin/${lineaId}`).then(r => r.data.data);
  },
  /** Lista de equipos a revisar al iniciar y al finalizar (v50): [{ id, nombre }]. */
  productosRevision() {
    return api.get('/asignaciones/revision-material/productos').then(r => r.data.data);
  },
  /**
   * Revisión de material de INICIO (v50). Sin conReintentos (es para
   * subidas): el reintento lo hace el usuario y el backend es idempotente.
   * La de fin va dentro del cuerpo de `finalizar` (`revision_material`).
   */
  registrarRevisionInicio(id, data) {
    return api.post(`/asignaciones/${id}/revision-material`, data).then(r => r.data.data);
  },
  get(id) {
    return api.get(`/asignaciones/${id}`).then(r => r.data.data);
  },
  create(data) {
    return api.post('/asignaciones', data).then(r => r.data.data);
  },
  update(id, data) {
    return api.put(`/asignaciones/${id}`, data).then(r => r.data.data);
  },
  delete(id) {
    return api.delete(`/asignaciones/${id}`).then(r => r.data);
  },
  activar(id) {
    return api.post(`/asignaciones/${id}/activar`).then(r => r.data.data);
  },
  // «Continuar sin fotos» al iniciar (v77). Idempotente en el backend
  omitirFotosInicio(id) {
    return api.post(`/asignaciones/${id}/omitir-fotos-inicio`).then(r => r.data.data);
  },
  registrarLlegada(id) {
    return api.post(`/asignaciones/${id}/llegada`).then(r => r.data.data);
  },
  // motivo_fin solo hace falta si termina antes de fecha_fin.
  registrarFinServicio(id, motivoFin = null) {
    return api.post(`/asignaciones/${id}/fin-servicio`, { motivo_fin: motivoFin }).then(r => r.data.data);
  },
  // Jornadas por día (v39). motivo_fin solo si termina más de 30 min antes.
  iniciarJornada(id, jornadaId) {
    return api.post(`/asignaciones/${id}/jornadas/${jornadaId}/inicio`).then(r => r.data.data);
  },
  finalizarJornada(id, jornadaId, motivoFin = null) {
    return api.post(`/asignaciones/${id}/jornadas/${jornadaId}/fin`, { motivo_fin: motivoFin }).then(r => r.data.data);
  },
  finalizar(id, data) {
    return api.post(`/asignaciones/${id}/finalizar`, data).then(r => r.data.data);
  },
  uploadEvidencia(id, formData) {
    // Timeout largo y reintentos ante fallos de red: ver utils/subidaFotos.js
    return conReintentos(() => api.post(`/asignaciones/${id}/evidencias`, formData, {
      headers: { 'Content-Type': undefined },
      timeout: SUBIDA_FOTO_TIMEOUT_MS,
    })).then(r => r.data.data);
  },
  crearIncidencia(id, data) {
    return api.post(`/asignaciones/${id}/incidencias`, data).then(r => r.data.data);
  },
};
