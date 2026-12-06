'use strict';

const express = require('express');
const request = require('supertest');
const {
  exigirVersionMinima, tokenVersionApp, parsearVersion, compararVersiones, esAnterior, esExenta,
} = require('../../../middleware/versionApp.middleware');

function montar() {
  const app = express();
  const router = express.Router();
  router.use(exigirVersionMinima);
  router.use((_req, res) => res.json({ ok: true }));
  app.use('/api/v1', router);
  return app;
}

describe('versionApp.middleware', () => {
  const antes = process.env.APP_VERSION_MINIMA;
  afterEach(() => {
    if (antes === undefined) delete process.env.APP_VERSION_MINIMA;
    else process.env.APP_VERSION_MINIMA = antes;
  });

  describe('parsearVersion', () => {
    it.each([
      ['9.2.0', [9, 2, 0]],
      ['v10.0.1', [10, 0, 1]],
      ['9.2', [9, 2, 0]],
      ['9', [9, 0, 0]],
      [' 9.2.0-beta.1 ', [9, 2, 0]],
      ['9.2.0+build', [9, 2, 0]],
    ])('%s → %j', (texto, esperado) => {
      expect(parsearVersion(texto)).toEqual(esperado);
    });

    it.each([undefined, null, '', 'desarrollo', '9.x', 9])('%j no se entiende', (texto) => {
      expect(parsearVersion(texto)).toBeNull();
    });
  });

  it('compararVersiones compara número a número, no como texto', () => {
    expect(compararVersiones([9, 10, 0], [9, 9, 0])).toBeGreaterThan(0);
    expect(compararVersiones([9, 2, 0], [10, 0, 0])).toBeLessThan(0);
    expect(compararVersiones([9, 2, 1], [9, 2, 1])).toBe(0);
  });

  describe('esAnterior', () => {
    it('sin mínima válida no exige nada', () => {
      expect(esAnterior(undefined, '')).toBe(false);
      expect(esAnterior('1.0.0', 'cualquiera')).toBe(false);
    });
    it('con mínima: sin versión o ilegible cuenta como muy vieja', () => {
      expect(esAnterior(undefined, '9.2.0')).toBe(true);
      expect(esAnterior('desarrollo', '9.2.0')).toBe(true);
    });
    it('compara contra la mínima', () => {
      expect(esAnterior('9.1.9', '9.2.0')).toBe(true);
      expect(esAnterior('9.2.0', '9.2.0')).toBe(false);
      expect(esAnterior('9.10.0', '9.2.0')).toBe(false);
    });
  });

  it('esExenta: la ruta exacta y sus subrutas, no los prefijos parecidos', () => {
    expect(esExenta('/errores-cliente')).toBe(true);
    expect(esExenta('/auth/logout')).toBe(true);
    expect(esExenta('/csp-report')).toBe(true);
    expect(esExenta('/auth/login')).toBe(false);
    expect(esExenta('/errores-clientes')).toBe(false);
  });

  describe('en una petición', () => {
    it('sin APP_VERSION_MINIMA deja pasar todo, con o sin cabecera', async () => {
      delete process.env.APP_VERSION_MINIMA;
      await request(montar()).get('/api/v1/vehicles').expect(200);
      await request(montar()).get('/api/v1/vehicles').set('X-App-Version', '1.0.0').expect(200);
    });

    it('APP_VERSION_MINIMA en blanco tampoco exige nada', async () => {
      process.env.APP_VERSION_MINIMA = '   ';
      await request(montar()).get('/api/v1/vehicles').expect(200);
    });

    it('por debajo de la mínima → 426 APP_DESACTUALIZADA', async () => {
      process.env.APP_VERSION_MINIMA = '9.3.0';
      const res = await request(montar()).get('/api/v1/vehicles').set('X-App-Version', '9.2.0').expect(426);
      expect(res.body).toMatchObject({ success: false, code: 'APP_DESACTUALIZADA', version_minima: '9.3.0' });
    });

    it('sin cabecera y con mínima puesta → 426', async () => {
      process.env.APP_VERSION_MINIMA = '9.3.0';
      const res = await request(montar()).post('/api/v1/auth/refresh').expect(426);
      expect(res.body.code).toBe('APP_DESACTUALIZADA');
    });

    it('en la mínima o por encima pasa', async () => {
      process.env.APP_VERSION_MINIMA = '9.3.0';
      await request(montar()).get('/api/v1/vehicles').set('X-App-Version', '9.3.0').expect(200);
      await request(montar()).get('/api/v1/vehicles').set('X-App-Version', '10.0.0').expect(200);
    });

    it.each(['/errores-cliente', '/auth/logout', '/csp-report'])('%s está exenta', async (ruta) => {
      process.env.APP_VERSION_MINIMA = '99.0.0';
      await request(montar()).post(`/api/v1${ruta}`).expect(200);
    });

    it('el preflight OPTIONS no se toca', async () => {
      process.env.APP_VERSION_MINIMA = '99.0.0';
      await request(montar()).options('/api/v1/vehicles').expect(200);
    });
  });

  it('tokenVersionApp da la cabecera recortada o «-»', () => {
    expect(tokenVersionApp({ headers: { 'x-app-version': '9.2.0' } })).toBe('9.2.0');
    expect(tokenVersionApp({ headers: { 'x-app-version': 'x'.repeat(50) } })).toHaveLength(20);
    expect(tokenVersionApp({ headers: {} })).toBe('-');
    expect(tokenVersionApp({})).toBe('-');
  });
});
