import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Qué entradas enseña el menú según rol y flags. El menú del técnico (sin
// acceso de gestión) llevaba «Mis asignaciones» con `show: true` fijo: con el
// flag apagado en PRO se veía igual y la guardia lo devolvía a la portada.
const estado = vi.hoisted(() => ({ gestion: false, features: [] }));

vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    canAccessGestion: () => estado.gestion,
    canManageUsers: () => estado.gestion,
    canManageVehicles: () => estado.gestion,
    canManageTrabajos: () => estado.gestion,
    isAdmin: () => estado.gestion,
    isSuperAdmin: () => false,
  }),
}));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ isFeatureEnabled: (f) => estado.features.includes(f) }),
}));

vi.mock('../../../services/reposicion.service.js', () => ({
  reposicionService: { pendientes: vi.fn() },
  EVENTO_REPOSICION: 'reposicion:pendientes',
}));

vi.mock('../../../services/chat.service.js', () => ({
  chatService: { noLeidos: vi.fn() },
  EVENTO_CHAT: 'chat:no-leidos',
}));

import Sidebar from '../../../components/Layout/Sidebar.jsx';
import { reposicionService } from '../../../services/reposicion.service.js';
import { chatService } from '../../../services/chat.service.js';

const pintar = () => render(<MemoryRouter><Sidebar isOpen onClose={() => {}} /></MemoryRouter>);

describe('Sidebar: «Mis asignaciones» obedece a su flag', () => {
  beforeEach(() => {
    estado.gestion = false;
    estado.features = [];
  });

  it('técnico con los flags de PRO: «Mis trabajos» sí, «Mis asignaciones» no', () => {
    estado.features = ['menu_mis_trabajos'];
    pintar();
    expect(screen.getByRole('link', { name: 'Mis trabajos' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Mis asignaciones' })).not.toBeInTheDocument();
  });

  it('técnico con el flag encendido: la ve', () => {
    estado.features = ['menu_mis_asignaciones'];
    pintar();
    expect(screen.getByRole('link', { name: 'Mis asignaciones' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Mis trabajos' })).not.toBeInTheDocument();
  });

  // Menú vacío a propósito: la portada cae en /perfil, que va en la barra de
  // arriba. Mejor eso que un enlace que la guardia rebota.
  it('técnico con los dos apagados: ningún enlace', () => {
    pintar();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('gestión con el flag apagado: tampoco la ve', () => {
    estado.gestion = true;
    estado.features = ['menu_mis_trabajos'];
    pintar();
    expect(screen.getByRole('link', { name: 'Mis trabajos' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Mis asignaciones' })).not.toBeInTheDocument();
  });

  it('gestión con el flag encendido: la ve', () => {
    estado.gestion = true;
    estado.features = ['menu_mis_asignaciones'];
    pintar();
    expect(screen.getByRole('link', { name: 'Mis asignaciones' })).toBeInTheDocument();
  });
});

// Reposición de material (v48): administradores y gestores, con contador
describe('Sidebar: «Reposición» con el material pendiente', () => {
  beforeEach(() => {
    estado.gestion = true;
    estado.features = ['menu_reposicion'];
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
    estado.gestion = false;
    pintar();
    expect(screen.queryByRole('link', { name: /Reposición/ })).not.toBeInTheDocument();
    expect(reposicionService.pendientes).not.toHaveBeenCalled();
  });

  it('con el flag apagado tampoco', () => {
    estado.features = [];
    pintar();
    expect(screen.queryByRole('link', { name: /Reposición/ })).not.toBeInTheDocument();
    expect(reposicionService.pendientes).not.toHaveBeenCalled();
  });
});

// Chat (§2.12): la entrada está en las DOS ramas del menú y solo con el flag
describe('Sidebar: «Chat» con los mensajes sin leer', () => {
  beforeEach(() => {
    estado.gestion = false;
    estado.features = ['menu_chat'];
    chatService.noLeidos.mockReset();
    chatService.noLeidos.mockResolvedValue(0);
  });

  it('técnico (menú de personal): la ve, con contador', async () => {
    chatService.noLeidos.mockResolvedValue(4);
    pintar();
    expect(await screen.findByRole('link', { name: /Chat.*4 sin leer/ })).toHaveAttribute('href', '/chat');
  });

  it('gestión (menú de gestión): también la ve', async () => {
    estado.gestion = true;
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
    estado.features = ['menu_mis_trabajos'];
    pintar();
    expect(screen.queryByRole('link', { name: /Chat/ })).not.toBeInTheDocument();
    expect(chatService.noLeidos).not.toHaveBeenCalled();
  });
});
