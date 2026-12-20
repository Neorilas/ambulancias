'use strict';

const {
  aCentimos, deCentimos, totalesPresupuesto, numeroPresupuesto, sumarDiasIso, aniosContadorEditables,
  normalizarDocumento, errorDocumento, etiquetaDocumento,
} = require('../../../utils/presupuestos.utils');

describe('importes', () => {
  it('pasa a céntimos enteros y lanza con lo que no es un número', () => {
    expect(aCentimos(400)).toBe(40000);
    expect(aCentimos('12.50')).toBe(1250);
    expect(aCentimos(-0.1)).toBe(-10);
    expect(aCentimos(0.1 + 0.2)).toBe(30);
    expect(() => aCentimos('abc')).toThrow();
    expect(() => aCentimos(undefined)).toThrow();
  });

  it('de céntimos a texto con 2 decimales', () => {
    expect(deCentimos(100000)).toBe('1000.00');
    expect(deCentimos(-5)).toBe('-0.05');
  });

  it('exento: la cuota es 0 y el total es la base', () => {
    const lineas = [{ importe: 400 }, { importe: 300 }, { importe: 300 }];
    expect(totalesPresupuesto(lineas, null)).toEqual({ base: 100000, cuota: 0, total: 100000 });
    expect(totalesPresupuesto(lineas, undefined).cuota).toBe(0);
  });

  it('con IVA del 21 % y del 10 %', () => {
    const lineas = [{ importe: 1000 }];
    expect(totalesPresupuesto(lineas, 21)).toEqual({ base: 100000, cuota: 21000, total: 121000 });
    expect(totalesPresupuesto(lineas, 10)).toEqual({ base: 100000, cuota: 10000, total: 110000 });
    expect(totalesPresupuesto(lineas, 0)).toEqual({ base: 100000, cuota: 0, total: 100000 });
  });

  it('redondea la cuota una sola vez, sobre la base', () => {
    // 33,33 € al 21 % = 6,9993 → 7,00
    expect(totalesPresupuesto([{ importe: 33.33 }], 21)).toEqual({ base: 3333, cuota: 700, total: 4033 });
    expect(totalesPresupuesto([{ importe: 0.1 }, { importe: 0.2 }], null).base).toBe(30);
  });

  it('admite importes negativos (un descuento) y lista vacía', () => {
    expect(totalesPresupuesto([{ importe: 500 }, { importe: -50.25 }], null).total).toBe(44975);
    expect(totalesPresupuesto([{ importe: -10 }], 21).total).toBe(-1210);
    expect(totalesPresupuesto([], 21)).toEqual({ base: 0, cuota: 0, total: 0 });
    expect(totalesPresupuesto(undefined, null).total).toBe(0);
  });
});

describe('número, fechas y años', () => {
  it('numeroPresupuesto', () => expect(numeroPresupuesto(311, 2026)).toBe('PR 311/2026'));

  it('sumarDiasIso cruza mes y año sin zona horaria', () => {
    expect(sumarDiasIso('2026-12-18', 7)).toBe('2026-12-25');
    expect(sumarDiasIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(sumarDiasIso('2028-02-28', 1)).toBe('2028-02-29');
    expect(sumarDiasIso('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('solo se ajusta el año en curso y el siguiente', () => {
    expect(aniosContadorEditables('2026-12-20')).toEqual([2026, 2027]);
    expect(aniosContadorEditables('2027-01-01')).toEqual([2027, 2028]);
  });
});

describe('documentos', () => {
  it('normaliza: mayúsculas y fuera espacios, puntos, guiones y barras', () => {
    expect(normalizarDocumento(' 12.345.678-z ')).toBe('12345678Z');
    expect(normalizarDocumento('b-12.345.674')).toBe('B12345674');
    expect(normalizarDocumento('gb 123/456-789')).toBe('GB123456789');
    expect(normalizarDocumento(null)).toBe('');
    expect(normalizarDocumento(undefined)).toBe('');
  });

  it('DNI: la letra de control', () => {
    expect(errorDocumento('dni', '12345678Z', false)).toBeNull();
    expect(errorDocumento('dni', '12.345.678-z', false)).toBeNull();
    expect(errorDocumento('dni', '12345678A', false)).toMatch(/La letra del DNI\/NIE no cuadra/);
    expect(errorDocumento('dni', '1234567Z', false)).toMatch(/Formato de DNI\/NIE no válido/);
    expect(errorDocumento('dni', '', false)).toBe('Documento no válido');
  });

  it('NIE: X, Y y Z valen 0, 1 y 2', () => {
    expect(errorDocumento('dni', 'X1234567L', false)).toBeNull();
    expect(errorDocumento('dni', 'Y1234567X', false)).toBeNull();
    expect(errorDocumento('dni', 'Z1234567R', false)).toBeNull();
    expect(errorDocumento('dni', 'X1234567A', false)).toMatch(/no cuadra/);
  });

  it('CIF: el control, en cifra o en letra según la entidad', () => {
    expect(errorDocumento('cif', 'B12345674', false)).toBeNull();
    expect(errorDocumento('cif', 'A58818501', false)).toBeNull();
    expect(errorDocumento('cif', 'B-12.345.674', false)).toBeNull();
    expect(errorDocumento('cif', 'B12345678', false)).toMatch(/El CIF no es válido/);
    // P, Q, R, S, N y W: control en letra (4 → D)
    expect(errorDocumento('cif', 'P1234567D', false)).toBeNull();
    expect(errorDocumento('cif', 'P12345674', false)).toMatch(/CIF/);
    // A, B, E y H: en cifra, nunca en letra
    expect(errorDocumento('cif', 'B1234567D', false)).toMatch(/CIF/);
    // Otras letras valen con cualquiera de las dos
    expect(errorDocumento('cif', 'C12345674', false)).toBeNull();
    expect(errorDocumento('cif', 'C1234567D', false)).toBeNull();
    // Letra inicial que no existe y formato corto
    expect(errorDocumento('cif', 'I12345674', false)).toMatch(/CIF/);
    expect(errorDocumento('cif', 'B1234567', false)).toMatch(/CIF/);
  });

  it('el error de un documento de fuera dice cómo marcarlo', () => {
    expect(errorDocumento('cif', 'GB123456789', false)).toContain('Documento de otro país');
    expect(errorDocumento('dni', '12345678A', false)).toContain('Documento de otro país');
  });

  it('extranjero: solo el formato genérico, sin letra de control', () => {
    expect(errorDocumento('cif', 'GB123456789', true)).toBeNull();
    expect(errorDocumento('cif', 'gb 123-456-789', true)).toBeNull();
    expect(errorDocumento('cif', 'A', true)).toBe('Documento no válido');
    expect(errorDocumento('cif', 'A'.repeat(21), true)).toBe('Documento no válido');
    expect(errorDocumento('cif', 'AB_12', true)).toBe('Documento no válido');
  });

  it('etiqueta: CIF, DNI o NIE', () => {
    expect(etiquetaDocumento('cif', 'B12345674')).toBe('CIF');
    expect(etiquetaDocumento('dni', '12345678Z')).toBe('DNI');
    expect(etiquetaDocumento('dni', 'x1234567l')).toBe('NIE');
    expect(etiquetaDocumento('dni', 'Z1234567R')).toBe('NIE');
  });
});
