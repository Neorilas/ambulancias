/**
 * routes/asignaciones.routes.js
 * Asignaciones libres de vehículo (independientes de trabajos)
 */

'use strict';

const express = require('express');
const { fechaApiAMysql } = require('../utils/fecha.utils');
const { body, param } = require('express-validator');
const ctrl = require('../controllers/asignaciones.controller');
const gasto = require('../controllers/gastoServicio.controller');
const { authenticate, reabrirContexto } = require('../middleware/auth.middleware');
const { requirePermission }     = require('../middleware/roles.middleware');
const { handleValidation }      = require('../middleware/validate.middleware');
const { subirImagen, processAndSave } = require('../middleware/upload.middleware');
const { uploadLimiter }         = require('../middleware/rateLimiter.middleware');
const { requireAsignacionEvidenciaAccess } = require('../middleware/ownership.middleware');
const { IMAGEN_TIPOS, PERMISSIONS, KM_MAXIMO } = require('../config/constants');
const { limpiarMilesKm } = require('../utils/km.utils');

const router = express.Router();
router.use(authenticate);

// GET /asignaciones  (todos autenticados; admin/gestor ven todas, operacionales solo las suyas)
router.get('/', ctrl.listAsignaciones);

// GET /asignaciones/alarmas  (admin/gestor) — la alarma sonora de «sin iniciar».
// Antes de `/:id`, o Express la tomaría por un id y la rechazaría el validador.
router.get('/alarmas',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  ctrl.listAlarmas
);

// GET /asignaciones/revision-material/productos  (cualquier sesión) — la lista
// de equipos que se marcan en la revisión de material (v50). Antes de `/:id`.
router.get('/revision-material/productos', ctrl.productosRevision);

// GET /asignaciones/:id
router.get('/:id',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.getAsignacion
);

// POST /asignaciones  (admin/gestor)
router.post('/',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [
    // Solo personal (v43): sin vehículo. Que no lo traiga, y que vaya en un
    // trabajo, lo mira el controlador.
    body('solo_personal').optional().isBoolean({ strict: true }),
    body('vehicle_id').if((_v, { req }) => req.body.solo_personal !== true)
      .notEmpty().isInt({ min: 1 }).withMessage('vehicle_id requerido'),
    // La ambulancia dentro de su trabajo (v33). Sigue siendo opcional, pero
    // ninguna pantalla ofrece ya el alta suelta; exigirlo es una decisión aparte.
    body('trabajo_id').optional({ nullable: true }).isInt({ min: 1 }),
    // Miembros: `responsables` (1..N) y `personal` (0..N). `user_id` suelto es
    // el formato del frontend anterior y se sigue aceptando como un único
    // responsable. Que haya al menos uno y que nadie se repita lo decide el
    // controlador (leerMiembros), que es quien conoce los dos formatos.
    body('user_id').optional().isInt({ min: 1 }),
    body('responsables').optional().isArray({ min: 1, max: 20 }),
    body('responsables.*').isInt({ min: 1 }),
    body('personal').optional().isArray({ max: 30 }),
    body('personal.*').isInt({ min: 1 }),
    body('fecha_inicio').notEmpty().isISO8601().withMessage('fecha_inicio inválida').customSanitizer(fechaApiAMysql),
    body('fecha_fin').notEmpty().isISO8601().withMessage('fecha_fin inválida').customSanitizer(fechaApiAMysql),
    body('km_inicio').optional({ nullable: true }).customSanitizer(limpiarMilesKm).isInt({ min: 0 }),
    body('notas').optional({ nullable: true }).isString().isLength({ max: 1000 }),
    // Horario propio por días (v39); sin él, sigue al del trabajo
    body('horario').optional({ nullable: true }).isArray({ max: 62 }),
    body('horario.*.inicio').isISO8601().withMessage('Hora de inicio de tramo inválida'),
    body('horario.*.fin').isISO8601().withMessage('Hora de fin de tramo inválida'),
  ],
  handleValidation,
  ctrl.createAsignacion
);

