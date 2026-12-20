/**
 * routes/botiquines.routes.js
 * Botiquines (v68, MAPA_CODIGO.md §2.15).
 *
 * Administradores y gestores (permiso `gestionar_botiquines`). Para el resto,
 * oculta: el mismo 404 que una ruta que no existe, como Reposición y Almacén.
 */

'use strict';

const express = require('express');
const ctrl    = require('../controllers/botiquines.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { ocultarSinPermiso } = require('../middleware/roles.middleware');
const { PERMISSIONS } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(ocultarSinPermiso(PERMISSIONS.GESTIONAR_BOTIQUINES));

router.get('/', ctrl.listBotiquines);
router.post('/', ctrl.createBotiquin);
// Las rutas fijas, antes que /:id
router.get('/almacen', ctrl.listAlmacen);
router.get('/para-asignacion/:asignacionId', ctrl.paraAsignacion);
router.post('/asignaciones/:asignacionId', ctrl.asignar);
router.delete('/asignaciones/:asignacionId/:botiquinId', ctrl.quitar);
router.get('/:id', ctrl.getBotiquin);
router.put('/:id', ctrl.updateBotiquin);
router.get('/:id/movimientos', ctrl.listMovimientos);
router.post('/:id/carga', ctrl.cargar);
router.post('/:id/devolucion', ctrl.devolver);
router.post('/:id/descarte', ctrl.descartar);
router.post('/:id/recuento', ctrl.recontar);

module.exports = router;
