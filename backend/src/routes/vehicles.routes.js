/**
 * routes/vehicles.routes.js
 */

'use strict';

const express = require('express');
const { body, param } = require('express-validator');
const ctrl    = require('../controllers/vehicles.controller');
const { authenticate, reabrirContexto } = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/roles.middleware');
const { PERMISSIONS } = require('../config/constants');
const { handleValidation }      = require('../middleware/validate.middleware');
const { subirImagen, processAndSave } = require('../middleware/upload.middleware');
const { uploadLimiter }         = require('../middleware/rateLimiter.middleware');
const { requireVehicleUploadAccess } = require('../middleware/ownership.middleware');
const { IMAGEN_TIPOS }          = require('../config/constants');
const { esMatricula, MENSAJE_FORMATO } = require('../utils/matricula.utils');
const { limpiarMilesKm } = require('../utils/km.utils');

// Tope de los km del mantenimiento: por encima, el INT UNSIGNED de MySQL daba
// un 500 en vez de un 400 (y ninguna ambulancia llega a 10 millones de km)
const KM_MAX = 9999999;

const router = express.Router();
router.use(authenticate);

// GET /vehicles
router.get('/', ctrl.listVehicles);

// GET /vehicles/tarjeta-transporte/proximas  (permiso manage_vehicles)
// Debe ir ANTES de /:id para no colisionar con la ruta con parámetro
router.get('/tarjeta-transporte/proximas',
  requirePermission(PERMISSIONS.MANAGE_VEHICLES),
  ctrl.listTarjetaTransporteProximas
);

// GET /vehicles/alertas  (permiso ver_alertas)
// Debe ir ANTES de /:id para no colisionar
router.get('/alertas',
  requirePermission(PERMISSIONS.VER_ALERTAS),
  ctrl.listAlertasVehiculos
);

// GET /vehicles/:id
router.get('/:id',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.getVehicle
);

// GET /vehicles/:id/images
router.get('/:id/images',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.getVehicleImages
);

// GET /vehicles/:id/historial  (permiso manage_vehicles)
// Historial completo de trabajos + fotos + responsables
router.get('/:id/historial',
  requirePermission(PERMISSIONS.MANAGE_VEHICLES),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.getVehicleHistorial
);

// POST /vehicles  (permiso manage_vehicles)
router.post('/',
  requirePermission(PERMISSIONS.MANAGE_VEHICLES),
  [
    body('matricula').trim().notEmpty().withMessage('Matrícula requerida')
      .isLength({ max: 20 }).withMessage('Matrícula demasiado larga')
      .custom(v => esMatricula(v)).withMessage(MENSAJE_FORMATO),
    body('alias').trim().notEmpty().withMessage('Nombre de la ambulancia requerido')
      .isLength({ max: 100 }).withMessage('Nombre demasiado largo'),
    body('kilometros_actuales').optional().customSanitizer(limpiarMilesKm).isInt({ min: 0 }).withMessage('Kilómetros inválidos'),
    body('km_proximo_mantenimiento').optional({ nullable: true, checkFalsy: true }).customSanitizer(limpiarMilesKm)
      .isInt({ min: 1, max: KM_MAX }).withMessage('Km del próximo mantenimiento inválidos'),
    body('fecha_matriculacion').optional({ nullable: true }).isISO8601().withMessage('Fecha de matriculación inválida'),
    body('fecha_itv').optional({ nullable: true }).isISO8601().withMessage('Fecha ITV inválida'),
    body('fecha_its').optional({ nullable: true }).isISO8601().withMessage('Fecha ITS inválida'),
    body('fecha_tarjeta_transporte').optional({ nullable: true }).isISO8601().withMessage('Fecha tarjeta de transporte inválida'),
    body('fecha_ultima_revision').optional({ nullable: true }).isISO8601().withMessage('Fecha inválida'),
    body('fecha_ultimo_servicio').optional({ nullable: true }).isISO8601().withMessage('Fecha inválida'),
    body('revision_material').optional().isBoolean().withMessage('Valor no válido').toBoolean(),
  ],
  handleValidation,
  ctrl.createVehicle
);

