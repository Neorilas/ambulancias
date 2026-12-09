import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  esAppDesactualizada, appDesactualizada, avisarAppDesactualizada, buscarActualizacion,
  recargarConVersionNueva, _reiniciar, EVENTO_APP_DESACTUALIZADA,
  instalarRecargaPorChunkViejo, CLAVE_RECARGA_CHUNK, urlDelError, esChunkViejo,
} from '../../../utils/appDesactualizada.js';

const swOriginal = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
const locationOriginal = window.location;

function ponerSW(getRegistration) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true, value: getRegistration ? { getRegistration } : undefined,
  });
}

beforeEach(() => {
  _reiniciar();
});

afterEach(() => {
  if (swOriginal) Object.defineProperty(navigator, 'serviceWorker', swOriginal);
  else delete navigator.serviceWorker;
  window.location = locationOriginal;
});

describe('appDesactualizada', () => {
  it('esAppDesactualizada: cualquier 426, también con cuerpo Blob', () => {
    expect(esAppDesactualizada({ response: { status: 426, data: { code: 'APP_DESACTUALIZADA' } } })).toBe(true);
    expect(esAppDesactualizada({ response: { status: 426, data: new Blob(['{}']) } })).toBe(true);
    expect(esAppDesactualizada({ response: { status: 400, data: { code: 'APP_DESACTUALIZADA' } } })).toBe(false);
    expect(esAppDesactualizada({})).toBe(false);
    expect(esAppDesactualizada(undefined)).toBe(false);
  });

  it('avisar: marca, busca versión nueva y lanza el evento una sola vez', async () => {
    const update = vi.fn().mockResolvedValue();
    ponerSW(vi.fn().mockResolvedValue({ update }));
    const oyente = vi.fn();
    window.addEventListener(EVENTO_APP_DESACTUALIZADA, oyente);

    expect(appDesactualizada()).toBe(false);
    avisarAppDesactualizada();
    avisarAppDesactualizada();
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    expect(appDesactualizada()).toBe(true);
    expect(oyente).toHaveBeenCalledTimes(1);
    window.removeEventListener(EVENTO_APP_DESACTUALIZADA, oyente);
  });

  it('buscarActualizacion no lanza sin SW, con el registro roto ni con update fallando', async () => {
    ponerSW(undefined);
    await expect(buscarActualizacion()).resolves.toBeNull();

    ponerSW(vi.fn().mockRejectedValue(new Error('sin SW')));
    await expect(buscarActualizacion()).resolves.toBeNull();

    const reg = { update: vi.fn().mockRejectedValue(new Error('sin red')) };
    ponerSW(vi.fn().mockResolvedValue(reg));
    await expect(buscarActualizacion()).resolves.toBe(reg);
  });

  it('recargarConVersionNueva activa el SW en espera y recarga', async () => {
    const postMessage = vi.fn();
    ponerSW(vi.fn().mockResolvedValue({ update: vi.fn().mockResolvedValue(), waiting: { postMessage } }));
    const reload = vi.fn();
    delete window.location;
    window.location = { reload };

    await recargarConVersionNueva();
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).toHaveBeenCalled();
  });

  it('recargarConVersionNueva recarga aunque no haya SW', async () => {
    ponerSW(undefined);
    const reload = vi.fn();
    delete window.location;
    window.location = { reload };

    await recargarConVersionNueva();
    expect(reload).toHaveBeenCalled();
  });
});

describe('instalarRecargaPorChunkViejo', () => {
  const URL_CHUNK = 'https://app.vapss.net/assets/Almacen-D24_fP2s.js';
  const evento = (msg = `Failed to fetch dynamically imported module: ${URL_CHUNK}`) =>
    Object.assign(new Event('vite:preloadError'), { payload: new TypeError(msg) });
  const respuesta = (status, tipo) => ({ status, ok: status < 400, headers: { get: () => tipo } });
  let reload;
  let quitar;

  beforeEach(() => {
    window.sessionStorage.removeItem(CLAVE_RECARGA_CHUNK);
    ponerSW(undefined);
    reload = vi.fn();
    window.location = { reload };
    // Un listener por test: se quita al acabar.
    const add = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation((tipo, fn, o) => {
      if (tipo === 'vite:preloadError') quitar = () => window.removeEventListener(tipo, fn);
      return add(tipo, fn, o);
    });
    instalarRecargaPorChunkViejo();
  });

  afterEach(() => {
    quitar?.();
    vi.restoreAllMocks();
    delete globalThis.fetch;
  });

  it('urlDelError saca la URL del mensaje de Vite', () => {
    expect(urlDelError(new TypeError(`Failed to fetch dynamically imported module: ${URL_CHUNK}`))).toBe(URL_CHUNK);
    expect(urlDelError(new Error('Unable to preload CSS for /assets/x-1.css'))).toBe('/assets/x-1.css');
    expect(urlDelError(new Error('otra cosa'))).toBe(null);
    expect(urlDelError(undefined)).toBe(null);
  });

  it('esChunkViejo: 404 o HTML sí; JS, sin red o sin URL, no', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(respuesta(404, 'text/html'))
      .mockResolvedValueOnce(respuesta(200, 'text/html; charset=utf-8'))
      .mockResolvedValueOnce(respuesta(200, 'text/javascript'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await esChunkViejo(URL_CHUNK)).toBe(true);
    expect(await esChunkViejo(URL_CHUNK)).toBe(true);
    expect(await esChunkViejo(URL_CHUNK)).toBe(false);
    expect(await esChunkViejo(URL_CHUNK)).toBe(false);
    expect(await esChunkViejo(null)).toBe(false);
  });

  it('chunk que ya no existe: recarga y apunta la hora', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(respuesta(200, 'text/html'));
    window.dispatchEvent(evento());
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(Number(window.sessionStorage.getItem(CLAVE_RECARGA_CHUNK))).toBeGreaterThan(0);
    expect(appDesactualizada()).toBe(false);
  });

  it('fallo de red (no es un chunk viejo): ni recarga ni aviso', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    window.dispatchEvent(evento());
    await new Promise(r => setTimeout(r, 0));
    expect(reload).not.toHaveBeenCalled();
    expect(appDesactualizada()).toBe(false);
  });

  it('si ya recargó hace menos de un minuto: aviso, sin recargar', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(respuesta(404, ''));
    window.sessionStorage.setItem(CLAVE_RECARGA_CHUNK, String(Date.now() - 5_000));
    window.dispatchEvent(evento());
    await vi.waitFor(() => expect(appDesactualizada()).toBe(true));
    expect(reload).not.toHaveBeenCalled();
  });

  it('sin sessionStorage utilizable: aviso, nunca recarga (sin bucle)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(respuesta(404, ''));
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('privado'); });
    window.dispatchEvent(evento());
    await vi.waitFor(() => expect(appDesactualizada()).toBe(true));
    expect(reload).not.toHaveBeenCalled();
  });

  it('espera a que el SW nuevo se active antes de recargar', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(respuesta(404, ''));
    const oyentes = [];
    const installing = { state: 'installing', addEventListener: (_t, fn) => oyentes.push(fn) };
    ponerSW(async () => ({ update: async () => {}, installing }));
    window.dispatchEvent(evento());
    await vi.waitFor(() => expect(oyentes.length).toBe(1));
    expect(reload).not.toHaveBeenCalled();
    installing.state = 'activated';
    oyentes[0]();
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  });
});
