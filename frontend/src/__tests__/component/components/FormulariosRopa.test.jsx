import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    crearPrenda: vi.fn(), guardarPrenda: vi.fn(), ropaMovimiento: vi.fn(), ropaRecuento: vi.fn(),
  },
}));

import { almacenService } from '../../../services/almacen.service.js';
import {
  PrendaForm, EntradaRopaForm, EntregaRopaForm, DevolucionRopaForm, RecuentoRopaForm,
} from '../../../components/almacen/FormulariosRopa.jsx';

const lento = { timeout: 30000 };
const boton = (nombre) => screen.getByRole('button', { name: nombre });
const stock = (o = {}) => ({ XS: 0, S: 0, M: 0, L: 0, XL: 0, XXL: 0, '3XL': 0, '4XL': 0, ...o });
const PRENDA = { id: 3, nombre: 'Polo', activo: true, stock: stock({ M: 4, XL: 1 }), total: 5 };
const EMPLEADOS = [{ id: 7, nombre: 'Ana', activo: true }, { id: 8, nombre: 'Luis', activo: false }];

beforeEach(() => { vi.resetAllMocks(); });

describe('PrendaForm', () => {
  it('alta: pide nombre y llama a crearPrenda', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.crearPrenda.mockResolvedValue({ id: 9 });
    render(<PrendaForm isOpen onClose={vi.fn()} onHecho={onHecho} />);
    await user.click(boton('Añadir'));
    expect(await screen.findByText('Pon el nombre de la prenda')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Nombre/), 'Polo');
    await user.click(boton('Añadir'));
    expect(almacenService.crearPrenda).toHaveBeenCalledWith({ nombre: 'Polo' });
    expect(onHecho).toHaveBeenCalledWith({ id: 9 });
  });

  it('edición: retirar con stock avisa de lo que queda y manda activo false', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.guardarPrenda.mockResolvedValue({ id: 3 });
    render(<PrendaForm isOpen onClose={vi.fn()} prenda={PRENDA} onHecho={vi.fn()} />);
    await user.click(screen.getByLabelText(/Retirada/));
    expect(screen.getByText(/Le quedan 5/)).toBeInTheDocument();
    await user.click(boton('Guardar'));
    expect(almacenService.guardarPrenda).toHaveBeenCalledWith(3, { nombre: 'Polo', activo: false });
  });

  it('un error del backend se queda dentro', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.crearPrenda.mockRejectedValue(new Error('Ya hay una prenda «Polo»'));
    render(<PrendaForm isOpen onClose={vi.fn()} onHecho={vi.fn()} />);
    await user.type(screen.getByLabelText(/Nombre/), 'Polo');
    await user.click(boton('Añadir'));
    expect(await screen.findByText('Ya hay una prenda «Polo»')).toBeInTheDocument();
  });
});

describe('EntradaRopaForm', () => {
  it('valida talla y cantidad y manda la entrada', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.ropaMovimiento.mockResolvedValue({ id: 1 });
    render(<EntradaRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} onHecho={vi.fn()} />);
    await user.click(boton('Apuntar entrada'));
    expect(await screen.findByText('Elige la talla')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/Talla/), 'M');
    await user.click(boton('Apuntar entrada'));
    expect(await screen.findByText('Pon cuántas unidades entran')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '10');
    await user.click(boton('Apuntar entrada'));
    expect(almacenService.ropaMovimiento).toHaveBeenCalledWith({ tipo: 'entrada', prenda_id: 3, talla: 'M', cantidad: 10, notas: undefined });
  });
});

