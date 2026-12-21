/**
 * controllers/postulantes.controller.js
 * Los CV que llegan al buzón de RRHH (docs/MAPA_CODIGO.md §2.16). Traduce
 * HTTP: la lógica está en services/postulantes.service.js y el buzón en
 * services/buzonPostulantes.service.js.
 *
 * Solo `ver_postulantes` (administrador; superadmin por código), y oculto para
 * el resto (404). Cada descarga de un CV queda en la auditoría.
 */

'use strict';

const { success, error, notFound } = require('../utils/response.utils');
const { logAudit, logAccesoSensible } = require('../services/auditoria.service');
const { nombreDescargaCv } = require('../utils/postulantes.utils');
const servicio = require('../services/postulantes.service');
const { POSTULANTE_FILTROS_CARNET, POSTULANTE_TIPOS_CARNET } = require('../config/constants');
const buzon    = require('../services/buzonPostulantes.service');

function idDe(valor) {
  const n = Number(valor);
  return Number.isInteger(n) && n >= 1 ? n : null;
}

/** El usuario y la IP para la auditoría. */
const quien = (req) => ({
  userId: req.user?.id, userInfo: req.user?.username, ip: req.ip, userAgent: req.headers?.['user-agent'],
});

/** Traduce un error con `status` (409, 422…) del servicio; el resto va al manejador. */
function errorDeServicio(err, res, next) {
  if (err && err.status) return error(res, err.message, err.status);
  return next(err);
}

/** Un filtro de lista cerrada: vacío = sin filtrar; fuera de la lista = undefined (400). */
function filtroDe(valor, lista) {
  if (valor === undefined || valor === '') return null;
  return typeof valor === 'string' && lista.includes(valor) ? valor : undefined;
}

/** GET /postulantes — la página pedida, con buscador y filtros de estado, perfil y carnet. */
async function listPostulantes(req, res, next) {
  try {
    const carnet = filtroDe(req.query?.carnet, POSTULANTE_FILTROS_CARNET);
    if (carnet === undefined) return error(res, 'Filtro de carnet no válido', 400);
    const carnetTipo = filtroDe(req.query?.carnet_tipo, POSTULANTE_TIPOS_CARNET);
    if (carnetTipo === undefined) return error(res, 'Tipo de carnet no válido', 400);
    return success(res, await servicio.listar({
      q: req.query?.q, estado: req.query?.estado, perfil: req.query?.perfil,
      carnet: carnet ?? undefined, carnetTipo: carnetTipo ?? undefined, page: req.query?.page,
    }));
  } catch (err) { next(err); }
}

/** GET /postulantes/:id — la ficha con el cuerpo y los adjuntos (sin contenido). */
async function getPostulante(req, res, next) {
  try {
    const id = idDe(req.params.id);
    if (!id) return error(res, 'Postulante no válido', 400);
    const p = await servicio.detalle(id);
    if (!p) return notFound(res, 'Postulante');
    await logAccesoSensible(req, { action: 'ver_postulante', entityType: 'postulante', entityId: id });
    return success(res, p);
  } catch (err) { next(err); }
}

/** PATCH /postulantes/:id — estado, notas y datos de contacto. */
async function updatePostulante(req, res, next) {
  try {
    const id = idDe(req.params.id);
    if (!id) return error(res, 'Postulante no válido', 400);
    const r = await servicio.actualizar(id, req.body || {}, req.user);
    if (!r) return notFound(res, 'Postulante');
    if (Object.keys(r.cambios).length) {
      await logAudit({
        ...quien(req), action: 'update_postulante', entityType: 'postulante', entityId: id,
        // El estado con antes/despues; de lo demás, solo qué campos (nunca sus valores)
        details: { cambios: Object.fromEntries(Object.entries(r.cambios).map(([k, v]) => [k, v === true ? 'modificado' : v])) },
      });
    }
    return success(res, await servicio.detalle(id), 'Postulante actualizado');
  } catch (err) { errorDeServicio(err, res, next); }
}

/** POST /postulantes/:id/anonimizar — derecho de supresión (RGPD art. 17). */
async function anonimizarPostulante(req, res, next) {
  try {
    const id = idDe(req.params.id);
    if (!id) return error(res, 'Postulante no válido', 400);
    const p = await servicio.detalle(id);
    if (!p) return notFound(res, 'Postulante');
    if (p.anonimizado_at) return error(res, 'El postulante ya está anonimizado', 409);
    await servicio.anonimizarUno(id);
    await logAudit({ ...quien(req), action: 'anonimizar_postulante', entityType: 'postulante', entityId: id, details: { motivo: 'manual' } });
    return success(res, await servicio.detalle(id), 'Postulante anonimizado');
  } catch (err) { next(err); }
}

