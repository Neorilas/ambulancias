'use strict';

const { query } = require('../../../config/database');
const { listAuditLogs, listAuditUsers, listErrorLogs, getAdminStats, impersonar, listRolesPermisos,
  listAccesos, listAnonimizacion, conservarEmpleado } = require('../../../controllers/admin.controller');
const { verifyAccessToken } = require('../../../utils/jwt.utils');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

describe('admin.controller', () => {
  beforeEach(() => jest.clearAllMocks());

  // ── listRolesPermisos ──────────────────────────────────
  describe('listRolesPermisos', () => {
    beforeEach(() => query.mockReset());

    it('devuelve lo de rolesYPermisos: permisos y roles con su reparto', async () => {
      query
        .mockResolvedValueOnce([[{ nombre: 'ver_informes', descripcion: 'Informes' }]])
        .mockResolvedValueOnce([[{ id: 1, nombre: 'administrador', descripcion: null, usuarios: 2 }]])
        .mockResolvedValueOnce([[{ role_id: 1, nombre: 'ver_informes' }]]);
      const res = mockRes();
      await listRolesPermisos(mockReq({ user: { id: 1, roles: ['superadmin'] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toEqual({
        permisos: [{ nombre: 'ver_informes', descripcion: 'Informes' }],
        roles: [{ id: 1, nombre: 'administrador', descripcion: null, usuarios: 2, permisos: ['ver_informes'] }],
      });
    });

    it('un fallo de BD va a next', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));
      const next = mockNext();
      await listRolesPermisos(mockReq({}), mockRes(), next);
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  // ── impersonar ─────────────────────────────────────────
  describe('impersonar', () => {
    const superadmin = { id: 1, username: 'findelias', roles: ['superadmin'] };
    const fila = (extra = {}) => [[{ id: 5, username: 'jlopez', nombre: 'J', apellidos: 'L', activo: 1, deleted_at: null, roles: 'tecnico', ...extra }]];

    beforeEach(() => query.mockReset());

    it('devuelve un token del usuario con el superadmin dentro y lo audita', async () => {
      query
        .mockResolvedValueOnce(fila())
        .mockResolvedValueOnce([[{ nombre: 'manage_vehicles' }]])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const req = mockReq({ params: { id: '5' }, user: superadmin });
      const res = mockRes();
      await impersonar(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const data = res._json.data;
      expect(data.user).toMatchObject({ id: 5, roles: ['tecnico'], permissions: ['manage_vehicles'] });
      const payload = verifyAccessToken(data.accessToken);
      expect(payload).toMatchObject({ sub: 5, imp: 1, type: 'access' });
      expect(payload.exp - payload.iat).toBe(data.expiraEnMin * 60);
      expect(data.refreshToken).toBeUndefined();
      // La sesión queda apuntada para poder revocarla (SEC-19)
      const [sqlSesion, sesion] = query.mock.calls[2];
      expect(sqlSesion).toContain('INSERT INTO impersonaciones');
      expect(sesion.slice(0, 3)).toEqual([payload.jti, 1, 5]);
      expect(sesion[3]).toEqual(new Date(payload.iat * 1000));
      expect(sesion[4]).toEqual(new Date(payload.exp * 1000));
      const audit = query.mock.calls[3][1];
      expect(audit[0]).toBe(1);
      expect(audit[2]).toBe('impersonate_start');
    });

    it('permite impersonar a un administrador', async () => {
      query.mockResolvedValueOnce(fila({ roles: 'administrador' })).mockResolvedValueOnce([[]]).mockResolvedValueOnce([]);
      const res = mockRes();
      await impersonar(mockReq({ params: { id: '5' }, user: superadmin }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('403 con otro superadmin', async () => {
      query.mockResolvedValueOnce(fila({ roles: 'administrador,superadmin' }));
      const res = mockRes();
      await impersonar(mockReq({ params: { id: '5' }, user: superadmin }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('400 a uno mismo, 404 si no existe o está borrado, 400 si está desactivado', async () => {
      let res = mockRes();
      await impersonar(mockReq({ params: { id: '1' }, user: superadmin }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);

      query.mockResolvedValueOnce([[]]);
      res = mockRes();
      await impersonar(mockReq({ params: { id: '5' }, user: superadmin }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);

      query.mockResolvedValueOnce(fila({ deleted_at: '2026-01-01' }));
      res = mockRes();
      await impersonar(mockReq({ params: { id: '5' }, user: superadmin }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);

      query.mockResolvedValueOnce(fila({ activo: 0 }));
      res = mockRes();
      await impersonar(mockReq({ params: { id: '5' }, user: superadmin }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });
  });

  // ── listAuditLogs ──────────────────────────────────────
  describe('listAuditLogs', () => {
    it('returns paginated audit logs', async () => {
      query.mockResolvedValueOnce([[{ total: 50 }]]); // count
      query.mockResolvedValueOnce([[
        { id: 1, action: 'login', user_info: 'admin', created_at: new Date() },
        { id: 2, action: 'create_user', user_info: 'admin', created_at: new Date() },
      ]]);

      const res = mockRes();
      await listAuditLogs(mockReq({ query: { page: 1, limit: 50 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toHaveLength(2);
    });

    it('filters by action and date range', async () => {
      query.mockResolvedValueOnce([[{ total: 10 }]]);
      query.mockResolvedValueOnce([[{ id: 1, action: 'login' }]]);

      const res = mockRes();
      await listAuditLogs(mockReq({ query: { action: 'login', desde: '2026-04-01', hasta: '2026-04-13' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ── listErrorLogs ──────────────────────────────────────
  describe('listErrorLogs', () => {
    it('returns paginated error logs', async () => {
      query.mockResolvedValueOnce([[{ total: 5 }]]);
      query.mockResolvedValueOnce([[{ id: 1, method: 'POST', url: '/api/test', status_code: 500 }]]);

      const res = mockRes();
      await listErrorLogs(mockReq({ query: {} }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      // El panel tiene «Ver stack trace»: sin la columna no había nada que ver.
      expect(query.mock.calls[1][0]).toContain('stack_trace');
    });

    it('filtra por origen, y descarta un origen desconocido', async () => {
      query.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]]);
      await listErrorLogs(mockReq({ query: { origen: 'cliente' } }), mockRes(), mockNext());
      expect(query.mock.calls[0][0]).toContain('origen = ?');
      expect(query.mock.calls[0][1]).toEqual(['cliente']);

      query.mockReset();
      query.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]]);
      await listErrorLogs(mockReq({ query: { origen: 'x' } }), mockRes(), mockNext());
      expect(query.mock.calls[0][0]).not.toContain('origen');
    });
  });

  // ── getAdminStats ──────────────────────────────────────
  describe('getAdminStats', () => {
    it('returns all stats', async () => {
      query.mockResolvedValueOnce([[{ n: 100 }]]);  // audit total
      query.mockResolvedValueOnce([[{ n: 10 }]]);   // errors total
      query.mockResolvedValueOnce([[{ n: 2 }]]);    // errors today
      query.mockResolvedValueOnce([[{ n: 3 }]]);    // failed logins
      query.mockResolvedValueOnce([[{ action: 'login', total: 50 }]]); // top actions
      query.mockResolvedValueOnce([[{ user_info: 'admin', total: 40 }]]); // top users

      const res = mockRes();
      await getAdminStats(mockReq(), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toHaveProperty('audit_total', 100);
      expect(res._json.data).toHaveProperty('errors_hoy', 2);
    });
  });

  // ── listAuditUsers ─────────────────────────────────────
  // Puebla el filtro "por usuario" del historial de auditoría.
  describe('listAuditUsers', () => {
    it('devuelve los usuarios con actividad auditada', async () => {
      const filas = [
        { user_id: 1, user_info: 'findelias (Rafael Nuño)', total: 240, last_action: new Date('2026-09-20T08:00:00Z') },
        { user_id: 67, user_info: 'fjtamayo (Francisco Javier)', total: 12, last_action: new Date('2026-09-14T10:00:00Z') },
      ];
      query.mockResolvedValueOnce([filas]);

      const res = mockRes();
      await listAuditUsers(mockReq(), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toEqual(filas);
    });

    it('agrupa por usuario y ordena por la última acción', async () => {
      query.mockResolvedValueOnce([[]]);

      await listAuditUsers(mockReq(), mockRes(), mockNext());

      const [sql] = query.mock.calls[0];
      expect(sql).toContain('GROUP BY user_id');
      expect(sql).toContain('ORDER BY last_action DESC');
    });

    it('descarta las entradas sin usuario: el filtro no puede ofrecer "nadie"', async () => {
      query.mockResolvedValueOnce([[]]);

      await listAuditUsers(mockReq(), mockRes(), mockNext());

      expect(query.mock.calls[0][0]).toContain('WHERE user_id IS NOT NULL');
    });

    it('se queda con el nombre más reciente de cada usuario', async () => {
      // Un usuario renombrado aparece con varios user_info en audit_logs; el
      // SUBSTRING_INDEX(MAX(CONCAT(created_at,...))) elige el del último apunte.
      query.mockResolvedValueOnce([[]]);

      await listAuditUsers(mockReq(), mockRes(), mockNext());

      expect(query.mock.calls[0][0]).toContain("MAX(CONCAT(created_at, '||', user_info))");
      // …pero sin las filas impersonadas («x (vía superadmin)») si hay otras
      expect(query.mock.calls[0][0]).toContain("NOT LIKE '% (vía %)'");
    });

    it('sin actividad devuelve una lista vacía', async () => {
      query.mockResolvedValueOnce([[]]);

      const res = mockRes();
      await listAuditUsers(mockReq(), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toEqual([]);
    });

    it('un fallo de BD va a next', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));

      const next = mockNext();
      await listAuditUsers(mockReq(), mockRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  // ── Errores de BD en los listados ──────────────────────
  describe('un fallo de BD siempre va a next(err)', () => {
    it('listAuditLogs', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));

      const next = mockNext();
      await listAuditLogs(mockReq({ query: {} }), mockRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });

    it('listErrorLogs', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));

      const next = mockNext();
      await listErrorLogs(mockReq({ query: {} }), mockRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });

    it('getAdminStats', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));

      const next = mockNext();
      await getAdminStats(mockReq(), mockRes(), next);

      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });
  describe('listAccesos', () => {
    beforeEach(() => {
      jest.useFakeTimers({ now: new Date('2026-12-07T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] });
      query.mockReset();
    });
    afterEach(() => jest.useRealTimers());

    it('marca mando e inactivos (>90 días o nunca) y devuelve los reusos con su detalle', async () => {
      query
        .mockResolvedValueOnce([[
          { id: 1, username: 'jefe', roles: 'administrador,tecnico', ultimo_acceso_at: new Date('2026-12-06T08:00:00Z'), sesiones_abiertas: '2', es_mando: 1 },
          { id: 2, username: 'viejo', roles: 'tecnico', ultimo_acceso_at: new Date('2026-08-01T08:00:00Z'), sesiones_abiertas: 0, es_mando: 0 },
          { id: 3, username: 'nuevo', roles: null, ultimo_acceso_at: null, sesiones_abiertas: 0, es_mando: 0 },
        ]])
        .mockResolvedValueOnce([[
          { id: 9, user_id: 2, action: 'refresh_reutilizado', details: '{"sucesor_usado":false}' },
        ]]);

      const res = mockRes();
      await listAccesos(mockReq(), res, mockNext());

      const { usuarios, reusos, dias_inactivo } = res._json.data;
      expect(dias_inactivo).toBe(90);
      expect(usuarios.map(u => [u.username, u.es_mando, u.inactivo])).toEqual([
        ['jefe', true, false], ['viejo', false, true], ['nuevo', false, true],
      ]);
      expect(usuarios[0].roles).toEqual(['administrador', 'tecnico']);
      expect(usuarios[0].sesiones_abiertas).toBe(2);
      expect(reusos[0].details).toEqual({ sucesor_usado: false });
      // Solo activos, sesiones vivas a la hora de Node, reusos de 30 días
      expect(query.mock.calls[0][0]).toContain('u.activo = 1 AND u.deleted_at IS NULL');
      expect(query.mock.calls[0][0]).toContain('AS es_mando');
      expect(query.mock.calls[0][1]).toEqual([new Date('2026-12-07T10:00:00Z')]);
      expect(query.mock.calls[1][1]).toEqual(['refresh_reutilizado', new Date('2026-11-07T10:00:00Z')]);
    });

    it('pasa el error a next', async () => {
      query.mockRejectedValueOnce(new Error('caída'));
      const next = mockNext();
      await listAccesos(mockReq(), mockRes(), next);
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  // ── Anonimización de bajas (mapa §6.5) ─────────────────
  describe('listAnonimizacion', () => {
    it('devuelve los plazos y los avisados, sin datos de contacto', async () => {
      query.mockResolvedValueOnce([[{ id: 4, nombre: 'Ana', apellidos: 'Ruiz', borrado: 1,
        baja_at: new Date('2026-08-01T00:00:00Z'), ultimo_acceso_at: null,
        aviso_anonimizar_at: new Date('2026-12-01T00:00:00Z') }]]);
      const res = mockRes();
      await listAnonimizacion(mockReq(), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toMatchObject({ dias_baja: 90, dias_aviso: 7, dias_conservar: 90 });
      expect(res._json.data.usuarios[0]).toMatchObject({ id: 4, nombre: 'Ana', borrado: true });
      expect(res._json.data.usuarios[0]).not.toHaveProperty('dni');
    });

    it('pasa el error a next', async () => {
      query.mockRejectedValueOnce(new Error('x'));
      const next = mockNext();
      await listAnonimizacion(mockReq(), mockRes(), next);
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  describe('conservarEmpleado', () => {
    it('aplaza y lo deja en la auditoría', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 1 }]); // conservar
      query.mockResolvedValueOnce([{}]);                  // logAudit
      const res = mockRes();
      await conservarEmpleado(mockReq({ params: { id: '4' }, user: { id: 1, username: 'root' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls[0][1][1]).toBe(4);
      const audit = query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO audit_logs'));
      expect(audit[1]).toEqual(expect.arrayContaining(['conservar_datos_usuario', 'user', 4]));
    });

    it('404 si no existe o ya está anonimizado', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      const res = mockRes();
      await conservarEmpleado(mockReq({ params: { id: '4' }, user: { id: 1 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });
});
