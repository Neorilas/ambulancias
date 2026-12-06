'use strict';
const { query } = require('../../../config/database');
const { logAudit, logError } = require('../../../services/auditoria.service');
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
});