// PUT /vehicles/:id  (permiso manage_vehicles)
router.put('/:id',
  requirePermission(PERMISSIONS.MANAGE_VEHICLES),
  [
    param('id').isInt({ min: 1 }),
    body('matricula').optional().trim().notEmpty().withMessage('Matrícula requerida')
      .isLength({ max: 20 }).withMessage('Matrícula demasiado larga')
      .custom(v => esMatricula(v)).withMessage(MENSAJE_FORMATO),
    body('alias').optional().trim().notEmpty().withMessage('Nombre de la ambulancia requerido')
      .isLength({ max: 100 }).withMessage('Nombre demasiado largo'),
    body('kilometros_actuales').optional().customSanitizer(limpiarMilesKm).isInt({ min: 0 }),
    body('km_proximo_mantenimiento').optional({ nullable: true, checkFalsy: true }).customSanitizer(limpiarMilesKm)
      .isInt({ min: 1, max: KM_MAX }).withMessage('Km del próximo mantenimiento inválidos'),
    body('fecha_matriculacion').optional({ nullable: true }).isISO8601(),
    body('fecha_itv').optional({ nullable: true }).isISO8601(),
    body('fecha_its').optional({ nullable: true }).isISO8601(),
    body('fecha_tarjeta_transporte').optional({ nullable: true }).isISO8601(),
    body('fecha_ultima_revision').optional({ nullable: true }).isISO8601(),
    body('fecha_ultimo_servicio').optional({ nullable: true }).isISO8601(),
    body('revision_material').optional().isBoolean().withMessage('Valor no válido').toBoolean(),
  ],
  handleValidation,
  ctrl.updateVehicle
);

// DELETE /vehicles/:id  (permiso borrar_registros)
router.delete('/:id',
  requirePermission(PERMISSIONS.BORRAR_REGISTROS),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.deleteVehicle
);

// POST /vehicles/:id/images  - subir imagen (middleware dinámico para subdir)
// IMPORTANTE: multer antes de express-validator para que req.body esté disponible
router.post('/:id/images',
  uploadLimiter,
  subirImagen('image'),
  reabrirContexto, // refuerzo: el contexto de la petición, aunque cambie el parser (BUG-03)
  [
    param('id').isInt({ min: 1 }),
    body('tipo_imagen').notEmpty().isIn(IMAGEN_TIPOS)
      .withMessage(`tipo_imagen debe ser uno de: ${IMAGEN_TIPOS.join(', ')}`),
  ],
  handleValidation,
  // Quién puede subir fotos de este vehículo — antes de tocar disco
  requireVehicleUploadAccess,
  async (req, res, next) => {
    return processAndSave(`vehicles/${req.params.id}`)(req, res, next);
  },
  ctrl.uploadImages
);

// ── Incidencias ───────────────────────────────────────────────

// GET  /vehicles/:id/incidencias        (permiso manage_incidencias)
router.get('/:id/incidencias',
  requirePermission(PERMISSIONS.MANAGE_INCIDENCIAS),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.listIncidencias
);

// POST /vehicles/:id/incidencias        (permiso manage_incidencias)
router.post('/:id/incidencias',
  requirePermission(PERMISSIONS.MANAGE_INCIDENCIAS),
  [
    param('id').isInt({ min: 1 }),
    body('descripcion').trim().notEmpty().withMessage('Descripción requerida')
      .isLength({ max: 2000 }).withMessage('Descripción demasiado larga (máx. 2000)'),
    body('tipo').optional().isIn(['dano_exterior','dano_interior','mecanico','fluido','electrico','otro']),
    body('gravedad').optional().isIn(['leve','moderado','grave']),
  ],
  handleValidation,
  ctrl.createIncidencia
);

// PATCH /vehicles/:vehicleId/incidencias/:incId  (permiso manage_incidencias)
router.patch('/:vehicleId/incidencias/:incId',
  requirePermission(PERMISSIONS.MANAGE_INCIDENCIAS),
  [
    param('vehicleId').isInt({ min: 1 }),
    param('incId').isInt({ min: 1 }),
    body('estado').optional().isIn(['pendiente','en_revision','resuelto']),
    body('gravedad').optional().isIn(['leve','moderado','grave']),
    body('tipo').optional().isIn(['dano_exterior','dano_interior','mecanico','fluido','electrico','otro']),
    body('descripcion').optional().trim()
      .isLength({ max: 2000 }).withMessage('Descripción demasiado larga (máx. 2000)'),
    body('responsable_user_id').optional({ nullable: true }).isInt({ min: 1 }),
  ],
  handleValidation,
  ctrl.updateIncidencia
);

