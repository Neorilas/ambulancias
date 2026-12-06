/**
 * controllers/users.controller.js
 * CRUD de usuarios + gestión de roles
 */

'use strict';

const { query, transaction }          = require('../config/database');
const { hashPassword, validatePasswordStrength, generatePassword } = require('../utils/password.utils');
const { success, created, error, notFound, forbidden, paginated, validationError } =
  require('../utils/response.utils');
const { ROLES, PAGINATION }           = require('../config/constants');
const { isAdmin, isSuperAdmin }       = require('../middleware/roles.middleware');
const { logAudit }                    = require('../services/auditoria.service');
const { ahora }                       = require('../utils/fecha.utils');

// ============================================================
// Reglas de quién puede tocar qué roles
//
// El rol `superadmin` está por encima de todo (`hasPermission()` le hace
// bypass de permisos y le abre el panel /admin), así que solo un superadmin
// puede concederlo, retirarlo o editar a quien ya lo tiene. Un gestor, como
// hasta ahora, tampoco llega a los administradores.
// Devuelve el mensaje del 403 a devolver, o null si la operación es legítima.
// ============================================================
function motivoRolProhibido(caller, targetRoles = [], newRoles) {
  const superadmin = isSuperAdmin(caller);
  const gestor     = (caller.roles || []).includes(ROLES.GESTOR)
                     && !isAdmin(caller) && !superadmin;

  if (!superadmin) {
    if (targetRoles.includes(ROLES.SUPERADMIN)) {
      return 'Solo un superadministrador puede modificar a otro superadministrador';
    }
    if (newRoles?.includes(ROLES.SUPERADMIN)) {
      return 'Solo un superadministrador puede asignar el rol de superadministrador';
    }
  }

  if (gestor) {
    if (targetRoles.includes(ROLES.ADMINISTRADOR)) {
      return 'No tienes permiso para modificar un administrador';
    }
    if (newRoles?.includes(ROLES.ADMINISTRADOR)) {
      return 'No tienes permiso para asignar el rol de administrador';
    }
  }

  return null;
}

// ============================================================
// El gestor gestiona usuarios, pero SIEMPRE por debajo de su rol (2026-09-26)
//
// Puede crear y editar usuarios que no tengan ningún rol de mando, y solo
// puede repartir roles que estén por debajo del suyo. «Por debajo» es: no es un
// rol de mando y no tiene ningún permiso en role_permissions. Lo segundo es a
// propósito: un rol creado a mano (POST /users/roles) al que un día se le den
// permisos dejaría de poder repartirlo un gestor sin tocar este código.
//
// A sí mismo solo puede guardarse la ficha sin cambiar sus roles.
// ============================================================
const ROLES_DE_MANDO = [ROLES.SUPERADMIN, ROLES.ADMINISTRADOR, ROLES.GESTOR];
const MSG_POR_DEBAJO = 'Solo puedes gestionar usuarios por debajo de tu rol';

/**
 * Nombres de rol tal como están en la tabla `roles`: minúsculas, sin espacios
 * y sin repetir. La tabla compara sin distinguir mayúsculas (collation _ci),
 * pero las listas de este fichero no: sin esto, 'Administrador' o 'gestor '
 * pasaban por delante de ROLES_DE_MANDO y de la regla del superadmin.
 */
const normalizarRoles = (roles) => (Array.isArray(roles)
  ? [...new Set(roles.map(r => String(r).trim().toLowerCase()))]
  : roles);

const mismoConjunto = (a, b) =>
  new Set(a).size === new Set(b).size && a.every(r => b.includes(r));

const esSoloGestor = (u) =>
  (u?.roles || []).includes(ROLES.GESTOR) && !isAdmin(u) && !isSuperAdmin(u);

/** De estos nombres de rol, los que tienen algún permiso. */
async function rolesConPermisos(nombres) {
  if (!nombres.length) return [];
  const [rows] = await query(
    `SELECT DISTINCT r.nombre
       FROM roles r
       JOIN role_permissions rp ON rp.role_id = r.id
      WHERE r.nombre IN (${nombres.map(() => '?').join(',')})`,
    nombres
  );
  return rows.map(r => r.nombre);
}

/**
 * Motivo del 403 si un gestor intenta salirse de su nivel; null si puede.
 * `targetId`/`targetRoles` vacíos en un alta.
 */
