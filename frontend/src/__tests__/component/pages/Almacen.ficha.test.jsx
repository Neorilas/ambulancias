import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    medicacionUbicaciones: vi.fn(),
    productos: vi.fn(), producto: vi.fn(), crearProducto: vi.fn(), guardarProducto: vi.fn(),
    movimiento: vi.fn(), recuento: vi.fn(), recuentoProducto: vi.fn(), corregirCaducidad: vi.fn(), movimientos: vi.fn(),
  },
}));
vi.mock('../../../services/vehicles.service.js', () => ({ vehiclesService: { list: vi.fn() } }));

import { almacenService } from '../../../services/almacen.service.js';
import { vehiclesService } from '../../../services/vehicles.service.js';
import Almacen from '../../../pages/almacen/Almacen.jsx';
import { montar } from '../../helpers/montar.jsx';

const lento = { timeout: 30000 };
const PRODUCTOS = [
  { id: 1, nombre: 'Guedel 3', presentacion: 'Unidad', tipo: 'producto', stock: 12, stock_minimo: 20, activo: true,
    proxima_caducidad: '2030-10-31', lotes_con_stock: 2, lotes_negativos: 0 },
  { id: 2, nombre: 'Adiro', presentacion: 'Pastillas', tipo: 'medicacion', stock: 5, stock_minimo: 0, activo: true,
    proxima_caducidad: '2020-01-01', lotes_con_stock: 1, lotes_negativos: 1 },
  { id: 3, nombre: 'Viejo', presentacion: 'Caja', tipo: 'producto', stock: 0, stock_minimo: 0, activo: false,
    proxima_caducidad: null, lotes_con_stock: 0, lotes_negativos: 0 },
];
const FICHA = {
  ...PRODUCTOS[0],
  lotes: [
    { id: 10, caducidad: '2030-10-31', stock: 8 },
    { id: 11, caducidad: null, stock: 4 },
    { id: 12, caducidad: '2020-01-01', stock: 0 },
    { id: 13, caducidad: '2020-02-01', stock: -2 },
  ],
  lotes_negativos: 1,
};
const MOV = (id, extra = {}) => ({
  id, tipo: 'entrada', producto: 'Guedel 3', caducidad: '2030-10-31', cantidad: 5, fecha: '2026-10-01T10:00:00Z',
  usuario: 'admin', notas: 'albarán', importado: false, ...extra,
});

