import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { permisosDe } from '../../helpers/permisosPorRol.js';

// v70: la marca del presupuesto en la cabecera, solo para quien gestiona presupuestos
vi.mock('../../../context/FeaturesContext.jsx', () => ({ useFeatures: () => ({ isFeatureEnabled: () => false }) }));
vi.mock('../../../services/chat.service.js', () => ({ chatService: { abrirTrabajo: vi.fn() } }));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { get: vi.fn(), cerrar: vi.fn(), volverAProgramado: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({ default: () => null }));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({ default: () => null }));
vi.mock('../../../pages/trabajos/TrabajoForm.jsx', () => ({ default: () => null }));

import { trabajosService }      from '../../../services/trabajos.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { AuthProvider }         from '../../../context/AuthContext.jsx';
import { PREFIJO }              from '../../../utils/sessionStorage.js';
import TrabajoDetail            from '../../../pages/trabajos/TrabajoDetail.jsx';

const TRABAJO = {
  id: 1, identificador: 'TRB-2026-0002', nombre: 'Maratón', estado: 'programado', tipo: 'cobertura_evento',
  descripcion: 'Cobertura de la carrera', ubicacion: 'Retiro',
  fecha_inicio: '2026-10-11T08:00:00Z', fecha_fin: '2026-10-11T20:00:00Z',
  coordinador_user_id: 50, coordinador: { id: 50, nombre: 'Carla', apellidos: 'Ruiz' },
  mi_rol: 'gestion', puede_cerrar: false, asignaciones: [], vehiculos: [], usuarios: [], evidencias: [],
};

function comoUsuario(u) {
  localStorage.clear();
  localStorage.setItem(PREFIJO + 'accessToken', 'tok');
  localStorage.setItem(PREFIJO + 'user', JSON.stringify(u));
}
const ADMIN = { id: 1, username: 'admin', roles: ['administrador'], permissions: permisosDe(['administrador']) };
const GESTOR = { id: 2, username: 'gestor', roles: ['gestor'], permissions: permisosDe(['gestor']) };

const montar = () => render(
  <NotificationProvider>
    <AuthProvider>
      <MemoryRouter initialEntries={['/trabajos/1']}>
        <Routes>
          <Route path="/trabajos/:id" element={<TrabajoDetail />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  </NotificationProvider>
);

describe('TrabajoDetail · presupuesto (v70)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('con el permiso y el dato, la marca sale bajo el identificador', async () => {
    comoUsuario(ADMIN);
    trabajosService.get.mockResolvedValue({ ...TRABAJO, presupuesto_id: 9, presupuesto: { id: 9, numero: 'PR 312/2026', estado_efectivo: 'aceptado' } });
    montar();
    const marca = await screen.findByTestId('marca-presupuesto');
    expect(marca).toHaveTextContent('PR 312/2026');
    expect(marca).toHaveAttribute('href', '/presupuestos/9');
    expect(screen.queryByTestId('marca-presupuesto-estado')).toBeNull();
  });

  it('si el presupuesto ya no está aceptado, lo dice en ámbar', async () => {
    comoUsuario(ADMIN);
    trabajosService.get.mockResolvedValue({ ...TRABAJO, presupuesto: { id: 9, numero: 'PR 312/2026', estado_efectivo: 'borrador' } });
    montar();
    expect(await screen.findByTestId('marca-presupuesto-estado')).toHaveTextContent('· Borrador');
  });

  it('sin el dato, nada', async () => {
    comoUsuario(ADMIN);
    trabajosService.get.mockResolvedValue({ ...TRABAJO, presupuesto: null });
    montar();
    await screen.findByText('Cobertura de la carrera');
    expect(screen.queryByTestId('marca-presupuesto')).toBeNull();
  });

  it('un gestor (sin el permiso) no ve la marca aunque el dato llegara', async () => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue({ ...TRABAJO, presupuesto: { id: 9, numero: 'PR 312/2026', estado_efectivo: 'aceptado' } });
    montar();
    await screen.findByText('Cobertura de la carrera');
    expect(screen.queryByTestId('marca-presupuesto')).toBeNull();
  });
});
