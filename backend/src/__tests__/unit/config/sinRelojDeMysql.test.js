'use strict';

/**
 * Contrato de fechas (utils/fecha.utils.js, §8 del mapa): el instante lo pone
 * Node y viaja como parámetro; el SQL del backend no lee el reloj de MySQL.
 *
 * Hoy PRO está todo en UTC (global, sesión y sistema; comprobado 2026-12-06),
 * así que un NOW() nuevo no rompería nada mañana. Pero el día que alguien
 * recree el contenedor sin --default-time-zone, o lo lance con una sesión
 * propia, volvería el desfase de +1h/+2h de agosto de 2026, y en silencio.
 * Este test lo para en CI, que es donde sale barato.
 *
 * Se permite CURRENT_TIMESTAMP solo como DEFAULT / ON UPDATE de una columna o
 * como STARTS de un evento (DDL): es la red de seguridad y, con la sesión del
 * pool en UTC (config/database.js), también guarda UTC.
 */

const fs   = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '../../..');   // backend/src

// El (?<![.\w]) deja fuera Date.now() y performance.now(), que son de JS.
const RELOJ_MYSQL = /(?<![.\w])(NOW|CURDATE|CURTIME|SYSDATE|UTC_TIMESTAMP|UTC_DATE|UTC_TIME|LOCALTIME|LOCALTIMESTAMP|CURRENT_DATE|CURRENT_TIME)\s*\(|\b(CURRENT_DATE|CURRENT_TIME|LOCALTIME|LOCALTIMESTAMP)\b(?!\s*\()/gi;
const CURRENT_TIMESTAMP = /\bCURRENT_TIMESTAMP\b(\s*\(\s*\d*\s*\))?/gi;
const CURRENT_TIMESTAMP_PERMITIDO = /(DEFAULT|ON\s+UPDATE|STARTS)\s*$/i;

function ficherosJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const ruta = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : ficherosJs(ruta);
    return e.name.endsWith('.js') && !e.name.endsWith('.test.js') ? [ruta] : [];
  });
}

/** Quita los comentarios (que citan NOW() para prohibirlo) sin mover líneas. */
function sinComentarios(codigo) {
  return codigo
    .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    .replace(/^\s*--.*$/gm, '');
}

function linea(codigo, indice) {
  return codigo.slice(0, indice).split('\n').length;
}

/** Devuelve "fichero:línea → texto" por cada lectura del reloj de MySQL. */
function lecturasDelReloj(nombre, codigoOriginal) {
  const codigo = sinComentarios(codigoOriginal);
  const hallazgos = [];
  for (const m of codigo.matchAll(RELOJ_MYSQL)) {
    hallazgos.push(`${nombre}:${linea(codigo, m.index)} → ${m[0]}`);
  }
  for (const m of codigo.matchAll(CURRENT_TIMESTAMP)) {
    const antes = codigo.slice(Math.max(0, m.index - 40), m.index);
    if (!CURRENT_TIMESTAMP_PERMITIDO.test(antes)) {
      hallazgos.push(`${nombre}:${linea(codigo, m.index)} → ${m[0]}`);
    }
  }
  return hallazgos;
}

describe('el SQL del backend no lee el reloj de MySQL', () => {
  it('ningún NOW()/CURDATE()/UTC_TIMESTAMP()… en backend/src', () => {
    const hallazgos = ficherosJs(RAIZ).flatMap((f) =>
      lecturasDelReloj(path.relative(RAIZ, f), fs.readFileSync(f, 'utf8')));
    // Si esto falla: calcula el instante con utils/fecha.utils.js (ahora(),
    // instanteEnEspana()…) y pásalo como parámetro de la query.
    expect(hallazgos).toEqual([]);
  });

  describe('el detector', () => {
    it('caza las funciones de reloj en una query', () => {
      expect(lecturasDelReloj('x.js', "query('UPDATE t SET a = NOW() WHERE b < CURDATE()')"))
        .toHaveLength(2);
      expect(lecturasDelReloj('x.js', 'SELECT utc_timestamp ( )')).toHaveLength(1);
      expect(lecturasDelReloj('x.js', 'WHERE d = CURRENT_DATE')).toHaveLength(1);
      expect(lecturasDelReloj('x.js', 'SET revoked_at = CURRENT_TIMESTAMP')).toHaveLength(1);
    });

    it('deja pasar CURRENT_TIMESTAMP como DEFAULT, ON UPDATE o STARTS', () => {
      expect(lecturasDelReloj('x.js', `
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        ON SCHEDULE EVERY 1 DAY STARTS CURRENT_TIMESTAMP`)).toEqual([]);
    });

    it('ignora los comentarios que citan NOW() para prohibirlo', () => {
      expect(lecturasDelReloj('x.js', '// nunca NOW() ni CURDATE()\n/* ni NOW() */\nconst a = 1;'))
        .toEqual([]);
    });

    it('no confunde Date.now() con NOW() de SQL', () => {
      expect(lecturasDelReloj('x.js', 'const t = Date.now(); performance.now();')).toEqual([]);
    });

    it('no confunde una URL con un comentario', () => {
      expect(lecturasDelReloj('x.js', "const u = 'https://x.y'; query('SELECT NOW()')"))
        .toHaveLength(1);
    });
  });
});
