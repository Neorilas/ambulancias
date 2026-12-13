'use strict';

const { query, transaction } = require('../../../config/database');
const { hashPassword } = require('../../../utils/password.utils');

jest.mock('../../../services/auditoria.service', () => ({
  logAudit: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../../../services/sesiones.service', () => ({
  tratarReuso: jest.fn().mockResolvedValue('margen'),
  marcarUltimoAcceso: jest.fn().mockResolvedValue(undefined),
}));

const sesiones = require('../../../services/sesiones.service');
const { login, refresh, logout, me, finImpersonacion } = require('../../../controllers/auth.controller');
const { logAudit } = require('../../../services/auditoria.service');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

describe('auth.controller', () => {
  beforeEach(() => jest.clearAllMocks());

  // ── login ──────────────────────────────────────────────
  describe('login', () => {
    let validHash;
    beforeAll(async () => { validHash = await hashPassword('Test1234!'); });

    const makeUser = (overrides = {}) => ({
      id: 1, username: 'admin', password_hash: validHash,
      nombre: 'Admin', apellidos: 'User', activo: 1, deleted_at: null,
      roles: 'administrador', ...overrides,
    });

    it('returns 429 when account is locked', async () => {
      // isAccountLocked → rows[0].attempts >= MAX
      query.mockResolvedValueOnce([[{ attempts: 99 }]]);
      // recordLoginAttempt (no destructuring)
      query.mockResolvedValueOnce([]);

      const req = mockReq({ body: { username: 'admin', password: 'x' }, ip: '1.1.1.1', headers: { 'user-agent': 'test' } });
      const res = mockRes();
      await login(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(429);
    });

    it('returns 401 when user not found', async () => {
      query.mockResolvedValueOnce([[{ attempts: 0 }]]); // not locked
      query.mockResolvedValueOnce([[]]); // user query: empty
      query.mockResolvedValueOnce([]); // recordLoginAttempt

      const req = mockReq({ body: { username: 'ghost', password: 'x' }, ip: '1.1.1.1', headers: { 'user-agent': 'test' } });
      const res = mockRes();
      await login(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('returns 401 for inactive user', async () => {
      query.mockResolvedValueOnce([[{ attempts: 0 }]]);
      query.mockResolvedValueOnce([[makeUser({ activo: 0 })]]); // inactive
      query.mockResolvedValueOnce([]); // recordLoginAttempt

      const req = mockReq({ body: { username: 'admin', password: 'Test1234!' }, ip: '1.1.1.1', headers: { 'user-agent': 'test' } });
      const res = mockRes();
      await login(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('returns 401 for wrong password', async () => {
      query.mockResolvedValueOnce([[{ attempts: 0 }]]);
      query.mockResolvedValueOnce([[makeUser()]]); // user found
      query.mockResolvedValueOnce([]); // recordLoginAttempt

      const req = mockReq({ body: { username: 'admin', password: 'WrongPass1!' }, ip: '1.1.1.1', headers: { 'user-agent': 'test' } });
      const res = mockRes();
      await login(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('returns tokens on valid login', async () => {
      query.mockResolvedValueOnce([[{ attempts: 0 }]]); // not locked
      query.mockResolvedValueOnce([[makeUser({ password_hash: validHash })]]); // user
      query.mockResolvedValueOnce([]); // recordLoginAttempt (success)
      query.mockResolvedValueOnce([[]]); // getUserPermissions
      query.mockResolvedValueOnce([]); // insert refresh token

      const req = mockReq({ body: { username: 'admin', password: 'Test1234!' }, ip: '1.1.1.1', headers: { 'user-agent': 'test' } });
      const res = mockRes();
      await login(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.accessToken).toBeDefined();
      expect(res._json.data.refreshToken).toBeDefined();
      expect(res._json.data.user.username).toBe('admin');
      expect(sesiones.marcarUltimoAcceso).toHaveBeenCalledWith(1);
    });

    it('devuelve los permisos en el usuario (el front decide con ellos)', async () => {
      query.mockResolvedValueOnce([[{ attempts: 0 }]]); // not locked
      query.mockResolvedValueOnce([[makeUser({ password_hash: validHash })]]); // user
      query.mockResolvedValueOnce([]); // recordLoginAttempt (success)
      query.mockResolvedValueOnce([[{ nombre: 'manage_vehicles' }, { nombre: 'manage_users' }]]); // getUserPermissions
      query.mockResolvedValueOnce([]); // insert refresh token

      const req = mockReq({ body: { username: 'admin', password: 'Test1234!' }, ip: '1.1.1.1', headers: { 'user-agent': 'test' } });
      const res = mockRes();
      await login(req, res, mockNext());
      expect(res._json.data.user.permissions).toEqual(['manage_vehicles', 'manage_users']);
    });
  });

  // ── refresh ────────────────────────────────────────────
  describe('refresh', () => {
    it('returns 401 when no refresh token', async () => {
      const res = mockRes();
      await refresh(mockReq({ body: {} }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('returns 401 when token not found in DB', async () => {
      query.mockResolvedValueOnce([[]]); // empty

      const res = mockRes();
      await refresh(mockReq({ body: { refreshToken: 'fake' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
    });

    it('returns 401 when token is revoked', async () => {
      query.mockResolvedValueOnce([[{
        id: 1, user_id: 1, expires_at: new Date(Date.now() + 86400000), revoked: 1,
        username: 'admin', activo: 1, deleted_at: null, roles: 'administrador',
      }]]);

      const res = mockRes();
      await refresh(mockReq({ body: { refreshToken: 'tok' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
      // El reuso lo trata sesiones.service (margen, revocar, avisar); el 401 es el mismo
      expect(sesiones.tratarReuso).toHaveBeenCalledWith(expect.objectContaining({ id: 1, user_id: 1 }), expect.any(Object));
      expect(transaction).not.toHaveBeenCalled();
    });

    const filaViva = (extra = {}) => ({
      id: 7, user_id: 3, expires_at: new Date(Date.now() + 86400000), revoked: 0,
      username: 'tec', activo: 1, deleted_at: null, roles: 'tecnico', ...extra,
    });

    /** Conexión con estado: el token 7 solo se puede reclamar una vez. */
    function conexionFalsa({ usuario = { activo: 1, deleted_at: null }, revocado = false } = {}) {
      const estado = { revocado, insertados: 0 };
      const execute = jest.fn(async (sql) => {
        if (/^SELECT .* FROM users .*FOR UPDATE$/.test(sql)) return [[usuario]];
        if (/SET revoked = 1.*AND revoked = 0$/.test(sql)) {
          const affectedRows = estado.revocado ? 0 : 1;
          estado.revocado = true;
          return [{ affectedRows }];
        }
        if (/^INSERT INTO refresh_tokens/.test(sql)) {
          estado.insertados += 1;
          return [{ insertId: 8 }];
        }
        return [{ affectedRows: 1 }];
      });
      transaction.mockImplementation(async (cb) => cb({ execute }));
      return { execute, estado };
    }

    const pedir = async () => {
      const res = mockRes();
      const next = mockNext();
      await refresh(mockReq({ body: { refreshToken: 'valid' }, ip: '1.1.1.1', headers: { 'user-agent': 'movil' } }), res, next);
      expect(next).not.toHaveBeenCalled();
      return res;
    };

    it('bloquea al usuario, reclama el viejo, emite el nuevo y lo apunta en rotado_a', async () => {
      query.mockResolvedValueOnce([[filaViva()]]);
      const { execute } = conexionFalsa();

      const res = await pedir();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.accessToken).toBeDefined();
      expect(res._json.data.refreshToken).toBeDefined();

      const [bloqueo, reclamo, alta, apunte] = execute.mock.calls;
      expect(execute).toHaveBeenCalledTimes(4);
      expect(bloqueo).toEqual([expect.stringContaining('FOR UPDATE'), [3]]);
      expect(reclamo).toEqual([expect.stringContaining('AND revoked = 0'), [expect.any(Date), 7]]);
      expect(alta[0]).toMatch(/^INSERT INTO refresh_tokens/);
      expect(alta[1]).toContain('movil');
      expect(apunte).toEqual([expect.stringContaining('rotado_a = ?'), [8, 7]]);
      expect(sesiones.marcarUltimoAcceso).toHaveBeenCalledWith(3);
    });

    it('dos a la vez con el mismo token: uno renueva y el otro da 401 sin emitir ni tratarse como reuso', async () => {
      // Los dos lo leen vivo antes de que ninguno lo reclame
      query.mockResolvedValueOnce([[filaViva()]]).mockResolvedValueOnce([[filaViva()]]);
      const { estado } = conexionFalsa();

      const respuestas = await Promise.all([pedir(), pedir()]);
      expect(respuestas.map((r) => r.status.mock.calls[0][0]).sort()).toEqual([200, 401]);
      expect(estado.insertados).toBe(1);
      expect(sesiones.tratarReuso).not.toHaveBeenCalled();
      expect(sesiones.marcarUltimoAcceso).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['sus sesiones se han revocado (reset de contraseña)', { revocado: true }],
      ['la cuenta se ha desactivado', { usuario: { activo: 0, deleted_at: null } }],
      ['la cuenta se ha borrado', { usuario: { activo: 1, deleted_at: new Date() } }],
    ])('si entre la lectura y la rotación %s, 401 sin emitir nada', async (_caso, opciones) => {
      query.mockResolvedValueOnce([[filaViva()]]);
      const { estado } = conexionFalsa(opciones);

      const res = await pedir();
      expect(res.status).toHaveBeenCalledWith(401);
      expect(estado.insertados).toBe(0);
      expect(sesiones.marcarUltimoAcceso).not.toHaveBeenCalled();
    });
  });

  // ── logout ─────────────────────────────────────────────
  describe('logout', () => {
    it('returns 200 without refresh token', async () => {
      const res = mockRes();
      await logout(mockReq({ body: {} }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('revokes token and returns 200', async () => {
      query.mockResolvedValueOnce([]); // UPDATE
      const res = mockRes();
      await logout(mockReq({ body: { refreshToken: 'tok' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ── me ─────────────────────────────────────────────────
  describe('me', () => {
    it('returns user profile', async () => {
      query.mockResolvedValueOnce([[{
        id: 1, username: 'admin', email: 'a@b.com', nombre: 'Admin', apellidos: 'U',
        dni: '12345678A', telefono: '600000000', activo: 1, created_at: new Date(),
      }]]);

      const res = mockRes();
      await me(mockReq({ user: { id: 1, roles: ['administrador'] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.username).toBe('admin');
    });

    it('incluye roles y permisos del token', async () => {
      query.mockResolvedValueOnce([[{
        id: 1, username: 'admin', email: 'a@b.com', nombre: 'Admin', apellidos: 'U',
        dni: '12345678A', telefono: '600000000', activo: 1, created_at: new Date(),
      }]]);

      const res = mockRes();
      await me(
        mockReq({ user: { id: 1, roles: ['administrador'], permissions: ['manage_vehicles'] } }),
        res, mockNext()
      );
      expect(res._json.data.roles).toEqual(['administrador']);
      expect(res._json.data.permissions).toEqual(['manage_vehicles']);
    });

    it('returns 401 when user not found', async () => {
      query.mockResolvedValueOnce([[]]); // empty
      const res = mockRes();
      await me(mockReq({ user: { id: 999, roles: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(401);
    });
  });

  // -- finImpersonacion --
  describe('finImpersonacion', () => {
    it('cierra la sesión (el token deja de valer) y audita el fin a nombre del superadmin', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      const res = mockRes();
      await finImpersonacion(mockReq({
        user: { id: 5, username: 'jlopez', impersonadoPor: { id: 1, username: 'findelias' }, impersonacionJti: 'abc' },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('UPDATE impersonaciones SET fin_at = ?');
      expect(params[0]).toBeInstanceOf(Date);
      expect(params[1]).toBe('abc');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        userId: 1, action: 'impersonate_end', entityId: 5,
      }));
    });

    it('400 sin impersonacion activa', async () => {
      const res = mockRes();
      await finImpersonacion(mockReq({ user: { id: 5, username: 'jlopez' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(logAudit).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
    });
  });
});
