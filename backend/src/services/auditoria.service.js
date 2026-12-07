/**
 * services/auditoria.service.js
 * Registro de auditoría y de errores (audit_logs / error_logs).
 *
 * Vivían en admin.controller y los importaba medio backend. Se mockea ESTE
 * módulo en los tests: un jest.mock del controlador equivocado dejaría pasar
 * el logAudit real, que se comería la cola de `query` del test.
 * Ninguna de las dos funciones lanza.
 */

'use strict';

const { query } = require('../config/database');
const { contextoActual } = require('../utils/contextoPeticion.utils');

// ── Helper: log de auditoría ──────────────────────────────────────────────────
// Lo usan controladores, middlewares y servicios.
//
// Si la petición la hace un superadmin impersonando a otro usuario, la fila
// sigue siendo del usuario impersonado (es su vista y sus datos los que se
// tocan) pero lleva al superadmin en `user_info` («jlopez (vía findelias)») y
// en `details.impersonado_por`. Sin esto, el historial diría que el técnico
// hizo algo que no hizo. `impersonadoPor` se puede pasar a mano para lo que
// corre fuera del contexto de la petición (el 403 se audita en 'finish').
async function logAudit({ userId, userInfo, action, entityType = null, entityId = null, details = null, ip = null, userAgent = null, impersonadoPor }) {
  try {
    const imp = impersonadoPor !== undefined ? impersonadoPor : contextoActual()?.impersonadoPor;
    if (imp && imp.id !== userId) {
      userInfo = `${userInfo || ''} (vía ${imp.username})`.slice(0, 200);
      details  = { ...(details || {}), impersonado_por: { id: imp.id, username: imp.username } };
    }
    await query(
      `INSERT INTO audit_logs (user_id, user_info, action, entity_type, entity_id, details, ip_address, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId || null, userInfo || 'sistema', action, entityType, entityId,
       details ? JSON.stringify(details) : null, ip, userAgent?.substring(0, 500) || null]
    );
  } catch (err) {
    // No propagamos — un fallo de log no debe romper la operación principal
    console.error('[AUDIT] Error guardando audit log:', err.message);
  }
}

// ── Helper: log de error ───────────────────────────────────────────────────────
// `origen` = 'servidor' para los 5xx de errorHandler; 'cliente' para lo que
// manda la app (erroresCliente.controller). No lanza nunca (devuelve si ha
// grabado), pero un fallo al
// grabar sí sale en el log: si no, el panel se queda vacío sin que nadie sepa
// por qué. Los textos se recortan a 16000 caracteres: TEXT son 65535 BYTES y
// en utf8mb4 un carácter puede ocupar 4 (el recorte anterior, a 65535
// caracteres, dejaba pasar textos que MySQL rechaza en modo estricto).
async function logError({ method, url, statusCode, errorMessage, stackTrace, userId, userInfo, ip,
  origen = 'servidor', userAgent = null, ocurridoAt = null }) {
  try {
    await query(
      `INSERT INTO error_logs (origen, method, url, status_code, error_message, stack_trace, user_id, user_info, ip_address, user_agent, ocurrido_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [origen, method || null, url?.substring(0, 1000) || null, statusCode || null,
       errorMessage?.substring(0, 16000) || null, stackTrace?.substring(0, 16000) || null,
       userId || null, userInfo || null, ip || null, userAgent?.substring(0, 500) || null,
       ocurridoAt, new Date()]
    );
    return true;
  } catch (err) {
    console.error('[ERROR_LOG] No se pudo guardar en error_logs:', err.message);
    return false;
  }
}

// ── Accesos a datos sensibles (hardening T1, mapa §6.5) ────────────────────────
// Ver el recorrido GPS de un servicio o el informe de un técnico se apunta en
// la auditoría, pero como mucho UNA vez por hora por persona y objeto: el
// recorrido de un servicio en curso se refresca cada minuto y llenaría la
// tabla. El mapa es del proceso (con dos contenedores puede salir doble: da
// igual, es un rastro, no un contador). Nunca lanza.
const VENTANA_ACCESO_MS = 60 * 60 * 1000;
const MAX_ACCESOS_RECORDADOS = 5000;
const ultimosAccesos = new Map();

async function logAccesoSensible(req, { action, entityType, entityId, details = null }, ahoraMs = Date.now()) {
  try {
    const clave = `${req.user?.id}:${action}:${entityId}`;
    const previo = ultimosAccesos.get(clave);
    if (previo !== undefined && ahoraMs - previo < VENTANA_ACCESO_MS) return false;
    if (ultimosAccesos.size >= MAX_ACCESOS_RECORDADOS) {
      for (const [k, t] of ultimosAccesos) if (ahoraMs - t >= VENTANA_ACCESO_MS) ultimosAccesos.delete(k);
      if (ultimosAccesos.size >= MAX_ACCESOS_RECORDADOS) ultimosAccesos.clear();
    }
    ultimosAccesos.set(clave, ahoraMs);
    await logAudit({
      userId: req.user?.id, userInfo: req.user?.username, action, entityType, entityId,
      details, ip: req.ip, userAgent: req.headers?.['user-agent'],
    });
    return true;
  } catch (err) {
    console.error('[AUDIT] Error en acceso sensible:', err.message);
    return false;
  }
}

/** Solo tests: vacía la memoria de accesos. */
function _olvidarAccesos() { ultimosAccesos.clear(); }

module.exports = { logAudit, logError, logAccesoSensible, _olvidarAccesos, VENTANA_ACCESO_MS };
