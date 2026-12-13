import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { get: vi.fn(), create: vi.fn(), update: vi.fn().mockResolvedValue({}) },
}));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { get: vi.fn().mockResolvedValue({ horario: [] }) },
}));
import { asignacionesService } from '../../../services/asignaciones.service.js';

import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import AsignacionForm from '../../../pages/asignaciones/AsignacionForm.jsx';

const montar = (props) => render(
  <NotificationProvider>
    <AsignacionForm onSaved={vi.fn()} onClose={vi.fn()} {...props} />
  </NotificationProvider>
);

const FUTURO = new Date(Date.now() + 3 * 86400000).toISOString();
const FUTURO_FIN = new Date(Date.now() + 3 * 86400000 + 3600000).toISOString();
const asig = (extra = {}) => ({
  id: 173, vehicle_id: 14, estado: 'programada', fecha_inicio: FUTURO, fecha_fin: FUTURO_FIN,
  km_inicio: null, notas: null, trabajo_id: 40,
  responsables: [{ id: 61, nombre: 'Ana', apellidos: 'Ruiz' }], personal: [], evidencias: [], incidencias: [], ...extra,
});

describe('AsignacionForm · conductor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('dentro de un trabajo pide «Conductores»; sin trabajo, «Responsables»', () => {
    const { unmount } = montar({ trabajo: { id: 40, nombre: 'Traslado' } });
    expect(screen.getByText('Conductores', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getByText('+ Añadir otro conductor')).toBeInTheDocument();
    expect(screen.queryByText('+ Añadir otro responsable')).not.toBeInTheDocument();
    unmount();
    montar({});
    expect(screen.getByText('Responsables', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getByText('+ Añadir otro responsable')).toBeInTheDocument();
  });

  it('una de trabajo con dos responsables guarda a los dos de conductores', async () => {
    montar({ asignacion: asig({ responsables: [
      { id: 61, nombre: 'Ana', apellidos: 'Ruiz' }, { id: 62, nombre: 'Luis', apellidos: 'Gil' }] }) });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(asignacionesService.update).toHaveBeenCalled());
    const payload = asignacionesService.update.mock.calls[0][1];
    expect(payload.responsables).toEqual([61, 62]);
    expect(payload.personal).toEqual([]);
  });
});
