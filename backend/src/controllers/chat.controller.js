/**
 * controllers/chat.controller.js
 * Chat de los trabajos y con Administración (MAPA_CODIGO.md, Chat). Handlers
 * finos sobre services/chat.service.js.
 *
 * Sin acceso → 404 (no 403: todo 403 se audita y el sondeo llenaría audit_logs).
 * Los sondeos sin novedades (`GET /no-leidos`, `GET …/mensajes?despues=` vacío)
 * marcan `res.locals.sinRegistroHttp` para que morgan no los registre.
 *
 * GET  /chat/conversaciones?vista=            { conversaciones: [...] }
 * GET  /chat/no-leidos                        { total }
 * POST /chat/trabajos/:trabajoId/conversacion { id }
 * POST /chat/administracion/conversacion      { id }   (empleado: la suya)
 * POST /chat/administracion/:userId/conversacion { id } (Administración)
 * GET  /chat/conversaciones/:id/mensajes?antes=&despues=
 *                                             { mensajes, hay_mas, conversacion? }
 * GET  /chat/conversaciones/:id/participantes { participantes: [...] }
 * POST /chat/conversaciones/:id/mensajes      201 { mensaje }
 * POST /chat/conversaciones/:id/leido         204
 * POST /chat/difusiones                       { destinatarios }
 * GET  /chat/preferencias                     { disponible, avisos_todos }
 * PUT  /chat/preferencias  { avisos_todos }   { disponible, avisos_todos } (Administración)
 */

'use strict';

const chat = require('../services/chat.service');
const { success, created, error, notFound } = require('../utils/response.utils');
const logger = require('../utils/logger.utils');

/** Errores del servicio (ChatError) con su código; el resto, 500. */
function fallo(res, err, donde) {
  if (err instanceof chat.ChatError) return error(res, err.message, err.status);
  logger.error(`Chat (${donde}): ${err.message}`, err.stack);
  return error(res, 'Error interno del servidor', 500);
}

const noEncontrado = (res) => notFound(res, 'Conversación');

async function listarConversaciones(req, res) {
  try {
    const conversaciones = await chat.listar(req.user, { vista: req.query.vista });
    return success(res, { conversaciones });
  } catch (err) { return fallo(res, err, 'listar'); }
}

async function noLeidos(req, res) {
  try {
    res.locals.sinRegistroHttp = true;
    return success(res, await chat.noLeidos(req.user));
  } catch (err) { return fallo(res, err, 'no-leidos'); }
}

async function abrirTrabajo(req, res) {
  try {
    const r = await chat.abrirDeTrabajo(req.user, Number(req.params.trabajoId));
    return r ? success(res, r) : notFound(res, 'Chat del trabajo');
  } catch (err) { return fallo(res, err, 'abrirTrabajo'); }
}

async function abrirAdministracion(req, res) {
  try {
    const userId = req.params.userId ? Number(req.params.userId) : undefined;
    const r = await chat.abrirAdministracion(req.user, userId);
    return r ? success(res, r) : notFound(res, 'Chat con Administración');
  } catch (err) { return fallo(res, err, 'abrirAdministracion'); }
}

async function mensajes(req, res) {
  try {
    const { antes, despues } = req.query;
    const r = await chat.mensajes(req.user, Number(req.params.id), {
      antes: antes ? Number(antes) : undefined,
      despues: despues ? Number(despues) : undefined,
    });
    if (!r) return noEncontrado(res);
    if (despues && r.mensajes.length === 0) res.locals.sinRegistroHttp = true;
    return success(res, r);
  } catch (err) { return fallo(res, err, 'mensajes'); }
}

async function participantes(req, res) {
  try {
    const lista = await chat.participantes(req.user, Number(req.params.id));
    return lista ? success(res, { participantes: lista }) : noEncontrado(res);
  } catch (err) { return fallo(res, err, 'participantes'); }
}

async function enviar(req, res) {
  try {
    const mensaje = await chat.enviar(req.user, Number(req.params.id), req.body.texto);
    return mensaje ? created(res, { mensaje }) : noEncontrado(res);
  } catch (err) { return fallo(res, err, 'enviar'); }
}

async function leido(req, res) {
  try {
    const r = await chat.marcarLeido(req.user, Number(req.params.id), req.body?.hasta_id);
    if (!r) return noEncontrado(res);
    return res.status(204).end();
  } catch (err) { return fallo(res, err, 'leido'); }
}

async function difundir(req, res) {
  try {
    return success(res, await chat.difundir(req.user, req.body.texto));
  } catch (err) { return fallo(res, err, 'difundir'); }
}

async function verPreferencias(req, res) {
  try {
    return success(res, await chat.preferencias(req.user));
  } catch (err) { return fallo(res, err, 'preferencias'); }
}

async function cambiarPreferencias(req, res) {
  try {
    return success(res, await chat.guardarPreferencias(req.user, req.body.avisos_todos));
  } catch (err) { return fallo(res, err, 'preferencias'); }
}

module.exports = {
  verPreferencias, cambiarPreferencias,
  listarConversaciones, noLeidos, abrirTrabajo, abrirAdministracion,
  mensajes, participantes, enviar, leido, difundir,
};
