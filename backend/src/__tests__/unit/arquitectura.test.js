'use strict';

/**
 * Los controladores traducen HTTP; la lógica compartida vive en services/.
 * Un servicio, util o middleware que importa un controlador arrastra el
 * controlador entero (y sus dependencias) y abre la puerta a los require
 * circulares; un controlador que importa otro, lo mismo. Mapa §2.4.
 * Mira también los require dentro de funciones.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..');

function ficherosJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return ficherosJs(ruta);
    return e.name.endsWith('.js') ? [ruta] : [];
  });
}

function infractores(carpeta, patron) {
  return ficherosJs(path.join(SRC, carpeta))
    .filter((f) => patron.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(SRC, f).replace(/\\/g, '/'));
}

const A_CONTROLADOR = /require\(\s*['"]\.\.\/controllers\//;
const A_OTRO_CONTROLADOR = /require\(\s*['"]\.\/[^'"]+\.controller['"]/;

describe('arquitectura del backend', () => {
  it.each(['services', 'utils', 'middleware'])('nada en %s/ importa un controlador', (carpeta) => {
    expect(infractores(carpeta, A_CONTROLADOR)).toEqual([]);
  });

  it('ningún controlador importa otro controlador', () => {
    expect(infractores('controllers', A_OTRO_CONTROLADOR)).toEqual([]);
  });
});
