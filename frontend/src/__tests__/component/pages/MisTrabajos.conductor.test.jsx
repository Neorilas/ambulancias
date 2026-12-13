import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { misTrab: vi.fn(), miCalendario: vi.fn() },
}));

import { trabajosService } from '../../../services/trabajos.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import MisTrabajos from '../../../pages/MisTrabajos.jsx';

const ahora = Date.now();
const iso = (ms) => new Date(ahora + ms).toISOString();

describe('MisTrabajos: conductor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  const montar = (mi_asignacion) => {
    trabajosService.misTrab.mockResolvedValue({ data: [
      { id: 1, nombre: 'Maratón', estado: 'activo', fecha_inicio: iso(-3600e3), fecha_fin: iso(3600e3),
        soy_coordinador: false, mi_asignacion },
    ] });
    return render(
      <NotificationProvider>
        <MemoryRouter initialEntries={['/mis-trabajos']}>
          <Routes><Route path="/mis-trabajos" element={<MisTrabajos />} /></Routes>
        </MemoryRouter>
      </NotificationProvider>);
  };

  it('el responsable de una ambulancia ve que es el conductor y que no cierra', async () => {
    montar({ id: 11, estado: 'activa', mi_rol: 'responsable', vehiculo_alias: 'UVI-1' });
    expect(await screen.findByTestId('eres-conductor')).toHaveTextContent('Eres el conductor');
  });

  it('con varios conductores los nombra a todos, también al equipo', async () => {
    const { unmount } = montar({ id: 11, estado: 'activa', mi_rol: 'responsable', vehiculo_alias: 'UVI-1',
      responsables_nombres: 'Ana Ruiz, Luis Gil' });
    expect(await screen.findByTestId('eres-conductor')).toHaveTextContent('Conductores: Ana Ruiz, Luis Gil.');
    unmount();
    montar({ id: 11, estado: 'activa', mi_rol: 'equipo', vehiculo_alias: 'UVI-1',
      responsables_nombres: 'Ana Ruiz, Luis Gil' });
    expect(await screen.findByText(/Conducen Ana Ruiz, Luis Gil/)).toBeInTheDocument();
  });

  it('en solo personal no sale «Eres el conductor»', async () => {
    montar({ id: 11, estado: 'activa', mi_rol: 'responsable', solo_personal: 1 });
    await screen.findByText('Maratón');
    expect(screen.queryByTestId('eres-conductor')).not.toBeInTheDocument();
  });
});
