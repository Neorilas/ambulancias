import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn(), listRoles: vi.fn(), delete: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { me: vi.fn(), logout: vi.fn(), finImpersonacion: vi.fn() },
}));
vi.mock('../../../services/admin.service.js', () => ({
  adminService: { impersonar: vi.fn(), anonimizacion: vi.fn(), conservarEmpleado: vi.fn() },
}));
vi.mock('../../../pages/users/UserForm.jsx', () => ({
  default: ({ user, onSaved, onClose }) => (
    <div>
      <p>formulario {user ? `editar ${user.username}` : 'nuevo'}</p>
      <button onClick={onSaved}>guardado</button>
      <button onClick={onClose}>cerrar form</button>
    </div>
  ),
}));
vi.mock('../../../pages/users/ResetPasswordModal.jsx', () => ({
  default: ({ user, onClose }) => (
    <div><p>reset {user.username}</p><button onClick={onClose}>cerrar reset</button></div>
  ),
}));

import { usersService } from '../../../services/users.service.js';
import { authService }  from '../../../services/auth.service.js';
import { adminService } from '../../../services/admin.service.js';
import UserList         from '../../../pages/users/UserList.jsx';
import { montar, esperarCarga } from '../../helpers/montar.jsx';
import { permisosDe } from '../../helpers/permisosPorRol.js';
import { iniciarSesion, ADMIN, GESTOR, SUPERADMIN, GESTOR_Y_TECNICO } from '../../helpers/sesion.js';

// `recibe_avisos` y `de_mando` los calcula GET /users en SQL con los permisos
// de sus roles (v55); aquí, con el mismo reparto.
const U = (o) => {
  const u = { id: 10, username: 'u10', nombre: 'Nora', apellidos: 'Gil', dni: '1A', email: 'n@x.es',
    roles: ['tecnico'], activo: 1, dispositivos_push: 0, ...o };
  const permisos = permisosDe(u.roles);
  return { recibe_avisos: permisos.includes('manage_trabajos') ? 1 : 0,
    de_mando: permisos.some(p => p !== 'trabajo_de_campo') ? 1 : 0, ...u };
};
const USERS = [
  U({ id: 10, username: 'tec10', nombre: 'Nora' }),
  U({ id: 11, username: 'ges11', nombre: 'Gabi', roles: ['gestor'], dispositivos_push: 1 }),
  U({ id: 12, username: 'adm12', nombre: 'Adri', roles: ['administrador'], dispositivos_push: 3, email: null }),
  U({ id: 13, username: 'sup13', nombre: 'Sara', roles: ['superadmin'] }),
  U({ id: 14, username: 'baja14', nombre: 'Bea', activo: 0, roles: undefined }),
];
const PAG = { total: 5, totalPages: 1, hasPrev: false, hasNext: false };

const espera = (ms) => act(() => new Promise(r => setTimeout(r, ms)));

async function abrir(usuario = ADMIN) {
  iniciarSesion(usuario);
  const user = userEvent.setup();
  montar(<UserList />);
  await esperarCarga(usersService.list);
  await esperarCarga(usersService.listRoles);
  return user;
}

let original;
beforeEach(() => {
  vi.clearAllMocks();
  usersService.list.mockReset().mockResolvedValue({ data: USERS, pagination: PAG });
  usersService.listRoles.mockReset().mockResolvedValue([{ nombre: 'rol_nuevo' }]);
  usersService.delete.mockReset();
  authService.me.mockReset().mockResolvedValue(null);
  adminService.impersonar.mockReset();
  adminService.anonimizacion.mockReset().mockResolvedValue({ usuarios: [] });
  original = window.location;
});
afterEach(() => { window.location = original; });

describe('UserList · lista', () => {
  it('pinta usuarios, roles, avisos y estado', async () => {
    await abrir();
    expect(screen.getByText('5 usuarios registrados')).toBeInTheDocument();
    expect(screen.getByText('@tec10')).toBeInTheDocument();
    expect(screen.getByText('Sin avisos')).toBeInTheDocument();      // el superadmin, sin dispositivos
  });

  it('el aviso depende del rol: sin rol de mando raya, con push cuenta dispositivos', async () => {
    await abrir();
    expect(screen.getByText('1 dispositivo')).toBeInTheDocument();
    expect(screen.getByText('3 dispositivos')).toBeInTheDocument();
    // superadmin sin dispositivos: «Sin avisos»; técnico y sin roles: raya
    expect(screen.getAllByText('—')).toHaveLength(2);
  });

  it('lista vacía y un solo usuario en singular', async () => {
    usersService.list.mockResolvedValue({ data: [], pagination: { ...PAG, total: 1 } });
    iniciarSesion(ADMIN);
    montar(<UserList />);
    await esperarCarga(usersService.list);
    expect(screen.getByText('Sin resultados')).toBeInTheDocument();
    expect(screen.getByText('1 usuario registrado')).toBeInTheDocument();
  });

  it('sin paginación en la respuesta cuenta 0', async () => {
    usersService.list.mockResolvedValue({});
    iniciarSesion(ADMIN);
    montar(<UserList />);
    await esperarCarga(usersService.list);
    expect(screen.getByText('0 usuarios registrados')).toBeInTheDocument();
  });

  it('error de carga avisa', async () => {
    usersService.list.mockRejectedValue(new Error('x'));
    iniciarSesion(ADMIN);
    montar(<UserList />);
    await act(async () => {});
    expect(screen.getByText('Error al cargar usuarios')).toBeInTheDocument();
  });

  it('la lista de roles de la BD se suma al filtro; si falla, quedan los conocidos', async () => {
    await abrir();
    expect(screen.getByRole('option', { name: 'rol_nuevo' })).toBeInTheDocument();
    usersService.listRoles.mockRejectedValue(new Error('x'));
    iniciarSesion(ADMIN);
    montar(<UserList />);
    await act(async () => {});
    expect(screen.getAllByRole('option', { name: 'Gestor' }).length).toBeGreaterThan(0);
  });
});

