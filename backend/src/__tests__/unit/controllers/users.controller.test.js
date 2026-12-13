'use strict';

const { query, transaction } = require('../../../config/database');

jest.mock('../../../services/auditoria.service', () => ({
  logAudit: jest.fn(),
  logError: jest.fn(),
}));

const { listUsers, getUser, createUser, updateUser, deleteUser, resetPassword, listRoles, createRole } = require('../../../controllers/users.controller');
const { logAudit } = require('../../../services/auditoria.service');
const { comparePassword, validatePasswordStrength } = require('../../../utils/password.utils');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');
const { permisosDe } = require('../../helpers/permisosPorRol');

describe('users.controller', () => {
  beforeEach(() => jest.clearAllMocks());

  // ── listUsers ──────────────────────────────────────────
  describe('listUsers', () => {
    it('returns paginated user list', async () => {
      query.mockResolvedValueOnce([[{ total: 2 }]]); // count
      query.mockResolvedValueOnce([[
        { id: 1, username: 'admin', roles: 'administrador' },
        { id: 2, username: 'tec', roles: 'tecnico' },
      ]]);

      const req = mockReq({ query: { page: 1, limit: 10 }, user: { roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await listUsers(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toHaveLength(2);
    });

    it('filters by search', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 1, username: 'admin', roles: 'administrador' }]]);

      const req = mockReq({ query: { search: 'admin' }, user: { roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await listUsers(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('filters by role', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', roles: 'tecnico' }]]);

      const req = mockReq({ query: { role: 'tecnico' }, user: { roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await listUsers(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls[0][0]).toContain('r2.nombre = ?');
      expect(query.mock.calls[0][1]).toEqual(['tecnico']);
    });

    it('filters users without any role with role=sin-rol', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 9, username: 'nuevo', roles: null }]]);

      const req = mockReq({ query: { role: 'sin-rol' }, user: { roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await listUsers(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls[0][0]).toContain('NOT EXISTS (SELECT 1 FROM user_roles');
      expect(query.mock.calls[0][1]).toEqual([]);
    });

    it('uses only the first role when role is repeated in the query', async () => {
      query.mockResolvedValueOnce([[{ total: 0 }]]);
      query.mockResolvedValueOnce([[]]);

      const req = mockReq({ query: { role: ['tecnico', 'medico'] }, user: { roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await listUsers(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls[0][1]).toEqual(['tecnico']);
    });

    it('shows deleted users when admin requests deleted=true', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 3, username: 'deleted_user__del_3', roles: null, deleted_at: new Date() }]]);

      const req = mockReq({ query: { deleted: 'true' }, user: { roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await listUsers(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      // WHERE clause should NOT contain deleted_at IS NULL
      const countSql = query.mock.calls[0][0];
      expect(countSql).not.toContain('deleted_at IS NULL');
    });
  });

  // ── getUser ────────────────────────────────────────────
  describe('getUser', () => {
    it('returns user with roles array', async () => {
      query.mockResolvedValueOnce([[{ id: 1, username: 'admin', nombre: 'Admin', apellidos: 'X', roles: 'administrador' }]]);

      const res = mockRes();
      await getUser(mockReq({ params: { id: 1 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.roles).toEqual(['administrador']);
    });

    it('returns 404 when not found', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await getUser(mockReq({ params: { id: 999 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  // ── createUser ─────────────────────────────────────────
  describe('createUser', () => {
    it('creates user with roles via transaction', async () => {
      query.mockResolvedValueOnce([[]]);  // no duplicate
      transaction.mockImplementation(async (cb) => {
        const conn = {
          execute: jest.fn()
            .mockResolvedValueOnce([{ insertId: 5 }])    // INSERT user
            .mockResolvedValueOnce([[{ id: 2, nombre: 'tecnico' }]]) // role lookup
            .mockResolvedValueOnce([]),                   // INSERT user_roles
        };
        return cb(conn);
      });
      query.mockResolvedValueOnce([[{ id: 5, username: 'nuevo', nombre: 'Nuevo', apellidos: 'User', email: null, activo: 1, roles: 'tecnico' }]]);

      const req = mockReq({
        body: { username: 'nuevo', password: 'Test1234!x', nombre: 'Nuevo', apellidos: 'User', dni: '11111111A', roles: ['tecnico'] },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: permisosDe(['administrador']) },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await createUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res._json.data.username).toBe('nuevo');
    });

    it('returns 409 for duplicate username/dni', async () => {
      query.mockResolvedValueOnce([[{ id: 3 }]]);  // duplicate exists

      const req = mockReq({
        body: { username: 'dup', password: 'Test1234!x', nombre: 'X', apellidos: 'Y', dni: '11111111A' },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) },
      });
      const res = mockRes();
      await createUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(409);
    });

    it('returns 422 for weak password', async () => {
      const res = mockRes();
      await createUser(mockReq({
        body: { username: 'nuevo', password: 'short', nombre: 'N', apellidos: 'U', dni: '22222222B' },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(422);
    });

    it('returns 403 when an administrador tries to create a superadmin', async () => {
      const res = mockRes();
      await createUser(mockReq({
        body: { username: 'nuevo', password: 'Test1234!x', nombre: 'N', apellidos: 'U',
                dni: '44444444D', roles: ['superadmin'] },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: permisosDe(['administrador']) },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(query).not.toHaveBeenCalled();
    });

    it('creates user without roles (empty roleNames branch)', async () => {
      query.mockResolvedValueOnce([[]]); // no duplicate
      transaction.mockImplementation(async (cb) => {
        const conn = {
          execute: jest.fn()
            .mockResolvedValueOnce([{ insertId: 6 }]), // INSERT user only (no role inserts)
        };
        return cb(conn);
      });
      query.mockResolvedValueOnce([[{ id: 6, username: 'noroles', nombre: 'No', apellidos: 'Roles', email: null, activo: 1, roles: null }]]);

      const req = mockReq({
        body: { username: 'noroles', password: 'Test1234!x', nombre: 'No', apellidos: 'Roles', dni: '33333333C', roles: [] },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: permisosDe(['administrador']) },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await createUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  // ── updateUser ─────────────────────────────────────────
  describe('updateUser', () => {
    it('updates user fields', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]); // existing
      transaction.mockImplementation(async (cb) => {
        const conn = { execute: jest.fn().mockResolvedValue([]) };
        return cb(conn);
      });
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', email: 'new@a.com', nombre: 'Tec', apellidos: 'U', activo: 1, roles: 'tecnico' }]]);

      const req = mockReq({
        params: { id: '2' },
        body: { email: 'new@a.com' },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 404 when not found', async () => {
      query.mockResolvedValueOnce([[]]); // not found

      const req = mockReq({ params: { id: '999' }, body: { nombre: 'X' }, user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) } });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 403 when gestor tries to modify an administrador', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'administrador' }]]); // target is admin
      query.mockResolvedValueOnce([[{ nombre: 'administrador' }]]); // rolesDeMando(['administrador'])

      const req = mockReq({
        params: { id: '2' },
        body: { nombre: 'X' },
        user: { id: 3, roles: ['gestor'], permissions: permisosDe(['gestor']), username: 'gestor1' },
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 403 when gestor tries to assign administrador role', async () => {
      query.mockResolvedValueOnce([[{ id: 4, activo: 1, roles: 'tecnico' }]]); // target is tecnico
      query.mockResolvedValueOnce([[]]);                            // rolesDeMando(['tecnico']) → ninguno
      query.mockResolvedValueOnce([[{ nombre: 'administrador' }]]); // rolesDeMando(['administrador'])

      const req = mockReq({
        params: { id: '4' },
        body: { roles: ['administrador'] },
        user: { id: 3, roles: ['gestor'], permissions: permisosDe(['gestor']), username: 'gestor1' },
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res._json.message).toMatch(/No puedes asignar administrador/);
    });

    it('returns 403 when gestor tries to assign superadmin role (SEC-01)', async () => {
      query.mockResolvedValueOnce([[{ id: 4, activo: 1, roles: 'gestor' }]]);

      const req = mockReq({
        params: { id: '4' },
        body: { roles: ['gestor', 'superadmin'] },
        user: { id: 4, roles: ['gestor'], permissions: permisosDe(['gestor']), username: 'gestor1' },
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('returns 403 when an administrador tries to assign superadmin role', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);

      const req = mockReq({
        params: { id: '2' },
        body: { roles: ['superadmin'] },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('returns 403 when a non-superadmin tries to modify a superadmin', async () => {
      query.mockResolvedValueOnce([[{ id: 9, activo: 1, roles: 'administrador,superadmin' }]]);

      const req = mockReq({
        params: { id: '9' },
        body: { nombre: 'Secuestrado' },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('lets a superadmin assign the superadmin role', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      transaction.mockImplementation(async (cb) => cb({
        execute: jest.fn()
          .mockResolvedValueOnce([])                                  // DELETE user_roles
          .mockResolvedValueOnce([[{ id: 1, nombre: 'superadmin' }]]) // SELECT roles
          .mockResolvedValueOnce([]),                                 // INSERT user_roles
      }));
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', email: null, nombre: 'Tec', apellidos: 'U', activo: 1, roles: 'superadmin' }]]);

      const req = mockReq({
        params: { id: '2' },
        body: { roles: ['superadmin'] },
        user: { id: 1, roles: ['superadmin'], permissions: permisosDe(['superadmin']), username: 'root' },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('rejects a role that does not exist in the catalogue', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      transaction.mockImplementation(async (cb) => cb({
        execute: jest.fn()
          .mockResolvedValueOnce([])      // DELETE user_roles
          .mockResolvedValueOnce([[]]),   // SELECT roles → el rol no existe
      }));

      const req = mockReq({
        params: { id: '2' },
        body: { roles: ['rol_inventado'] },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
      });
      const res = mockRes();
      const next = mockNext();
      await updateUser(req, res, next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: 'validation' }));
    });

    it('updates user password (admin caller)', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      transaction.mockImplementation(async (cb) => {
        const conn = { execute: jest.fn().mockResolvedValue([]) };
        return cb(conn);
      });
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', email: null, nombre: 'Tec', apellidos: 'U', activo: 1, roles: 'tecnico' }]]);

      const req = mockReq({
        params: { id: '2' },
        body: { password: 'NewPass123!' },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('throws validation error for weak password (admin caller)', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      transaction.mockImplementation(async (cb) => {
        const conn = { execute: jest.fn().mockResolvedValue([]) };
        // Simulate the transaction calling the callback which throws validation error
        return cb(conn);
      });

      const req = mockReq({
        params: { id: '2' },
        body: { password: 'x' }, // weak password
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      const next = mockNext();
      await updateUser(req, res, next);
      // Should call next with error (validation) or return 422
      // The transaction throws, so next is called with an error
      expect(next).toHaveBeenCalled();
    });

    it('updates user with roles (covers role reassignment branch)', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      transaction.mockImplementation(async (cb) => {
        const executeMock = jest.fn();
        // Call 1: DELETE user_roles → []
        // Call 2: SELECT roles → [[{id:3}]]
        // Call 3: INSERT user_roles → []
        executeMock
          .mockResolvedValueOnce([])                        // DELETE user_roles
          .mockResolvedValueOnce([[{ id: 3, nombre: 'enfermero' }]]) // SELECT roles
          .mockResolvedValueOnce([]);                       // INSERT user_roles
        const conn = { execute: executeMock };
        return cb(conn);
      });
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', email: null, nombre: 'Tec', apellidos: 'U', activo: 1, roles: 'enfermero' }]]);

      const req = mockReq({
        params: { id: '2' },
        body: { roles: ['enfermero'] },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('updates user activo field (admin caller)', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      transaction.mockImplementation(async (cb) => {
        const conn = { execute: jest.fn().mockResolvedValue([]) };
        return cb(conn);
      });
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', email: null, nombre: 'Tec', apellidos: 'U', activo: 0, roles: 'tecnico' }]]);

      const req = mockReq({
        params: { id: '2' },
        body: { activo: false },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
        ip: '1.1.1.1',
      });
      const res = mockRes();
      await updateUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    // Fecha de baja para la anonimización (mapa §6.5)
    it('al desactivar fija baja_at sin pisar una anterior; al reactivar la borra con su aviso', async () => {
      const conn = { execute: jest.fn().mockResolvedValue([]) };
      transaction.mockImplementation(async (cb) => cb(conn));
      const admin = { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' };

      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', activo: 0, roles: 'tecnico' }]]);
      await updateUser(mockReq({ params: { id: '2' }, body: { activo: false }, user: admin }), mockRes(), mockNext());
      const [sqlBaja, valsBaja] = conn.execute.mock.calls[0];
      expect(sqlBaja).toMatch(/activo = \?, baja_at = COALESCE\(baja_at, \?\)/);
      expect(valsBaja[0]).toBe(0);
      expect(valsBaja[1]).toBeInstanceOf(Date);

      conn.execute.mockClear();
      query.mockResolvedValueOnce([[{ id: 2, activo: 0, roles: 'tecnico' }]]);
      query.mockResolvedValueOnce([[{ id: 2, username: 'tec', activo: 1, roles: 'tecnico' }]]);
      await updateUser(mockReq({ params: { id: '2' }, body: { activo: true }, user: admin }), mockRes(), mockNext());
      expect(conn.execute.mock.calls[0][0]).toMatch(/activo = \?, baja_at = NULL, aviso_anonimizar_at = NULL/);
    });
  });

  // ── updateUser: cierre de sesiones ─────────────────────
  describe('updateUser: sesiones del usuario', () => {
    let conn;
    const admin = { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' };
    const gestor = { id: 3, roles: ['gestor'], permissions: permisosDe(['gestor']), username: 'gestor1' };

    beforeEach(() => {
      query.mockReset();
      transaction.mockReset();
      conn = { execute: jest.fn().mockResolvedValue([[{ id: 5, nombre: 'tecnico' }]]) };
      transaction.mockImplementation(async (cb) => cb(conn));
    });

    const editar = async (body, { user = admin, id = 2, roles = 'tecnico' } = {}) => {
      // Por contenido y no por orden: el gestor hace consultas de más
      query.mockImplementation(async (sql) => (
        /FROM users u/.test(sql) ? [[{ id, username: 'tec', dni: '12345678Z', activo: 1, roles }]] : [[]]
      ));
      const res = mockRes();
      const next = mockNext();
      await updateUser(mockReq({ params: { id: String(id) }, body, user }), res, next);
      return { res, next };
    };
    const revocaciones = () => conn.execute.mock.calls.filter(([sql]) => /refresh_tokens/.test(sql));

    const esperaRevocadas = (userId) => {
      expect(revocaciones()).toHaveLength(1);
      const [sql, vals] = revocaciones()[0];
      expect(sql).toMatch(/SET revoked = 1, revoked_at = \? WHERE user_id = \? AND revoked = 0/);
      expect(sql).not.toMatch(/rotado_a/); // no es un robo: no debe saltar el aviso de reuso
      expect(vals).toEqual([expect.any(Date), userId]);
    };

    it('las cierra al cambiar la contraseña', async () => {
      const { res } = await editar({ password: 'Xk9#mQ2$vL7p' });
      expect(res.status).toHaveBeenCalledWith(200);
      esperaRevocadas(2);
    });

    it('las cierra al desactivar', async () => {
      const { res } = await editar({ activo: false });
      expect(res.status).toHaveBeenCalledWith(200);
      esperaRevocadas(2);
    });

    it('las cierra también si uno se cambia su propia contraseña', async () => {
      const { res } = await editar({ password: 'Xk9#mQ2$vL7p' }, { id: 1, roles: 'administrador' });
      expect(res.status).toHaveBeenCalledWith(200);
      esperaRevocadas(1);
    });

    it('no las toca si solo cambian nombre, email o roles', async () => {
      // El formulario manda siempre `activo`: con true no se cierra nada
      const { res } = await editar({ nombre: 'Ana', email: 'a@a.com', roles: ['tecnico'], activo: true });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(conn.execute).toHaveBeenCalled();
      expect(revocaciones()).toHaveLength(0);
    });

    it('no las toca si quien edita no puede cambiar contraseña ni estado', async () => {
      const { res } = await editar({ nombre: 'Ana', password: 'Xk9#mQ2$vL7p', activo: false }, { user: gestor });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(revocaciones()).toHaveLength(0);
    });

    it('no las toca si la contraseña se rechaza por débil', async () => {
      const { next } = await editar({ password: '123' });
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ type: 'validation' }));
      expect(revocaciones()).toHaveLength(0);
    });
  });

  // ── deleteUser ─────────────────────────────────────────
  describe('deleteUser', () => {
    it('soft deletes user', async () => {
      query.mockResolvedValueOnce([[{ id: 2 }]]); // exists
      transaction.mockImplementation(async (cb) => {
        const conn = { execute: jest.fn().mockResolvedValue([]) };
        return cb(conn);
      });

      const req = mockReq({ params: { id: '2' }, user: { id: 1, username: 'admin', roles: ['administrador'], permissions: permisosDe(['administrador']) }, ip: '1.1.1.1' });
      const res = mockRes();
      await deleteUser(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('al borrar fija baja_at (si no la tenía de una desactivación anterior)', async () => {
      query.mockResolvedValueOnce([[{ id: 2 }]]);
      const conn = { execute: jest.fn().mockResolvedValue([]) };
      transaction.mockImplementation(async (cb) => cb(conn));
      await deleteUser(mockReq({ params: { id: '2' }, user: { id: 1, username: 'admin', roles: ['administrador'], permissions: permisosDe(['administrador']) } }), mockRes(), mockNext());
      const [sql, vals] = conn.execute.mock.calls[0];
      expect(sql).toMatch(/baja_at = COALESCE\(baja_at, \?\)/);
      expect(vals).toHaveLength(3);
      expect(vals[2]).toBe(2);
    });

    it('returns 403 when a non-superadmin deletes a superadmin', async () => {
      query.mockResolvedValueOnce([[{ id: 9, roles: 'superadmin' }]]);

      const res = mockRes();
      await deleteUser(mockReq({
        params: { id: '9' },
        user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']), username: 'admin' },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('returns 400 for self-deletion', async () => {
      const res = mockRes();
      await deleteUser(mockReq({ params: { id: '1' }, user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 404 when not found', async () => {
      query.mockResolvedValueOnce([[]]); // not found
      const res = mockRes();
      await deleteUser(mockReq({ params: { id: '999' }, user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  // ── listRoles ──────────────────────────────────────────
  describe('listRoles', () => {
    it('returns all roles', async () => {
      query.mockResolvedValueOnce([[
        { id: 1, nombre: 'administrador', descripcion: 'Admin' },
        { id: 2, nombre: 'tecnico', descripcion: 'Técnico' },
      ]]);

      const res = mockRes();
      await listRoles(mockReq(), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toHaveLength(2);
    });
  });

  // ── El gestor, siempre por debajo de su rol ────────────
  describe('gestor: solo por debajo de su rol', () => {
    const GESTOR = { id: 3, roles: ['gestor'], permissions: permisosDe(['gestor']), username: 'gestor1' };
    const ALTA = { username: 'nuevo_tec', password: 'Una.Clave.Larga.2026', nombre: 'N', apellidos: 'T', dni: '12345678Z' };

    beforeEach(() => { query.mockReset(); transaction.mockReset(); });

    it('crea un técnico: pasa la autorización y sigue con el alta', async () => {
      query.mockResolvedValueOnce([[]]);             // rolesDeMando(['tecnico']) → ninguno
      query.mockResolvedValueOnce([[{ id: 50 }]]);   // username/DNI ya en uso → 409

      const res = mockRes();
      await createUser(mockReq({ body: { ...ALTA, roles: ['tecnico'] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(409);
      expect(query.mock.calls[0][0]).toMatch(/role_permissions/);
    });

    it.each([['gestor'], ['administrador'], ['superadmin']])('no puede crear un %s', async (rol) => {
      query.mockResolvedValueOnce([[{ nombre: rol }]]);   // rolesDeMando([rol]): es de mando (el superadmin ya lo para antes)
      const res = mockRes();
      await createUser(mockReq({ body: { ...ALTA, roles: [rol] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('no puede repartir un rol creado a mano que sea de mando (permisos de gestión)', async () => {
      query.mockResolvedValueOnce([[{ nombre: 'coordinador' }]]); // rolesDeMando: tiene manage_trabajos

      const res = mockRes();
      await createUser(mockReq({ body: { ...ALTA, roles: ['coordinador'] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(res._json.message).toMatch(/coordinador/);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('no puede editar a otro gestor', async () => {
      query.mockResolvedValueOnce([[{ id: 8, activo: 1, roles: 'gestor' }]]);
      query.mockResolvedValueOnce([[{ nombre: 'gestor' }]]);   // rolesDeMando(['gestor'])

      const res = mockRes();
      await updateUser(mockReq({ params: { id: '8' }, body: { nombre: 'X' }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('puede guardar su propia ficha si no toca sus roles', async () => {
      query.mockResolvedValueOnce([[{ id: 3, activo: 1, roles: 'gestor' }]]);
      query.mockResolvedValueOnce([[{ nombre: 'gestor' }]]);   // rolesDeMando(['gestor'])
      transaction.mockResolvedValueOnce(undefined);

      const res = mockRes();
      await updateUser(mockReq({ params: { id: '3' }, body: { telefono: '600000000', roles: ['gestor'] }, user: GESTOR }), res, mockNext());

      expect(res.status).not.toHaveBeenCalledWith(403);
      expect(transaction).toHaveBeenCalled();
    });

    it('no puede cambiarse sus propios roles', async () => {
      query.mockResolvedValueOnce([[{ id: 3, activo: 1, roles: 'gestor' }]]);
      query.mockResolvedValueOnce([[{ nombre: 'gestor' }]]);   // rolesDeMando(['gestor'])

      const res = mockRes();
      await updateUser(mockReq({ params: { id: '3' }, body: { roles: ['gestor', 'tecnico'] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('a un técnico puede quitarle o darle roles de campo', async () => {
      query.mockResolvedValueOnce([[{ id: 9, activo: 1, roles: 'tecnico' }]]);
      query.mockResolvedValueOnce([[]]);   // rolesDeMando(['tecnico']) → ninguno (los que ya tiene)
      query.mockResolvedValueOnce([[]]);   // rolesDeMando(['enfermero']) → ninguno
      transaction.mockResolvedValueOnce(undefined);

      const res = mockRes();
      await updateUser(mockReq({ params: { id: '9' }, body: { roles: ['enfermero'] }, user: GESTOR }), res, mockNext());

      expect(res.status).not.toHaveBeenCalledWith(403);
      expect(transaction).toHaveBeenCalled();
    });

    it('no puede editar ni quitar un rol propio con permisos que ya tiene el usuario (SEC-20)', async () => {
      query.mockResolvedValueOnce([[{ id: 9, activo: 1, roles: 'coordinador' }]]);
      query.mockResolvedValueOnce([[{ nombre: 'coordinador' }]]);   // de mando: tiene manage_trabajos
      const res = mockRes();
      await updateUser(mockReq({ params: { id: '9' }, body: { roles: [] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
      expect(query.mock.calls[1][1]).toEqual(['coordinador']);
    });

    it('tampoco le cambia los datos a quien tiene ese rol, aunque no toque los roles', async () => {
      query.mockResolvedValueOnce([[{ id: 9, activo: 1, roles: 'coordinador' }]]);
      query.mockResolvedValueOnce([[{ nombre: 'coordinador' }]]);
      const res = mockRes();
      await updateUser(mockReq({ params: { id: '9' }, body: { email: 'otro@x.es' }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it.each([['Gestor'], [' gestor '], ['ADMINISTRADOR']])('mayúsculas o espacios no cuelan un rol de mando (%p)', async (rol) => {
      query.mockResolvedValueOnce([[{ nombre: rol.trim().toLowerCase() }]]);   // rolesDeMando del nombre ya normalizado
      const res = mockRes();
      await createUser(mockReq({ body: { ...ALTA, roles: [rol] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('un administrador tampoco cuela «Superadmin» con mayúscula', async () => {
      const res = mockRes();
      await createUser(mockReq({ body: { ...ALTA, roles: ['Superadmin'] }, user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) } }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('duplicados no se cuentan como «sin cambios» en su propia ficha', async () => {
      query.mockResolvedValueOnce([[{ id: 3, activo: 1, roles: 'gestor,tecnico' }]]);
      query.mockResolvedValueOnce([[{ nombre: 'gestor' }]]);   // rolesDeMando(['gestor','tecnico'])

      const res = mockRes();
      await updateUser(mockReq({ params: { id: '3' }, body: { roles: ['gestor', 'gestor'] }, user: GESTOR }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('listRoles solo le ofrece los roles que puede repartir (los que no son de mando; tecnico sí)', async () => {
      query.mockResolvedValueOnce([[
        { id: 1, nombre: 'administrador', descripcion: '', de_mando: 1 },
        { id: 2, nombre: 'gestor',        descripcion: '', de_mando: 1 },
        { id: 3, nombre: 'tecnico',       descripcion: '', de_mando: 0 },
        { id: 4, nombre: 'coordinador',   descripcion: '', de_mando: 1 },
        { id: 5, nombre: 'enfermero',     descripcion: '', de_mando: 0 },
      ]]);

      const res = mockRes();
      await listRoles(mockReq({ user: GESTOR }), res, mockNext());

      expect(res._json.data.map(r => r.nombre)).toEqual(['tecnico', 'enfermero']);
      expect(res._json.data[0]).toMatchObject({ de_mando: false });
      // El SQL calcula de_mando con el permiso de campo fuera: no cuenta como mando
      expect(query.mock.calls[0][0]).toContain("NOT IN ('trabajo_de_campo')");
    });

    it('al administrador listRoles le ofrece todos', async () => {
      query.mockResolvedValueOnce([[
        { id: 1, nombre: 'administrador', descripcion: '', de_mando: 1 },
        { id: 3, nombre: 'tecnico',       descripcion: '', de_mando: 0 },
      ]]);

      const res = mockRes();
      await listRoles(mockReq({ user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) } }), res, mockNext());

      expect(res._json.data).toHaveLength(2);
    });
  });

  // ── Salvaguarda: la app no se queda sin superadmin ──────
  describe('último superadmin', () => {
    const ROOT = { id: 1, roles: ['superadmin'], permissions: permisosDe(['superadmin']), username: 'root' };
    const MSG = 'No se puede dejar la aplicación sin ningún superadministrador activo';
    beforeEach(() => { query.mockReset(); transaction.mockReset(); });

    it('quitar el rol superadmin al único superadmin → 409, sin UPDATE', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'superadmin' }]]);
      query.mockResolvedValueOnce([[{ id: 2 }]]);   // otrosSuperadminsActivos: solo él
      const res = mockRes();
      await updateUser(mockReq({ params: { id: '2' }, body: { roles: ['administrador'] }, user: ROOT }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res._json.message).toBe(MSG);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('desactivar al único superadmin → 409; con otro superadmin activo → 200', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'superadmin' }]]);
      query.mockResolvedValueOnce([[{ id: 2 }]]);
      const res = mockRes();
      await updateUser(mockReq({ params: { id: '2' }, body: { activo: false }, user: ROOT }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(409);
      expect(transaction).not.toHaveBeenCalled();

      query.mockReset();
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'superadmin' }]]);
      query.mockResolvedValueOnce([[{ id: 2 }, { id: 3 }]]);   // queda otro
      query.mockResolvedValueOnce([[{ id: 2, username: 'x', roles: 'superadmin', activo: 0 }]]);
      const execute = jest.fn().mockResolvedValue([[{ id: 2 }, { id: 3 }]]);
      transaction.mockImplementation(async (cb) => cb({ execute }));
      const res2 = mockRes();
      await updateUser(mockReq({ params: { id: '2' }, body: { activo: false }, user: ROOT }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls[1][1]).toEqual(['superadmin']);
      // la segunda comprobación, dentro de la transacción y con bloqueo
      expect(execute.mock.calls[0][0]).toMatch(/FOR UPDATE$/);
    });

    it('no consulta nada extra si el objetivo no es superadmin', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'tecnico' }]]);
      query.mockResolvedValueOnce([[{ id: 2, username: 'x', roles: 'tecnico', activo: 0 }]]);
      transaction.mockImplementation(async (cb) => cb({ execute: jest.fn().mockResolvedValue([]) }));
      const res = mockRes();
      await updateUser(mockReq({ params: { id: '2' }, body: { activo: false }, user: ROOT }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls.some(c => /JOIN roles r/.test(c[0]) && c[1]?.[0] === 'superadmin')).toBe(false);
    });

    it('carrera: la comprobación previa ve otro superadmin, pero dentro de la transacción ya no → 409', async () => {
      query.mockResolvedValueOnce([[{ id: 2, activo: 1, roles: 'superadmin' }]]);
      query.mockResolvedValueOnce([[{ id: 2 }, { id: 3 }]]);   // previa: queda el 3
      const execute = jest.fn().mockResolvedValueOnce([[{ id: 2 }]]);   // con bloqueo: el 3 ya no
      transaction.mockImplementation(async (cb) => cb({ execute }));
      const res = mockRes(); const next = mockNext();
      await updateUser(mockReq({ params: { id: '2' }, body: { roles: ['administrador'] }, user: ROOT }), res, next);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res._json.message).toBe(MSG);
      expect(execute).toHaveBeenCalledTimes(1);   // no llegó a ningún UPDATE
      expect(next).not.toHaveBeenCalled();
    });

    it('carrera al borrar: dentro de la transacción no queda otro → 409, sin soft delete', async () => {
      query.mockResolvedValueOnce([[{ id: 9, roles: 'superadmin' }]]);
      query.mockResolvedValueOnce([[{ id: 9 }, { id: 1 }]]);
      const execute = jest.fn().mockResolvedValueOnce([[{ id: 9 }]]);
      transaction.mockImplementation(async (cb) => cb({ execute }));
      const res = mockRes();
      await deleteUser(mockReq({ params: { id: '9' }, user: ROOT }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(409);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('borrar a un superadmin que es el último (caso artificial) → 409', async () => {
      query.mockResolvedValueOnce([[{ id: 9, roles: 'superadmin' }]]);
      query.mockResolvedValueOnce([[{ id: 9 }]]);
      const res = mockRes();
      await deleteUser(mockReq({ params: { id: '9' }, user: ROOT }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res._json.message).toBe(MSG);
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  // ── Datos de otros usuarios que calcula la BD ──────────
  describe('listUsers: columnas calculadas en SQL', () => {
    it('trae recibe_avisos, de_mando y administracion_chat (sin parámetros nuevos)', async () => {
      query.mockReset();
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 2, username: 'g', roles: 'gestor', recibe_avisos: 1, de_mando: 1, administracion_chat: 1 }]]);
      const res = mockRes();
      await listUsers(mockReq({ query: {}, user: { id: 1, roles: ['administrador'], permissions: permisosDe(['administrador']) } }), res, mockNext());
      const sql = query.mock.calls[1][0];
      expect(sql).toMatch(/AS recibe_avisos/);
      expect(sql).toMatch(/AS de_mando/);
      expect(sql).toMatch(/AS administracion_chat/);
      expect(sql).toContain("p_p.nombre = 'manage_trabajos'");
      expect(sql).toContain("p_p.nombre = 'chat_administracion'");
      expect(res._json.data[0]).toMatchObject({ recibe_avisos: 1, de_mando: 1, administracion_chat: 1 });
    });
  });

  // ── createRole ─────────────────────────────────────────
  describe('createRole', () => {
    it('creates a new role', async () => {
      query.mockResolvedValueOnce([[]]); // no duplicate
      query.mockResolvedValueOnce([{ insertId: 10 }]); // insert

      const res = mockRes();
      await createRole(mockReq({ body: { nombre: 'conductor', descripcion: 'Conductor' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('returns 409 for duplicate role', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]); // exists
      const res = mockRes();
      await createRole(mockReq({ body: { nombre: 'tecnico' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(409);
    });
  });

  // ── resetPassword ──────────────────────────────────────
  describe('resetPassword', () => {
    const admin      = { id: 1, username: 'fjtamayo', roles: ['administrador'], permissions: permisosDe(['administrador']) };
    const superAdmin = { id: 9, username: 'findelias', roles: ['superadmin'], permissions: permisosDe(['superadmin']) };

    /** Fila del usuario objetivo tal y como la devuelve el SELECT con GROUP_CONCAT. */
    const objetivo = (extra = {}) => ({
      id: 2, username: 'jlopez', dni: '12345678Z', roles: 'tecnico', ...extra,
    });

    /** Captura los execute de la transacción para poder afirmar sobre ellos. */
    function capturarTransaccion() {
      const execute = jest.fn().mockResolvedValue([{ affectedRows: 1 }]);
      transaction.mockImplementation(async (cb) => cb({ execute }));
      return execute;
    }

    beforeEach(() => {
      query.mockReset();
      transaction.mockReset();
      logAudit.mockClear();
    });

    it('genera una contraseña si no se indica ninguna y la devuelve en claro', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      // Es la única vez que viaja en claro: el admin tiene que poder dictarla.
      expect(res._json.data.password).toEqual(expect.any(String));
      expect(validatePasswordStrength(res._json.data.password).valid).toBe(true);
    });

    it('la contraseña que se devuelve es la que queda guardada', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      const execute = capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), res, mockNext());

      const [sql, params] = execute.mock.calls[0];
      expect(sql).toContain('UPDATE users SET password_hash');
      expect(params[1]).toBe(2);
      // Lo almacenado es el hash, no el texto plano.
      expect(params[0]).not.toBe(res._json.data.password);
      await expect(comparePassword(res._json.data.password, params[0])).resolves.toBe(true);
    });

    it('acepta una contraseña indicada por el administrador', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      const execute = capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({
        params: { id: '2' }, body: { password: 'AmbulanciaSegura9' }, user: admin,
      }), res, mockNext());

      expect(res._json.data.password).toBe('AmbulanciaSegura9');
      await expect(comparePassword('AmbulanciaSegura9', execute.mock.calls[0][1][0])).resolves.toBe(true);
    });

    it('revoca las sesiones activas: el usuario tiene que volver a entrar', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      const execute = capturarTransaccion();

      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), mockRes(), mockNext());

      const [sql, params] = execute.mock.calls[1];
      expect(sql).toContain('UPDATE refresh_tokens SET revoked = 1');
      expect(sql).toContain('revoked = 0');
      expect(params[0]).toBeInstanceOf(Date); // el instante lo pone Node, no NOW()
      expect(params[1]).toBe(2);
    });

    it('rechaza una contraseña débil sin tocar la BD', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({
        params: { id: '2' }, body: { password: 'corta' }, user: admin,
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(422);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('rechaza una contraseña que contenga el usuario o el DNI del objetivo', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({
        params: { id: '2' }, body: { password: 'jlopez123456' }, user: admin,
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(422);
      expect(res._json.errors[0]).toMatchObject({ field: 'password' });
      expect(transaction).not.toHaveBeenCalled();
    });

    it('una contraseña vacía cuenta como "genérame una"', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({
        params: { id: '2' }, body: { password: '' }, user: admin,
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.password.length).toBe(12);
    });

    it('un usuario que no existe es 404', async () => {
      query.mockResolvedValueOnce([[]]);

      const res = mockRes();
      await resetPassword(mockReq({ params: { id: '999' }, body: {}, user: admin }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(404);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('un administrador NO puede resetear a un superadmin', async () => {
      query.mockResolvedValueOnce([[objetivo({ roles: 'superadmin,administrador' })]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(403);
      expect(transaction).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('un superadmin sí puede resetear a otro superadmin', async () => {
      query.mockResolvedValueOnce([[objetivo({ roles: 'superadmin' })]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: superAdmin }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('un usuario sin ningún rol no se confunde con un superadmin', async () => {
      query.mockResolvedValueOnce([[objetivo({ roles: null })]]);
      capturarTransaccion();

      const res = mockRes();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('queda auditado quién reseteó a quién y si la contraseña fue generada', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      capturarTransaccion();

      await resetPassword(mockReq({
        params: { id: '2' }, body: {}, user: admin, ip: '10.0.0.5',
      }), mockRes(), mockNext());

      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        userId: 1, userInfo: 'fjtamayo',
        action: 'reset_password', entityType: 'user', entityId: 2,
        details: { target_username: 'jlopez', generated: true },
        ip: '10.0.0.5',
      }));
      // La contraseña nunca entra en el registro de auditoría.
      expect(JSON.stringify(logAudit.mock.calls[0][0])).not.toContain('password_hash');
    });

    it('la auditoría distingue la contraseña puesta a mano', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      capturarTransaccion();

      await resetPassword(mockReq({
        params: { id: '2' }, body: { password: 'AmbulanciaSegura9' }, user: admin,
      }), mockRes(), mockNext());

      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        details: { target_username: 'jlopez', generated: false },
      }));
    });

    it('si la transacción falla, va a next y no se audita nada', async () => {
      query.mockResolvedValueOnce([[objetivo()]]);
      transaction.mockRejectedValueOnce(new Error('deadlock'));

      const next = mockNext();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), mockRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('un fallo de BD en la búsqueda va a next', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));

      const next = mockNext();
      await resetPassword(mockReq({ params: { id: '2' }, body: {}, user: admin }), mockRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });
});
