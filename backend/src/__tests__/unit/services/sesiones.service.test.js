'use strict';

const { query } = require('../../../config/database');

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn() }));
jest.mock('../../../services/push.service', () => ({ notificarSuperadmins: jest.fn().mockResolvedValue({}) }));

const { logAudit } = require('../../../services/auditoria.service');
const push = require('../../../services/push.service');
const {
  MARGEN_REUSO_MS, esReusoSospechoso, tratarReuso, marcarUltimoAcceso,
} = require('../../../services/sesiones.service');

const AHORA = new Date('2026-12-07T10:00:00Z');
const hace = (ms) => new Date(AHORA.getTime() - ms);
const fila = (extra = {}) => ({
  id: 7, user_id: 3, username: 'tec', revoked: 1, rotado_a: 8,
  revoked_at: hace(10 * 60 * 1000), ...extra,
});

/** query según el SQL: la revocación, el sucesor y el aviso previo en auditoría. */
function mockDb({ sucesorRevocado = 0, avisosPrevios = 0, revocados = 2 } = {}) {
  query.mockReset();
  query.mockImplementation(async (sql) => {
    if (sql.startsWith('UPDATE refresh_tokens')) return [{ affectedRows: revocados }];
    if (sql.startsWith('SELECT revoked FROM refresh_tokens')) return [[{ revoked: sucesorRevocado }]];
    if (sql.includes('FROM audit_logs')) return [[{ n: avisosPrevios }]];
    return [{ affectedRows: 1 }];
  });
}

describe('sesiones.service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: AHORA, doNotFake: ['nextTick', 'setImmediate'] });
  });
  afterEach(() => jest.useRealTimers());

  describe('esReusoSospechoso', () => {
    it('el margen es de 2 minutos', () => {
      expect(MARGEN_REUSO_MS).toBe(120000);
    });
    it('dentro del margen no lo es (respuesta perdida por cobertura)', () => {
      expect(esReusoSospechoso(fila({ revoked_at: hace(90 * 1000) }), AHORA)).toBe(false);
      expect(esReusoSospechoso(fila({ revoked_at: hace(MARGEN_REUSO_MS) }), AHORA)).toBe(false);
    });
    it('pasado el margen sí', () => {
      expect(esReusoSospechoso(fila({ revoked_at: hace(MARGEN_REUSO_MS + 1000) }), AHORA)).toBe(true);
    });
    it('un token revocado sin rotar (logout) o sin revocar no cuenta', () => {
      expect(esReusoSospechoso(fila({ rotado_a: null }), AHORA)).toBe(false);
      expect(esReusoSospechoso(fila({ revoked: 0 }), AHORA)).toBe(false);
      expect(esReusoSospechoso(fila({ revoked_at: null }), AHORA)).toBe(false);
      expect(esReusoSospechoso(null, AHORA)).toBe(false);
    });
  });

  describe('tratarReuso', () => {
    it('técnico con mala cobertura: reintenta con el viejo a los 90 s y no se toca ninguna sesión', async () => {
      mockDb();
      const r = await tratarReuso(fila({ revoked_at: hace(90 * 1000) }), { ip: '1.1.1.1' });
      expect(r).toBe('margen');
      expect(query).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
      expect(push.notificarSuperadmins).not.toHaveBeenCalled();
    });

    it('un token cerrado con logout no avisa', async () => {
      mockDb();
      expect(await tratarReuso(fila({ rotado_a: null }))).toBe('sin_rotar');
      expect(query).not.toHaveBeenCalled();
    });

    it('pasado el margen revoca toda la familia del usuario, audita y avisa a los superadmin', async () => {
      mockDb({ sucesorRevocado: 1 });
      const r = await tratarReuso(fila(), { ip: '2.2.2.2', userAgent: 'curl' });

      expect(r).toBe('revocada');
      const revocar = query.mock.calls.find(([sql]) => sql.startsWith('UPDATE refresh_tokens'));
      expect(revocar[0]).toContain('WHERE user_id = ? AND revoked = 0');
      expect(revocar[1]).toEqual([AHORA, 3]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        userId: 3, action: 'refresh_reutilizado', ip: '2.2.2.2', userAgent: 'curl',
        details: expect.objectContaining({
          token_id: 7, rotado_hace_min: 10, sesiones_revocadas: 2, sucesor_usado: true, avisado: true,
        }),
      }));
      expect(push.notificarSuperadmins).toHaveBeenCalledTimes(1);
      const aviso = push.notificarSuperadmins.mock.calls[0][0];
      expect(aviso.cuerpo).toContain('tec');
      expect(aviso.cuerpo).not.toContain('cobertura');
      expect(aviso.tag).toBe('sesion-robada-3');
    });

    it('si el sucesor no se usó (respuesta perdida): revoca solo el sucesor, audita y no avisa ni cierra el resto', async () => {
      mockDb({ sucesorRevocado: 0, revocados: 1 });
      const r = await tratarReuso(fila({ revoked_at: hace(3 * 3600 * 1000) }), { ip: '3.3.3.3' });

      expect(r).toBe('sucesor_revocado');
      const updates = query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE refresh_tokens'));
      expect(updates).toHaveLength(1);
      expect(updates[0][0]).toContain('WHERE id = ? AND revoked = 0');
      expect(updates[0][0]).not.toContain('user_id');
      expect(updates[0][1]).toEqual([AHORA, 8]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'refresh_reutilizado',
        details: expect.objectContaining({ sucesor_usado: false, avisado: false, sesiones_revocadas: 1 }),
      }));
      expect(push.notificarSuperadmins).not.toHaveBeenCalled();
    });

    it('agrupa: con otro aviso del mismo usuario en 24 h solo audita, sin push', async () => {
      mockDb({ avisosPrevios: 1, sucesorRevocado: 1 });
      const r = await tratarReuso(fila());
      expect(r).toBe('revocada');
      const previo = query.mock.calls.find(([sql]) => sql.includes('FROM audit_logs'));
      expect(previo[1]).toEqual([3, 'refresh_reutilizado', new Date(AHORA.getTime() - 24 * 3600 * 1000)]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        details: expect.objectContaining({ avisado: false }),
      }));
      expect(push.notificarSuperadmins).not.toHaveBeenCalled();
    });

    it('nunca lanza: un fallo de BD deja el 401 como está', async () => {
      query.mockReset();
      query.mockRejectedValue(new Error('caída'));
      await expect(tratarReuso(fila())).resolves.toBe('revocada');
    });
  });

  describe('marcarUltimoAcceso', () => {
    it('guarda la fecha de Node', async () => {
      mockDb();
      await marcarUltimoAcceso(5);
      expect(query).toHaveBeenCalledWith('UPDATE users SET ultimo_acceso_at = ? WHERE id = ?', [AHORA, 5]);
    });
    it('no lanza si falla', async () => {
      query.mockReset();
      query.mockRejectedValue(new Error('caída'));
      await expect(marcarUltimoAcceso(5)).resolves.toBeUndefined();
    });
  });
});
