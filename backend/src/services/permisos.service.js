/**
 * services/permisos.service.js
 * Quién puede hacer qué sale de la BD (roles, permissions, role_permissions,
 * user_roles), no de listas de nombres de rol en el código. Aquí vive la
 * consulta de permisos de un usuario (antes copiada en tres sitios) y los
 * fragmentos SQL para clasificar a OTROS usuarios (destinatarios de push, quién
 * es «Administración», «de mando»). MAPA_CODIGO.md §6.4.
 */

'use strict';

const { query } = require('../config/database');
const { ROLES, PERMISSIONS, PERMISOS_SIN_MANDO } = require('../config/constants');

const CONOCIDOS = new Set(Object.values(PERMISSIONS));
const comprobado = (p) => {
  if (!CONOCIDOS.has(p)) throw new Error(`Permiso desconocido: ${p}`);
  return p;
};
// Solo constantes del código, nunca entrada de usuario
const lista = (xs) => xs.map(x => `'${x}'`).join(', ');

/** Permisos de un usuario. SQL literal de auth.middleware (lo reconoce el test de rutas). */
async function permisosDeUsuario(userId) {
  const [rows] = await query(
    `SELECT DISTINCT p.nombre
       FROM role_permissions rp
       JOIN permissions p ON rp.permission_id = p.id
       JOIN user_roles ur ON rp.role_id = ur.role_id
       WHERE ur.user_id = ?`,
    [userId]
  );
  return rows.map(r => r.nombre);
}

/** EXISTS: el usuario de esa columna tiene el permiso (o es superadmin). Sin parámetros. */
function sqlTienePermiso(colUserId, permiso) {
  return `EXISTS (SELECT 1 FROM user_roles ur_p
            JOIN roles r_p ON r_p.id = ur_p.role_id
            LEFT JOIN role_permissions rp_p ON rp_p.role_id = r_p.id
            LEFT JOIN permissions p_p ON p_p.id = rp_p.permission_id
           WHERE ur_p.user_id = ${colUserId}
             AND (r_p.nombre = '${ROLES.SUPERADMIN}' OR p_p.nombre = '${comprobado(permiso)}'))`;
}

/** Condición: ese ROL es de mando (superadmin o algún permiso fuera de PERMISOS_SIN_MANDO). */
function sqlRolDeMando(colRoleId, colRoleNombre) {
  return `(${colRoleNombre} = '${ROLES.SUPERADMIN}' OR EXISTS (
            SELECT 1 FROM role_permissions rp_m JOIN permissions p_m ON p_m.id = rp_m.permission_id
             WHERE rp_m.role_id = ${colRoleId} AND p_m.nombre NOT IN (${lista(PERMISOS_SIN_MANDO)})))`;
}

/** EXISTS: el usuario de esa columna tiene algún rol de mando. */
function sqlDeMando(colUserId) {
  return `EXISTS (SELECT 1 FROM user_roles ur_d JOIN roles r_d ON r_d.id = ur_d.role_id
           WHERE ur_d.user_id = ${colUserId} AND ${sqlRolDeMando('r_d.id', 'r_d.nombre')})`;
}

/** Ids de los usuarios activos con ese permiso (superadmin incluido). */
async function idsConPermiso(permiso) {
  const [rows] = await query(
    `SELECT u.id FROM users u
      WHERE u.activo = 1 AND u.deleted_at IS NULL AND ${sqlTienePermiso('u.id', permiso)}`
  );
  return rows.map(r => r.id);
}

/**
 * Cuántos superadmin activos quedan sin contar a `excluirId`.
 *
 * Con `conn` (dentro de una transacción) la lectura es `FOR UPDATE`: bloquea
 * las filas de los superadmin activos hasta el commit, así que dos peticiones
 * que se quitan el rol la una a la otra a la vez se ponen en fila y la segunda
 * ya ve el cambio de la primera. Sin eso las dos veían «queda otro» y la app
 * se quedaba sin ninguno. Sin `conn` es la comprobación rápida, previa.
 */
async function otrosSuperadminsActivos(excluirId, conn) {
  const sql =
    `SELECT u.id FROM users u
       JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.nombre = ? AND u.activo = 1 AND u.deleted_at IS NULL`;
  const [rows] = conn
    ? await conn.execute(`${sql} FOR UPDATE`, [ROLES.SUPERADMIN])
    : await query(sql, [ROLES.SUPERADMIN]);
  return new Set(rows.map(r => Number(r.id)).filter(id => id !== Number(excluirId))).size;
}

/** Lo lanza la comprobación dentro de la transacción; el controlador lo pasa a 409. */
class UltimoSuperadminError extends Error {}

/** Para /admin: { permisos: [{nombre, descripcion}], roles: [{id, nombre, descripcion, usuarios, permisos: []}] } */
async function rolesYPermisos() {
  const [permisos] = await query('SELECT nombre, descripcion FROM permissions ORDER BY nombre');
  const [roles] = await query(
    `SELECT r.id, r.nombre, r.descripcion,
            (SELECT COUNT(*) FROM user_roles ur JOIN users u ON u.id = ur.user_id
              WHERE ur.role_id = r.id AND u.deleted_at IS NULL) AS usuarios
       FROM roles r ORDER BY r.nombre`
  );
  const [reparto] = await query(
    `SELECT rp.role_id, p.nombre FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id`
  );
  return {
    permisos,
    roles: roles.map(r => ({
      ...r,
      usuarios: Number(r.usuarios) || 0,
      permisos: reparto.filter(x => x.role_id === r.id).map(x => x.nombre),
    })),
  };
}

module.exports = {
  permisosDeUsuario, sqlTienePermiso, sqlRolDeMando, sqlDeMando,
  idsConPermiso, otrosSuperadminsActivos, rolesYPermisos, UltimoSuperadminError,
};
