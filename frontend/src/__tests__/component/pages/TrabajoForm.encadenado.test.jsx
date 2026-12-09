import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// Alargar un trabajo encadenado (v61) más allá de la vuelta a base de su
// salida: el backend la retrasa, y el fin del padre; aquí se avisa ANTES
// (2026-12-09: el hijo alargado quedaba fuera de la salida sin decir nada)
const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { create: vi.fn(), update: vi.fn() },
}));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));

import { trabajosService } from '../../../services/trabajos.service.js';
import TrabajoForm from '../../../pages/trabajos/TrabajoForm.jsx';
import { toInputDatetime } from '../../../utils/dateUtils.js';
import { MSG_ENCADENADO_ATRASADO } from '../../../utils/encadenados.js';

const FIN = '2026-10-15T21:00:00Z';
const HIJO = {
  id: 2, identificador: 'TRB-0002', nombre: 'Traslado', estado: 'programado', usuarios: [],
  fecha_inicio: '2026-10-15T19:00:00Z', fecha_fin: FIN,
  coordinador_user_id: 50, coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }],
  trabajo_padre: { id: 1, identificador: 'TRB-0001', nombre: 'Cobertura', fecha_fin: FIN },
  asignaciones: [
    { id: 5, estado: 'programada', vehiculo_alias: 'UVI Móvil 01', fecha_fin: FIN,
      tramo_de: 3, raiz_fecha_fin: '2026-10-15T21:15:00Z' },
  ],
};

const montar = (trabajo = HIJO) => {
  const onSaved = vi.fn();
  const r = render(<TrabajoForm trabajo={trabajo} onSaved={onSaved} onClose={vi.fn()} />);
  return { ...r, onSaved };
};
const finInput = (container) => container.querySelectorAll('input[type="datetime-local"]')[1];
const alargar = (container, iso) => fireEvent.change(finInput(container), { target: { value: toInputDatetime(iso) } });

describe('TrabajoForm · alargar un trabajo encadenado', () => {
  beforeEach(() => vi.clearAllMocks());

  it('pasado de la vuelta a base: avisa antes de guardar con lo que se retrasa, y «Volver» no guarda', async () => {
    const { container } = montar();
    alargar(container, '2026-10-15T21:45:00Z');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));

    const aviso = await screen.findByTestId('aviso-encadenado-atrasado');
    expect(aviso).toHaveTextContent(MSG_ENCADENADO_ATRASADO);
    expect(aviso).toHaveTextContent('Vuelta a base de UVI Móvil 01: 15/10 23:15 → 15/10 23:45');
    expect(aviso).toHaveTextContent('Fin del trabajo padre TRB-0001: 15/10 23:00 → 15/10 23:45');
    expect(trabajosService.update).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(screen.queryByTestId('aviso-encadenado-atrasado')).not.toBeInTheDocument();
    expect(trabajosService.update).not.toHaveBeenCalled();
  });

  it('«Guardar igual» manda el cambio con la casilla y no repite el aviso del backend', async () => {
    trabajosService.update.mockResolvedValueOnce({ id: 2, avisos_encadenado: [MSG_ENCADENADO_ATRASADO] });
    const { container, onSaved } = montar();
    alargar(container, '2026-10-15T21:45:00Z');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Guardar igual' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(trabajosService.update).toHaveBeenCalledWith(2, expect.objectContaining({ mover_fin_ambulancias: true }));
    expect(notify.warning).not.toHaveBeenCalledWith(MSG_ENCADENADO_ATRASADO, expect.anything());
  });

  it('dentro de la vuelta y del padre no avisa', async () => {
    trabajosService.update.mockResolvedValueOnce({ id: 2 });
    const { container, onSaved } = montar({ ...HIJO, trabajo_padre: { ...HIJO.trabajo_padre, fecha_fin: '2026-10-15T22:00:00Z' } });
    alargar(container, '2026-10-15T21:10:00Z');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(screen.queryByTestId('aviso-encadenado-atrasado')).not.toBeInTheDocument();
  });

  it('desmarcando la casilla el tramo no se mueve: no avisa', async () => {
    trabajosService.update.mockResolvedValueOnce({ id: 2 });
    const { container, onSaved } = montar();
    alargar(container, '2026-10-15T21:45:00Z');
    fireEvent.click(screen.getByRole('checkbox', { name: /Cambiar también el fin/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(screen.queryByTestId('aviso-encadenado-atrasado')).not.toBeInTheDocument();
  });

  it('si el front no pudo calcularlo (sin la vuelta de la raíz), el aviso del backend sale tras guardar', async () => {
    trabajosService.update.mockResolvedValueOnce({ id: 2, avisos_encadenado: [MSG_ENCADENADO_ATRASADO] });
    const sinDatos = { ...HIJO, trabajo_padre: { ...HIJO.trabajo_padre, fecha_fin: null },
      asignaciones: [{ ...HIJO.asignaciones[0], raiz_fecha_fin: null }] };
    const { container, onSaved } = montar(sinDatos);
    alargar(container, '2026-10-15T21:45:00Z');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(notify.warning).toHaveBeenCalledWith(MSG_ENCADENADO_ATRASADO, 12000);
  });
});