describe('UserList · búsqueda, filtro y paginación', () => {
  it('la búsqueda sale con retraso y cambia el literal del contador', async () => {
    const user = await abrir();
    await user.type(screen.getByPlaceholderText(/Buscar/), 'nor');
    expect(usersService.list).toHaveBeenCalledTimes(1);
    await espera(500);
    expect(usersService.list).toHaveBeenLastCalledWith({ page: 1, search: 'nor', role: undefined, limit: 15 });
    expect(screen.getByText('5 usuarios encontrados')).toBeInTheDocument();
  });

  it('un resultado encontrado va en singular', async () => {
    usersService.list.mockResolvedValue({ data: [USERS[0]], pagination: { ...PAG, total: 1 } });
    const user = await abrir();
    await user.selectOptions(screen.getByLabelText('Filtrar por rol'), 'gestor');
    await act(async () => {});
    expect(usersService.list).toHaveBeenLastCalledWith({ page: 1, search: undefined, role: 'gestor', limit: 15 });
    expect(screen.getByText('1 usuario encontrado')).toBeInTheDocument();
  });

  it('pagina hacia delante y hacia atrás', async () => {
    usersService.list.mockResolvedValue({ data: USERS, pagination: { total: 40, totalPages: 3, hasPrev: true, hasNext: true } });
    const user = await abrir();
    await user.click(screen.getByRole('button', { name: /Siguiente/ }));
    await act(async () => {});
    expect(usersService.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Anterior/ }));
    await act(async () => {});
    expect(usersService.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
  });
});

describe('UserList · acciones', () => {
  it('crear abre el formulario vacío; guardar lo cierra y recarga; cerrar lo cierra', async () => {
    const user = await abrir();
    await user.click(screen.getByRole('button', { name: '+ Nuevo usuario' }));
    expect(screen.getByText('formulario nuevo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'guardado' }));
    await act(async () => {});
    expect(screen.queryByText(/formulario/)).not.toBeInTheDocument();
    expect(usersService.list).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole('button', { name: '+ Nuevo usuario' }));
    await user.click(screen.getByRole('button', { name: 'cerrar form' }));
    expect(screen.queryByText(/formulario/)).not.toBeInTheDocument();
  });

  it('editar abre el formulario con ese usuario', async () => {
    const user = await abrir();
    await user.click(screen.getAllByRole('button', { name: 'Editar' })[0]);
    expect(screen.getByText('formulario editar tec10')).toBeInTheDocument();
  });

  it('resetear clave abre su modal y se cierra', async () => {
    const user = await abrir();
    await user.click(screen.getAllByRole('button', { name: 'Resetear clave' })[1]);
    expect(screen.getByText('reset ges11')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'cerrar reset' }));
    expect(screen.queryByText(/^reset /)).not.toBeInTheDocument();
  });

  it('eliminar pide confirmación, borra y recarga', async () => {
    usersService.delete.mockResolvedValue({});
    const user = await abrir();
    await user.click(screen.getAllByRole('button', { name: 'Eliminar' })[0]);
    await user.click(within(screen.getByText('Eliminar usuario').closest('div.fixed')).getByRole('button', { name: 'Eliminar' }));
    await act(async () => {});
    expect(usersService.delete).toHaveBeenCalledWith(10);
    expect(screen.getByText('Usuario eliminado')).toBeInTheDocument();
    expect(usersService.list).toHaveBeenCalledTimes(2);
  });

  it('un error al borrar enseña el mensaje del servidor o uno por defecto', async () => {
    usersService.delete
      .mockRejectedValueOnce({ response: { data: { message: 'Tiene asignaciones' } } })
      .mockRejectedValueOnce(new Error('x'));
    const user = await abrir();
    const borrar = async () => {
      await user.click(screen.getAllByRole('button', { name: 'Eliminar' })[0]);
      await user.click(within(screen.getByText('Eliminar usuario').closest('div.fixed')).getByRole('button', { name: 'Eliminar' }));
      await act(async () => {});
    };
    await borrar();
    expect(screen.getByText('Tiene asignaciones')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await borrar();
    expect(screen.getByText('Error al eliminar usuario')).toBeInTheDocument();
  });
});

