import { describe, it, expect } from 'vitest';
import { rutaPortada } from '../../../utils/portada.js';
import { permisosDe } from '../../helpers/permisosPorRol.js';

// Como AuthContext: el superadmin pasa siempre; el resto, por los permisos de su rol
const con = (roles) => ({
  hasPermission: (p) => roles.includes('superadmin') || permisosDe(roles).includes(p),
});

// Por permiso y nada más: los flags de menú ya no deciden la portada (mapa §7).
describe('rutaPortada', () => {
  it.each([
    [['administrador']],
    [['administrador', 'tecnico']],
    [['superadmin']],
  ])('administración (%j) entra en «Trabajos»', (roles) => {
    expect(rutaPortada(con(roles))).toBe('/trabajos');
  });

  it.each([
    [['gestor']],
    [['gestor', 'tecnico']],
    [['tecnico']],
    [[]],
  ])('el resto (%j) entra en «Mis trabajos»', (roles) => {
    expect(rutaPortada(con(roles))).toBe('/mis-trabajos');
  });

  it('es un permiso, no un nombre de rol: un rol propio con inicio_en_trabajos y ver_panel_gestion entra en «Trabajos»', () => {
    const permisos = ['inicio_en_trabajos', 'ver_panel_gestion'];
    const args = { hasPermission: (p) => permisos.includes(p) };
    expect(rutaPortada(args)).toBe('/trabajos');
    // sin la guardia de /trabajos (ver_panel_gestion) no hay bucle: va a «Mis trabajos»
    expect(rutaPortada({ ...args, hasPermission: (p) => p === 'inicio_en_trabajos' })).toBe('/mis-trabajos');
  });
});