async function motivoGestor(caller, { targetId = null, targetRoles = [], newRoles }) {
  if (!esSoloGestor(caller)) return null;

  const sinCambioDeRoles = newRoles === undefined || mismoConjunto(newRoles, targetRoles);

  // Los roles que YA tiene el usuario cuentan igual que los nuevos: de mando
  // o con algún permiso es estar a su nivel. Antes solo se miraba «de mando»,
  // y un rol propio con permisos (p. ej. un «coordinador» con
  // manage_trabajos) dejaba al gestor editar o quitar ese rol (SEC-20).
  const aSuNivel = targetRoles.some(r => ROLES_DE_MANDO.includes(r))
    || (await rolesConPermisos(targetRoles)).length > 0;
  if (aSuNivel) {
    const esSuFicha = targetId !== null && targetId === caller.id;
    if (!(esSuFicha && sinCambioDeRoles)) return MSG_POR_DEBAJO;
  }

  const nuevos = (newRoles || []).filter(r => !targetRoles.includes(r));
  const deMando = nuevos.filter(r => ROLES_DE_MANDO.includes(r));
  const conPermisos = await rolesConPermisos(nuevos.filter(r => !deMando.includes(r)));
  const prohibidos = [...deMando, ...conPermisos];
  if (prohibidos.length) {
    return `No puedes asignar ${prohibidos.join(', ')}: está a tu nivel o por encima`;
  }
  return null;
}

// Resuelve los nombres de rol contra el catálogo real de la tabla `roles`.
// Antes se hacía un `IN (...)` y los nombres inventados se ignoraban en
// silencio; ahora la petición falla y se dice cuál no existe.
async function resolverRoles(conn, nombres) {
  const unicos = [...new Set(nombres)];
  if (!unicos.length) return [];

  const [rows] = await conn.execute(
    `SELECT id, nombre FROM roles WHERE nombre IN (${unicos.map(() => '?').join(',')})`,
    unicos
  );
  const encontrados = new Set(rows.map(r => r.nombre));
  const faltan = unicos.filter(n => !encontrados.has(n));
  if (faltan.length) {
    throw Object.assign(new Error('Rol inexistente'), {
      type: 'validation',
      errors: faltan.map(n => `El rol "${n}" no existe`),
    });
  }
  return rows;
}

// ============================================================
// GET /users
// ============================================================

// `?role=sin-rol`: usuarios sin ningún rol (la mayoría en producción). Lleva
// guion a propósito: POST /users/roles solo admite [a-z_], así que ningún rol
// real puede llamarse así. Mismo valor en frontend (UserList.jsx).
const ROL_FILTRO_NINGUNO = 'sin-rol';

