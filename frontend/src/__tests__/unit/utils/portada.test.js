import { describe, it, expect } from 'vitest';
import { rutaPortada } from '../../../utils/portada.js';
import { permisosDe } from '../../helpers/permisosPorRol.js';

const con = (roles, features, { superTodo = roles.includes('superadmin') } = {}) => ({
  // Como AuthContext: el superadmin pasa siempre; el resto, por los permisos de su rol
  hasPermission: (p) => roles.includes('superadmin') || permisosDe(roles).includes(p),
  // Como FeaturesContext: al superadmin le dice que sí a todo.
  isFeatureEnabled: (f) => superTodo || features.includes(f),
  features,
});

const ENCENDIDOS = ['menu_trabajos', 'menu_mis_trabajos'];

describe('rutaPortada', () => {
  it('el administrador entra en «Trabajos», no en «Mis trabajos»', () => {
    expect(rutaPortada(con(['administrador'], ENCENDIDOS))).toBe('/trabajos');
  });

  it('también si además es técnico: manda el permiso de gestión', () => {
    expect(rutaPortada(con(['administrador', 'tecnico'], ENCENDIDOS))).toBe('/trabajos');
  });

  it('el superadmin, a «Trabajos» aunque el flag esté apagado (lo abre igual)', () => {
    expect(rutaPortada(con(['superadmin'], []))).toBe('/trabajos');
  });

  it('un administrador sin «Trabajos» encendido no va a una pantalla que lo rebotaría', () => {
    expect(rutaPortada(con(['administrador'], ['menu_mis_trabajos']))).toBe('/mis-trabajos');
    expect(rutaPortada(con(['administrador'], ['menu_mis_asignaciones']))).toBe('/mis-asignaciones');
  });

  it('el técnico y el gestor siguen en «Mis trabajos»', () => {
    expect(rutaPortada(con(['tecnico'], ENCENDIDOS))).toBe('/mis-trabajos');
    expect(rutaPortada(con(['gestor'], ENCENDIDOS))).toBe('/mis-trabajos');
  });

  it('con «Mis trabajos» apagado, «Mis asignaciones»', () => {
    expect(rutaPortada(con(['tecnico'], ['menu_mis_asignaciones']))).toBe('/mis-asignaciones');
  });

  // «Mis asignaciones» también lleva flag (apagado en PRO): mandar allí con él
  // apagado rebotaba a `/` y de vuelta, en bucle. El perfil no lleva flag.
  it('con las dos apagadas, al perfil, no a una pantalla que lo rebotaría', () => {
    expect(rutaPortada(con(['tecnico'], ['menu_trabajos']))).toBe('/perfil');
    expect(rutaPortada(con(['gestor'], []))).toBe('/perfil');
    expect(rutaPortada(con(['administrador'], []))).toBe('/perfil');
  });

  it('es un permiso, no un nombre de rol: un rol propio con inicio_en_trabajos y ver_panel_gestion entra en «Trabajos»', () => {
    const permisos = ['inicio_en_trabajos', 'ver_panel_gestion'];
    const args = { hasPermission: (p) => permisos.includes(p), isFeatureEnabled: (f) => ENCENDIDOS.includes(f), features: ENCENDIDOS };
    expect(rutaPortada(args)).toBe('/trabajos');
    // sin la guardia de /trabajos (ver_panel_gestion) no hay bucle: va a «Mis trabajos»
    expect(rutaPortada({ ...args, hasPermission: (p) => p === 'inicio_en_trabajos' })).toBe('/mis-trabajos');
  });
});
