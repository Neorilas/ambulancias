import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Qué entradas enseña el menú según el rol. Los flags de menú se retiraron
// (mapa §7): solo `menu_chat` sigue siendo un interruptor. El mock se porta
// como el AuthContext de verdad: superadmin por código y el resto por los
// permisos que la v55 da a sus roles (§6.4).
const estado = vi.hoisted(() => ({ roles: [], features: ['menu_chat'] }));

vi.mock('../../../context/AuthContext.jsx', async () => {
  const { permisosDe } = await import('../../helpers/permisosPorRol.js');
  const sup = () => estado.roles.includes('superadmin');
  const perm = (p) => sup() || permisosDe(estado.roles).includes(p);
  return {
    useAuth: () => ({
      canManageUsers: () => perm('manage_users'),
      canManageVehicles: () => perm('manage_vehicles'),
      canManageTrabajos: () => perm('manage_trabajos'),
      isSuperAdmin: sup,
      hasPermission: perm,
    }),
  };
});
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ isFeatureEnabled: (f) => estado.features.includes(f) }),
}));

vi.mock('../../../services/reposicion.service.js', () => ({
  reposicionService: { pendientes: vi.fn() },
  EVENTO_REPOSICION: 'reposicion:pendientes',
}));

vi.mock('../../../services/avisosMedicacion.service.js', () => ({
  avisosMedicacionService: { avisos: vi.fn() },
  EVENTO_MEDICACION: 'medicacion:avisos',
}));

vi.mock('../../../services/chat.service.js', () => ({
  chatService: { noLeidos: vi.fn() },
  EVENTO_CHAT: 'chat:no-leidos',
}));

import Sidebar from '../../../components/Layout/Sidebar.jsx';
import { reposicionService } from '../../../services/reposicion.service.js';
import { chatService } from '../../../services/chat.service.js';
import { avisosMedicacionService } from '../../../services/avisosMedicacion.service.js';

const pintar = () => render(<MemoryRouter><Sidebar isOpen onClose={() => {}} /></MemoryRouter>);

// El menú de cada rol, como en PRO (lista exacta de enlaces, en orden)
describe('Sidebar: menú por rol', () => {
  beforeEach(() => {
    estado.roles = [];
    estado.features = ['menu_chat'];
    reposicionService.pendientes.mockReset();
    reposicionService.pendientes.mockResolvedValue(0);
    chatService.noLeidos.mockReset();
    chatService.noLeidos.mockResolvedValue(0);
    avisosMedicacionService.avisos.mockReset();
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 0, pendientes_reponer: 0 });
  });

  const ADMINISTRACION = ['Dashboard', 'Mis trabajos', 'Chat', 'Vehículos', 'Trabajos', 'Mapa de flota',
    'Presupuestos', 'Postulantes', 'Informes', 'Facturas', 'Almacén', 'Botiquines', 'Reposición', 'Usuarios', 'Alertas'];

  it.each([
    [['superadmin'], ['Dashboard', 'Mis trabajos', 'Chat', 'Mis asignaciones', 'Vehículos', 'Asignaciones',
      'Trabajos', 'Mapa de flota', 'Presupuestos', 'Postulantes', 'Informes', 'Facturas', 'Almacén', 'Botiquines', 'Reposición', 'Usuarios', 'Alertas', 'Superadmin']],
    [['administrador'], ADMINISTRACION],
    [['administrador', 'tecnico'], ADMINISTRACION],
    [['gestor'], ['Dashboard', 'Mis trabajos', 'Chat', 'Vehículos', 'Trabajos', 'Botiquines', 'Reposición', 'Usuarios']],
    [['tecnico'], ['Mis trabajos', 'Chat']],
    [[], ['Mis trabajos', 'Chat']],
    // un rol creado desde la app, sin permisos: nada de gestión
    [['rol_inventado'], ['Mis trabajos', 'Chat']],
  ])('%j ve exactamente lo suyo', async (roles, esperado) => {
    estado.roles = roles;
    pintar();
    await act(async () => {});
    expect(screen.getAllByRole('link').map(l => l.textContent.replace(/\d+.*$/, '').trim())).toEqual(esperado);
  });
});

// Reposición de material (v48): administradores y gestores, con contador
describe('Sidebar: «Reposición» con el material pendiente', () => {
  beforeEach(() => {
    estado.roles = ['gestor'];
    reposicionService.pendientes.mockReset();
  });

  it('gestión con pendientes: la entrada lleva el contador', async () => {
    reposicionService.pendientes.mockResolvedValue(3);
    pintar();
    expect(await screen.findByRole('link', { name: /Reposición.*3 pendientes/ })).toHaveAttribute('href', '/reposicion');
  });

  it('sin pendientes, sin contador', async () => {
    reposicionService.pendientes.mockResolvedValue(0);
    pintar();
    await act(async () => {});
    expect(screen.getByRole('link', { name: 'Reposición' })).toBeInTheDocument();
  });

  it('el contador cambia en cuanto se marca algo como repuesto', async () => {
    reposicionService.pendientes.mockResolvedValue(2);
    pintar();
    await screen.findByRole('link', { name: /2 pendientes/ });
    act(() => { window.dispatchEvent(new CustomEvent('reposicion:pendientes', { detail: { pendientes: 1 } })); });
    expect(screen.getByRole('link', { name: /1 pendiente$/ })).toBeInTheDocument();
  });

  it('el técnico ni la ve ni pregunta', () => {
    estado.roles = ['tecnico'];
    pintar();
    expect(screen.queryByRole('link', { name: /Reposición/ })).not.toBeInTheDocument();
    expect(reposicionService.pendientes).not.toHaveBeenCalled();
  });
});

