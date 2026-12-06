/**
 * services/revisionFinEvento.service.js
 * La marca «A revisar» del fin del evento/servicio (mapa §6.1, §8): en JS para
 * la ficha y en SQL para los listados. Los cortes de los dos tienen que ser
 * los mismos. La leen asignaciones, trabajos e informes.
 */

'use strict';

const { ROLES, FIN_EVENTO_EN_BASE_MINUTOS, FIN_EVENTO_EXIGIDO_DESDE } = require('../config/constants');
const { instanteUtc } = require('../utils/fecha.utils');
const { hasRole } = require('../middleware/roles.middleware');
const { rolEnAsignacion, esCoordinador } = require('./asignaciones.service');

/**
 * Marca para revisar el «Fin evento/servicio» de una asignación finalizada
 * (decisión del usuario, 2026-10-11). Dos motivos:
 * - `pegado`: pulsado a FIN_EVENTO_EN_BASE_MINUTOS o menos de «Finalizar
 *   asignación». Entre uno y otro va la vuelta a base, así que un fin pegado
 *   al cierre delata que se pulsó ya en base porque se olvidó en el sitio.
 * - `sin_fin`: finalizada sin pulsarlo nunca (tampoco se puede sin la
 *   llegada, que lo exige). Solo desde FIN_EVENTO_EXIGIDO_DESDE, cuando el
 *   botón ya existía; se mira el inicio real o, sin él, el cierre.
 * Devuelve `{ motivo, minutos?, umbral_min }` o null.
 *
 * Se calcula al leer, como las fotos de inicio tarde, y los cortes tienen que
 * ser los mismos que los de `SQL_REVISAR_FIN_EVENTO` (listado): «N minutos o
 * menos» en milisegundos frente a `<= fin_servicio_at + INTERVAL N MINUTE`.
 * Quién lo puede ver lo decide `veRevisionFinEvento`, no esta función.
 */
