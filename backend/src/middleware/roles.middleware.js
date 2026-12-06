/**
 * middleware/roles.middleware.js
 * Control de acceso por PERMISOS de la BD (MAPA_CODIGO.md §6.4). El código no
 * compara nombres de rol; la única excepción es el superadmin, que se salta
 * todo por código (`isSuperAdmin`).
 *
 * Tiene que seguir siendo PURO (solo response.utils y constants): lo carga
 * scripts/espejos.test.mjs sin `npm ci`. No importar permisos.service aquí.
 */

'use strict';

const { forbidden } = require('../utils/response.utils');
const { ROLES, PERMISSIONS, PERMISOS_SIN_MANDO } = require('../config/constants');

// ── Helpers internos ──────────────────────────────────────────

function hasRole(user, role) {
  return user?.roles?.includes(role) || false;
}

function hasPermission(user, perm) {
  // superadmin bypassa todos los permisos
  if (hasRole(user, ROLES.SUPERADMIN)) return true;
  return user?.permissions?.includes(perm) || false;
}

// ── Middleware por permiso ────────────────────────────────────

/**
 * requirePermission(perm) — permite acceso si el usuario tiene ese permiso.
 * El superadmin pasa siempre. Los 403 se registran en audit_logs.
 */
function requirePermission(perm) {
  return (req, res, next) => {
    if (!req.user) return forbidden(res, 'No autenticado');
    if (hasPermission(req.user, perm)) return next();

    // Registrar acceso denegado en auditoría (fire-and-forget)
    // Con detalle propio: que auditoria403 no la repita.
    req._accesoDenegadoAuditado = true;
    try {
      const { logAudit } = require('../services/auditoria.service');
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'access_denied',
        details:  { permission: perm, method: req.method, url: req.originalUrl },
        ip:       req.ip,
      });
    } catch { /* nunca debe romper el flujo */ }

    return forbidden(res, `Acceso denegado. Requiere permiso: ${perm}`);
  };
}

/**
 * ocultarSinPermiso(perm) — como requirePermission, pero quien no lo tiene
 * recibe el MISMO 404 que una ruta que no existe (`notFound` de
 * error.middleware), no un 403. Para secciones cuya existencia no debe
 * conocer el resto de la plantilla (facturas, almacén, reposición). Un 403
 * con «Requiere permiso: …» confirmaría que la ruta está ahí.
 *
 * Se audita igual que un 403 (`access_denied`), para que el intento no pase
 * desapercibido. Va DESPUÉS de authenticate: un token caducado sigue dando
 * 401, que es lo que hace que la app refresque la sesión del administrador.
 */
function ocultarSinPermiso(perm) {
  return (req, res, next) => {
    if (req.user && hasPermission(req.user, perm)) return next();

    req._accesoDenegadoAuditado = true;
    if (req.user) {
      try {
        const { logAudit } = require('../services/auditoria.service');
        logAudit({
          userId:     req.user.id,
          userInfo:   req.user.username,
          action:     'access_denied',
          entityType: 'ruta_oculta',
          details:    { ruta: `${req.method} ${req.originalUrl}`, motivo: `oculta sin permiso: ${perm}` },
          ip:         req.ip,
          userAgent:  req.headers?.['user-agent'],
        });
      } catch { /* la auditoría nunca rompe la respuesta */ }
    }
    return res.status(404).json({ success: false, message: `Ruta no encontrada: ${req.method} ${req.originalUrl}` });
  };
}

// ── Superadmin (la excepción: por rol, no por permiso) ────────

const isSuperAdmin = (user) => hasRole(user, ROLES.SUPERADMIN);

const requireSuperAdmin = (req, res, next) => {
  if (!req.user) return forbidden(res, 'No autenticado');
  if (isSuperAdmin(req.user)) return next();
  return forbidden(res, `Acceso denegado. Requiere rol: ${ROLES.SUPERADMIN}`);
};

// ── Helpers de comprobación (para uso en controllers) ─────────

/**
 * ¿Sale de servicio con la ambulancia? Es el permiso `trabajo_de_campo`
 * (tecnico, enfermero, medico, tes_conductor en el reparto de la v55). Un rol
 * creado desde la app puede llevarlo sin tocar código.
 *
 * Mira `user.permissions` a pelo, SIN `hasPermission`: el bypass del
 * superadmin le daría «de campo» a quien no sale con la ambulancia.
 */
const tieneRolDeCampo = (user) =>
  (user?.permissions || []).includes(PERMISSIONS.TRABAJO_DE_CAMPO);

/**
 * ¿Tiene mando? Superadmin o algún permiso que no sea de los que no dan mando
 * (PERMISOS_SIN_MANDO: hoy solo `trabajo_de_campo`). Sustituye a la lista de
 * roles de mando.
 */
const tieneMando = (user) =>
  isSuperAdmin(user) ||
  (user?.permissions || []).some(p => !PERMISOS_SIN_MANDO.includes(p));

/**
 * ¿Es personal de campo **sin mando**?
 *
 * Los permisos no son excluyentes: un administrador o un gestor pueden llevar
 * además el rol `tecnico` porque también salen de servicio.
 *
 * La regla, y conviene respetarla al añadir comprobaciones nuevas:
 *
 * - para **recortar** lo que se ve o se puede hacer → `isOperacional`. Ese
 *   recorte (la flota reducida a los vehículos de un trabajo activo, los
 *   trabajos a los propios) no debe caerle a quien gestiona: dejaba al
 *   administrador sin un solo vehículo en el desplegable de «Nueva
 *   asignación» y sin lista de flota;
 * - para **conceder** algo por llevar el vehículo encima → `tieneRolDeCampo`,
 *   que no le quita nada a nadie.
 */
const isOperacional = (user) => tieneRolDeCampo(user) && !tieneMando(user);

module.exports = {
  ocultarSinPermiso,
  requirePermission,
  requireSuperAdmin,
  hasPermission,
  isSuperAdmin,
  tieneRolDeCampo,
  tieneMando,
  isOperacional,
};
