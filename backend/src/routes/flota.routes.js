/**
 * routes/flota.routes.js
 * Mapa de la flota (posiciones de Cartrack).
 *
 * **Superadmin y administradores, por rol.** Gestores y personal de campo, no.
 * (Hasta el 2026-12-06 el acceso de los administradores dependía del flag
 * `menu_flota`; se retiró porque llevaba meses encendido.)
 *
 * No es el criterio del resto de pantallas de flota (`/vehicles` lo ven admin
 * y gestor sin más) y es a propósito: esto enseña dónde está cada vehículo en
 * tiempo casi real, y por tanto dónde está la persona que lo lleva.
 *
 * Ojo: el rol se comprueba AQUÍ, no solo en el frontend. `ProtectedRoute`
 * oculta la pantalla, pero ocultar un menú no impide llamar al endpoint a
 * mano — el control de acceso de verdad es este.
 */

'use strict';

const express = require('express');
const ctrl    = require('../controllers/flota.controller');
const { authenticate }    = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/roles.middleware');
const { PERMISSIONS }     = require('../config/constants');
const { param }           = require('express-validator');
const { handleValidation } = require('../middleware/validate.middleware');

const router = express.Router();

router.use(authenticate);
// Solo por permiso (`ver_mapa_flota`: administrador; el superadmin por código).
router.use(requirePermission(PERMISSIONS.VER_MAPA_FLOTA));

// GET /flota/ubicaciones
router.get('/ubicaciones', ctrl.getUbicaciones);

// GET /flota/recorrido/:asignacionId — la ruta de un servicio (Cartrack).
// Mismo acceso que el mapa: es el mismo dato, mirado hacia atrás.
router.get('/recorrido/:asignacionId', param('asignacionId').isInt({ min: 1 }), handleValidation, ctrl.getRecorrido);

module.exports = router;
