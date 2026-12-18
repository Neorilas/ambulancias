import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    productos: vi.fn(), producto: vi.fn(), movimientos: vi.fn(),
    medicacionUbicaciones: vi.fn(), medicacionUbicacion: vi.fn(), medicacionCaducidades: vi.fn(),
    medicacionPendientes: vi.fn(), medicacionMovimientos: vi.fn(), anadirUbicacion: vi.fn(),
  },
}));
vi.mock('../../../services/vehicles.service.js', () => ({ vehiclesService: { list: vi.fn() } }));

import { almacenService } from '../../../services/almacen.service.js';
import { vehiclesService } from '../../../services/vehicles.service.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import Almacen from '../../../pages/almacen/Almacen.jsx';

const lento = { timeout: 30000 };

const PRODUCTOS = [
  { id: 1, nombre: 'Guedel 3', presentacion: 'Unidad', tipo: 'producto', stock: 12, stock_minimo: 0, activo: true,
    proxima_caducidad: null, lotes_con_stock: 1, lotes_negativos: 0 },
];
const base = { tipo: 'ambulancia', usa_minimo: true, caducados: 0, por_caducar: 0, sin_fecha: 0, bajo_minimo: 0, pendientes_reponer: 0, tiene_lotes: true };
const UBICACIONES = {
  dias_aviso: 30,
  hoy: '2026-12-07',
  ubicaciones: [
    { ...base, id: 3, vehicle_id: 13, nombre: 'UVI-10' },
    { ...base, id: 1, vehicle_id: 11, nombre: 'UVI-1', caducados: 2, pendientes_reponer: 1 },
    { ...base, id: 9, tipo: 'enfermeria', vehicle_id: null, nombre: 'Enfermería', usa_minimo: false, caducados: 1 },
    { ...base, id: 2, vehicle_id: 12, nombre: 'UVI-2', pendientes_reponer: 2 },
  ],
};
const DETALLE = (id, nombre) => ({
  ubicacion: { id, tipo: 'ambulancia', nombre, usa_minimo: true, tiene_lotes: true },
  hoy: '2026-12-07', dias_aviso: 30,
  medicamentos: [{ medicamento_id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo: 7, stock: 8, stock_valido: 8, lotes: [{ id: 10, caducidad: '2027-03-01', stock: 8 }] }],
});

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}
function Ruta() {
  const l = useLocation();
  return <output data-testid="ruta">{l.search}</output>;
}
function montar(url = '/almacen') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}><Almacen /><Ruta /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  almacenService.productos.mockResolvedValue(PRODUCTOS);
  almacenService.movimientos.mockResolvedValue({ data: [], pagination: { total: 0, page: 1, totalPages: 0 } });
  almacenService.medicacionUbicaciones.mockResolvedValue(UBICACIONES);
  almacenService.medicacionUbicacion.mockImplementation(async (id) => DETALLE(Number(id), Number(id) === 1 ? 'UVI-1' : 'UVI-2'));
  almacenService.medicacionCaducidades.mockResolvedValue({ dias_aviso: 30, hoy: '2026-12-07', recuentos: { caducado: 0, pronto: 0, sin_fecha: 0 }, lotes: [] });
  almacenService.medicacionPendientes.mockResolvedValue({ dias_aviso: 30, tarjetas: [] });
  almacenService.medicacionMovimientos.mockResolvedValue({ data: [], pagination: { total: 0, page: 1, totalPages: 0 } });
  vehiclesService.list.mockResolvedValue({ data: [] });
});

