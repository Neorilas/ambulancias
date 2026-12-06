import { describe, it, expect, vi, beforeEach } from 'vitest';

const ready = vi.fn();
const detect = vi.fn();
const load = vi.fn();

vi.mock('@tensorflow/tfjs-core', () => ({ ready: (...a) => ready(...a) }));
vi.mock('@tensorflow/tfjs-backend-webgl', () => ({}));
vi.mock('@tensorflow/tfjs-backend-cpu', () => ({}));
vi.mock('@tensorflow-models/coco-ssd', () => ({ load: (...a) => load(...a) }));

// `promesa` es estado de módulo: cada caso importa el módulo de nuevo
const cargarModulo = async () => { vi.resetModules(); return import('../../../components/camera/detectorVehiculo.js'); };

describe('detectorVehiculo', () => {
  beforeEach(() => {
    ready.mockReset().mockResolvedValue();
    detect.mockReset().mockResolvedValue([{ class: 'car' }]);
    load.mockReset().mockResolvedValue({ detect });
  });

  it('detectarObjetos carga el modelo y llama a detect(fuente, 10, 0.3)', async () => {
    const { detectarObjetos } = await cargarModulo();
    const fuente = document.createElement('canvas');
    expect(await detectarObjetos(fuente)).toEqual([{ class: 'car' }]);
    expect(ready).toHaveBeenCalled();
    expect(load).toHaveBeenCalledWith(expect.objectContaining({
      base: 'lite_mobilenet_v2', modelUrl: expect.stringContaining('modelos/coco-ssd-v1/model.json'),
    }));
    expect(detect).toHaveBeenCalledWith(fuente, 10, 0.3);
  });

  it('el modelo se carga una sola vez', async () => {
    const { detectarObjetos } = await cargarModulo();
    await detectarObjetos({});
    await detectarObjetos({});
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('si la carga falla, el siguiente intento vuelve a cargar', async () => {
    const { detectarObjetos } = await cargarModulo();
    load.mockRejectedValueOnce(new Error('sin red'));
    await expect(detectarObjetos({})).rejects.toThrow('sin red');
    await expect(detectarObjetos({})).resolves.toEqual([{ class: 'car' }]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('precargarDetector empieza a cargar y se traga el error', async () => {
    const { precargarDetector } = await cargarModulo();
    load.mockRejectedValueOnce(new Error('sin red'));
    expect(() => precargarDetector()).not.toThrow();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await new Promise(r => setTimeout(r, 0));
  });

  it('precargarDetector con éxito deja el modelo listo para detectar', async () => {
    const { precargarDetector, detectarObjetos } = await cargarModulo();
    precargarDetector();
    await detectarObjetos({});
    expect(load).toHaveBeenCalledTimes(1);
  });
});
