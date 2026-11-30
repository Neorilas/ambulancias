/**
 * routes/reposicion.routes.js
 * Reposición del material gastado en las ambulancias (v48, MAPA_CODIGO.md §2.11).
 *
 * Administradores, gestores y superadmin (petición del usuario, 2026-11-30:
 * «solo verán administradores y gestores»). Para el resto, oculta: el mismo
 * 404 que una ruta que no existe, como Facturas y Almacén.
 */

'use strict';

const express = require('express');
const ctrl    = require('../controllers/reposicion.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { ocultarSalvoRoles } = require('../middleware/roles.middleware');
const { ROLES } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(ocultarSalvoRoles(ROLES.SUPERADMIN, ROLES.ADMINISTRADOR, ROLES.GESTOR));

router.get('/', ctrl.listReposicion);
router.get('/pendientes', ctrl.pendientes);
router.post('/:id/repuesto', ctrl.marcarRepuesto);
router.delete('/:id/repuesto', ctrl.desmarcarRepuesto);

module.exports = router;
