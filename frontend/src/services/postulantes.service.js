import api from './api.js';
import { SUBIDA_FOTO_TIMEOUT_MS } from '../utils/subidaFotos.js';
import { nombreDescargaCv } from '../utils/postulantes.js';

/**
 * services/postulantes.service.js
 * Los CV que llegan al buzón de RRHH (MAPA_CODIGO.md §2.15). Solo
 * administrador y superadmin: cualquier otro se lleva el 404 del backend.
 */

/** Con responseType 'blob' el JSON de error llega también como Blob. */
async function mensajeDeError(err, porDefecto) {
  let mensaje = err.response?.data?.message;
  if (!mensaje && err.response?.data?.text) {
    try { mensaje = JSON.parse(await err.response.data.text())?.message; } catch { /* no era JSON */ }
  }
  return Object.assign(new Error(mensaje || porDefecto), { status: err.response?.status });
}

export const postulantesService = {
  /** { items, total, page, pages }. `estado` puede ser 'anonimizado'. */
  listar(params = {}) {
    return api.get('/postulantes', { params }).then(r => r.data.data);
  },

  obtener(id) {
    return api.get(`/postulantes/${id}`).then(r => r.data.data);
  },

  /** `datos`: { estado?, notas?, nombre?, email?, telefono? }. Devuelve la ficha. */
  async actualizar(id, datos) {
    try {
      const r = await api.patch(`/postulantes/${id}`, datos);
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo guardar');
    }
  },

  /** Vuelve a sacar nombre, email y teléfono de los CV guardados (no pisa lo corregido a mano). Devuelve la ficha. */
  async reextraer(id) {
    try {
      const r = await api.post(`/postulantes/${id}/reextraer`);
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudieron volver a sacar los datos');
    }
  },

  async anonimizar(id) {
    try {
      const r = await api.post(`/postulantes/${id}/anonimizar`);
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo anonimizar');
    }
  },

  /**
   * Los bytes de un CV para pintarlos en la vista previa (pdf.js). `?vista=1`
   * hace que la auditoría lo apunte como `ver_cv` y no como descarga.
   * @returns {Promise<ArrayBuffer>}
   */
  async vistaCv(postulante, adjunto) {
    try {
      const r = await api.get(`/postulantes/${postulante.id}/adjuntos/${adjunto.id}/descarga`,
        { params: { vista: 1 }, responseType: 'arraybuffer' });
      return r.data;
    } catch (err) {
      throw Object.assign(new Error('No se pudo cargar el CV'), { status: err.response?.status });
    }
  },

  /** «Este dato está mal»: `datos` { campo, valor_correcto?, motivo }. Devuelve la ficha. */
  async corregir(id, datos) {
    try {
      const r = await api.post(`/postulantes/${id}/correcciones`, datos);
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo apuntar la corrección');
    }
  },

  /** { items, total, page, pages, pendientes }. `revisada`: '0' | '1' | sin filtro. */
  listarCorrecciones(params = {}) {
    return api.get('/postulantes/correcciones', { params }).then(r => r.data.data);
  },

  async marcarCorreccion(id, revisada) {
    try {
      const r = await api.patch(`/postulantes/correcciones/${id}`, { revisada });
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo actualizar el aviso');
    }
  },

  /** { configurado, buzon, carpeta, ultima } */
  buzon() {
    return api.get('/postulantes/buzon').then(r => r.data.data);
  },

  /** Lee el buzón ahora. Devuelve el mismo estado, con la revisión recién hecha. */
  async revisarBuzon() {
    try {
      const r = await api.post('/postulantes/buzon/revisar', {}, { timeout: SUBIDA_FOTO_TIMEOUT_MS });
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo revisar el buzón');
    }
  },

  /**
   * Va por axios (con el token), nunca por un <a href> ni window.open: no
   * llevaría el Authorization y además abriría el fichero. El blob se entrega
   * al navegador como descarga y se suelta.
   */
  async descargarCv(postulante, adjunto) {
    let r;
    try {
      r = await api.get(`/postulantes/${postulante.id}/adjuntos/${adjunto.id}/descarga`, { responseType: 'blob' });
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo descargar el CV');
    }
    const url = URL.createObjectURL(r.data);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = nombreDescargaCv(postulante, adjunto);
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  },
};
