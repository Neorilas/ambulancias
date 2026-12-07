import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/users.service.js', () => ({
  usersService: { resetPassword: vi.fn() },
}));

import { usersService }       from '../../../services/users.service.js';
import ResetPasswordModal     from '../../../pages/users/ResetPasswordModal.jsx';
import { montar }             from '../../helpers/montar.jsx';

const USUARIO = { id: 7, username: 'ana7', nombre: 'Ana', apellidos: 'Ruiz' };
const FALLO = /Mínimo 10 caracteres/;

function abrir() {
  const onClose = vi.fn();
  const u = userEvent.setup();
  montar(<ResetPasswordModal user={USUARIO} onClose={onClose} />, { auth: false });
  return { u, onClose };
}
const boton = (n) => screen.getByRole('button', { name: n });

beforeEach(() => {
  vi.clearAllMocks();
  usersService.resetPassword.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe('ResetPasswordModal', () => {
  it('modo automático: manda un payload vacío y enseña la contraseña generada', async () => {
    usersService.resetPassword.mockResolvedValue({ password: 'GenClave-123' });
    const { u, onClose } = abrir();
    await u.click(boton('Resetear contraseña'));
    await act(async () => {});
    expect(usersService.resetPassword).toHaveBeenCalledWith(7, {});
    expect(screen.getByText('GenClave-123')).toBeInTheDocument();
    await u.click(boton('Hecho'));
    expect(onClose).toHaveBeenCalled();
  });

  it('manual con contraseña débil: error, y no llama; se borra al teclear y al cambiar de modo', async () => {
    const { u } = abrir();
    await u.click(screen.getByRole('radio', { name: /manualmente/ }));
    await u.type(screen.getByPlaceholderText(/Nueva contraseña/), 'corta');
    await u.click(boton('Resetear contraseña'));
    expect(screen.getByText(FALLO)).toBeInTheDocument();
    expect(usersService.resetPassword).not.toHaveBeenCalled();
    await u.type(screen.getByPlaceholderText(/Nueva contraseña/), 'x');
    expect(screen.queryByText(FALLO)).not.toBeInTheDocument();
    await u.click(boton('Resetear contraseña'));
    expect(screen.getByText(FALLO)).toBeInTheDocument();
    await u.click(screen.getByRole('radio', { name: /automáticamente/ }));
    expect(screen.queryByText(FALLO)).not.toBeInTheDocument();
    await u.click(screen.getByRole('radio', { name: /manualmente/ }));
    expect(screen.queryByText(FALLO)).not.toBeInTheDocument();
  });

  it('manual de un solo tipo de carácter, aunque larga, no vale', async () => {
    const { u } = abrir();
    await u.click(screen.getByRole('radio', { name: /manualmente/ }));
    await u.type(screen.getByPlaceholderText(/Nueva contraseña/), 'abcdefghijkl');
    await u.click(boton('Resetear contraseña'));
    expect(screen.getByText(FALLO)).toBeInTheDocument();
  });

  it('manual válida: manda la contraseña escrita', async () => {
    usersService.resetPassword.mockResolvedValue({ password: 'Abcdefghij1' });
    const { u } = abrir();
    await u.click(screen.getByRole('radio', { name: /manualmente/ }));
    await u.type(screen.getByPlaceholderText(/Nueva contraseña/), 'Abcdefghij1');
    await u.click(boton('Resetear contraseña'));
    await act(async () => {});
    expect(usersService.resetPassword).toHaveBeenCalledWith(7, { password: 'Abcdefghij1' });
  });

  it('un error del servidor avisa con su mensaje o con uno genérico y se puede reintentar', async () => {
    usersService.resetPassword
      .mockRejectedValueOnce({ response: { data: { message: 'No autorizado' } } })
      .mockRejectedValueOnce(new Error('x'));
    const { u } = abrir();
    await u.click(boton('Resetear contraseña'));
    await act(async () => {});
    expect(screen.getByText('No autorizado')).toBeInTheDocument();
    await u.click(boton('Resetear contraseña'));
    await act(async () => {});
    expect(screen.getByText('Error al resetear la contraseña')).toBeInTheDocument();
  });

  it('Cancelar cierra', async () => {
    const { u, onClose } = abrir();
    await u.click(boton('Cancelar'));
    expect(onClose).toHaveBeenCalled();
  });

  describe('copiar', () => {
    beforeEach(() => { usersService.resetPassword.mockResolvedValue({ password: 'GenClave-123' }); });
    afterEach(() => { delete navigator.clipboard; });

    it('copia al portapapeles y vuelve a «Copiar» a los 2 s', async () => {
      const writeText = vi.fn().mockResolvedValue();
      const { u } = abrir();
      // userEvent.setup() instala su propio portapapeles: se pisa después
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await u.click(boton('Resetear contraseña'));
      await act(async () => {});
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      await act(async () => { boton('Copiar').click(); });
      expect(writeText).toHaveBeenCalledWith('GenClave-123');
      expect(boton('Copiado')).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(2100); });
      expect(boton('Copiar')).toBeInTheDocument();
    });

    it('si el portapapeles falla, avisa', async () => {
      const { u } = abrir();
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true });
      await u.click(boton('Resetear contraseña'));
      await act(async () => {});
      await u.click(boton('Copiar'));
      expect(screen.getByText('No se pudo copiar al portapapeles')).toBeInTheDocument();
    });
  });
});
