import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/admin.service.js', () => ({
  adminService: {
    getStats: vi.fn(), listAudit: vi.fn(), listAuditUsers: vi.fn(),
    listErrors: vi.fn(), listBackups: vi.fn(), descargarBackup: vi.fn(),
  },
}));
vi.mock('../../../services/features.service.js', () => ({
  featuresService: { listAll: vi.fn().mockResolvedValue([]), toggle: vi.fn() },
}));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ reload: vi.fn() }),
}));

import { adminService } from '../../../services/admin.service.js';
import AdminPanel       from '../../../pages/AdminPanel.jsx';
import { montar }       from '../../helpers/montar.jsx';

const flush = () => act(async () => {});

async function abrirBackups() {
  const user = userEvent.setup();
  montar(<AdminPanel />, { auth: false });
  await flush();
  await user.click(screen.getByRole('button', { name: 'Backups' }));
  await flush();
  return user;
}

const BACKUPS = {
  disponible: true,
  backups: [
    { nombre: 'a.sql.gz', tamano: 300, fecha: '2026-09-15T03:00:00Z' },
    { nombre: 'b.sql.gz', tamano: 5 * 1024 * 1024, fecha: '2026-09-14T03:00:00Z' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  adminService.listBackups.mockReset();
  adminService.descargarBackup.mockReset();
});

describe('AdminPanel · backups', () => {
  it('lista las copias con el tamaño legible y marca la más reciente', async () => {
    adminService.listBackups.mockResolvedValue(BACKUPS);
    await abrirBackups();
    expect(screen.getByText(/a\.sql\.gz · 1 KB/)).toBeInTheDocument();
    expect(screen.getByText(/b\.sql\.gz · 5\.0 MB/)).toBeInTheDocument();
    expect(screen.getAllByText('Más reciente')).toHaveLength(1);
  });

  it.each([
    ['ENOENT', /no está instalado/],
    ['EACCES', /no tiene permiso/],
    ['OTRO', /todavía no ha generado/],
  ])('sin copias y motivo %s explica por qué', async (motivo, texto) => {
    adminService.listBackups.mockResolvedValue({ disponible: false, motivo, backups: [] });
    await abrirBackups();
    expect(screen.getByText(texto)).toBeInTheDocument();
  });

  it('sin datos del servidor, mensaje genérico', async () => {
    adminService.listBackups.mockResolvedValue(undefined);
    await abrirBackups();
    expect(screen.getByText(/todavía no ha generado/)).toBeInTheDocument();
  });

  it('error al listar avisa', async () => {
    adminService.listBackups.mockRejectedValue(new Error('x'));
    await abrirBackups();
    expect(screen.getByText('Error al cargar los backups')).toBeInTheDocument();
  });

  it('descargar pide la contraseña y la manda con el nombre', async () => {
    adminService.listBackups.mockResolvedValue(BACKUPS);
    adminService.descargarBackup.mockResolvedValue();
    const user = await abrirBackups();
    await user.click(screen.getAllByRole('button', { name: 'Descargar' })[0]);
    const envio = screen.getAllByRole('button', { name: 'Descargar' }).at(-1);
    expect(envio).toBeDisabled();
    await user.type(screen.getByLabelText('Contraseña'), 'secreta');
    await user.click(envio);
    await flush();
    expect(adminService.descargarBackup).toHaveBeenCalledWith('a.sql.gz', 'secreta');
    expect(screen.queryByLabelText('Contraseña')).not.toBeInTheDocument();
  });

  it('Enter sin contraseña no envía; Cancelar cierra', async () => {
    adminService.listBackups.mockResolvedValue(BACKUPS);
    const user = await abrirBackups();
    await user.click(screen.getAllByRole('button', { name: 'Descargar' })[0]);
    await user.type(screen.getByLabelText('Contraseña'), '{Enter}');
    expect(adminService.descargarBackup).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByLabelText('Contraseña')).not.toBeInTheDocument();
  });

  it('contraseña mal (403) o demasiados intentos (429): se dice en el diálogo', async () => {
    adminService.listBackups.mockResolvedValue(BACKUPS);
    adminService.descargarBackup.mockRejectedValue(Object.assign(new Error('Contraseña incorrecta'), { status: 403 }));
    const user = await abrirBackups();
    await user.click(screen.getAllByRole('button', { name: 'Descargar' })[0]);
    await user.type(screen.getByLabelText('Contraseña'), 'mala');
    await user.keyboard('{Enter}');
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('Contraseña incorrecta');
    expect(screen.getByLabelText('Contraseña')).toHaveValue('');
  });

  it('otro error: mensaje en el diálogo y aviso con el mensaje del servidor, o uno por defecto', async () => {
    adminService.listBackups.mockResolvedValue(BACKUPS);
    adminService.descargarBackup
      .mockRejectedValueOnce(new Error('disco lleno'))
      .mockRejectedValueOnce(Object.assign(new Error(''), { status: 500 }));
    const user = await abrirBackups();
    await user.click(screen.getAllByRole('button', { name: 'Descargar' })[0]);
    await user.type(screen.getByLabelText('Contraseña'), 'x');
    await user.keyboard('{Enter}');
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo descargar. Vuelve a intentarlo.');
    expect(screen.getByText('disco lleno')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Contraseña'), 'x');
    await user.keyboard('{Enter}');
    await flush();
    expect(screen.getByText('No se pudo descargar el backup')).toBeInTheDocument();
  });

  it('con una descarga en curso no se cierra ni se lanza otra', async () => {
    adminService.listBackups.mockResolvedValue(BACKUPS);
    let acabar;
    adminService.descargarBackup.mockReturnValue(new Promise(r => { acabar = r; }));
    const user = await abrirBackups();
    await user.click(screen.getAllByRole('button', { name: 'Descargar' })[0]);
    await user.type(screen.getByLabelText('Contraseña'), 'x');
    await user.keyboard('{Enter}');
    await flush();
    expect(screen.getAllByText('Descargando…').length).toBeGreaterThan(0);
    await user.keyboard('{Escape}');
    expect(screen.getByLabelText('Contraseña')).toBeInTheDocument();
    await act(async () => { acabar(); });
    expect(adminService.descargarBackup).toHaveBeenCalledTimes(1);
  });
});
