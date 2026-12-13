/**
 * controllers/users.controller.js
 * CRUD de usuarios + gestión de roles
 */

'use strict';

const { query, transaction }          = require('../config/database');
const { hashPassword, validatePasswordStrength, generatePassword } = require('../utils/password.utils');
const { success, created, error, notFound, forbidden, paginated, validationError } =
  require('../utils/response.utils');
const { ROLES, PAGINATION, PERMISSIONS } = require('../config/constants');
const { hasPermission, isSuperAdmin } = require('../middleware/roles.middleware');
const permisos                        = require('../services/permisos.service');
const { logAudit }                    = require('../services/auditoria.service');
const { ahora }                       = require('../utils/fecha.utils');

// ============================================================
// Reglas de quién puede tocar qué roles
//
// El rol `superadmin` está por encima de todo (`hasPermission()` le hace
// bypass de permisos y le abre el panel /admin), así que solo un superadmin
// puede concederlo, retirarlo o editar a quien ya lo tiene. Un gestor, como
// hasta ahora, tampoco llega a los administradores (eso lo cubre
// `motivoGestor`: el administrador es de mando).
// Devuelve el mensaje del 403 a devolver, o null si la operación es legítima.
// ============================================================
function motivoRolProhibido(caller, targetRoles = [], newRoles) {
  const superadmin = isSuperAdmin(caller);

  if (!superadmin) {
    if (targetRoles.includes(ROLES.SUPERADMIN)) {
      return 'Solo un superadministrador puede modificar a otro superadministrador';
    }
    if (newRoles?.includes(ROLES.SUPERADMIN)) {
      return 'Solo un superadministrador puede asignar el rol de superadministrador';
    }
  }

  return null;
}

// ============================================================
// El gestor gestiona usuarios, pero SIEMPRE por debajo de su rol (2026-09-26)
//
// Puede crear y editar usuarios que no tengan ningún rol de mando, y solo
// puede repartir roles que estén por debajo del suyo. «Por debajo» es: no es de
// mando (superadmin o algún permiso fuera de PERMISOS_SIN_MANDO: el de campo,
// `trabajo_de_campo`, no cuenta, o el gestor no podría dar `tecnico`). Así un
// rol creado a mano (POST /users/roles) al que un día se le den permisos de
// gestión deja de poder repartirlo un gestor sin tocar este código.
//
// A sí mismo solo puede guardarse la ficha sin cambiar sus roles.
// ============================================================
const MSG_ULTIMO_SUPERADMIN = 'No se puede dejar la aplicación sin ningún superadministrador activo';
const MSG_POR_DEBAJO = 'Solo puedes gestionar usuarios por debajo de tu rol';

/**
 * Nombres de rol tal como están en la tabla `roles`: minúsculas, sin espacios
 * y sin repetir. La tabla compara sin distinguir mayúsculas (collation _ci),
 * pero las listas de este fichero no: sin esto, 'Administrador' o 'gestor '
 * pasaban por delante de la regla del superadmin y de la de mando.
 */
const normalizarRoles = (roles) => (Array.isArray(roles)
  ? [...new Set(roles.map(r => String(r).trim().toLowerCase()))]
  : roles);

const mismoConjunto = (a, b) =>
  new Set(a).size === new Set(b).size && a.every(r => b.includes(r));

// A este controlador solo llega quien tiene `manage_users`: sin
// `administrar_usuarios` es «solo por debajo» (el gestor).
const esSoloGestor = (u) => !hasPermission(u, PERMISSIONS.ADMINISTRAR_USUARIOS);

