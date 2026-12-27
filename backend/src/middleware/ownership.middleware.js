/**
 * middleware/ownership.middleware.js
 * Comprobaciones de pertenencia para los endpoints que escriben evidencia
 * fotográfica.
 *
 * Existe porque la autorización de las subidas se estaba escribiendo a mano en
 * cada controlador y en dos de ellos se olvidó: cualquier usuario autenticado
 * podía subir (o sobrescribir) fotos de un vehículo o de un trabajo con el que
 * no tenía nada que ver. Como las fotos son la prueba de en qué estado quedó la
 * ambulancia, eso rompía la garantía del producto.
 *
 * Van montados ANTES de `processAndSave`: multer ya ha dejado el fichero en
 * memoria y `req.body` está disponible, pero todavía no se ha escrito nada en
 * disco ni ha pasado por Sharp. Un 403 aquí no deja basura ni procesa la imagen
 * de alguien que no tenía por qué subirla.
 */

'use strict';

const { query }       = require('../config/database');
const { forbidden }   = require('../utils/response.utils');
const { hasPermission } = require('./roles.middleware');
const { PERMISSIONS } = require('../config/constants');

/**
 * POST /asignaciones/:id/evidencias — fotos de inicio/fin de una asignación.
 * Pasa quien gestiona trabajos o un RESPONSABLE de esa asignación; el personal
 * que va con el vehículo no (§6.1 del mapa). El controlador lo vuelve a
 * comprobar, pero aquí va ANTES de processAndSave: sin esto la foto de un
 * rechazado se escribía en disco y se quedaba huérfana tras el 403.
 */
async function requireAsignacionEvidenciaAccess(req, res, next) {
  try {
    if (hasPermission(req.user, PERMISSIONS.MANAGE_TRABAJOS)) return next();

    const [rows] = await query(
      `SELECT 1 AS ok
       FROM asignaciones_libres al
       WHERE al.id = ? AND al.deleted_at IS NULL
         AND (al.user_id = ? OR EXISTS (
               SELECT 1 FROM asignacion_usuarios au
               WHERE au.asignacion_id = al.id AND au.user_id = ? AND au.rol = 'responsable'))`,
      [parseInt(req.params.id), req.user.id, req.user.id]
    );
    if (rows.length) return next();

    return forbidden(res, 'No puedes subir evidencias de esta asignación');
  } catch (err) {
    next(err);
  }
}

module.exports = {
  requireAsignacionEvidenciaAccess,
};
