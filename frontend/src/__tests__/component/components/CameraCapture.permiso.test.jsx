import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const hook = vi.hoisted(() => ({ valor: null }));
vi.mock('../../../components/camera/useCameraStream.js', () => ({
  useCameraStream: () => hook.valor,
}));
vi.mock('../../../components/camera/detectorVehiculo.js', () => ({ precargarDetector: vi.fn() }));
vi.mock('../../../utils/permisos.js', () => ({ navegadorActual: () => 'samsung' }));

import CameraCapture from '../../../components/camera/CameraCapture.jsx';

const TIPOS = [{ key: 'frontal', label: 'Frontal', instruccion: '', landscape: false }];

function conError(error, errorTipo) {
  hook.valor = {
    videoRef: { current: null }, canvasRef: { current: null },
    cameraReady: false, error, errorTipo, reintentar: vi.fn(),
    isLandscape: false, toggleCamera: vi.fn(), captureBlob: vi.fn(),
  };
}

describe('CameraCapture — error de cámara', () => {
  beforeEach(() => vi.stubEnv('DEV', false));

  it('bloqueada: pasos del navegador ahí mismo y «Reintentar» vuelve a arrancar', () => {
    conError('La cámara está bloqueada para esta app.', 'permiso');
    render(<CameraCapture tipos={TIPOS} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/Permisos de sitios/)).toBeInTheDocument();
    expect(screen.getByText(/recarga la página/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(hook.valor.reintentar).toHaveBeenCalled();
  });

  it('sin cámara: ni pasos ni «Reintentar»', () => {
    conError('No se encontró ninguna cámara en este dispositivo.', 'sin-camara');
    render(<CameraCapture tipos={TIPOS} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText(/Dar permiso a la web/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull();
    expect(screen.getByText('Cancelar')).toBeInTheDocument();
  });

  it('otro error (otra app la tiene): «Reintentar» sin pasos', () => {
    conError('Otra app está usando la cámara.', 'otro');
    render(<CameraCapture tipos={TIPOS} onComplete={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText(/Dar permiso a la web/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});
