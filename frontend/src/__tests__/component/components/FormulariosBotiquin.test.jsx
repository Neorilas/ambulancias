import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/botiquines.service.js', () => ({
  botiquinesService: {
    crear: vi.fn(), guardar: vi.fn(), almacen: vi.fn(), cargar: vi.fn(), devolver: vi.fn(), descartar: vi.fn(), recontar: vi.fn(),
  },
}));

import { botiquinesService as s } from '../../../services/botiquines.service.js';
import {
  BotiquinForm, CargaForm, DevolucionForm, DescarteForm, RecuentoForm,
} from '../../../components/botiquines/FormulariosBotiquin.jsx';

const BOT = { id: 4, nombre: 'Kick', notas: 'n' };
const LOTE = { lote_id: 11, nombre: 'Gasas', presentacion: 'Sobre', caducidad: '2026-11-01', cantidad: 4 };
const click = (nombre) => fireEvent.click(screen.getByRole('button', { name: nombre }));

describe('BotiquinForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('edita: precarga, guarda y avisa', async () => {
    s.guardar.mockResolvedValue({ id: 4 });
    const onHecho = vi.fn();
    render(<BotiquinForm isOpen onClose={vi.fn()} botiquin={BOT} onHecho={onHecho} />);
    expect(screen.getByLabelText(/Nombre/)).toHaveValue('Kick');
    fireEvent.change(screen.getByLabelText(/Nombre/), { target: { value: 'Kick 2' } });
    click('Guardar');
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(s.guardar).toHaveBeenCalledWith(4, { nombre: 'Kick 2', notas: 'n' });
  });

  it('un error del backend se queda dentro del popup', async () => {
    s.crear.mockRejectedValue(new Error('Ya hay un botiquín con ese nombre'));
    const onHecho = vi.fn();
    render(<BotiquinForm isOpen onClose={vi.fn()} onHecho={onHecho} />);
    fireEvent.change(screen.getByLabelText(/Nombre/), { target: { value: 'Kick' } });
    click('Crear');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ya hay un botiquín con ese nombre');
    expect(onHecho).not.toHaveBeenCalled();
  });
});

describe('CargaForm', () => {
  const LOTES = [
    { lote_id: 11, producto_id: 5, nombre: 'Gasas', presentacion: 'Sobre', caducidad: '2026-11-01', stock: 8 },
    { lote_id: 12, producto_id: 6, nombre: 'Venda', presentacion: 'Rollo', caducidad: null, stock: 3 },
  ];
  beforeEach(() => { vi.clearAllMocks(); s.almacen.mockResolvedValue(LOTES); });

  it('elige un lote, pone la cantidad y lo añade', async () => {
    s.cargar.mockResolvedValue({});
    const onHecho = vi.fn();
    render(<CargaForm isOpen onClose={vi.fn()} botiquin={BOT} hoy="2026-12-20" onHecho={onHecho} />);
    const lista = await screen.findByTestId('lotes-almacen');
    click('Añadir');
    expect(await screen.findByText('Elige el producto y el lote')).toBeInTheDocument();
    expect(lista).toHaveTextContent('quedan 8 en el almacén');
    expect(lista).toHaveTextContent('sin fecha');
    fireEvent.click(screen.getByText('Gasas').closest('button'));
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '9' } });
    click('Añadir');
    expect(await screen.findByText('Pon una cantidad entre 1 y 8')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '5' } });
    click('Añadir');
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(s.cargar).toHaveBeenCalledWith(4, { lote_id: 11, cantidad: 5 });
  });

  it('buscar vuelve a pedir el almacén, y sin resultados lo dice', async () => {
    render(<CargaForm isOpen onClose={vi.fn()} botiquin={BOT} hoy="2026-12-20" onHecho={vi.fn()} />);
    await screen.findByTestId('lotes-almacen');
    s.almacen.mockResolvedValue([]);
    fireEvent.change(screen.getByLabelText('Buscar producto'), { target: { value: 'zzz' } });
    expect(await screen.findByText(/No hay nada con existencias/)).toBeInTheDocument();
    expect(s.almacen).toHaveBeenLastCalledWith('zzz');
  });

  it('si el almacén no carga, enseña el error', async () => {
    s.almacen.mockRejectedValue(new Error('No se pudo cargar el almacén'));
    render(<CargaForm isOpen onClose={vi.fn()} botiquin={BOT} hoy="2026-12-20" onHecho={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar el almacén');
  });
});

describe('Devolución, descarte y recuento', () => {
  beforeEach(() => vi.clearAllMocks());

  it('devolver: valida el máximo y manda la cantidad', async () => {
    s.devolver.mockResolvedValue({});
    const onHecho = vi.fn();
    render(<DevolucionForm isOpen onClose={vi.fn()} botiquin={BOT} lote={LOTE} hoy="2026-12-20" onHecho={onHecho} />);
    expect(screen.getByLabelText('Cantidad que vuelve')).toHaveValue('4');
    fireEvent.change(screen.getByLabelText('Cantidad que vuelve'), { target: { value: '9' } });
    click('Devolver');
    expect(await screen.findByText('Pon una cantidad entre 1 y 4')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cantidad que vuelve'), { target: { value: '2' } });
    click('Devolver');
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(s.devolver).toHaveBeenCalledWith(4, { lote_id: 11, cantidad: 2 });
  });

  it('descartar: el motivo es obligatorio', async () => {
    s.descartar.mockResolvedValue({});
    const onHecho = vi.fn();
    render(<DescarteForm isOpen onClose={vi.fn()} botiquin={BOT} lote={LOTE} hoy="2026-12-20" onHecho={onHecho} />);
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '0' } });
    click('Descartar');
    expect(await screen.findByText('Pon una cantidad entre 1 y 4')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cantidad'), { target: { value: '1' } });
    click('Descartar');
    expect(await screen.findByText('Di el motivo del descarte')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'Roto' } });
    click('Descartar');
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(s.descartar).toHaveBeenCalledWith(4, { lote_id: 11, cantidad: 1, notas: 'Roto' });
  });

  it('corregir cantidad acepta 0 y rechaza lo que no es un número', async () => {
    s.recontar.mockResolvedValue({});
    const onHecho = vi.fn();
    render(<RecuentoForm isOpen onClose={vi.fn()} botiquin={BOT} lote={LOTE} hoy="2026-12-20" onHecho={onHecho} />);
    fireEvent.change(screen.getByLabelText('Cantidad que hay de verdad'), { target: { value: 'x' } });
    click('Corregir');
    expect(await screen.findByText('Pon la cantidad que has contado (0 o más)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Cantidad que hay de verdad'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Notas'), { target: { value: 'vacío' } });
    click('Corregir');
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(s.recontar).toHaveBeenCalledWith(4, { lote_id: 11, cantidad_real: 0, notas: 'vacío' });
  });
});
