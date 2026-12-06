import { describe, it, expect, vi, beforeEach } from 'vitest';
import { almacenService } from '../../../services/almacen.service';
import api from '../../../services/api';

vi.mock('../../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

describe('almacen.service', () => {
  beforeEach(() => vi.resetAllMocks());

  it('productos y producto devuelven data', async () => {
    api.get.mockResolvedValue({ data: { data: [{ id: 1 }] } });
    expect(await almacenService.productos()).toEqual([{ id: 1 }]);
    expect(api.get).toHaveBeenLastCalledWith('/almacen/productos');
    await almacenService.producto(4);
    expect(api.get).toHaveBeenLastCalledWith('/almacen/productos/4');
  });

  it('crearProducto y guardarProducto', async () => {
    api.post.mockResolvedValue({ data: { data: { id: 2 } } });
    api.put.mockResolvedValue({ data: { data: { id: 2 } } });
    expect(await almacenService.crearProducto({ nombre: 'x' })).toEqual({ id: 2 });
    expect(api.post).toHaveBeenCalledWith('/almacen/productos', { nombre: 'x' });
    await almacenService.guardarProducto(2, { nombre: 'y' });
    expect(api.put).toHaveBeenCalledWith('/almacen/productos/2', { nombre: 'y' });
  });

  it('movimiento', async () => {
    api.post.mockResolvedValue({ data: { data: { id: 1, lote_id: 3 } } });
    expect(await almacenService.movimiento({ tipo: 'salida' })).toEqual({ id: 1, lote_id: 3 });
    expect(api.post).toHaveBeenCalledWith('/almacen/movimientos', { tipo: 'salida' });
  });

  it('recuento y recuentoProducto añaden el message', async () => {
    api.post.mockResolvedValue({ data: { data: { ajuste: 1 }, message: 'hecho' } });
    expect(await almacenService.recuento(5, 10, 'nota')).toEqual({ ajuste: 1, message: 'hecho' });
    expect(api.post).toHaveBeenLastCalledWith('/almacen/lotes/5/recuento', { stock_real: 10, notas: 'nota' });
    expect(await almacenService.recuentoProducto(6, { lotes: [1], nuevos: [2], notas: 'n' }))
      .toEqual({ ajuste: 1, message: 'hecho' });
    expect(api.post).toHaveBeenLastCalledWith('/almacen/productos/6/recuento', { lotes: [1], nuevos: [2], notas: 'n' });
  });

  it('corregirCaducidad', async () => {
    api.put.mockResolvedValue({ data: { data: { id: 5 } } });
    expect(await almacenService.corregirCaducidad(5, '2027-01-01')).toEqual({ id: 5 });
    expect(api.put).toHaveBeenCalledWith('/almacen/lotes/5', { caducidad: '2027-01-01' });
  });

  it('movimientos quita los filtros vacíos y devuelve data y pagination', async () => {
    api.get.mockResolvedValue({ data: { data: [], pagination: { total: 0 } } });
    const r = await almacenService.movimientos({ producto_id: 3, tipo: '', vehicle_id: null, page: 2 });
    expect(r).toEqual({ data: [], pagination: { total: 0 } });
    expect(api.get).toHaveBeenCalledWith('/almacen/movimientos', { params: { producto_id: 3, page: 2 } });
    await almacenService.movimientos();
    expect(api.get).toHaveBeenLastCalledWith('/almacen/movimientos', { params: {} });
  });

  it('un error con message del backend lo conserva, con su status', async () => {
    api.get.mockRejectedValue({ response: { status: 404, data: { message: 'No existe' } } });
    await expect(almacenService.productos()).rejects.toMatchObject({ message: 'No existe', status: 404 });
  });

  it('un error sin message usa el de por defecto de cada función', async () => {
    api.get.mockRejectedValue(new Error('red'));
    api.post.mockRejectedValue(new Error('red'));
    await expect(almacenService.productos()).rejects.toThrow('No se pudo cargar el almacén');
    await expect(almacenService.movimiento({})).rejects.toThrow('No se pudo apuntar el movimiento');
    await expect(almacenService.movimientos()).rejects.toThrow('No se pudieron cargar los movimientos');
  });
});