/** POST /postulantes/:id/reextraer — vuelve a sacar nombre, email, teléfono, perfil y carnet de los CV guardados. */
async function reextraerPostulante(req, res, next) {
  try {
    const id = idDe(req.params.id);
    if (!id) return error(res, 'Postulante no válido', 400);
    const r = await servicio.reextraer(id);
    if (!r) return notFound(res, 'Postulante');
    // Solo qué campos cambiaron: nunca los valores
    await logAudit({ ...quien(req), action: 'reextraer_postulante', entityType: 'postulante', entityId: id, details: { campos: Object.keys(r.cambios) } });
    return success(res, await servicio.detalle(id), 'Datos vueltos a sacar del CV');
  } catch (err) { errorDeServicio(err, res, next); }
}

/** POST /postulantes/:id/correcciones — «este dato está mal sacado» (y, si hay valor correcto, lo aplica). */
async function createCorreccion(req, res, next) {
  try {
    const id = idDe(req.params.id);
    if (!id) return error(res, 'Postulante no válido', 400);
    const r = await servicio.corregir(id, req.body || {}, req.user);
    if (!r) return notFound(res, 'Postulante');
    // Solo el campo: nunca los valores ni el motivo (pueden ser datos personales)
    await logAudit({ ...quien(req), action: 'corregir_postulante', entityType: 'postulante', entityId: id, details: { campo: r.campo } });
    return success(res, await servicio.detalle(id), 'Corrección apuntada', 201);
  } catch (err) { errorDeServicio(err, res, next); }
}

/** GET /postulantes/correcciones — los avisos de todos, con el contador de pendientes. */
async function listCorrecciones(req, res, next) {
  try {
    return success(res, await servicio.listarCorrecciones({ revisada: req.query?.revisada, page: req.query?.page }));
  } catch (err) { next(err); }
}

/** PATCH /postulantes/correcciones/:id — marcar o desmarcar como revisada. */
async function updateCorreccion(req, res, next) {
  try {
    const id = idDe(req.params.id);
    if (!id) return error(res, 'Corrección no válida', 400);
    const r = await servicio.marcarCorreccion(id, req.body?.revisada);
    if (!r) return notFound(res, 'Corrección');
    return success(res, r, 'Corrección actualizada');
  } catch (err) { next(err); }
}

/**
 * GET /postulantes/:id/adjuntos/:adjuntoId/descarga — el CV como descarga.
 * Es contenido no confiable: `octet-stream` (el navegador no lo interpreta),
 * attachment, nosniff, sin caché y con una CSP que no deja ejecutar nada.
 */
async function downloadAdjunto(req, res, next) {
  try {
    const id = idDe(req.params.id);
    const adjuntoId = idDe(req.params.adjuntoId);
    if (!id || !adjuntoId) return error(res, 'Adjunto no válido', 400);

    const a = await servicio.adjunto(id, adjuntoId);
    if (!a) return notFound(res, 'Adjunto');

    // En cada descarga, sin deduplicar: se pidió saber quién descarga. Con
    // `?vista=1` (la vista previa de la ficha) es `ver_cv`.
    const vista = req.query?.vista === true || req.query?.vista === 'true' || req.query?.vista === '1';
    await logAudit({ ...quien(req), action: vista ? 'ver_cv' : 'descargar_cv', entityType: 'postulante', entityId: id, details: { adjunto_id: adjuntoId } });
    const contenido = Buffer.isBuffer(a.contenido) ? a.contenido : Buffer.from(a.contenido || []);
    res.set({
      'Content-Type':           'application/octet-stream',
      'Content-Length':         String(contenido.length),
      'Content-Disposition':    `attachment; filename="${nombreDescargaCv({ id, nombre: a.nombre, email: a.email }, a)}"`,
      'Cache-Control':          'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    return res.status(200).send(contenido);
  } catch (err) { next(err); }
}

/** GET /postulantes/buzon — si el buzón está conectado y cómo fue la última revisión. */
async function getBuzon(_req, res, next) {
  try {
    const { configurado, buzon: usuario, carpeta, ultima } = await buzon.estado();
    return success(res, { configurado, buzon: usuario, carpeta, ultima });
  } catch (err) { next(err); }
}

/** POST /postulantes/buzon/revisar — lee el buzón ahora, sin esperar a la pasada diaria. */
async function revisarBuzon(_req, res, next) {
  try {
    if (!buzon.configurado()) return error(res, 'El buzón de RRHH no está configurado en el servidor', 409);
    await buzon.revisarBuzon();
    const { configurado, buzon: usuario, carpeta, ultima } = await buzon.estado();
    return success(res, { configurado, buzon: usuario, carpeta, ultima });
  } catch (err) { next(err); }
}

module.exports = {
  listPostulantes, getPostulante, updatePostulante, anonimizarPostulante, downloadAdjunto, getBuzon, revisarBuzon,
  createCorreccion, listCorrecciones, updateCorreccion, reextraerPostulante,
};
