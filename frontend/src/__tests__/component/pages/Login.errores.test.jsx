import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({ login: vi.fn(), error: vi.fn() }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ isAuthenticated: false, login: h.login }),
}));
vi.mock('../../../context/NotificationContext.jsx', () => ({
  useNotification: () => ({ notify: { error: h.error, success: vi.fn(), info: vi.fn() } }),
}));
vi.mock('../../../components/common/InstallPWAButton.jsx', () => ({ default: () => null }));

import Login from '../../../pages/Login.jsx';

const montar = () => render(<MemoryRouter initialEntries={['/login']}><Login /></MemoryRouter>);
const usuario = () => screen.getByPlaceholderText('Introduce tu usuario');
const clave = () => screen.getByPlaceholderText('Introduce tu contraseña');
const entrar = () => userEvent.click(screen.getByRole('button', { name: /^entrar$/i }));

beforeEach(() => { h.login.mockReset(); h.error.mockReset(); });

describe('Login: errores', () => {
  it('campos vacíos: pide usuario y contraseña sin llamar al servidor', async () => {
    montar();
    await entrar();
    expect(screen.getByText('Username requerido')).toBeInTheDocument();
    expect(screen.getByText('Contraseña requerida')).toBeInTheDocument();
    expect(h.login).not.toHaveBeenCalled();
  });

  it('escribir limpia el error del campo', async () => {
    montar();
    await entrar();
    await userEvent.type(usuario(), 'a');
    expect(screen.queryByText('Username requerido')).toBeNull();
  });

  it('credenciales malas: avisa y enseña «Credenciales incorrectas»', async () => {
    h.login.mockRejectedValue({ response: { status: 401, data: { message: 'Mal' } } });
    montar();
    await userEvent.type(usuario(), 'admin');
    await userEvent.type(clave(), 'x');
    await entrar();
    expect(await screen.findByText('Credenciales incorrectas')).toBeInTheDocument();
    expect(h.error).toHaveBeenCalledWith('Mal');
  });

  it('sin respuesta (red caída): mensaje genérico', async () => {
    h.login.mockRejectedValue(new Error('Network Error'));
    montar();
    await userEvent.type(usuario(), 'admin');
    await userEvent.type(clave(), 'x');
    await entrar();
    expect(h.error).toHaveBeenCalledWith('Error al iniciar sesión');
    expect(await screen.findByText('Credenciales incorrectas')).toBeInTheDocument();
  });

  it('429: enseña el mensaje del servidor', async () => {
    h.login.mockRejectedValue({ response: { status: 429, data: { message: 'Demasiados intentos' } } });
    montar();
    await userEvent.type(usuario(), 'admin');
    await userEvent.type(clave(), 'x');
    await entrar();
    expect(await screen.findAllByText('Demasiados intentos')).not.toHaveLength(0);
    expect(screen.queryByText('Credenciales incorrectas')).toBeNull();
  });

  it('mostrar y ocultar la contraseña', async () => {
    montar();
    expect(clave()).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));
    expect(clave()).toHaveAttribute('type', 'text');
    await userEvent.click(screen.getByRole('button', { name: 'Ocultar contraseña' }));
    expect(clave()).toHaveAttribute('type', 'password');
  });
});
