import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/botiquines.service.js', () => ({
  botiquinesService: { paraAsignacion: vi.fn(), asignar: vi.fn(), quitar: vi.fn() },
}));
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));

import { botiquinesService as s } from '../../../services/botiquines.service.js';
import BotiquinesAmbulancia from '../../../components/trabajos/BotiquinesAmbulancia.jsx';

const ASIG = { id: 70, estado: 'programada', botiquines: [{ id: 1, nombre: 'Kickboxing' }] };
const props = (extra = {}) => ({ asignacion: ASIG, puedeGestionar: true, cerrado: false, onCambio: vi.fn(), ...extra });

describe('BotiquinesAmbulancia', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sin botiquines y sin permiso no pinta nada', () => {
    const { container } = render(<BotiquinesAmbulancia {...props({ asignacion: { ...ASIG, botiquines: [] }, puedeGestionar: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sin permiso solo enseña los chips, sin × ni «+ Botiquín»', () => {
    render(<BotiquinesAmbulancia {...props({ puedeGestionar: false })} />);
    expect(screen.getByText('Kickboxing')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('con el trabajo cerrado o la asignación finalizada tampoco se toca', () => {
    const { rerender } = render(<BotiquinesAmbulancia {...props({ cerrado: true })} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<BotiquinesAmbulancia {...props({ asignacion: { ...ASIG, estado: 'finalizada' } })} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<BotiquinesAmbulancia {...props({ asignacion: { ...ASIG, tramo_de: 5 } })} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('«+ Botiquín» enseña los que faltan, el ocupado deshabilitado con su motivo', async () => {
    s.paraAsignacion.mockResolvedValue([
      { id: 1, nombre: 'Kickboxing', ya_lleva: true, ocupado: null },
      { id: 2, nombre: 'Carreras', ya_lleva: false, ocupado: null },
      { id: 3, nombre: 'Motos', ya_lleva: false, ocupado: 'En UVI-08 · TRB-2026-0130, 21/12 08:00–14:00' },
    ]);
    s.asignar.mockResolvedValue({});
    const onCambio = vi.fn();
    render(<BotiquinesAmbulancia {...props({ onCambio })} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Botiquín' }));
    const lista = await screen.findByTestId('selector-botiquines');
    expect(lista).not.toHaveTextContent('Kickboxing');
    expect(screen.getByText('En UVI-08 · TRB-2026-0130, 21/12 08:00–14:00')).toBeInTheDocument();
    expect(screen.getByText('Motos').closest('button')).toBeDisabled();
    fireEvent.click(screen.getByText('Carreras'));
    await waitFor(() => expect(s.asignar).toHaveBeenCalledWith(70, 2));
    expect(onCambio).toHaveBeenCalled();
    expect(notify.success).toHaveBeenCalledWith('Carreras añadido');
  });

  it('si el backend rechaza (solape en carrera) lo avisa y deja abierto el selector', async () => {
    s.paraAsignacion.mockResolvedValue([{ id: 2, nombre: 'Carreras', ya_lleva: false, ocupado: null }]);
    s.asignar.mockRejectedValue(new Error('Ese botiquín ya va en otra ambulancia'));
    const onCambio = vi.fn();
    render(<BotiquinesAmbulancia {...props({ onCambio })} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Botiquín' }));
    fireEvent.click(await screen.findByText('Carreras'));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Ese botiquín ya va en otra ambulancia'));
    expect(onCambio).not.toHaveBeenCalled();
    expect(screen.getByTestId('selector-botiquines')).toBeInTheDocument();
  });

  it('sin más botiquines lo dice; un fallo al cargar también', async () => {
    s.paraAsignacion.mockResolvedValueOnce([{ id: 1, nombre: 'Kickboxing', ya_lleva: true, ocupado: null }]);
    const { unmount } = render(<BotiquinesAmbulancia {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Botiquín' }));
    expect(await screen.findByText(/No hay más botiquines que añadir/)).toBeInTheDocument();
    unmount();
    s.paraAsignacion.mockRejectedValueOnce(new Error('No se pudieron cargar los botiquines'));
    render(<BotiquinesAmbulancia {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Botiquín' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudieron cargar los botiquines');
  });

  it('quitar pide confirmación y llama al backend', async () => {
    s.quitar.mockResolvedValue({});
    const onCambio = vi.fn();
    render(<BotiquinesAmbulancia {...props({ onCambio })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Kickboxing' }));
    expect(screen.getByText(/¿Quitar «Kickboxing» de esta ambulancia\?/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Quitar' }).pop());
    await waitFor(() => expect(s.quitar).toHaveBeenCalledWith(70, 1));
    expect(onCambio).toHaveBeenCalled();
  });

  it('un chip sin botiquines muestra «ninguno»', () => {
    render(<BotiquinesAmbulancia {...props({ asignacion: { ...ASIG, botiquines: undefined } })} />);
    expect(screen.getByText('ninguno')).toBeInTheDocument();
  });
});