describe('UserList · permisos por rol', () => {
  it('el admin ve editar, resetear y eliminar; no «Ver como»', async () => {
    await abrir(ADMIN);
    expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(5);
    expect(screen.getAllByRole('button', { name: 'Resetear clave' })).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'Ver como' })).not.toBeInTheDocument();
  });

  it('el gestor crea y edita solo por debajo de su rol, y no resetea ni elimina', async () => {
    await abrir(GESTOR);
    expect(screen.getByRole('button', { name: '+ Nuevo usuario' })).toBeInTheDocument();
    // tec10 y baja14 sí; gestor, administrador y superadmin no
    expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Resetear clave' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument();
  });

  it('un gestor puede editar su propia ficha', async () => {
    usersService.list.mockResolvedValue({ data: [U({ id: GESTOR.id, username: 'yo', roles: ['gestor'] })], pagination: PAG });
    await abrir(GESTOR);
    expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument();
  });

  it('gestor y técnico a la vez manda como gestor', async () => {
    await abrir(GESTOR_Y_TECNICO);
    expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(2);
  });

  it('un técnico no ve «Nuevo usuario»', async () => {
    await abrir({ id: 99, roles: ['tecnico'], permissions: [] });
    expect(screen.queryByRole('button', { name: '+ Nuevo usuario' })).not.toBeInTheDocument();
  });

  it('el superadmin ve «Ver como» a los activos que no son superadmin ni él', async () => {
    await abrir(SUPERADMIN);
    // tec10, ges11, adm12 (no sup13 ni baja14 inactivo)
    expect(screen.getAllByRole('button', { name: 'Ver como' })).toHaveLength(3);
  });

  it('«Ver como» impersona y manda al dashboard', async () => {
    window.location = { href: '' };
    adminService.impersonar.mockResolvedValue({
      accessToken: 't2', expiraEnMin: 30,
      user: { id: 10, username: 'tec10', nombre: 'N', apellidos: 'G', roles: ['tecnico'] },
    });
    const user = await abrir(SUPERADMIN);
    await user.click(screen.getAllByRole('button', { name: 'Ver como' })[0]);
    await act(async () => {});
    expect(adminService.impersonar).toHaveBeenCalledWith(10);
    expect(window.location.href).toMatch(/dashboard$/);
  });

  it('si «Ver como» falla avisa y deja volver a intentarlo', async () => {
    adminService.impersonar
      .mockRejectedValueOnce({ response: { data: { message: 'No se puede' } } })
      .mockRejectedValueOnce(new Error('x'));
    const user = await abrir(SUPERADMIN);
    await user.click(screen.getAllByRole('button', { name: 'Ver como' })[0]);
    await act(async () => {});
    expect(screen.getByText('No se puede')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Ver como' })[0]);
    await act(async () => {});
    expect(screen.getByText('No se ha podido entrar como ese usuario')).toBeInTheDocument();
  });
});

describe('UserList · pestaña Anonimización (§6.5)', () => {
  const AVISADO = { id: 14, nombre: 'Bea', apellidos: 'Sanz', borrado: false,
    baja_at: '2026-08-01T00:00:00Z', ultimo_acceso_at: null, fecha_prevista: '2026-12-14T10:00:00Z' };

  it('el admin ve la pestaña con el contador; la lista de usuarios sigue siendo la de inicio', async () => {
    adminService.anonimizacion.mockResolvedValue({ dias_baja: 90, usuarios: [AVISADO] });
    await abrir(ADMIN);
    const pestana = await screen.findByRole('button', { name: /Anonimización/ });
    expect(within(pestana).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText('Anonimización de empleados de baja')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Buscar por nombre/)).toBeInTheDocument();
  });

  it('al abrir la pestaña sale la lista con «Conservar» y desaparece la de usuarios', async () => {
    adminService.anonimizacion.mockResolvedValue({ dias_baja: 90, usuarios: [AVISADO] });
    const user = await abrir(ADMIN);
    await user.click(await screen.findByRole('button', { name: /Anonimización/ }));
    expect(await screen.findByText('Anonimización de empleados de baja')).toBeInTheDocument();
    expect(screen.getByText(/Bea Sanz/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Conservar' })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Buscar por nombre/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Usuarios' }));
    expect(screen.getByPlaceholderText(/Buscar por nombre/)).toBeInTheDocument();
  });

  it('sin avisados la pestaña no lleva contador; si falla el contador, la pestaña sigue', async () => {
    adminService.anonimizacion.mockRejectedValueOnce(new Error('x'));
    await abrir(ADMIN);
    const pestana = await screen.findByRole('button', { name: 'Anonimización' });
    expect(pestana).toBeInTheDocument();
  });

  it('el gestor no ve pestañas ni lo pide', async () => {
    await abrir(GESTOR);
    expect(screen.queryByRole('button', { name: /Anonimización/ })).not.toBeInTheDocument();
    expect(adminService.anonimizacion).not.toHaveBeenCalled();
  });
});