/** De estos nombres de rol, los de mando (superadmin o algún permiso fuera de PERMISOS_SIN_MANDO). */
async function rolesDeMando(nombres) {
  if (!nombres.length) return [];
  const [rows] = await query(
    `SELECT r.nombre
       FROM roles r
      WHERE r.nombre IN (${nombres.map(() => '?').join(',')})
        AND ${permisos.sqlRolDeMando('r.id', 'r.nombre')}`,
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

  // Los roles que YA tiene el usuario cuentan igual que los nuevos: ser de
  // mando es estar a su nivel. Un rol propio con permisos de gestión (p. ej.
  // un «coordinador» con manage_trabajos) deja al gestor sin poder editarlo
  // ni quitarle ese rol (SEC-20).
  const aSuNivel = (await rolesDeMando(targetRoles)).length > 0;
  if (aSuNivel) {
    const esSuFicha = targetId !== null && targetId === caller.id;
    if (!(esSuFicha && sinCambioDeRoles)) return MSG_POR_DEBAJO;
  }

  const nuevos = (newRoles || []).filter(r => !targetRoles.includes(r));
  const prohibidos = await rolesDeMando(nuevos);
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
    const showDeleted = hasPermission(req.user, PERMISSIONS.ADMINISTRAR_USUARIOS) && req.query.deleted === 'true';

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
                AS dispositivos_push,
              -- Datos de OTROS usuarios que el frontend no puede calcular (no
              -- conoce sus permisos): se calculan aquí, en SQL, sin parámetros.
              ${permisos.sqlTienePermiso('u.id', PERMISSIONS.MANAGE_TRABAJOS)} AS recibe_avisos,
              ${permisos.sqlDeMando('u.id')} AS de_mando,
              ${permisos.sqlTienePermiso('u.id', PERMISSIONS.CHAT_ADMINISTRACION)} AS administracion_chat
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

/**
 * Cierra todas las sesiones de un usuario, dentro de la transacción de `conn`.
 * Sin `rotado_a` a propósito: con él, volver a presentar el token se trataría
 * como un robo (sesiones.service.tratarReuso). El access token ya emitido sigue
 * valiendo hasta que caduca.
 */
async function revocarSesiones(conn, userId) {
  await conn.execute(
    'UPDATE refresh_tokens SET revoked = 1, revoked_at = ? WHERE user_id = ? AND revoked = 0',
    [ahora(), userId]
  );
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

    // `activo` y `password` los toca quien puede administrar usuarios
    const puedeCamposSensibles = hasPermission(caller, PERMISSIONS.ADMINISTRAR_USUARIOS);

    // Salvaguarda: la app no se queda sin ningún superadmin activo. Solo se
    // consulta cuando el objetivo es superadmin y pierde el rol o se desactiva.
    const pierdeSuper = targetRoles.includes(ROLES.SUPERADMIN) && (
      (newRoles !== undefined && !newRoles.includes(ROLES.SUPERADMIN))
      || (activo !== undefined && !activo && puedeCamposSensibles));
    if (pierdeSuper && await permisos.otrosSuperadminsActivos(targetId) === 0) {
      return error(res, MSG_ULTIMO_SUPERADMIN, 409);
    }

    await transaction(async (conn) => {
      // Segunda comprobación, con bloqueo: cierra la carrera de dos
      // superadmin que se quitan el rol el uno al otro a la vez.
      if (pierdeSuper && await permisos.otrosSuperadminsActivos(targetId, conn) === 0) {
        throw new permisos.UltimoSuperadminError();
      }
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
        // Fecha de baja para la anonimización (§6.5): al desactivar se fija
        // (sin pisar una anterior); al reactivar se borra con su aviso.
        if (activo) updates.push('baja_at = NULL', 'aviso_anonimizar_at = NULL');
        else { updates.push('baja_at = COALESCE(baja_at, ?)'); vals.push(ahora()); }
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

      // Contraseña nueva o baja: fuera todas las sesiones, también si se edita
      // a sí mismo (§2.4 del mapa). Va detrás del UPDATE de users.
      if (puedeCamposSensibles && (password !== undefined || (activo !== undefined && !activo))) {
        await revocarSesiones(conn, targetId);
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
    if (err instanceof permisos.UltimoSuperadminError) return error(res, MSG_ULTIMO_SUPERADMIN, 409);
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
      await revocarSesiones(conn, targetId);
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
    if (targetRoles.includes(ROLES.SUPERADMIN) && await permisos.otrosSuperadminsActivos(targetId) === 0) {
      return error(res, MSG_ULTIMO_SUPERADMIN, 409);
    }

    await transaction(async (conn) => {
      if (targetRoles.includes(ROLES.SUPERADMIN)
          && await permisos.otrosSuperadminsActivos(targetId, conn) === 0) {
        throw new permisos.UltimoSuperadminError();
      }
      // Soft delete — sufijamos username, dni y email para liberar los UNIQUE
      // KEYs de MySQL (uq_email incluido) y permitir que se cree un nuevo
      // usuario con los mismos datos si fuera necesario. email es NULL-able,
      // de ahí el CASE: CONCAT con NULL da NULL y no rompe nada, pero es más
      // claro dejarlo explícito.
      await conn.execute(
        `UPDATE users SET deleted_at = ?, activo = 0, baja_at = COALESCE(baja_at, ?),
                username = CONCAT(username,'__del_',id),
                dni      = CONCAT(dni,'__del_',id),
                email    = CASE WHEN email IS NOT NULL THEN CONCAT(email,'__del_',id) ELSE email END
         WHERE id = ?`,
        [ahora(), ahora(), targetId]
      );
      // Revocar tokens activos
      await revocarSesiones(conn, targetId);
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
    if (err instanceof permisos.UltimoSuperadminError) return error(res, MSG_ULTIMO_SUPERADMIN, 409);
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
              ${permisos.sqlRolDeMando('r.id', 'r.nombre')} AS de_mando
         FROM roles r
        ORDER BY r.nombre`
    );
    // Al gestor solo se le ofrecen los roles que puede repartir (motivoGestor).
    const visibles = esSoloGestor(req.user)
      ? rows.filter(r => !Number(r.de_mando))
      : rows;
    return success(res, visibles.map(r => ({ ...r, de_mando: Boolean(Number(r.de_mando)) })));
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
