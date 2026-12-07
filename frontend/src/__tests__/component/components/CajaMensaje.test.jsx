import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CajaMensaje from '../../../components/chat/CajaMensaje.jsx';
import { CHAT_TEXTO_MAX } from '../../../utils/constants.js';

const tactil = (v) => { window.matchMedia = vi.fn(() => ({ matches: v })); };

beforeEach(() => { tactil(false); });

describe('CajaMensaje', () => {
  it('con la caja vacía el botón está deshabilitado y Enter no envía', () => {
    const onEnviar = vi.fn();
    render(<CajaMensaje onEnviar={onEnviar} />);
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText('Mensaje'), { key: 'Enter' });
    expect(onEnviar).not.toHaveBeenCalled();
  });

  it('Enter envía el texto recortado y vacía la caja', async () => {
    const onEnviar = vi.fn().mockResolvedValue();
    render(<CajaMensaje onEnviar={onEnviar} />);
    const area = screen.getByLabelText('Mensaje');
    await userEvent.type(area, '  hola  ');
    fireEvent.keyDown(area, { key: 'Enter' });
    await waitFor(() => expect(onEnviar).toHaveBeenCalledWith('hola'));
    await waitFor(() => expect(area).toHaveValue(''));
  });

  it('Mayús+Enter no envía', async () => {
    const onEnviar = vi.fn();
    render(<CajaMensaje onEnviar={onEnviar} />);
    const area = screen.getByLabelText('Mensaje');
    await userEvent.type(area, 'hola');
    fireEvent.keyDown(area, { key: 'Enter', shiftKey: true });
    expect(onEnviar).not.toHaveBeenCalled();
  });

  it('en pantalla táctil Enter no envía; el botón sí', async () => {
    tactil(true);
    const onEnviar = vi.fn().mockResolvedValue();
    render(<CajaMensaje onEnviar={onEnviar} />);
    const area = screen.getByLabelText('Mensaje');
    await userEvent.type(area, 'hola');
    fireEvent.keyDown(area, { key: 'Enter' });
    expect(onEnviar).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(onEnviar).toHaveBeenCalledWith('hola');
  });

  it('si el envío falla el texto se queda para reintentar', async () => {
    const onEnviar = vi.fn().mockRejectedValue(new Error('red'));
    render(<CajaMensaje onEnviar={onEnviar} />);
    const area = screen.getByLabelText('Mensaje');
    await userEvent.type(area, 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar' })).not.toBeDisabled());
    expect(area).toHaveValue('hola');
  });

  it('cerca del límite enseña el contador, en rojo al llegar', () => {
    render(<CajaMensaje onEnviar={vi.fn()} />);
    const area = screen.getByLabelText('Mensaje');
    fireEvent.change(area, { target: { value: 'a'.repeat(1800) } });
    expect(screen.getByText(`1800/${CHAT_TEXTO_MAX}`)).not.toHaveClass('text-bad-600');
    fireEvent.change(area, { target: { value: 'a'.repeat(CHAT_TEXTO_MAX) } });
    expect(screen.getByText(`${CHAT_TEXTO_MAX}/${CHAT_TEXTO_MAX}`)).toHaveClass('text-bad-600');
  });
});
