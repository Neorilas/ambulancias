import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../services/botiquines.service.js', () => ({
  botiquinesService: {
    list: vi.fn(), crear: vi.fn(), get: vi.fn(), guardar: vi.fn(), movimientos: vi.fn(), almacen: vi.fn(),
    cargar: vi.fn(), devolver: vi.fn(), descartar: vi.fn(), recontar: vi.fn(),
  },
}));
vi.mock('../../../utils/reporteErrores.js', () => ({ reportarFalloDeCarga: vi.fn() }));
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));

import { botiquinesService as s } from '../../../services/botiquines.service.js';
import Botiquines from '../../../pages/botiquines/Botiquines.jsx';
import BotiquinDetalle from '../../../pages/botiquines/BotiquinDetalle.jsx';

const LISTA = [
  { id: 1, nombre: 'Kickboxing', activo: true, unidades: 12, lineas: 3, proxima_caducidad: '2027-03-31', caducados: 1,
    en_servicio: { ambulancia: 'UVI-07', identificador: 'TRB-2026-0130' }, proxima: null },
  { id: 2, nombre: 'Carreras', activo: true, unidades: 0, lineas: 0, proxima_caducidad: null, caducados: 0,
    en_servicio: null, proxima: { ambulancia: 'UVI-08', identificador: 'TRB-2026-0140' } },
  { id: 3, nombre: 'Viejo', activo: false, unidades: 0, lineas: 0, proxima_caducidad: null, caducados: 0, en_servicio: null, proxima: null },
];

function montarLista(url = '/botiquines') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/botiquines" element={<Botiquines />} />
        <Route path="/botiquines/:id" element={<p>ficha</p>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('Botiquines (lista)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.list.mockResolvedValue({ botiquines: LISTA.slice(0, 2), hoy: '2026-12-20' });
  });

  it('una tarjeta por botiquín con material, caducados y dónde está', async () => {
    montarLista();
    const kick = await screen.findByTestId('botiquin-1');
    expect(within(kick).getByText('Kickboxing')).toBeInTheDocument();
    expect(within(kick).getByText('12 unidades · 3 lotes')).toBeInTheDocument();
    expect(within(kick).getByText('1 caducado')).toBeInTheDocument();
    expect(within(kick).getByText('03/2027')).toBeInTheDocument();
    expect(within(kick).getByText('En servicio: UVI-07 · TRB-2026-0130')).toBeInTheDocument();
    const carr = screen.getByTestId('botiquin-2');
    expect(within(carr).getByText('Sin material')).toBeInTheDocument();
    expect(within(carr).getByText('Próximo: UVI-08 · TRB-2026-0140')).toBeInTheDocument();
  });

  it('el buscador filtra por nombre', async () => {
    montarLista();
    await screen.findByTestId('botiquin-1');
    fireEvent.change(screen.getByLabelText('Buscar botiquín'), { target: { value: 'carre' } });
    await waitFor(() => expect(screen.queryByTestId('botiquin-1')).not.toBeInTheDocument());
    expect(screen.getByTestId('botiquin-2')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Buscar botiquín'), { target: { value: 'zzz' } });
    expect(await screen.findByText('Ningún botiquín coincide')).toBeInTheDocument();
  });

  it('«Ver retirados» los pide y los marca', async () => {
    s.list.mockResolvedValue({ botiquines: LISTA, hoy: '2026-12-20' });
    montarLista('/botiquines?retirados=1');
    expect(await screen.findByText('Retirado')).toBeInTheDocument();
    expect(s.list).toHaveBeenCalledWith({ retirados: true });
    fireEvent.click(screen.getByLabelText('Ver retirados'));
    await waitFor(() => expect(s.list).toHaveBeenLastCalledWith({ retirados: false }));
  });

  it('sin botiquines lo dice', async () => {
    s.list.mockResolvedValue({ botiquines: [], hoy: '2026-12-20' });
    montarLista();
    expect(await screen.findByText('Todavía no hay botiquines')).toBeInTheDocument();
  });

  it('un fallo se distingue de «no hay» y se reintenta', async () => {
    s.list.mockRejectedValueOnce(new Error('x'));
    montarLista();
    expect(await screen.findByText('No se pudieron cargar los botiquines')).toBeInTheDocument();
    expect(screen.queryByText('Todavía no hay botiquines')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByTestId('botiquin-1')).toBeInTheDocument();
  });

  it('«+ Nuevo botiquín» crea y abre la ficha', async () => {
    s.crear.mockResolvedValue({ id: 9 });
    montarLista();
    await screen.findByTestId('botiquin-1');
    fireEvent.click(screen.getByRole('button', { name: '+ Nuevo botiquín' }));
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
    expect(await screen.findByText('Pon el nombre del botiquín')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Nombre/), { target: { value: 'Motos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear' }));
    expect(await screen.findByText('ficha')).toBeInTheDocument();
    expect(s.crear).toHaveBeenCalledWith({ nombre: 'Motos', notas: '' });
    expect(notify.success).toHaveBeenCalledWith('Botiquín creado');
  });
});

