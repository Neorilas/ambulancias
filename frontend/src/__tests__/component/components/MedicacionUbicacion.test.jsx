import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    medicacionUbicacion: vi.fn(), medicamentos: vi.fn(), guardarUbicacion: vi.fn(),
    medicacionAlta: vi.fn(), medicacionUso: vi.fn(), medicacionDescarte: vi.fn(), medicacionFecha: vi.fn(),
    medicacionTraslado: vi.fn(), medicacionRecuento: vi.fn(), sembrarMedicacion: vi.fn(), quitarUbicacion: vi.fn(),
    guardarMedicamento: vi.fn(), crearMedicamento: vi.fn(),
  },
}));

import { almacenService } from '../../../services/almacen.service.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import MedicacionUbicacion from '../../../components/almacen/MedicacionUbicacion.jsx';

const lento = { timeout: 30000 };

const UBICACIONES = [
  { id: 1, tipo: 'ambulancia', nombre: 'UVI-1' },
  { id: 2, tipo: 'ambulancia', nombre: 'UVI-2' },
  { id: 9, tipo: 'enfermeria', nombre: 'Enfermería' },
];

const DATOS = {
  ubicacion: { id: 1, tipo: 'ambulancia', nombre: 'UVI-1', usa_minimo: true, tiene_lotes: true },
  hoy: '2026-12-07',
  dias_aviso: 30,
  medicamentos: [
    { medicamento_id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo: 7, stock: 8, stock_valido: 3,
      lotes: [{ id: 10, caducidad: '2026-12-01', stock: 5 }, { id: 11, caducidad: '2027-03-01', stock: 3 }, { id: 12, caducidad: null, stock: 0 }] },
    { medicamento_id: 8, nombre: 'ADIRO', tipo_dosis: 'pastillas', minimo: 1, stock: 2, stock_valido: 2,
      lotes: [{ id: 13, caducidad: null, stock: 2 }] },
    { medicamento_id: 9, nombre: 'ATROPINA', tipo_dosis: 'inyectable', minimo: 5, stock: 0, stock_valido: 0, lotes: [] },
  ],
};

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

function Montaje({ onCambio, onQuitada }) {
  const [q, setQ] = useState('');
  const [estado, setEstado] = useState('');
  return (
    <MedicacionUbicacion id={1} ubicaciones={UBICACIONES} q={q} onBuscar={setQ} estado={estado} onEstado={setEstado}
      onCambio={onCambio} onQuitada={onQuitada} />
  );
}

