/**
 * services/avisosChat.service.js
 * Los push del chat (MAPA_CODIGO.md, Chat), con agrupación por usuario.
 *
 * Agrupación: a cada destinatario se le avisa de un chat solo si no se le
 * avisó en los últimos CHAT_PUSH_AGRUPAR_MIN minutos, o si ha leído desde
 * entonces (`marcarLeido` pone `push_at = NULL`). La condición va en el
 * propio UPDATE que reclama el aviso (MAPA §2.5): dos contenedores a la vez
 * (deploy) no avisan dos veces. Fechas de Node, nunca NOW().
 *
 * Se llaman SIN await y nunca lanzan (una promesa rechazada sin dueño mata el
 * proceso, ver avisosAsignacion.service).
 */

'use strict';

const { query } = require('../config/database');
const push   = require('./push.service');
const logger = require('../utils/logger.utils');
const { ahora } = require('../utils/fecha.utils');
const { idsMiembrosTrabajo } = require('./miembrosTrabajo.service');
const { PERMISSIONS, CHAT_PUSH_AGRUPAR_MIN } = require('../config/constants');
const permisos = require('./permisos.service');

const CUERPO_MAX = 120;

function recortar(texto, max = CUERPO_MAX) {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Usuarios activos que son «Administración» en el chat (permiso `chat_administracion`). */
async function idsAdministracion() {
  return permisos.idsConPermiso(PERMISSIONS.CHAT_ADMINISTRACION);
}

/**
 * Administradores que han pedido en su perfil los avisos de TODOS los chats
 * (`users.avisos_chat_todos`, v63). Solo cuenta si siguen teniendo el permiso
 * `chat_administracion`: a quien se lo quitan no le llega nada aunque la
 * columna siga a 1.
 */
async function idsAvisosTodos() {
  const [rows] = await query(
    `SELECT id FROM users
      WHERE avisos_chat_todos = 1 AND activo = 1 AND deleted_at IS NULL`);
  if (!rows.length) return [];
  const admins = new Set((await idsAdministracion()).map(Number));
  return rows.map(r => Number(r.id)).filter(id => admins.has(id));
}

/**
 * De los `userIds`, devuelve a quiénes toca avisar ahora y lo deja anotado
 * (`push_at = t`). Crea la fila de lectura de quien no la tenga.
 */
async function reclamarAviso(conversacionId, userIds, t) {
  if (!userIds.length) return [];
  const marcas = userIds.map(() => '(?, ?, 0, NULL, ?)').join(', ');
  await query(
    `INSERT IGNORE INTO chat_lecturas (conversacion_id, user_id, ultimo_leido_id, push_at, updated_at)
     VALUES ${marcas}`,
    userIds.flatMap(id => [conversacionId, id, t]));

  const limite = new Date(t.getTime() - CHAT_PUSH_AGRUPAR_MIN * 60 * 1000);
  // Un UPDATE por usuario y se decide con affectedRows: la condición que
  // evita repetir va en el UPDATE que reclama (§2.5). No vale reclamar a todos
  // y luego SELECT … push_at = t: la columna es DATETIME sin decimales, MySQL
  // redondea los milisegundos de `t` y el SELECT no encontraba a nadie (el
  // push no salía nunca y el agrupado bloqueaba los siguientes). Son pocos
  // destinatarios (miembros de un trabajo o los de Administración).
  const avisar = [];
  for (const uid of userIds) {
    const [r] = await query(
      `UPDATE chat_lecturas SET push_at = ?
        WHERE conversacion_id = ? AND user_id = ?
          AND (push_at IS NULL OR push_at < ?)`,
      [t, conversacionId, uid, limite]);
    if (r && r.affectedRows > 0) avisar.push(uid);
  }
  return avisar;
}

/**
 * Mensaje nuevo en una conversación.
 * @param {object} p
 * @param {object} p.conv        fila de chat_conversaciones
 * @param {object} [p.trabajo]   fila del trabajo (tipo 'trabajo'): { nombre }
 * @param {object} p.mensaje     { id, texto }
 * @param {number} p.autorId
 * @param {string} p.autorNombre nombre y apellidos de quien escribe
 * @param {boolean} p.comoAdministracion
 */
async function avisarMensaje({ conv, trabajo, mensaje, autorId, autorNombre, comoAdministracion }) {
  try {
    let titulo; let cuerpo; let destinatarios;
    // Admins con «avisos de todos los chats»: los que no recibirían este push
    // por la regla normal (chat de un trabajo del que no son miembros, o la
    // respuesta de otro admin en un chat individual). Su aviso lleva el nombre
    // de quien escribe: «Administración» a secas no les diría nada.
    let extra = [];
    let tituloExtra; let cuerpoExtra;
    if (conv.tipo === 'trabajo') {
      destinatarios = await idsMiembrosTrabajo(conv.trabajo_id);
      titulo = trabajo?.nombre || 'Chat del trabajo';
      cuerpo = recortar(`${autorNombre}: ${mensaje.texto}`);
      extra = await idsAvisosTodos();
      tituloExtra = titulo; cuerpoExtra = cuerpo;
    } else if (comoAdministracion) {
      destinatarios = [conv.empleado_id];
      titulo = 'Administración';
      cuerpo = recortar(mensaje.texto);
      extra = await idsAvisosTodos();
      tituloExtra = 'Chat con Administración';
      cuerpoExtra = recortar(`${autorNombre}: ${mensaje.texto}`);
    } else {
      destinatarios = await idsAdministracion();
      titulo = autorNombre;
      cuerpo = recortar(mensaje.texto);
    }
    destinatarios = [...new Set(destinatarios.map(Number))].filter(id => id !== autorId);
    const yaAvisados = new Set(destinatarios);
    extra = extra.filter(id => id !== autorId && !yaAvisados.has(id));

    const t = ahora();
    const avisar = await reclamarAviso(conv.id, [...destinatarios, ...extra], t);
    if (!avisar.length) return { enviados: 0, omitido: 'agrupado' };

    // Tag (y con él el `topic` del servicio de push) único por mensaje, como
    // el resto de avisos: con `chat-<conv>` fijo, el iPhone sustituía el aviso
    // anterior de la conversación sin sonar ni enseñarlo (Safari no hace caso
    // de `renotify`) y en APNs el topic igual colapsa los pendientes. Lo que
    // evita el ruido es la agrupación de 5 min de arriba, no el tag.
    const url = `/chat?c=${conv.id}`;
    const tag = mensaje.id ? `chat-${conv.id}-${mensaje.id}` : `chat-${conv.id}-${t.getTime()}`;
    const deExtra = new Set(extra);
    const normales = avisar.filter(id => !deExtra.has(id));
    const extras = avisar.filter(id => deExtra.has(id));
    const r1 = normales.length ? await push.notificarUsuarios(normales, { titulo, cuerpo, url, tag }) : null;
    if (!extras.length) return r1;
    const r2 = await push.notificarUsuarios(extras, { titulo: tituloExtra, cuerpo: cuerpoExtra, url, tag });
    if (!r1) return r2;
    return { ...r2, enviados: (r1?.enviados || 0) + (r2?.enviados || 0) };
  } catch (err) {
    logger.error(`Aviso de chat no enviado: ${err?.message || err}`);
    return { enviados: 0, omitido: 'error' };
  }
}

/** «Mensaje a todos»: un push por difusión a cada destinatario. */
async function avisarDifusion({ difusionId, userIds, texto }) {
  try {
    if (!userIds?.length) return { enviados: 0, omitido: 'sin-destinatarios' };
    return await push.notificarUsuarios(userIds, {
      titulo: 'Administración', cuerpo: recortar(texto), url: '/chat', tag: `chat-dif-${difusionId}`,
    });
  } catch (err) {
    logger.error(`Aviso de difusión no enviado: ${err?.message || err}`);
    return { enviados: 0, omitido: 'error' };
  }
}

module.exports = { avisarMensaje, avisarDifusion, idsAdministracion, idsAvisosTodos, reclamarAviso, recortar };
