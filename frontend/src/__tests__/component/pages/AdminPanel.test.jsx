import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/admin.service.js', () => ({
  adminService: {
    getStats: vi.fn(), listAudit: vi.fn(), listAuditUsers: vi.fn(),
    listErrors: vi.fn(), listBackups: vi.fn(), descargarBackup: vi.fn(), accesos: vi.fn(),
    anonimizacion: vi.fn(), conservarEmpleado: vi.fn(),
  },
}));
vi.mock('../../../services/features.service.js', () => ({
  featuresService: { listAll: vi.fn(), toggle: vi.fn() },
}));
const reloadFeatures = vi.fn();
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ reload: reloadFeatures }),
}));

import { adminService }    from '../../../services/admin.service.js';
import { featuresService } from '../../../services/features.service.js';
import AdminPanel          from '../../../pages/AdminPanel.jsx';
import { montar }          from '../../helpers/montar.jsx';

const flush = () => act(async () => {});
const abrir = async (user, nombre) => {
  await user.click(screen.getByRole('button', { name: nombre }));
  await flush();
};

const STATS = {
  audit_total: 1500, errors_total: 12, errors_hoy: 3, logins_fallidos_24h: 11,
  top_actions: [{ action: 'login', total: 40 }, { action: 'accion_rara', total: 2 }],
  top_users: [{ user_id: 7, user_info: 'Ana Pérez', total: 33 }],
};

beforeEach(() => {
  vi.resetAllMocks();
  featuresService.listAll.mockResolvedValue([]);
  adminService.listAuditUsers.mockResolvedValue([]);
  adminService.listAudit.mockResolvedValue({ data: [], pagination: { total: 0 } });
  adminService.listErrors.mockResolvedValue({ data: [], pagination: { total: 0 } });
  adminService.getStats.mockResolvedValue(STATS);
});

describe('AdminPanel · resumen', () => {
  it('pinta las estadísticas y sus colores según los umbrales', async () => {
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Resumen');
    expect(screen.getByText('Acciones auditadas')).toBeInTheDocument();
    expect(screen.getByText('11')).toHaveClass('text-bad-600');
    expect(screen.getByText('3')).toHaveClass('text-warn-600');
    expect(screen.getByText('accion_rara')).toBeInTheDocument();
    expect(screen.getByText('33 acciones')).toBeInTheDocument();
  });

  it('con 0 errores hoy y pocos logins fallidos usa el color neutro, y sin top no hay listas', async () => {
    adminService.getStats.mockResolvedValue({ errors_hoy: 0, logins_fallidos_24h: 2 });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Resumen');
    expect(screen.getAllByText('0')[0]).toHaveClass('text-neutral-900');
    expect(screen.queryByText('Acciones más frecuentes')).not.toBeInTheDocument();
    expect(screen.queryByText('Usuarios más activos')).not.toBeInTheDocument();
  });

  it('un error al cargar avisa', async () => {
    adminService.getStats.mockRejectedValue(new Error('x'));
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Resumen');
    expect(screen.getByText('Error al cargar estadísticas')).toBeInTheDocument();
  });

  it('una tarjeta con clic lleva a Errores', async () => {
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Resumen');
    await abrir(user, /Errores totales/);
    expect(adminService.listErrors).toHaveBeenCalled();
    expect(screen.getByText('Sin errores registrados')).toBeInTheDocument();
    await abrir(user, 'Resumen');
    await abrir(user, /Errores hoy/);
    expect(adminService.listErrors).toHaveBeenCalledTimes(2);
  });

  it('un usuario del ranking abre la auditoría filtrada por él', async () => {
    adminService.listAuditUsers.mockResolvedValue([{ user_id: 7, user_info: 'Ana Pérez', total: 33 }]);
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Resumen');
    await abrir(user, /Ana Pérez/);
    expect(adminService.listAudit).toHaveBeenLastCalledWith(expect.objectContaining({ user_id: '7' }));
    expect(screen.getAllByRole('combobox')[0]).toHaveValue('7');
  });
});

