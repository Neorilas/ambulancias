import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const notify = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));
vi.mock('../../../services/admin.service.js', () => ({
  adminService: { anonimizacion: vi.fn(), conservarEmpleado: vi.fn() },
}));

import { adminService } from '../../../services/admin.service.js';
import TabAnonimizacion from '../../../components/admin/TabAnonimizacion.jsx';

const DATOS = {
  dias_baja: 90, dias_aviso: 7, dias_conservar: 90,
  usuarios: [
    { id: 4, nombre: 'Ana', apellidos: 'Ruiz', borrado: true,
      baja_at: '2026-08-01T00:00:00Z', ultimo_acceso_at: null, fecha_prevista: '2026-12-14T10:00:00Z' },
    { id: 5, nombre: 'Luis', apellidos: 'Gil', borrado: false,
      baja_at: '2026-09-01T00:00:00Z', ultimo_acceso_at: '2026-09-10T00:00:00Z', fecha_prevista: '2026-12-09T00:00:00Z' },
  ],
};

describe('TabAnonimizacion', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('lista a los avisados con su estado y la fecha prevista', async () => {
    adminService.anonimizacion.mockResolvedValue(DATOS);
    render(<TabAnonimizacion />);
    expect(await screen.findByText(/Ana Ruiz/)).toBeInTheDocument();
    expect(screen.getByText('Eliminado')).toBeInTheDocument();
    expect(screen.getByText('Desactivado')).toBeInTheDocument();
    expect(screen.getByText('14/12/2026')).toBeInTheDocument();
    expect(screen.getByText(/último acceso 10\/09\/2026/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Conservar' })).toHaveLength(2);
  });

  it('«Conservar» llama al backend, avisa y recarga', async () => {
    adminService.anonimizacion.mockResolvedValueOnce(DATOS)
      .mockResolvedValueOnce({ ...DATOS, usuarios: [DATOS.usuarios[1]] });
    adminService.conservarEmpleado.mockResolvedValue({});
    render(<TabAnonimizacion />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Conservar' }))[0]);
    await waitFor(() => expect(adminService.conservarEmpleado).toHaveBeenCalledWith(4));
    await waitFor(() => expect(screen.queryByText(/Ana Ruiz/)).not.toBeInTheDocument());
    expect(notify.success).toHaveBeenCalledWith(expect.stringMatching(/Ana Ruiz/));
  });

  it('si «Conservar» falla lo dice y no quita a nadie', async () => {
    adminService.anonimizacion.mockResolvedValue(DATOS);
    adminService.conservarEmpleado.mockRejectedValue(new Error('Usuario no encontrado'));
    render(<TabAnonimizacion />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Conservar' }))[0]);
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Usuario no encontrado'));
    expect(screen.getByText(/Ana Ruiz/)).toBeInTheDocument();
  });

  it('sin nadie pendiente lo dice', async () => {
    adminService.anonimizacion.mockResolvedValue({ ...DATOS, usuarios: [] });
    render(<TabAnonimizacion />);
    expect(await screen.findByText('Nadie pendiente de anonimizar')).toBeInTheDocument();
  });

  it('si no carga, avisa', async () => {
    adminService.anonimizacion.mockRejectedValue(new Error('x'));
    render(<TabAnonimizacion />);
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Error al cargar la anonimización'));
  });

  it('onCargado recibe cuántos quedan', async () => {
    adminService.anonimizacion.mockResolvedValue(DATOS);
    const onCargado = vi.fn();
    render(<TabAnonimizacion onCargado={onCargado} />);
    await waitFor(() => expect(onCargado).toHaveBeenCalledWith(2));
  });
});
