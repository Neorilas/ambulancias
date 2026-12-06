// Sesión real para los tests de pantallas que dependen del rol: se escribe el
// usuario guardado bajo PREFIJO y el AuthProvider de verdad lo lee al montar.
import { PREFIJO } from '../../utils/sessionStorage.js';

export const SUPERADMIN = { id: 1, username: 'super', roles: ['superadmin'], permissions: [] };
export const ADMIN = {
  id: 2, username: 'admin', roles: ['administrador'],
  permissions: ['manage_users', 'manage_vehicles', 'manage_trabajos'],
};
export const GESTOR = {
  id: 3, username: 'gestor', roles: ['gestor'],
  permissions: ['manage_vehicles', 'manage_trabajos'],
};
export const TECNICO = { id: 4, username: 'tecnico', roles: ['tecnico'], permissions: [] };
// Los roles no son excluyentes: manda como gestión (esOperacional es false)
export const GESTOR_Y_TECNICO = {
  id: 5, username: 'gestortec', roles: ['gestor', 'tecnico'],
  permissions: ['manage_vehicles', 'manage_trabajos'],
};

/** Deja una sesión abierta en localStorage. `setup.js` la vacía tras cada test. */
export function iniciarSesion({ roles, permissions, ...resto } = {}) {
  const usuario = { ...TECNICO, ...resto, ...(roles && { roles }), ...(permissions && { permissions }) };
  localStorage.setItem(PREFIJO + 'accessToken', 'tok');
  localStorage.setItem(PREFIJO + 'user', JSON.stringify(usuario));
  return usuario;
}