describe('AdminPanel · auditoría', () => {
  const LOGS = [
    { id: 1, action: 'login', user_info: 'Ana', ip_address: '1.2.3.4', created_at: '2026-09-15T10:00:00Z',
      entity_type: 'user', entity_id: 5, details: { a: 1 } },
    { id: 2, action: 'delete_user', user_info: null, created_at: '2026-09-15T11:00:00Z', details: 'texto' },
    { id: 3, action: 'otra_cosa', created_at: '2026-09-15T12:00:00Z', entity_type: 'x' },
  ];

  it('lista, etiqueta las acciones y deja las desconocidas tal cual', async () => {
    adminService.listAudit.mockResolvedValue({ data: LOGS, pagination: { total: 3 } });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Auditoría');
    expect(screen.getByText('3 registros')).toBeInTheDocument();
    expect(screen.getByText('→ user #5')).toBeInTheDocument();
    expect(screen.getByText('otra_cosa')).toBeInTheDocument();
    expect(screen.getByText('texto')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(2);
  });

  it('un registro se escribe en singular', async () => {
    adminService.listAudit.mockResolvedValue({ data: [LOGS[0]], pagination: { total: 1 } });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Auditoría');
    expect(screen.getByText('1 registro')).toBeInTheDocument();
  });

  it('sin registros dice que ninguna acción coincide', async () => {
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Auditoría');
    expect(screen.getByText('Sin registros')).toBeInTheDocument();
  });

  it('error al cargar avisa; el fallo de la lista de usuarios se calla', async () => {
    adminService.listAudit.mockRejectedValue(new Error('x'));
    adminService.listAuditUsers.mockRejectedValue(new Error('x'));
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Auditoría');
    expect(screen.getByText('Error al cargar auditoría')).toBeInTheDocument();
    expect(screen.queryByText(/lista de usuarios/i)).not.toBeInTheDocument();
  });

  it('los filtros llaman con sus parámetros y se pueden limpiar', async () => {
    adminService.listAuditUsers.mockResolvedValue([{ user_id: 7, user_info: 'Ana Pérez', total: 33 }]);
    const user = userEvent.setup();
    const { container } = montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Auditoría');
    await user.selectOptions(screen.getAllByRole('combobox')[0], '7');
    await flush();
    await user.selectOptions(screen.getAllByRole('combobox')[1], 'login');
    await flush();
    const [desde, hasta] = container.querySelectorAll('input[type="date"]');
    await user.type(desde, '2026-09-01');
    await user.type(hasta, '2026-09-30');
    await flush();
    expect(adminService.listAudit).toHaveBeenLastCalledWith({
      page: 1, limit: 30, user_id: '7', action: 'login', desde: '2026-09-01', hasta: '2026-09-30',
    });
    expect(screen.getByText(/· Ana Pérez/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    await flush();
    expect(adminService.listAudit).toHaveBeenLastCalledWith(expect.objectContaining({ desde: undefined, hasta: undefined, action: 'login' }));

    await user.click(screen.getByRole('button', { name: 'Quitar todos los filtros' }));
    await flush();
    expect(adminService.listAudit).toHaveBeenLastCalledWith(expect.objectContaining({ user_id: undefined, action: undefined }));
    expect(screen.queryByRole('button', { name: 'Quitar todos los filtros' })).not.toBeInTheDocument();
  });

  it('pagina y un filtro vuelve a la página 1', async () => {
    adminService.listAudit.mockResolvedValue({ data: [LOGS[0]], pagination: { total: 75 } });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Auditoría');
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '‹' })).toBeDisabled();
    await abrir(user, '›');
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    await abrir(user, '‹');
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    await abrir(user, '›');
    await user.selectOptions(screen.getAllByRole('combobox')[1], 'login');
    await flush();
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
  });
});

