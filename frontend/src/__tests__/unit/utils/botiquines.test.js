import { describe, it, expect } from 'vitest';
import {
  estadoCaducidad, claseCaducidad, textoCaducidad, validarCantidad, validarRecuento, resumenBotiquin,
  nombreAmbulancia, textoDonde, textoDondeEsta, estadoAsignacion, textoLinea,
} from '../../../utils/botiquines.js';
import { nombreBotiquinReposicion, lineasBotiquin } from '../../../utils/reposicion.js';

describe('utils/botiquines', () => {
  it('estadoCaducidad: caducado, pronto, ok y sin fecha', () => {
    const hoy = '2026-12-20';
    expect(estadoCaducidad(null, hoy)).toBe('sin_fecha');
    expect(estadoCaducidad('2026-12-19', hoy)).toBe('caducado');
    expect(estadoCaducidad('2026-12-20', hoy)).toBe('pronto');
    expect(estadoCaducidad('2027-02-18', hoy)).toBe('pronto');
    expect(estadoCaducidad('2027-02-19', hoy)).toBe('ok');
  });

  it('claseCaducidad y textoCaducidad', () => {
    expect(claseCaducidad('caducado')).toContain('bad');
    expect(claseCaducidad('pronto')).toContain('warn');
    expect(claseCaducidad('ok')).toContain('neutral');
    expect(textoCaducidad('2028-05-31')).toBe('05/2028');
    expect(textoCaducidad(null)).toBe('Sin fecha');
  });

  it('validarCantidad y validarRecuento', () => {
    expect(validarCantidad('3')).toBe(3);
    expect(validarCantidad(' 12 ')).toBe(12);
    expect(validarCantidad('0')).toBeNull();
    expect(validarCantidad('-1')).toBeNull();
    expect(validarCantidad('1.5')).toBeNull();
    expect(validarCantidad('abc')).toBeNull();
    expect(validarCantidad('5', 4)).toBeNull();
    expect(validarCantidad('4', 4)).toBe(4);
    expect(validarRecuento('0')).toBe(0);
    expect(validarRecuento('7')).toBe(7);
    expect(validarRecuento('')).toBeNull();
    expect(validarRecuento('x')).toBeNull();
  });

  it('resumenBotiquin', () => {
    expect(resumenBotiquin({ unidades: 0 })).toBe('Sin material');
    expect(resumenBotiquin(null)).toBe('Sin material');
    expect(resumenBotiquin({ unidades: 1, lineas: 1 })).toBe('1 unidad · 1 lote');
    expect(resumenBotiquin({ unidades: 12, lineas: 3 })).toBe('12 unidades · 3 lotes');
  });

  it('dónde está', () => {
    expect(nombreAmbulancia({ ambulancia: 'UVI-07' })).toBe('UVI-07');
    expect(nombreAmbulancia({})).toBe('Solo personal');
    expect(textoDonde({ ambulancia: 'UVI-07', identificador: 'TRB-1' })).toBe('UVI-07 · TRB-1');
    expect(textoDondeEsta({ en_servicio: { ambulancia: 'UVI-07', identificador: 'TRB-1' } })).toBe('En servicio: UVI-07 · TRB-1');
    expect(textoDondeEsta({ proxima: { ambulancia: 'UVI-08' } })).toBe('Próximo: UVI-08');
    expect(textoDondeEsta({})).toBe('');
    expect(estadoAsignacion('activa')).toBe('En curso');
    expect(estadoAsignacion('rara')).toBe('rara');
  });

  it('textoLinea', () => {
    expect(textoLinea({ cantidad: 3, nombre: 'Gasas', caducidad: '2028-05-31' })).toBe('3 × Gasas · cad. 05/2028');
    expect(textoLinea({ cantidad: 1, nombre: 'Venda', caducidad: null })).toBe('1 × Venda · sin fecha');
  });

  it('reposición: nombre y líneas del botiquín', () => {
    expect(nombreBotiquinReposicion({ botiquin: { nombre: 'Kick' } })).toBe('Kick');
    expect(nombreBotiquinReposicion({})).toBe('Botiquín sin nombre');
    expect(lineasBotiquin({ lineas: [{ cantidad: 3, nombre: 'Gasas', caducidad: '2028-05-31' }, { cantidad: 1, nombre: 'V', caducidad: null }] }))
      .toEqual(['3 × Gasas · cad. 05/2028', '1 × V · sin fecha']);
    expect(lineasBotiquin({})).toEqual([]);
  });
});