// POST /vehicles/:vehicleId/incidencias/:incId/comentarios
// Sin requirePermission: el técnico responsable (o quien la reportó)
// también puede aportar su comentario. La autorización va en el controlador.
router.post('/:vehicleId/incidencias/:incId/comentarios',
  [
    param('vehicleId').isInt({ min: 1 }),
    param('incId').isInt({ min: 1 }),
    body('comentario').trim().notEmpty().withMessage('Comentario requerido')
      .isLength({ max: 2000 }).withMessage('Comentario demasiado largo'),
  ],
  handleValidation,
  ctrl.addIncidenciaComentario
);

// ── Revisiones / mantenimiento ────────────────────────────────

// GET  /vehicles/:id/revisiones         (permiso manage_incidencias)
router.get('/:id/revisiones',
  requirePermission(PERMISSIONS.MANAGE_INCIDENCIAS),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.listRevisiones
);

// POST /vehicles/:id/revisiones         (permiso manage_incidencias)
router.post('/:id/revisiones',
  requirePermission(PERMISSIONS.MANAGE_INCIDENCIAS),
  [
    param('id').isInt({ min: 1 }),
    body('tipo').notEmpty().isIn(['itv','its','mantenimiento','revision_preventiva','reparacion','otro'])
      .withMessage('Tipo de revisión inválido'),
    body('fecha_revision').notEmpty().isISO8601().withMessage('Fecha de revisión requerida'),
    body('fecha_proxima').optional({ nullable: true }).isISO8601(),
    // Solo cuentan en el mantenimiento (v37); en blanco = calcularlo
    body('km').optional({ nullable: true, checkFalsy: true }).customSanitizer(limpiarMilesKm)
      .isInt({ min: 0, max: KM_MAX }).withMessage('Km de la revisión inválidos'),
    body('km_proximo').optional({ nullable: true, checkFalsy: true }).customSanitizer(limpiarMilesKm)
      .isInt({ min: 1, max: KM_MAX }).withMessage('Km del próximo mantenimiento inválidos'),
    body('resultado').optional().isIn(['aprobado','rechazado','condicionado','realizado']),
    body('descripcion').optional().trim()
      .isLength({ max: 2000 }).withMessage('Descripción demasiado larga (máx. 2000)'),
    body('coste').optional({ nullable: true }).isFloat({ min: 0 }),
    body('realizado_por').optional().trim().isLength({ max: 200 }),
  ],
  handleValidation,
  ctrl.createRevision
);

// PUT  /vehicles/:vehicleId/revisiones/:revId  (permiso manage_incidencias)
router.put('/:vehicleId/revisiones/:revId',
  requirePermission(PERMISSIONS.MANAGE_INCIDENCIAS),
  [
    param('vehicleId').isInt({ min: 1 }),
    param('revId').isInt({ min: 1 }),
    body('tipo').optional().isIn(['itv','its','mantenimiento','revision_preventiva','reparacion','otro']),
    body('fecha_revision').optional().isISO8601(),
    body('fecha_proxima').optional({ nullable: true }).isISO8601(),
    // Solo cuentan en el mantenimiento (v37); en blanco = calcularlo
    body('km').optional({ nullable: true, checkFalsy: true }).customSanitizer(limpiarMilesKm)
      .isInt({ min: 0, max: KM_MAX }).withMessage('Km de la revisión inválidos'),
    body('km_proximo').optional({ nullable: true, checkFalsy: true }).customSanitizer(limpiarMilesKm)
      .isInt({ min: 1, max: KM_MAX }).withMessage('Km del próximo mantenimiento inválidos'),
    body('resultado').optional().isIn(['aprobado','rechazado','condicionado','realizado']),
    body('coste').optional({ nullable: true }).isFloat({ min: 0 }),
    body('realizado_por').optional().trim().isLength({ max: 200 }),
  ],
  handleValidation,
  ctrl.updateRevision
);

// DELETE /vehicles/:vehicleId/revisiones/:revId  (permiso borrar_registros)
router.delete('/:vehicleId/revisiones/:revId',
  requirePermission(PERMISSIONS.BORRAR_REGISTROS),
  [
    param('vehicleId').isInt({ min: 1 }),
    param('revId').isInt({ min: 1 }),
  ],
  handleValidation,
  ctrl.deleteRevision
);

module.exports = router;
