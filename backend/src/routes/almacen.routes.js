/**
 * routes/almacen.routes.js
 * Almacén de material (v44, MAPA_CODIGO.md §2.10).
 *
 * Solo administradores y superadmin, por rol, y OCULTO para el resto como
 * Facturas (decisión del usuario, 2026-11-18: «solo ha de ser visible por los
 * administradores»): quien no lo es —también el gestor— recibe el mismo 404
 * que una ruta que no existe.
 */

'use strict';

const express = require('express');
const ctrl    = require('../controllers/almacen.controller');
const med     = require('../controllers/medicacion.controller');
const ropa    = require('../controllers/ropa.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { ocultarSinPermiso } = require('../middleware/roles.middleware');
const { PERMISSIONS } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(ocultarSinPermiso(PERMISSIONS.GESTIONAR_ALMACEN));

router.get('/productos', ctrl.listProductos);
router.post('/productos', ctrl.createProducto);
router.get('/productos/:id', ctrl.getProducto);
router.put('/productos/:id', ctrl.updateProducto);
router.post('/productos/:id/recuento', ctrl.recuentoProducto);
router.put('/lotes/:id', ctrl.updateLote);
router.post('/lotes/:id/recuento', ctrl.recuentoLote);
router.get('/movimientos', ctrl.listMovimientos);
router.post('/movimientos', ctrl.createMovimiento);

// Medicación de ambulancias y Enfermería (MAPA_CODIGO.md §2.13): mismo permiso
// y mismo 404 para quien no lo tiene.
router.get('/medicamentos', med.listMedicamentos);
router.post('/medicamentos', med.createMedicamento);
router.put('/medicamentos/:id', med.updateMedicamento);
router.get('/medicacion/ubicaciones', med.listUbicaciones);
router.post('/medicacion/ubicaciones', med.createUbicacion);
router.get('/medicacion/ubicaciones/:id', med.getUbicacion);
router.put('/medicacion/ubicaciones/:id', med.updateUbicacion);
router.delete('/medicacion/ubicaciones/:id', med.deleteUbicacion);
router.post('/medicacion/ubicaciones/:id/lotes', med.altaLote);
router.post('/medicacion/lotes/:id/uso', med.usoLote);
router.post('/medicacion/lotes/:id/descarte', med.descarteLote);
router.post('/medicacion/lotes/:id/recuento', med.recuentoLote);
router.post('/medicacion/lotes/:id/traslado', med.trasladoLote);
router.post('/medicacion/lotes/:id/fecha', med.fechaLote);
router.post('/medicacion/reposiciones', med.createReposicion);
router.post('/medicacion/descartes/:id/cerrar', med.cerrarDescarte);
router.delete('/medicacion/descartes/:id/cerrar', med.reabrirDescarte);
router.post('/medicacion/sembrar', med.sembrar);
router.get('/medicacion/caducidades', med.listCaducidades);
router.get('/medicacion/pendientes', med.listPendientes);
router.get('/medicacion/avisos', med.getAvisos);
router.get('/medicacion/movimientos', med.listMovimientos);

// Ropa (MAPA_CODIGO.md §2.14): mismo permiso y mismo 404
router.get('/ropa/prendas', ropa.listPrendas);
router.post('/ropa/prendas', ropa.createPrenda);
router.put('/ropa/prendas/:id', ropa.updatePrenda);
router.post('/ropa/prendas/:id/recuento', ropa.recuentoPrenda);
router.get('/ropa/movimientos', ropa.listMovimientos);
router.post('/ropa/movimientos', ropa.createMovimiento);
router.get('/ropa/empleados', ropa.listEmpleados);
router.get('/ropa/entregado', ropa.entregado);

module.exports = router;
