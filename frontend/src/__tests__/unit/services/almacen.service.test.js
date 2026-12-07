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

describe('almacen.service: medicación (§2.13)', () => {
  beforeEach(() => vi.resetAllMocks());
  const escuchar = () => {
    const alAvisar = vi.fn();
    window.addEventListener('medicacion:avisos', alAvisar);
    return { alAvisar, quitar: () => window.removeEventListener('medicacion:avisos', alAvisar) };
  };

  it('las lecturas devuelven data y limpian los filtros vacíos', async () => {
    api.get.mockResolvedValue({ data: { data: { x: 1 } } });
    expect(await almacenService.medicamentos()).toEqual({ x: 1 });
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicamentos');
    await almacenService.medicacionUbicaciones();
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/ubicaciones', { params: {} });
    await almacenService.medicacionUbicaciones({ disponibles: true });
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/ubicaciones', { params: { disponibles: 1 } });
    await almacenService.medicacionUbicacion(4);
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/ubicaciones/4', { params: {} });
    await almacenService.medicacionUbicacion(4, { vacios: true });
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/ubicaciones/4', { params: { vacios: 1 } });
    await almacenService.medicacionCaducidades({ estado: 'pronto', ubicacion_id: '' });
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/caducidades', { params: { estado: 'pronto' } });
    await almacenService.medicacionPendientes();
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/pendientes', { params: {} });
  });

  it('el historial devuelve el cuerpo entero (con la paginación)', async () => {
    api.get.mockResolvedValue({ data: { data: [{ id: 1 }], pagination: { total: 1 } } });
    const r = await almacenService.medicacionMovimientos({ tipo: 'descartes', buscar: undefined, page: 2 });
    expect(r.pagination.total).toBe(1);
    expect(api.get).toHaveBeenLastCalledWith('/almacen/medicacion/movimientos', { params: { tipo: 'descartes', page: 2 } });
  });

  it('cada escritura llama a su ruta, devuelve datos + mensaje y avisa al menú', async () => {
    const { alAvisar, quitar } = escuchar();
    api.post.mockResolvedValue({ data: { data: { id: 7 }, message: 'Hecho' } });
    api.put.mockResolvedValue({ data: { data: { id: 7 }, message: 'Hecho' } });
    api.delete.mockResolvedValue({ data: { data: { id: 7 }, message: 'Hecho' } });
    const llamadas = [
      [() => almacenService.crearMedicamento({ nombre: 'X' }), 'post', '/almacen/medicamentos', { nombre: 'X' }],
      [() => almacenService.guardarMedicamento(3, { activo: false }), 'put', '/almacen/medicamentos/3', { activo: false }],
      [() => almacenService.anadirUbicacion({ vehicle_id: 5 }), 'post', '/almacen/medicacion/ubicaciones', { vehicle_id: 5 }],
      [() => almacenService.guardarUbicacion(2, { usa_minimo: true }), 'put', '/almacen/medicacion/ubicaciones/2', { usa_minimo: true }],
      [() => almacenService.quitarUbicacion(2), 'delete', '/almacen/medicacion/ubicaciones/2'],
      [() => almacenService.medicacionAlta(2, { cantidad: 1 }), 'post', '/almacen/medicacion/ubicaciones/2/lotes', { cantidad: 1 }],
      [() => almacenService.medicacionUso(9, { cantidad: 1 }), 'post', '/almacen/medicacion/lotes/9/uso', { cantidad: 1 }],
      [() => almacenService.medicacionDescarte(9, { motivo: 'caducidad' }), 'post', '/almacen/medicacion/lotes/9/descarte', { motivo: 'caducidad' }],
      [() => almacenService.medicacionRecuento(9, 3, 'n'), 'post', '/almacen/medicacion/lotes/9/recuento', { stock_real: 3, notas: 'n' }],
      [() => almacenService.medicacionTraslado(9, { ubicacion_id: 1 }), 'post', '/almacen/medicacion/lotes/9/traslado', { ubicacion_id: 1 }],
      [() => almacenService.medicacionFecha(9, { caducidad: '2027-01-01' }), 'post', '/almacen/medicacion/lotes/9/fecha', { caducidad: '2027-01-01' }],
      [() => almacenService.reponerMedicacion({ cantidad: 2 }), 'post', '/almacen/medicacion/reposiciones', { cantidad: 2 }],
      [() => almacenService.cerrarDescarte(5, 'motivo'), 'post', '/almacen/medicacion/descartes/5/cerrar', { motivo: 'motivo' }],
      [() => almacenService.reabrirDescarte(5), 'delete', '/almacen/medicacion/descartes/5/cerrar'],
      [() => almacenService.sembrarMedicacion({ todas_vacias: true }), 'post', '/almacen/medicacion/sembrar', { todas_vacias: true }],
    ];
    for (const [llamar, metodo, ruta, cuerpo] of llamadas) {
      const antes = alAvisar.mock.calls.length;
      const r = await llamar();
      expect(r).toEqual({ id: 7, message: 'Hecho' });
      expect(api[metodo]).toHaveBeenLastCalledWith(...(cuerpo === undefined ? [ruta] : [ruta, cuerpo]));
      expect(alAvisar.mock.calls.length).toBe(antes + 1);
    }
    quitar();
  });

  it('un error del backend sale con su mensaje y estado, y no avisa al menú', async () => {
    const { alAvisar, quitar } = escuchar();
    api.post.mockRejectedValue({ response: { status: 409, data: { message: 'De ese lote solo quedan 1' } } });
    await expect(almacenService.medicacionUso(9, { cantidad: 2 })).rejects.toMatchObject({ message: 'De ese lote solo quedan 1', status: 409 });
    expect(alAvisar).not.toHaveBeenCalled();
    api.post.mockRejectedValue({});
    await expect(almacenService.sembrarMedicacion({})).rejects.toThrow('No se pudo cargar la lista mínima');
    quitar();
  });

  it('una escritura sin data (sin cuerpo) no rompe', async () => {
    api.delete.mockResolvedValue({ data: { message: 'ok' } });
    expect(await almacenService.quitarUbicacion(1)).toEqual({ message: 'ok' });
  });
});
