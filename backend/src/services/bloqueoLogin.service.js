/**
 * services/bloqueoLogin.service.js
 * Qué hacer con un intento de login según los fallos recientes de ese usuario.
 *
 * Dos reglas (MAPA_CODIGO.md §2.4 «Bloqueo del login»):
 *   - usuario + IP: con MAX_ATTEMPTS fallos en la ventana, esa IP queda
 *     bloqueada para ese usuario. Las demás IP no se enteran.
 *   - usuario, sumando todas las IP: a partir de MAX_GLOBAL la respuesta se
 *     RETRASA, cada vez más y con tope. Nunca se deniega: un bloqueo por
 *     usuario a secas deja a cualquiera echar a otro de su cuenta.
 */

'use strict';

const { query }        = require('../config/database');
const { LOCKOUT }      = require('../config/constants');
const { ahora, haceHoras } = require('../utils/fecha.utils');
const { normalizarIp } = require('../utils/ip.utils');
const logger           = require('../utils/logger.utils');

async function registrarIntento(username, ip, userAgent, correcto) {
  await query(
    'INSERT INTO login_attempts (username, ip_address, success, user_agent) VALUES (?, ?, ?, ?)',
    [username, ip, correcto ? 1 : 0, userAgent?.substring(0, 500) || null]
  );
}

/** Milisegundos de espera según los fallos del usuario desde cualquier IP. */
function retrasoPorFallos(total) {
  if (total < LOCKOUT.MAX_GLOBAL) return 0;
  const escalon = Math.floor((total - LOCKOUT.MAX_GLOBAL) / LOCKOUT.MAX_ATTEMPTS);
  return Math.min(LOCKOUT.RETRASO_BASE_MS * 2 ** escalon, LOCKOUT.RETRASO_MAX_MS);
}

/** ¿Ese usuario ha entrado bien hace poco desde esta IP? */
async function esIpConocida(username, clave) {
  const [rows] = await query(
    `SELECT DISTINCT ip_address
     FROM login_attempts
     WHERE username = ? AND success = 1 AND attempted_at >= ?`,
    [username, haceHoras(LOCKOUT.IP_CONOCIDA_DIAS * 24)]
  );
  return rows.some(r => normalizarIp(r.ip_address) === clave);
}

/**
 * La IP se agrupa en JS y no en SQL porque la tabla guarda la dirección
 * completa (sirve para investigar) y el /64 no sale de un GROUP BY.
 *
 * @returns {Promise<{ bloqueado: boolean, retrasoMs: number }>}
 */
async function evaluarIntento(username, ip) {
  const clave = normalizarIp(ip);
  const desde = new Date(ahora().getTime() - LOCKOUT.DURATION_MINUTES * 60 * 1000);
  const [rows] = await query(
    `SELECT ip_address, COUNT(*) AS fallos
     FROM login_attempts
     WHERE username = ? AND success = 0 AND attempted_at >= ?
     GROUP BY ip_address`,
    [username, desde]
  );

  let total = 0;
  let deEstaIp = 0;
  for (const { ip_address, fallos } of rows) {
    total += Number(fallos);
    if (normalizarIp(ip_address) === clave) deEstaIp += Number(fallos);
  }

  if (deEstaIp >= LOCKOUT.MAX_ATTEMPTS) return { bloqueado: true, retrasoMs: 0 };

  const retrasoMs = retrasoPorFallos(total);
  if (!retrasoMs || await esIpConocida(username, clave)) return { bloqueado: false, retrasoMs: 0 };

  logger.warn(`Login frenado ${retrasoMs} ms: usuario=${username} ip=${ip} fallos=${total}`);
  return { bloqueado: false, retrasoMs };
}

module.exports = { registrarIntento, evaluarIntento, retrasoPorFallos };
