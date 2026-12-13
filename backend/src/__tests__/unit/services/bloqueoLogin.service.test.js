'use strict';

const { query } = require('../../../config/database');
const { LOCKOUT } = require('../../../config/constants');
const { evaluarIntento, registrarIntento, retrasoPorFallos } = require('../../../services/bloqueoLogin.service');

const fallos = (...pares) => [pares.map(([ip_address, n]) => ({ ip_address, fallos: n }))];

describe('bloqueoLogin.service', () => {
  // mockReset y no clearAllMocks: este no drena los mockResolvedValueOnce
  beforeEach(() => query.mockReset());

  describe('por usuario + IP', () => {
    it('bloquea la IP que llega al tope', async () => {
      query.mockResolvedValueOnce(fallos(['1.1.1.1', LOCKOUT.MAX_ATTEMPTS]));
      expect(await evaluarIntento('ana', '1.1.1.1')).toEqual({ bloqueado: true, retrasoMs: 0 });
    });

    it('un fallo menos del tope deja pasar', async () => {
      query.mockResolvedValueOnce(fallos(['1.1.1.1', LOCKOUT.MAX_ATTEMPTS - 1]));
      expect(await evaluarIntento('ana', '1.1.1.1')).toEqual({ bloqueado: false, retrasoMs: 0 });
    });

    it('los fallos de una IP no bloquean a otra', async () => {
      query.mockResolvedValueOnce(fallos(['6.6.6.6', LOCKOUT.MAX_ATTEMPTS]));
      expect(await evaluarIntento('ana', '1.1.1.1')).toEqual({ bloqueado: false, retrasoMs: 0 });
    });

    it('suma las direcciones del mismo /64', async () => {
      query.mockResolvedValueOnce(fallos(['2a02:1:2:3::1', 3], ['2a02:1:2:3::2', LOCKOUT.MAX_ATTEMPTS - 3]));
      expect((await evaluarIntento('ana', '2a02:1:2:3:aaaa::9')).bloqueado).toBe(true);
    });

    it('la ventana es un instante calculado en Node, no NOW()', async () => {
      query.mockResolvedValueOnce(fallos());
      await evaluarIntento('ana', '1.1.1.1');
      const [, [username, desde]] = query.mock.calls[0];
      expect(username).toBe('ana');
      const minutos = (Date.now() - desde.getTime()) / 60000;
      expect(minutos).toBeCloseTo(LOCKOUT.DURATION_MINUTES, 1);
    });
  });

  describe('tope global del usuario', () => {
    const repartidos = (total) => fallos(
      ...Array.from({ length: total }, (_, i) => [`9.9.${i}.1`, 1])
    );

    it('el retraso crece y tiene techo', () => {
      const { MAX_GLOBAL, MAX_ATTEMPTS, RETRASO_BASE_MS, RETRASO_MAX_MS } = LOCKOUT;
      expect(retrasoPorFallos(MAX_GLOBAL - 1)).toBe(0);
      expect(retrasoPorFallos(MAX_GLOBAL)).toBe(RETRASO_BASE_MS);
      expect(retrasoPorFallos(MAX_GLOBAL + MAX_ATTEMPTS)).toBe(RETRASO_BASE_MS * 2);
      expect(retrasoPorFallos(1e6)).toBe(RETRASO_MAX_MS);
    });

    it('frena a una IP nueva, pero nunca la bloquea', async () => {
      query.mockResolvedValueOnce(repartidos(200));
      query.mockResolvedValueOnce([[]]);
      expect(await evaluarIntento('ana', '1.1.1.1'))
        .toEqual({ bloqueado: false, retrasoMs: LOCKOUT.RETRASO_MAX_MS });
    });

    it('no frena a una IP desde la que ese usuario ya entró', async () => {
      query.mockResolvedValueOnce(repartidos(200));
      query.mockResolvedValueOnce([[{ ip_address: '2a02:1:2:3::7' }]]);
      expect(await evaluarIntento('ana', '2a02:1:2:3::8')).toEqual({ bloqueado: false, retrasoMs: 0 });
      expect(query.mock.calls[1][0]).toContain('success = 1');
    });

    it('la IP conocida se bloquea igual si los fallos son suyos', async () => {
      query.mockResolvedValueOnce(fallos(['1.1.1.1', LOCKOUT.MAX_ATTEMPTS]));
      expect((await evaluarIntento('ana', '1.1.1.1')).bloqueado).toBe(true);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });

  it('registrarIntento guarda la IP completa y recorta el user agent', async () => {
    query.mockResolvedValueOnce([]);
    await registrarIntento('ana', '2a02:1:2:3::7', 'x'.repeat(600), false);
    expect(query.mock.calls[0][1]).toEqual(['ana', '2a02:1:2:3::7', 0, 'x'.repeat(500)]);
  });
});
