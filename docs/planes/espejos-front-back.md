# Espejos frontend ↔ backend: que no puedan separarse sin que algo falle

Punto 6 de la auditoría de arquitectura. Plan para el agente `programador`:
todo lo necesario está aquí; no hace falta volver a investigar.

## Objetivo

Las reglas que hoy están copiadas a mano entre `backend/` (CommonJS) y
`frontend/` (ESM) quedan vigiladas por un test que importa las dos copias y
compara datos y comportamiento. Si alguien cambia una copia y no la otra, la CI
se pone en rojo y **no se despliega ni el backend ni el frontend**. De paso, las
`<option>` de tipo de trabajo dejan de estar escritas a mano.

## Decisiones

- **Mecanismo (b): se mantienen las copias + un test que las compara.** Es lo
  único que no toca el empaquetado ni el arranque de PRO.
  - (a) `shared/` en la raíz: `deploy-backend.yml` empaqueta solo
    `backend database docker-compose.yml` y el Dockerfile del backend solo
    copia `backend/`. Habría que cambiar el tar, el contexto del build y el
    Dockerfile, y además publicar un módulo que sirva a la vez para `require`
    (backend CJS) y para Vite (ESM). Todo eso es riesgo en el deploy a PRO sin
    ganar nada que (b) no dé. Descartado.
  - (c) endpoint de catálogo: no cubre las FUNCIONES (motivo, km, Maps,
    matrícula, roles), que son la mitad de los espejos; la PWA necesita las
    constantes antes de tener red (y sin sesión); y añade una petición más en
    el arranque. Descartado.
- **El test es un `node:test` sin dependencias en `scripts/espejos.test.mjs`,
  no un test de vitest ni de jest.** Cada job de CI solo instala SU
  `node_modules`: el `comprobar` del backend no tiene `frontend/node_modules` y
  el `build` del frontend no tiene `backend/node_modules`. Con vitest, el job
  del backend tendría que hacer un `npm ci` del frontend entero; con jest,
  importar ESM del frontend pide `--experimental-vm-modules`. Un `.mjs` con
  `node:test` corre con el Node que ya está en los dos jobs, en < 1 s, y así
  **gatea los dos deploys** sin cambiar cuándo se dispara cada workflow. Hay
  precedente: `scripts/dependencias-obsoletas.mjs` ya se usa desde los dos.
  Probado en esta sesión con Node 26 sobre una copia del repo con los cambios
  de este plan: 93 casos en verde; al tocar `TRABAJO_TIPOS` del backend y
  `MOTIVO_MIN_CARACTERES` del frontend, rojo y `exit 1`.
- **Precio de ir sin dependencias:** el test solo puede importar módulos
  PUROS. Por eso dos datos se mudan a los ficheros de constantes (que ya son
  puros): `MAX_TRAMOS` (el backend lo tiene en `jornadas.service.js`, que
  pide `config/database` → mysql2) y los estados del mapa de flota (el
  frontend los tiene en `flota.js`, que importa `dateUtils.js` → date-fns).
  Los módulos originales los siguen exportando: nadie más cambia.
- **`isOperacional` del frontend se saca a una función pura** `esOperacional`
  en `frontend/src/utils/constants.js` (hoy está dentro de un `useCallback` de
  `AuthContext.jsx` y no se puede llamar sin montar React). El test la compara
  con el `isOperacional` del backend en las 128 combinaciones de los 7 roles.
- **Cobertura del frontend intacta:** el test vive fuera de `frontend/src`, así
  que vitest ni lo ejecuta ni mete ficheros del backend en el cómputo
  (`coverage.include` es `src/**`). `esOperacional` queda cubierta por los
  tests de `AuthContext` que ya existen (llaman a `isOperacional`).
- **Fuera del test, como pendientes** (viven en `asignaciones.controller.js`,
  que otra sesión está desmontando ahora; no se importa ni se toca):
  `finEventoPrevisto` y `rolEnAsignacion`. Tampoco se compara el
  comportamiento de `errorHorario` (front) con `leerHorario` (back): reciben
  formas distintas (días+horas locales vs instantes UTC) y `leerHorario` vive
  en un servicio con BD. Solo se compara su tope, `MAX_TRAMOS`.
- **Las diferencias que ya existen se documentan, no se arreglan.** Las del km
  quedan fijadas en el test como «diferencia conocida» (si cambian, rojo, y se
  revisa); las demás no se comparan, con el motivo en un comentario.
- **Texto de «Cobertura de evento»:** hoy hay tres textos para el mismo tipo
  (formulario «Cobertura de evento», filtro «Cobertura evento», badge
  `TIPO_LABELS` «Cobertura Evento»). Al sacar las `<option>` de `TIPO_LABELS`
  tiene que quedar uno: se cambia `TIPO_LABELS.cobertura_evento` a
  **«Cobertura de evento»** (el del formulario, el más correcto). Es el único
  cambio visible; ver Preguntas abiertas.
- **Versión: parche** (`npm version patch --no-git-tag-version` en
  `frontend/`): cambian textos y el código de dos pantallas, sin funcionalidad
  nueva.

## Ficheros

| Fichero | Acción | Qué |
|---|---|---|
| `scripts/espejos.test.mjs` | crear | El test (código completo en el paso 4) |
| `frontend/src/utils/constants.js` | modificar | + `ROLES_DE_CAMPO`, `ROLES_DE_MANDO`, `esOperacional`, `MAX_TRAMOS`, `FLOTA_ESTADOS`; `TIPO_LABELS.cobertura_evento` → `'Cobertura de evento'` |
| `frontend/src/utils/jornadas.js` | modificar | `MAX_TRAMOS` se importa de `constants.js` y se reexporta |
| `frontend/src/utils/flota.js` | modificar | `ESTADOS` = `FLOTA_ESTADOS` de `constants.js` |
| `frontend/src/context/AuthContext.jsx` | modificar | `isOperacional` llama a `esOperacional(user?.roles)` |
| `frontend/src/pages/trabajos/TrabajoForm.jsx` | modificar | `<option>` de tipo desde `TRABAJO_TIPOS`/`TIPO_LABELS` |
| `frontend/src/pages/trabajos/TrabajoList.jsx` | modificar | `<option>` del filtro de tipo desde `TRABAJO_TIPOS`/`TIPO_LABELS` |
| `backend/src/config/constants.js` | modificar | + `MAX_TRAMOS: 62` |
| `backend/src/services/jornadas.service.js` | modificar | `MAX_TRAMOS` sale de `config/constants` (se sigue exportando) |
| `backend/src/middleware/roles.middleware.js` | modificar | SOLO el comentario de `tieneRolDeCampo` (dónde está ahora el espejo) |
| `.github/workflows/deploy-backend.yml` | modificar | paso «Reglas espejo» en `comprobar` + `paths` |
| `.github/workflows/deploy-frontend.yml` | modificar | paso «Reglas espejo» en `build` + `paths` |
| `docs/MAPA_CODIGO.md` | modificar | §2.4, §3.4, §4 (línea de v49), §8, §9 (texto en el paso 8) |
| `frontend/package.json` + `frontend/package-lock.json` | modificar | versión, parche |