describe('AdminPanel · errores', () => {
  const ERRS = [
    { id: 1, origen: 'cliente', method: 'GET', url: '/x', error_message: 'Network Error', user_info: 'Ana',
      ip_address: '9.9.9.9', user_agent: 'UA', stack_trace: 'trazaaa',
      ocurrido_at: '2026-09-15T10:00:00Z', created_at: '2026-09-15T11:00:00Z', status_code: 502 },
    { id: 2, origen: 'servidor', method: 'POST', url: '/y', error_message: 'boom',
      created_at: '2026-09-15T10:00:00Z' },
  ];

  it('pinta los dos orígenes, el aviso de «recibido» y expande el detalle', async () => {
    adminService.listErrors.mockResolvedValue({ data: ERRS, pagination: { total: 2 } });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Errores');
    expect(screen.getByText('2 errores registrados')).toBeInTheDocument();
    expect(screen.getByText('App')).toBeInTheDocument();
    expect(screen.getByText('Servidor')).toBeInTheDocument();
    expect(screen.getByText('502')).toBeInTheDocument();
    expect(screen.getByText(/^recibido/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ver detalle' }));
    expect(screen.getByText('trazaaa')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ocultar detalle' }));
    expect(screen.queryByText('trazaaa')).not.toBeInTheDocument();
  });

  it('un error en singular, sin «recibido» si llegó enseguida', async () => {
    adminService.listErrors.mockResolvedValue({
      data: [{ ...ERRS[0], created_at: '2026-09-15T10:01:00Z' }], pagination: { total: 1 } });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Errores');
    expect(screen.getByText('1 error registrado')).toBeInTheDocument();
    expect(screen.queryByText(/^recibido/)).not.toBeInTheDocument();
  });

  it('filtra por origen y fechas, y pagina', async () => {
    adminService.listErrors.mockResolvedValue({ data: [ERRS[1]], pagination: { total: 45 } });
    const user = userEvent.setup();
    const { container } = montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Errores');
    await user.selectOptions(screen.getByRole('combobox'), 'cliente');
    await flush();
    const [desde, hasta] = container.querySelectorAll('input[type="date"]');
    await user.type(desde, '2026-09-01');
    await user.type(hasta, '2026-09-30');
    await flush();
    expect(adminService.listErrors).toHaveBeenLastCalledWith({
      page: 1, limit: 20, desde: '2026-09-01', hasta: '2026-09-30', origen: 'cliente' });
    await abrir(user, '›');
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    await abrir(user, '‹');
    await user.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    await flush();
    expect(adminService.listErrors).toHaveBeenLastCalledWith(expect.objectContaining({ desde: undefined }));
  });

  it('error al cargar avisa', async () => {
    adminService.listErrors.mockRejectedValue(new Error('x'));
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Errores');
    expect(screen.getByText('Error al cargar logs de error')).toBeInTheDocument();
  });
});

describe('AdminPanel · funcionalidades', () => {
  const FEATS = [
    { feature_key: 'menu_chat', label: 'Chat', category: 'menu', enabled: 1, description: 'El menú' },
    { feature_key: 'otra', label: 'Otra', category: 'extras', enabled: 0 },
  ];

  it('lista por categorías y alterna una funcionalidad', async () => {
    featuresService.listAll.mockResolvedValue(FEATS);
    featuresService.toggle.mockResolvedValue({});
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    expect(screen.getByText('Opciones de menú')).toBeInTheDocument();
    expect(screen.getByText('extras')).toBeInTheDocument();
    expect(screen.getByText('El menú')).toBeInTheDocument();
    const botones = screen.getAllByRole('button').filter(b => b.className.includes('rounded-full'));
    await user.click(botones[1]);
    await flush();
    expect(featuresService.toggle).toHaveBeenCalledWith('otra', true);
    expect(screen.getByText('otra activado')).toBeInTheDocument();
    expect(reloadFeatures).toHaveBeenCalled();
    await user.click(botones[0]);
    await flush();
    expect(featuresService.toggle).toHaveBeenCalledWith('menu_chat', false);
    expect(screen.getByText('menu_chat desactivado')).toBeInTheDocument();
  });

  it('error al cambiar avisa y deja el interruptor como estaba', async () => {
    featuresService.listAll.mockResolvedValue(FEATS);
    featuresService.toggle.mockRejectedValue(new Error('x'));
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    const botones = screen.getAllByRole('button').filter(b => b.className.includes('rounded-full'));
    await user.click(botones[1]);
    await flush();
    expect(screen.getByText('Error al cambiar funcionalidad')).toBeInTheDocument();
    expect(reloadFeatures).not.toHaveBeenCalled();
  });

  it('error al cargar avisa', async () => {
    featuresService.listAll.mockRejectedValue(new Error('x'));
    montar(<AdminPanel />, { auth: false });
    await flush();
    expect(screen.getByText('Error al cargar funcionalidades')).toBeInTheDocument();
  });
});

describe('AdminPanel · accesos', () => {
  it('la pestaña «Accesos» carga la revisión de accesos', async () => {
    adminService.accesos.mockResolvedValue({ usuarios: [], reusos: [], dias_inactivo: 90, dias_reusos: 30 });
    const user = userEvent.setup();
    montar(<AdminPanel />, { auth: false });
    await flush();
    await abrir(user, 'Accesos');
    expect(adminService.accesos).toHaveBeenCalled();
    expect(screen.getByText('Sesiones reutilizadas (30 días)')).toBeInTheDocument();
  });

  it('?tab=accesos la abre directamente (adonde lleva el push de sesión robada)', async () => {
    adminService.accesos.mockResolvedValue({ usuarios: [], reusos: [] });
    montar(<AdminPanel />, { auth: false, ruta: '/admin?tab=accesos' });
    await flush();
    expect(adminService.accesos).toHaveBeenCalled();
  });
});

describe('AdminPanel · anonimización', () => {
  it('?tab=anonimizacion (el enlace del push) abre directamente esa pestaña', async () => {
    adminService.anonimizacion.mockResolvedValue({ dias_baja: 90, dias_aviso: 7, dias_conservar: 90, usuarios: [] });
    montar(<AdminPanel />, { auth: false, ruta: '/admin?tab=anonimizacion' });
    expect(await screen.findByText('Nadie pendiente de anonimizar')).toBeInTheDocument();
  });

  it('una pestaña desconocida en la URL cae en Funcionalidades', async () => {
    montar(<AdminPanel />, { auth: false, ruta: '/admin?tab=otra' });
    await flush();
    expect(adminService.anonimizacion).not.toHaveBeenCalled();
    expect(featuresService.listAll).toHaveBeenCalled();
  });
});
