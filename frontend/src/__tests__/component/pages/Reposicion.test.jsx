import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/reposicion.service.js', () => ({
  reposicionService: { list: vi.fn(), pendientes: vi.fn(), marcarRepuesto: vi.fn(), deshacer: vi.fn() },
  EVENTO_REPOSICION: 'reposicion:pendientes',
}));

import { reposicionService }    from '../../../services/reposicion.service.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import Reposicion               from '../../../pages/reposicion/Reposicion.jsx';

const PENDIENTES = [
  { id: 501, material_usado: '1 × Paracetamol 1g (Pastillas)', productos: [], finalizado_at: '2026-11-19T17:41:01Z',
    cerrado_por: 'Ana Pérez', equipo: [{ nombre: 'Ana Pérez', rol: 'responsable' }, { nombre: 'Luis Gil', rol: 'personal' }],
    vehiculo: { id: 3, matricula: '1234ABC', alias: 'UVI 5' }, solo_personal: false,
    trabajo: { id: 12, identificador: 'TRB-2026-0012', nombre: 'Partido' }, repuesto_at: null, repuesto_por: null },
  { id: 502, material_usado: 'Funda camilla desechable', productos: [], finalizado_at: '2026-11-28T13:16:47Z',
    cerrado_por: 'Luis Gil', equipo: [],
    vehiculo: { id: 7, matricula: '5678DEF', alias: null }, solo_personal: false,
    trabajo: null, repuesto_at: null, repuesto_por: null },
];

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

function montar(url = '/reposicion') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}><Reposicion /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}

describe('Reposicion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reposicionService.list.mockImplementation(async (estado) => (estado === 'repuesto' ? [] : PENDIENTES));
  });

  it('cada pendiente enseña la ambulancia, lo que escribió el equipo y el trabajo', async () => {
    montar();
    const tarjetas = await screen.findAllByRole('listitem');
    expect(tarjetas).toHaveLength(2);
    const primera = within(tarjetas[0]);
    expect(primera.getByTestId('ambulancia')).toHaveTextContent('UVI 5');
    expect(primera.getByText('1234ABC')).toBeInTheDocument();
    expect(primera.getByText('1 × Paracetamol 1g (Pastillas)')).toBeInTheDocument();
    expect(primera.getByRole('link', { name: /TRB-2026-0012/ })).toHaveAttribute('href', '/trabajos/12?ver=501');
    expect(primera.getByText('Ana Pérez, Luis Gil')).toBeInTheDocument();
    // Sin alias, la matrícula es el nombre; sin trabajo, se dice
    const segunda = within(tarjetas[1]);
    expect(segunda.getByTestId('ambulancia')).toHaveTextContent('5678DEF');
    expect(segunda.getByText('Asignación suelta, sin trabajo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pendientes (2)' })).toBeInTheDocument();
  });

  it('«Repuesto» lo quita de la lista y lo dice', async () => {
    reposicionService.marcarRepuesto.mockResolvedValue({ id: 501, repuesto: true, pendientes: 1 });
    montar();
    const tarjetas = await screen.findAllByRole('listitem');
    fireEvent.click(within(tarjetas[0]).getByRole('button', { name: 'Repuesto' }));

    expect(await screen.findByText('UVI 5: material repuesto')).toBeInTheDocument();
    expect(reposicionService.marcarRepuesto).toHaveBeenCalledWith(501);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  });

  it('filtra por ambulancia', async () => {
    montar();
    await screen.findAllByRole('listitem');
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtrar por ambulancia' })).getByRole('button', { name: /5678DEF/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByTestId('ambulancia')).toHaveTextContent('5678DEF');
  });

  it('en «Repuestos» se ve quién lo marcó y se puede deshacer', async () => {
    reposicionService.list.mockImplementation(async (estado) => (estado === 'repuesto' ? [
      { ...PENDIENTES[0], repuesto_at: '2026-11-30T09:00:00Z', repuesto_por: 'Marta Ruiz' },
      { ...PENDIENTES[1], repuesto_at: '2026-11-30T09:00:00Z', repuesto_por: null },
    ] : PENDIENTES));
    reposicionService.deshacer.mockResolvedValue({ id: 501, repuesto: false, pendientes: 3 });
    montar('/reposicion?apartado=repuesto');

    expect(await screen.findByText(/Repuesto por Marta Ruiz/)).toBeInTheDocument();
    expect(screen.getByText('Anterior a esta pantalla: se dio por repuesto')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Repuesto' })).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Deshacer' })[0]);
    expect(await screen.findByText('Vuelve a estar pendiente')).toBeInTheDocument();
    expect(reposicionService.deshacer).toHaveBeenCalledWith(501);
  });

  it('sin pendientes lo dice', async () => {
    reposicionService.list.mockResolvedValue([]);
    montar();
    expect(await screen.findByText('No hay material pendiente de reponer')).toBeInTheDocument();
  });
});