// ── Ficha ────────────────────────────────────────────────────────────────────

const FICHA = {
  id: 1, nombre: 'Kickboxing', notas: 'Para la velada', activo: true, hoy: '2026-12-20',
  stock: [
    { lote_id: 11, producto_id: 5, nombre: 'Gasas', presentacion: 'Sobre', caducidad: '2026-11-01', cantidad: 4 },
    { lote_id: 12, producto_id: 6, nombre: 'Venda', presentacion: 'Rollo', caducidad: null, cantidad: 0 },
  ],
  asignaciones: [
    { asignacion_id: 70, estado: 'activa', fecha_inicio: '2026-12-20T08:00:00Z', trabajo_id: 50, identificador: 'TRB-2026-0050',
      trabajo: 'Velada', ambulancia: 'UVI-07', pendiente_reponer: false },
    { asignacion_id: 60, estado: 'finalizada', fecha_inicio: '2026-12-10T08:00:00Z', trabajo_id: 40, identificador: 'TRB-2026-0040',
      trabajo: 'Carrera', ambulancia: null, pendiente_reponer: true },
  ],
};
const MOVS = { data: [
  { id: 1, tipo: 'carga', cantidad: 5, producto: 'Gasas', presentacion: 'Sobre', caducidad: '2026-11-01', fecha: '2026-12-01T10:00:00Z', usuario: 'Ana', notas: null },
  { id: 2, tipo: 'uso', cantidad: -1, producto: 'Gasas', presentacion: null, caducidad: null, fecha: '2026-12-02T10:00:00Z', usuario: null, trabajo_identificador: 'TRB-2026-0040', notas: 'n' },
], total: 45, page: 1, limit: 20 };