describe('Almacén · ficha del producto, movimientos y popups', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    almacenService.medicacionUbicaciones.mockResolvedValue({ ubicaciones: [], dias_aviso: 30, hoy: '2026-12-07' });
    almacenService.productos.mockResolvedValue(PRODUCTOS);
    almacenService.producto.mockResolvedValue(FICHA);
    almacenService.movimientos.mockResolvedValue({ data: [MOV(1)], pagination: { total: 1, page: 1, totalPages: 1 } });
    vehiclesService.list.mockResolvedValue({ data: [{ id: 7, alias: 'UVI-03', matricula: '1234ABC' }, { id: 8, matricula: '9999ZZZ' }] });
  });

  it('la ficha enseña lotes (con negativo y vacíos), avisos y los movimientos; sus botones abren los popups', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar(<Almacen />, { ruta: '/almacen?producto=1', auth: false });
    const ficha = (await screen.findByText('Últimos movimientos')).closest('div.relative');
    expect(within(ficha).getByText(/Un lote en negativo viene del AppSheet/)).toBeInTheDocument();
    expect(within(ficha).getByText('No caduca')).toBeInTheDocument();
    expect(within(ficha).getByText('albarán')).toBeInTheDocument();

    // vacíos ocultos y mostrables
    await user.click(within(ficha).getByRole('button', { name: /Ver también los vacíos/ }));
    await user.click(within(ficha).getByRole('button', { name: 'Ocultar los vacíos' }));

    // Corregir caducidad
    await user.click(within(ficha).getAllByRole('button', { name: 'Caducidad' })[0]);
    expect(await screen.findByText('Corregir la caducidad')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));

    // Recuento de un lote
    await user.click(within(ficha).getAllByRole('button', { name: 'Recuento' })[1]);
    expect(await screen.findByText('Recuento del lote')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));

    // Salida de un lote concreto
    await user.click(within(ficha).getAllByRole('button', { name: 'Salida' })[1]);
    expect(await screen.findByText('Salida del almacén')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));

    // Editar y Entrada y Recuento del producto
    await user.click(within(ficha).getByRole('button', { name: 'Editar' }));
    expect(await screen.findByText('Editar producto')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(within(ficha).getAllByRole('button', { name: 'Entrada' })[0]);
    expect(await screen.findByText('Entrada al almacén')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(within(ficha).getAllByRole('button', { name: 'Recuento' })[0]);
    expect(await screen.findByText('Recuento del producto')).toBeInTheDocument();
  });

  it('la ficha de un producto sin existencias ni lotes lo dice, y el retirado no ofrece «Entrada»', lento, async () => {
    almacenService.producto.mockResolvedValue({ ...PRODUCTOS[2], lotes: [] });
    montar(<Almacen />, { ruta: '/almacen?producto=3', auth: false });
    expect(await screen.findByText('No queda nada de este producto')).toBeInTheDocument();
    expect(screen.getByText('Retirado')).toBeInTheDocument();
    const ficha = screen.getByText('Últimos movimientos').closest('div.relative');
    expect(within(ficha).queryByRole('button', { name: 'Entrada' })).not.toBeInTheDocument();
    expect(within(ficha).getByRole('button', { name: 'Salida' })).toBeDisabled();
  });

  it('un error al cargar la ficha se enseña dentro de ella', lento, async () => {
    almacenService.producto.mockRejectedValue(new Error('Producto inexistente'));
    montar(<Almacen />, { ruta: '/almacen?producto=99', auth: false });
    expect(await screen.findByText('Producto inexistente')).toBeInTheDocument();
  });

  it('si al abrir una salida no cargan los lotes, se avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.producto.mockRejectedValue(new Error('Sin conexión'));
    montar(<Almacen />, { ruta: '/almacen', auth: false });
    await screen.findByText('Guedel 3');
    await user.click(screen.getAllByRole('button', { name: 'Salida' })[0]);
    expect(await screen.findByText('Sin conexión')).toBeInTheDocument();
  });

  it('guardar un recuento o una caducidad recarga la lista; la respuesta con mensaje se enseña', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.recuentoProducto.mockResolvedValue({ message: 'Recuento hecho: +2' });
    almacenService.corregirCaducidad.mockResolvedValue({});
    montar(<Almacen />, { ruta: '/almacen?producto=1', auth: false });
    const ficha = (await screen.findByText('Últimos movimientos')).closest('div.relative');

    await user.click(within(ficha).getAllByRole('button', { name: 'Recuento' })[0]);
    const titulo = await screen.findByText('Recuento del producto');
    const modal = titulo.closest('div.relative');
    await user.type(within(modal).getAllByRole('textbox')[0], '9');
    await user.click(within(modal).getByRole('button', { name: 'Apuntar recuento' }));
    expect(await screen.findByText('Recuento hecho: +2')).toBeInTheDocument();
    await waitFor(() => expect(almacenService.productos.mock.calls.length).toBeGreaterThanOrEqual(2));

    await user.click(within(ficha).getAllByRole('button', { name: 'Caducidad' })[0]);
    const modalCad = (await screen.findByText('Corregir la caducidad')).closest('div.relative');
    fireEvent.change(within(modalCad).getByLabelText('Caducidad'), { target: { value: '2031-01-01' } });
    await user.click(within(modalCad).getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Caducidad corregida')).toBeInTheDocument();
  });

  it('crea un producto nuevo y lo mete en la lista ordenado', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.crearProducto.mockResolvedValue({
      id: 20, nombre: 'Aguja', presentacion: 'Unidad', tipo: 'producto', stock: 0, stock_minimo: 0, activo: true,
      proxima_caducidad: null, lotes_con_stock: 0, lotes_negativos: 0,
    });
    montar(<Almacen />, { ruta: '/almacen', auth: false });
    await screen.findByText('Guedel 3');
    await user.click(screen.getByRole('button', { name: 'Nuevo producto' }));
    const modal = (await screen.findByText('Nuevo producto', { selector: 'h2, h3, div' })).closest('div.relative');
    await user.type(within(modal).getByLabelText(/Nombre/), 'Aguja');
    await user.click(within(modal).getByRole('button', { name: 'Añadir' }));
    expect(await screen.findByText('Producto añadido')).toBeInTheDocument();
    expect(await screen.findByText('Aguja')).toBeInTheDocument();
  });

  it('filtro por tipo y por producto vacío; sin coincidencias lo dice', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar(<Almacen />, { ruta: '/almacen', auth: false });
    await screen.findByText('Guedel 3');
    await user.selectOptions(screen.getByLabelText('Tipo'), 'medicacion');
    await waitFor(() => expect(screen.queryByText('Guedel 3')).not.toBeInTheDocument());
    await user.type(screen.getByLabelText('Buscar producto'), 'zzzz');
    expect(await screen.findByText('No hay productos con estos filtros')).toBeInTheDocument();
  });

  it('un almacén sin productos lo dice', lento, async () => {
    almacenService.productos.mockResolvedValue([]);
    montar(<Almacen />, { ruta: '/almacen', auth: false });
    expect(await screen.findByText('El almacén está vacío')).toBeInTheDocument();
  });

  it('Movimientos: tabla, paginación y filtros de tipo y destino con ambulancia', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.movimientos.mockImplementation(async ({ page = 1 }) => ({
      data: [MOV(1), MOV(2, { tipo: 'salida_otros', cantidad: -3, destino: 'Botiquín', importado: true, usuario: null, caducidad: null }), MOV(3, { tipo: 'raro' })],
      pagination: { total: 120, page, totalPages: 3, hasPrev: page > 1, hasNext: page < 3 },
    }));
    montar(<Almacen />, { ruta: '/almacen?vista=movimientos', auth: false });
    expect(await screen.findByText('120 movimientos')).toBeInTheDocument();
    expect(screen.getByText('del AppSheet')).toBeInTheDocument();
    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(almacenService.movimientos.mock.lastCall[0].page).toBe(2));
    await user.click(screen.getByRole('button', { name: 'Anterior' }));
    await waitFor(() => expect(almacenService.movimientos.mock.lastCall[0].page).toBe(1));

    await user.click(screen.getByRole('button', { name: 'Salida' }));
    await user.click(screen.getByRole('button', { name: 'A ambulancia' }));
    await user.selectOptions(screen.getByLabelText('Ambulancia'), '7');
    await waitFor(() => expect(almacenService.movimientos.mock.lastCall[0]).toMatchObject({ tipo: expect.any(String) }));
    await user.click(screen.getByRole('button', { name: 'A otro sitio' }));
    await user.type(screen.getByLabelText('Buscar destino'), 'bot');
    await waitFor(() => expect(screen.getByTestId('donde')).toHaveTextContent('buscar=bot'));
    await user.click(screen.getByRole('button', { name: 'A enfermería' }));
    await user.click(screen.getByRole('button', { name: 'Todos' }));
    expect(screen.queryByLabelText('Buscar destino')).not.toBeInTheDocument();
  });

  it('Movimientos: sin resultados y con error', lento, async () => {
    almacenService.movimientos.mockResolvedValueOnce({ data: [], pagination: { total: 1, page: 1, totalPages: 1 } });
    const { unmount } = montar(<Almacen />, { ruta: '/almacen?vista=movimientos', auth: false });
    expect(await screen.findByText('No hay movimientos')).toBeInTheDocument();
    expect(screen.getByText('1 movimiento')).toBeInTheDocument();
    unmount();
    almacenService.movimientos.mockRejectedValue(new Error('Se cayó'));
    montar(<Almacen />, { ruta: '/almacen?vista=movimientos', auth: false });
    expect(await screen.findByText('Se cayó')).toBeInTheDocument();
  });

  it('si no se pueden cargar las ambulancias, el resto sigue', lento, async () => {
    vehiclesService.list.mockRejectedValue(new Error('x'));
    montar(<Almacen />, { ruta: '/almacen', auth: false });
    expect(await screen.findByText('Guedel 3')).toBeInTheDocument();
  });
});
