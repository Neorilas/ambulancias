'use strict';

const { firmarUrl, firmaValida, firmarImagenes, TRAMO_MS } = require('../../../utils/firmaUploads.utils');

const RUTA  = '/uploads/vehicles/abc.jpg';
const AHORA = Date.UTC(2026, 11, 7, 10, 0, 0);

function partes(url) {
  const q = new URL(url, 'http://x').searchParams;
  return { e: q.get('e'), s: q.get('s') };
}

describe('firmaUploads.utils', () => {
  it('firma una ruta de /uploads y la firma es válida', () => {
    const url = firmarUrl(RUTA, AHORA);
    expect(url.startsWith(`${RUTA}?e=`)).toBe(true);
    const { e, s } = partes(url);
    expect(s).toHaveLength(22);
    expect(firmaValida(RUTA, e, s, AHORA)).toBe(true);
  });

  it('da la misma URL dentro del mismo tramo de 12 h (caché)', () => {
    const tramo = Math.floor(AHORA / TRAMO_MS) * TRAMO_MS;
    expect(firmarUrl(RUTA, tramo + 1000)).toBe(firmarUrl(RUTA, tramo + TRAMO_MS - 1000));
  });

  it('caduca entre 24 y 36 h después de emitirse', () => {
    const { e, s } = partes(firmarUrl(RUTA, AHORA));
    expect(firmaValida(RUTA, e, s, AHORA + 24 * 3600e3)).toBe(true);
    expect(firmaValida(RUTA, e, s, AHORA + 36 * 3600e3 + 1000)).toBe(false);
  });

  it('rechaza otra ruta, firma truncada, alterada o ausente', () => {
    const { e, s } = partes(firmarUrl(RUTA, AHORA));
    expect(firmaValida('/uploads/vehicles/otra.jpg', e, s, AHORA)).toBe(false);
    expect(firmaValida(RUTA, e, s.slice(0, 21), AHORA)).toBe(false);
    expect(firmaValida(RUTA, e, (s[0] === 'A' ? 'B' : 'A') + s.slice(1), AHORA)).toBe(false);
    expect(firmaValida(RUTA, String(Number(e) + 1), s, AHORA)).toBe(false);
    expect(firmaValida(RUTA, undefined, undefined, AHORA)).toBe(false);
    expect(firmaValida(RUTA, 'abc', s, AHORA)).toBe(false);
  });

  it('deja igual lo que no es de /uploads o ya viene firmado', () => {
    expect(firmarUrl('https://otro/x.jpg', AHORA)).toBe('https://otro/x.jpg');
    expect(firmarUrl(null, AHORA)).toBeNull();
    const firmada = firmarUrl(RUTA, AHORA);
    expect(firmarUrl(firmada, AHORA)).toBe(firmada);
  });

  it('firmarImagenes firma el campo de cada fila', () => {
    const filas = [{ image_url: RUTA }, { image_url: null }, { otra: RUTA }];
    firmarImagenes(filas, 'image_url', AHORA);
    expect(filas[0].image_url).toMatch(/\?e=\d+&s=/);
    expect(filas[1].image_url).toBeNull();
    expect(filas[2].otra).toBe(RUTA);
  });

  it('falla si no hay secreto JWT', () => {
    const antes = process.env.JWT_ACCESS_SECRET;
    delete process.env.JWT_ACCESS_SECRET;
    try {
      expect(() => firmarUrl(RUTA, AHORA)).toThrow(/JWT_ACCESS_SECRET/);
    } finally {
      process.env.JWT_ACCESS_SECRET = antes;
    }
  });
});
