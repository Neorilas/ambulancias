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

  async anonimizar(id) {
    try {
      const r = await api.post(`/postulantes/${id}/anonimizar`);
      return r.data.data;
    } catch (err) {
      throw await mensajeDeError(err, 'No se pudo anonimizar');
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
