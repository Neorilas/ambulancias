import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const post = vi.fn();
vi.mock('../../../services/api.js', () => ({ default: { post: (...a) => post(...a) } }));

// El módulo guarda `instalado` a nivel de módulo: cada caso lo importa de nuevo.
// Los handlers se capturan con spyOn y se llaman a mano (dispatchEvent llegaría
// también a los listeners de casos anteriores).
async function instalar() {
  vi.resetModules();
  const win = vi.spyOn(window, 'addEventListener');
  const doc = vi.spyOn(document, 'addEventListener');
  const mod = await import('../../../utils/reporteErrores.js');
  const { PREFIJO } = await import('../../../utils/sessionStorage.js');
  mod.instalarReporteDeErrores();
  const handler = (espia, nombre) => espia.mock.calls.find(c => c[0] === nombre)?.[1];
  const cola = () => JSON.parse(localStorage.getItem(PREFIJO + 'erroresPendientes') || '[]');
  return {
    mod, cola, win, doc,
    onError: handler(win, 'error'),
    onRechazo: handler(win, 'unhandledrejection'),
    onOnline: handler(win, 'online'),
    onVisible: handler(doc, 'visibilitychange'),
  };
}

describe('instalarReporteDeErrores', () => {
  beforeEach(async () => {
    localStorage.clear();
    post.mockReset().mockResolvedValue({});
    vi.useFakeTimers();
    const { PREFIJO } = await import('../../../utils/sessionStorage.js');
    localStorage.setItem(PREFIJO + 'accessToken', 'at');
    localStorage.setItem(PREFIJO + 'user', '{"id":7}');
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('ignora «Script error.», ResizeObserver loop y un error sin mensaje', async () => {
    const { onError, cola } = await instalar();
    onError({ message: 'Script error.' });
    onError({ message: 'ResizeObserver loop completed with undelivered notifications.' });
    onError({});
    expect(cola()).toEqual([]);
  });

  it('un error con pila la guarda; sin pila usa fichero:línea:columna; sin nada, null', async () => {
    const { onError, cola } = await instalar();
    onError({ message: 'uno', error: { stack: 'PILA' } });
    onError({ message: 'dos', filename: 'app.js', lineno: 3, colno: 9 });
    onError({ message: 'tres' });
    const filas = cola();
    expect(filas.map(f => [f.tipo, f.mensaje, f.stack])).toEqual([
      ['js', 'uno', 'PILA'], ['js', 'dos', 'app.js:3:9'], ['js', 'tres', null],
    ]);
  });

  it('unhandledrejection: de axios se ignora; con Error y con texto se guarda', async () => {
    const { onRechazo, cola } = await instalar();
    onRechazo({ reason: { isAxiosError: true, message: 'x' } });
    expect(cola()).toEqual([]);
    onRechazo({ reason: Object.assign(new Error('fallo'), { stack: 'S' }) });
    onRechazo({ reason: 'texto suelto' });
    expect(cola().map(f => [f.tipo, f.mensaje, f.stack])).toEqual([
      ['promesa', 'fallo', 'S'], ['promesa', 'texto suelto', null],
    ]);
  });

  it('online envía lo pendiente', async () => {
    const { onOnline, mod } = await instalar();
    mod.registrarError({ tipo: 'red', mensaje: 'x', metodo: 'GET', url: '/a' });
    onOnline();
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('visibilitychange envía solo si la pestaña pasa a visible', async () => {
    const { onVisible, mod } = await instalar();
    mod.registrarError({ tipo: 'red', mensaje: 'x', metodo: 'GET', url: '/a' });
    const estado = vi.spyOn(document, 'visibilityState', 'get');
    estado.mockReturnValue('hidden');
    onVisible();
    await vi.advanceTimersByTimeAsync(0);
    expect(post).not.toHaveBeenCalled();
    estado.mockReturnValue('visible');
    onVisible();
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('al instalar programa un envío de lo que quedó de la vez anterior', async () => {
    const { mod, cola } = await instalar();
    mod.registrarError({ tipo: 'red', mensaje: 'x', metodo: 'GET', url: '/a' });
    expect(post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(mod.ESPERA_ENVIO_MS ?? 10_000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(cola()).toEqual([]);
  });

  it('una segunda llamada no engancha otra vez', async () => {
    const { mod, win } = await instalar();
    const antes = win.mock.calls.length;
    mod.instalarReporteDeErrores();
    expect(win.mock.calls.length).toBe(antes);
  });
});
