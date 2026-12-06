import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/chat.service.js', () => ({
  chatService: { mensajes: vi.fn(), participantes: vi.fn(), enviar: vi.fn(), leido: vi.fn() },
  EVENTO_CHAT: 'chat:no-leidos',
}));

import { chatService } from '../../../services/chat.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import Conversacion from '../../../components/chat/Conversacion.jsx';

// jsdom no maqueta: la caja de mensajes mide lo que diga `medidas` y guarda su
// scrollTop. 400 px visibles.
const medidas = { alto: 1000 };
const tops = new WeakMap();
const esCaja = (el) => el.dataset?.testid === 'mensajes';
// Los mensajes antiguos miden 500 px más en cuanto están pintados (como en el
// navegador: el alto cambia al pintar, no al llegar la respuesta)
const alto = (el) => medidas.alto + (el.textContent.includes('viejo') ? 500 : 0);
const originales = {};

function msg(id, texto = `m${id}`) {
  return { id, texto, autor: 'Ana', propio: false, created_at: '2026-12-06T10:00:00Z' };
}

function montar() {
  render(<NotificationProvider><Conversacion id={7} onVolver={() => {}} /></NotificationProvider>);
}

const caja = () => screen.getByTestId('mensajes');
const sondeo = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

describe('Conversacion: scroll', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    medidas.alto = 1000;
    for (const p of ['scrollHeight', 'clientHeight', 'scrollTop']) {
      originales[p] = Object.getOwnPropertyDescriptor(Element.prototype, p);
    }
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true, get() { return esCaja(this) ? alto(this) : 0; },
    });
    Object.defineProperty(Element.prototype, 'clientHeight', {
      configurable: true, get() { return esCaja(this) ? 400 : 0; },
    });
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get() { return tops.get(this) || 0; },
      set(v) { tops.set(this, Math.max(0, Math.min(v, (esCaja(this) ? alto(this) : 0) - 400))); },
    });
    chatService.participantes.mockResolvedValue([]);
    chatService.leido.mockResolvedValue();
    chatService.mensajes.mockResolvedValueOnce({
      mensajes: [msg(1), msg(2), msg(3)], hay_mas: true,
      conversacion: { titulo: 'Maratón', tipo: 'trabajo', puede_escribir: true },
    });
  });

  afterEach(() => {
    for (const [p, d] of Object.entries(originales)) {
      if (d) Object.defineProperty(Element.prototype, p, d);
      else delete Element.prototype[p];
    }
  });

  it('al abrir, baja al último mensaje', async () => {
    montar();
    await screen.findByText('m3');
    expect(caja().scrollTop).toBe(600);
  });

  it('abajo del todo: lo que llega por el sondeo le sigue llevando abajo', async () => {
    montar();
    await screen.findByText('m3');
    medidas.alto = 1100;
    chatService.mensajes.mockResolvedValueOnce({ mensajes: [msg(4)] });
    await sondeo();
    await screen.findByText('m4');
    expect(caja().scrollTop).toBe(700);
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();
  });

  it('leyendo arriba: no le arrastra; «Mensajes nuevos ↓» le baja', async () => {
    montar();
    await screen.findByText('m3');
    caja().scrollTop = 100;
    fireEvent.scroll(caja());
    medidas.alto = 1100;
    chatService.mensajes.mockResolvedValueOnce({ mensajes: [msg(4)] });
    await sondeo();
    await screen.findByText('m4');
    expect(caja().scrollTop).toBe(100);
    await userEvent.click(screen.getByRole('button', { name: 'Mensajes nuevos ↓' }));
    expect(caja().scrollTop).toBe(700);
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();
  });

  it('cargar anteriores no mueve lo que se está leyendo', async () => {
    montar();
    await screen.findByText('m3');
    caja().scrollTop = 0;
    fireEvent.scroll(caja());
    chatService.mensajes.mockResolvedValueOnce({ mensajes: [msg(-1, 'viejo')], hay_mas: false });
    await userEvent.click(screen.getByRole('button', { name: 'Cargar anteriores' }));
    await screen.findByText('viejo');
    expect(caja().scrollTop).toBe(500);
  });

  it('al enviar, baja aunque estuviera arriba', async () => {
    chatService.enviar.mockResolvedValue({ ...msg(9, 'mío'), propio: true });
    montar();
    await screen.findByText('m3');
    caja().scrollTop = 0;
    fireEvent.scroll(caja());
    medidas.alto = 1100;
    await userEvent.type(screen.getByLabelText('Mensaje'), 'hola');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await screen.findByText('mío');
    await waitFor(() => expect(caja().scrollTop).toBe(700));
  });
});
