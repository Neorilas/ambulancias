import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/chat.service.js', () => ({
  chatService: { preferencias: vi.fn(), guardarPreferencias: vi.fn() },
}));

import { chatService } from '../../../services/chat.service.js';
import AvisosChatTodos from '../../../components/chat/AvisosChatTodos.jsx';

describe('AvisosChatTodos', () => {
  beforeEach(() => vi.clearAllMocks());

  it('pinta el valor guardado y lo cambia', async () => {
    chatService.preferencias.mockResolvedValue({ disponible: true, avisos_todos: true });
    chatService.guardarPreferencias.mockResolvedValue({ disponible: true, avisos_todos: false });
    render(<AvisosChatTodos />);
    const casilla = await screen.findByRole('checkbox', { name: /todos los chats/ });
    expect(casilla).toBeChecked();
    fireEvent.click(casilla);
    await waitFor(() => expect(casilla).not.toBeChecked());
    expect(chatService.guardarPreferencias).toHaveBeenCalledWith(false);
  });

  it('si no se puede guardar, lo dice y deja el valor como estaba', async () => {
    chatService.preferencias.mockResolvedValue({ disponible: true, avisos_todos: false });
    chatService.guardarPreferencias.mockRejectedValue({ response: { data: { message: 'Solo para Administración' } } });
    render(<AvisosChatTodos />);
    const casilla = await screen.findByRole('checkbox');
    fireEvent.click(casilla);
    expect(await screen.findByRole('alert')).toHaveTextContent('Solo para Administración');
    expect(casilla).not.toBeChecked();
  });

  it('no se pinta si no está disponible o si la petición falla (chat apagado)', async () => {
    chatService.preferencias.mockResolvedValueOnce({ disponible: false, avisos_todos: false });
    const { container, unmount } = render(<AvisosChatTodos />);
    await waitFor(() => expect(chatService.preferencias).toHaveBeenCalled());
    await Promise.resolve();
    expect(container).toBeEmptyDOMElement();
    unmount();

    chatService.preferencias.mockRejectedValueOnce(new Error('403'));
    const r = render(<AvisosChatTodos />);
    await waitFor(() => expect(chatService.preferencias).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(r.container).toBeEmptyDOMElement();
  });
});
