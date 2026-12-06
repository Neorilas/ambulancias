import { describe, it, expect, vi, afterEach } from 'vitest';
import { estadoCamara, pedirCamara, navegadorActual, vigilarCamara } from '../../../utils/permisos.js';

const UA = {
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  chrome:  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone:  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
};

function ponerPermissions(valor) {
  Object.defineProperty(navigator, 'permissions', { value: valor, configurable: true });
}

describe('utils/permisos', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    ponerPermissions(undefined);
    delete navigator.mediaDevices;
  });

  describe('estadoCamara', () => {
    it.each(['granted', 'prompt', 'denied'])('devuelve %s tal cual', async (state) => {
      ponerPermissions({ query: vi.fn().mockResolvedValue({ state }) });
      expect(await estadoCamara()).toBe(state);
    });

    it('sin navigator.permissions → desconocido', async () => {
      ponerPermissions(undefined);
      expect(await estadoCamara()).toBe('desconocido');
    });

    it('si query lanza (Firefox, Safari antiguo) → desconocido', async () => {
      ponerPermissions({ query: vi.fn().mockRejectedValue(new TypeError('camera no vale')) });
      expect(await estadoCamara()).toBe('desconocido');
    });
  });

  describe('pedirCamara', () => {
    function conGetUserMedia(impl) {
      navigator.mediaDevices = { getUserMedia: vi.fn(impl) };
    }

    it('con permiso: suelta la cámara en el acto', async () => {
      const stop = vi.fn();
      conGetUserMedia(async () => ({ getTracks: () => [{ stop }, { stop }] }));
      expect(await pedirCamara()).toBe('granted');
      expect(stop).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['NotAllowedError', 'denied'],
      ['SecurityError', 'denied'],
      ['NotFoundError', 'sin-camara'],
      ['NotReadableError', 'error'],
    ])('%s → %s', async (name, esperado) => {
      conGetUserMedia(async () => { throw Object.assign(new Error('x'), { name }); });
      expect(await pedirCamara()).toBe(esperado);
    });

    it('sin mediaDevices → error', async () => {
      expect(await pedirCamara()).toBe('error');
    });
  });

  describe('navegadorActual', () => {
    it.each([
      ['samsung', 'samsung'],
      ['chrome', 'chrome'],
      ['iphone', 'ios'],
      ['firefox', 'otro'],
    ])('%s → %s', (ua, esperado) => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA[ua]);
      expect(navegadorActual()).toBe(esperado);
    });
  });

  describe('vigilarCamara', () => {
    it('avisa con el change del permiso y al volver a la pestaña; la baja lo corta', async () => {
      const status = { state: 'denied', onchange: null };
      ponerPermissions({ query: vi.fn().mockResolvedValue(status) });
      const cb = vi.fn();
      const baja = vigilarCamara(cb);
      await Promise.resolve(); await Promise.resolve();

      status.onchange();
      expect(cb).toHaveBeenCalledTimes(1);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(cb).toHaveBeenCalledTimes(2);

      baja();
      expect(status.onchange).toBeNull();
      document.dispatchEvent(new Event('visibilitychange'));
      expect(cb).toHaveBeenCalledTimes(2);
    });
  });
});
