/**
 * utils/portada.js
 * La pantalla en la que se aterriza al entrar en la app (`/`, PortadaInicio en
 * App.jsx). Es el único sitio que lo decide: el login sin destino, el `*` y
 * los rebotes de ProtectedRoute acaban todos aquí.
 */
import { PERMISSIONS } from './constants.js';

/**
 * - Administración (permiso `inicio_en_trabajos`) → «Trabajos», el listado que
 *   gestionan, si pueden abrirlo (la guardia de `/trabajos` pide
 *   `ver_panel_gestion`: sin las dos no hay bucle). Manda el permiso de gestión
 *   aunque lleve además `tecnico` (los roles no son excluyentes).
 * - El resto → «Mis trabajos», la pantalla del personal de campo.
 *
 * Es por permiso y nada más: los flags de menú que antes decidían esto se
 * retiraron (2026-12-06, mapa §7). «Mis trabajos» no pide permiso y «Trabajos»
 * pide el mismo que se comprueba aquí, así que no hay bucle de rebotes.
 */
export function rutaPortada({ hasPermission }) {
  const esAdministracion = hasPermission(PERMISSIONS.INICIO_EN_TRABAJOS)
    && hasPermission(PERMISSIONS.VER_PANEL_GESTION);
  return esAdministracion ? '/trabajos' : '/mis-trabajos';
}