**NO tocar** (otras sesiones trabajando en ellos):
`backend/src/controllers/asignaciones.controller.js`, `vehicles.controller.js`,
`admin.controller.js`, `trabajos.controller.js`, `backend/src/utils/trabajos.js`,
la BD/migraciones, `frontend/src/pages/trabajos/TrabajoV25.jsx`. En
`TrabajoForm.jsx` y `TrabajoList.jsx`, solo las líneas indicadas.

## Pasos

Ordenados para que cada uno deje el proyecto compilando y los tests en verde.

### 1. Constantes nuevas en el backend

`backend/src/config/constants.js`: justo después de
`TRABAJO_SIN_CERRAR_MINUTOS: 30,` (línea 121) añadir:

```js
  // Tope de tramos de un horario por días (v39): dos meses con un tramo al
  // día, de sobra. Lo usa services/jornadas.service.js (leerHorario). Espejo
  // en frontend/src/utils/constants.js (scripts/espejos.test.mjs).
  MAX_TRAMOS: 62,
```

`backend/src/services/jornadas.service.js`, líneas 27-28 (hoy
`/** Tope de tramos por horario… */` + `const MAX_TRAMOS = 62;`) → sustituir
por:

```js
/** Tope de tramos por horario (config/constants.js). */
const { MAX_TRAMOS } = require('../config/constants');
```

El `module.exports` (línea ~286) sigue exportando `MAX_TRAMOS`: no tocarlo
(lo usa `backend/src/__tests__/unit/services/jornadas.service.test.js:78`).
Ningún test de jest mockea `config/constants` (comprobado).

`backend/src/middleware/roles.middleware.js`, comentario de
`tieneRolDeCampo` (líneas ~118-126): cambiar la frase final «Por eso un rol
de campo nuevo se añade también en `config/constants.js`, aquí y en el
`isOperacional` del frontend.» por «Por eso un rol de campo nuevo se añade
también en `config/constants.js`, aquí y en `ROLES_DE_CAMPO` de
`frontend/src/utils/constants.js` (lo vigila `scripts/espejos.test.mjs`).».
Solo el comentario; el código no cambia.

Hecho cuando: `cd backend && TZ=Europe/Madrid npm test` en verde.

### 2. Constantes nuevas en el frontend

`frontend/src/utils/constants.js`:

a) Después de `export const labelRol = …` (línea 26):

```js
// Roles que salen de servicio con la ambulancia y roles de mando. Espejo de
// tieneRolDeCampo / isOperacional de backend/src/middleware/roles.middleware.js
// (scripts/espejos.test.mjs los compara con todas las combinaciones de roles).
export const ROLES_DE_CAMPO = [ROLES.TECNICO, ROLES.ENFERMERO, ROLES.MEDICO, ROLES.TES_CONDUCTOR];
export const ROLES_DE_MANDO = [ROLES.SUPERADMIN, ROLES.ADMINISTRADOR, ROLES.GESTOR];

/**
 * ¿Personal de campo SIN mando? Los roles no son excluyentes: un
 * administrador o un gestor que además es técnico manda como gestión.
 */
export function esOperacional(roles) {
  const lista = roles || [];
  return lista.some(r => ROLES_DE_CAMPO.includes(r)) && !lista.some(r => ROLES_DE_MANDO.includes(r));
}
```

b) Después de `export const FIN_JORNADA_ANTICIPADO_MINUTOS = 30;` (línea 110):

```js
// Tope de tramos de un horario por días. Espejo de MAX_TRAMOS de
// backend/src/config/constants.js. Vive aquí, y no en utils/jornadas.js, para
// que scripts/espejos.test.mjs pueda leerlo sin date-fns.
export const MAX_TRAMOS = 62;
```

c) Al final del fichero:

```js
// Estados del mapa de flota: los calcula el backend (utils/flota.utils.js,
// ESTADOS) y utils/flota.js solo los pinta. Aquí por lo mismo que MAX_TRAMOS.
export const FLOTA_ESTADOS = {
  MOVIMIENTO:      'movimiento',
  PARADO_CONTACTO: 'parado_contacto',
  APAGADO:         'apagado',
  SIN_SENAL:       'sin_senal',
  SIN_GPS:         'sin_gps',
};
```

d) `TIPO_LABELS` (línea 153): `cobertura_evento: 'Cobertura Evento',` →
`cobertura_evento: 'Cobertura de evento',`. No cambiar el orden de las
claves: el test exige que coincida con `TRABAJO_TIPOS`.

**Regla para este fichero (ponerla también como comentario en la línea 1):**
`constants.js` no importa nada. Si algún día importa `dateUtils.js` o un
paquete, el test de espejos falla en el job del backend.

```js
// Sin imports a propósito: scripts/espejos.test.mjs lo carga con Node a pelo,
// también en la CI del backend, donde no hay frontend/node_modules.
```

Hecho cuando: `cd frontend && npm run build` compila.

### 3. Los módulos originales leen de las constantes

`frontend/src/utils/jornadas.js`:
- Línea 15: `import { INICIO_ANTICIPADO_MAX_MINUTOS, FIN_JORNADA_ANTICIPADO_MINUTOS } from './constants.js';`
  → `import { INICIO_ANTICIPADO_MAX_MINUTOS, FIN_JORNADA_ANTICIPADO_MINUTOS, MAX_TRAMOS } from './constants.js';`