async function listUsers(req, res, next) {
  try {
    const page  = Math.max(1, parseInt(req.query.page)  || PAGINATION.DEFAULT_PAGE);
    const limit = Math.max(1, Math.min(
      parseInt(req.query.limit) || PAGINATION.DEFAULT_LIMIT,
      PAGINATION.MAX_LIMIT
    ));
    const offset = (page - 1) * limit;
    const search = req.query.search ? `%${req.query.search}%` : null;
    // `?role=a&role=b` llega como array y el `= ?` de abajo reventaría en SQL:
    // se filtra por un solo rol, el primero.
    const roleRaw = Array.isArray(req.query.role) ? req.query.role[0] : req.query.role;
    const roleFilter = roleRaw ? String(roleRaw) : null;
    const showDeleted = isAdmin(req.user) && req.query.deleted === 'true';

    let whereClauses = showDeleted ? [] : ['u.deleted_at IS NULL'];
    const params = [];

    if (search) {
      whereClauses.push('(u.username LIKE ? OR u.nombre LIKE ? OR u.apellidos LIKE ? OR u.email LIKE ?)');
      params.push(search, search, search, search);
    }

    if (roleFilter === ROL_FILTRO_NINGUNO) {
      whereClauses.push('NOT EXISTS (SELECT 1 FROM user_roles ur2 WHERE ur2.user_id = u.id)');
    } else if (roleFilter) {
      whereClauses.push('EXISTS (SELECT 1 FROM user_roles ur2 JOIN roles r2 ON ur2.role_id = r2.id WHERE ur2.user_id = u.id AND r2.nombre = ?)');
      params.push(roleFilter);
    }

    const where = whereClauses.length ? 'WHERE ' + whereClauses.join(' AND ') : '';

    const [countRows] = await query(
      `SELECT COUNT(DISTINCT u.id) AS total FROM users u ${where}`,
      params
    );
    const total = countRows[0].total;

    const [rows] = await query(
      `SELECT u.id, u.username, u.email, u.nombre, u.apellidos, u.dni,
              u.telefono, u.activo, u.created_at, u.updated_at, u.deleted_at,
              GROUP_CONCAT(r.nombre ORDER BY r.nombre SEPARATOR ',') AS roles,
              -- Dispositivos con los avisos push puestos. Va como subconsulta
              -- y no como JOIN porque el GROUP BY de los roles multiplicaría
              -- las filas y el recuento saldría inflado.
              (SELECT COUNT(*) FROM push_subscriptions ps WHERE ps.user_id = u.id)
                AS dispositivos_push
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       ${where}
       GROUP BY u.id
       ORDER BY u.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const data = rows.map(u => ({
      ...u,
      roles: u.roles ? u.roles.split(',') : [],
    }));

    return paginated(res, { data, total, page, limit });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /users/:id
// ============================================================
async function getUser(req, res, next) {
  try {
    const [rows] = await query(
      `SELECT u.id, u.username, u.email, u.nombre, u.apellidos, u.dni,
              u.direccion, u.telefono, u.activo, u.created_at, u.updated_at,
              GROUP_CONCAT(r.nombre ORDER BY r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ? AND u.deleted_at IS NULL
       GROUP BY u.id`,
      [req.params.id]
    );

    if (!rows.length) return notFound(res, 'Usuario');

    const user = { ...rows[0], roles: rows[0].roles ? rows[0].roles.split(',') : [] };
    return success(res, user);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /users
// Solo administrador
// ============================================================
async function createUser(req, res, next) {
  try {
    const { username, password, email, nombre, apellidos, dni,
            direccion, telefono } = req.body;
    const roleNames = normalizarRoles(req.body.roles || []);

    // Un administrador no puede fabricar un superadmin: solo otro superadmin
    const rolProhibido = motivoRolProhibido(req.user, [], roleNames)
      || await motivoGestor(req.user, { newRoles: roleNames });
    if (rolProhibido) return forbidden(res, rolProhibido);

    // Validar fortaleza de contraseña
    const { valid, errors: pwErrors } = validatePasswordStrength(password, { username, dni });
    if (!valid) return validationError(res, pwErrors.map(e => ({ field: 'password', message: e })));

    // Verificar username único
    const [existing] = await query(
      'SELECT id FROM users WHERE (username = ? OR dni = ?) AND deleted_at IS NULL',
      [username, dni]
    );
    if (existing.length) return error(res, 'Username o DNI ya en uso', 409);

    const passwordHash = await hashPassword(password);

    const userId = await transaction(async (conn) => {
      const [result] = await conn.execute(
        `INSERT INTO users (username, password_hash, email, nombre, apellidos, dni, direccion, telefono)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [username, passwordHash, email || null, nombre, apellidos, dni,
         direccion || null, telefono || null]
      );
      const newId = result.insertId;

      // Asignar roles si se proporcionaron
      if (roleNames.length > 0) {
        const roleRows = await resolverRoles(conn, roleNames);
        for (const role of roleRows) {
          await conn.execute(
            'INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)',
            [newId, role.id, req.user.id]
          );
        }
      }

      return newId;
    });

    const [newUser] = await query(
      `SELECT u.id, u.username, u.nombre, u.apellidos, u.email, u.activo,
              GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ?
       GROUP BY u.id`,
      [userId]
    );

    const result_user = {
      ...newUser[0],
      roles: newUser[0].roles ? newUser[0].roles.split(',') : [],
    };
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_user',
      entityType: 'user', entityId: userId,
      details:  { username, roles: result_user.roles },
      ip: req.ip,
    });
    return created(res, result_user, 'Usuario creado correctamente');

  } catch (err) {
    next(err);
  }
}

