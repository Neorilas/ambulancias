'use strict';

const { importeValido, fechaValida, esPdf } = require('../../../utils/facturas.utils');

const PDF = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');

describe('facturas.utils', () => {
  describe('importeValido', () => {
    it.each([
      ['65,23', 65.23], ['65.23', 65.23], ['1.234,56', 1234.56], ['1.234', 1234], ['70', 70], [' 12,5 € ', 12.5],
    ])('%s → %s', (entrada, esperado) => {
      expect(importeValido(entrada)).toBe(esperado);
    });
    it('vacío es «no viene» (es opcional)', () => {
      expect(importeValido('')).toBeUndefined();
      expect(importeValido(undefined)).toBeUndefined();
    });
    it.each(['abc', '-5', '1,234', '12.345.678.901,00'])('%s no se entiende', (entrada) => {
      expect(importeValido(entrada)).toBeNaN();
    });
  });

  describe('fechaValida', () => {
    it('acepta una fecha que existe y rechaza las que no', () => {
      expect(fechaValida('2026-09-30')).toBe('2026-09-30');
      expect(fechaValida('2026-02-30')).toBeNull();
      expect(fechaValida('30/09/2026')).toBeNull();
      expect(fechaValida('')).toBeNull();
    });
  });

  describe('esPdf', () => {
    it('mira la cabecera del fichero', () => {
      expect(esPdf(PDF)).toBe(true);
      expect(esPdf(Buffer.from('<html>'))).toBe(false);
      expect(esPdf(null)).toBe(false);
    });
  });
});
