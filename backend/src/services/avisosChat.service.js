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
const { ROLES_ADMINISTRACION_CHAT, CHAT_PUSH_AGRUPAR_MIN } = require('../config/constants');

const CUERPO_MAX = 120;

function recortar(texto, max = CUERPO_MAX) {
  const t = String(texto || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Usuarios activos con rol de Administración (como `notificarRoles`). */
async function idsAdministracion() {
  const roles = ROLES_ADMINISTRACION_CHAT;
  const [rows] = await query(
    `SELECT DISTINCT u.id
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r       ON r.id       = ur.role_id
      WHERE r.nombre IN (${roles.map(() => '?').join(',')})
        AND u.activo = 1 AND u.deleted_at IS NULL`,
    roles);
  return rows.map(r => r.id);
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
 * @param {object} p.mensaje     { texto }
 * @param {number} p.autorId
 * @param {string} p.autorNombre nombre y apellidos de quien escribe
 * @param {boolean} p.comoAdministracion
 */
async function avisarMensaje({ conv, trabajo, mensaje, autorId, autorNombre, comoAdministracion }) {
  try {
    let titulo; let cuerpo; let destinatarios;
    if (conv.tipo === 'trabajo') {
      destinatarios = await idsMiembrosTrabajo(conv.trabajo_id);
      titulo = trabajo?.nombre || 'Chat del trabajo';
      cuerpo = recortar(`${autorNombre}: ${mensaje.texto}`);
    } else if (comoAdministracion) {
      destinatarios = [conv.empleado_id];
      titulo = 'Administración';
      cuerpo = recortar(mensaje.texto);
    } else {
      destinatarios = await idsAdministracion();
      titulo = autorNombre;
      cuerpo = recortar(mensaje.texto);
    }
    destinatarios = [...new Set(destinatarios)].filter(id => id !== autorId);

    const t = ahora();
    const avisar = await reclamarAviso(conv.id, destinatarios, t);
    if (!avisar.length) return { enviados: 0, omitido: 'agrupado' };

    return await push.notificarUsuarios(avisar, {
      titulo, cuerpo, url: `/chat?c=${conv.id}`, tag: `chat-${conv.id}`,
    });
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

module.exports = { avisarMensaje, avisarDifusion, idsAdministracion, reclamarAviso, recortar };