- Líneas 22-23 (`/** Tope de tramos de un horario. Espejo de MAX_TRAMOS de backend jornadas.service. */`
  + `export const MAX_TRAMOS = 62;`) → sustituir por:
  ```js
  /** Tope de tramos de un horario (utils/constants.js, espejo del backend). */
  export { MAX_TRAMOS };
  ```

`frontend/src/utils/flota.js`:
- Línea 1, añadir debajo: `import { FLOTA_ESTADOS } from './constants.js';`
- Líneas 19-25 (el objeto `export const ESTADOS = { … };`) → sustituir por:
  ```js
  export const ESTADOS = FLOTA_ESTADOS;
  ```
  (el comentario de la línea 18 se queda). `frontend/src/__tests__/unit/utils/flota.test.js`
  importa `ESTADOS` de aquí y sigue valiendo.
- En la cabecera (líneas 13-15) añadir al «Espejo de…»: «Los estados viven en
  `utils/constants.js` (`FLOTA_ESTADOS`) y los compara `scripts/espejos.test.mjs`.»

`frontend/src/context/AuthContext.jsx`:
- Línea 3: `import { ROLES, PERMISSIONS } from '../utils/constants.js';`
  → `import { ROLES, PERMISSIONS, esOperacional } from '../utils/constants.js';`
- Líneas 117-127 (el comentario «Personal de campo **sin mando**…» y el
  `useCallback` de `isOperacional`) → sustituir por:
  ```js
  // Personal de campo **sin mando** (esOperacional, utils/constants.js): un
  // administrador o un gestor que además lleva `tecnico` manda como gestión,
  // igual que el `isOperacional` del backend (middleware/roles.middleware.js).
  const isOperacional = useCallback(() => esOperacional(user?.roles), [user]);
  ```
  Comprobar después que `ROLES` sigue usándose en el fichero (`isSuperAdmin`,
  `isAdmin`, `isGestor`); si eslint/el build avisara de import sin usar, quitarlo.

Hecho cuando:
`cd frontend && NODE_OPTIONS=--no-experimental-webstorage npx vitest run`
en verde (sobre todo `unit/context/AuthContext.test.jsx`,
`component/context/AuthContext.test.jsx`, `unit/utils/flota.test.js` y los de
`jornadas`).

### 4. El test de espejos

Crear `scripts/espejos.test.mjs` con exactamente este contenido:

```js
/**
 * scripts/espejos.test.mjs
 *
 * Reglas copiadas a mano entre backend (CommonJS) y frontend (ESM). Este test
 * importa LAS DOS copias y compara datos y comportamiento: si alguien cambia
 * una y no la otra, se pone en rojo y no se despliega ninguno de los dos lados
 * (corre en el job `comprobar` de deploy-backend.yml y en el `build` de
 * deploy-frontend.yml).
 *
 * Sin dependencias: `node --test scripts/espejos.test.mjs` desde la raíz del
 * repo, sin `npm ci`. Por eso solo importa módulos PUROS de los dos lados:
 *   - backend: nada que acabe pidiendo `config/database`, `logger.utils` ni un
 *     paquete de node_modules (en el job del frontend no hay backend/node_modules).
 *   - frontend: nada que importe `dateUtils.js` (date-fns) ni React (en el job
 *     del backend no hay frontend/node_modules).
 * Si una regla compartida vive en un módulo con dependencias, se saca su dato
 * a `config/constants.js` / `utils/constants.js` (como MAX_TRAMOS y
 * FLOTA_ESTADOS) o la función pura a un util sin dependencias.
 *
 * Fuera, a propósito (MAPA_CODIGO.md §8, «Una regla que comparten backend y
 * frontend»): `finEventoPrevisto` y `rolEnAsignacion` (el lado del backend vive
 * en asignaciones.controller.js, que pide BD) y el comportamiento de
 * errorHorario/leerHorario (formas de entrada distintas; solo se compara el tope).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const requireBack = createRequire(new URL('../backend/package.json', import.meta.url));
const front = (ruta) => import(new URL(`../frontend/src/${ruta}`, import.meta.url));

const bC   = requireBack('./src/config/constants.js');
const bKm  = requireBack('./src/utils/km.utils.js');
const bMot = requireBack('./src/utils/motivo.utils.js');
const bMap = requireBack('./src/utils/mapas.utils.js');
const bMat = requireBack('./src/utils/matricula.utils.js');
const bFlo = requireBack('./src/utils/flota.utils.js');
const bRol = requireBack('./src/middleware/roles.middleware.js');

const fC   = await front('utils/constants.js');
const fKm  = await front('utils/kmUtils.js');
const fMot = await front('utils/motivo.js');
const fMap = await front('utils/mapas.js');
const fMat = await front('utils/matricula.js');

const ordenado = (lista) => [...lista].sort();
const claves = (tipos) => tipos.map(t => t.key);

describe('constantes', () => {
  test('ROLES', () => assert.deepEqual(fC.ROLES, bC.ROLES));
  test('PERMISSIONS', () => assert.deepEqual(fC.PERMISSIONS, bC.PERMISSIONS));
  test('TRABAJO_ESTADOS', () => assert.deepEqual(fC.TRABAJO_ESTADOS, bC.TRABAJO_ESTADOS));
  test('TRABAJO_TIPOS', () => assert.deepEqual(fC.TRABAJO_TIPOS, bC.TRABAJO_TIPOS));

  test('cada tipo y cada estado de trabajo tiene su texto en pantalla', () => {
    // Mismo orden: TrabajoForm y el filtro de TrabajoList pintan las <option> en el de TRABAJO_TIPOS
    assert.deepEqual(Object.keys(fC.TIPO_LABELS), Object.values(bC.TRABAJO_TIPOS));
    assert.deepEqual(ordenado(Object.keys(fC.ESTADO_LABELS)), ordenado(Object.values(bC.TRABAJO_ESTADOS)));
    assert.deepEqual(ordenado(Object.keys(fC.ESTADO_COLORS)), ordenado(Object.values(bC.TRABAJO_ESTADOS)));
  });

  test('fotos: tipos y orden de inicio, fin y general', () => {
    assert.deepEqual(claves(fC.IMAGEN_TIPOS_INICIO), bC.IMAGEN_TIPOS_INICIO);
    assert.deepEqual(claves(fC.IMAGEN_TIPOS_FIN), bC.IMAGEN_TIPOS_FIN);
    assert.deepEqual(claves(fC.IMAGEN_TIPOS_GENERAL), bC.IMAGEN_TIPOS_GENERAL);
    // Todo tipo del ENUM (incluido el histórico 'niveles_liquidos') tiene nombre en pantalla
    assert.deepEqual(ordenado(Object.keys(fC.IMAGEN_TIPO_BY_KEY)), ordenado(bC.IMAGEN_TIPOS));
  });

  test('minutos y umbrales', () => {
    assert.equal(fC.INICIO_ANTICIPADO_MAX_MINUTOS, bC.INICIO_ANTICIPADO_MAX_MINUTOS);
    // Mismo número, distinto nombre: el backend usa INICIO_TARDIO_MINUTOS en finalizarJornada
    assert.equal(fC.FIN_JORNADA_ANTICIPADO_MINUTOS, bC.INICIO_TARDIO_MINUTOS);
    assert.equal(fC.MANTENIMIENTO_INTERVALO_KM, bC.MANTENIMIENTO_INTERVALO_KM);
    assert.equal(fC.MANTENIMIENTO_AVISO_KM, bC.MANTENIMIENTO_AVISO_KM);
    assert.equal(fC.MAX_TRAMOS, bC.MAX_TRAMOS);
  });

  test('chat', () => {
    // El orden no significa nada (solo se usa con includes): se compara como conjunto.
    // Hoy backend ['administrador','superadmin','gestor'] y frontend [..., 'gestor', 'superadmin'].
    assert.deepEqual(ordenado(fC.ROLES_ADMINISTRACION_CHAT), ordenado(bC.ROLES_ADMINISTRACION_CHAT));
    assert.equal(fC.CHAT_TEXTO_MAX, bC.CHAT_TEXTO_MAX);
    assert.equal(fC.CHAT_PAGINA, bC.CHAT_PAGINA);
    assert.equal(fC.CHAT_ARCHIVO_DIAS, bC.CHAT_ARCHIVO_DIAS);
  });

  test('estados del mapa de flota', () => assert.deepEqual(fC.FLOTA_ESTADOS, bFlo.ESTADOS));
});

describe('roles: personal de campo sin mando', () => {
  test('esOperacional (front) = isOperacional (back) para TODAS las combinaciones de roles', () => {
    const todos = Object.values(bC.ROLES);
    for (let mascara = 0; mascara < 2 ** todos.length; mascara++) {
      const roles = todos.filter((_, i) => mascara & (1 << i));
      assert.equal(fC.esOperacional(roles), bRol.isOperacional({ roles }), `roles: ${roles.join(',') || '(ninguno)'}`);
    }
    assert.equal(fC.esOperacional(undefined), bRol.isOperacional({}));
    assert.equal(fC.esOperacional(['rol_inventado']), bRol.isOperacional({ roles: ['rol_inventado'] }));
  });

  test('ROLES_DE_CAMPO son los que reconoce tieneRolDeCampo', () => {
    for (const rol of Object.values(bC.ROLES)) {
      assert.equal(fC.ROLES_DE_CAMPO.includes(rol), bRol.tieneRolDeCampo({ roles: [rol] }), rol);
    }
  });
});

describe('km: lo que el frontend manda y el backend acepta', () => {
  // Lo que hace el backend con un km que llega en el body:
  // customSanitizer(limpiarMilesKm).isInt({ min: 0 }). La regex es la de
  // validator.isInt con sus opciones por defecto (allow_leading_zeroes): no se
  // importa validator para no depender de backend/node_modules.
  const aceptaBackend = (valor) => {
    const limpio = bKm.limpiarMilesKm(valor);
    return /^[-+]?[0-9]+$/.test(String(limpio)) && Number(limpio) >= 0 ? Number(limpio) : null;
  };

  const IGUALES = ['45.000', '1.234.567', '45000', ' 45.000 ', '0', '007', '+5',
    '4.5', '45.5', '1.000.00', '12,5', 'abc', '', '-3', 45000, -3, 4.5];
  for (const valor of IGUALES) {
    test(`${JSON.stringify(valor)}`, () => assert.equal(fKm.parseKm(valor), aceptaBackend(valor)));
  }

  // DIFERENCIAS QUE YA EXISTEN (docs/planes/espejos-front-back.md): el frontend
  // convierte con Number() y acepta lo que el backend rechazaría si le llegara
  // el texto. Como el frontend manda el NÚMERO, el backend lo guarda. Pendiente
  // de decisión del usuario; mientras, el test las fija para que no crezcan.
  const DIFERENCIAS = [
    ['   ', 0], ['5.0', 5], ['1e3', 1000], ['0x1A', 26],
  ];
  for (const [valor, front] of DIFERENCIAS) {
    test(`diferencia conocida ${JSON.stringify(valor)}`, () => {
      assert.equal(fKm.parseKm(valor), front);
      assert.equal(aceptaBackend(valor), null);
    });
  }
});

describe('motivo de fin anticipado', () => {
  test('mismo mínimo', () => assert.equal(fMot.MOTIVO_MIN_CARACTERES, bMot.MOTIVO_MIN_CARACTERES));
  const CASOS = [undefined, null, 42, '', '    ', 'hola', 'aaaaa', 'a a a a a', 'aaaaA', '11111',
    '  ab  ', 'abcde', 'ÁáÁáÁ', 'ñññññ', 'Se puso enfermo el paciente', 'ab ab'];
  for (const motivo of CASOS) {
    test(`${JSON.stringify(motivo)}`, () => assert.equal(fMot.errorMotivo(motivo), bMot.errorMotivo(motivo)));
  }
});

describe('enlace de Google Maps', () => {
  test('mismo largo máximo', () => assert.equal(fMap.MAX_ENLACE_MAPS, bMap.MAX_ENLACE_MAPS));
  const CASOS = [
    'https://maps.app.goo.gl/abc123', 'https://goo.gl/maps/abc', 'https://goo.gl/otra',
    'https://www.google.com/maps/place/Retiro', 'https://google.es/maps', 'https://google.es/mapsx',
    'https://www.google.com/search?q=maps', 'https://maps.google.com/?q=40,-3', 'https://maps.google.es',
    'http://maps.google.com/', 'https://usuario:clave@maps.google.com/', 'https://maps.google.com:8443/',
    'https://maps.google.com.evil.com/', 'https://evil.com/maps', 'javascript:alert(1)', 'no es un enlace',
    '  https://maps.app.goo.gl/abc  ', '', null, 123, `https://maps.google.com/${'x'.repeat(500)}`,
    'HTTPS://MAPS.GOOGLE.COM/',
  ];
  for (const url of CASOS) {
    test(`${JSON.stringify(url).slice(0, 60)}`, () => assert.equal(fMap.esEnlaceGoogleMaps(url), bMap.esEnlaceGoogleMaps(url)));
  }
});