function marcarFinEventoEnBase(asig) {
  if (asig.estado !== 'finalizada' || !asig.finalizado_at) return null;
  // Solo personal (v43): no hay vuelta a base entre el fin del evento y el
  // cierre, así que «pegado» no dice nada (sí lo que se cerró solo o faltó)
  const sinBase = !!asig.solo_personal;
  const cierre = instanteUtc(asig.finalizado_at).getTime();
  // Con jornadas por día (v39) no hay fin del evento que echar de menos: se
  // revisa la jornada que se cerró sola (olvido del «Fin de jornada») y el
  // último «Fin de jornada» pegado al cierre, con el mismo umbral.
  if (asig.jornadas?.length) {
    if (asig.jornadas.some(j => j.cierre_auto)) {
      return { motivo: 'jornada_sola', umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
    }
    const fines = asig.jornadas.filter(j => j.fin_real_at).map(j => instanteUtc(j.fin_real_at).getTime());
    if (!fines.length || sinBase) return null;
    const diffJ = cierre - Math.max(...fines);
    if (diffJ > FIN_EVENTO_EN_BASE_MINUTOS * 60000) return null;
    return { motivo: 'pegado', minutos: Math.max(0, Math.floor(diffJ / 60000)), umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
  }
  if (!asig.fin_servicio_at) {
    const referencia = instanteUtc(asig.inicio_real_at || asig.finalizado_at).getTime();
    if (referencia < instanteUtc(FIN_EVENTO_EXIGIDO_DESDE).getTime()) return null;
    return { motivo: 'sin_fin', umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
  }
  if (sinBase) return null;
  const diffMs = cierre - instanteUtc(asig.fin_servicio_at).getTime();
  if (diffMs > FIN_EVENTO_EN_BASE_MINUTOS * 60000) return null;
  return { motivo: 'pegado', minutos: Math.max(0, Math.floor(diffMs / 60000)), umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
}

/** Los únicos roles que ven la marca: oficina, no el permiso MANAGE_TRABAJOS. */
const ROLES_REVISION_FIN_EVENTO = [ROLES.SUPERADMIN, ROLES.ADMINISTRADOR, ROLES.GESTOR];
const esDeRevision = (user) => ROLES_REVISION_FIN_EVENTO.some(r => hasRole(user, r));

/**
 * Lo mismo que `marcarFinEventoEnBase` + `veRevisionFinEvento` en SQL, para el
 * listado: 'pegado', 'sin_fin' o NULL (no hay que revisarla, o quien pregunta
 * va en ella o coordina su trabajo). El coordinador se mira sobre
 * `al.trabajo_id` y no con el JOIN a `trabajos`: el COUNT(*) del listado no lo
 * tiene y el filtro va en su WHERE. Parámetros: `paramsRevisarFinEvento`.
 * Solo se usa con `esDeRevision`. También lo usa `listTrabajos` (recuento por
 * trabajo), dentro de una subconsulta que llama `al` a la asignación.
 */
const SQL_REVISAR_FIN_EVENTO = `
  CASE WHEN al.estado = 'finalizada' AND al.finalizado_at IS NOT NULL
        AND al.user_id <> ?
        AND NOT EXISTS (SELECT 1 FROM asignacion_usuarios rv
                         WHERE rv.asignacion_id = al.id AND rv.user_id = ?)
        AND NOT EXISTS (SELECT 1 FROM trabajo_coordinadores rc
                         WHERE rc.trabajo_id = al.trabajo_id AND rc.user_id = ?)
       THEN CASE
         -- Jornadas por día (v39): la que se cerró sola, o el último fin
         -- pegado al cierre; nunca 'sin_fin' (no hay fin del evento)
         WHEN EXISTS (SELECT 1 FROM asignacion_jornadas rj WHERE rj.asignacion_id = al.id) THEN CASE
           WHEN EXISTS (SELECT 1 FROM asignacion_jornadas rj
                         WHERE rj.asignacion_id = al.id AND rj.cierre_auto = 1) THEN 'jornada_sola'
           WHEN al.solo_personal = 0
            AND al.finalizado_at <= (SELECT MAX(rj.fin_real_at) FROM asignacion_jornadas rj
                                      WHERE rj.asignacion_id = al.id) + INTERVAL ? MINUTE THEN 'pegado'
         END
         WHEN al.fin_servicio_at IS NULL
          AND COALESCE(al.inicio_real_at, al.finalizado_at) >= ? THEN 'sin_fin'
         -- Solo personal (v43): sin ambulancia no hay vuelta a base, y cerrar
         -- justo tras el evento es lo normal: no es «pegado»
         WHEN al.solo_personal = 0
          AND al.finalizado_at <= al.fin_servicio_at + INTERVAL ? MINUTE THEN 'pegado'
       END
  END`;
const paramsRevisarFinEvento = (userId) =>
  [userId, userId, userId, FIN_EVENTO_EN_BASE_MINUTOS, FIN_EVENTO_EXIGIDO_DESDE, FIN_EVENTO_EN_BASE_MINUTOS];

/**
 * La marca de `marcarFinEventoEnBase` es para que la oficina revise a quien
 * se olvida del botón (decisión del usuario, 2026-10-11): **solo
 * administradores, gestores y superadmin, y nunca un coordinador del trabajo
 * ni quien va en la ambulancia**, aunque además tenga uno de esos roles (los
 * roles no son excluyentes). Va por rol y no por MANAGE_TRABAJOS a propósito:
 * un permiso dado a otro rol no debe abrirla. Por eso tampoco se pone en
 * `getAsignacionCompleta`, que devuelven también las acciones del técnico
 * (activar, fotos, cierre): solo la añade `getAsignacion`. `al.user_id`
 * cuenta como miembro, igual que el respaldo de rolEnAsignacion.
 */
function veRevisionFinEvento(user, asig) {
  return esDeRevision(user)
    && !rolEnAsignacion(asig, user.id)
    && asig.user_id !== user.id
    && !esCoordinador(asig, user.id);
}

module.exports = { marcarFinEventoEnBase, ROLES_REVISION_FIN_EVENTO, esDeRevision, SQL_REVISAR_FIN_EVENTO, paramsRevisarFinEvento, veRevisionFinEvento };
