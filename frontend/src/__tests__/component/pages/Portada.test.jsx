import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { permisosDe } from '../../helpers/permisosPorRol.js';

// La App DE VERDAD, con sus rutas y su ProtectedRoute: lo que se prueba es que
// la portada (utils/portada.js) y las guardias de App.jsx se entiendan. Si la
// portada manda a una pantalla que la guardia rechaza, la guardia rebota a `/`
// y la portada vuelve a mandar allí: bucle. El test unitario de rutaPortada no
// lo ve, porque tiene que replicar la guardia a mano. Aquí solo se simulan los
// contextos (quién es y qué flags hay) y se sustituyen las páginas por un
// rótulo.
const estado = vi.hoisted(() => ({
  roles: [],
  features: [],
  errorCarga: false,
  reload: null,
}));

vi.mock('../../../context/AuthContext.jsx', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({
    isAuthenticated: true,
    loading: false,
    salidaVoluntaria: false,
    hasRole: (r) => estado.roles.includes(r),
    isSuperAdmin: () => estado.roles.includes('superadmin'),
    // Como el de verdad: el superadmin pasa siempre; el resto, por los permisos de su rol
    hasPermission: (p) => estado.roles.includes('superadmin') || permisosDe(estado.roles).includes(p),
  }),
}));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  FeaturesProvider: ({ children }) => children,
  // Como el de verdad: al superadmin le dice que sí a todo.
  useFeatures: () => ({
    features: estado.features,
    loading: false,
    errorCarga: estado.errorCarga,
    reload: estado.reload,
    isFeatureEnabled: (f) => estado.roles.includes('superadmin') || estado.features.includes(f),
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
vi.mock('../../../pages/facturas/Facturas.jsx', () => ({ default: () => 'pantalla:Facturas' }));

import App from '../../../App.jsx';

const PANTALLA = {
  '/trabajos': 'pantalla:TrabajoList',
  '/mis-trabajos': 'pantalla:MisTrabajos',
  '/mis-asignaciones': 'pantalla:MisAsignaciones',
  '/asignaciones': 'pantalla:AsignacionList',
  '/flota': 'pantalla:MapaFlota',
  '/dashboard': 'pantalla:Dashboard',
  '/perfil': 'pantalla:Perfil',
};

// Cada redirección es un `replaceState`. Un bucle no acaba nunca: se corta a
// las 30 para que el test falle diciendo qué pasa en vez de colgarse.
const MAX_SALTOS = 30;
let saltos;
let replaceOriginal;

beforeEach(() => {
  saltos = 0;
  replaceOriginal = window.history.replaceState;
  window.history.replaceState = function (...args) {
    saltos += 1;
    if (saltos > MAX_SALTOS) throw new Error(`bucle de redirección (último destino: ${args[2]})`);
    return replaceOriginal.apply(this, args);
  };
  estado.errorCarga = false;
  estado.reload = vi.fn();
});

afterEach(() => {
  window.history.replaceState = replaceOriginal;
});

function entrar(ruta, roles, features) {
  estado.roles = roles;
  estado.features = features;
  window.history.pushState({}, '', ruta);
  render(<App />);
}

async function esperarEn(ruta) {
  expect(await screen.findByText(PANTALLA[ruta])).toBeInTheDocument();
  expect(screen.getByTestId('ruta').textContent).toBe(ruta);
  expect(saltos).toBeLessThan(5);
}

// El único flag que queda es el del chat (mapa §7): las pantallas se abren por rol.
const FLAGS = ['menu_chat'];

const RUTAS = ['/', '/trabajos', '/mis-trabajos', '/mis-asignaciones', '/asignaciones', '/flota', '/dashboard'];

// [roles, dónde acaba entrando por cada una de RUTAS]
const CASOS = [
  [['administrador'],            ['/trabajos', '/trabajos', '/mis-trabajos', '/trabajos', '/trabajos', '/flota', '/dashboard']],
  [['administrador', 'tecnico'], ['/trabajos', '/trabajos', '/mis-trabajos', '/trabajos', '/trabajos', '/flota', '/dashboard']],
  // /asignaciones y /mis-asignaciones: solo superadmin
  [['superadmin'],               ['/trabajos', '/trabajos', '/mis-trabajos', '/mis-asignaciones', '/asignaciones', '/flota', '/dashboard']],
  [['gestor'],                   ['/mis-trabajos', '/trabajos', '/mis-trabajos', '/mis-trabajos', '/mis-trabajos', '/mis-trabajos', '/dashboard']],
  [['tecnico'],                  ['/mis-trabajos', '/mis-trabajos', '/mis-trabajos', '/mis-trabajos', '/mis-trabajos', '/mis-trabajos', '/mis-trabajos']],
];

describe('Portada con las guardias de verdad: acaba en una pantalla, sin bucle', () => {
  const filas = CASOS.flatMap(([roles, destinos]) =>
    RUTAS.map((ruta, i) => [roles.join('+'), ruta, destinos[i], roles]));

  it.each(filas)('%s entrando por %s → %s', async (_r, ruta, destino, roles) => {
    entrar(ruta, roles, FLAGS);
    await esperarEn(destino);
  });

  it('una URL que no existe también acaba en la portada', async () => {
    entrar('/no-existe', ['tecnico'], FLAGS);
    await esperarEn('/mis-trabajos');
  });
});

describe('Si no se pudieron cargar los flags', () => {
  beforeEach(() => { estado.errorCarga = true; });

  it('la portada lo dice y ofrece reintentar, en vez de mandar a otra pantalla', async () => {
    const user = userEvent.setup();
    entrar('/', ['tecnico'], []);

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar la configuración');
    expect(screen.getByTestId('ruta').textContent).toBe('/');

    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(estado.reload).toHaveBeenCalledTimes(1);
  });

  it('quien abre una pantalla con flag (el chat) acaba en ese aviso, no en bucle', async () => {
    entrar('/chat', ['tecnico'], []);
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo cargar la configuración');
    expect(screen.getByTestId('ruta').textContent).toBe('/');
    expect(saltos).toBeLessThan(5);
  });

  it('administración abre «Trabajos»: ya no lleva flag', async () => {
    entrar('/trabajos', ['administrador'], []);
    expect(await screen.findByText('pantalla:TrabajoList')).toBeInTheDocument();
    expect(screen.getByTestId('ruta').textContent).toBe('/trabajos');
  });
});