// ============================================================
// PUT /users/:id
// Administrador: todo | Gestor: sin asignar rol admin
// ============================================================
async function updateUser(req, res, next) {
  try {
    const targetId = parseInt(req.params.id);
    const caller   = req.user;

    const [existing] = await query(
      `SELECT u.id, u.activo, u.username, u.dni, GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ? AND u.deleted_at IS NULL
       GROUP BY u.id`,
      [targetId]
    );
    if (!existing.length) return notFound(res, 'Usuario');

    const targetRoles = existing[0].roles ? existing[0].roles.split(',') : [];

    const { email, nombre, apellidos, dni, direccion, telefono, activo,
            password } = req.body;
    const newRoles = normalizarRoles(req.body.roles);

    // Quién puede tocar a quién, y qué roles puede repartir
    const rolProhibido = motivoRolProhibido(caller, targetRoles, newRoles)
      || await motivoGestor(caller, { targetId, targetRoles, newRoles });
    if (rolProhibido) return forbidden(res, rolProhibido);

    // `activo` y `password` los toca un administrador (o un superadmin)
    const puedeCamposSensibles = isAdmin(caller) || isSuperAdmin(caller);

    await transaction(async (conn) => {
      // Actualizar campos básicos (solo los que lleguen)
      const updates = [];
      const vals    = [];
      if (email     !== undefined) { updates.push('email = ?');     vals.push(email || null); }
      if (nombre    !== undefined) { updates.push('nombre = ?');    vals.push(nombre); }
      if (apellidos !== undefined) { updates.push('apellidos = ?'); vals.push(apellidos); }
      if (dni       !== undefined) { updates.push('dni = ?');       vals.push(dni); }
      if (direccion !== undefined) { updates.push('direccion = ?'); vals.push(direccion || null); }
      if (telefono  !== undefined) { updates.push('telefono = ?');  vals.push(telefono || null); }
      if (activo    !== undefined && puedeCamposSensibles) {
        updates.push('activo = ?'); vals.push(activo ? 1 : 0);
      }

      if (password !== undefined && puedeCamposSensibles) {
        const { valid, errors: pwErrors } = validatePasswordStrength(password, {
          username: existing[0].username,
          dni:      dni !== undefined ? dni : existing[0].dni,
        });
        if (!valid) throw Object.assign(new Error('Password débil'), { type: 'validation', errors: pwErrors });
        updates.push('password_hash = ?');
        vals.push(await hashPassword(password));
      }

      if (updates.length) {
        await conn.execute(
          `UPDATE users SET ${updates.join(', ')} WHERE id = ?`,
          [...vals, targetId]
        );
      }

      // Actualizar roles si llegan (solo admin o gestor)
      if (newRoles !== undefined) {
        // Borrar roles actuales
        await conn.execute('DELETE FROM user_roles WHERE user_id = ?', [targetId]);
        if (newRoles.length > 0) {
          const roleRows = await resolverRoles(conn, newRoles);
          for (const role of roleRows) {
            await conn.execute(
              'INSERT INTO user_roles (user_id, role_id, assigned_by) VALUES (?, ?, ?)',
              [targetId, role.id, caller.id]
            );
          }
        }
      }
    });

    const [updated] = await query(
      `SELECT u.id, u.username, u.email, u.nombre, u.apellidos, u.activo,
              GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ?
       GROUP BY u.id`,
      [targetId]
    );

    const result_updated = {
      ...updated[0],
      roles: updated[0].roles ? updated[0].roles.split(',') : [],
    };
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'update_user',
      entityType: 'user', entityId: targetId,
      details:  { roles: result_updated.roles, fields_changed: Object.keys(req.body) },
      ip: req.ip,
    });
    return success(res, result_updated, 'Usuario actualizado');

  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /users/:id/reset-password
// Resetea la contraseña de un usuario (admin o superadmin).
// Si no se envía `password`, se genera una segura y se devuelve en claro
// para que el administrador pueda comunicársela al usuario.
// Revoca las sesiones activas para forzar un nuevo login.
// ============================================================
async function resetPassword(req, res, next) {
  try {
    const targetId = parseInt(req.params.id);
    const caller   = req.user;

    const [existing] = await query(
      `SELECT u.id, u.username, u.dni, GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ? AND u.deleted_at IS NULL
       GROUP BY u.id`,
      [targetId]
    );
    if (!existing.length) return notFound(res, 'Usuario');

    const targetRoles = existing[0].roles ? existing[0].roles.split(',') : [];

    // Solo un superadmin puede resetear la contraseña de otro superadmin
    if (targetRoles.includes(ROLES.SUPERADMIN) && !isSuperAdmin(caller)) {
      return forbidden(res, 'Solo un superadministrador puede resetear a otro superadministrador');
    }

    // Contraseña: la indicada o una generada automáticamente
    const provided  = typeof req.body.password === 'string' && req.body.password.length
      ? req.body.password
      : null;
    if (provided) {
      const { valid, errors: pwErrors } = validatePasswordStrength(provided, {
        username: existing[0].username,
        dni:      existing[0].dni,
      });
      if (!valid) return validationError(res, pwErrors.map(e => ({ field: 'password', message: e })));
    }
    const newPassword = provided || generatePassword();
    const passwordHash = await hashPassword(newPassword);

    await transaction(async (conn) => {
      await conn.execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, targetId]);
      // Revocar tokens activos: el usuario tendrá que volver a iniciar sesión
      await conn.execute(
        'UPDATE refresh_tokens SET revoked = 1, revoked_at = ? WHERE user_id = ? AND revoked = 0',
        [ahora(), targetId]
      );
    });

    logAudit({
      userId:   caller.id,
      userInfo: caller.username,
      action:   'reset_password',
      entityType: 'user', entityId: targetId,
      details:  { target_username: existing[0].username, generated: !provided },
      ip: req.ip,
    });

    // Devolvemos la contraseña en claro SOLO en esta respuesta (no se almacena).
    return success(res, { password: newPassword }, 'Contraseña reseteada correctamente');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// DELETE /users/:id  (soft delete - solo admin)
