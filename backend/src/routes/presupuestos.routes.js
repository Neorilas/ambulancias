/**
 * routes/presupuestos.routes.js
 * Presupuestos, clientes, numeración y ajustes (v69, MAPA_CODIGO.md §2.17).
 *
 * Solo quien tiene `gestionar_presupuestos` (administrador; superadmin por
 * código), y OCULTA para el resto como Facturas: el mismo 404 que una ruta que
 * no existe (ocultarSinPermiso), también para el gestor.
 *
 * Las rutas fijas (/ajustes, /contadores, /clientes) van ANTES de /:id.
 */

'use strict';

const express = require('express');
const { body, param } = require('express-validator');
const ctrl    = require('../controllers/presupuestos.controller');
const { authenticate } = require('../middleware/auth.middleware');
const { ocultarSinPermiso } = require('../middleware/roles.middleware');
const { handleValidation } = require('../middleware/validate.middleware');
const { PERMISSIONS, PRESUPUESTO_ESTADOS, PRESUPUESTO_MAX_LINEAS, PRESUPUESTO_LOGOS, TIPOS_DOCUMENTO_CLIENTE } = require('../config/constants');

const router = express.Router();

router.use(authenticate);
router.use(ocultarSinPermiso(PERMISSIONS.GESTIONAR_PRESUPUESTOS));

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
// Date.parse desborda (2026-02-31 → 3 de marzo): se compara el día que vuelve
const esFecha = (v) => {
  if (!FECHA.test(String(v))) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === String(v);
};
const opcionalTexto = (campo, max) =>
  body(campo).optional({ nullable: true }).isString().isLength({ max }).withMessage(`${campo}: máximo ${max} caracteres`);
// Importe con 2 decimales como mucho (el JSON lo manda como número)
const dosDecimales = (v) => Math.abs(Number(v) * 100 - Math.round(Number(v) * 100)) < 1e-6;

// La ficha del cliente (PUT /clientes/:id): mismos límites que la copia del presupuesto
const validarFichaCliente = [
  body('tipo_documento').isIn(TIPOS_DOCUMENTO_CLIENTE).withMessage('Tipo de documento no válido'),
  body('documento').isString().trim().notEmpty().isLength({ max: 40 }).withMessage('Falta el documento'),
  body('documento_extranjero').optional().isBoolean({ strict: true }).withMessage('documento_extranjero debe ser true o false'),
  body('razon_social').isString().trim().notEmpty().isLength({ max: 200 }).withMessage('Falta la razón social (máximo 200 caracteres)'),
  opcionalTexto('direccion', 300),
  opcionalTexto('web', 150),
  opcionalTexto('contacto', 150),
  opcionalTexto('cargo', 150),
  body('email').optional({ nullable: true, checkFalsy: true }).isEmail().isLength({ max: 150 }).withMessage('El correo no es válido'),
  opcionalTexto('telefono', 40),
  opcionalTexto('notas', 500),
];

const validarCliente = [
  body('cliente_tipo_documento').isIn(TIPOS_DOCUMENTO_CLIENTE).withMessage('Tipo de documento no válido'),
  body('cliente_documento').isString().trim().notEmpty().isLength({ max: 40 }).withMessage('Falta el documento'),
  body('cliente_documento_extranjero').optional().isBoolean({ strict: true }).withMessage('cliente_documento_extranjero debe ser true o false'),
  body('cliente_nombre').isString().trim().notEmpty().isLength({ max: 200 }).withMessage('Falta el nombre del cliente (máximo 200 caracteres)'),
  opcionalTexto('cliente_direccion', 300),
  opcionalTexto('cliente_contacto', 150),
  opcionalTexto('cliente_cargo', 150),
  body('cliente_email').optional({ nullable: true, checkFalsy: true }).isEmail().isLength({ max: 150 }).withMessage('El correo no es válido'),
  opcionalTexto('cliente_telefono', 40),
  opcionalTexto('cliente_web', 150),
];

