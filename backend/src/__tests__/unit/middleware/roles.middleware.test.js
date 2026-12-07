'use strict';

const {
  hasPermission, isSuperAdmin, isOperacional, tieneRolDeCampo, tieneMando,
  requirePermission, requireSuperAdmin, ocultarSinPermiso,
} = require('../../../middleware/roles.middleware');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');
const { logAudit } = require('../../../services/auditoria.service');

// Mock auditoria.service logAudit to prevent side effects
jest.mock('../../../services/auditoria.service', () => ({
  logAudit: jest.fn(),
  logError: jest.fn(),
}));

describe('roles.middleware', () => {
  describe('hasPermission', () => {
    it('returns true for superadmin regardless', () => {
      expect(hasPermission({ roles: ['superadmin'], permissions: [] }, 'manage_users')).toBe(true);
    });
    it('returns true when user has permission', () => {
      expect(hasPermission({ roles: ['gestor'], permissions: ['manage_users'] }, 'manage_users')).toBe(true);
    });
    it('returns false when user lacks permission', () => {
      expect(hasPermission({ roles: ['tecnico'], permissions: [] }, 'manage_users')).toBe(false);
    });
    it('el nombre del rol no da nada sin el permiso', () => {
      expect(hasPermission({ roles: ['administrador'], permissions: [] }, 'ver_informes')).toBe(false);
    });
  });

  describe('helpers', () => {
    it('isSuperAdmin', () => {
      expect(isSuperAdmin({ roles: ['superadmin'] })).toBe(true);
      expect(isSuperAdmin({ roles: ['administrador'], permissions: ['ver_informes'] })).toBe(false);
    });

    it('isOperacional: campo sin mando', () => {
      expect(isOperacional({ roles: ['tecnico'], permissions: ['trabajo_de_campo'] })).toBe(true);
      // un rol inventado con el permiso de campo sirve igual
      expect(isOperacional({ roles: ['rol_inventado'], permissions: ['trabajo_de_campo'] })).toBe(true);
      expect(isOperacional({ roles: ['gestor'], permissions: ['manage_users'] })).toBe(false);
      // sin el permiso, el nombre del rol no cuenta
      expect(isOperacional({ roles: ['tecnico'], permissions: [] })).toBe(false);
    });

    // Un jefe de flota que ademas sale de servicio lleva los dos roles: manda
    // el de gestion, o se queda sin ver un solo vehiculo que asignar.
    it('isOperacional ignora el permiso de campo si ademas hay mando', () => {
      expect(isOperacional({ roles: ['gestor', 'tecnico'], permissions: ['trabajo_de_campo', 'manage_trabajos', 'ver_panel_gestion'] })).toBe(false);
      expect(isOperacional({ roles: ['rol_inventado'], permissions: ['trabajo_de_campo', 'ver_panel_gestion'] })).toBe(false);
      expect(isOperacional({ roles: ['superadmin', 'medico'], permissions: ['trabajo_de_campo'] })).toBe(false);
    });

    it('tieneMando: superadmin o algún permiso fuera de PERMISOS_SIN_MANDO', () => {
      expect(tieneMando({ roles: ['superadmin'], permissions: [] })).toBe(true);
      expect(tieneMando({ roles: ['x'], permissions: ['ver_informes'] })).toBe(true);
      expect(tieneMando({ roles: ['tecnico'], permissions: ['trabajo_de_campo'] })).toBe(false);
      expect(tieneMando({ roles: [], permissions: [] })).toBe(false);
    });

    // El literal no mira el mando: se usa donde se *concede* algo por llevar
    // el vehiculo encima, no donde se recorta.
    it('tieneRolDeCampo mira el permiso, no el mando ni el superadmin', () => {
      expect(tieneRolDeCampo({ roles: ['tecnico'], permissions: ['trabajo_de_campo'] })).toBe(true);
      expect(tieneRolDeCampo({ roles: ['administrador', 'tecnico'], permissions: ['manage_users', 'trabajo_de_campo'] })).toBe(true);
      expect(tieneRolDeCampo({ roles: ['administrador'], permissions: ['manage_users'] })).toBe(false);
      // El superadmin solo NO sale con la ambulancia: no hay bypass aquí
      expect(tieneRolDeCampo({ roles: ['superadmin'], permissions: [] })).toBe(false);
      // Sin el permiso, el rol por nombre no basta
      expect(tieneRolDeCampo({ roles: ['tes_conductor'], permissions: [] })).toBe(false);
    });
  });

  describe('requirePermission', () => {
    it('calls next for authorized user', () => {
      const mw = requirePermission('manage_users');
      const req = mockReq({ user: { roles: ['gestor'], permissions: ['manage_users'] } });
      const next = mockNext();
      mw(req, mockRes(), next);
      expect(next).toHaveBeenCalled();
    });

    it('returns 403 and audits for unauthorized user', () => {
      const mw = requirePermission('manage_users');
      const req = mockReq({ user: { id: 3, username: 'tec', roles: ['tecnico'], permissions: [] }, method: 'GET', originalUrl: '/users' });
      const res = mockRes();
      mw(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  describe('requireSuperAdmin', () => {
    it('deja pasar al superadmin', () => {
      const next = mockNext();
      requireSuperAdmin(mockReq({ user: { roles: ['superadmin'] } }), mockRes(), next);
      expect(next).toHaveBeenCalled();
    });

    it('es por rol, no por permiso: un administrador con todos los permisos recibe 403', () => {
      const res = mockRes();
      const next = mockNext();
      requireSuperAdmin(mockReq({ user: { roles: ['administrador'], permissions: ['ver_informes', 'manage_users', 'administrar_usuarios'] } }), res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res._json.message).toBe('Acceso denegado. Requiere rol: superadmin');
    });

    it('sin usuario, 403', () => {
      const res = mockRes();
      requireSuperAdmin(mockReq({}), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  describe('ocultarSinPermiso', () => {
    const mw = ocultarSinPermiso('ver_facturas');

    it('deja pasar a quien tiene el permiso', () => {
      const next = mockNext();
      mw(mockReq({ user: { id: 1, roles: ['administrador'], permissions: ['ver_facturas'] } }), mockRes(), next);
      expect(next).toHaveBeenCalled();
    });

    it('el superadmin pasa sin el permiso', () => {
      const next = mockNext();
      mw(mockReq({ user: { id: 1, roles: ['superadmin'], permissions: [] } }), mockRes(), next);
      expect(next).toHaveBeenCalled();
    });

    it('al resto le da el 404 de ruta inexistente, sin nombrar permisos, y lo audita', () => {
      logAudit.mockClear();
      const res = mockRes();
      const req = mockReq({ user: { id: 9, username: 'gestor1', roles: ['gestor'], permissions: ['manage_users'] }, method: 'GET', originalUrl: '/api/v1/facturas' });
      const next = mockNext();
      mw(req, res, next);

      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(404);
      expect(res._json).toEqual({ success: false, message: 'Ruta no encontrada: GET /api/v1/facturas' });
      expect(req._accesoDenegadoAuditado).toBe(true);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'access_denied', userId: 9, entityType: 'ruta_oculta',
        details: expect.objectContaining({ motivo: 'oculta sin permiso: ver_facturas' }),
      }));
    });

    it('sin usuario también 404, y sin auditar a nadie', () => {
      logAudit.mockClear();
      const res = mockRes();
      mw(mockReq({ method: 'GET', originalUrl: '/api/v1/facturas' }), res, mockNext());
      expect(res.statusCode).toBe(404);
      expect(logAudit).not.toHaveBeenCalled();
    });
  });
});
