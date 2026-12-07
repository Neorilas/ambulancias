import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// Vigila que el control de acceso del frontend no vuelva a colgar de nombres
// de rol (§6.4 del mapa): pregunta por permisos (`hasPermission`). Los nombres
// solo pueden estar en utils/constants.js (ROLES y ROL_LABELS, para pintar
// etiquetas). El superadmin (`ROLES.SUPERADMIN`) es la única excepción y no se
// busca aquí.
const RAIZ = path.resolve(__dirname, '..', '..');   // frontend/src
const EXCLUIDOS = [path.join('utils', 'constants.js')];
// Nombre de fichero, no un rol (informe técnico en PDF)
const EXCEPCIONES_FICHERO = [path.join('utils', 'pdfInformeTecnico.js')];
const CONSTANTE = /ROLES\.(ADMINISTRADOR|GESTOR|TECNICO|ENFERMERO|MEDICO|TES_CONDUCTOR)\b/;
const LITERAL = /['"](administrador|gestor|tecnico|enfermero|medico|tes_conductor)['"]/;

function ficheros(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : ficheros(ruta);
    return /\.(js|jsx)$/.test(e.name) ? [ruta] : [];
  });
}

describe('el frontend no compara nombres de rol', () => {
  const lista = ficheros(RAIZ)
    .filter(f => ![...EXCLUIDOS, ...EXCEPCIONES_FICHERO].some(x => f.endsWith(x)));

  it('encuentra los ficheros (si esto da 0, se ha roto el recorrido)', () => {
    expect(lista.length).toBeGreaterThan(50);
  });

  it('ningún fichero fuera de utils/constants.js nombra administrador, gestor, técnico…: comprueba un permiso, no un nombre de rol (§6.4 del mapa)', () => {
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
