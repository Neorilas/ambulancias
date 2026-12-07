'use strict';

jest.mock('../../../config/database', () => ({ query: jest.fn() }));

const { query } = require('../../../config/database');
const permisos = require('../../../services/permisos.service');
const { PERMISSIONS } = require('../../../config/constants');

beforeEach(() => { query.mockReset(); });

describe('permisosDeUsuario', () => {
  it('devuelve los nombres de permiso del usuario', async () => {
    query.mockResolvedValueOnce([[{ nombre: 'manage_users' }, { nombre: 'ver_alertas' }]]);
    expect(await permisos.permisosDeUsuario(7)).toEqual(['manage_users', 'ver_alertas']);
    expect(query.mock.calls[0][0]).toContain('FROM role_permissions rp');
    expect(query.mock.calls[0][1]).toEqual([7]);
  });
});

describe('sqlTienePermiso', () => {
  it('incluye al superadmin por nombre y el permiso', () => {
    const sql = permisos.sqlTienePermiso('u.id', PERMISSIONS.VER_ALERTAS);
    expect(sql).toContain("r_p.nombre = 'superadmin'");
    expect(sql).toContain("p_p.nombre = 'ver_alertas'");
    expect(sql).toContain('ur_p.user_id = u.id');
  });

  it('lanza con un permiso que no existe (nunca se interpola algo desconocido)', () => {
    expect(() => permisos.sqlTienePermiso('u.id', "x' OR '1'='1")).toThrow(/Permiso desconocido/);
  });
});

describe('sqlDeMando / sqlRolDeMando', () => {
  it('excluyen trabajo_de_campo: no hace de mando', () => {
    expect(permisos.sqlDeMando('u.id')).toContain("NOT IN ('trabajo_de_campo')");
    expect(permisos.sqlRolDeMando('r.id', 'r.nombre')).toContain("NOT IN ('trabajo_de_campo')");
  });

  it('el superadmin es de mando por nombre', () => {
    expect(permisos.sqlRolDeMando('r.id', 'r.nombre')).toContain("r.nombre = 'superadmin'");
  });
});

describe('idsConPermiso', () => {
  it('filtra activos y no borrados, y devuelve los ids', async () => {
    query.mockResolvedValueOnce([[{ id: 1 }, { id: 4 }]]);
    expect(await permisos.idsConPermiso(PERMISSIONS.CHAT_ADMINISTRACION)).toEqual([1, 4]);
    const sql = query.mock.calls[0][0];
    expect(sql).toContain('u.activo = 1');
    expect(sql).toContain('u.deleted_at IS NULL');
    expect(sql).toContain("p_p.nombre = 'chat_administracion'");
  });
});

describe('otrosSuperadminsActivos', () => {
  it('cuenta sin contar al excluido (ni repetidos)', async () => {
    query.mockResolvedValueOnce([[{ id: 5 }, { id: 7 }, { id: 8 }, { id: 8 }]]);
    expect(await permisos.otrosSuperadminsActivos(5)).toBe(2);
    expect(query.mock.calls[0][1]).toEqual(['superadmin']);
    expect(query.mock.calls[0][0]).not.toMatch(/FOR UPDATE/);
  });

  it('con conexión: lee con FOR UPDATE por esa conexión', async () => {
    const conn = { execute: jest.fn().mockResolvedValueOnce([[{ id: '5' }]]) };
    expect(await permisos.otrosSuperadminsActivos('5', conn)).toBe(0);
    expect(conn.execute.mock.calls[0][0]).toMatch(/FOR UPDATE$/);
    expect(query).not.toHaveBeenCalled();
  });

  it('sin filas devuelve 0', async () => {
    query.mockResolvedValueOnce([[]]);
    expect(await permisos.otrosSuperadminsActivos(5)).toBe(0);
  });
});

describe('rolesYPermisos', () => {
  it('agrupa los permisos por rol y cuenta usuarios', async () => {
    query
      .mockResolvedValueOnce([[{ nombre: 'ver_informes', descripcion: 'Informes' }, { nombre: 'manage_users', descripcion: 'Usuarios' }]])
      .mockResolvedValueOnce([[
        { id: 1, nombre: 'administrador', descripcion: null, usuarios: '2' },
        { id: 2, nombre: 'vacio', descripcion: null, usuarios: 0 },
      ]])
      .mockResolvedValueOnce([[
        { role_id: 1, nombre: 'ver_informes' }, { role_id: 1, nombre: 'manage_users' },
      ]]);
    const r = await permisos.rolesYPermisos();
    expect(r.permisos).toHaveLength(2);
    expect(r.roles).toEqual([
      { id: 1, nombre: 'administrador', descripcion: null, usuarios: 2, permisos: ['ver_informes', 'manage_users'] },
      { id: 2, nombre: 'vacio', descripcion: null, usuarios: 0, permisos: [] },
    ]);
  });
});
