import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react';

// ultraCache es de módulo: cada test carga el hook de cero (como granAngular).
let useCameraStream;
let ultimo;
let track;
let trackParado;

function Harness(props) {
  const h = useCameraStream(props);
  ultimo = h;
  return (
    <div>
      <video ref={h.videoRef} />
      <canvas ref={h.canvasRef} />
      <span data-testid="estado">{`${h.cameraReady}|${h.errorTipo}|${h.facingMode}|${h.isLandscape}`}</span>
      <span data-testid="area">{JSON.stringify(h.areaVideo)}</span>
      <button onClick={h.toggleCamera}>girar</button>
    </div>
  );
}
const estado = () => screen.getByTestId('estado').textContent;

function mediaOk() {
  navigator.mediaDevices = {
    getUserMedia: vi.fn(async () => {
      track = { getCapabilities: () => ({}), getSettings: () => ({}), applyConstraints: vi.fn(), stop: vi.fn() };
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    }),
    enumerateDevices: vi.fn().mockResolvedValue([]),
  };
}
const fallar = (name, message = 'x') => {
  navigator.mediaDevices = {
    getUserMedia: vi.fn(async () => { throw Object.assign(new Error(message), { name }); }),
  };
};

describe('useCameraStream — casos que faltaban', () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ useCameraStream } = await import('../../../components/camera/useCameraStream.js'));
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    trackParado = null;
    void trackParado;
  });
  afterEach(() => {
    cleanup();   // antes de borrar screen.orientation: el desmontaje la lee
    vi.restoreAllMocks();
    delete navigator.mediaDevices;
    delete window.orientation;
    delete window.screen.orientation;
  });

  it('«Girar» alterna entre cámara trasera y frontal y reabre la cámara', async () => {
    mediaOk();
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toBe('true|null|environment|false');
    await act(async () => { fireEvent.click(screen.getByText('girar')); });
    expect(estado()).toBe('true|null|user|false');
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
    expect(navigator.mediaDevices.getUserMedia.mock.calls[1][0].video.facingMode).toBe('user');
    await act(async () => { fireEvent.click(screen.getByText('girar')); });
    expect(estado()).toBe('true|null|environment|false');
  });

  it('los errores de cámara se traducen: bloqueada, sin cámara y genérico', async () => {
    fallar('SecurityError');
    const { unmount } = render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/^false\|permiso/);
    unmount();

    fallar('NotFoundError');
    const b = render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/^false\|sin-camara/);
    expect(ultimo.error).toMatch(/No se encontró ninguna cámara/);
    b.unmount();

    fallar('AbortError', 'raro');
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/^false\|otro/);
    expect(ultimo.error).toBe('Error de cámara: raro');
  });

  it('captureBlob dibuja el fotograma en el canvas y devuelve el blob JPEG', async () => {
    mediaOk();
    render(<Harness />);
    await act(async () => {});
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage });
    const blob = new Blob(['x']);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb, tipo, calidad) => {
      expect([tipo, calidad]).toEqual(['image/jpeg', 0.95]);
      cb(blob);
    });
    await expect(ultimo.captureBlob()).resolves.toBe(blob);
    expect(drawImage).toHaveBeenCalled();
  });

  it('captureBlob rechaza si toBlob no da nada', async () => {
    mediaOk();
    render(<Harness />);
    await act(async () => {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() });
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(cb => cb(null));
    await expect(ultimo.captureBlob()).rejects.toThrow('Error al capturar');
  });

  it('captureBlob rechaza con la cámara sin lista', async () => {
    fallar('NotAllowedError');
    render(<Harness />);
    await act(async () => {});
    await expect(ultimo.captureBlob()).rejects.toThrow('Cámara no lista');
  });

  it('el bloqueo de orientación sigue al paso y se libera al salir', async () => {
    mediaOk();
    const lock = vi.fn().mockResolvedValue();
    const unlock = vi.fn();
    const quitar = vi.fn();
    Object.defineProperty(window.screen, 'orientation', {
      configurable: true,
      value: { type: 'landscape-primary', lock, unlock, addEventListener: vi.fn(), removeEventListener: quitar },
    });
    const { rerender, unmount } = render(<Harness wantLandscape />);
    await act(async () => {});
    expect(estado()).toMatch(/\|true$/);
    expect(lock).toHaveBeenCalledWith('landscape');
    rerender(<Harness wantLandscape={false} />);
    expect(unlock).toHaveBeenCalled();
    expect(lock).toHaveBeenCalledWith('portrait');
    unmount();
    expect(quitar).toHaveBeenCalledWith('change', expect.any(Function));
  });

  it('un lock que rechaza (iOS, escritorio) se ignora', async () => {
    mediaOk();
    Object.defineProperty(window.screen, 'orientation', {
      configurable: true,
      value: { type: 'portrait-primary', lock: vi.fn().mockRejectedValue(new Error('no')), addEventListener: vi.fn(), removeEventListener: vi.fn() },
    });
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/\|false$/);
  });

  it('screen.orientation avisa de un giro: cambia isLandscape', async () => {
    mediaOk();
    let alCambiar;
    const o = { type: 'portrait-primary', addEventListener: vi.fn((_, fn) => { alCambiar = fn; }), removeEventListener: vi.fn() };
    Object.defineProperty(window.screen, 'orientation', { configurable: true, value: o });
    render(<Harness />);
    await act(async () => {});
    o.type = 'landscape-secondary';
    await act(async () => { alCambiar(); });
    expect(estado()).toMatch(/\|true$/);
  });

  it('sin screen.orientation usa window.orientation (iOS) y su evento', async () => {
    mediaOk();
    window.orientation = 90;
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/\|true$/);
    window.orientation = 0;
    await act(async () => { window.dispatchEvent(new Event('orientationchange')); });
    expect(estado()).toMatch(/\|false$/);
  });

  it('sin ninguna de las dos usa matchMedia, y el giro sin datos no cambia nada', async () => {
    mediaOk();
    window.matchMedia.mockImplementationOnce(q => ({ matches: true, media: q }));
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/\|true$/);
    await act(async () => { window.dispatchEvent(new Event('orientationchange')); });
    expect(estado()).toMatch(/\|true$/);
  });

  it('mide el área visible del vídeo: apaisado cubre, vertical deja franjas', async () => {
    mediaOk();
    const cw = vi.spyOn(Element.prototype, 'clientWidth', 'get');
    const ch = vi.spyOn(Element.prototype, 'clientHeight', 'get');
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1440);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1080);
    let observador;
    vi.stubGlobal('ResizeObserver', class { constructor(fn) { observador = fn; } observe() {} disconnect() {} });
    cw.mockReturnValue(800); ch.mockReturnValue(400);       // más apaisada que 4:3
    const { unmount } = render(<Harness />);
    await act(async () => {});
    expect(JSON.parse(screen.getByTestId('area').textContent)).toEqual({ width: 800, height: 400, cubre: true });
    cw.mockReturnValue(400); ch.mockReturnValue(800);       // vertical: entra entera
    await act(async () => { observador(); });
    expect(JSON.parse(screen.getByTestId('area').textContent)).toEqual({ width: 400, height: 300, cubre: false });
    // mismo tamaño otra vez: no cambia
    await act(async () => { observador(); });
    // sin tamaño todavía
    cw.mockReturnValue(0);
    await act(async () => {
      document.querySelector('video').dispatchEvent(new Event('loadedmetadata'));
      document.querySelector('video').dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('area').textContent).toBe('null');
    unmount();
    vi.unstubAllGlobals();
  });

  it('si desmontas mientras getUserMedia responde, el stream recién abierto se para', async () => {
    let resolver;
    const t = { getCapabilities: () => ({}), stop: vi.fn() };
    navigator.mediaDevices = { getUserMedia: vi.fn(() => new Promise(r => { resolver = r; })) };
    const { unmount } = render(<Harness />);
    unmount();
    await act(async () => { resolver({ getTracks: () => [t], getVideoTracks: () => [t] }); });
    expect(t.stop).toHaveBeenCalled();
  });

  it('un error que llega tras desmontar no toca el estado', async () => {
    let rechazar;
    navigator.mediaDevices = { getUserMedia: vi.fn(() => new Promise((_, r) => { rechazar = r; })) };
    const { unmount } = render(<Harness />);
    unmount();
    await act(async () => { rechazar(Object.assign(new Error('x'), { name: 'NotAllowedError' })); });
    expect(ultimo.error).toBeNull();
  });

  it('enumerateDevices que falla se traga y no hay gran angular', async () => {
    mediaOk();
    navigator.mediaDevices.enumerateDevices = vi.fn().mockRejectedValue(new Error('no'));
    render(<Harness granAngular />);
    await act(async () => {});
    await act(async () => {});
    expect(ultimo.anchoDisponible).toBe(false);
  });
});
