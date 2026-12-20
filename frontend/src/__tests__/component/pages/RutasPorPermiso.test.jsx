import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { PERFILES, rolesDePerfil, permisosDe } from '../../helpers/permisosPorRol.js';

// Matriz perfil × ruta protegida, con la App de verdad. Se escribió contra las
// guardias por nombre de rol (allowedRoles) y tiene que seguir pasando con las
// guardias por permiso: nadie gana ni pierde pantallas con la v55.
// Solo queda el flag de `menu_chat`; aquí se prueba la parte del permiso.
const estado = vi.hoisted(() => ({ roles: [], permisos: [], revalidando: false }));

vi.mock('../../../context/AuthContext.jsx', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    salidaVoluntaria: false,
    revalidando: estado.revalidando,
    hasRole: (r) => estado.roles.includes(r),
    isSuperAdmin: () => estado.roles.includes('superadmin'),
    hasPermission: (p) => estado.roles.includes('superadmin') || estado.permisos.includes(p),
  }),
}));
const TODOS = ['menu_dashboard', 'menu_trabajos', 'menu_vehiculos', 'menu_usuarios', 'menu_asignaciones',
  'menu_alertas', 'menu_informes', 'menu_facturas', 'menu_almacen', 'menu_reposicion', 'menu_flota',
  'menu_mis_trabajos', 'menu_mis_asignaciones', 'menu_chat'];
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  FeaturesProvider: ({ children }) => children,
  useFeatures: () => ({
    features: TODOS, loading: false, errorCarga: false, reload: vi.fn(),
    isFeatureEnabled: () => true,
  }),
}));
vi.mock('../../../context/NotificationContext.jsx', () => ({
  NotificationProvider: ({ children }) => children,
  useNotification: () => ({ notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }),
}));
vi.mock('../../../components/common/SWUpdater.jsx', () => ({ default: () => null }));
vi.mock('../../../components/Layout/Layout.jsx', async () => {
  const { createElement, Fragment } = await import('react');
  const { Outlet, useLocation } = await import('react-router-dom');
  return {
    default: function Layout() {
      const { pathname } = useLocation();
      return createElement(Fragment, null,
        createElement('p', { 'data-testid': 'ruta' }, pathname),
        createElement(Outlet));
    },
  };
});
vi.mock('../../../pages/Login.jsx', () => ({ default: () => 'pantalla:Login' }));
vi.mock('../../../pages/Dashboard.jsx', () => ({ default: () => 'pantalla:Dashboard' }));
vi.mock('../../../pages/users/UserList.jsx', () => ({ default: () => 'pantalla:UserList' }));
vi.mock('../../../pages/vehicles/VehicleList.jsx', () => ({ default: () => 'pantalla:VehicleList' }));
vi.mock('../../../pages/vehicles/VehicleHistory.jsx', () => ({ default: () => 'pantalla:VehicleHistory' }));
vi.mock('../../../pages/trabajos/TrabajoList.jsx', () => ({ default: () => 'pantalla:TrabajoList' }));
vi.mock('../../../pages/trabajos/TrabajoDetail.jsx', () => ({ default: () => 'pantalla:TrabajoDetail' }));
vi.mock('../../../pages/MisTrabajos.jsx', () => ({ default: () => 'pantalla:MisTrabajos' }));
vi.mock('../../../pages/AdminPanel.jsx', () => ({ default: () => 'pantalla:AdminPanel' }));
vi.mock('../../../pages/AlertsPage.jsx', () => ({ default: () => 'pantalla:AlertsPage' }));
vi.mock('../../../pages/asignaciones/AsignacionList.jsx', () => ({ default: () => 'pantalla:AsignacionList' }));
vi.mock('../../../pages/flota/MapaFlota.jsx', () => ({ default: () => 'pantalla:MapaFlota' }));
vi.mock('../../../pages/informes/Informes.jsx', () => ({ default: () => 'pantalla:Informes' }));
vi.mock('../../../pages/asignaciones/MisAsignaciones.jsx', () => ({ default: () => 'pantalla:MisAsignaciones' }));
vi.mock('../../../pages/Perfil.jsx', () => ({ default: () => 'pantalla:Perfil' }));
vi.mock('../../../pages/chat/Chat.jsx', () => ({ default: () => 'pantalla:Chat' }));
vi.mock('../../../pages/facturas/Facturas.jsx', () => ({ default: () => 'pantalla:Facturas' }));
vi.mock('../../../pages/postulantes/Postulantes.jsx', () => ({ default: () => 'pantalla:Postulantes' }));
vi.mock('../../../pages/almacen/Almacen.jsx', () => ({ default: () => 'pantalla:Almacen' }));
vi.mock('../../../pages/botiquines/Botiquines.jsx', () => ({ default: () => 'pantalla:Botiquines' }));
vi.mock('../../../pages/botiquines/BotiquinDetalle.jsx', () => ({ default: () => 'pantalla:BotiquinDetalle' }));
vi.mock('../../../pages/reposicion/Reposicion.jsx', () => ({ default: () => 'pantalla:Reposicion' }));
vi.mock('../../../pages/presupuestos/Presupuestos.jsx', () => ({ default: () => 'pantalla:Presupuestos' }));
vi.mock('../../../pages/presupuestos/PresupuestoEditor.jsx', () => ({ default: () => 'pantalla:PresupuestoEditor' }));

