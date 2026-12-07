import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/users.service.js', () => ({
  usersService: { listRoles: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { me: vi.fn() },
}));

import { usersService } from '../../../services/users.service.js';
import { authService }  from '../../../services/auth.service.js';
import UserForm         from '../../../pages/users/UserForm.jsx';
import { montar, esperarCarga } from '../../helpers/montar.jsx';
import { iniciarSesion, ADMIN, GESTOR, SUPERADMIN } from '../../helpers/sesion.js';

// `de_mando` lo calcula GET /users/roles con los permisos de cada rol (v55):
// superadmin, administrador y gestor lo son; el técnico (solo `trabajo_de_campo`) no.
const ROLES = ['superadmin', 'administrador', 'gestor', 'tecnico']
  .map((nombre, i) => ({ id: i + 1, nombre, de_mando: nombre === 'tecnico' ? 0 : 1 }));
const campo = (re) => screen.getByText(re, { selector: 'label' }).parentElement.querySelector('input');
const rol = (nombre) => screen.getByRole('button', { name: nombre });

async function abrir({ sesion = ADMIN, user, onSaved = vi.fn(), onClose = vi.fn() } = {}) {
  iniciarSesion(sesion);
  const u = userEvent.setup();
  montar(<UserForm user={user} onSaved={onSaved} onClose={onClose} />);
  await esperarCarga(usersService.listRoles);
  return { u, onSaved, onClose };
}

async function rellenarAlta(u) {
  await u.type(campo(/^Username/), 'nuevo1');
  await u.type(campo(/^Nombre/), 'Nora');
  await u.type(campo(/^Apellidos/), 'Gil');
  await u.type(campo(/^DNI/), '12345678Z');
  await u.type(campo(/^Contraseña/), 'Abcdefghij1');
}

const EXISTENTE = { id: 50, username: 'tec50', nombre: 'Tec', apellidos: 'Cin', dni: '1A', email: 'a@b.es',
  telefono: '600', direccion: 'Calle 1', activo: 1, roles: ['tecnico'] };

beforeEach(() => {
  vi.clearAllMocks();
  usersService.listRoles.mockReset().mockResolvedValue(ROLES);
  usersService.create.mockReset().mockResolvedValue({});
  usersService.update.mockReset().mockResolvedValue({});
  authService.me.mockReset().mockResolvedValue(null);
});

