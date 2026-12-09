import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  esAppDesactualizada, appDesactualizada, avisarAppDesactualizada, buscarActualizacion,
  recargarConVersionNueva, _reiniciar, EVENTO_APP_DESACTUALIZADA,
  instalarRecargaPorChunkViejo, CLAVE_RECARGA_CHUNK,
} from '../../../utils/appDesactualizada.js';
import { getItem, setItem, removeItem } from '../../../utils/sessionStorage.js';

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
  beforeEach(() => removeItem(CLAVE_RECARGA_CHUNK));

  it('un chunk que ya no existe recarga con la versión nueva y apunta la hora', async () => {
    ponerSW(undefined);
    const reload = vi.fn();
    window.location = { reload };
    instalarRecargaPorChunkViejo();
    window.dispatchEvent(new Event('vite:preloadError'));
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
    expect(Number(getItem(CLAVE_RECARGA_CHUNK))).toBeGreaterThan(0);
    expect(appDesactualizada()).toBe(false);
  });

  it('si ya recargó hace menos de un minuto, no recarga: enseña el aviso', async () => {
    ponerSW(undefined);
    const reload = vi.fn();
    window.location = { reload };
    setItem(CLAVE_RECARGA_CHUNK, String(Date.now() - 5_000));
    instalarRecargaPorChunkViejo();
    window.dispatchEvent(new Event('vite:preloadError'));
    await Promise.resolve();
    expect(reload).not.toHaveBeenCalled();
    expect(appDesactualizada()).toBe(true);
  });
});
