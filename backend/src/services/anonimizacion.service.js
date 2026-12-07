'use strict';

/**
 * Anonimización de empleados dados de baja (hardening T1, RGPD 5.1.e).
 *
 * Decidido por el usuario el 2026-12-07:
 *   - Solo bajas: borrados (`deleted_at`) o desactivados (`activo = 0`). Un
 *     empleado activo NUNCA se anonimiza, aunque lleve meses sin entrar (hay
 *     gente que trabaja poco).
 *   - Plazo: 90 días desde la baja Y desde su último acceso (`baja_at` y
 *     `ultimo_acceso_at`, el más reciente de los dos).
 *   - Se quedan nombre y apellidos (informes, trabajos, chat y auditoría
 *     históricos siguen diciendo quién fue). Se vacían DNI, email, teléfono,
 *     dirección, username y contraseña; se borran sus push y sus sesiones.
 *   - Admin y superadmin, excluidos: esos se anonimizan a mano si hace falta.
 *     Como el código no compara nombres de rol (§6.4), se excluye a quien
 *     tenga un ROL DE MANDO (`permisos.sqlDeMando`: superadmin o algún permiso
 *     fuera de PERMISOS_SIN_MANDO), que deja fuera también al gestor. Errar
 *     hacia «no anonimizar» es lo seguro en algo irreversible.
 *   - Aviso push al superadmin 7 días antes. En /admin → «Anonimización» puede
 *     pulsar «Conservar», que aplaza 90 días. Sin respuesta, se anonimiza.
 *
 * Es irreversible: por eso la anonimización exige que el aviso se diera hace
 * al menos DIAS_AVISO días (también para los que ya estaban vencidos el día
 * que se encendió esto), y el UPDATE repite las condiciones por si alguien
 * reactivó la cuenta entre la consulta y el UPDATE.
 *
 * Marca de hecho: `anonimizado_at`. Nunca lanza.
 */

const { query, transaction } = require('../config/database');
const { haceHoras } = require('../utils/fecha.utils');
const { logAudit } = require('./auditoria.service');
const push   = require('./push.service');
const logger = require('../utils/logger.utils');
const permisos = require('./permisos.service');
const { PERMISSIONS } = require('../config/constants');

const DIAS_BAJA      = 90;
const DIAS_AVISO     = 7;
const DIAS_CONSERVAR = 90;

const enDias = (dias, desde) => new Date(desde.getTime() + dias * 24 * 60 * 60 * 1000);

// Condición común: de baja, sin anonimizar, sin «Conservar» vigente y sin rol
// de mando. La fecha de referencia es la más reciente entre la baja
// y el último acceso (`?` 1 = corte, `?` 2 = ahora).
const SQL_CANDIDATOS = `
  u.activo = 0
  AND u.anonimizado_at IS NULL
  AND u.baja_at IS NOT NULL
  AND GREATEST(u.baja_at, COALESCE(u.ultimo_acceso_at, u.baja_at)) < ?
  AND (u.conservar_hasta IS NULL OR u.conservar_hasta < ?)
  AND NOT ${permisos.sqlDeMando('u.id')}`;

/**
 * Marca el aviso a quien vence en los próximos DIAS_AVISO días y avisa a
 * quien puede aplazarlo: permiso `administrar_usuarios` (admins y superadmin).
 */
async function avisar(ahora) {
  const corte = haceHoras((DIAS_BAJA - DIAS_AVISO) * 24, ahora);
  const [r] = await query(
    `UPDATE users u SET u.aviso_anonimizar_at = ?
      WHERE u.aviso_anonimizar_at IS NULL AND ${SQL_CANDIDATOS}`,
    [ahora, corte, ahora]
  );
  const n = r.affectedRows;
  if (n) {
    await push.notificarConPermiso(PERMISSIONS.ADMINISTRAR_USUARIOS, {
      titulo: 'Empleados de baja a anonimizar',
      cuerpo: `${n} ${n === 1 ? 'empleado de baja se anonimizará' : 'empleados de baja se anonimizarán'} en ${DIAS_AVISO} días. Revísalo en Usuarios → Anonimización.`,
      url:    '/usuarios?apartado=anonimizacion',
      tag:    'anonimizacion',
    });
  }
  return n;
}

