import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { listAlertas: vi.fn() },
}));
// Como el AuthContext real: el superadmin pasa por código; el resto, por sus permisos (v55).
const auth = {};
const comoRol = (rol) => ({
  isAuthenticated: true,
  isSuperAdmin: () => rol === 'superadmin',
  hasPermission: (p) => rol === 'superadmin' || permisosDe([rol]).includes(p),
});
vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => auth }));

import { vehiclesService } from '../../../services/vehicles.service.js';
import VehicleExpirationAlerts from '../../../components/common/VehicleExpirationAlerts.jsx';
import { isDismissed } from '../../../utils/vehicleAlerts.js';
import { permisosDe } from '../../helpers/permisosPorRol.js';

const ALERTAS = [
  { vehicle_id: 7, tipo: 'itv', alias: 'Ambu 7', matricula: '1234ABC', fecha_caducidad: '2026-10-01', dias_restantes: -3 },
  { vehicle_id: 8, tipo: 'mantenimiento', alias: 'Ambu 8', matricula: '5678DEF', km_objetivo: 60000,
    km_actuales: 59000, km_restantes: 1000 },
];
const montar = () => render(<MemoryRouter><VehicleExpirationAlerts /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  vehiclesService.listAlertas.mockReset().mockResolvedValue(ALERTAS);
  Object.assign(auth, comoRol('administrador'));
});
afterEach(() => { vi.useRealTimers(); });

describe('VehicleExpirationAlerts · tarjetas', () => {
  it('«Gestionar» lleva a /alertas y las tarjetas enseñan su título y cuándo vence', async () => {
    const user = userEvent.setup();
    montar();
    await act(async () => {});
    expect(screen.getByRole('link', { name: 'Gestionar' })).toHaveAttribute('href', '/alertas');
    await user.click(screen.getByRole('button', { name: 'Ver 2 alertas' }));
    expect(screen.getByText('ITV VENCIDA')).toBeInTheDocument();
    expect(screen.getByText('Mantenimiento en 1.000 km')).toBeInTheDocument();
    expect(screen.getByText(/a los 60.000 km/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ambu 7' })).toHaveAttribute('href', '/alertas');
  });

  it('descartar una tarjeta la guarda y baja el contador; con la última desaparece todo', async () => {
    const user = userEvent.setup();
    montar();
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: 'Ver 2 alertas' }));
    await user.click(screen.getAllByRole('button', { name: 'Descartar alerta' })[0]);
    expect(isDismissed({ vehicle_id: 7, tipo: 'itv', threshold: 'vencida' })).toBe(true);
    expect(screen.getByRole('button', { name: 'Ocultar' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Descartar alerta' }));
    expect(screen.queryByRole('button', { name: 'Ocultar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Gestionar' })).not.toBeInTheDocument();
  });

  it('«Ocultar» vuelve a plegar', async () => {
    const user = userEvent.setup();
    montar();
    await act(async () => {});
    await user.click(screen.getByRole('button', { name: 'Ver 2 alertas' }));
    await user.click(screen.getByRole('button', { name: 'Ocultar' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('una respuesta que no es lista no pinta nada', async () => {
    vehiclesService.listAlertas.mockResolvedValue(null);
    montar();
    await act(async () => {});
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('VehicleExpirationAlerts · quién la ve y el refresco', () => {
  it.each([
    ['un gestor', comoRol('gestor')],
    ['un técnico', comoRol('tecnico')],
    ['alguien sin sesión', { isAuthenticated: false }],
  ])('%s no la ve ni consulta', async (_n, cambio) => {
    Object.assign(auth, cambio);
    montar();
    await act(async () => {});
    expect(vehiclesService.listAlertas).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('un superadmin sin ser admin sí la ve', async () => {
    Object.assign(auth, comoRol('superadmin'));
    montar();
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Ver 2 alertas' })).toBeInTheDocument();
  });

  it('una sola alerta va en singular y se vuelve a consultar cada 30 minutos', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vehiclesService.listAlertas.mockResolvedValue([ALERTAS[0]]);
    const { unmount } = montar();
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Ver 1 alerta' })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(30 * 60 * 1000); });
    expect(vehiclesService.listAlertas).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => { vi.advanceTimersByTime(30 * 60 * 1000); });
    expect(vehiclesService.listAlertas).toHaveBeenCalledTimes(2);
  });
});