// Chat (§2.12): la entrada está en las DOS ramas del menú y solo con el flag
describe('Sidebar: «Chat» con los mensajes sin leer', () => {
  beforeEach(() => {
    estado.roles = ['tecnico'];
    estado.features = ['menu_chat'];
    reposicionService.pendientes.mockReset();
    reposicionService.pendientes.mockResolvedValue(0);
    chatService.noLeidos.mockReset();
    chatService.noLeidos.mockResolvedValue(0);
  });

  it('técnico (menú de personal): la ve, con contador', async () => {
    chatService.noLeidos.mockResolvedValue(4);
    pintar();
    expect(await screen.findByRole('link', { name: /Chat.*4 sin leer/ })).toHaveAttribute('href', '/chat');
  });

  it('gestión (menú de gestión): también la ve', async () => {
    estado.roles = ['gestor'];
    pintar();
    await act(async () => {});
    expect(screen.getByRole('link', { name: 'Chat' })).toHaveAttribute('href', '/chat');
  });

  it('el contador cambia en cuanto se lee o se escribe', async () => {
    chatService.noLeidos.mockResolvedValue(2);
    pintar();
    await screen.findByRole('link', { name: /2 sin leer/ });
    act(() => { window.dispatchEvent(new CustomEvent('chat:no-leidos', { detail: { total: 0 } })); });
    expect(screen.getByRole('link', { name: 'Chat' })).toBeInTheDocument();
  });

  it('por encima de 99, «99+»', async () => {
    chatService.noLeidos.mockResolvedValue(150);
    pintar();
    expect(await screen.findByText('99+')).toBeInTheDocument();
  });

  it('con el flag apagado ni la ve ni pregunta', () => {
    estado.features = [];
    pintar();
    expect(screen.queryByRole('link', { name: /Chat/ })).not.toBeInTheDocument();
    expect(chatService.noLeidos).not.toHaveBeenCalled();
  });
});

// Medicación (§2.13): contador rojo en «Almacén» = caducados + pendientes de reponer
describe('Sidebar: «Almacén» con los avisos de medicación', () => {
  beforeEach(() => {
    estado.roles = ['administrador'];
    estado.features = ['menu_chat'];
    reposicionService.pendientes.mockReset();
    reposicionService.pendientes.mockResolvedValue(0);
    chatService.noLeidos.mockReset();
    chatService.noLeidos.mockResolvedValue(0);
    avisosMedicacionService.avisos.mockReset();
  });

  it('con permiso: suma caducados y pendientes (lo que caduca pronto no cuenta)', async () => {
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 3, por_caducar: 9, sin_fecha: 40, pendientes_reponer: 2 });
    pintar();
    expect(await screen.findByRole('link', { name: /Almacén.*5 avisos/ })).toHaveAttribute('href', '/almacen');
  });

  it('un solo aviso, en singular', async () => {
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 1, pendientes_reponer: 0 });
    pintar();
    expect(await screen.findByRole('link', { name: /Almacén.*1 aviso$/ })).toBeInTheDocument();
  });

  it('sin avisos, sin contador', async () => {
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 0, pendientes_reponer: 0 });
    pintar();
    await act(async () => {});
    expect(screen.getByRole('link', { name: 'Almacén' })).toBeInTheDocument();
  });

  it('se actualiza tras una escritura de medicación (evento)', async () => {
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 2, pendientes_reponer: 0 });
    pintar();
    await screen.findByRole('link', { name: /2 avisos/ });
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 0, pendientes_reponer: 0 });
    await act(async () => { window.dispatchEvent(new CustomEvent('medicacion:avisos')); });
    expect(screen.getByRole('link', { name: 'Almacén' })).toBeInTheDocument();
  });

  it('si la consulta falla, sin contador y sin romper el menú', async () => {
    avisosMedicacionService.avisos.mockRejectedValue(new Error('caída'));
    pintar();
    await act(async () => {});
    expect(screen.getByRole('link', { name: 'Almacén' })).toBeInTheDocument();
  });

  it('el gestor no ve «Almacén» ni pregunta por los avisos', () => {
    estado.roles = ['gestor'];
    pintar();
    expect(screen.queryByRole('link', { name: /Almacén/ })).not.toBeInTheDocument();
    expect(avisosMedicacionService.avisos).not.toHaveBeenCalled();
  });

  it('el técnico tampoco pregunta', () => {
    estado.roles = ['tecnico'];
    pintar();
    expect(avisosMedicacionService.avisos).not.toHaveBeenCalled();
  });
});

describe('Sidebar: grupos Oficina, Almacén y Administración', () => {
  beforeEach(() => {
    estado.features = ['menu_chat'];
    reposicionService.pendientes.mockResolvedValue(0);
    chatService.noLeidos.mockResolvedValue(0);
    avisosMedicacionService.avisos.mockResolvedValue({ caducados: 0, pendientes_reponer: 0 });
  });

  it('el superadmin ve cada entrada bajo su título', () => {
    estado.roles = ['superadmin'];
    pintar();
    const titulos = [...document.querySelectorAll('nav p.micro')].map(p => p.textContent);
    expect(titulos).toEqual(['Operación', 'Flota', 'Oficina', 'Almacén', 'Administración']);
    const grupo = t => [...[...document.querySelectorAll('nav > div')]
      .find(d => d.querySelector('p.micro')?.textContent === t).querySelectorAll('a')].map(a => a.textContent);
    expect(grupo('Oficina')).toEqual(['Presupuestos', 'Postulantes', 'Informes', 'Facturas']);
    expect(grupo('Almacén')).toEqual(['Almacén', 'Botiquines', 'Reposición']);
    expect(grupo('Administración')).toEqual(['Usuarios', 'Alertas', 'Superadmin']);
  });
});
