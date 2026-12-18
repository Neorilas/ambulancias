import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    ropaPrendas: vi.fn(), ropaEmpleados: vi.fn(), ropaMovimientos: vi.fn(), ropaEntregado: vi.fn(),
    crearPrenda: vi.fn(), guardarPrenda: vi.fn(), ropaMovimiento: vi.fn(), ropaRecuento: vi.fn(),
  },
}));

import { almacenService } from '../../../services/almacen.service.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import RopaAlmacen from '../../../components/almacen/RopaAlmacen.jsx';

const stock = (o = {}) => ({ XS: 0, S: 0, M: 0, L: 0, XL: 0, XXL: 0, '3XL': 0, '4XL': 0, ...o });
const POLO = { id: 3, nombre: 'Polo', activo: true, stock: stock({ M: 4, XL: 1 }), total: 5 };
const GORRA = { id: 4, nombre: 'Gorra', activo: true, stock: stock(), total: 0 };
const VIEJA = { id: 5, nombre: 'Vieja', activo: false, stock: stock(), total: 0 };
const EMPLEADOS = [{ id: 7, nombre: 'Ana', activo: true }, { id: 8, nombre: 'Luis', activo: false }];
const MOV = {
  id: 1, tipo: 'entrega', talla: 'M', cantidad: -2, destino: null, notas: 'nota', fecha: '2026-12-01T10:00:00Z',
  prenda_id: 3, prenda: 'Polo', empleado_id: 7, empleado: 'Ana', usuario: 'Admin',
};
const pagina = (data = [MOV], extra = {}) => ({ data, pagination: { total: data.length, page: 1, totalPages: 1, ...extra } });

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}
function montar(url = '/almacen?vista=ropa') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}><RopaAlmacen /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}