/** Anonimiza un usuario en transacción. Devuelve si lo ha hecho. */
async function anonimizarUno(id, ahora) {
  const corte      = haceHoras(DIAS_BAJA * 24, ahora);
  const corteAviso = haceHoras(DIAS_AVISO * 24, ahora);
  return transaction(async (conn) => {
    const [r] = await conn.execute(
      `UPDATE users u
          SET u.username = CONCAT('anon_', u.id),
              u.dni      = CONCAT('anon_', u.id),
              u.email = NULL, u.telefono = NULL, u.direccion = NULL,
              u.password_hash = '',
              u.anonimizado_at = ?
        WHERE u.id = ?
          AND u.aviso_anonimizar_at IS NOT NULL AND u.aviso_anonimizar_at <= ?
          AND ${SQL_CANDIDATOS}`,
      [ahora, id, corteAviso, corte, ahora]
    );
    if (!r.affectedRows) return false;
    await conn.execute('DELETE FROM push_subscriptions WHERE user_id = ?', [id]);
    // Los refresh guardan IP y navegador: fuera, no solo revocados.
    await conn.execute('DELETE FROM refresh_tokens WHERE user_id = ?', [id]);
    return true;
  });
}

/** Pasada completa: avisos y anonimizaciones. Nunca lanza. */
async function pasada(ahora = new Date()) {
  try {
    const avisados = await avisar(ahora);

    const [rows] = await query(
      `SELECT u.id FROM users u
        WHERE u.aviso_anonimizar_at IS NOT NULL AND u.aviso_anonimizar_at <= ?
          AND ${SQL_CANDIDATOS}`,
      [haceHoras(DIAS_AVISO * 24, ahora), haceHoras(DIAS_BAJA * 24, ahora), ahora]
    );
    let anonimizados = 0;
    for (const { id } of rows) {
      try {
        if (await anonimizarUno(id, ahora)) {
          anonimizados++;
          // Sin datos personales en la fila: solo el id.
          await logAudit({
            userId: null, userInfo: 'sistema', action: 'anonimizar_usuario',
            entityType: 'user', entityId: id,
            details: { dias_baja: DIAS_BAJA },
          });
        }
      } catch (err) {
        logger.error(`Anonimización: fallo con el usuario ${id} — ${err.message}`);
      }
    }
    if (avisados || anonimizados) {
      logger.info(`Anonimización: ${avisados} avisados, ${anonimizados} anonimizados`);
    }
    return { avisados, anonimizados };
  } catch (err) {
    logger.error('Error en la anonimización de empleados:', err.message);
    return { avisados: 0, anonimizados: 0, error: err.message };
  }
}

/**
 * Para /admin: los que ya tienen aviso y aún no se han anonimizado, con la
 * fecha prevista. Sin DNI ni contacto: con el nombre basta para decidir.
 */
async function listarAvisados() {
  const [rows] = await query(
    `SELECT u.id, u.nombre, u.apellidos, u.baja_at, u.ultimo_acceso_at,
            u.aviso_anonimizar_at, (u.deleted_at IS NOT NULL) AS borrado
       FROM users u
      WHERE u.aviso_anonimizar_at IS NOT NULL AND u.anonimizado_at IS NULL
      ORDER BY u.aviso_anonimizar_at, u.id`
  );
  return rows.map((u) => {
    const ref = [u.baja_at, u.ultimo_acceso_at].filter(Boolean)
      .map(d => new Date(d)).reduce((a, b) => (b > a ? b : a));
    const porPlazo = enDias(DIAS_BAJA, ref);
    const porAviso = enDias(DIAS_AVISO, new Date(u.aviso_anonimizar_at));
    return {
      id: u.id, nombre: u.nombre, apellidos: u.apellidos,
      borrado: Boolean(Number(u.borrado)),
      baja_at: u.baja_at, ultimo_acceso_at: u.ultimo_acceso_at,
      fecha_prevista: porPlazo > porAviso ? porPlazo : porAviso,
    };
  });
}

/** «Conservar»: aplaza DIAS_CONSERVAR días y quita el aviso. Devuelve si existía. */
async function conservar(id, ahora = new Date()) {
  const [r] = await query(
    `UPDATE users SET conservar_hasta = ?, aviso_anonimizar_at = NULL
      WHERE id = ? AND anonimizado_at IS NULL`,
    [enDias(DIAS_CONSERVAR, ahora), id]
  );
  return r.affectedRows > 0;
}

module.exports = {
  pasada, listarAvisados, conservar,
  DIAS_BAJA, DIAS_AVISO, DIAS_CONSERVAR,
};
