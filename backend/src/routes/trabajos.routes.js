/**
 * routes/trabajos.routes.js
 */

'use strict';

const express = require('express');
const { fechaApiAMysql } = require('../utils/fecha.utils');
const { body, param, query: qv } = require('express-validator');
const ctrl    = require('../controllers/trabajos.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { requirePermission } = require('../middleware/roles.middleware');
const { handleValidation }         = require('../middleware/validate.middleware');
const { TRABAJO_TIPOS, PERMISSIONS } = require('../config/constants');
const { limpiarMilesKm } = require('../utils/km.utils');
const { esEnlaceGoogleMaps } = require('../utils/mapas.utils');
const { esTelefonoContacto } = require('../utils/telefono.utils');

const router = express.Router();
router.use(authenticate);

// Campos comunes de crear/editar. `vehiculos` es del formulario anterior a
// v33: el controlador lo rechaza con un «recárgala».
const validarCamposTrabajo = [
  body('descripcion').optional({ nullable: true }).isString().isLength({ max: 5000 }),
  body('ubicacion').optional({ nullable: true }).isString().isLength({ max: 255 })
    .withMessage('La ubicación no puede pasar de 255 caracteres'),
  // Vacío (o solo espacios) o null lo borra; si trae algo, solo un enlace de Google Maps (v34)
  // v65: solo el rótulo; el coordinador se enseña como «Conductor»
  body('coordinador_como_conductor').optional().isBoolean({ strict: true })
    .withMessage('coordinador_como_conductor debe ser true o false'),
  // v74: trabajo de pruebas/formación, fuera del informe
  body('formacion').optional().isBoolean({ strict: true })
    .withMessage('formacion debe ser true o false'),
  // v78: sus ambulancias se pueden iniciar y cerrar sin fotos
  body('fotos_opcionales').optional().isBoolean({ strict: true })
    .withMessage('fotos_opcionales debe ser true o false'),
  body('ubicacion_url').optional({ nullable: true })
    .custom(v => (typeof v === 'string' && v.trim() === '') || esEnlaceGoogleMaps(v))
    .withMessage('El enlace de la ubicación tiene que ser de Google Maps (el de «Compartir»)'),
  // v75: teléfono de contacto del servicio/paciente. Vacío o null lo borra
  body('telefono_contacto').optional({ nullable: true })
    .custom(v => (typeof v === 'string' && v.trim() === '') || esTelefonoContacto(v))
    .withMessage('El teléfono de contacto solo admite cifras, espacios y + ( ) . - (mínimo 6 cifras, máximo 30 caracteres)'),
  // Horas del evento (v42), dentro del trabajo. null o vacío las quita; que
  // vayan las dos y dentro de las fechas lo mira el controlador (leerEvento)
  body('evento_inicio').optional({ nullable: true, checkFalsy: true })
    .isISO8601().withMessage('Inicio del evento inválido').customSanitizer(fechaApiAMysql),
  body('evento_fin').optional({ nullable: true, checkFalsy: true })
    .isISO8601().withMessage('Fin del evento inválido').customSanitizer(fechaApiAMysql),
  body('vehiculos').optional().isArray(),
  body('usuarios').optional().isArray(),
  body('usuarios.*').optional().isInt({ min: 1 }),
];

// Las ambulancias del alta (v33): cada una es una asignación. Pueden ser
// ninguna (2026-10-10). Que no se repitan y las fechas por defecto las decide
// el controlador (`leerAmbulancias`); aquí, la forma y los tamaños, con los
// mismos topes que POST /asignaciones.
const validarAmbulanciasAlta = [
  body('asignaciones').optional().isArray({ max: 20 }),
  // Solo personal (v43): sin vehículo; el resto lo mira `leerAmbulancias`
  body('asignaciones.*.solo_personal').optional().isBoolean({ strict: true }),
  body('asignaciones.*.vehicle_id').optional({ nullable: true }).isInt({ min: 1 }),
  body('asignaciones.*.responsables').isArray({ min: 1, max: 20 })
    .withMessage('Cada ambulancia necesita al menos un responsable'),
  body('asignaciones.*.responsables.*').isInt({ min: 1 }),
  body('asignaciones.*.personal').optional().isArray({ max: 30 }),
  body('asignaciones.*.personal.*').isInt({ min: 1 }),
  body('asignaciones.*.fecha_inicio').optional({ nullable: true, checkFalsy: true })
    .isISO8601().customSanitizer(fechaApiAMysql),
  body('asignaciones.*.fecha_fin').optional({ nullable: true, checkFalsy: true })
    .isISO8601().customSanitizer(fechaApiAMysql),
  body('asignaciones.*.km_inicio').optional({ nullable: true })
    .customSanitizer(limpiarMilesKm).isInt({ min: 0 }),
  body('asignaciones.*.notas').optional({ nullable: true }).isString().isLength({ max: 1000 }),
  // Horario por días (v39): del trabajo y, si una ambulancia lleva el suyo, de
  // ella. Tope, orden y solapes los mira jornadas.service (leerHorario).
  body('horario').optional({ nullable: true }).isArray({ max: 62 }),
  body('horario.*.inicio').isISO8601().withMessage('Hora de inicio de tramo inválida'),
  body('horario.*.fin').isISO8601().withMessage('Hora de fin de tramo inválida'),
  body('asignaciones.*.horario').optional({ nullable: true }).isArray({ max: 62 }),
  body('asignaciones.*.horario.*.inicio').isISO8601().withMessage('Hora de inicio de tramo inválida'),
  body('asignaciones.*.horario.*.fin').isISO8601().withMessage('Hora de fin de tramo inválida'),
];

// Coordinadores (v35): `coordinadores: [ids]`, 1..N, todos con las mismas
// funciones. `coordinador_user_id` suelto es el formato de la PWA sin
// actualizar y sigue valiendo (el controlador lo trata, coordinadores.service).
const validarCoordinadores = [
  body('coordinadores').optional().isArray({ min: 1, max: 10 })
    .withMessage('El trabajo necesita al menos un coordinador'),
  body('coordinadores.*').isInt({ min: 1 }),
  body('coordinador_user_id').optional().isInt({ min: 1 }),
];

// GET /trabajos/mis-trabajos  (para personal operacional)
router.get('/mis-trabajos', ctrl.misTrab);

// GET /trabajos/calendario
router.get('/calendario',
  [
    qv('year').optional().isInt({ min: 2020, max: 2100 }),
    qv('month').optional().isInt({ min: 1, max: 12 }),
  ],
  handleValidation,
  ctrl.listTrabajosCalendario
);

// GET /trabajos/mi-calendario  (lo suyo, también para gestión)
router.get('/mi-calendario',
  [
    qv('year').optional().isInt({ min: 2020, max: 2100 }),
    qv('month').optional().isInt({ min: 1, max: 12 }),
  ],
  handleValidation,
  ctrl.miCalendario
);

// GET /trabajos
router.get('/', ctrl.listTrabajos);

// GET /trabajos/:id
router.get('/:id',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.getTrabajo
);

// POST /trabajos  (admin o gestor)
router.post('/',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [
    body('nombre').trim().notEmpty().withMessage('Nombre requerido').isLength({ max: 255 }),
    body('tipo').notEmpty().isIn(Object.values(TRABAJO_TIPOS)).withMessage(`tipo inválido. Valores válidos: ${Object.values(TRABAJO_TIPOS).join(', ')}`),
    body('fecha_inicio').notEmpty().isISO8601().withMessage('fecha_inicio inválida').customSanitizer(fechaApiAMysql),
    body('fecha_fin').notEmpty().isISO8601().withMessage('fecha_fin inválida').customSanitizer(fechaApiAMysql),
    // D1: cualquier usuario activo; no hace falta que vaya en una ambulancia.
    // Que venga al menos uno (en `coordinadores` o suelto) lo mira el
    // controlador: el formulario anterior a v33 manda `vehiculos` y no trae
    // coordinador, y tiene que recibir el «recárgala», no un «falta el coordinador»
    ...validarCoordinadores,
    // Previsto (v41): sin coordinador ni ambulancias, a la espera de saberlos
    body('previsto').optional().isBoolean({ strict: true }).withMessage('previsto debe ser true o false'),
    // Trabajo encadenado (v61): de qué trabajo viene, desde qué asignación y
    // la vuelta a base prevista de la ambulancia (UTC, como el resto)
    body('trabajo_padre_id').optional().isInt({ min: 1 }).withMessage('trabajo_padre_id inválido'),
    // Presupuesto de origen (v70): el controlador pide el permiso y que esté aceptado
    body('presupuesto_id').optional({ nullable: true }).isInt({ min: 1 }).withMessage('presupuesto_id inválido'),
    body('encadenar_a').optional().isInt({ min: 1 }).withMessage('encadenar_a inválido'),
    body('vuelta_base').optional().isISO8601().withMessage('vuelta_base inválida').customSanitizer(fechaApiAMysql),
    ...validarCamposTrabajo,
    ...validarAmbulanciasAlta,
  ],
  handleValidation,
  ctrl.createTrabajo
);

// PUT /trabajos/:id  (admin o gestor)
router.put('/:id',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [
    param('id').isInt({ min: 1 }),
    body('nombre').optional().trim().notEmpty().withMessage('Nombre requerido').isLength({ max: 255 }),
    body('tipo').optional().isIn(Object.values(TRABAJO_TIPOS)),
    body('fecha_inicio').optional().isISO8601().withMessage('fecha_inicio inválida').customSanitizer(fechaApiAMysql),
    body('fecha_fin').optional().isISO8601().withMessage('fecha_fin inválida').customSanitizer(fechaApiAMysql),
    // Al cambiar el fin, que las ambulancias que acababan con el trabajo se muevan con él
    body('mover_fin_ambulancias').optional().isBoolean({ strict: true }),
    // Se pueden cambiar, no quitar todos: todo trabajo nuevo tiene quien lo cierre
    ...validarCoordinadores,
    ...validarCamposTrabajo,
  ],
  handleValidation,
  ctrl.updateTrabajo
);

// DELETE /trabajos/:id  (admin o gestor)
router.delete('/:id',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.deleteTrabajo
);

// POST /trabajos/:id/cerrar — D3: lo cierra cualquiera de sus coordinadores (o gestión) con
// todas sus ambulancias finalizadas. Quién puede lo decide el controlador,
// porque depende del trabajo concreto (es SU coordinador).
router.post('/:id/cerrar',
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.cerrarTrabajo
);

// POST /trabajos/:id/volver-a-programado — deshace una activación por error
// (2026-10-16): sus ambulancias activas sin empezar vuelven a programadas.
// Solo gestión; cuándo se puede lo decide el controlador
// (motivoNoVuelveAProgramado).
router.post('/:id/volver-a-programado',
  requirePermission(PERMISSIONS.MANAGE_TRABAJOS),
  [param('id').isInt({ min: 1 })],
  handleValidation,
  ctrl.volverAProgramado
);

module.exports = router;
