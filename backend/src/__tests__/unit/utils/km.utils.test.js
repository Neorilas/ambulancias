'use strict';

/**
 * Tests de utils/km.utils.js
 *
 * `limpiarMilesKm` es la defensa del backend para el "." de miles en
 * español («45.000») que puede llegar desde un cliente distinto al
 * frontend propio (API directa, futuros clientes de Trabajos, etc.); el
 * frontend tiene su espejo (`parseKm`) con el mismo criterio.
 */

const { limpiarMilesKm } = require('../../../utils/km.utils');

describe('limpiarMilesKm', () => {
  it('quita el punto cuando es separador de miles', () => {
    expect(limpiarMilesKm('45.000')).toBe('45000');
    expect(limpiarMilesKm('1.234.567')).toBe('1234567');
  });

  it('no toca un decimal mal tecleado: no es separador de miles', () => {
    expect(limpiarMilesKm('4.5')).toBe('4.5');    // isInt() lo rechazará después, no aquí
    expect(limpiarMilesKm('45.5')).toBe('45.5');
  });

  it('deja pasar lo que no sea cadena (número, null, undefined) sin tocar', () => {
    expect(limpiarMilesKm(45000)).toBe(45000);
    expect(limpiarMilesKm(null)).toBeNull();
    expect(limpiarMilesKm(undefined)).toBeUndefined();
  });
});

describe('evaluarSaltoKm', () => {
  const { evaluarSaltoKm, KM_UMBRALES } = require('../../../utils/km.utils');
  const V = { km_inicio: null, vehiculo_km_actual: 41900 };

  it.each([
    [41900 + KM_UMBRALES.aviso, 'ok'],
    [41900 + KM_UMBRALES.aviso + 1, 'aviso'],
    [41900 + KM_UMBRALES.bloqueo, 'aviso'],
    [41900 + KM_UMBRALES.bloqueo + 1, 'bloqueo'],
    [419000, 'bloqueo'],
  ])('%i km → %s', (km, nivel) => expect(evaluarSaltoKm(km, V).nivel).toBe(nivel));

  it('admite la cifra como texto (el validador no la convierte)', () => {
    expect(evaluarSaltoKm('43900', V)).toMatchObject({ nivel: 'aviso', salto: 2000 });
  });

  it('sin km o sin lectura previa no hay con qué comparar', () => {
    expect(evaluarSaltoKm(null, V).nivel).toBe('ok');
    expect(evaluarSaltoKm(120000, { km_inicio: null, vehiculo_km_actual: 0 }).nivel).toBe('ok');
  });
});
