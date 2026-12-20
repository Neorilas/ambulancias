/**
 * routes/index.js
 * Agregador de rutas de la API
 */

'use strict';

const express        = require('express');
const { apiLimiter, cspReportLimiter, erroresClienteLimiter } = require('../middleware/rateLimiter.middleware');
const { recibirInforme } = require('../controllers/csp.controller');
const { recibirErrores } = require('../controllers/erroresCliente.controller');
const { authenticate }   = require('../middleware/auth.middleware');
const { auditarAccesosDenegados } = require('../middleware/auditoria403.middleware');
const { exigirVersionMinima } = require('../middleware/versionApp.middleware');

const authRoutes     = require('./auth.routes');
const usersRoutes    = require('./users.routes');
const vehiclesRoutes = require('./vehicles.routes');
const trabajosRoutes     = require('./trabajos.routes');
const asignacionesRoutes = require('./asignaciones.routes');
const adminRoutes        = require('./admin.routes');
const featuresRoutes     = require('./features.routes');
const pushRoutes         = require('./push.routes');
const flotaRoutes        = require('./flota.routes');
const informesRoutes     = require('./informes.routes');
const facturasRoutes     = require('./facturas.routes');
const postulantesRoutes  = require('./postulantes.routes');
const almacenRoutes      = require('./almacen.routes');
const reposicionRoutes   = require('./reposicion.routes');
const botiquinesRoutes   = require('./botiquines.routes');
const chatRoutes         = require('./chat.routes');
const presupuestosRoutes = require('./presupuestos.routes');

const router = express.Router();

// Informes de la CSP del frontend. ANTES de apiLimiter y con cupo propio: los
// manda el navegador sin token y no deben gastar el cupo anónimo de la IP
// (ver cspReportLimiter). El cuerpo llega como application/csp-report o
// application/reports+json, que el express.json global no parsea.
router.post('/csp-report',
  cspReportLimiter,
  express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '16kb' }),
  recibirInforme
);

// Aplicar rate limit global a toda la API
router.use(apiLimiter);

// Versión mínima de la app (APP_VERSION_MINIMA; vacía = no exige nada). Por
// debajo, 426 APP_DESACTUALIZADA. Tras el limitador, para que no sea una
// puerta sin cupo; /csp-report ya ha salido arriba y /errores-cliente y
// /auth/logout están exentos (versionApp.middleware.js).
router.use(exigirVersionMinima);

// Todo 403 a un usuario autenticado queda en la auditoría (access_denied)
router.use(auditarAccesosDenegados);

// Errores que ve la app y no llegan a Express (red, timeout, 502, JS) →
// error_logs con origen 'cliente'. Con sesión y cupo propio por usuario.
// Tope de cuerpo propio: 20 errores × ~6 KB. No vale un express.json aquí
// porque el global de server.js (10 MB) ya ha parseado el cuerpo. Se mide el
// cuerpo ya parseado y no la cabecera content-length: con
// Transfer-Encoding: chunked no hay cabecera y el tope no saltaba.
const ERRORES_CLIENTE_MAX_BYTES = 256 * 1024;
function topeErroresCliente(req, res, next) {
  const bytes = Buffer.byteLength(JSON.stringify(req.body ?? null));
  return bytes > ERRORES_CLIENTE_MAX_BYTES
    ? res.status(413).json({ success: false, message: 'Demasiados datos' })
    : next();
}
router.post('/errores-cliente', authenticate, erroresClienteLimiter, topeErroresCliente, recibirErrores);

// Montar rutas
router.use('/auth',      authRoutes);
router.use('/users',     usersRoutes);
router.use('/vehicles',  vehiclesRoutes);
router.use('/trabajos',     trabajosRoutes);
router.use('/asignaciones', asignacionesRoutes);
router.use('/admin',        adminRoutes);
router.use('/features',     featuresRoutes);
router.use('/push',         pushRoutes);
router.use('/flota',        flotaRoutes);
router.use('/informes',     informesRoutes);
router.use('/facturas',     facturasRoutes);
router.use('/postulantes',  postulantesRoutes);
router.use('/almacen',      almacenRoutes);
router.use('/reposicion',   reposicionRoutes);
router.use('/botiquines',   botiquinesRoutes);
router.use('/chat',         chatRoutes);
router.use('/presupuestos', presupuestosRoutes);

// Ruta raíz de la API - info básica. Es pública: /facturas, /almacen, /reposicion y /presupuestos no se
// listan, son secciones ocultas para quien no es administración
// (facturas.routes.js, almacen.routes.js).
router.get('/', (_req, res) => {
  res.json({
    name:    'Ambulancias API',
    version: '1.0.0',
    endpoints: ['/auth', '/users', '/vehicles', '/trabajos', '/asignaciones', '/admin', '/push', '/flota', '/informes'],
  });
});

module.exports = router;
