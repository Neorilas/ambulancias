import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chatService, EVENTO_CHAT } from '../../../services/chat.service';
import api from '../../../services/api';

vi.mock('../../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const ok = (data) => ({ data: { data } });

describe('chat.service', () => {
  let eventos;
  const escuchar = (e) => eventos.push(e.detail.total);

  beforeEach(() => {
    vi.resetAllMocks();
    eventos = [];
    window.addEventListener(EVENTO_CHAT, escuchar);
  });
  afterEach(() => window.removeEventListener(EVENTO_CHAT, escuchar));

  it('listar sin vista no manda vista; con vista la manda', async () => {
    api.get.mockResolvedValue(ok({ conversaciones: [{ id: 1 }] }));
    expect(await chatService.listar()).toEqual([{ id: 1 }]);
    expect(api.get).toHaveBeenLastCalledWith('/chat/conversaciones', { params: {} });
    await chatService.listar('archivados');
    expect(api.get).toHaveBeenLastCalledWith('/chat/conversaciones', { params: { vista: 'archivados' } });
  });

  it('noLeidos devuelve el total', async () => {
    api.get.mockResolvedValue(ok({ total: 4 }));
    expect(await chatService.noLeidos()).toBe(4);
    expect(api.get).toHaveBeenCalledWith('/chat/no-leidos');
  });

  it('abrirTrabajo y abrirAdministracion devuelven el id', async () => {
    api.post.mockResolvedValue(ok({ id: 9 }));
    expect(await chatService.abrirTrabajo(3)).toBe(9);
    expect(api.post).toHaveBeenLastCalledWith('/chat/trabajos/3/conversacion');
    expect(await chatService.abrirAdministracion()).toBe(9);
    expect(api.post).toHaveBeenLastCalledWith('/chat/administracion/conversacion');
    await chatService.abrirAdministracion(7);
    expect(api.post).toHaveBeenLastCalledWith('/chat/administracion/7/conversacion');
  });

  it('mensajes: sin opciones no manda params; con antes y despues, ambos', async () => {
    api.get.mockResolvedValue(ok({ mensajes: [], hay_mas: false }));
    expect(await chatService.mensajes(2)).toEqual({ mensajes: [], hay_mas: false });
    expect(api.get).toHaveBeenLastCalledWith('/chat/conversaciones/2/mensajes', { params: {} });
    await chatService.mensajes(2, { antes: 10, despues: 20 });
    expect(api.get).toHaveBeenLastCalledWith('/chat/conversaciones/2/mensajes', { params: { antes: 10, despues: 20 } });
  });

  it('participantes', async () => {
    api.get.mockResolvedValue(ok({ participantes: [{ id: 1 }] }));
    expect(await chatService.participantes(2)).toEqual([{ id: 1 }]);
    expect(api.get).toHaveBeenCalledWith('/chat/conversaciones/2/participantes');
  });

  it('enviar devuelve el mensaje y avisa al menú con el total nuevo', async () => {
    api.post.mockResolvedValue(ok({ mensaje: { id: 5 } }));
    api.get.mockResolvedValue(ok({ total: 2 }));
    expect(await chatService.enviar(2, 'hola')).toEqual({ id: 5 });
    expect(api.post).toHaveBeenCalledWith('/chat/conversaciones/2/mensajes', { texto: 'hola' });
    await vi.waitFor(() => expect(eventos).toEqual([2]));
  });

  it('si falla el total del menú, enviar sigue bien y no avisa', async () => {
    api.post.mockResolvedValue(ok({ mensaje: { id: 5 } }));
    api.get.mockRejectedValue(new Error('sin red'));
    await expect(chatService.enviar(2, 'hola')).resolves.toEqual({ id: 5 });
    await Promise.resolve();
    expect(eventos).toEqual([]);
  });

  it('un total que no es número no avisa', async () => {
    api.post.mockResolvedValue({ data: {} });
    api.get.mockResolvedValue(ok({ total: null }));
    await chatService.leido(2, 8);
    await Promise.resolve(); await Promise.resolve();
    expect(api.post).toHaveBeenCalledWith('/chat/conversaciones/2/leido', { hasta_id: 8 });
    expect(eventos).toEqual([]);
  });

  it('leido avisa al menú', async () => {
    api.post.mockResolvedValue({ data: {} });
    api.get.mockResolvedValue(ok({ total: 0 }));
    await chatService.leido(2, 8);
    await vi.waitFor(() => expect(eventos).toEqual([0]));
  });

  it('difundir devuelve los destinatarios', async () => {
    api.post.mockResolvedValue(ok({ destinatarios: 12 }));
    expect(await chatService.difundir('aviso')).toBe(12);
    expect(api.post).toHaveBeenCalledWith('/chat/difusiones', { texto: 'aviso' });
  });
});
