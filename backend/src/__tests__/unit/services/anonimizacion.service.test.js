'use strict';

/**
 * Tests de services/anonimizacion.service.js — anonimización de empleados de
 * baja (mapa §6.5). La BD va mockeada: aquí se comprueban las condiciones que
 * viajan en el SQL (a quién NO se toca) y el orden de los pasos. La prueba
 * contra MySQL de verdad está descrita en el mapa.
 */

jest.mock('../../../services/push.service', () => ({
  notificarConPermiso: jest.fn().mockResolvedValue({ enviados: 1 }),
}));
jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const push = require('../../../services/push.service');
const { logAudit } = require('../../../services/auditoria.service');
const logger = require('../../../utils/logger.utils');
const anon = require('../../../services/anonimizacion.service');

const AHORA = new Date('2026-12-07T10:00:00.000Z');
const DIA   = 24 * 3600 * 1000;

const conn = { execute: jest.fn() };

/** Comprueba que el SQL lleva todas las salvaguardas de «a quién no se toca». */
function expectSalvaguardas(sql, params) {
  expect(sql).toMatch(/u\.activo = 0/);                        // nunca un activo
  expect(sql).toMatch(/u\.anonimizado_at IS NULL/);            // ni dos veces
  expect(sql).toMatch(/u\.baja_at IS NOT NULL/);
  expect(sql).toMatch(/GREATEST\(u\.baja_at, COALESCE\(u\.ultimo_acceso_at, u\.baja_at\)\) < \?/);
  expect(sql).toMatch(/u\.conservar_hasta IS NULL OR u\.conservar_hasta < \?/);
  // Fuera quien tenga rol de mando (superadmin, administrador, gestor: §6.4)
  expect(sql).toMatch(/AND NOT EXISTS \(SELECT 1 FROM user_roles ur_d/);
  expect(sql).toMatch(/r_d\.nombre = 'superadmin'/);
  expect(sql).toMatch(/p_m\.nombre NOT IN \('trabajo_de_campo'\)/);
  expect(params.every(p => p instanceof Date)).toBe(true);
}

describe('anonimizacion.service', () => {
  beforeEach(() => {
    query.mockReset();
    transaction.mockReset();
    conn.execute.mockReset();
    jest.clearAllMocks();
    transaction.mockImplementation(async (cb) => cb(conn));
  });

  describe('pasada', () => {
    it('avisa a quien vence en 7 días con las salvaguardas y manda un push a quien administra usuarios', async () => {
      query
        .mockResolvedValueOnce([{ affectedRows: 2 }]) // avisar
        .mockResolvedValueOnce([[]]);                 // candidatos a anonimizar
      const r = await anon.pasada(AHORA);

      expect(r).toEqual({ avisados: 2, anonimizados: 0 });
      const [sql, params] = query.mock.calls[0];
      expect(sql).toMatch(/UPDATE users u SET u\.aviso_anonimizar_at = \?/);
      expect(sql).toMatch(/u\.aviso_anonimizar_at IS NULL/);
      expectSalvaguardas(sql, params);
      const [marca, corte, ahoraConservar] = params;
      expect(marca).toBe(AHORA);
      expect(AHORA - corte).toBe((anon.DIAS_BAJA - anon.DIAS_AVISO) * DIA);
      expect(ahoraConservar).toBe(AHORA);
      expect(push.notificarConPermiso).toHaveBeenCalledWith('administrar_usuarios', expect.objectContaining({
        cuerpo: expect.stringMatching(/2 empleados de baja se anonimizarán en 7 días/),
        url: '/usuarios?apartado=anonimizacion',
      }));
      expect(transaction).not.toHaveBeenCalled();
    });

    it('sin nadie que avisar no manda push', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[]]);
      await anon.pasada(AHORA);
      expect(push.notificarConPermiso).not.toHaveBeenCalled();
    });

    it('solo busca a anonimizar a quien tiene el aviso dado hace al menos 7 días', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[]]);
      await anon.pasada(AHORA);
      const [sql, params] = query.mock.calls[1];
      expect(sql).toMatch(/u\.aviso_anonimizar_at IS NOT NULL AND u\.aviso_anonimizar_at <= \?/);
      expectSalvaguardas(sql, params);
      expect(AHORA - params[0]).toBe(anon.DIAS_AVISO * DIA);
      expect(AHORA - params[1]).toBe(anon.DIAS_BAJA * DIA);
    });

    it('anonimiza en transacción: vacía datos, conserva el nombre, borra push y sesiones y audita sin datos personales', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[{ id: 7 }]]);
      conn.execute.mockResolvedValue([{ affectedRows: 1 }]);
      const r = await anon.pasada(AHORA);

      expect(r).toEqual({ avisados: 0, anonimizados: 1 });
      expect(transaction).toHaveBeenCalledTimes(1);
      const [sqlUpd, pUpd] = conn.execute.mock.calls[0];
      expect(sqlUpd).toMatch(/u\.username = CONCAT\('anon_', u\.id\)/);
      expect(sqlUpd).toMatch(/u\.dni\s+= CONCAT\('anon_', u\.id\)/);
      expect(sqlUpd).toMatch(/u\.email = NULL, u\.telefono = NULL, u\.direccion = NULL/);
      expect(sqlUpd).toMatch(/u\.password_hash = ''/);
      expect(sqlUpd).not.toMatch(/u\.nombre|u\.apellidos/);
      // El UPDATE repite las condiciones (carrera con una reactivación)
      expectSalvaguardas(sqlUpd, pUpd.slice(2));
      expect(pUpd).toHaveLength(5);
      expect(pUpd.slice(0, 2)).toEqual([AHORA, 7]);
      expect(conn.execute.mock.calls[1]).toEqual(['DELETE FROM push_subscriptions WHERE user_id = ?', [7]]);
      expect(conn.execute.mock.calls[2]).toEqual(['DELETE FROM refresh_tokens WHERE user_id = ?', [7]]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        userId: null, action: 'anonimizar_usuario', entityType: 'user', entityId: 7,
      }));
      expect(JSON.stringify(logAudit.mock.calls[0][0].details)).not.toMatch(/dni|email|telefono/);
    });

    it('si el UPDATE no toca la fila (reactivado entretanto) no borra nada ni audita', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[{ id: 7 }]]);
      conn.execute.mockResolvedValueOnce([{ affectedRows: 0 }]);
      const r = await anon.pasada(AHORA);
      expect(r.anonimizados).toBe(0);
      expect(conn.execute).toHaveBeenCalledTimes(1);
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('un fallo con un usuario no para a los demás', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]).mockResolvedValueOnce([[{ id: 7 }, { id: 8 }]]);
      transaction
        .mockRejectedValueOnce(new Error('lock wait'))
        .mockImplementationOnce(async (cb) => cb(conn));
      conn.execute.mockResolvedValue([{ affectedRows: 1 }]);
      const r = await anon.pasada(AHORA);
      expect(r.anonimizados).toBe(1);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ entityId: 8 }));
      expect(logger.error).toHaveBeenCalled();
    });

    it('no lanza nunca', async () => {
      query.mockRejectedValueOnce(new Error('BD caída'));
      const r = await anon.pasada(AHORA);
      expect(r).toEqual({ avisados: 0, anonimizados: 0, error: 'BD caída' });
    });
  });

  describe('listarAvisados', () => {
    it('da la fecha prevista: la más tardía entre plazo de baja y 7 días tras el aviso', async () => {
      query.mockResolvedValueOnce([[
        // baja vieja, avisado hoy → manda el aviso
        { id: 1, nombre: 'A', apellidos: 'B', borrado: 1,
          baja_at: new Date('2026-01-01T00:00:00Z'), ultimo_acceso_at: null,
          aviso_anonimizar_at: AHORA },
        // último acceso posterior a la baja → manda el acceso
        { id: 2, nombre: 'C', apellidos: 'D', borrado: 0,
          baja_at: new Date('2026-09-01T00:00:00Z'), ultimo_acceso_at: new Date('2026-09-10T00:00:00Z'),
          aviso_anonimizar_at: new Date('2026-12-02T00:00:00Z') },
      ]]);
      const [u1, u2] = await anon.listarAvisados();
      expect(u1).toMatchObject({ id: 1, borrado: true });
      expect(u1.fecha_prevista.getTime()).toBe(AHORA.getTime() + 7 * DIA);
      expect(u2).toMatchObject({ id: 2, borrado: false });
      expect(u2.fecha_prevista.getTime()).toBe(new Date('2026-09-10T00:00:00Z').getTime() + 90 * DIA);
      expect(query.mock.calls[0][0]).not.toMatch(/dni|email|telefono|direccion/);
    });
  });

  describe('conservar', () => {
    it('aplaza 90 días y quita el aviso, solo si no está anonimizado', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      expect(await anon.conservar(5, AHORA)).toBe(true);
      const [sql, [hasta, id]] = query.mock.calls[0];
      expect(sql).toMatch(/SET conservar_hasta = \?, aviso_anonimizar_at = NULL/);
      expect(sql).toMatch(/anonimizado_at IS NULL/);
      expect(hasta - AHORA).toBe(90 * DIA);
      expect(id).toBe(5);
    });

    it('devuelve false si no existe o ya está anonimizado', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      expect(await anon.conservar(5, AHORA)).toBe(false);
    });
  });
});