describe('EntregaRopaForm', () => {
  it('por defecto pide empleado y manda empleado_id sin destino', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.ropaMovimiento.mockResolvedValue({ id: 1 });
    render(<EntregaRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} empleados={EMPLEADOS} onHecho={vi.fn()} />);
    expect(screen.getByRole('option', { name: 'M · quedan 4' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Luis/ })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/Talla/), 'M');
    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.click(boton('Apuntar entrega'));
    expect(await screen.findByText('Elige un empleado')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Empleado'), '7');
    await user.click(boton('Apuntar entrega'));
    const datos = almacenService.ropaMovimiento.mock.calls[0][0];
    expect(datos).toMatchObject({ tipo: 'entrega', empleado_id: 7, talla: 'M', cantidad: 2 });
    expect(datos).not.toHaveProperty('destino');
  });

  it('en «Otro» manda destino sin empleado_id', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.ropaMovimiento.mockResolvedValue({ id: 1 });
    render(<EntregaRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} empleados={EMPLEADOS} onHecho={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText(/Talla/), 'M');
    await user.type(screen.getByLabelText(/Cantidad/), '1');
    await user.selectOptions(screen.getByLabelText('Empleado'), '7');
    await user.click(boton('Otro'));
    await user.type(screen.getByLabelText('Destino'), 'Evento X');
    await user.click(boton('Apuntar entrega'));
    const datos = almacenService.ropaMovimiento.mock.calls[0][0];
    expect(datos.destino).toBe('Evento X');
    expect(datos).not.toHaveProperty('empleado_id');
  });

  it('el 409 del backend se ve dentro y no cierra', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.ropaMovimiento.mockRejectedValue(new Error('De esa talla solo quedan 2'));
    render(<EntregaRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} empleados={EMPLEADOS} onHecho={onHecho} />);
    await user.selectOptions(screen.getByLabelText(/Talla/), 'M');
    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.selectOptions(screen.getByLabelText('Empleado'), '7');
    await user.click(boton('Apuntar entrega'));
    expect(await screen.findByText('De esa talla solo quedan 2')).toBeInTheDocument();
    expect(onHecho).not.toHaveBeenCalled();
  });

  it('sin empleados arranca en «Otro» con aviso', () => {
    render(<EntregaRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} empleados={[]} onHecho={vi.fn()} />);
    expect(screen.getByText(/No se pudo cargar la lista de empleados/)).toBeInTheDocument();
    expect(screen.getByLabelText('Destino')).toBeInTheDocument();
  });
});

describe('DevolucionRopaForm', () => {
  it('lista también a los de baja con «(baja)», las 8 tallas, y manda tipo devolucion', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.ropaMovimiento.mockResolvedValue({ id: 1 });
    render(<DevolucionRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} empleados={EMPLEADOS} onHecho={vi.fn()} />);
    expect(screen.getByRole('option', { name: 'Luis (baja)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '4XL' })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/Talla/), 'S');
    await user.type(screen.getByLabelText(/Cantidad/), '1');
    await user.selectOptions(screen.getByLabelText('Empleado'), '8');
    await user.click(boton('Apuntar devolución'));
    expect(almacenService.ropaMovimiento.mock.calls[0][0]).toMatchObject({ tipo: 'devolucion', empleado_id: 8, talla: 'S' });
  });

  it('con texto libre manda destino, y el 409 se queda dentro', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.ropaMovimiento.mockRejectedValue(new Error('Ese empleado solo tiene 1 de esa talla'));
    render(<DevolucionRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} empleados={EMPLEADOS} onHecho={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText(/Talla/), 'M');
    await user.type(screen.getByLabelText(/Cantidad/), '5');
    await user.click(boton('Otro'));
    await user.type(screen.getByLabelText('Destino'), 'Evento X');
    await user.click(boton('Apuntar devolución'));
    expect(almacenService.ropaMovimiento.mock.calls[0][0]).toMatchObject({ tipo: 'devolucion', destino: 'Evento X' });
    expect(await screen.findByText('Ese empleado solo tiene 1 de esa talla')).toBeInTheDocument();
  });
});

describe('RecuentoRopaForm', () => {
  it('manda solo las casillas rellenas y avisa si no hay ninguna', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.ropaRecuento.mockResolvedValue({ ajustes: [] });
    render(<RecuentoRopaForm isOpen onClose={vi.fn()} prenda={PRENDA} onHecho={vi.fn()} />);
    expect(screen.getByText('hay 4')).toBeInTheDocument();
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText('No has contado ninguna talla')).toBeInTheDocument();
    await user.type(screen.getByLabelText('M'), '3');
    await user.type(screen.getByLabelText('XL'), '0');
    await user.click(boton('Apuntar recuento'));
    expect(almacenService.ropaRecuento).toHaveBeenCalledWith(3, { tallas: { M: 3, XL: 0 }, notas: undefined });
  });
});
