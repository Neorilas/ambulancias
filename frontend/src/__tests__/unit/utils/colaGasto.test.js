import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../../services/api.js', () => ({ default: { post: vi.fn() } }));

import api from '../../../services/api.js';
import {
  encolar, pendientesDe, contarPendientes, descartar, borrarCola, enviarPendientes, esReintentable,
  instalarColaGasto, guardarMedicacion, leerMedicacion, nuevoClienteId, EVENTO_COLA_GASTO, REINTENTO_MS, _reiniciar,
} from '../../../utils/colaGasto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const tanda = (extra = {}) => ({ asignacion_id: 5, material: ' gasas ', medicacion: [], ...extra });
const fallo = (status, message) => Object.assign(new Error('x'), status ? { response: { status, data: { message } } } : {});

describe('colaGasto', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    _reiniciar();
  });

  it('encola con un UUID, por usuario y por asignación, y avisa del cambio', () => {
    const oido = vi.fn();
    window.addEventListener(EVENTO_COLA_GASTO, oido);
    const e = encolar(1, tanda({ medicacion: [{ lote_id: 3, cantidad: 1 }], momento: 'cierre', usuario: 'Ana' }));
    window.removeEventListener(EVENTO_COLA_GASTO, oido);
    expect(e.cliente_id).toMatch(UUID);
    expect(e).toEqual(expect.objectContaining({
      asignacion_id: 5, material: 'gasas', caducidades_revisadas: true, momento: 'cierre', usuario: 'Ana', estado: 'pendiente',
    }));
    encolar(1, tanda({ asignacion_id: 6 }));
    encolar(2, tanda());
    expect(pendientesDe(1, 5)).toHaveLength(1);
    expect(pendientesDe(1, '6')).toHaveLength(1);
    expect(contarPendientes(1)).toBe(2);
    expect(contarPendientes(2)).toBe(1);
    expect(pendientesDe(null, 5)).toEqual([]);
    expect(oido).toHaveBeenCalled();
  });

  it('una cola rota se lee vacía', () => {
    encolar(1, tanda());
    const clave = Object.keys(localStorage).find(k => k.endsWith('gastoPendiente:1'));
    localStorage.setItem(clave, '{roto');
    expect(contarPendientes(1)).toBe(0);
    localStorage.setItem(clave, '"x"');
    expect(contarPendientes(1)).toBe(0);
  });

  it('envía en orden y saca de la cola lo que llega (también un «ya estaba»)', async () => {
    const a = encolar(1, tanda({ material: 'a' }));
    encolar(1, tanda({ material: 'b', medicacion: [{ lote_id: 3, cantidad: 2, nombre: 'X' }] }));
    api.post.mockResolvedValueOnce({ data: {} }).mockResolvedValueOnce({ data: { data: { ya_registrada: true } } });
    const r = await enviarPendientes(1);
    expect(r).toEqual({ enviadas: 2, pendientes: 0, rechazadas: 0 });
    expect(api.post).toHaveBeenNthCalledWith(1, '/asignaciones/5/gasto', expect.objectContaining({ cliente_id: a.cliente_id, material: 'a' }));
    expect(api.post.mock.calls[1][1].medicacion).toEqual([{ lote_id: 3, cantidad: 2 }]);
    expect(contarPendientes(1)).toBe(0);
  });

  it('sin red se queda pendiente y no sigue con las demás', async () => {
    encolar(1, tanda());
    encolar(1, tanda());
    api.post.mockRejectedValue(fallo());
    expect(await enviarPendientes(1)).toEqual({ enviadas: 0, pendientes: 2, rechazadas: 0 });
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('un 409 la deja rechazada con el motivo y no se vuelve a mandar sola', async () => {
    const e = encolar(1, tanda());
    api.post.mockRejectedValueOnce(fallo(409, 'De ADRENALINA solo quedan 0'));
    expect(await enviarPendientes(1)).toEqual({ enviadas: 0, pendientes: 0, rechazadas: 1 });
    expect(pendientesDe(1, 5)[0]).toEqual(expect.objectContaining({ estado: 'rechazada', motivo: 'De ADRENALINA solo quedan 0' }));
    await enviarPendientes(1);
    expect(api.post).toHaveBeenCalledTimes(1);
    api.post.mockRejectedValueOnce(fallo(400));
    encolar(1, tanda());
    await enviarPendientes(1);
    expect(pendientesDe(1, 5)[1].motivo).toBe('No se pudo apuntar');
    descartar(1, e.cliente_id);
    expect(pendientesDe(1, 5)).toHaveLength(1);
  });

  it('solo la asignación pedida; una llamada durante otra pasada hace la suya después', async () => {
    encolar(1, tanda({ asignacion_id: 7 }));
    encolar(1, tanda());
    let soltar;
    api.post.mockImplementationOnce(() => new Promise(r => { soltar = r; })).mockResolvedValue({ data: {} });
    const p1 = enviarPendientes(1, { asignacionId: 5 });
    encolar(1, tanda({ material: 'nueva' })); // la primera pasada ya leyó la cola
    const p2 = enviarPendientes(1, { asignacionId: 5 });
    soltar({ data: {} });
    expect(await p1).toEqual({ enviadas: 1, pendientes: 2, rechazadas: 0 });
    expect(await p2).toEqual({ enviadas: 1, pendientes: 1, rechazadas: 0 });
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(pendientesDe(1, 7)).toHaveLength(1);
  });

  it('qué se reintenta', () => {
    expect(esReintentable(fallo())).toBe(true);
    for (const s of [401, 408, 429, 500, 502]) expect(esReintentable(fallo(s))).toBe(true);
    for (const s of [400, 403, 404, 409]) expect(esReintentable(fallo(s))).toBe(false);
  });

  it('borrar la cola al cerrar sesión', () => {
    encolar(1, tanda());
    borrarCola(1);
    borrarCola(null);
    expect(contarPendientes(1)).toBe(0);
  });

  it('la medicación guardada para usarla sin red', () => {
    expect(leerMedicacion(5)).toBeNull();
    guardarMedicacion(5, { lotes: [{ lote_id: 1 }] });
    expect(leerMedicacion(5)).toEqual(expect.objectContaining({ lotes: [{ lote_id: 1 }], guardado_at: expect.any(String) }));
  });

  it('UUID también sin crypto.randomUUID', () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      expect(nuevoClienteId()).toMatch(UUID);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: original, configurable: true });
    }
  });

  describe('reintentos solos', () => {
    afterEach(() => vi.useRealTimers());
    it('al volver la red, al volver a la pestaña y cada 30 s mientras quede algo', async () => {
      vi.useFakeTimers();
      api.post.mockRejectedValue(fallo());
      const quitar = instalarColaGasto(() => 1);
      window.dispatchEvent(new Event('online'));
      expect(api.post).not.toHaveBeenCalled(); // nada en la cola
      encolar(1, tanda());
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.post).toHaveBeenCalledTimes(1);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.post).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(REINTENTO_MS);
      expect(api.post).toHaveBeenCalledTimes(3);
      quitar();
      await vi.advanceTimersByTimeAsync(REINTENTO_MS);
      expect(api.post).toHaveBeenCalledTimes(3);
    });
    it('sin sesión no hace nada', async () => {
      encolar(1, tanda());
      const quitar = instalarColaGasto(() => null);
      window.dispatchEvent(new Event('online'));
      expect(api.post).not.toHaveBeenCalled();
      quitar();
    });
  });
});