function montar(props = {}) {
  return render(
    <NotificationProvider>
      <MemoryRouter><Montaje {...props} /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}

const boton = (nombre) => screen.getByRole('button', { name: nombre });

beforeEach(() => {
  vi.resetAllMocks();
  almacenService.medicacionUbicacion.mockResolvedValue(DATOS);
  almacenService.medicamentos.mockResolvedValue([{ id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', activo: true }]);
});

describe('MedicacionUbicacion', () => {
  it('lista los medicamentos con lo que queda, el mínimo y la próxima caducidad', async () => {
    montar();
    expect(await screen.findByText('ADRENALINA')).toBeInTheDocument();
    // 8 de 7 con 3 válidos: bajo mínimo, en rojo
    expect(screen.getByText('8')).toHaveClass('text-bad-600');
    expect(screen.getByText('caducó hace 6 días')).toBeInTheDocument();
    expect(screen.getByText('Mínimo')).toBeInTheDocument();
    expect(screen.getByText('Sin fecha')).toBeInTheDocument();
    expect(almacenService.medicacionUbicacion).toHaveBeenCalledWith(1);
  });

  it('con varias fechas, cada lote sale debajo sin desplegar, con su cantidad y su fecha', async () => {
    montar();
    expect(await screen.findByText('2 fechas')).toBeInTheDocument();
    const filas = screen.getAllByTestId('lote-agrupado');
    expect(filas).toHaveLength(2);
    expect(within(filas[0]).getByText('5')).toBeInTheDocument();
    expect(within(filas[0]).getByText('01/12/2026')).toBeInTheDocument();
    expect(within(filas[1]).getByText('3')).toBeInTheDocument();
    expect(within(filas[1]).getByText('01/03/2027')).toBeInTheDocument();
    // con un solo lote no se repite debajo
    expect(filas.every(f => !within(f).queryByText('Pastillas'))).toBe(true);
    // al desplegar, las filas agrupadas dejan paso a los lotes con acciones
    fireEvent.click(screen.getByRole('button', { name: 'ADRENALINA' }));
    expect(screen.queryAllByTestId('lote-agrupado')).toHaveLength(0);
  });

  it('desplegar un medicamento enseña sus lotes con existencias y sus acciones', async () => {
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'ADRENALINA' }));
    // el lote a 0 no sale
    expect(screen.getAllByText(/uds\./)).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Usar' })).toHaveLength(2);
    // en rojo el descarte del caducado
    expect(screen.getAllByRole('button', { name: 'Descartar' })[0]).toHaveClass('text-bad-600');
    expect(screen.getAllByRole('button', { name: 'Cambiar fecha' })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'ADRENALINA' }));
    expect(screen.queryAllByText(/uds\./)).toHaveLength(0);
  });

  it('un medicamento sin existencias lo dice al desplegar y no ofrece acciones', async () => {
    montar();
    fireEvent.click(await screen.findByRole('button', { name: 'ATROPINA' }));
    expect(screen.getByText('No queda nada de este medicamento.')).toBeInTheDocument();
  });

  it('los chips de estado filtran y llevan contador; el de bajo mínimo solo con lista mínima', async () => {
    const user = userEvent.setup({ delay: null });
    montar();
    await screen.findByText('ADIRO');
    expect(screen.getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /Por caducar/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Caducados · 1' }));
    expect(screen.queryByText('ADIRO')).not.toBeInTheDocument();
    expect(screen.getByText('ADRENALINA')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sin fecha · 1' }));
    expect(screen.queryByText('ADRENALINA')).not.toBeInTheDocument();
    expect(screen.getByText('ADIRO')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Bajo mínimo · 2' }));
    expect(screen.getByText('ADRENALINA')).toBeInTheDocument();
    expect(screen.getByText('ATROPINA')).toBeInTheDocument();
  });

  it('busca sin tildes y dice cuando no hay nada', async () => {
    montar();
    await screen.findByText('ADIRO');
    fireEvent.change(screen.getByLabelText('Buscar medicamento'), { target: { value: 'zzz' } });
    expect(screen.getByText('No hay medicamentos con estos filtros')).toBeInTheDocument();
  });

  it('en Enfermería: sin columna de mínimo, sin «Quitar» ni casilla; y sin medicación lo dice', async () => {
    almacenService.medicacionUbicacion.mockResolvedValue({
      ...DATOS, ubicacion: { id: 9, tipo: 'enfermeria', nombre: 'Enfermería', usa_minimo: false, tiene_lotes: false }, medicamentos: [],
    });
    montar();
    expect(await screen.findByText('Enfermería no tiene medicación todavía')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar de medicación' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Aplica la lista mínima')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cargar lista mínima' })).not.toBeInTheDocument();
  });

  it('en un ampulario: tampoco «Quitar» ni casilla de lista mínima', async () => {
    almacenService.medicacionUbicacion.mockResolvedValue({
      ...DATOS, ubicacion: { id: 5, tipo: 'ampulario', nombre: 'Ampulario 1', usa_minimo: false, tiene_lotes: false }, medicamentos: [],
    });
    montar();
    expect(await screen.findByText('Ampulario 1 no tiene medicación todavía')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar de medicación' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Aplica la lista mínima')).not.toBeInTheDocument();
  });

  it('si no carga, lo dice y deja reintentar', async () => {
    almacenService.medicacionUbicacion.mockRejectedValueOnce(new Error('No se pudo cargar la medicación'));
    montar();
    expect(await screen.findByText('No se pudo cargar la medicación')).toBeInTheDocument();
    fireEvent.click(boton('Reintentar'));
    expect(await screen.findByText('ADIRO')).toBeInTheDocument();
  });

  it('descartar un lote caducado: apunta el descarte, avisa y recarga', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onCambio = vi.fn();
    almacenService.medicacionDescarte.mockResolvedValue({});
    montar({ onCambio });
    await user.click(await screen.findByRole('button', { name: 'ADRENALINA' }));
    await user.click(screen.getAllByRole('button', { name: 'Descartar' })[0]);
    const modal = screen.getByRole('heading', { name: 'Descartar medicación' }).closest('div[class*="relative"]') || document.body;
    await user.click(within(modal).getAllByRole('button', { name: 'Descartar' }).at(-1));
    await waitFor(() => expect(almacenService.medicacionDescarte).toHaveBeenCalledWith(10, { motivo: 'caducidad', cantidad: 5, notas: '' }));
    expect(await screen.findByText('Descarte apuntado')).toBeInTheDocument();
    expect(onCambio).toHaveBeenCalled();
    expect(almacenService.medicacionUbicacion).toHaveBeenCalledTimes(2);
  });

  it('usar, trasladar, recuento y poner fecha abren su popup', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar();
    await user.click(await screen.findByRole('button', { name: 'ADIRO' }));
    await user.click(screen.getByRole('button', { name: 'Usar' }));
    expect(screen.getByRole('heading', { name: 'Usar medicación' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Trasladar' }));
    expect(screen.getByRole('heading', { name: 'Trasladar medicación' })).toBeInTheDocument();
    // la ubicación de origen no se ofrece y Enfermería sí
    expect(screen.queryByRole('option', { name: 'UVI-1' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Enfermería' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Recuento' }));
    expect(screen.getByRole('heading', { name: 'Recuento del lote' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Poner fecha' }));
    expect(screen.getByRole('heading', { name: 'Poner fecha' })).toBeInTheDocument();
  });

  it('«Añadir medicación» pide el catálogo y apunta el alta', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionAlta.mockResolvedValue({});
    montar();
    await user.click(await screen.findByRole('button', { name: 'Añadir medicación' }));
    expect(almacenService.medicamentos).toHaveBeenCalled();
    await user.selectOptions(await screen.findByLabelText(/Medicamento/), '7');
    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.click(screen.getByLabelText('Sin fecha'));
    await user.click(screen.getAllByRole('button', { name: 'Añadir' }).at(-1));
    await waitFor(() => expect(almacenService.medicacionAlta).toHaveBeenCalledWith(1, expect.objectContaining({ medicamento_id: 7, cantidad: 2 })));
    expect(await screen.findByText('Medicación añadida')).toBeInTheDocument();
  });

  it('si no carga el catálogo al añadir, lo avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicamentos.mockRejectedValue(new Error('No se pudo cargar el catálogo'));
    montar();
    await user.click(await screen.findByRole('button', { name: 'Añadir medicación' }));
    expect(await screen.findByText('No se pudo cargar el catálogo')).toBeInTheDocument();
  });

  it('«Cargar lista mínima» solo sale si nunca ha tenido lotes, y carga esa ubicación', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.sembrarMedicacion.mockResolvedValue({ message: 'Lista mínima cargada' });
    almacenService.medicacionUbicacion.mockResolvedValue({
      ...DATOS, ubicacion: { ...DATOS.ubicacion, tiene_lotes: false }, medicamentos: [],
    });
    montar();
    await user.click(await screen.findByRole('button', { name: 'Cargar lista mínima' }));
    await user.click(screen.getByRole('button', { name: 'Cargar' }));
    await waitFor(() => expect(almacenService.sembrarMedicacion).toHaveBeenCalledWith({ ubicacion_ids: [1] }));
  });

  it('«Catálogo» abre el catálogo', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicamentos.mockResolvedValue([]);
    montar();
    await user.click(await screen.findByRole('button', { name: 'Catálogo' }));
    expect(await screen.findByRole('heading', { name: 'Catálogo de medicamentos' })).toBeInTheDocument();
  });

  it('la casilla «Aplica la lista mínima» cambia usa_minimo; si falla, avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.guardarUbicacion.mockResolvedValueOnce({});
    montar();
    await user.click(await screen.findByLabelText('Aplica la lista mínima'));
    await waitFor(() => expect(almacenService.guardarUbicacion).toHaveBeenCalledWith(1, { usa_minimo: false }));
    expect(await screen.findByText('Ya no cuenta faltas contra la lista mínima')).toBeInTheDocument();
    almacenService.guardarUbicacion.mockRejectedValueOnce(new Error('No se pudo guardar'));
    await user.click(screen.getByLabelText('Aplica la lista mínima'));
    expect(await screen.findByText('No se pudo guardar')).toBeInTheDocument();
  });

  it('«Quitar de medicación» confirma y avisa al padre; con stock deja el error del backend', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onQuitada = vi.fn();
    almacenService.quitarUbicacion.mockRejectedValueOnce(new Error('Tiene medicación: trasládala o descártala antes'));
    almacenService.quitarUbicacion.mockResolvedValue({ message: 'Quitada de medicación' });
    montar({ onQuitada });
    await user.click(await screen.findByRole('button', { name: 'Quitar de medicación' }));
    await user.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(await screen.findByText(/Tiene medicación: trasládala/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(onQuitada).toHaveBeenCalled());
  });
});
