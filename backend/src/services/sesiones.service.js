/**
 * services/sesiones.service.js
 * Reutilización de un refresh token ya rotado (señal de sesión robada) y
 * último acceso de cada usuario. MAPA_CODIGO.md §2.4 «Sesiones robadas».
 *
 * Cada refresh rota el token: el viejo queda revocado con `rotado_a` = id del
 * nuevo. Si alguien vuelve a presentar uno rotado, o lo tiene el móvil del
 * usuario y otro a la vez, o se perdió la respuesta del refresh. Para no echar
 * a técnicos sin cobertura, hay MARGEN_REUSO_MS: dentro del margen es un 401
 * como siempre. Pasado el margen:
 * - Si el token emitido en su lugar (el sucesor) NUNCA se usó, lo normal es
 *   una respuesta perdida por cobertura (túnel, app en segundo plano, cola
 *   offline): se revoca solo ese sucesor huérfano, se audita y NO se avisa ni
 *   se cierran las demás sesiones. Si fuera un ladrón que rotó primero, el
 *   sucesor es el suyo: también queda fuera. (Revisión de código, 2026-12-07:
 *   antes se revocaba todo y un técnico con mala cobertura perdía la sesión.)
 * - Si el sucesor ya se usó, hay dos dispositivos con la misma sesión: se
 *   revocan TODOS los refresh activos del usuario, se audita y se avisa por
 *   push a los superadmin (uno por usuario cada HORAS_AGRUPAR_AVISO, el resto
 *   solo queda en auditoría).
 *
 * Solo cuenta el reuso de un token rotado: uno revocado por logout, por esta
 * misma revocación o por un reset de contraseña no lleva `rotado_a` y da el
 * 401 de siempre, sin aviso.
 *
 * Nunca lanza: un fallo aquí no puede convertir el 401 en un 500.
 */

'use strict';

const { query }    = require('../config/database');
const logger       = require('../utils/logger.utils');
const { ahora }    = require('../utils/fecha.utils');
const { logAudit } = require('./auditoria.service');
const push         = require('./push.service');

const MARGEN_REUSO_MS     = 2 * 60 * 1000;
const HORAS_AGRUPAR_AVISO = 24;
const ACCION_REUSO        = 'refresh_reutilizado';

/**
 * ¿Es el reuso de un token rotado fuera del margen? `rt` es la fila de
 * refresh_tokens (revoked, revoked_at, rotado_a).
 */
function esReusoSospechoso(rt, momento = ahora()) {
  if (!rt?.revoked || !rt.rotado_a || !rt.revoked_at) return false;
  return momento.getTime() - new Date(rt.revoked_at).getTime() > MARGEN_REUSO_MS;
}

/**
 * Trata el reuso de un refresh token rotado. Devuelve 'margen' (401 sin más),
 * 'sin_rotar' (revocado por otra vía), 'sucesor_revocado' (solo el sucesor sin
 * usar) o 'revocada' (todas las sesiones del usuario).
 */
async function tratarReuso(rt, { ip = null, userAgent = null } = {}) {
  if (!rt?.rotado_a) return 'sin_rotar';
  const momento = ahora();
  if (!esReusoSospechoso(rt, momento)) return 'margen';

  let resultado = 'revocada';
  try {
    // ¿Se llegó a usar el token que se emitió en su lugar? Se mira ANTES de
    // revocar nada, o la revocación lo daría siempre por usado.
    const [suc] = await query('SELECT revoked FROM refresh_tokens WHERE id = ?', [rt.rotado_a]);
    const sucesorUsado = !!suc?.[0]?.revoked;

    if (!sucesorUsado) {
      const [res] = await query(
        'UPDATE refresh_tokens SET revoked = 1, revoked_at = ? WHERE id = ? AND revoked = 0',
        [momento, rt.rotado_a]
      );
      await logAudit({
        userId:   rt.user_id,
        userInfo: rt.username,
        action:   ACCION_REUSO,
        details:  {
          token_id: rt.id,
          rotado_hace_min: Math.round((momento - new Date(rt.revoked_at)) / 60000),
          sesiones_revocadas: res?.affectedRows ?? 0,
          sucesor_usado: false,
          avisado: false,
        },
        ip,
        userAgent,
      });
      logger.info(`Refresh reutilizado sin usar el sucesor: usuario ${rt.user_id}; solo se revoca el sucesor`);
      return 'sucesor_revocado';
    }

    const [res] = await query(
      'UPDATE refresh_tokens SET revoked = 1, revoked_at = ? WHERE user_id = ? AND revoked = 0',
      [momento, rt.user_id]
    );

    const desde = new Date(momento.getTime() - HORAS_AGRUPAR_AVISO * 3600 * 1000);
    const [[previo]] = await query(
      'SELECT COUNT(*) AS n FROM audit_logs WHERE user_id = ? AND action = ? AND created_at >= ?',
      [rt.user_id, ACCION_REUSO, desde]
    );
    const avisar = !(previo?.n > 0);

    await logAudit({
      userId:   rt.user_id,
      userInfo: rt.username,
      action:   ACCION_REUSO,
      details:  {
        token_id: rt.id,
        rotado_hace_min: Math.round((momento - new Date(rt.revoked_at)) / 60000),
        sesiones_revocadas: res?.affectedRows ?? 0,
        sucesor_usado: sucesorUsado,
        avisado: avisar,
      },
      ip,
      userAgent,
    });

    if (avisar) {
      await push.notificarSuperadmins({
        titulo: 'Posible sesión robada',
        cuerpo: `${rt.username}: se ha reutilizado una sesión ya renovada` +
          '. Se han cerrado todas sus sesiones.',
        url: '/admin?tab=accesos',
        tag: `sesion-robada-${rt.user_id}`,
      });
    }
    logger.warn(`Refresh reutilizado: usuario ${rt.user_id} desde ${ip}; sesiones revocadas`);
  } catch (err) {
    logger.error(`Sesiones: fallo al tratar un refresh reutilizado — ${err.message}`);
  }
  return resultado;
}

/** Apunta el último acceso (login o refresh). Nunca lanza. */
async function marcarUltimoAcceso(userId) {
  try {
    await query('UPDATE users SET ultimo_acceso_at = ? WHERE id = ?', [ahora(), userId]);
  } catch (err) {
    logger.error(`Sesiones: no se pudo apuntar el último acceso — ${err.message}`);
  }
}

module.exports = {
  MARGEN_REUSO_MS,
  HORAS_AGRUPAR_AVISO,
  ACCION_REUSO,
  esReusoSospechoso,
  tratarReuso,
  marcarUltimoAcceso,
};