// PUT /asignaciones/:id  (admin/gestor)
router.put('/:id',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [
    param('id').isInt({ min: 1 }),
    body('vehicle_id').optional().isInt({ min: 1 }),
    body('solo_personal').optional().isBoolean({ strict: true }),
    // null llega al controlador a propósito: sacarla de su trabajo da 400 allí
    body('trabajo_id').optional({ nullable: true }).isInt({ min: 1 }),
    body('user_id').optional().isInt({ min: 1 }),
    body('responsables').optional().isArray({ min: 1, max: 20 }),
    body('responsables.*').isInt({ min: 1 }),
    body('personal').optional().isArray({ max: 30 }),
    body('personal.*').isInt({ min: 1 }),
    body('fecha_inicio').optional().isISO8601().customSanitizer(fechaApiAMysql),
    body('fecha_fin').optional().isISO8601().customSanitizer(fechaApiAMysql),
    body('km_inicio').optional({ nullable: true }).customSanitizer(limpiarMilesKm).isInt({ min: 0 }),
    body('notas').optional({ nullable: true }).isString().isLength({ max: 1000 }),
    body('estado').optional().isIn(['programada', 'activa', 'cancelada']),
    // Horario propio por días (v39); sin él, sigue al del trabajo
    body('horario').optional({ nullable: true }).isArray({ max: 62 }),
    body('horario.*.inicio').isISO8601().withMessage('Hora de inicio de tramo inválida'),
    body('horario.*.fin').isISO8601().withMessage('Hora de fin de tramo inválida'),
    body('horario_propio').optional().isBoolean().toBoolean(),
  ],
  handleValidation,
  ctrl.updateAsignacion
);

// DELETE /asignaciones/:id  (admin/gestor)
router.delete('/:id',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.deleteAsignacion
);

// POST /asignaciones/:id/activar  (responsables o admin/gestor; el personal no)
router.post('/:id/activar',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.activarAsignacion
);

// POST /asignaciones/:id/llegada  (responsables o admin/gestor; el personal no)
router.post('/:id/llegada',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.registrarLlegada
);

// POST /asignaciones/:id/omitir-fotos-inicio  (con el permiso, o en un trabajo
// con fotos opcionales: lo decide el controlador) — «Continuar sin fotos»
router.post('/:id/omitir-fotos-inicio',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.omitirFotosInicio
);

// POST /asignaciones/:id/revision-material  (responsables o admin/gestor) —
// revisión de material de INICIO (v50); la de fin va en el cuerpo de /finalizar.
router.post('/:id/revision-material',
  [
    param('id').isInt({ min: 1 }),
    body('items').isArray({ min: 1, max: 50 }),
    body('items.*.producto_id').isInt({ min: 1 }),
    body('items.*.presente').isBoolean({ strict: true }),
    body('nota').optional({ nullable: true }).isString().isLength({ max: 2000 }),
  ],
  handleValidation,
  ctrl.registrarRevisionInicio
);

// POST /asignaciones/:id/fin-servicio  (responsables o admin/gestor; el personal no)
router.post('/:id/fin-servicio',
  [
    param('id').isInt({ min: 1 }),
    // Obligatorio solo si termina antes de fecha_fin: lo decide el controlador.
    body('motivo_fin').optional({ nullable: true }).isString().isLength({ max: 2000 }),
  ],
  handleValidation,
  ctrl.registrarFinServicio
);

// POST /asignaciones/:id/jornadas/:jornadaId/inicio y /fin  (jornadas por día,
// v39; responsables o admin/gestor, el personal no: lo decide el controlador)
router.post('/:id/jornadas/:jornadaId/inicio',
  [param('id').isInt({ min: 1 }), param('jornadaId').isInt({ min: 1 })],
  handleValidation,
  ctrl.iniciarJornada
);
router.post('/:id/jornadas/:jornadaId/fin',
  [
    param('id').isInt({ min: 1 }),
    param('jornadaId').isInt({ min: 1 }),
    // Obligatorio solo si termina más de 30 min antes: lo decide el controlador
    body('motivo_fin').optional({ nullable: true }).isString().isLength({ max: 2000 }),
  ],
  handleValidation,
  ctrl.finalizarJornada
);

// POST /asignaciones/:id/finalizar
router.post('/:id/finalizar',
  [
    param('id').isInt({ min: 1 }),
    body('km_fin').optional({ nullable: true }).customSanitizer(limpiarMilesKm).isInt({ min: 0, max: KM_MAXIMO })
      .withMessage('Los km finales no son válidos'),
    // «Sí, los km son correctos» ante un salto grande (utils/km.utils)
    body('km_confirmado').optional({ nullable: true }).isBoolean({ strict: true }),
    // Solo si se finaliza antes de fecha_fin sin haber pulsado «Fin evento/servicio».
    body('motivo_fin').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    // Aquí solo se acota el tamaño: que sea obligatorio lo decide el
    // controlador, para poder devolver el mensaje que explica qué escribir
    // cuando no se ha gastado material.
    body('material_usado').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    // Productos del almacén gastados (v45): el detalle lo valida el
    // controlador (materialGastado.normalizarItems).
    body('material_items').optional({ nullable: true }).isArray({ max: 50 }),
    // Revisión de material de fin (v50): el controlador la exige y valida
    // contra la lista activa; aquí solo la forma.
    body('revision_material').optional({ nullable: true }).isObject(),
    body('revision_material.items').optional({ nullable: true }).isArray({ max: 50 }),
    body('revision_material.items.*.producto_id').optional().isInt({ min: 1 }),
    body('revision_material.items.*.presente').optional().isBoolean({ strict: true }),
    body('revision_material.nota').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    // Comprobaciones al dejar la ambulancia (v62): las exige y valida el
    // controlador (comprobacionesFin.service); aquí solo la forma.
    body('comprobaciones_fin').optional({ nullable: true }).isObject(),
    // Gasto por tandas (v67): «He revisado el material y la medicación
    // apuntados». Obligatorio si hay tandas: lo decide el controlador.
    body('gasto_revisado').optional({ nullable: true }).isBoolean({ strict: true }),
    // Cerrar sin las fotos de fin (v77): quién puede, en el controlador
    body('omitir_fotos_fin').optional({ nullable: true }).isBoolean({ strict: true }),
  ],
  handleValidation,
  ctrl.finalizarAsignacion
);

