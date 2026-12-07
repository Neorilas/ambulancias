import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const notify = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));
vi.mock('../../../services/admin.service.js', () => ({ adminService: { accesos: vi.fn() } }));

import { adminService } from '../../../services/admin.service.js';
import TabAccesos from '../../../components/admin/TabAccesos.jsx';

const DATOS = {
  dias_inactivo: 90, dias_reusos: 30,
  usuarios: [
    { id: 1, username: 'jefe', nombre: 'Ana', apellidos: 'Jefa', roles: ['administrador'], es_mando: true, inactivo: false, ultimo_acceso_at: '2026-12-06T08:00:00Z', sesiones_abiertas: 2 },
    { id: 2, username: 'viejo', nombre: 'Luis', apellidos: 'Viejo', roles: ['tecnico'], es_mando: false, inactivo: true, ultimo_acceso_at: null, sesiones_abiertas: 0 },
  ],
  reusos: [
    { id: 9, user_info: 'tec', ip_address: '2.2.2.2', created_at: '2026-12-06T09:00:00Z', details: { sucesor_usado: true, avisado: true } },
    { id: 10, user_info: 'otro', ip_address: null, created_at: '2026-12-06T10:00:00Z', details: { sucesor_usado: false, avisado: false } },
  ],
};

const filas = () => screen.getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[0].textContent);

describe('TabAccesos', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('pinta usuarios, «Sin fecha» e «Inactivo», y los reusos con su lectura', async () => {
    adminService.accesos.mockResolvedValue(DATOS);
    render(<TabAccesos />);

    expect(await screen.findByText('jefe')).toBeInTheDocument();
    expect(screen.getByText('Sin fecha')).toBeInTheDocument();
    expect(screen.getAllByText('Inactivo')).toHaveLength(1);
    expect(screen.getByText('La sesión renovada sí se usó: revisar')).toBeInTheDocument();
    expect(screen.getByText('La renovada no se usó (probable cobertura)')).toBeInTheDocument();
    expect(screen.getByText(/sin push \(agrupado\)/)).toBeInTheDocument();
    expect(screen.getByText(/sin IP/)).toBeInTheDocument();
  });

  it('filtra por mando e inactivos', async () => {
    adminService.accesos.mockResolvedValue(DATOS);
    const user = userEvent.setup();
    render(<TabAccesos />);
    await screen.findByText('jefe');

    await user.click(screen.getByRole('button', { name: 'Mando' }));
    expect(filas()).toEqual(['Ana Jefajefe']);
    await user.click(screen.getByRole('button', { name: 'Inactivos' }));
    expect(filas()).toEqual(['Luis Viejoviejo']);
    await user.click(screen.getByRole('button', { name: 'Todos' }));
    expect(filas()).toHaveLength(2);
  });

  it('sin datos dice «Ninguna» y «Nadie con este filtro»', async () => {
    adminService.accesos.mockResolvedValue({ usuarios: [], reusos: [] });
    render(<TabAccesos />);
    expect(await screen.findByText('Ninguna.')).toBeInTheDocument();
    expect(screen.getByText('Nadie con este filtro')).toBeInTheDocument();
  });

  it('si falla, avisa', async () => {
    adminService.accesos.mockRejectedValue(new Error('x'));
    render(<TabAccesos />);
    await vi.waitFor(() => expect(notify.error).toHaveBeenCalledWith('Error al cargar los accesos'));
  });
});