function montarFicha() {
  return render(
    <MemoryRouter initialEntries={['/botiquines', '/botiquines/1']} initialIndex={1}>
      <Routes>
        <Route path="/botiquines" element={<p>lista</p>} />
        <Route path="/botiquines/:id" element={<BotiquinDetalle />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('BotiquinDetalle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.get.mockResolvedValue(FICHA);
    s.movimientos.mockResolvedValue(MOVS);
    s.almacen.mockResolvedValue([]);
  });

  it('enseña el material con la caducidad, dónde está y el historial', async () => {
    montarFicha();
    expect(await screen.findByRole('heading', { name: /Kickboxing/ })).toBeInTheDocument();
    const stock = screen.getByTestId('stock-botiquin');
    expect(within(stock).getByText('cad. 11/2026 · CADUCADO')).toBeInTheDocument();
    expect(within(stock).getByLabelText('Cantidad de Gasas')).toHaveTextContent('4');
    expect(screen.getByRole('link', { name: 'Velada' })).toHaveAttribute('href', '/trabajos/50?ver=70');
    expect(screen.getByTestId('pendiente-reponer')).toBeInTheDocument();
    expect(screen.getByText('Solo personal · TRB-2026-0040')).toBeInTheDocument();
    expect(await screen.findByText('Añadido del almacén')).toBeInTheDocument();
    expect(screen.getByText('+5')).toBeInTheDocument();
    expect(screen.getByText('−1')).toBeInTheDocument();
    expect(screen.getByText('Página 1 de 3')).toBeInTheDocument();
  });

  it('el historial pasa de página', async () => {
    montarFicha();
    fireEvent.click(await screen.findByRole('button', { name: 'Siguientes' }));
    await waitFor(() => expect(s.movimientos).toHaveBeenLastCalledWith(1, { page: 2, limit: 20 }));
  });

  it('un historial vacío o roto se dice', async () => {
    s.movimientos.mockResolvedValue({ data: [], total: 0 });
    const { unmount } = montarFicha();
    expect(await screen.findByText('Todavía no hay movimientos')).toBeInTheDocument();
    unmount();
    s.movimientos.mockRejectedValue(new Error('x'));
    montarFicha();
    expect(await screen.findByText('No se pudo cargar el historial')).toBeInTheDocument();
  });

  it('devolver un lote lo pide al backend y recarga', async () => {
    s.devolver.mockResolvedValue({});
    montarFicha();
    await screen.findByTestId('stock-botiquin');
    fireEvent.click(screen.getByRole('button', { name: 'Devolver' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Devolver' }).pop());
    await waitFor(() => expect(s.devolver).toHaveBeenCalledWith(1, { lote_id: 11, cantidad: 4 }));
    expect(notify.success).toHaveBeenCalledWith('Material devuelto al almacén');
    await waitFor(() => expect(s.get).toHaveBeenCalledTimes(2));
  });

  it('retirar pide confirmación; reactivar no', async () => {
    s.guardar.mockResolvedValue({});
    montarFicha();
    fireEvent.click(await screen.findByRole('button', { name: 'Retirar' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Retirar' }).pop());
    await waitFor(() => expect(s.guardar).toHaveBeenCalledWith(1, { activo: false }));
    expect(notify.success).toHaveBeenCalledWith('Botiquín retirado');
  });

  it('un botiquín retirado se reactiva y no deja añadir material', async () => {
    s.get.mockResolvedValue({ ...FICHA, activo: false });
    s.guardar.mockResolvedValue({});
    montarFicha();
    expect(screen.queryByRole('button', { name: '+ Añadir del almacén' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Reactivar' }));
    await waitFor(() => expect(s.guardar).toHaveBeenCalledWith(1, { activo: true }));
  });

  it('si retirar falla enseña el motivo', async () => {
    s.guardar.mockRejectedValue(new Error('Todavía lleva material'));
    montarFicha();
    fireEvent.click(await screen.findByRole('button', { name: 'Retirar' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Retirar' }).pop());
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Todavía lleva material'));
  });

  it('sin material ni asignaciones lo explica', async () => {
    s.get.mockResolvedValue({ ...FICHA, stock: [], asignaciones: [] });
    montarFicha();
    expect(await screen.findByText(/Sin material\. Se puede usar igual/)).toBeInTheDocument();
    expect(screen.getByText(/Todavía no se ha asignado/)).toBeInTheDocument();
  });

  it('un botiquín que no existe, y un fallo, se reintentan', async () => {
    s.get.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 404 }));
    montarFicha();
    expect(await screen.findByText('Ese botiquín no existe')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: /Kickboxing/ })).toBeInTheDocument();
  });

  it('«‹ Botiquines» vuelve a la lista', async () => {
    montarFicha();
    fireEvent.click(await screen.findByRole('button', { name: '‹ Botiquines' }));
    expect(await screen.findByText('lista')).toBeInTheDocument();
  });
});
