/**
 * utils/portada.js
 * La pantalla en la que se aterriza al entrar en la app (`/`, PortadaInicio en
 * App.jsx). Es el único sitio que lo decide: el login sin destino, el `*` y
 * los rebotes de ProtectedRoute acaban todos aquí.
 */
import { ROLES } from './constants.js';

/**
 * - Administración (administrador o superadmin) → «Trabajos», el listado que
 *   gestionan. Manda el rol de gestión aunque lleve además `tecnico` (los roles
 *   no son excluyentes).
 * - El resto → «Mis trabajos», la pantalla del personal de campo.
 *
 * Es por rol y nada más: los flags de menú que antes decidían esto se retiraron
 * (2026-12-06, mapa §7). Las dos pantallas las deja pasar ProtectedRoute a
 * cualquier usuario autenticado con ese rol, así que no hay bucle de rebotes.
 */
export function rutaPortada({ hasRole }) {
  const esAdministracion = hasRole(ROLES.ADMINISTRADOR) || hasRole(ROLES.SUPERADMIN);
  return esAdministracion ? '/trabajos' : '/mis-trabajos';
}
