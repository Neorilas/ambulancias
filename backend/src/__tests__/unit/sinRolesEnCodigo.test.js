'use strict';

/**
 * Vigila que el control de acceso no vuelva a colgar de nombres de rol (§6.4
 * del mapa). El acceso sale de los permisos de la BD; la única excepción es el
 * superadmin (`ROLES.SUPERADMIN`, que no se busca aquí). Los nombres de rol
 * solo pueden aparecer en `config/constants.js` (catálogo y etiquetas) y en
 * `config/migrations.js` (siembra de la v4, v10 y v55) — y en los tests.
 */

const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..', '..');   // backend/src
const EXCLUIDOS = [
  path.join('config', 'constants.js'),
  path.join('config', 'migrations.js'),
];
const CONSTANTE = /ROLES\.(ADMINISTRADOR|GESTOR|TECNICO|ENFERMERO|MEDICO|TES_CONDUCTOR)\b/;
const LITERAL = /['"](administrador|gestor|tecnico|enfermero|medico|tes_conductor)['"]/;

function ficheros(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : ficheros(ruta);
    return e.name.endsWith('.js') ? [ruta] : [];
  });
}

describe('el código no compara nombres de rol', () => {
  const lista = ficheros(RAIZ).filter(f => !EXCLUIDOS.some(x => f.endsWith(x)));

  it('encuentra los ficheros (si esto da 0, se ha roto el recorrido)', () => {
    expect(lista.length).toBeGreaterThan(50);
  });

  it('ningún fichero fuera de constants y migrations nombra administrador, gestor, técnico…: comprueba un permiso, no un nombre de rol (§6.4 del mapa)', () => {
    const culpables = [];
    for (const f of lista) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((linea, i) => {
        if (CONSTANTE.test(linea) || LITERAL.test(linea)) {
          culpables.push(`${path.relative(RAIZ, f)}:${i + 1}  ${linea.trim()}`);
        }
      });
    }
    expect(culpables).toEqual([]);
  });
});