const validarPresupuesto = [
  ...validarCliente,
  body('fecha').custom(esFecha).withMessage('fecha inválida (AAAA-MM-DD)'),
  body('validez_dias').optional().isInt({ min: 1, max: 365 }).withMessage('La validez es de 1 a 365 días'),
  body('servicio_fecha').optional({ nullable: true }).custom(esFecha).withMessage('servicio_fecha inválida'),
  body('servicio_fecha_fin').optional({ nullable: true }).custom(esFecha).withMessage('servicio_fecha_fin inválida')
    .custom((v, { req }) => !v || !req.body.servicio_fecha || v >= req.body.servicio_fecha)
    .withMessage('El fin del servicio no puede ser anterior al inicio'),
  opcionalTexto('servicio', 200),
  opcionalTexto('lugar', 200),
  opcionalTexto('servicio_horario', 60),
  opcionalTexto('descripcion', 5000),
  body('lineas').isArray({ min: 1, max: PRESUPUESTO_MAX_LINEAS })
    .withMessage(`Entre 1 y ${PRESUPUESTO_MAX_LINEAS} conceptos`),
  body('lineas.*.concepto').isString().trim().isLength({ min: 1, max: 200 }).withMessage('Cada concepto necesita nombre (hasta 200 caracteres)'),
  body('lineas.*.detalle').optional({ nullable: true }).isString().isLength({ max: 2000 }).withMessage('El detalle admite hasta 2000 caracteres'),
  body('lineas.*.unidades').optional({ nullable: true }).isFloat({ min: 0, max: 99999 }).withMessage('Unidades: de 0 a 99999'),
  body('lineas.*.horas').optional({ nullable: true }).isFloat({ min: 0, max: 99999 }).withMessage('Horas: de 0 a 99999'),
  body('lineas.*.importe').isFloat({ min: -9999999.99, max: 9999999.99 }).custom(dosDecimales)
    .withMessage('Importe no válido (hasta 9.999.999,99 y 2 decimales)'),
  body('iva_porcentaje').optional({ nullable: true }).isFloat({ min: 0, max: 100 }).withMessage('El IVA es de 0 a 100'),
  body('condiciones').optional().isArray({ max: 20 }).withMessage('Hasta 20 condiciones'),
  body('condiciones.*.titulo').optional({ nullable: true }).isString().isLength({ max: 60 }).withMessage('El título admite hasta 60 caracteres'),
  body('condiciones.*.texto').isString().trim().isLength({ min: 1, max: 500 }).withMessage('Cada condición necesita texto (hasta 500 caracteres)'),
  opcionalTexto('pago_cuando', 200),
  body('logo').optional({ nullable: true }).isIn(PRESUPUESTO_LOGOS).withMessage('Logo no válido'),
];

const validarId = [param('id').isInt({ min: 1 })];

// Ajustes de la empresa y numeración
router.get('/ajustes', ctrl.getAjustes);
router.put('/ajustes', ctrl.putAjustes);
router.get('/contadores', ctrl.getContadores);
router.put('/contadores/:anio', ctrl.putContador);

// Clientes (una ficha por documento)
router.get('/clientes', ctrl.listClientes);
router.get('/clientes/documento/:doc', ctrl.clientePorDocumento);
router.get('/clientes/:id', ctrl.getCliente);
router.put('/clientes/:id', validarFichaCliente, handleValidation, ctrl.updateCliente);

router.get('/', ctrl.list);
router.post('/', validarPresupuesto, handleValidation, ctrl.create);
router.get('/:id', validarId, handleValidation, ctrl.get);
router.put('/:id', validarId, validarPresupuesto, handleValidation, ctrl.update);
router.delete('/:id', validarId, handleValidation, ctrl.remove);
router.post('/:id/estado',
  validarId,
  body('estado').isIn(PRESUPUESTO_ESTADOS).withMessage('Estado no válido'),
  handleValidation, ctrl.cambiarEstado);
router.post('/:id/duplicar', validarId, handleValidation, ctrl.duplicar);
// Trabajos del presupuesto (v70)
router.post('/:id/trabajos/:trabajoId', validarId, param('trabajoId').isInt({ min: 1 }), handleValidation, ctrl.vincularTrabajo);
router.delete('/:id/trabajos/:trabajoId', validarId, param('trabajoId').isInt({ min: 1 }), handleValidation, ctrl.desvincularTrabajo);

module.exports = router;
