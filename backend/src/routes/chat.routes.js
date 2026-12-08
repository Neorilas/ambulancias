/**
 * routes/chat.routes.js
 * Chat de los trabajos y con Administración (MAPA_CODIGO.md, Chat).
 *
 * Todas con sesión y con el flag `menu_chat` encendido (interruptor real: el
 * superadmin lo salta). El acceso por conversación lo decide el servicio y,
 * sin acceso, responde 404. Iniciar un chat con un empleado y la difusión,
 * solo Administración.
 */

'use strict';

const express = require('express');
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/chat.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { requireFeature } = require('../middleware/features.middleware');
const { requirePermission } = require('../middleware/roles.middleware');
const { handleValidation } = require('../middleware/validate.middleware');
const { chatLimiter } = require('../middleware/rateLimiter.middleware');
const { PERMISSIONS, CHAT_TEXTO_MAX } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(requireFeature('menu_chat'));

const id = (nombre) => param(nombre).isInt({ min: 1 }).toInt();
const texto = body('texto').isString().isLength({ min: 1, max: CHAT_TEXTO_MAX * 2 });

router.get('/conversaciones',
  [query('vista').optional().isIn(['administracion', 'trabajos', 'archivados'])],
  handleValidation, ctrl.listarConversaciones);
router.get('/no-leidos', ctrl.noLeidos);

router.post('/trabajos/:trabajoId/conversacion', [id('trabajoId')], handleValidation, ctrl.abrirTrabajo);
router.post('/administracion/conversacion', ctrl.abrirAdministracion);
router.post('/administracion/:userId/conversacion',
  requirePermission(PERMISSIONS.CHAT_ADMINISTRACION), [id('userId')], handleValidation, ctrl.abrirAdministracion);

router.get('/conversaciones/:id/mensajes',
  [id('id'), query('antes').optional().isInt({ min: 1 }), query('despues').optional().isInt({ min: 0 })],
  handleValidation, ctrl.mensajes);
router.get('/conversaciones/:id/participantes', [id('id')], handleValidation, ctrl.participantes);
router.post('/conversaciones/:id/mensajes', chatLimiter, [id('id'), texto], handleValidation, ctrl.enviar);
router.post('/conversaciones/:id/leido',
  [id('id'), body('hasta_id').optional().isInt({ min: 0 })], handleValidation, ctrl.leido);

router.post('/difusiones', requirePermission(PERMISSIONS.CHAT_ADMINISTRACION), chatLimiter, [texto],
  handleValidation, ctrl.difundir);

// Preferencia «avisos de todos los chats» (Administración, v63)
router.get('/preferencias', ctrl.verPreferencias);
router.put('/preferencias', requirePermission(PERMISSIONS.CHAT_ADMINISTRACION),
  [body('avisos_todos').isBoolean().toBoolean()], handleValidation, ctrl.cambiarPreferencias);

module.exports = router;
