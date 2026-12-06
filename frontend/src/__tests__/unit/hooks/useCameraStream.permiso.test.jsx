import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { useCameraStream } from '../../../components/camera/useCameraStream.js';

function Harness() {
  const { videoRef, cameraReady, error, errorTipo, reintentar } = useCameraStream({});
  return (
    <div>
      <video ref={videoRef} />
      <span data-testid="estado">{`${cameraReady}|${errorTipo}|${error ?? ''}`}</span>
      <button onClick={reintentar}>reintentar</button>
    </div>
  );
}

const estado = () => screen.getByTestId('estado').textContent;

describe('useCameraStream — permiso y reintento', () => {
  let bloqueada;
  beforeEach(() => {
    bloqueada = true;
    navigator.mediaDevices = {
      getUserMedia: vi.fn(async () => {
        if (bloqueada) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        const t = { getCapabilities: () => ({}), applyConstraints: vi.fn(), stop: vi.fn() };
        return { getTracks: () => [t], getVideoTracks: () => [t] };
      }),
    };
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); delete navigator.mediaDevices; });

  it('NotAllowedError → errorTipo permiso; tras desbloquear, «reintentar» abre la cámara', async () => {
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/^false\|permiso\|La cámara está bloqueada/);

    bloqueada = false;
    await act(async () => { fireEvent.click(screen.getByText('reintentar')); });
    expect(estado()).toBe('true|null|');
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('NotReadableError (otra app la tiene) → otro, con mensaje claro', async () => {
    navigator.mediaDevices.getUserMedia = vi.fn(async () => {
      throw Object.assign(new Error('busy'), { name: 'NotReadableError' });
    });
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/^false\|otro\|Otra app está usando la cámara/);
  });
});

describe('useCameraStream — navegador sin mediaDevices', () => {
  afterEach(() => { vi.restoreAllMocks(); delete navigator.mediaDevices; });

  it('sin getUserMedia → sin-camara, con mensaje claro y sin TypeError', async () => {
    delete navigator.mediaDevices;
    render(<Harness />);
    await act(async () => {});
    expect(estado()).toMatch(/^false\|sin-camara\|Este navegador no permite usar la cámara/);
  });
});
