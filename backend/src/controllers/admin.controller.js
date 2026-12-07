/**
 * controllers/admin.controller.js
 * Panel de superadmin: audit logs + error logs
 * Solo accesible con rol superadmin.
 */

'use strict';

const { query }    = require('../config/database');
const { success, paginated, error, notFound, forbidden } = require('../utils/response.utils');
const { PAGINATION, ROLES } = require('../config/constants');
const { generateImpersonationToken, decodeToken, IMPERSONATION_EXPIRY_MIN } = require('../utils/jwt.utils');
const { inicioDelDiaEnEspana, haceHoras, ahora } = require('../utils/fecha.utils');
const { logAudit } = require('../services/auditoria.service');
const permisos = require('../services/permisos.service');
const { ACCION_REUSO } = require('../services/sesiones.service');
const anonimizacion = require('../services/anonimizacion.service');


// ============================================================
// GET /admin/audit  — historial de acciones
// ============================================================
async function listAuditLogs(req, res, next) {
  try {
    const page    = Math.max(1, parseInt(req.query.page)  || PAGINATION.DEFAULT_PAGE);
    const limit   = Math.max(1, Math.min(parseInt(req.query.limit)    || 50, 200));
    const offset  = (page - 1) * limit;
    const action  = req.query.action  || null;
    const userId  = req.query.user_id ? parseInt(req.query.user_id) : null;
    const desde   = req.query.desde   || null;
    const hasta   = req.query.hasta   || null;

    let where  = 'WHERE 1=1';
    const params = [];

    if (action)  { where += ' AND action LIKE ?';       params.push(`%${action}%`); }
    if (userId)  { where += ' AND user_id = ?';         params.push(userId); }
    if (desde)   { where += ' AND created_at >= ?';     params.push(desde); }
    if (hasta)   { where += ' AND created_at <= ?';     params.push(hasta + ' 23:59:59'); }

    const [countRows] = await query(
      `SELECT COUNT(*) AS total FROM audit_logs ${where}`, params
    );
    const total = countRows[0].total;

    const [rows] = await query(
      `SELECT id, user_id, user_info, action, entity_type, entity_id,
              details, ip_address, created_at
       FROM audit_logs ${where}
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginated(res, { data: rows, total, page, limit });
  } catch (err) { next(err); }
}

// ============================================================
// GET /admin/errors  — errores del servidor (5xx) y de la app (?origen=)
// ============================================================
async function listErrorLogs(req, res, next) {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || PAGINATION.DEFAULT_PAGE);
    const limit  = Math.max(1, Math.min(parseInt(req.query.limit)   || 50, 200));
    const offset = (page - 1) * limit;
    const desde  = req.query.desde || null;
    const hasta  = req.query.hasta || null;

    let where  = 'WHERE 1=1';
    const params = [];

    const origen = ['servidor', 'cliente'].includes(req.query.origen) ? req.query.origen : null;

    if (desde)  { where += ' AND created_at >= ?';    params.push(desde); }
    if (hasta)  { where += ' AND created_at <= ?';    params.push(hasta + ' 23:59:59'); }
    if (origen) { where += ' AND origen = ?';         params.push(origen); }

    const [countRows] = await query(
      `SELECT COUNT(*) AS total FROM error_logs ${where}`, params
    );
    const total = countRows[0].total;

    const [rows] = await query(
      `SELECT id, origen, method, url, status_code, error_message, stack_trace,
              user_id, user_info, ip_address, user_agent, ocurrido_at, created_at
       FROM error_logs ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginated(res, { data: rows, total, page, limit });
  } catch (err) { next(err); }
}

// ============================================================
// GET /admin/audit/users  — usuarios con actividad auditada
// Para poblar el filtro "por usuario" del historial.
// ============================================================
async function listAuditUsers(req, res, next) {
  try {
    const [rows] = await query(
      // Etiqueta: la fila más reciente que NO sea impersonada; si solo hay
      // de esas, la más reciente. Sin esto el filtro llamaba al usuario
      // «gestor (vía admin)» en cuanto un superadmin actuaba como él.
      `SELECT user_id,
              SUBSTRING_INDEX(COALESCE(
                MAX(CASE WHEN user_info NOT LIKE '% (vía %)' THEN CONCAT(created_at, '||', user_info) END),
                MAX(CONCAT(created_at, '||', user_info))
              ), '||', -1) AS user_info,
              COUNT(*)        AS total,
              MAX(created_at) AS last_action
       FROM audit_logs
       WHERE user_id IS NOT NULL
       GROUP BY user_id
       ORDER BY last_action DESC`
    );
    return success(res, rows);
  } catch (err) { next(err); }
}

// ============================================================
// GET /admin/stats  — resumen rápido para el panel
// ============================================================
async function getAdminStats(req, res, next) {
  try {
    const [[totalAudit]] = await query('SELECT COUNT(*) AS n FROM audit_logs');
    const [[totalErrors]] = await query('SELECT COUNT(*) AS n FROM error_logs');
    const [[errorsHoy]]   = await query(
      'SELECT COUNT(*) AS n FROM error_logs WHERE created_at >= ?',
      [inicioDelDiaEnEspana()]
    );
    const [[loginsFallidos]] = await query(
      'SELECT COUNT(*) AS n FROM login_attempts WHERE success = 0 AND attempted_at >= ?',
      [haceHoras(24)]
    );
    const [topActions] = await query(
      `SELECT action, COUNT(*) AS total
       FROM audit_logs
       GROUP BY action ORDER BY total DESC LIMIT 5`
    );
    const [topUsers] = await query(
      `SELECT user_id, user_info, COUNT(*) AS total
       FROM audit_logs WHERE user_id IS NOT NULL
       GROUP BY user_id, user_info ORDER BY total DESC LIMIT 5`
    );

    return success(res, {
      audit_total:       totalAudit.n,
      errors_total:      totalErrors.n,
      errors_hoy:        errorsHoy.n,
      logins_fallidos_24h: loginsFallidos.n,
      top_actions:       topActions,
      top_users:         topUsers,
    });
  } catch (err) { next(err); }
}

// ============================================================
// POST /admin/impersonar/:id  — ver (y usar) la app como otro usuario
// ============================================================
// Devuelve un access token del usuario elegido con el superadmin dentro
// (`imp`). No hay refresh: dura IMPERSONATION_EXPIRY_MIN y el frontend vuelve
// entonces a la sesión del superadmin, que guarda aparte. A otro superadmin no
// se le impersona: sería una puerta para actuar como un igual sin rastro claro
// y no enseña nada que el propio superadmin no vea ya.
async function impersonar(req, res, next) {
  try {
    const targetId = parseInt(req.params.id, 10);
    if (targetId === req.user.id) return error(res, 'No puedes impersonarte a ti mismo', 400);

    const [rows] = await query(
      `SELECT u.id, u.username, u.nombre, u.apellidos, u.activo, u.deleted_at,
              GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ?
       GROUP BY u.id`,
      [targetId]
    );
    if (!rows.length || rows[0].deleted_at !== null) return notFound(res, 'Usuario');
    const target = rows[0];
    if (!target.activo) return error(res, 'El usuario está desactivado', 400);

    const roles = target.roles ? target.roles.split(',') : [];
    if (roles.includes(ROLES.SUPERADMIN)) {
      return forbidden(res, 'No se puede impersonar a otro superadmin');
    }

    const permisosDelObjetivo = await permisos.permisosDeUsuario(target.id);

    const accessToken = generateImpersonationToken(
      { id: target.id, username: target.username, roles }, req.user.id
    );
    // Se apunta la sesión para poder cerrarla: auth.middleware solo acepta un
    // token `imp` cuyo jti esté aquí abierto (SEC-19).
    const { jti, iat, exp } = decodeToken(accessToken);
    await query(
      `INSERT INTO impersonaciones (jti, superadmin_id, user_id, inicio_at, expira_at)
       VALUES (?, ?, ?, ?, ?)`,
      [jti, req.user.id, target.id, new Date(iat * 1000), new Date(exp * 1000)]
    );

    await logAudit({
      userId:     req.user.id,
      userInfo:   req.user.username,
      action:     'impersonate_start',
      entityType: 'user',
      entityId:   target.id,
      details:    { impersonado: target.username },
      ip:         req.ip,
      userAgent:  req.headers['user-agent'],
    });

    return success(res, {
      accessToken,
      expiraEnMin: IMPERSONATION_EXPIRY_MIN,
      user: {
        id:          target.id,
        username:    target.username,
        nombre:      target.nombre,
        apellidos:   target.apellidos,
        roles,
        permissions: permisosDelObjetivo,
      },
    });
  } catch (err) { next(err); }
}

// ============================================================
// GET /admin/roles-permisos  — roles con sus permisos (solo lectura)
// ============================================================
async function listRolesPermisos(req, res, next) {
  try {
    return success(res, await permisos.rolesYPermisos());
  } catch (err) { next(err); }
}

// ============================================================
// GET /admin/accesos  — revisión de accesos (hardening T4)
// ============================================================
// Usuarios activos con su último acceso (login o refresh, no cada petición),
// cuántas sesiones tienen abiertas y si son de mando (`sqlDeMando`: por
// permisos, no por nombre de rol, §6.4); más los reusos de
// sesión de los últimos DIAS_REUSOS días. «Inactivo» = sin acceso en
// DIAS_INACTIVO días o nunca (antes de la v57 no se apuntaba: los que no han
// vuelto a entrar desde entonces salen sin fecha).
const DIAS_INACTIVO = 90;
const DIAS_REUSOS   = 30;

async function listAccesos(req, res, next) {
  try {
    const momento = ahora();
    const [usuarios] = await query(
      `SELECT u.id, u.username, u.nombre, u.apellidos, u.ultimo_acceso_at,
              (SELECT GROUP_CONCAT(r.nombre ORDER BY r.nombre SEPARATOR ',')
                 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                WHERE ur.user_id = u.id) AS roles,
              (SELECT COUNT(*) FROM refresh_tokens rt
                WHERE rt.user_id = u.id AND rt.revoked = 0 AND rt.expires_at > ?) AS sesiones_abiertas,
              ${permisos.sqlDeMando('u.id')} AS es_mando
         FROM users u
        WHERE u.activo = 1 AND u.deleted_at IS NULL
        ORDER BY u.ultimo_acceso_at IS NULL, u.ultimo_acceso_at DESC, u.username`,
      [momento]
    );
    const corte = new Date(momento.getTime() - DIAS_INACTIVO * 86400000);
    const filas = usuarios.map(u => {
      const roles = u.roles ? u.roles.split(',') : [];
      return {
        ...u,
        roles,
        sesiones_abiertas: Number(u.sesiones_abiertas) || 0,
        es_mando: !!Number(u.es_mando),
        inactivo: !u.ultimo_acceso_at || new Date(u.ultimo_acceso_at) < corte,
      };
    });

    const [reusos] = await query(
      `SELECT id, user_id, user_info, ip_address, user_agent, details, created_at
         FROM audit_logs
        WHERE action = ? AND created_at >= ?
        ORDER BY created_at DESC LIMIT 50`,
      [ACCION_REUSO, new Date(momento.getTime() - DIAS_REUSOS * 86400000)]
    );

    return success(res, {
      usuarios: filas,
      reusos: reusos.map(r => ({
        ...r,
        details: typeof r.details === 'string' ? JSON.parse(r.details) : r.details,
      })),
      dias_inactivo: DIAS_INACTIVO,
      dias_reusos:   DIAS_REUSOS,
    });
  } catch (err) { next(err); }
}


// ============================================================
// GET /users/anonimizacion — empleados de baja avisados (mapa §6.5)
// POST /users/anonimizacion/:id/conservar — aplaza 90 días (rutas en users.routes.js: admins y superadmin)
// ============================================================
async function listAnonimizacion(req, res, next) {
  try {
    return success(res, {
      dias_baja:  anonimizacion.DIAS_BAJA,
      dias_aviso: anonimizacion.DIAS_AVISO,
      dias_conservar: anonimizacion.DIAS_CONSERVAR,
      usuarios: await anonimizacion.listarAvisados(),
    });
  } catch (err) { next(err); }
}

async function conservarEmpleado(req, res, next) {
  try {
    const id = parseInt(req.params.id, 10);
    if (!await anonimizacion.conservar(id)) return notFound(res, 'Usuario');
    logAudit({
      userId: req.user.id, userInfo: req.user.username,
      action: 'conservar_datos_usuario', entityType: 'user', entityId: id,
      details: { dias: anonimizacion.DIAS_CONSERVAR }, ip: req.ip,
    });
    return success(res, null, `Datos conservados ${anonimizacion.DIAS_CONSERVAR} días más`);
  } catch (err) { next(err); }
}

module.exports = { listAuditLogs, listAuditUsers, listErrorLogs, getAdminStats, impersonar, listRolesPermisos,
  listAccesos, listAnonimizacion, conservarEmpleado };