// ============================================================
async function deleteUser(req, res, next) {
  try {
    const targetId = parseInt(req.params.id);

    // No puede borrarse a sí mismo
    if (targetId === req.user.id) {
      return error(res, 'No puedes eliminar tu propia cuenta', 400);
    }

    const [existing] = await query(
      `SELECT u.id, GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
       FROM users u
       LEFT JOIN user_roles ur ON u.id = ur.user_id
       LEFT JOIN roles r ON ur.role_id = r.id
       WHERE u.id = ? AND u.deleted_at IS NULL
       GROUP BY u.id`,
      [targetId]
    );
    if (!existing.length) return notFound(res, 'Usuario');

    // Borrar a un superadmin es cosa de otro superadmin
    const targetRoles = existing[0].roles ? existing[0].roles.split(',') : [];
    if (targetRoles.includes(ROLES.SUPERADMIN) && !isSuperAdmin(req.user)) {
      return forbidden(res, 'Solo un superadministrador puede eliminar a otro superadministrador');
    }

    await transaction(async (conn) => {
      // Soft delete — sufijamos username, dni y email para liberar los UNIQUE
      // KEYs de MySQL (uq_email incluido) y permitir que se cree un nuevo
      // usuario con los mismos datos si fuera necesario. email es NULL-able,
      // de ahí el CASE: CONCAT con NULL da NULL y no rompe nada, pero es más
      // claro dejarlo explícito.
      await conn.execute(
        `UPDATE users SET deleted_at = ?, activo = 0,
                username = CONCAT(username,'__del_',id),
                dni      = CONCAT(dni,'__del_',id),
                email    = CASE WHEN email IS NOT NULL THEN CONCAT(email,'__del_',id) ELSE email END
         WHERE id = ?`,
        [ahora(), targetId]
      );
      // Revocar tokens activos
      await conn.execute(
        'UPDATE refresh_tokens SET revoked = 1, revoked_at = ? WHERE user_id = ? AND revoked = 0',
        [ahora(), targetId]
      );
    });

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'delete_user',
      entityType: 'user', entityId: targetId,
      ip: req.ip,
    });
    return success(res, null, 'Usuario eliminado (soft delete)');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /users/roles  - listar roles disponibles
// ============================================================
async function listRoles(req, res, next) {
  try {
    const [rows] = await query(
      `SELECT r.id, r.nombre, r.descripcion,
              EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id) AS con_permisos
         FROM roles r
        ORDER BY r.nombre`
    );
    // Al gestor solo se le ofrecen los roles que puede repartir (motivoGestor).
    const visibles = esSoloGestor(req.user)
      ? rows.filter(r => !ROLES_DE_MANDO.includes(r.nombre) && !Number(r.con_permisos))
      : rows;
    return success(res, visibles.map(({ con_permisos, ...r }) => r));
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /users/roles  - crear nuevo rol (solo admin)
// ============================================================
async function createRole(req, res, next) {
  try {
    const { nombre, descripcion } = req.body;

    const [existing] = await query('SELECT id FROM roles WHERE nombre = ?', [nombre]);
    if (existing.length) return error(res, 'Ya existe un rol con ese nombre', 409);

    const [result] = await query(
      'INSERT INTO roles (nombre, descripcion) VALUES (?, ?)',
      [nombre, descripcion || null]
    );

    return created(res, { id: result.insertId, nombre, descripcion }, 'Rol creado');
  } catch (err) {
    next(err);
  }
}

module.exports = { listUsers, getUser, createUser, updateUser, deleteUser, resetPassword, listRoles, createRole };