// Material y medicación gastados durante el servicio, por tandas (v67,
// MAPA_CODIGO.md §2.10). Quién puede, en el controlador (gastoServicio):
// apuntar/corregir, cualquiera de la ambulancia y gestión; ver, además, el
// coordinador. El detalle del cuerpo lo valida gastoServicio.normalizarTanda.
router.get('/:id/gasto',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  gasto.getGasto
);
router.get('/:id/medicacion-disponible',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  gasto.getMedicacionDisponible
);
router.post('/:id/gasto',
  [
    param('id').isInt({ min: 1 }),
    body('material').optional({ nullable: true }).isString().isLength({ max: 2000 }),
    body('medicacion').optional({ nullable: true }).isArray({ max: 30 }),
    body('caducidades_revisadas').optional({ nullable: true }).isBoolean({ strict: true }),
    body('cliente_id').optional({ nullable: true }).isUUID(),
    body('apuntado_at').optional({ nullable: true }).isISO8601(),
    body('momento').optional().isIn(['servicio', 'cierre']),
  ],
  handleValidation,
  gasto.postTanda
);
router.put('/:id/gasto/tandas/:tandaId',
  [
    param('id').isInt({ min: 1 }),
    param('tandaId').isInt({ min: 1 }),
    body('material').isString().isLength({ max: 2000 }),
  ],
  handleValidation,
  gasto.putTanda
);
router.delete('/:id/gasto/medicacion/:lineaId',
  [param('id').isInt({ min: 1 }), param('lineaId').isInt({ min: 1 })],
  handleValidation,
  gasto.deleteLineaMedicacion
);
// Línea de material de un botiquín (v68): igual que la de medicación
router.delete('/:id/gasto/botiquin/:lineaId',
  [param('id').isInt({ min: 1 }), param('lineaId').isInt({ min: 1 })],
  handleValidation,
  gasto.deleteLineaBotiquin
);

// POST /asignaciones/:id/incidencias
// Un responsable puede registrar incidencias en su propia asignación (el
// personal acompañante no);
// admin/gestor (MANAGE_INCIDENCIAS) en cualquiera. La autorización se
// resuelve en el controlador.
router.post('/:id/incidencias',
  [
    param('id').isInt({ min: 1 }),
    body('descripcion').trim().notEmpty().withMessage('Descripción requerida')
      .isLength({ max: 2000 }).withMessage('Descripción demasiado larga (máx. 2000)'),
    body('tipo').optional().isIn(['dano_exterior','dano_interior','mecanico','fluido','electrico','otro']),
    body('gravedad').optional().isIn(['leve','moderado','grave']),
    body('responsable_user_id').optional({ nullable: true }).isInt({ min: 1 }),
  ],
  handleValidation,
  ctrl.crearIncidenciaDesdeAsignacion
);

// POST /asignaciones/:id/evidencias  (multer → processAndSave → controller)
router.post('/:id/evidencias',
  uploadLimiter,
  subirImagen('image'),
  reabrirContexto, // refuerzo: el contexto de la petición, aunque cambie el parser (BUG-03)
  [
    param('id').isInt({ min: 1 }),
    body('tipo_imagen').notEmpty().isIn(IMAGEN_TIPOS)
      .withMessage(`tipo_imagen debe ser: ${IMAGEN_TIPOS.join(', ')}`),
    body('momento').optional().isIn(['inicio', 'fin', 'general'])
      .withMessage('momento debe ser "inicio", "fin" o "general"'),
  ],
  handleValidation,
  // Antes de guardar la imagen: un rechazado no deja la foto huérfana en disco
  requireAsignacionEvidenciaAccess,
  async (req, res, next) => {
    return processAndSave(`asignaciones/${req.params.id}`)(req, res, next);
  },
  ctrl.uploadEvidencia
);

module.exports = router;
