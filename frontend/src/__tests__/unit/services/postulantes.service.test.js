import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { postulantesService } from '../../../services/postulantes.service';
import api from '../../../services/api';
import { SUBIDA_FOTO_TIMEOUT_MS } from '../../../utils/subidaFotos';

vi.mock('../../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}));

describe('postulantes.service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('listar, obtener y buzon van a su endpoint', async () => {
    api.get.mockResolvedValueOnce({ data: { data: { items: [], total: 0 } } });
    expect(await postulantesService.listar({ q: 'ana', page: 2 })).toEqual({ items: [], total: 0 });
    expect(api.get).toHaveBeenCalledWith('/postulantes', { params: { q: 'ana', page: 2 } });

    api.get.mockResolvedValueOnce({ data: { data: { id: 4 } } });
    expect(await postulantesService.obtener(4)).toEqual({ id: 4 });
    expect(api.get).toHaveBeenLastCalledWith('/postulantes/4');

    api.get.mockResolvedValueOnce({ data: { data: { configurado: true } } });
    expect(await postulantesService.buzon()).toEqual({ configurado: true });
    expect(api.get).toHaveBeenLastCalledWith('/postulantes/buzon');
  });

  it('actualizar y anonimizar devuelven la ficha; el mensaje del backend llega al error', async () => {
    api.patch.mockResolvedValueOnce({ data: { data: { id: 4, estado: 'contactado' } } });
    expect(await postulantesService.actualizar(4, { estado: 'contactado' })).toEqual({ id: 4, estado: 'contactado' });
    expect(api.patch).toHaveBeenCalledWith('/postulantes/4', { estado: 'contactado' });

    api.patch.mockRejectedValueOnce({ response: { status: 409, data: { message: 'Está anonimizado' } } });
    await expect(postulantesService.actualizar(4, {})).rejects.toMatchObject({ message: 'Está anonimizado', status: 409 });
    api.patch.mockRejectedValueOnce(new Error('red'));
    await expect(postulantesService.actualizar(4, {})).rejects.toMatchObject({ message: 'No se pudo guardar' });

    api.post.mockResolvedValueOnce({ data: { data: { id: 4, anonimizado_at: 'x' } } });
    expect(await postulantesService.anonimizar(4)).toEqual({ id: 4, anonimizado_at: 'x' });
    expect(api.post).toHaveBeenCalledWith('/postulantes/4/anonimizar');
    api.post.mockRejectedValueOnce(new Error('red'));
    await expect(postulantesService.anonimizar(4)).rejects.toMatchObject({ message: 'No se pudo anonimizar' });
  });

  it('reextraer devuelve la ficha y traduce el error', async () => {
    api.post.mockResolvedValueOnce({ data: { data: { id: 4, nombre: 'Ana' } } });
    expect(await postulantesService.reextraer(4)).toEqual({ id: 4, nombre: 'Ana' });
    expect(api.post).toHaveBeenCalledWith('/postulantes/4/reextraer');
    api.post.mockRejectedValueOnce({ response: { status: 409, data: { message: 'Está anonimizado' } } });
    await expect(postulantesService.reextraer(4)).rejects.toMatchObject({ message: 'Está anonimizado', status: 409 });
    api.post.mockRejectedValueOnce(new Error('red'));
    await expect(postulantesService.reextraer(4)).rejects.toMatchObject({ message: 'No se pudieron volver a sacar los datos' });
  });

  it('revisarBuzon usa el timeout largo', async () => {
    api.post.mockResolvedValueOnce({ data: { data: { ultima: { ok: true } } } });
    expect(await postulantesService.revisarBuzon()).toEqual({ ultima: { ok: true } });
    expect(api.post).toHaveBeenCalledWith('/postulantes/buzon/revisar', {}, { timeout: SUBIDA_FOTO_TIMEOUT_MS });

    api.post.mockRejectedValueOnce({ response: { status: 409, data: { message: 'No configurado' } } });
    await expect(postulantesService.revisarBuzon()).rejects.toMatchObject({ message: 'No configurado' });
    api.post.mockRejectedValueOnce(new Error('red'));
    await expect(postulantesService.revisarBuzon()).rejects.toMatchObject({ message: 'No se pudo revisar el buzón' });
  });

  it('vistaCv pide los bytes con ?vista=1 y un fallo da un mensaje propio', async () => {
    const bytes = new ArrayBuffer(4);
    api.get.mockResolvedValueOnce({ data: bytes });
    expect(await postulantesService.vistaCv({ id: 4 }, { id: 9 })).toBe(bytes);
    expect(api.get).toHaveBeenCalledWith('/postulantes/4/adjuntos/9/descarga', { params: { vista: 1 }, responseType: 'arraybuffer' });
    api.get.mockRejectedValueOnce({ response: { status: 404 } });
    await expect(postulantesService.vistaCv({ id: 4 }, { id: 9 })).rejects.toMatchObject({ message: 'No se pudo cargar el CV', status: 404 });
  });

  it('corregir, listarCorrecciones y marcarCorreccion', async () => {
    api.post.mockResolvedValueOnce({ data: { data: { id: 4 } } });
    expect(await postulantesService.corregir(4, { campo: 'email', motivo: 'x' })).toEqual({ id: 4 });
    expect(api.post).toHaveBeenCalledWith('/postulantes/4/correcciones', { campo: 'email', motivo: 'x' });
    api.post.mockRejectedValueOnce({ response: { status: 409, data: { message: 'Anonimizado' } } });
    await expect(postulantesService.corregir(4, {})).rejects.toMatchObject({ message: 'Anonimizado' });
    api.post.mockRejectedValueOnce(new Error('red'));
    await expect(postulantesService.corregir(4, {})).rejects.toMatchObject({ message: 'No se pudo apuntar la corrección' });

    api.get.mockResolvedValueOnce({ data: { data: { items: [], pendientes: 2 } } });
    expect(await postulantesService.listarCorrecciones({ revisada: '0' })).toEqual({ items: [], pendientes: 2 });
    expect(api.get).toHaveBeenLastCalledWith('/postulantes/correcciones', { params: { revisada: '0' } });

    api.patch.mockResolvedValueOnce({ data: { data: { id: 3, revisada: true } } });
    expect(await postulantesService.marcarCorreccion(3, true)).toEqual({ id: 3, revisada: true });
    expect(api.patch).toHaveBeenLastCalledWith('/postulantes/correcciones/3', { revisada: true });
    api.patch.mockRejectedValueOnce(new Error('red'));
    await expect(postulantesService.marcarCorreccion(3, true)).rejects.toMatchObject({ message: 'No se pudo actualizar el aviso' });
  });

  describe('descargarCv', () => {
    let crear, soltar;
    beforeEach(() => {
      vi.useFakeTimers();
      crear = vi.fn(() => 'blob:cv');
      soltar = vi.fn();
      global.URL.createObjectURL = crear;
      global.URL.revokeObjectURL = soltar;
    });
    afterEach(() => vi.useRealTimers());

    it('pide el blob con el token y lo entrega al navegador con el nombre seguro, y lo suelta', async () => {
      api.get.mockResolvedValueOnce({ data: new Blob(['%PDF-']) });
      const clics = [];
      const original = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { clics.push(this.download); };

      await postulantesService.descargarCv({ id: 4, nombre: 'María Peñalara' }, { id: 9, tipo: 'pdf' });
      HTMLAnchorElement.prototype.click = original;

      expect(api.get).toHaveBeenCalledWith('/postulantes/4/adjuntos/9/descarga', { responseType: 'blob' });
      expect(clics).toEqual(['CV_Maria_Penalara_4.pdf']);
      expect(crear).toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(soltar).toHaveBeenCalledWith('blob:cv');
    });

    it('un fallo se explica; el JSON de error de un blob también', async () => {
      api.get.mockRejectedValueOnce({ response: { status: 404, data: { text: async () => JSON.stringify({ message: 'Adjunto no encontrado' }) } } });
      await expect(postulantesService.descargarCv({ id: 4 }, { id: 9 })).rejects.toMatchObject({ message: 'Adjunto no encontrado', status: 404 });
      api.get.mockRejectedValueOnce({ response: { status: 500, data: { text: async () => 'no es json' } } });
      await expect(postulantesService.descargarCv({ id: 4 }, { id: 9 })).rejects.toMatchObject({ message: 'No se pudo descargar el CV' });
      expect(crear).not.toHaveBeenCalled();
    });
  });
});
