import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../utils/calidadFoto.js', () => ({
  LADO_ANALISIS: 100,
  aGrises: vi.fn(() => 'grises'),
  medirImagen: vi.fn(() => 'metricas'),
  evaluarCalidad: vi.fn(() => ['calidad']),
}));
vi.mock('../../../utils/encuadreVehiculo.js', () => ({
  TIPOS_CON_ENCUADRE: ['frontal'],
  evaluarEncuadre: vi.fn(() => ['encuadre']),
}));
vi.mock('../../../components/camera/detectorVehiculo.js', () => ({ detectarObjetos: vi.fn() }));

import { analizarFoto } from '../../../components/camera/analizarFoto.js';
import { detectarObjetos } from '../../../components/camera/detectorVehiculo.js';
import { aGrises, medirImagen, evaluarCalidad } from '../../../utils/calidadFoto.js';
import { evaluarEncuadre } from '../../../utils/encuadreVehiculo.js';

describe('analizarFoto', () => {
  let ctx, close;
  beforeEach(() => {
    vi.clearAllMocks();
    close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1280, height: 720, close }));
    ctx = { drawImage: vi.fn(), getImageData: vi.fn(() => ({ data: [] })) };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('reduce la foto al lado de análisis y mide su calidad', async () => {
    const onCalidad = vi.fn();
    const r = await analizarFoto(new Blob(['x']), 'lateral', { onCalidad });
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 100, 56);
    expect(ctx.getImageData).toHaveBeenCalledWith(0, 0, 100, 56);
    expect(medirImagen).toHaveBeenCalledWith('grises', 100, 56);
    expect(aGrises).toHaveBeenCalled();
    expect(evaluarCalidad).toHaveBeenCalledWith('metricas', 'lateral');
    expect(onCalidad).toHaveBeenCalledWith(['calidad']);
    expect(close).toHaveBeenCalled();
    // un tipo sin encuadre no pide el detector
    expect(detectarObjetos).not.toHaveBeenCalled();
    expect(r).toEqual(['calidad']);
  });

  it('funciona sin onCalidad y con un bitmap sin close()', async () => {
    createImageBitmap.mockResolvedValue({ width: 100, height: 100 });
    await expect(analizarFoto(new Blob(['x']), 'lateral')).resolves.toEqual(['calidad']);
  });

  it('un tipo con encuadre suma los avisos del detector', async () => {
    detectarObjetos.mockResolvedValue([{ class: 'car' }]);
    const r = await analizarFoto(new Blob(['x']), 'frontal');
    expect(evaluarEncuadre).toHaveBeenCalledWith([{ class: 'car' }], 100, 56, 'frontal');
    expect(r).toEqual(['calidad', 'encuadre']);
  });

  it('si el detector falla, devuelve solo la calidad', async () => {
    detectarObjetos.mockRejectedValue(new Error('sin WebGL'));
    expect(await analizarFoto(new Blob(['x']), 'frontal')).toEqual(['calidad']);
  });
});
