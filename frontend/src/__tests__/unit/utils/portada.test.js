import { describe, it, expect } from 'vitest';
import { rutaPortada } from '../../../utils/portada.js';

const con = (roles) => ({ hasRole: (r) => roles.includes(r) });

// Por rol y nada más: los flags de menú ya no deciden la portada (mapa §7).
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
});
