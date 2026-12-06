/**
 * services/vehiculos.service.js
 * Reglas y consultas de vehículos que comparten varios controladores.
 */

'use strict';

const { PERMISSIONS, ROLES, MANTENIMIENTO_INTERVALO_KM } = require('../config/constants');
const { hasPermission } = require('../middleware/roles.middleware');
const { query } = require('../config/database');

// ── Orden de la flota: por nombre de la ambulancia ────────────
// Alfabético simple dejaría "Ambulancia 10" antes que "Ambulancia 2", que es
// justo lo que el personal no espera. Se ordena por la parte no numérica y
// después por el número como número. La flota es de decenas de vehículos, así
// que renunciar al índice idx_veh_alias en esta consulta no tiene coste real.
const ORDEN_POR_NOMBRE = `
  REGEXP_REPLACE(v.alias, '[0-9]+', '') ASC,
  CAST(REGEXP_SUBSTR(v.alias, '[0-9]+') AS UNSIGNED) ASC,
  v.alias ASC`;

/**
 * Ve la flota entera: quien gestiona vehículos o servicios (superadmin
 * incluido, `hasPermission` lo deja pasar). El resto, solo los vehículos de
 * los que es responsable ahora mismo.
 *
 * Es una lista BLANCA a propósito. Antes el recorte colgaba de
 * `isOperacional` (lista negra de roles de campo) y un usuario sin ningún rol
 * —la mayoría de la plantilla— o con un rol creado a mano no cumplía la
 * condición y veía toda la flota y todas las fotos de evidencia. Es el mismo
 * fallo que `trabajos.controller` ya corrigió con `veTodo`.
 */
const veFlota = (user) =>
  hasPermission(user, PERMISSIONS.MANAGE_VEHICLES) ||
  hasPermission(user, PERMISSIONS.MANAGE_TRABAJOS) ||
  hasPermission(user, PERMISSIONS.VIEW_ALL_TRABAJOS);

/**
 * Quién ve las incidencias en el listado: los mismos que pueden abrirlas
 * (`GET /:id/incidencias` va con `requireAdminOrGestor`) más el superadmin.
 * No es `veFlota`: un técnico responsable de un trabajo lista su vehículo y
 * no debe enterarse por aquí de lo que la ficha le niega.
 */
const veIncidencias = (user) =>
  [ROLES.ADMINISTRADOR, ROLES.GESTOR, ROLES.SUPERADMIN]
    .some(rol => (user?.roles || []).includes(rol));

// Abierta = todo lo que no está resuelto (pendiente o en revisión).
const INCIDENCIAS_ABIERTAS = `
  SELECT 1 FROM vehicle_incidencias vi
  WHERE vi.vehicle_id = v.id AND vi.estado <> 'resuelto'`;

// ── Helper: comentarios de un conjunto de incidencias ─────────
/**
 * Devuelve un Map incidencia_id → [comentarios]. Se consulta en bloque para
 * no hacer una query por incidencia al pintar el listado.
 */
async function fetchComentarios(incidenciaIds) {
  const mapa = new Map();
  if (!incidenciaIds.length) return mapa;

  const placeholders = incidenciaIds.map(() => '?').join(',');
  const [rows] = await query(
    `SELECT c.id, c.incidencia_id, c.comentario, c.created_at,
            u.id AS autor_id, u.nombre AS autor_nombre, u.apellidos AS autor_apellidos
     FROM incidencia_comentarios c
     LEFT JOIN users u ON c.user_id = u.id
     WHERE c.incidencia_id IN (${placeholders})
     ORDER BY c.created_at ASC, c.id ASC`,
    incidenciaIds
  );

  for (const r of rows) {
    if (!mapa.has(r.incidencia_id)) mapa.set(r.incidencia_id, []);
    mapa.get(r.incidencia_id).push({
      id:         r.id,
      comentario: r.comentario,
      created_at: r.created_at,
      autor: r.autor_id
        ? { id: r.autor_id, nombre: r.autor_nombre, apellidos: r.autor_apellidos }
        : null,
    });
  }
  return mapa;
}

const MSG_PROXIMO_POR_DEBAJO = 'El próximo mantenimiento tiene que ser a más km que esta revisión';

/**
 * Km de una revisión de mantenimiento y a cuántos toca la siguiente. Los km
 * de la revisión, si no se anotan, son los que tiene ahora el vehículo; la
 * siguiente, si el taller no dice otra cosa, a esos km + 15.000. Devuelve
 * `{ error }` si la siguiente no queda por encima de esta.
 */
function kmDeMantenimiento(km, kmProximo, kmVehiculo) {
  const kmRev = km ?? (kmVehiculo > 0 ? kmVehiculo : null);
  const prox  = kmProximo ?? (kmRev != null ? kmRev + MANTENIMIENTO_INTERVALO_KM : null);
  if (kmRev != null && prox != null && prox <= kmRev) {
    return { error: MSG_PROXIMO_POR_DEBAJO };
  }
  return { km: kmRev, kmProximo: prox };
}

/**
 * La revisión de mantenimiento pasa su «próximo» al vehículo, que es lo que
 * miran las alertas. Solo la MÁS RECIENTE: anotar a posteriori uno del año
 * pasado no puede mover la referencia hacia atrás.
 */
/** Devuelve true si ha movido la referencia del vehículo (para la auditoría). */
async function aplicarProximoMantenimiento(vehicleId, revId, fechaRevision, kmProximo) {
  if (kmProximo == null) return false;
  const [posterior] = await query(
    `SELECT id FROM vehicle_revisiones
      WHERE vehicle_id = ? AND tipo = 'mantenimiento' AND id <> ?
        AND (fecha_revision > ? OR (fecha_revision = ? AND id > ?))
      LIMIT 1`,
    [vehicleId, revId, fechaRevision, fechaRevision, revId]
  );
  if (posterior.length) return false;
  await query('UPDATE vehicles SET km_proximo_mantenimiento = ? WHERE id = ?', [kmProximo, vehicleId]);
  return true;
}

module.exports = { ORDEN_POR_NOMBRE, MSG_PROXIMO_POR_DEBAJO, veFlota, veIncidencias, INCIDENCIAS_ABIERTAS, fetchComentarios, kmDeMantenimiento, aplicarProximoMantenimiento };