describe('UserForm · alta', () => {
  it('con todo vacío marca los cinco obligatorios y no llama al servidor', async () => {
    const { u } = await abrir();
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    for (const t of ['Username requerido', 'Contraseña requerida', 'Nombre requerido', 'Apellidos requerido', 'DNI requerido']) {
      expect(screen.getByText(t)).toBeInTheDocument();
    }
    expect(usersService.create).not.toHaveBeenCalled();
  });

  it('el error de un campo se borra al teclear en él', async () => {
    const { u } = await abrir();
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await u.type(campo(/^Nombre/), 'N');
    expect(screen.queryByText('Nombre requerido')).not.toBeInTheDocument();
    expect(screen.getByText('DNI requerido')).toBeInTheDocument();
  });

  it('un espacio en blanco no vale como valor', async () => {
    const { u } = await abrir();
    await u.type(campo(/^Nombre/), '   ');
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    expect(screen.getByText('Nombre requerido')).toBeInTheDocument();
  });

  it('crea con el payload completo, los opcionales vacíos como null y los roles elegidos', async () => {
    const { u, onSaved } = await abrir();
    await rellenarAlta(u);
    await u.click(rol('Técnico'));
    await u.click(rol('Gestor'));
    await u.click(rol('Gestor'));      // se quita
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await act(async () => {});
    expect(usersService.create).toHaveBeenCalledWith({
      nombre: 'Nora', apellidos: 'Gil', dni: '12345678Z', email: null, telefono: null, direccion: null,
      roles: ['tecnico'], username: 'nuevo1', password: 'Abcdefghij1',
    });
    expect(screen.getByText('Usuario creado correctamente')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('manda email, teléfono y dirección cuando se rellenan', { timeout: 30000 }, async () => {
    const { u } = await abrir();
    await rellenarAlta(u);
    await u.type(campo(/^Email/), 'n@x.es');
    await u.type(campo(/^Teléfono/), '600111222');
    await u.type(campo(/^Dirección/), 'Calle 2');
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await act(async () => {});
    expect(usersService.create).toHaveBeenCalledWith(expect.objectContaining({
      email: 'n@x.es', telefono: '600111222', direccion: 'Calle 2' }));
  });

  it('un 4xx con errors[] pinta cada error en su campo, sin toast', async () => {
    usersService.create.mockRejectedValue({ response: { data: { message: 'Validación', errors: [
      { field: 'email', message: 'Email inválido' }, { field: 'telefono', message: 'Teléfono inválido' }] } } });
    const { u, onSaved } = await abrir();
    await rellenarAlta(u);
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await act(async () => {});
    expect(screen.getByText('Email inválido')).toBeInTheDocument();
    expect(screen.getByText('Teléfono inválido')).toBeInTheDocument();
    expect(screen.queryByText('Validación')).not.toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('un 4xx sin errors va a un aviso, con mensaje del servidor o genérico', async () => {
    usersService.create
      .mockRejectedValueOnce({ response: { data: { message: 'Username ya existe' } } })
      .mockRejectedValueOnce(new Error('x'));
    const { u } = await abrir();
    await rellenarAlta(u);
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await act(async () => {});
    expect(screen.getByText('Username ya existe')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Crear usuario' }));
    await act(async () => {});
    expect(screen.getByText('Error al guardar')).toBeInTheDocument();
  });

  it('si no cargan los roles el formulario sigue funcionando', async () => {
    usersService.listRoles.mockRejectedValue(new Error('x'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    iniciarSesion(ADMIN);
    montar(<UserForm onSaved={vi.fn()} onClose={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByText('Nuevo usuario')).toBeInTheDocument();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('Cancelar llama a onClose', async () => {
    const { u, onClose } = await abrir();
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('UserForm · edición', () => {
  it('precarga la ficha, no pide username ni contraseña y envía sin contraseña', async () => {
    const { u, onSaved } = await abrir({ user: EXISTENTE });
    expect(screen.getByText('Editar: tec50')).toBeInTheDocument();
    expect(screen.queryByText(/^Username/, { selector: 'label' })).not.toBeInTheDocument();
    expect(campo(/^Nombre/)).toHaveValue('Tec');
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    await act(async () => {});
    expect(usersService.update).toHaveBeenCalledWith(50, expect.objectContaining({
      nombre: 'Tec', email: 'a@b.es', telefono: '600', direccion: 'Calle 1', roles: ['tecnico'], activo: true }));
    expect(usersService.update.mock.calls[0][1]).not.toHaveProperty('password');
    expect(screen.getByText('Usuario actualizado correctamente')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('el admin puede cambiar la contraseña y desactivar al usuario', async () => {
    const { u } = await abrir({ user: EXISTENTE });
    await u.type(campo(/^Nueva contraseña/), 'Nueva-clave-1');
    await u.click(screen.getByRole('checkbox'));
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    await act(async () => {});
    expect(usersService.update).toHaveBeenCalledWith(50, expect.objectContaining({ password: 'Nueva-clave-1', activo: false }));
  });

  it('un usuario con campos vacíos se carga con valores por defecto y activo=true', async () => {
    await abrir({ user: { id: 51, username: 'x' } });
    expect(campo(/^Nombre/)).toHaveValue('');
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('un error de red al editar avisa', async () => {
    usersService.update.mockRejectedValue(new Error('x'));
    const { u } = await abrir({ user: EXISTENTE });
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    await act(async () => {});
    expect(screen.getByText('Error al guardar')).toBeInTheDocument();
  });
});

describe('UserForm · qué roles reparte cada uno', () => {
  it('el admin reparte todos salvo superadmin', async () => {
    await abrir({ sesion: ADMIN });
    expect(rol('Superadmin')).toBeDisabled();
    expect(rol('Administrador')).toBeEnabled();
    expect(rol('Gestor')).toBeEnabled();
    expect(rol('Técnico')).toBeEnabled();
  });

  it('el superadmin reparte todos', async () => {
    await abrir({ sesion: SUPERADMIN });
    expect(rol('Superadmin')).toBeEnabled();
  });

  it('el gestor solo reparte por debajo del suyo y no ve el campo de contraseña al editar', async () => {
    const { u } = await abrir({ sesion: GESTOR, user: EXISTENTE });
    expect(rol('Administrador')).toBeDisabled();
    expect(rol('Gestor')).toBeDisabled();
    expect(rol('Técnico')).toBeEnabled();
    expect(screen.queryByText(/^Nueva contraseña/, { selector: 'label' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await u.click(rol('Técnico'));
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    await act(async () => {});
    expect(usersService.update.mock.calls[0][1]).toMatchObject({ roles: [] });
    expect(usersService.update.mock.calls[0][1]).not.toHaveProperty('activo');
  });

  it('el gestor sí ve la contraseña en el alta', async () => {
    await abrir({ sesion: GESTOR });
    expect(campo(/^Contraseña/)).toBeInTheDocument();
  });

  it('un gestor que se edita a sí mismo no toca ningún rol', async () => {
    await abrir({ sesion: GESTOR, user: { ...EXISTENTE, id: GESTOR.id, roles: ['gestor'] } });
    expect(rol('Técnico')).toBeDisabled();
  });

  it('pulsar un rol bloqueado no lo cambia', async () => {
    const { u } = await abrir({ sesion: ADMIN, user: EXISTENTE });
    await u.click(rol('Superadmin'));
    await u.click(screen.getByRole('button', { name: 'Actualizar' }));
    await act(async () => {});
    expect(usersService.update.mock.calls[0][1].roles).toEqual(['tecnico']);
  });
});
