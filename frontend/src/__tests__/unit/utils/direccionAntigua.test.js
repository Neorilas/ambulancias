import { describe, it, expect, vi } from 'vitest';
import { esDireccionAntigua, darDeBajaServiceWorker } from '../../../utils/direccionAntigua.js';

describe('esDireccionAntigua', () => {
  it('solo con VITE_DIRECCION_ANTIGUA=true', () => {
    expect(esDireccionAntigua({ VITE_DIRECCION_ANTIGUA: 'true' })).toBe(true);
    expect(esDireccionAntigua({ VITE_DIRECCION_ANTIGUA: 'false' })).toBe(false);
    expect(esDireccionAntigua({})).toBe(false);
  });
});

describe('darDeBajaServiceWorker', () => {
  it('da de baja todos los registros y borra las cachés', async () => {
    const r1 = { unregister: vi.fn().mockResolvedValue(true) };
    const r2 = { unregister: vi.fn().mockResolvedValue(true) };
    const nav = { serviceWorker: { getRegistrations: vi.fn().mockResolvedValue([r1, r2]) } };
    const cachesApi = { keys: vi.fn().mockResolvedValue(['a', 'b']), delete: vi.fn().mockResolvedValue(true) };

    await darDeBajaServiceWorker(nav, cachesApi);

    expect(r1.unregister).toHaveBeenCalled();
    expect(r2.unregister).toHaveBeenCalled();
    expect(cachesApi.delete).toHaveBeenCalledWith('a');
    expect(cachesApi.delete).toHaveBeenCalledWith('b');
  });

  it('no falla sin service worker ni cachés', async () => {
    await expect(darDeBajaServiceWorker({}, undefined)).resolves.toBeUndefined();
  });

  it('no falla si el navegador lo rechaza', async () => {
    const nav = { serviceWorker: { getRegistrations: vi.fn().mockRejectedValue(new Error('no')) } };
    await expect(darDeBajaServiceWorker(nav, undefined)).resolves.toBeUndefined();
  });
});
