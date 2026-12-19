import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const useAuth = vi.fn();
vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => useAuth() }));

import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import Navbar from '../../../components/Layout/Navbar.jsx';

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

const logout = vi.fn();
const usuario = (roles, extra = {}) => ({
  user: { nombre: 'Ana', apellidos: 'Pérez', username: 'ana', roles, ...extra },
  logout,
});

function montar(onMenuToggle = vi.fn()) {
  render(
    <NotificationProvider>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/login" element={<p>pantalla login</p>} />
          <Route path="*" element={<Navbar onMenuToggle={onMenuToggle} />} />
        </Routes>
      </MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
  return onMenuToggle;
}

describe('Navbar', () => {
  beforeEach(() => {
    logout.mockReset().mockResolvedValue();
    document.documentElement.removeAttribute('data-tema');
  });

  it.each([
    ['administrador'], ['gestor'], ['tecnico'],
  ])('con rol %s muestra iniciales, nombre y roles en el menú', async (rol) => {
    useAuth.mockReturnValue(usuario([rol]));
    montar();
    expect(screen.getByText('AP')).toBeInTheDocument();
    await userEvent.click(screen.getByText('AP'));
    expect(screen.getByText('Ana Pérez')).toBeInTheDocument();
    expect(screen.getByText('@ana')).toBeInTheDocument();
    expect(screen.getByText(rol)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mi perfil' })).toHaveAttribute('href', '/perfil');
  });

  it('sin usuario, iniciales «?»', () => {
    useAuth.mockReturnValue({ ...usuario([]), user: null });
    montar();
    expect(screen.getByText('?')).toBeInTheDocument();
  });

  it('el menú de usuario se abre y se cierra con el fondo', async () => {
    useAuth.mockReturnValue(usuario(['tecnico']));
    montar();
    const user = userEvent.setup();
    await user.click(screen.getByText('AP'));
    expect(screen.getByText('Cerrar sesión')).toBeInTheDocument();
    await user.click(document.querySelector('.fixed.inset-0'));
    expect(screen.queryByText('Cerrar sesión')).not.toBeInTheDocument();
    await user.click(screen.getByText('AP'));
    await user.click(screen.getByText('AP'));   // el avatar alterna
    expect(screen.queryByText('Cerrar sesión')).not.toBeInTheDocument();
  });

  it('«Mi perfil» cierra el menú', async () => {
    useAuth.mockReturnValue(usuario(['tecnico']));
    montar();
    await userEvent.click(screen.getByText('AP'));
    await userEvent.click(screen.getByRole('link', { name: 'Mi perfil' }));
    expect(screen.queryByText('Cerrar sesión')).not.toBeInTheDocument();
  });

  it('el botón de tema alterna claro/oscuro y lo deja en <html>', async () => {
    useAuth.mockReturnValue(usuario(['tecnico']));
    montar();
    const user = userEvent.setup();
    const boton = screen.getByRole('button', { name: 'Tema oscuro' });
    expect(boton).toHaveAttribute('aria-pressed', 'false');
    await user.click(boton);
    expect(document.documentElement.dataset.tema).toBe('oscuro');
    expect(screen.getByRole('button', { name: 'Tema oscuro' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Tema oscuro' }));
    expect(document.documentElement.dataset.tema).toBeUndefined();   // el claro no deja atributo
  });

  it('cerrar sesión: logout, aviso y vuelta a /login', async () => {
    useAuth.mockReturnValue(usuario(['gestor']));
    montar();
    await userEvent.click(screen.getByText('AP'));
    await userEvent.click(screen.getByText('Cerrar sesión'));
    expect(logout).toHaveBeenCalled();
    expect(await screen.findByText('pantalla login')).toBeInTheDocument();
  });

  it('con material sin enviar avisa antes de cerrar sesión; «Esperar» no sale', async () => {
    const { encolar, contarPendientes } = await import('../../../utils/colaGasto.js');
    useAuth.mockReturnValue(usuario(['tecnico'], { id: 77 }));
    encolar(77, { asignacion_id: 5, material: 'gasas' });
    montar();
    await userEvent.click(screen.getByText('AP'));
    await userEvent.click(screen.getByText('Cerrar sesión'));
    expect(screen.getByText('Hay material sin enviar')).toBeInTheDocument();
    expect(screen.getByText(/Tienes una tanda de material gastado guardada en el móvil/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Esperar' }));
    expect(logout).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText('AP'));
    await userEvent.click(screen.getByText('Cerrar sesión'));
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar sesión igual' }));
    expect(logout).toHaveBeenCalled();
    expect(contarPendientes(77)).toBe(0);
  });

  it('el botón hamburguesa llama a onMenuToggle', async () => {
    useAuth.mockReturnValue(usuario(['tecnico']));
    const toggle = montar();
    await userEvent.click(screen.getByRole('button', { name: 'Abrir menú' }));
    expect(toggle).toHaveBeenCalled();
  });
});
