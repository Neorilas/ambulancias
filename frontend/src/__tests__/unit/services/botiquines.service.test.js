import { describe, it, expect, vi, beforeEach } from 'vitest';
import { botiquinesService as s } from '../../../services/botiquines.service';
import { reposicionService } from '../../../services/reposicion.service';
import api from '../../../services/api';

vi.mock('../../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

describe('botiquines.service', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const m of ['get', 'post', 'put', 'delete']) api[m].mockResolvedValue({ data: { data: { ok: 1 } } });
  });

  it('list pide los activos o también los retirados', async () => {
    expect(await s.list()).toEqual({ ok: 1 });
    expect(api.get).toHaveBeenLastCalledWith('/botiquines', { params: {} });
    await s.list({ retirados: true });
    expect(api.get).toHaveBeenLastCalledWith('/botiquines', { params: { retirados: 1 } });
  });

  it('un método por endpoint', async () => {
    await s.crear({ nombre: 'x' });
    expect(api.post).toHaveBeenLastCalledWith('/botiquines', { nombre: 'x' });
    await s.get(3);
    expect(api.get).toHaveBeenLastCalledWith('/botiquines/3');
    await s.guardar(3, { activo: false });
    expect(api.put).toHaveBeenLastCalledWith('/botiquines/3', { activo: false });
    await s.almacen();
    expect(api.get).toHaveBeenLastCalledWith('/botiquines/almacen', { params: {} });
    await s.almacen('gas');
    expect(api.get).toHaveBeenLastCalledWith('/botiquines/almacen', { params: { buscar: 'gas' } });
    await s.cargar(3, { lote_id: 9, cantidad: 2 });
    expect(api.post).toHaveBeenLastCalledWith('/botiquines/3/carga', { lote_id: 9, cantidad: 2 });
    await s.devolver(3, { lote_id: 9, cantidad: 2 });
    expect(api.post).toHaveBeenLastCalledWith('/botiquines/3/devolucion', { lote_id: 9, cantidad: 2 });
    await s.descartar(3, { lote_id: 9, cantidad: 2, notas: 'roto' });
    expect(api.post).toHaveBeenLastCalledWith('/botiquines/3/descarte', { lote_id: 9, cantidad: 2, notas: 'roto' });
    await s.recontar(3, { lote_id: 9, cantidad_real: 0, notas: '' });
    expect(api.post).toHaveBeenLastCalledWith('/botiquines/3/recuento', { lote_id: 9, cantidad_real: 0, notas: '' });
    await s.paraAsignacion(70);
    expect(api.get).toHaveBeenLastCalledWith('/botiquines/para-asignacion/70');
    await s.asignar(70, 3);
    expect(api.post).toHaveBeenLastCalledWith('/botiquines/asignaciones/70', { botiquin_id: 3 });
    await s.quitar(70, 3);
    expect(api.delete).toHaveBeenLastCalledWith('/botiquines/asignaciones/70/3');
  });

  it('movimientos devuelve el cuerpo paginado entero', async () => {
    api.get.mockResolvedValue({ data: { data: [{ id: 1 }], total: 1 } });
    expect(await s.movimientos(3, { page: 2 })).toEqual({ data: [{ id: 1 }], total: 1 });
    expect(api.get).toHaveBeenLastCalledWith('/botiquines/3/movimientos', { params: { page: 2, limit: 20 } });
  });

  it('un error lleva el mensaje del backend y el estado', async () => {
    api.post.mockRejectedValue({ response: { status: 409, data: { message: 'De ese lote solo quedan 2' } } });
    await expect(s.cargar(3, {})).rejects.toMatchObject({ message: 'De ese lote solo quedan 2', status: 409 });
    api.get.mockRejectedValue({});
    await expect(s.get(3)).rejects.toThrow('No se pudo cargar el botiquín');
  });

  it('reposición de botiquines', async () => {
    api.get.mockResolvedValue({ data: { data: [{ id: 1 }] } });
    expect(await reposicionService.botiquines()).toEqual([{ id: 1 }]);
    expect(api.get).toHaveBeenLastCalledWith('/reposicion/botiquines', { params: { estado: 'pendiente' } });
    api.post.mockResolvedValue({ data: { data: { pendientes: 2 } } });
    api.delete.mockResolvedValue({ data: { data: { pendientes: 3 } } });
    await reposicionService.marcarBotiquinRepuesto(5);
    expect(api.post).toHaveBeenLastCalledWith('/reposicion/botiquines/5/repuesto');
    await reposicionService.descartarBotiquin(5);
    expect(api.post).toHaveBeenLastCalledWith('/reposicion/botiquines/5/descartado');
    await reposicionService.deshacerBotiquin(5);
    expect(api.delete).toHaveBeenLastCalledWith('/reposicion/botiquines/5/repuesto');
  });
});