describe('Almacén: medicación', () => {
  it('las seis pestañas, con contador rojo en Caducidades (caducados) y Reponer (pendientes)', async () => {
    montar();
    await screen.findByText('Guedel 3');
    const pestanas = Array.from(document.querySelectorAll('.tabs button')).map(b => b.textContent);
    expect(pestanas).toEqual(['Stock', 'Caducidades (3)', 'Reponer (3)', 'Historial medicación', 'Movimientos', 'Ropa']);
    // el contador va en rojo
    expect(document.querySelectorAll('.tabs span.text-bad-600')).toHaveLength(2);
  });

  it('el selector de ubicación: Almacén, UVI-1, UVI-2, UVI-10, Enfermería y «Añadir vehículo…», con los caducados', async () => {
    montar();
    await screen.findByText('Guedel 3');
    const opciones = screen.getAllByRole('option', { hidden: false }).map(o => o.textContent);
    const inicio = opciones.indexOf('Almacén');
    expect(opciones.slice(inicio, inicio + 6)).toEqual([
      'Almacén', 'UVI-1 · 2 caducados', 'UVI-2', 'UVI-10', 'Enfermería · 1 caducado', '+ Añadir vehículo…']);
  });

  it('elegir una ambulancia enseña su medicación y limpia los filtros del stock en una sola llamada', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar('/almacen?q=gue&tipo=producto&estado=minimo&retirados=1');
    await screen.findByLabelText('Ubicación');
    await waitFor(() => expect(almacenService.medicacionUbicaciones).toHaveBeenCalled());
    await user.selectOptions(screen.getByLabelText('Ubicación'), '1');
    expect(await screen.findByText('ADRENALINA')).toBeInTheDocument();
    const ruta = screen.getByTestId('ruta').textContent;
    expect(ruta).toContain('ubicacion=1');
    expect(ruta).not.toContain('q=');
    expect(ruta).not.toContain('tipo=');
    expect(ruta).not.toContain('estado=');
    expect(ruta).not.toContain('retirados=');
    // en una ubicación no se da de alta material del almacén
    expect(screen.queryByRole('button', { name: 'Nuevo producto' })).not.toBeInTheDocument();
    expect(almacenService.medicacionUbicacion).toHaveBeenCalledWith('1');
    // volver a «Almacén» enseña el catálogo
    await user.selectOptions(screen.getByLabelText('Ubicación'), '');
    expect(await screen.findByText('Guedel 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuevo producto' })).toBeInTheDocument();
  });

  it('una ubicación de la URL que ya no está activa cae a Almacén', async () => {
    montar('/almacen?ubicacion=77');
    expect(await screen.findByText('Guedel 3')).toBeInTheDocument();
    expect(screen.getByLabelText('Ubicación')).toHaveValue('');
    expect(almacenService.medicacionUbicacion).not.toHaveBeenCalled();
  });

  it('con una ubicación válida en la URL, la abre directamente', async () => {
    montar('/almacen?ubicacion=2');
    expect(await screen.findByText('ADRENALINA')).toBeInTheDocument();
    expect(screen.getByLabelText('Ubicación')).toHaveValue('2');
  });

  it('si fallan las ubicaciones, el almacén sigue funcionando sin selector de ambulancias', async () => {
    almacenService.medicacionUbicaciones.mockRejectedValue(new Error('caída'));
    montar();
    expect(await screen.findByText('Guedel 3')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '+ Añadir vehículo…' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /UVI/ })).not.toBeInTheDocument();
  });

  it('«+ Añadir vehículo…» pide los vehículos disponibles, lo añade y abre su ubicación', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionUbicaciones.mockImplementation(async (opciones) => (opciones?.disponibles
      ? { ...UBICACIONES, disponibles: [{ id: 50, alias: 'V.A.L.', matricula: '1234ABC' }] }
      : UBICACIONES));
    almacenService.anadirUbicacion.mockResolvedValue({ id: 2, message: 'Vehículo añadido a medicación' });
    montar();
    await screen.findByText('Guedel 3');
    await user.selectOptions(screen.getByLabelText('Ubicación'), '__anadir');
    expect(await screen.findByRole('heading', { name: 'Añadir vehículo a medicación' })).toBeInTheDocument();
    expect(almacenService.medicacionUbicaciones).toHaveBeenCalledWith({ disponibles: true });
    await user.selectOptions(screen.getByLabelText(/Vehículo/), '50');
    await user.click(screen.getByRole('button', { name: 'Añadir' }));
    await waitFor(() => expect(almacenService.anadirUbicacion).toHaveBeenCalledWith({ vehicle_id: 50, usa_minimo: false }));
    expect(await screen.findByText('Vehículo añadido a medicación')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('ruta').textContent).toContain('ubicacion=2'));
  });

  it('si no se pueden pedir los vehículos disponibles, lo avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionUbicaciones.mockImplementation(async (opciones) => {
      if (opciones?.disponibles) throw new Error('No se pudieron cargar las ubicaciones');
      return UBICACIONES;
    });
    montar();
    await screen.findByText('Guedel 3');
    await user.selectOptions(screen.getByLabelText('Ubicación'), '__anadir');
    expect(await screen.findByText('No se pudieron cargar las ubicaciones')).toBeInTheDocument();
  });

  it('las pestañas nuevas enseñan sus vistas', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar();
    await screen.findByText('Guedel 3');
    await user.click(screen.getByRole('button', { name: /Caducidades/ }));
    expect(await screen.findByText('No hay nada caducado')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Reponer/ }));
    expect(await screen.findByText('No hay nada que reponer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Historial medicación' }));
    expect(await screen.findByText('No hay movimientos')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Movimientos' }));
    expect(await screen.findByText('0 movimientos')).toBeInTheDocument();
    // el selector de ubicación es solo de la vista Stock
    expect(screen.queryByLabelText('Ubicación')).not.toBeInTheDocument();
  });

  it('una vista desconocida en la URL cae a Stock', async () => {
    montar('/almacen?vista=lo-que-sea');
    expect(await screen.findByText('Guedel 3')).toBeInTheDocument();
  });
});
