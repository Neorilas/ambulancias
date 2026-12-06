import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const permisos = vi.hoisted(() => ({
  estadoCamara: vi.fn(),
  pedirCamara: vi.fn(),
  vigilarCamara: vi.fn(),
  navegadorActual: vi.fn(() => 'chrome'),
}));
vi.mock('../../../utils/permisos.js', () => permisos);

import PermisoCamara from '../../../components/common/PermisoCamara.jsx';

let avisar;
beforeEach(() => {
  vi.clearAllMocks();
  permisos.estadoCamara.mockReset();
  permisos.pedirCamara.mockReset();
  permisos.vigilarCamara.mockImplementation((cb) => { avisar = cb; return () => {}; });
});

async function montar(estado) {
  permisos.estadoCamara.mockResolvedValue(estado);
  render(<PermisoCamara />);
  await act(async () => {});
}

describe('PermisoCamara', () => {
  it('permitida', async () => {
    await montar('granted');
    expect(screen.getByText('Permitida')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('sin decidir: el botón pide la cámara y pasa a permitida', async () => {
    await montar('prompt');
    permisos.pedirCamara.mockResolvedValue('granted');
    await act(async () => { fireEvent.click(screen.getByText('Permitir cámara')); });
    expect(permisos.pedirCamara).toHaveBeenCalled();
    expect(screen.getByText('Permitida')).toBeInTheDocument();
  });

  it('bloqueada: pasos de Chrome y «comprobar» que sigue bloqueada avisa', async () => {
    await montar('denied');
    expect(screen.getByText('Bloqueada')).toBeInTheDocument();
    expect(screen.getByText(/Dar permiso a la web/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByText('Ya lo he cambiado, comprobar')); });
    expect(screen.getByText(/Sigue bloqueada/)).toBeInTheDocument();
  });

  it('bloqueada y cambiada fuera: se actualiza sola al volver', async () => {
    await montar('denied');
    permisos.estadoCamara.mockResolvedValue('granted');
    await act(async () => { avisar(); });
    expect(screen.getByText('Permitida')).toBeInTheDocument();
  });

  it('desconocido: probar la cámara da la respuesta', async () => {
    await montar('desconocido');
    permisos.pedirCamara.mockResolvedValue('denied');
    await act(async () => { fireEvent.click(screen.getByText('Probar la cámara')); });
    expect(screen.getByText('Bloqueada')).toBeInTheDocument();
  });

  it('sin cámara', async () => {
    await montar('desconocido');
    permisos.pedirCamara.mockResolvedValue('sin-camara');
    await act(async () => { fireEvent.click(screen.getByText('Probar la cámara')); });
    expect(screen.getByText('Este dispositivo no tiene cámara.')).toBeInTheDocument();
  });

  it('desconocido ya averiguado: volver a la pestaña no lo deshace', async () => {
    await montar('desconocido');
    permisos.pedirCamara.mockResolvedValue('granted');
    await act(async () => { fireEvent.click(screen.getByText('Probar la cámara')); });
    await act(async () => { avisar(); });
    expect(screen.getByText('Permitida')).toBeInTheDocument();
  });
});