import App from '../../../App.jsx';

// Quién entra en cada ruta (reglas de hoy). El superadmin entra siempre.
const GESTION = ['administrador', 'gestor', 'superadmin'];
const ADMIN = ['administrador', 'superadmin'];
const RUTAS = {
  '/dashboard': GESTION,
  '/trabajos': GESTION,
  '/vehiculos': GESTION,
  '/vehiculos/1': GESTION,
  '/vehiculos/1/historial': GESTION,
  '/usuarios': GESTION,
  // Sueltas antiguas: solo superadmin desde que se retiraron sus flags (mapa §7)
  '/asignaciones': ['superadmin'],
  '/mis-asignaciones': ['superadmin'],
  '/alertas': ADMIN,
  '/informes': ADMIN,
  '/facturas': ADMIN,
  // Presupuestos (v69): solo administrador y superadmin; el gestor, no
  '/presupuestos': ADMIN,
  '/presupuestos/nuevo': ADMIN,
  '/presupuestos/7': ADMIN,
  '/postulantes': ADMIN,
  '/almacen': ADMIN,
  '/botiquines': GESTION,
  '/botiquines/1': GESTION,
  '/reposicion': GESTION,
  '/flota': ADMIN,
  '/admin': ['superadmin'],
};

const filas = PERFILES.flatMap((perfil) =>
  Object.entries(RUTAS).map(([ruta, roles]) => [
    perfil || 'sin rol', ruta, rolesDePerfil(perfil).some((r) => roles.includes(r)), perfil]));

describe('matriz perfil × ruta protegida (v55: nadie gana ni pierde)', () => {
  beforeEach(() => { window.history.replaceState({}, '', '/'); estado.revalidando = false; });

  it.each(filas)('%s en %s → entra: %s', async (_p, ruta, entra, perfil) => {
    estado.roles = rolesDePerfil(perfil);
    estado.permisos = permisosDe(estado.roles);
    window.history.pushState({}, '', ruta);
    render(<App />);
    if (entra) {
      expect(await screen.findByText(/^pantalla:/)).toBeInTheDocument();
      expect(screen.getByTestId('ruta').textContent).toBe(ruta);
    } else {
      await waitFor(() => expect(screen.getByTestId('ruta').textContent).not.toBe(ruta));
    }
  });
});

// Tras el despliegue de la v55 el usuario guardado en el móvil trae los
// permisos de antes: hasta que /auth/me conteste, una ruta no echa a nadie.
describe('permisos guardados mientras /auth/me revalida', () => {
  beforeEach(() => { window.history.replaceState({}, '', '/'); });

  it('sin el permiso y revalidando → espera en la ruta, no rebota', async () => {
    estado.roles = ['administrador'];
    estado.permisos = ['manage_users'];   // los de antes: sin ver_informes
    estado.revalidando = true;
    window.history.pushState({}, '', '/informes');
    render(<App />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId('ruta').textContent).toBe('/informes');
    expect(screen.queryByText(/^pantalla:/)).toBeNull();
  });

  it('sin el permiso y ya revalidado → rebota', async () => {
    estado.roles = ['administrador'];
    estado.permisos = ['manage_users'];
    estado.revalidando = false;
    window.history.pushState({}, '', '/informes');
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('ruta').textContent).not.toBe('/informes'));
  });
});
