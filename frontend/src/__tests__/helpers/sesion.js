// Sesión real para los tests de pantallas que dependen del rol: se escribe el
// usuario guardado bajo PREFIJO y el AuthProvider de verdad lo lee al montar.
import { PREFIJO } from '../../utils/sessionStorage.js';
import { permisosDe } from './permisosPorRol.js';

// Cada perfil lleva los permisos que su rol tiene tras la v55 (permisosPorRol.js).
const perfil = (id, username, roles) => ({ id, username, roles, permissions: permisosDe(roles) });
export const SUPERADMIN = perfil(1, 'super', ['superadmin']);
export const ADMIN = perfil(2, 'admin', ['administrador']);
export const GESTOR = perfil(3, 'gestor', ['gestor']);
export const TECNICO = perfil(4, 'tecnico', ['tecnico']);
// Los roles no son excluyentes: manda como gestión (esOperacional es false)
export const GESTOR_Y_TECNICO = perfil(5, 'gestortec', ['gestor', 'tecnico']);

/** Deja una sesión abierta en localStorage. `setup.js` la vacía tras cada test. */
export function iniciarSesion({ roles, permissions, ...resto } = {}) {
  // Con roles y sin permisos explícitos, los del reparto de la v55.
  const permisos = permissions || (roles && permisosDe(roles));
  const usuario = { ...TECNICO, ...resto, ...(roles && { roles }), ...(permisos && { permissions: permisos }) };
  localStorage.setItem(PREFIJO + 'accessToken', 'tok');
  localStorage.setItem(PREFIJO + 'user', JSON.stringify(usuario));
  return usuario;
}
