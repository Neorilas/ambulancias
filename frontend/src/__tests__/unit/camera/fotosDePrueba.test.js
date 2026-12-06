import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generarFotosDePrueba } from '../../../components/camera/fotosDePrueba.js';

describe('fotosDePrueba', () => {
  let ctx, canvases;
  beforeEach(() => {
    canvases = [];
    ctx = { fillRect: vi.fn(), fillText: vi.fn(), fillStyle: '', font: '', textAlign: '' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () { canvases.push(this); return ctx; });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb, tipo) {
      cb(new Blob(['jpg'], { type: tipo }));
    });
    URL.createObjectURL = vi.fn(() => 'blob:prueba');
  });
  afterEach(() => vi.restoreAllMocks());

  it('genera un File JPEG por tipo, apaisado o vertical según landscape', async () => {
    const fotos = await generarFotosDePrueba([
      { key: 'frontal', label: 'Frontal', landscape: true },
      { key: 'cuadro', label: 'Cuadro', landscape: false },
    ]);
    expect(fotos).toHaveLength(2);
    expect(fotos[0]).toMatchObject({ tipo: 'frontal', label: 'Frontal', preview: 'blob:prueba' });
    expect(fotos[0].file).toBeInstanceOf(File);
    expect(fotos[0].file.name).toBe('frontal.jpg');
    expect(fotos[0].file.type).toBe('image/jpeg');
    const medidas = canvases.map(c => [c.width, c.height]).sort((a, b) => b[0] - a[0]);
    expect(medidas).toEqual([[1280, 720], [720, 1280]]);
    expect(ctx.fillText).toHaveBeenCalledWith('Frontal', expect.any(Number), expect.any(Number));
  });

  it('sin tipos no genera nada', async () => {
    expect(await generarFotosDePrueba([])).toEqual([]);
  });

  it('si toBlob no da imagen, rechaza', async () => {
    HTMLCanvasElement.prototype.toBlob.mockImplementation(cb => cb(null));
    await expect(generarFotosDePrueba([{ key: 'a', label: 'A', landscape: true }])).rejects.toThrow('toBlob');
  });
});
