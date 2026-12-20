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
const { ocultarSinPermiso } = require('../middleware/roles.middleware');
const { PERMISSIONS } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(ocultarSinPermiso(PERMISSIONS.REPONER_MATERIAL));

router.get('/', ctrl.listReposicion);
router.get('/pendientes', ctrl.pendientes);
// Faltas de la revisión (v51): antes que /:id/repuesto
router.get('/faltas', ctrl.listFaltas);
router.post('/faltas/:id/repuesto', ctrl.marcarFaltaRepuesta);
router.post('/faltas/:id/descartado', ctrl.descartarFalta);
router.delete('/faltas/:id/repuesto', ctrl.desmarcarFaltaRepuesta);
// Gasto de los botiquines (v68): antes que /:id/repuesto
router.get('/botiquines', ctrl.listBotiquines);
router.post('/botiquines/:id/repuesto', ctrl.marcarBotiquinRepuesto);
router.post('/botiquines/:id/descartado', ctrl.descartarBotiquin);
router.delete('/botiquines/:id/repuesto', ctrl.desmarcarBotiquinRepuesto);
router.post('/:id/repuesto', ctrl.marcarRepuesto);
router.post('/:id/descartado', ctrl.descartar);
router.delete('/:id/repuesto', ctrl.desmarcarRepuesto);

module.exports = router;
