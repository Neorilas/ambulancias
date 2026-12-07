'use strict';
const { query } = require('../../../config/database');
const { logAudit, logError, logAccesoSensible, _olvidarAccesos, VENTANA_ACCESO_MS } = require('../../../services/auditoria.service');
const { conContexto } = require('../../../utils/contextoPeticion.utils');

describe('auditoria.service', () => {
  beforeEach(() => query.mockReset()); // no clearAllMocks: no vacía la cola de los *Once

  // ── logAudit ───────────────────────────────────────────
  describe('logAudit', () => {
    it('inserts audit log entry', async () => {
      query.mockResolvedValueOnce([]);
      await logAudit({ userId: 1, userInfo: 'admin', action: 'login', ip: '1.1.1.1' });
      expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO audit_logs'), expect.any(Array));
    });

    it('does not throw on DB error', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));
      await expect(logAudit({ action: 'test' })).resolves.not.toThrow();
    });

    it('impersonando, anota al superadmin en user_info y en details', async () => {
      query.mockResolvedValueOnce([]);
      await conContexto({ impersonadoPor: { id: 1, username: 'findelias' } }, () =>
        logAudit({ userId: 5, userInfo: 'jlopez', action: 'update_vehicle', details: { a: 1 } }));
      const params = query.mock.calls[0][1];
      expect(params[0]).toBe(5);
      expect(params[1]).toBe('jlopez (vía findelias)');
      expect(JSON.parse(params[5])).toEqual({ a: 1, impersonado_por: { id: 1, username: 'findelias' } });
    });

    it('acepta impersonadoPor explícito (fuera del contexto de la petición)', async () => {
      query.mockResolvedValueOnce([]);
      await logAudit({ userId: 5, userInfo: 'jlopez', action: 'access_denied', impersonadoPor: { id: 1, username: 'findelias' } });
      expect(query.mock.calls[0][1][1]).toBe('jlopez (vía findelias)');
    });

    it('no se anota a sí mismo cuando la fila ya es del superadmin', async () => {
      query.mockResolvedValueOnce([]);
      await conContexto({ impersonadoPor: { id: 1, username: 'findelias' } }, () =>
        logAudit({ userId: 1, userInfo: 'findelias', action: 'impersonate_end' }));
      expect(query.mock.calls[0][1][1]).toBe('findelias');
      expect(query.mock.calls[0][1][5]).toBeNull();
    });
  });

  // ── logError ───────────────────────────────────────────
  describe('logError', () => {
    it('inserts error log entry', async () => {
      query.mockResolvedValueOnce([]);
      await logError({ method: 'POST', url: '/api/test', statusCode: 500, errorMessage: 'fail', ip: '1.1.1.1' });
      expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO error_logs'), expect.any(Array));
    });

    it('does not throw on DB error', async () => {
      query.mockRejectedValueOnce(new Error('DB down'));
      await expect(logError({ method: 'GET', statusCode: 500, ip: '1.1.1.1' })).resolves.toBe(false);
    });

    it('devuelve true si ha grabado', async () => {
      query.mockResolvedValueOnce([]);
      await expect(logError({ method: 'GET', statusCode: 500 })).resolves.toBe(true);
    });

    it('por defecto es de origen servidor y pone created_at desde Node', async () => {
      query.mockResolvedValueOnce([]);
      await logError({ method: 'GET', url: '/x', statusCode: 500, errorMessage: 'm' });
      const [sql, params] = query.mock.calls[0];
      expect(sql).not.toMatch(/NOW\(\)/);
      expect(params[0]).toBe('servidor');
      expect(params[params.length - 1]).toBeInstanceOf(Date);
    });

    it('recorta los textos a 16000 caracteres (TEXT son bytes, utf8mb4 hasta 4 por carácter)', async () => {
      query.mockResolvedValueOnce([]);
      await logError({ errorMessage: 'ñ'.repeat(30000), stackTrace: 'x'.repeat(30000) });
      const params = query.mock.calls[0][1];
      expect(params[4]).toHaveLength(16000);
      expect(params[5]).toHaveLength(16000);
    });
  });

  // Accesos a datos sensibles (mapa §6.5)
  describe('logAccesoSensible', () => {
    const req = { user: { id: 3, username: 'ana' }, ip: '1.2.3.4', headers: { 'user-agent': 'UA' } };
    const acc = { action: 'ver_recorrido', entityType: 'asignacion', entityId: 7 };
    beforeEach(() => { _olvidarAccesos(); query.mockResolvedValue([{}]); });

    it('apunta el primero con quién, qué, IP y navegador', async () => {
      expect(await logAccesoSensible(req, acc, 1000)).toBe(true);
      const p = query.mock.calls[0][1];
      expect(p.slice(0, 5)).toEqual([3, 'ana', 'ver_recorrido', 'asignacion', 7]);
      expect(p.slice(6)).toEqual(['1.2.3.4', 'UA']);
    });

    it('el mismo acceso dentro de la hora no se repite; pasada la hora, sí', async () => {
      await logAccesoSensible(req, acc, 0);
      expect(await logAccesoSensible(req, acc, VENTANA_ACCESO_MS - 1)).toBe(false);
      expect(query).toHaveBeenCalledTimes(1);
      expect(await logAccesoSensible(req, acc, VENTANA_ACCESO_MS)).toBe(true);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('otro objeto u otra persona cuentan aparte', async () => {
      await logAccesoSensible(req, acc, 0);
      expect(await logAccesoSensible(req, { ...acc, entityId: 8 }, 1)).toBe(true);
      expect(await logAccesoSensible({ ...req, user: { id: 4 } }, acc, 2)).toBe(true);
      expect(query).toHaveBeenCalledTimes(3);
    });

    it('con la memoria llena tira lo caducado y sigue apuntando', async () => {
      for (let i = 0; i < 5000; i++) await logAccesoSensible(req, { ...acc, entityId: i }, 0);
      query.mockClear();
      expect(await logAccesoSensible(req, { ...acc, entityId: 'nuevo' }, VENTANA_ACCESO_MS)).toBe(true);
      // tras la limpieza, uno reciente vuelve a contar como nuevo pasada la hora
      expect(await logAccesoSensible(req, { ...acc, entityId: 1 }, VENTANA_ACCESO_MS + 1)).toBe(true);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('con la memoria llena de accesos recientes la vacía y sigue', async () => {
      for (let i = 0; i < 5000; i++) await logAccesoSensible(req, { ...acc, entityId: i }, 10);
      query.mockClear();
      expect(await logAccesoSensible(req, { ...acc, entityId: 'otro' }, 20)).toBe(true);
      expect(await logAccesoSensible(req, { ...acc, entityId: 1 }, 30)).toBe(true);
    });

    it('no lanza aunque falte el usuario o falle la BD', async () => {
      query.mockRejectedValueOnce(new Error('x'));
      expect(await logAccesoSensible({}, acc, 0)).toBe(true);
    });
  });
});
