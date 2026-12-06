/**
 * services/miembrosTrabajo.service.js
 * Quién «es del trabajo». Dos reglas distintas, a propósito:
 *
 *  - `FILTRO_PROPIOS`: quién VE la ficha de un trabajo (trabajos.controller).
 *  - `FILTRO_CHAT`: quién está en el CHAT de un trabajo. Igual, salvo que el
 *    personal de una ambulancia deja de verlo cuando SU asignación termina
 *    (`finalizada`), no cuando termina el trabajo.
 *
 * Vive aquí, no en un controlador, para que chat.service y avisosChat.service
 * lo usen sin dependencia circular (mismo motivo que coordinadores.service).
 * Ambos filtros necesitan la tabla `trabajos` con alias `t` y llevan CUATRO
 * parámetros, todos el id del usuario.
 */

'use strict';

const { query } = require('../config/database');
const { ES_COORDINADOR } = require('./coordinadores.service');

/**
 * «Es mío»: soy uno de sus coordinadores (v35), o voy en alguna de sus ambulancias (responsable o
 * equipo de una asignación viva: la cancelada ya no lleva a nadie). Y los del
 * modelo v25: en su equipo o responsable de alguno de sus vehículos. Lleva
 * CUATRO parámetros, todos el id del usuario (`propios(uid)`).
 */
const FILTRO_PROPIOS = `(
  ${ES_COORDINADOR}
  OR EXISTS (SELECT 1 FROM asignaciones_libres alp
               JOIN asignacion_usuarios aup ON aup.asignacion_id = alp.id
              WHERE alp.trabajo_id = t.id AND alp.deleted_at IS NULL
                AND alp.estado <> 'cancelada' AND aup.user_id = ?)
  OR EXISTS (SELECT 1 FROM trabajo_usuarios tu WHERE tu.trabajo_id = t.id AND tu.user_id = ?)
  OR EXISTS (SELECT 1 FROM trabajo_vehiculos tvp
               JOIN trabajo_vehiculo_responsables tvr ON tvr.trabajo_vehiculo_id = tvp.id
              WHERE tvp.trabajo_id = t.id AND tvr.user_id = ?))`;
const propios = (uid) => [uid, uid, uid, uid];

/**
 * «Está en el chat del trabajo»: coordinador; quien va (responsable o equipo)
 * en una asignación viva (`programada` o `activa`: con la suya `finalizada`
 * sale del chat aunque el trabajo siga abierto; con dos asignaciones y una
 * viva, sigue); y los del modelo viejo (equipo del trabajo y responsables
 * v25), que no tienen fin por persona: hasta que se cierra el trabajo.
 */
const FILTRO_CHAT = `(
  ${ES_COORDINADOR}
  OR EXISTS (SELECT 1 FROM asignaciones_libres alc
               JOIN asignacion_usuarios auc ON auc.asignacion_id = alc.id
              WHERE alc.trabajo_id = t.id AND alc.deleted_at IS NULL
                AND alc.estado IN ('programada','activa') AND auc.user_id = ?)
  OR EXISTS (SELECT 1 FROM trabajo_usuarios tuc WHERE tuc.trabajo_id = t.id AND tuc.user_id = ?)
  OR EXISTS (SELECT 1 FROM trabajo_vehiculos tvc
               JOIN trabajo_vehiculo_responsables tvrc ON tvrc.trabajo_vehiculo_id = tvc.id
              WHERE tvc.trabajo_id = t.id AND tvrc.user_id = ?))`;
const paramsChat = (uid) => [uid, uid, uid, uid];

/**
 * Ids de los usuarios activos que están en el chat del trabajo (los mismos que
 * `FILTRO_CHAT`): son los destinatarios de los push.
 */
async function idsMiembrosTrabajo(trabajoId) {
  const [rows] = await query(
    `SELECT DISTINCT u.id
       FROM (
         SELECT tco.user_id FROM trabajo_coordinadores tco WHERE tco.trabajo_id = ?
         UNION
         SELECT aup.user_id FROM asignaciones_libres alp
           JOIN asignacion_usuarios aup ON aup.asignacion_id = alp.id
          WHERE alp.trabajo_id = ? AND alp.deleted_at IS NULL
            AND alp.estado IN ('programada','activa')
         UNION
         SELECT tu.user_id FROM trabajo_usuarios tu WHERE tu.trabajo_id = ?
         UNION
         SELECT tvr.user_id FROM trabajo_vehiculos tvp
           JOIN trabajo_vehiculo_responsables tvr ON tvr.trabajo_vehiculo_id = tvp.id
          WHERE tvp.trabajo_id = ?
       ) m
       JOIN users u ON u.id = m.user_id AND u.activo = 1 AND u.deleted_at IS NULL`,
    [trabajoId, trabajoId, trabajoId, trabajoId]);
  return rows.map(r => r.id);
}

module.exports = { FILTRO_PROPIOS, propios, FILTRO_CHAT, paramsChat, idsMiembrosTrabajo };
