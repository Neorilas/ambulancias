'use strict';

/**
 * Tests de services/limpiezaRegistros.service.js — retención de audit_logs
 * (24 meses), impersonaciones (12) y chat individual y difusiones (6), mapa §6.5.
 */

const { query } = require('../../../config/database');
const logger    = require('../../../utils/logger.utils');
const lr = require('../../../services/limpiezaRegistros.service');

const AHORA = new Date('2026-12-07T10:00:00.000Z');

describe('limpiezaRegistros.service', () => {
  beforeEach(() => { query.mockReset(); jest.clearAllMocks(); });

  it('borra auditoría a 24 meses y impersonaciones a 12, cada una con su corte', async () => {
    query.mockResolvedValue([{ affectedRows: 0 }]);
    await lr.purgarRegistros(AHORA);

    expect(query).toHaveBeenCalledTimes(4);
    const [sqlAud, pAud] = query.mock.calls[0];
    expect(sqlAud).toMatch(/DELETE FROM audit_logs WHERE created_at < \?/);
    expect(sqlAud).toMatch(/LIMIT 5000$/);
    expect(pAud[0]).toEqual(new Date('2024-12-07T10:00:00.000Z'));
    const [sqlImp, pImp] = query.mock.calls[1];
    expect(sqlImp).toBe('DELETE FROM impersonaciones WHERE inicio_at < ? LIMIT 5000');
    expect(pImp).toEqual([new Date('2025-12-07T10:00:00.000Z')]);
  });

  it('borra mensajes del chat individual (copias de difusión incluidas) y difusiones a 6 meses', async () => {
    query.mockResolvedValue([{ affectedRows: 0 }]);
    await lr.purgarRegistros(AHORA);
    const [sql, params] = query.mock.calls[2];
    expect(sql).toMatch(/^DELETE FROM chat_mensajes WHERE created_at < \?/);
    expect(sql).not.toMatch(/difusion_id/);
    expect(sql).toMatch(/conversacion_id IN \(SELECT id FROM chat_conversaciones WHERE tipo = 'administracion'\)/);
    expect(sql).toMatch(/LIMIT 5000$/);
    expect(sql).not.toMatch(/NOW\(\)/);
    expect(params).toEqual([new Date('2026-06-07T10:00:00.000Z')]);
    // Las difusiones, después de sus copias.
    expect(query.mock.calls[3]).toEqual([
      'DELETE FROM chat_difusiones WHERE created_at < ? LIMIT 5000', [new Date('2026-06-07T10:00:00.000Z')]]);
  });

  it('el chat individual también va por tandas y entra en los recuentos', async () => {
    query
      .mockResolvedValueOnce([{ affectedRows: 0 }])
      .mockResolvedValueOnce([{ affectedRows: 0 }])
      .mockResolvedValueOnce([{ affectedRows: lr.TANDA }])
      .mockResolvedValueOnce([{ affectedRows: 7 }])
      .mockResolvedValueOnce([{ affectedRows: 2 }]) // difusiones
      .mockResolvedValueOnce([{}]); // logAudit
    const r = await lr.purgarRegistros(AHORA);

    expect(r).toEqual({ auditoria: 0, impersonaciones: 0, chatIndividual: lr.TANDA + 7, difusiones: 2 });
    const [sqlLog, pLog] = query.mock.calls[5];
    expect(sqlLog).toMatch(/INSERT INTO audit_logs/);
    const det = JSON.parse(pLog[5]);
    expect(det).toMatchObject({
      chat_individual: lr.TANDA + 7, chat_difusiones: 2, corte_chat_individual: '2026-06-07T10:00:00.000Z',
    });
    expect(Object.keys(det).sort()).toEqual([
      'audit_logs', 'chat_difusiones', 'chat_individual', 'corte_audit_logs', 'corte_chat_individual',
      'corte_impersonaciones', 'impersonaciones',
    ]);
  });

  it('nunca borra las pruebas de un borrado o una anonimización', async () => {
    query.mockResolvedValue([{ affectedRows: 0 }]);
    await lr.purgarRegistros(AHORA);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toMatch(/AND action NOT IN \(\?, \?, \?, \?, \?\)/);
    expect(params.slice(1)).toEqual(['purga_retencion', 'purga_registros', 'anonimizar_usuario', 'anonimizar_postulantes', 'anonimizar_postulante']);
  });

  it('repite por tandas, y si borra algo lo deja en la auditoría con los recuentos', async () => {
    query
      .mockResolvedValueOnce([{ affectedRows: lr.TANDA }])
      .mockResolvedValueOnce([{ affectedRows: 12 }])
      .mockResolvedValueOnce([{ affectedRows: 3 }])
      .mockResolvedValueOnce([{ affectedRows: 0 }]) // chat individual
      .mockResolvedValueOnce([{ affectedRows: 0 }]) // difusiones
      .mockResolvedValueOnce([{}]); // logAudit
    const r = await lr.purgarRegistros(AHORA);

    expect(r).toEqual({ auditoria: lr.TANDA + 12, impersonaciones: 3, chatIndividual: 0, difusiones: 0 });
    const [sqlLog, pLog] = query.mock.calls[5];
    expect(sqlLog).toMatch(/INSERT INTO audit_logs/);
    expect(pLog).toEqual(expect.arrayContaining(['sistema (retención)', 'purga_registros']));
    expect(JSON.parse(pLog[5])).toMatchObject({ audit_logs: lr.TANDA + 12, impersonaciones: 3 });
    expect(logger.info).toHaveBeenCalled();
  });

  it('si falla el chat, lo ya borrado de auditoría se apunta igual', async () => {
    query
      .mockResolvedValueOnce([{ affectedRows: 4 }])
      .mockResolvedValueOnce([{ affectedRows: 0 }])
      .mockRejectedValueOnce(new Error('BD caída'))
      .mockResolvedValueOnce([{}]); // logAudit
    const r = await lr.purgarRegistros(AHORA);

    expect(r).toEqual({ auditoria: 4, impersonaciones: 0, chatIndividual: 0, difusiones: 0 });
    expect(query.mock.calls[3][0]).toMatch(/INSERT INTO audit_logs/);
    expect(logger.error).toHaveBeenCalled();
  });

  it('sin nada que borrar no apunta nada', async () => {
    query.mockResolvedValue([{ affectedRows: 0 }]);
    await lr.purgarRegistros(AHORA);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('no lanza nunca', async () => {
    query.mockRejectedValueOnce(new Error('BD caída'));
    const r = await lr.purgarRegistros(AHORA);
    expect(r).toEqual({ auditoria: 0, impersonaciones: 0, chatIndividual: 0, difusiones: 0, error: 'BD caída' });
    expect(logger.error).toHaveBeenCalled();
  });

  it('haceMeses: mismo día del mes; un 31 cae en el último día del mes corto', () => {
    expect(lr.haceMeses(24, AHORA)).toEqual(new Date('2024-12-07T10:00:00.000Z'));
    expect(lr.haceMeses(1, new Date('2026-03-31T08:00:00Z'))).toEqual(new Date('2026-02-28T08:00:00Z'));
    expect(lr.haceMeses(12, new Date('2028-02-29T00:00:00Z'))).toEqual(new Date('2027-02-28T00:00:00Z'));
  });
});
