import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';

const notify = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));
vi.mock('../../../services/admin.service.js', () => ({ adminService: { rolesPermisos: vi.fn() } }));

import { adminService } from '../../../services/admin.service.js';
import TabRolesPermisos from '../../../components/admin/TabRolesPermisos.jsx';

const DATOS = {
  permisos: [
    { nombre: 'manage_users', descripcion: 'Usuarios' },
    { nombre: 'ver_informes', descripcion: 'Informes para administración' },
    { nombre: 'trabajo_de_campo', descripcion: 'Personal de campo' },
  ],
  roles: [
    { id: 1, nombre: 'administrador', usuarios: 2, permisos: ['manage_users', 'ver_informes'] },
    { id: 2, nombre: 'gestor', usuarios: 1, permisos: ['manage_users'] },
    { id: 5, nombre: 'tecnico', usuarios: 3, permisos: ['trabajo_de_campo'] },
    // superadmin sin filas: se pinta entero igualmente (por código)
    { id: 3, nombre: 'superadmin', usuarios: 1, permisos: [] },
    { id: 4, nombre: 'prueba_rol', usuarios: 0, permisos: [] },
  ],
};

const celdas = (nombrePermiso) => {
  const fila = screen.getByText(nombrePermiso).closest('tr');
  return within(fila).getAllByRole('cell').slice(1).map(c => c.textContent);
};

describe('TabRolesPermisos', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('pinta una fila por permiso con «Sí» donde toca y todas «Sí» en superadmin', async () => {
    adminService.rolesPermisos.mockResolvedValue(DATOS);
    render(<TabRolesPermisos />);

    expect(await screen.findByText('manage_users')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(1 + DATOS.permisos.length);
    // columnas: administrador, gestor, tecnico, superadmin, prueba_rol
    expect(celdas('manage_users')).toEqual(['Sí', 'Sí', '—', 'Sí', '—']);
    expect(celdas('ver_informes')).toEqual(['Sí', '—', '—', 'Sí', '—']);
    // el superadmin no se salta `trabajo_de_campo`: se pinta su fila real
    expect(celdas('trabajo_de_campo')).toEqual(['—', '—', 'Sí', '—', '—']);
    expect(screen.getByText('Informes para administración')).toBeInTheDocument();
  });

  it('cuenta usuarios y marca «sin permisos» solo al rol vacío (no al superadmin)', async () => {
    adminService.rolesPermisos.mockResolvedValue(DATOS);
    render(<TabRolesPermisos />);
    await screen.findByText('manage_users');

    expect(screen.getByText('2 usuarios')).toBeInTheDocument();
    expect(screen.getByText('0 usuarios')).toBeInTheDocument();
    expect(screen.getAllByText('sin permisos')).toHaveLength(1);
  });

  it('avisa de que es solo lectura', async () => {
    adminService.rolesPermisos.mockResolvedValue(DATOS);
    render(<TabRolesPermisos />);
    expect(await screen.findByText(/Solo lectura/)).toBeInTheDocument();
  });

  it('si falla la carga, lo dice con notify.error', async () => {
    adminService.rolesPermisos.mockRejectedValue(new Error('caída'));
    render(<TabRolesPermisos />);
    await vi.waitFor(() => expect(notify.error).toHaveBeenCalledWith('Error al cargar los roles'));
  });
});
