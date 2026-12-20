/**
 * routes/postulantes.routes.js
 * Los CV del buzón de RRHH (docs/MAPA_CODIGO.md §2.16).
 *
 * Solo quien tiene `ver_postulantes` (administrador; superadmin por código), y
 * OCULTO para el resto: el mismo 404 que una ruta que no existe, no un 403
 * que confirme que está aquí (ocultarSinPermiso). Tampoco se lista en
 * `GET /api/`. Las rutas fijas van ANTES de `/:id`.
 */

'use strict';

const express = require('express');
const { body, query: q, param } = require('express-validator');
const ctrl    = require('../controllers/postulantes.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { ocultarSinPermiso } = require('../middleware/roles.middleware');
const { handleValidation } = require('../middleware/validate.middleware');
const { PERMISSIONS, POSTULANTE_ESTADOS, POSTULANTE_PERFILES } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(ocultarSinPermiso(PERMISSIONS.VER_POSTULANTES));

const id = param('id').isInt({ min: 1 }).withMessage('Postulante no válido');

router.get('/buzon', ctrl.getBuzon);
router.post('/buzon/revisar', ctrl.revisarBuzon);
router.get('/', [
  q('q').optional().isString().isLength({ max: 100 }).withMessage('Búsqueda demasiado larga'),
  q('estado').optional().isIn([...POSTULANTE_ESTADOS, 'anonimizado']).withMessage('Estado no válido'),
  q('perfil').optional().isIn([...POSTULANTE_PERFILES, 'sin']).withMessage('Perfil no válido'),
  q('page').optional().isInt({ min: 1 }).withMessage('Página no válida'),
  handleValidation,
], ctrl.listPostulantes);
router.get('/correcciones', [
  q('revisada').optional().isIn(['0', '1']).withMessage('Filtro no válido'),
  q('page').optional().isInt({ min: 1 }).withMessage('Página no válida'),
  handleValidation,
], ctrl.listCorrecciones);
router.patch('/correcciones/:id', [
  param('id').isInt({ min: 1 }).withMessage('Corrección no válida'),
  body('revisada').isBoolean().withMessage('Indica si está revisada'),
  handleValidation,
], ctrl.updateCorreccion);
router.get('/:id/adjuntos/:adjuntoId/descarga', [
  id, param('adjuntoId').isInt({ min: 1 }).withMessage('Adjunto no válido'),
  q('vista').optional().isBoolean().withMessage('Parámetro no válido'),
  handleValidation,
], ctrl.downloadAdjunto);
router.post('/:id/correcciones', [
  id,
  body('campo').isIn(['nombre', 'email', 'telefono', 'perfil', 'carnet', 'otro']).withMessage('Campo no válido'),
  body('valor_correcto').optional({ nullable: true }).isString().isLength({ max: 255 }).withMessage('Valor correcto demasiado largo'),
  body('motivo').isString().trim().isLength({ min: 1, max: 1000 }).withMessage('Explica por qué está mal (máx. 1000 caracteres)'),
  handleValidation,
], ctrl.createCorreccion);
router.post('/:id/reextraer', [id, handleValidation], ctrl.reextraerPostulante);
router.post('/:id/anonimizar', [id, handleValidation], ctrl.anonimizarPostulante);
router.get('/:id', [id, handleValidation], ctrl.getPostulante);
router.patch('/:id', [
  id,
  body('estado').optional().isIn(POSTULANTE_ESTADOS).withMessage('Estado no válido'),
  body('notas').optional({ nullable: true }).isString().isLength({ max: 5000 }).withMessage('Notas demasiado largas'),
  body('nombre').optional().isString().trim().isLength({ min: 1, max: 150 }).withMessage('Nombre no válido'),
  body('email').optional({ values: 'falsy' }).isEmail().isLength({ max: 190 }).withMessage('Email no válido'),
  body('telefono').optional({ nullable: true }).isString().isLength({ max: 30 }).withMessage('Teléfono demasiado largo'),
  handleValidation,
], ctrl.updatePostulante);

module.exports = router;
