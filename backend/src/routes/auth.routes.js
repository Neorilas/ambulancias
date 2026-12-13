/**
 * routes/auth.routes.js
 */

'use strict';

const express    = require('express');
const { body }   = require('express-validator');
const ctrl       = require('../controllers/auth.controller');
const { handleValidation }  = require('../middleware/validate.middleware');
const { authenticate }      = require('../middleware/auth.middleware');
const { loginLimiter, refreshLimiter } = require('../middleware/rateLimiter.middleware');

const router = express.Router();

// POST /auth/login
router.post('/login',
  loginLimiter,
  [
    // isString lo primero y con bail: un array llega a la consulta como lista y
    // un número u objeto hace lanzar a bcrypt (500 en vez de 422)
    body('username').isString().withMessage('Username no válido').bail()
      .trim().notEmpty().withMessage('Username requerido')
      .isLength({ max: 50 }).withMessage('Username demasiado largo'),
    body('password').isString().withMessage('Password no válido').bail()
      .notEmpty().withMessage('Password requerido'),
  ],
  handleValidation,
  ctrl.login
);

// POST /auth/refresh
router.post('/refresh',
  refreshLimiter,
  [
    body('refreshToken').isString().withMessage('refreshToken requerido').bail()
      .notEmpty().withMessage('refreshToken requerido'),
  ],
  handleValidation,
  ctrl.refresh
);

// POST /auth/logout
// El refreshToken es opcional: sin él, cerrar sesión responde 200 igualmente
router.post('/logout',
  authenticate,
  [body('refreshToken').optional({ values: 'null' }).isString().withMessage('refreshToken no válido')],
  handleValidation,
  ctrl.logout
);

// GET /auth/me  (requiere autenticación)
router.get('/me', authenticate, ctrl.me);

// POST /auth/impersonacion/fin — el superadmin vuelve a su sesión (auditoría)
router.post('/impersonacion/fin', authenticate, ctrl.finImpersonacion);

module.exports = router;
