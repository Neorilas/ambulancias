import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderHook, act } from '@testing-library/react';
import { AuthProvider, useAuth, LOGOUT_ESPERA_MS } from '../../../context/AuthContext';
import { authService } from '../../../services/auth.service';
import { adminService } from '../../../services/admin.service';
import { ROLES, PERMISSIONS } from '../../../utils/constants';
import { PREFIJO } from '../../../utils/sessionStorage.js';
import { permisosDe } from '../../helpers/permisosPorRol.js';

vi.mock('../../../services/auth.service', () => ({
  authService: {
    login: vi.fn(),
    logout: vi.fn(),
    me: vi.fn(),
    finImpersonacion: vi.fn(),
  },
}));
vi.mock('../../../services/admin.service', () => ({
  adminService: { impersonar: vi.fn() },
}));

const wrapper = ({ children }) => <AuthProvider>{children}</AuthProvider>;

describe('AuthContext', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('starts with user=null and loading=false after mount', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.user).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.isAuthenticated).toBe(false);
  });

  it('restores user from localStorage on mount', () => {
    const user = { id: 1, username: 'admin', roles: ['superadmin'], permissions: [] };
    localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
    localStorage.setItem(PREFIJO + 'accessToken', 'tok');

    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.user).toEqual(user);
    expect(result.current.isAuthenticated).toBe(true);
  });

  it('clears localStorage if stored user is invalid JSON', () => {
    localStorage.setItem(PREFIJO + 'user', 'not-json');
    localStorage.setItem(PREFIJO + 'accessToken', 'tok');

    renderHook(() => useAuth(), { wrapper });
    expect(localStorage.getItem(PREFIJO + 'user')).toBeNull();
  });

  it('does not restore user if no accessToken', () => {
    localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 1 }));
    // no accessToken
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.user).toBeNull();
  });

  it('login stores tokens and user', async () => {
    const loginData = {
      accessToken: 'at', refreshToken: 'rt',
      user: { id: 1, username: 'admin', roles: ['superadmin'], permissions: [] },
    };
    authService.login.mockResolvedValueOnce(loginData);

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.login('admin', 'pass');
    });

    expect(result.current.user).toEqual(loginData.user);
    expect(localStorage.getItem(PREFIJO + 'accessToken')).toBe('at');
    expect(localStorage.getItem(PREFIJO + 'refreshToken')).toBe('rt');
  });

  it('logout clears user and tokens', async () => {
    localStorage.setItem(PREFIJO + 'accessToken', 'at');
    localStorage.setItem(PREFIJO + 'refreshToken', 'rt');
    localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 1, roles: [] }));
    authService.logout.mockResolvedValueOnce({});

    const { result } = renderHook(() => useAuth(), { wrapper });

    await act(async () => {
      await result.current.logout();
    });

    expect(result.current.user).toBeNull();
    expect(localStorage.getItem(PREFIJO + 'accessToken')).toBeNull();
  });

  it('logout cierra la sesión aunque el servidor no conteste (sin cobertura)', async () => {
    vi.useFakeTimers();
    try {
      localStorage.setItem(PREFIJO + 'accessToken', 'at');
      localStorage.setItem(PREFIJO + 'refreshToken', 'rt');
      localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 1, roles: [] }));
      authService.logout.mockReturnValueOnce(new Promise(() => {})); // nunca responde

      const { result } = renderHook(() => useAuth(), { wrapper });

      let salida;
      act(() => { salida = result.current.logout(); });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LOGOUT_ESPERA_MS);
        await salida;
      });

      expect(authService.logout).toHaveBeenCalledWith('rt');
      expect(result.current.user).toBeNull();
      expect(localStorage.getItem(PREFIJO + 'refreshToken')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('updateStoredUser merges and persists', async () => {
    const user = { id: 1, username: 'test', roles: [], permissions: [] };
    localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
    localStorage.setItem(PREFIJO + 'accessToken', 'tok');

    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.updateStoredUser({ nombre: 'Updated' });
    });

    expect(result.current.user.nombre).toBe('Updated');
    expect(result.current.user.username).toBe('test');
    expect(JSON.parse(localStorage.getItem(PREFIJO + 'user')).nombre).toBe('Updated');
  });

  describe('role helpers', () => {
    function setupUser(roles, permissions = permisosDe(roles)) {
      const user = { id: 1, roles, permissions };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      return renderHook(() => useAuth(), { wrapper });
    }

    it('isSuperAdmin: por rol, no por permiso', () => {
      expect(setupUser([ROLES.SUPERADMIN]).result.current.isSuperAdmin()).toBe(true);
      // Un administrador con todos los permisos no es superadmin
      expect(setupUser([ROLES.ADMINISTRADOR]).result.current.isSuperAdmin()).toBe(false);
    });

    it('el contexto ya no expone comprobaciones por nombre de rol', () => {
      const { result } = setupUser([ROLES.ADMINISTRADOR]);
      for (const f of ['hasRole', 'isAdmin', 'isGestor', 'canDeleteAny', 'canAccessGestion']) {
        expect(result.current[f]).toBeUndefined();
      }
    });

    it.each([ROLES.TECNICO, ROLES.ENFERMERO, ROLES.MEDICO, ROLES.TES_CONDUCTOR])('isOperacional for %s', (rol) => {
      expect(setupUser([rol]).result.current.isOperacional()).toBe(true);
    });

    it('isOperacional es por el permiso trabajo_de_campo: un rol propio con él también', () => {
      expect(setupUser(['rol_propio'], [PERMISSIONS.TRABAJO_DE_CAMPO]).result.current.isOperacional()).toBe(true);
      // y el nombre del rol sin el permiso no basta
      expect(setupUser([ROLES.TECNICO], []).result.current.isOperacional()).toBe(false);
    });

    it('isOperacional false for admin', () => {
      const { result } = setupUser([ROLES.ADMINISTRADOR]);
      expect(result.current.isOperacional()).toBe(false);
    });

    // Los roles no son excluyentes: el jefe de flota también sale de servicio.
    it('isOperacional false si al rol de campo se le suma uno de mando', () => {
      expect(setupUser([ROLES.ADMINISTRADOR, ROLES.TECNICO]).result.current.isOperacional()).toBe(false);
      expect(setupUser([ROLES.GESTOR, ROLES.ENFERMERO]).result.current.isOperacional()).toBe(false);
      expect(setupUser([ROLES.SUPERADMIN, ROLES.MEDICO]).result.current.isOperacional()).toBe(false);
    });
  });

  describe('permission helpers', () => {
    it('hasPermission returns true for superadmin without specific permission', () => {
      const user = { id: 1, roles: [ROLES.SUPERADMIN], permissions: [] };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.hasPermission(PERMISSIONS.MANAGE_USERS)).toBe(true);
    });

    it('hasPermission returns true if user has the permission', () => {
      const user = { id: 1, roles: [ROLES.GESTOR], permissions: [PERMISSIONS.MANAGE_VEHICLES] };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.hasPermission(PERMISSIONS.MANAGE_VEHICLES)).toBe(true);
      expect(result.current.hasPermission(PERMISSIONS.MANAGE_USERS)).toBe(false);
    });

    it('hasPermission returns false when no user', () => {
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.hasPermission(PERMISSIONS.MANAGE_USERS)).toBe(false);
    });

    it('canManageUsers delegates to hasPermission', () => {
      const user = { id: 1, roles: [ROLES.GESTOR], permissions: [PERMISSIONS.MANAGE_USERS] };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.canManageUsers()).toBe(true);
    });

    it('canManageVehicles delegates to hasPermission', () => {
      const user = { id: 1, roles: [ROLES.GESTOR], permissions: [PERMISSIONS.MANAGE_VEHICLES] };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.canManageVehicles()).toBe(true);
    });

    it('canManageTrabajos delegates to hasPermission', () => {
      const user = { id: 1, roles: [ROLES.GESTOR], permissions: [PERMISSIONS.MANAGE_TRABAJOS] };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.canManageTrabajos()).toBe(true);
    });

    it('borrar_registros: el administrador sí, el gestor no (el botón de borrar va por este permiso)', () => {
      for (const [rol, esperado] of [[ROLES.ADMINISTRADOR, true], [ROLES.GESTOR, false]]) {
        const user = { id: 1, roles: [rol], permissions: permisosDe([rol]) };
        localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
        localStorage.setItem(PREFIJO + 'accessToken', 'tok');
        const { result } = renderHook(() => useAuth(), { wrapper });
        expect(result.current.hasPermission(PERMISSIONS.BORRAR_REGISTROS)).toBe(esperado);
      }
    });

    // «Ver como»: el usuario guardado es el impersonado, no el superadmin
    it('impersonando a un técnico: sin permisos de oficina y sin ser superadmin', () => {
      const user = { id: 5, roles: [ROLES.TECNICO], permissions: permisosDe([ROLES.TECNICO]) };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      const { result } = renderHook(() => useAuth(), { wrapper });
      expect(result.current.hasPermission(PERMISSIONS.VER_INFORMES)).toBe(false);
      expect(result.current.isSuperAdmin()).toBe(false);
    });
  });

  it('useAuth throws outside provider', () => {
    // Suppress expected React error boundary logs
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => {
      renderHook(() => useAuth());
    }).toThrow('useAuth debe usarse dentro de <AuthProvider>');
    spy.mockRestore();
  });

  describe('revalidación e impersonación', () => {
    const original = window.location;
    let destino;

    beforeEach(() => {
      authService.me.mockReset();
      authService.finImpersonacion.mockReset().mockResolvedValue();
      adminService.impersonar.mockReset();
      destino = { href: '' };
      delete window.location;
      window.location = destino;
    });
    afterEach(() => { window.location = original; });

    it('si authService.me rechaza, se queda el usuario guardado', async () => {
      const user = { id: 1, username: 'guardado', roles: [], permissions: [] };
      localStorage.setItem(PREFIJO + 'user', JSON.stringify(user));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      authService.me.mockRejectedValue(new Error('sin red'));

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => { await authService.me.mock.results[0].value.catch(() => {}); });
      expect(result.current.user).toEqual(user);
    });

    it('si me responde con datos nuevos, se fusionan y se guardan', async () => {
      localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 1, roles: [], permissions: [] }));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok');
      authService.me.mockResolvedValue({ id: 1, permissions: ['manage_users'] });

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => { await authService.me.mock.results[0].value; });
      expect(result.current.user.permissions).toEqual(['manage_users']);
      expect(JSON.parse(localStorage.getItem(PREFIJO + 'user')).permissions).toEqual(['manage_users']);
    });

    it('impersonar guarda la sesión del otro y recarga en /dashboard', async () => {
      localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 1, roles: ['superadmin'], permissions: [] }));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok-super');
      authService.me.mockResolvedValue(null);
      adminService.impersonar.mockResolvedValue({
        accessToken: 'tok-otro', expiraEnMin: 30,
        user: { id: 9, username: 'otro', nombre: 'O', apellidos: 'T', roles: ['tecnico'] },
      });

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => { await result.current.impersonar(9); });

      expect(adminService.impersonar).toHaveBeenCalledWith(9);
      expect(localStorage.getItem(PREFIJO + 'accessToken')).toBe('tok-otro');
      expect(localStorage.getItem(PREFIJO + 'imp:accessToken')).toBe('tok-super');
      expect(destino.href).toMatch(/dashboard$/);
    });

    it('terminarImpersonacion avisa, restaura la sesión propia y va a /usuarios por defecto', async () => {
      localStorage.setItem(PREFIJO + 'imp:accessToken', 'tok-super');
      localStorage.setItem(PREFIJO + 'imp:user', JSON.stringify({ id: 1, roles: ['superadmin'] }));
      localStorage.setItem(PREFIJO + 'accessToken', 'tok-otro');
      localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 9, roles: ['tecnico'] }));
      localStorage.setItem(PREFIJO + 'impersonacion', JSON.stringify({ id: 9, expira: Date.now() + 60000 }));
      authService.me.mockResolvedValue(null);

      const { result } = renderHook(() => useAuth(), { wrapper });
      await act(async () => { await result.current.terminarImpersonacion(); });
      expect(authService.finImpersonacion).toHaveBeenCalled();
      expect(localStorage.getItem(PREFIJO + 'accessToken')).toBe('tok-super');
      expect(destino.href).toMatch(/usuarios$/);

      await act(async () => { await result.current.terminarImpersonacion('/perfil'); });
      expect(destino.href).toMatch(/perfil$/);
    });
  });
});