describe('RopaAlmacen', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    almacenService.ropaPrendas.mockResolvedValue({ tallas: [], prendas: [POLO, GORRA, VIEJA] });
    almacenService.ropaEmpleados.mockResolvedValue(EMPLEADOS);
    almacenService.ropaMovimientos.mockResolvedValue(pagina());
    almacenService.ropaEntregado.mockResolvedValue([]);
  });

  it('pinta las existencias con las 8 tallas y el total, y «Entrega» solo con stock', async () => {
    montar();
    const tabla = await screen.findByRole('table');
    for (const t of ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', 'Total']) {
      expect(within(tabla).getByText(t)).toBeInTheDocument();
    }
    expect(within(tabla).getByText('Polo')).toBeInTheDocument();
    expect(within(tabla).getByText('Gorra')).toBeInTheDocument();
    expect(within(tabla).queryByText('Vieja')).not.toBeInTheDocument();
    expect(within(tabla).getAllByRole('button', { name: 'Entrega' })).toHaveLength(1);
    expect(within(tabla).getAllByRole('button', { name: 'Devolución' })).toHaveLength(2);
    expect(within(tabla).getByText('5')).toHaveClass('font-bold');
  });

  it('«Ver retiradas» enseña las retiradas sin stock', async () => {
    montar();
    await screen.findByRole('table');
    fireEvent.click(screen.getByLabelText('Ver retiradas'));
    expect((await screen.findAllByText('Vieja')).length).toBeGreaterThan(0);
  });

  it('fallo de carga con «Reintentar» y luego vacío', async () => {
    almacenService.ropaPrendas.mockRejectedValueOnce(new Error('No se pudo cargar la ropa'));
    montar();
    expect(await screen.findByText('No se pudo cargar la ropa')).toBeInTheDocument();
    almacenService.ropaPrendas.mockResolvedValueOnce({ tallas: [], prendas: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Aún no hay prendas')).toBeInTheDocument();
  });

  it('si no cargan los empleados la pestaña sigue', async () => {
    almacenService.ropaEmpleados.mockRejectedValue(new Error('x'));
    montar();
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('una entrada abre el popup, guarda, sustituye la prenda y avisa', async () => {
    almacenService.ropaMovimiento.mockResolvedValue({
      id: 9, message: 'Entrada apuntada', prenda: { ...POLO, stock: stock({ M: 14, XL: 1 }), total: 15 },
    });
    montar();
    const tabla = await screen.findByRole('table');
    fireEvent.click(within(tabla).getAllByRole('button', { name: 'Entrada' })[0]);
    fireEvent.change(await screen.findByLabelText(/Talla/), { target: { value: 'M' } });
    fireEvent.change(screen.getByLabelText(/Cantidad/), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apuntar entrada' }));
    expect(await screen.findByText('Entrada apuntada')).toBeInTheDocument();
    expect(await within(screen.getByRole('table')).findByText('15')).toBeInTheDocument();
  });

  it('una prenda nueva se añade a la lista ordenada', async () => {
    almacenService.crearPrenda.mockResolvedValue({ id: 20, nombre: 'Chaleco', activo: true, stock: stock(), total: 0, message: 'Prenda añadida' });
    montar();
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Nueva prenda' }));
    fireEvent.change(await screen.findByLabelText(/Nombre/), { target: { value: 'Chaleco' } });
    fireEvent.click(screen.getByRole('button', { name: 'Añadir' }));
    expect(await screen.findByText('Prenda añadida')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText('Chaleco')).toBeInTheDocument();
  });

  it('si el resultado no trae prenda recarga la lista', async () => {
    almacenService.guardarPrenda.mockResolvedValue({ message: 'Prenda guardada' });
    montar();
    const tabla = await screen.findByRole('table');
    fireEvent.click(within(tabla).getByRole('button', { name: 'Polo' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(almacenService.ropaPrendas).toHaveBeenCalledTimes(2));
  });

  describe('historial', () => {
    const URL = '/almacen?vista=ropa&ropa_ver=historial';

    it('lista los movimientos con su destino y notas', async () => {
      montar(URL);
      expect(await screen.findByText('nota')).toBeInTheDocument();
      expect(screen.getByText('Ana')).toBeInTheDocument();
      expect(screen.getByText('−2')).toBeInTheDocument();
      expect(screen.getByText('1 movimiento')).toBeInTheDocument();
    });

    it('el chip «Entrega» enseña el selector; elegir empleado pide el historial y lo que tiene', async () => {
      almacenService.ropaEntregado.mockResolvedValue([
        { prenda_id: 3, prenda: 'Polo', talla: 'M', entregado: 5, devuelto: 3, neto: 2 },
      ]);
      montar(URL);
      await screen.findByText('nota');
      expect(screen.queryByLabelText('Empleado')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Entrega' }));
      const sel = await screen.findByLabelText('Empleado');
      expect(within(sel).getByRole('option', { name: 'Luis (baja)' })).toBeInTheDocument();
      fireEvent.change(sel, { target: { value: '7' } });
      expect(await screen.findByText('Tiene ahora Ana')).toBeInTheDocument();
      expect(screen.getByText('M × 2')).toBeInTheDocument();
      expect(screen.getByText('Ha devuelto 3')).toBeInTheDocument();
      expect(almacenService.ropaEntregado).toHaveBeenCalledWith('7');
      expect(almacenService.ropaMovimientos).toHaveBeenLastCalledWith({ tipo: 'entrega', empleado: '7', page: 1, limit: 50 });
    });

    it('«Devolución» también enseña el selector y cambiar de chip limpia el empleado', async () => {
      montar(`${URL}&ropa_tipo=devolucion&ropa_empleado=otros`);
      expect(await screen.findByLabelText('Empleado')).toHaveValue('otros');
      expect(await screen.findByText('Tiene ahora Otros (texto libre)')).toBeInTheDocument();
      expect(screen.getByText('No tiene nada ahora')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Entrada' }));
      await waitFor(() => expect(screen.queryByLabelText('Empleado')).not.toBeInTheDocument());
      expect(almacenService.ropaMovimientos).toHaveBeenLastCalledWith({ tipo: 'entrada', page: 1, limit: 50 });
    });

    it('un empleado que no está en la lista sale como «Empleado #id»', async () => {
      montar(`${URL}&ropa_tipo=entrega&ropa_empleado=99`);
      expect(await screen.findByText('Tiene ahora Empleado #99')).toBeInTheDocument();
    });

    it('sin movimientos lo dice', async () => {
      almacenService.ropaMovimientos.mockResolvedValueOnce(pagina([]));
      montar(URL);
      expect(await screen.findByText('No hay movimientos')).toBeInTheDocument();
    });

    it('fallo de carga: mensaje y «Reintentar», nunca «No hay movimientos»', async () => {
      almacenService.ropaMovimientos.mockRejectedValueOnce(new Error('No se pudo cargar el historial de ropa'));
      montar(URL);
      expect(await screen.findByText('No se pudo cargar el historial de ropa')).toBeInTheDocument();
      expect(screen.queryByText('No hay movimientos')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      expect(await screen.findByText('nota')).toBeInTheDocument();
    });

    it('pagina con Anterior y Siguiente', async () => {
      almacenService.ropaMovimientos.mockResolvedValue(pagina([MOV], { page: 2, totalPages: 3, hasPrev: true, hasNext: true }));
      montar(`${URL}&ropa_pagina=2`);
      await screen.findByText('Página 2 de 3');
      fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
      await waitFor(() => expect(almacenService.ropaMovimientos).toHaveBeenLastCalledWith({ page: 3, limit: 50 }));
      fireEvent.click(screen.getByRole('button', { name: 'Anterior' }));
      await waitFor(() => expect(almacenService.ropaMovimientos).toHaveBeenLastCalledWith({ page: 2, limit: 50 }));
    });

    it('cambia entre Existencias e Historial', async () => {
      montar();
      await screen.findByRole('table');
      fireEvent.click(screen.getByRole('button', { name: 'Historial' }));
      expect(await screen.findByText('nota')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Existencias' }));
      expect(await screen.findByText('Total')).toBeInTheDocument();
    });
  });
});