describe('matrícula', () => {
  const CASOS = ['1234BCD', '1234 bcd', '1234-BCD', '1234.bcd', '1234_BCD', '1234AEI', '1234ABC',
    'M1234AB', 'M-1234-AB', 'MA1234', 'M1234', 'ABC1234', '123BCD', '12345BCD', '', '   ',
    null, undefined, 1234, 'UVI-1', 'Ambulancia 1234BCD'];
  for (const valor of CASOS) {
    test(`${JSON.stringify(valor)}`, () => {
      assert.equal(fMat.normalizarMatricula(valor), bMat.normalizarMatricula(valor));
      assert.equal(fMat.esMatricula(valor), bMat.esMatricula(valor));
    });
  }
  // MENSAJE_FORMATO no se compara: cada lado lo escribe para su sitio
  // («va en el campo de arriba» en el formulario, «en el campo Nombre» en la API).
  // extraerMatricula y estaCruzado son solo del backend (lo dice matricula.utils.js).
});
```

Notas:
- Funciona con Node 22 (CI) y 26 (local): `node:test`, `describe`, top-level
  `await` en `.mjs` y `createRequire` existen desde Node 18. No necesita
  `NODE_OPTIONS=--no-experimental-webstorage` (eso es de vitest + jsdom).
- `frontend/package.json` tiene `"type": "module"` (los `.js` del frontend se
  cargan como ESM) y `backend/package.json` no lo tiene (CJS). Si alguien
  cambiara eso, el test lo diría al cargar.
- No añadir este fichero a ningún `include` de vitest ni a `roots` de jest.

Hecho cuando: desde la raíz del worktree,
`node --test scripts/espejos.test.mjs` → `ℹ fail 0` (93 tests).

### 5. Las `<option>` de tipo de trabajo, desde las constantes

`frontend/src/pages/trabajos/TrabajoForm.jsx`:
- Añadir import (junto a los de `utils`, p. ej. tras la línea 16):
  `import { TRABAJO_TIPOS, TIPO_LABELS } from '../../utils/constants.js';`
- Líneas 239-243 (las cinco `<option value="traslado">…<option value="otro">`)
  → sustituir por:
  ```jsx
              {Object.values(TRABAJO_TIPOS).map(tipo => (
                <option key={tipo} value={tipo}>{TIPO_LABELS[tipo]}</option>
              ))}
  ```

`frontend/src/pages/trabajos/TrabajoList.jsx`:
- Añadir import tras la línea 12:
  `import { TRABAJO_TIPOS, TIPO_LABELS } from '../../utils/constants.js';`
- Líneas 163-167 (las cinco `<option>` de tipo; **la de «Todos los tipos»,
  línea 162, se queda escrita a mano**) → sustituir por el mismo `map` de
  arriba.
- El `<select>` de estados (líneas 152-160) **no se toca** en esta tarea.

Resultado en pantalla (orden igual que hoy: Traslado, Cobertura de evento,
Botiquín, Logística nave, Otro):

| Sitio | Antes | Después |
|---|---|---|
| Formulario de trabajo | Cobertura de evento | Cobertura de evento (igual) |
| Filtro del listado | Cobertura evento | **Cobertura de evento** |
| Badge de tipo (`TipoBadge`: listado, ficha) | Cobertura Evento | **Cobertura de evento** |
| Resto de tipos | igual | igual |

Ningún test busca «Cobertura evento» ni «Cobertura Evento» (comprobado);
`TrabajoList.test.jsx:182` selecciona por valor (`'traslado'`) y sigue valiendo.

Hecho cuando: `NODE_OPTIONS=--no-experimental-webstorage npx vitest run`
en verde y `npm run build` compila.

### 6. CI: el test en los dos workflows

`.github/workflows/deploy-backend.yml`:
- En `on.push.paths` añadir `- 'scripts/espejos.test.mjs'` (junto a
  `'scripts/dependencias-obsoletas.mjs'`).
- En el job `comprobar`, justo después del paso `Tests` (el que acaba en
  `run: npm test`), añadir:
  ```yaml
      # Reglas copiadas a mano entre backend y frontend (MAPA_CODIGO.md §8,
      # «Una regla que comparten backend y frontend»). Sin npm ci: solo Node.
      # Aquí para que un cambio SOLO del backend no se despliegue descuadrado.
      - name: Reglas espejo frontend ↔ backend
        run: node --test scripts/espejos.test.mjs
  ```

`.github/workflows/deploy-frontend.yml`:
- En `on.push.paths` añadir `- 'scripts/espejos.test.mjs'`.
- En el job `build`, justo después del paso `Tests` (`run: npm test`, línea ~93):
  ```yaml
      # Las mismas reglas espejo que en deploy-backend.yml: un cambio SOLO del
      # frontend no se publica descuadrado del backend.
      - name: Reglas espejo frontend ↔ backend
        run: node --test scripts/espejos.test.mjs
  ```

No hay que cambiar el resto de `paths`: un cambio en `backend/**` ya dispara
el workflow del backend (que ahora corre el test) y uno en `frontend/**`, el
del frontend. Los dos jobs hacen `actions/checkout@v4` completo (no sparse),
así que ven `scripts/`, `backend/` y `frontend/`.

Hecho cuando: los YAML son válidos (indentación de 6 espacios en `- name:`,
igual que los pasos vecinos). Tras el push a develop, los dos workflows
muestran el paso «Reglas espejo» en verde.

### 7. Comprobación a propósito (no se commitea nada de esto)

Se tocan dos ficheros que esta tarea NO modifica, uno de cada lado, para
poder deshacer con `git checkout --` sin perder trabajo:

1. Frontend: en `frontend/src/utils/motivo.js` cambiar
   `MOTIVO_MIN_CARACTERES = 5` por `= 6`.
2. Backend: en `backend/src/utils/matricula.utils.js` cambiar `RE_ANTIGUA`
   a `/^[A-Z]{1,3}[0-9]{4}[A-Z]{0,2}$/`.
3. `node --test scripts/espejos.test.mjs; echo "exit=$?"` → tiene que salir
   `✖ mismo mínimo` y varios ✖ en «motivo de fin anticipado», un ✖ en
   `"ABC1234"` de «matrícula», y `exit=1`.
4. Deshacer: `git checkout -- frontend/src/utils/motivo.js backend/src/utils/matricula.utils.js`.
5. `node --test scripts/espejos.test.mjs` → `ℹ fail 0`, y `git status` ya no
   lista esos dos ficheros.

### 8. Documentación (mismo commit)

`docs/MAPA_CODIGO.md`:

**§2.4**, fila `config/constants.js` (línea 196): sustituir el final
«**Espejo de** `frontend/src/utils/constants.js`» por:

> …, `MAX_TRAMOS` (tope del horario por días). **Espejo de**
> `frontend/src/utils/constants.js`, y la copia la vigila
> `scripts/espejos.test.mjs` (§8 «Una regla que comparten backend y
> frontend»). Tiene que seguir siendo **puro** (sin `require` de BD, logger ni
> paquetes): el test lo carga sin `npm ci`.

Misma §2.4, fila de `utils/jwt.utils.js · …` (línea 201): tras «espejo de
`frontend/src/utils/mapas.js`; §6.2 «Ubicación en Google Maps»)» añadir:
«. Los espejos de esta fila (km, motivo, Maps, matrícula) los compara
`scripts/espejos.test.mjs`». Y en `services/jornadas.service.js` (línea 205)
añadir: «`MAX_TRAMOS` sale de `config/constants.js` desde 2026-12 (para que el
test de espejos lo lea sin BD) y se sigue exportando de aquí».

**§3.4**, fila `utils/constants.js` (línea 1689): sustituir
«**Espejo de** `backend/src/config/constants.js`» por:

> … También `ROLES_DE_CAMPO`/`ROLES_DE_MANDO` + `esOperacional(roles)` (lo
> llama `isOperacional` de `AuthContext`), `MAX_TRAMOS` (lo reexporta
> `utils/jornadas.js`) y `FLOTA_ESTADOS` (lo reexporta `utils/flota.js` como
> `ESTADOS`). **Espejo de** `backend/src/config/constants.js` (y de
> `roles.middleware`/`flota.utils`), vigilado por `scripts/espejos.test.mjs`.
> **Sin imports**: el test lo carga con Node a pelo en la CI del backend, sin
> `frontend/node_modules`. `TIPO_LABELS` es la única fuente del texto de cada
> tipo de trabajo: las `<option>` de `TrabajoForm` y del filtro de
> `TrabajoList` salen de `TRABAJO_TIPOS` + `TIPO_LABELS`, en ese orden.

**§4**, línea 2048, dentro de «tipos `botiquin` y `logistica_nave` de
`trabajos.tipo` (v49: …)»: sustituir «`TRABAJO_TIPOS`/`TIPO_LABELS` en
`frontend/src/utils/constants.js` y las `<option>` de `TrabajoForm.jsx` y del
filtro de `TrabajoList.jsx`, que están escritas a mano)» por
«`TRABAJO_TIPOS`/`TIPO_LABELS` en `frontend/src/utils/constants.js`; las
`<option>` salen solas de ahí desde 2026-12, §8 «Un tipo de trabajo nuevo»)».

**§8**, añadir dos filas nuevas (p. ej. después de «Un tipo de foto
obligatoria»):

```markdown
| Una regla que comparten backend y frontend (una constante, un umbral, una validación copiada) | Las dos copias: backend `config/constants.js` (o su `utils/*.utils.js`) **y** frontend `utils/constants.js` (o su `utils/*.js`) → **un caso en `scripts/espejos.test.mjs`** que importe las dos y las compare (datos con `deepEqual`; funciones con una batería de casos). Se corre con `node --test scripts/espejos.test.mjs` desde la raíz y en CI en los dos workflows (job `comprobar` del backend y `build` del frontend): si una copia se mueve sola, no se despliega ninguno de los dos. **Trampa:** el test va sin `npm ci`, así que solo puede importar módulos puros. En el backend, nada que acabe en `config/database`, `logger.utils` o un paquete (los controladores y casi todos los servicios quedan fuera); en el frontend, nada que importe `dateUtils.js` (date-fns) o React. Si la regla vive ahí, su dato se lleva a los `constants.js` y el módulo lo reexporta (como `MAX_TRAMOS` y `FLOTA_ESTADOS`), o la función pura a un util sin dependencias. Una diferencia que se quiera mantener se escribe en el test como «diferencia conocida», con el porqué. **Fuera del test hoy:** `finEventoPrevisto` y `rolEnAsignacion` (el lado backend está en `asignaciones.controller`), y el comportamiento de `errorHorario` frente a `leerHorario` (solo se compara `MAX_TRAMOS`) |
| Un tipo de trabajo nuevo | Migración del ENUM `trabajos.tipo` (como v49, §4) → `TRABAJO_TIPOS` en backend `config/constants.js` (lo valida `trabajos.routes.js`) **y** `TRABAJO_TIPOS` + `TIPO_LABELS` en frontend `utils/constants.js`, en el mismo orden (es el de las `<option>`). Las `<option>` de `TrabajoForm` y del filtro de `TrabajoList` salen solas. Decidir si lleva revisión de material (`TIPOS_TRABAJO_SIN_REVISION_MATERIAL`, solo backend). Si falta un lado o un texto, `scripts/espejos.test.mjs` se pone en rojo |
```

Y en las filas existentes que hablan de espejos, añadir al final «(lo vigila
`scripts/espejos.test.mjs`)»: «Un tipo de foto obligatoria», «El chat (estados,
quién es Administración, borrado)», «El mantenimiento por km…», «Qué vale
como motivo de fin anticipado», «Cuánto antes se puede pulsar «Inicio de la
asignación»». En «Un rol nuevo **de campo**» sustituir
«`isOperacional` (`AuthContext.jsx`)» por «`ROLES_DE_CAMPO` de
`frontend/utils/constants.js` (lo usa `esOperacional`, que llama
`isOperacional` de `AuthContext.jsx`; lo vigila `scripts/espejos.test.mjs`)».

**§9**, párrafo de workflows (líneas ~3833-3842): tras
«`scripts/dependencias-obsoletas.mjs`» del job `comprobar` añadir «+
`scripts/espejos.test.mjs` (§8)», y en el `build` del frontend «tests + los
mismos dos controles» → «tests + `scripts/espejos.test.mjs` + los mismos dos
controles».

### 9. Versión y verificación final

```bash
cd frontend && npm version patch --no-git-tag-version   # 10.0.1 → 10.0.2 (o la que toque si otra sesión ya subió)
```

Verificación completa (todo en verde):

```bash
# raíz del worktree
node --test scripts/espejos.test.mjs
# backend
cd backend && TZ=Europe/Madrid npm test
# frontend
cd frontend && NODE_OPTIONS=--no-experimental-webstorage npx vitest run --coverage   # umbrales 85/75 sin bajar
cd frontend && npm run build
```

Si el worktree no tiene `node_modules` (este no los tiene), instalarlos con
`npm ci` en `backend/` y `frontend/` antes de los tests de cada lado; el test
de espejos no los necesita.

Commit (stagear por nombre, nunca `git add -A`):
`scripts/espejos.test.mjs`, los ficheros de la tabla, `docs/MAPA_CODIGO.md`,
`frontend/package.json`, `frontend/package-lock.json` y este plan. Mensaje
del estilo `fix(espejos): test que compara las reglas copiadas entre backend y
frontend; tipos de trabajo desde TIPO_LABELS (v10.0.2)`.

## Diferencias que ya existen hoy

Ninguna se arregla en esta tarea. Columna «Test»: cómo la trata
`scripts/espejos.test.mjs`.

| # | Dónde | Diferencia | ¿Bug? | Test |
|---|---|---|---|---|
| 1 | `frontend/src/utils/kmUtils.js:18` (`parseKm`, `Number(limpio)`) ↔ `backend/src/utils/km.utils.js:15` + `isInt({min:0})` de las rutas | El frontend acepta `"5.0"` → 5, `"1e3"` → 1000, `"0x1A"` → 26; el backend rechazaría ese texto. Como el frontend manda el número ya convertido, **se guarda** (teclear «1e3» en km guarda 1000) | Parece bug menor (raro de teclear; el input admite texto) | Fijada como «diferencia conocida» |
| 2 | `frontend/src/utils/kmUtils.js:14-18` (`parseKm('   ')`) | Solo espacios → **0** en vez de `null` («sin lectura»): `String('   ').trim()` es `''` y `Number('')` es 0. El guard de vacío solo mira `''` sin recortar | Parece bug (un km en blanco con espacios cuenta como lectura 0) | Fijada como «diferencia conocida» |
| 3 | `frontend/src/utils/constants.js:30` ↔ `backend/src/config/constants.js:177` | `ROLES_ADMINISTRACION_CHAT` en distinto orden | No: solo se usa con `includes` | Se compara como conjunto |
| 4 | `frontend/src/utils/matricula.js:27` ↔ `backend/src/utils/matricula.utils.js:83` | `MENSAJE_FORMATO` con texto distinto («campo de arriba» / «campo Nombre») | No: cada uno habla de su sitio | No se compara (comentario) |
| 5 | `frontend/src/utils/constants.js:110` ↔ `backend/src/config/constants.js:114` | `FIN_JORNADA_ANTICIPADO_MINUTOS` (front) es el espejo de `INICIO_TARDIO_MINUTOS` (back, `finalizarJornada` en `asignaciones.controller.js:1822`): mismo número, nombre distinto. Si administración cambia el umbral del informe, cambia también el de la jornada | Intencionado, pero acoplado sin que el nombre lo diga | Se compara (comentario) |
| 6 | `TrabajoForm.jsx:240` / `TrabajoList.jsx:164` / `constants.js:153` | Tres textos para `cobertura_evento`: «Cobertura de evento», «Cobertura evento», «Cobertura Evento» | Incoherencia visible | **Se arregla** al sacar las `<option>` (paso 5) |
| 7 | `TrabajoList.jsx:159` ↔ `constants.js:148` (`ESTADO_LABELS`) | Filtro de estado «Fin. anticipado» vs badge «Fin. Anticipado»; el `<select>` de estados también está escrito a mano | Incoherencia menor, fuera de alcance | No (es solo frontend) |
| 8 | `frontend/src/pages/trabajos/TrabajoV25.jsx:66,87,437,451` | Usa `TIPO_LABELS[img.tipo_imagen]` (tipos de TRABAJO) para nombrar FOTOS: sale la clave en crudo («lateral_izquierdo»). Debería ser `IMAGEN_TIPO_LABELS` | Bug, pero el v25 lo está retirando otra sesión | No |
| 9 | `frontend/src/utils/miembrosAsignacion.js:87` ↔ `backend/src/controllers/asignaciones.controller.js:426` (`rolEnAsignacion`) | El frontend devuelve `null` si falta `asig` o `userId`; el backend lanzaría con `asig` nulo y, con `userId` nulo, una fila sin responsables y `user_id` nulo daría `'responsable'` | Intencionado (defensivo en pantalla); el caso del backend es teórico (siempre hay usuario autenticado) | **Pendiente**: el backend vive en el controlador (otra sesión) |
| 10 | `frontend/src/utils/trabajos.js:156` ↔ `asignaciones.controller.js:216` (`finEventoPrevisto`) | Misma regla (`trabajo.evento_fin` o `fecha_fin`); el backend devuelve `Date` (`instanteUtc`), el frontend la cadena tal cual | Intencionado (cada uno la usa en su tipo) | **Pendiente**: igual que 9 |
| 11 | `frontend/src/utils/jornadas.js:123` (`errorHorario`) ↔ `backend/src/services/jornadas.service.js:44` (`leerHorario`) | Entradas distintas (días + «HH:mm» vs instantes UTC). El front no mira «> 24 h» (por construcción un tramo no llega) pero sí «día sin tramos»; el back mira `fin <= inicio`, el front `desde === hasta` (si `hasta < desde`, cruza medianoche) | Intencionado | Solo `MAX_TRAMOS` |
| 12 | `REVISION_MATERIAL_NOTA_MAX` (`backend/src/config/constants.js:96`) ↔ `maxLength={2000}` en `frontend/src/components/asignaciones/RevisionMaterial.jsx:95` | Espejo no declarado: el número está a pelo en el componente | No es bug hoy (coinciden) | No (se puede sumar después: llevar la constante a `constants.js` del front) |
| 13 | Estados de asignación | El backend no tiene constante (literales en validadores de `asignaciones.routes.js:103`, …); el frontend sí (`ASIGNACION_ESTADO_*`, y otra lista a mano en `AsignacionList.jsx:20`) | No es un espejo comparable | No |

Sin diferencias (comparados y idénticos): `ROLES`, `PERMISSIONS`,
`TRABAJO_ESTADOS`, `TRABAJO_TIPOS`, fotos de inicio/fin/general (claves y
orden) y el ENUM completo, `INICIO_ANTICIPADO_MAX_MINUTOS`, mantenimiento por
km, `CHAT_TEXTO_MAX`/`CHAT_PAGINA`/`CHAT_ARCHIVO_DIAS`, `MAX_TRAMOS`, estados
de flota, `isOperacional` (128 combinaciones), `errorMotivo`,
`esEnlaceGoogleMaps`, `normalizarMatricula`/`esMatricula`.

## Modelo de datos / migraciones

No aplica. (El ENUM de `trabajos.tipo` no se compara en el test: vive en
`backend/src/config/migrations.js`, que pide BD. Queda dicho en la fila
«Un tipo de trabajo nuevo» del §8.)

## Trampas

- **Imports que rompen el test en CI y no en local.** En local hay los dos
  `node_modules`, así que un `import … from './dateUtils.js'` en
  `frontend/src/utils/constants.js` (o un `require('../config/database')` en
  `km.utils.js`) pasaría en tu máquina y fallaría solo en el job del otro
  lado con «Cannot find package 'date-fns'». Para probarlo como en CI, en un
  worktree sin `node_modules` (este) el test ya corre igual. Por eso las
  cabeceras y el mapa lo dicen.
- **Gatea el deploy de verdad:** el paso va en `comprobar` (backend) y en
  `build` (frontend), de los que dependen `desplegar` y `publicar`. No ponerlo
  en otro job ni con `continue-on-error`.
- **Otras sesiones en paralelo.** Una saca reglas de
  `asignaciones.controller.js` (y quizá algo de `jornadas.service.js`); si al
  rebasar hay conflicto en las líneas 26-28 de `jornadas.service.js`, quedarse
  con su versión y volver a poner el `require` de `MAX_TRAMOS`. La otra retira
  el v25: si borra `TrabajoV25.jsx`, la diferencia 8 desaparece sola.
  `TrabajoForm.jsx`/`TrabajoList.jsx` también pueden tocarlos ellos: el cambio
  aquí son 2 bloques de `<option>` + 1 import en cada uno, para que el
  conflicto, si lo hay, sea trivial.
- **`git checkout --` en la comprobación a propósito** solo sobre ficheros que
  esta tarea no modifica (paso 7), o se pierde el trabajo hecho.
- **Versión:** si otra sesión ya ha subido `frontend/package.json` cuando
  hagas el commit, `npm version patch` sobre lo que haya; no fijar 10.0.2 a mano.
- `node --test` sin argumentos buscaría `**/*.test.*` por todo el repo
  (incluidos los de jest/vitest): **pasar siempre la ruta del fichero**.

## Cómo probarlo

- Test nuevo: `node --test scripts/espejos.test.mjs` (93 casos, ~0,3 s).
- Comprobación a propósito: paso 7 (rojo con `exit=1`, deshacer, verde).
- Suites existentes: backend `TZ=Europe/Madrid npm test`; frontend
  `NODE_OPTIONS=--no-experimental-webstorage npx vitest run --coverage`
  (umbrales 85/75 sin bajar) y `npm run build`.
- Manual (`/local`, usuario admin del seed): `/trabajos` → el filtro de tipo
  enseña «Todos los tipos, Traslado, Cobertura de evento, Botiquín, Logística
  nave, Otro»; «Nuevo trabajo» → el select «Tipo» igual, y el badge de un
  trabajo de cobertura dice «Cobertura de evento». Con un técnico del seed, la
  pantalla de inicio sigue siendo la de operativo (isOperacional sin cambios).
- CI: tras el push a `develop`, en los dos workflows el paso «Reglas espejo
  frontend ↔ backend» en verde.

`docs/planes/` **no** está en `.gitignore` (solo `docs/PLAN_*.md`): este plan
se commitea si se stagea. El repo es público; el plan no lleva secretos ni
datos de PRO.

## Preguntas abiertas

1. **Texto de «Cobertura de evento».** El plan unifica los tres textos en
   «Cobertura de evento» (cambia el filtro del listado y el badge). Si se
   prefiere otro («Cobertura evento»), cambiar solo el valor de
   `TIPO_LABELS.cobertura_evento` en el paso 2d; el resto del plan no cambia.
2. **Diferencias 1 y 2 del km** (`"1e3"` → 1000, solo espacios → 0): ¿se
   arreglan en `parseKm` (que acepte solo dígitos y miles con punto, y que
   `'   '` sea `null`)? Es un `fix` aparte; al hacerlo, mover esos casos de
   `DIFERENCIAS` a `IGUALES` en el test.
3. **Diferencia 5** (`FIN_JORNADA_ANTICIPADO_MINUTOS` = `INICIO_TARDIO_MINUTOS`):
   ¿debe el fin de jornada anticipado tener su propia constante en el backend,
   para que cambiar el umbral del informe no lo arrastre?
4. **Pendientes 9 y 10** (`rolEnAsignacion`, `finEventoPrevisto`): cuando la
   otra sesión los saque de `asignaciones.controller.js` a un servicio o util
   puro, añadirlos al test (si el módulo nuevo no pide BD).
