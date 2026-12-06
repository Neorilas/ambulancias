/**
 * middleware/versionApp.middleware.js
 * Contrato de versión entre la app (PWA) y la API.
 *
 * Por qué: front y back se despliegan por separado y una PWA abierta en un
 * móvil puede seguir hablando con un backend nuevo durante días. Por eso el
 * backend acepta formatos viejos (`user_id` suelto en `leerMiembros`,
 * `coordinador_user_id` en `leerCoordinadores`…) sin saber cuándo puede
 * quitarlos. Con esto, la app manda su versión en `X-App-Version` y el
 * backend puede exigir una mínima: subiendo `APP_VERSION_MINIMA` en el `.env`
 * del servidor, toda app por debajo recibe un 426 `APP_DESACTUALIZADA`, que
 * la app convierte en «Hay una versión nueva, recarga» (sin cerrar sesión).
 *
 * Reglas:
 * - `APP_VERSION_MINIMA` vacía (el valor por defecto) → no se exige nada.
 * - Con mínima puesta, sin cabecera o con una versión que no se entiende →
 *   se trata como «muy vieja» (426): las apps de antes de este cambio no la
 *   mandan, y son justo las que hay que echar. Sin mínima puesta, pasan.
 * - Exentas: lo que tiene que funcionar también en una app vieja para que no
 *   se pierda nada ni se quede atascada (`EXENTAS`). La actualización en sí
 *   no pasa por la API: el service worker se baja del hosting del frontend.
 */

'use strict';

const CABECERA = 'x-app-version';
const CODIGO = 'APP_DESACTUALIZADA';

// Rutas relativas al prefijo /api/v1 (el middleware va montado en el router).
// /health no está: vive en server.js, fuera del router, y nunca pasa por aquí.
const EXENTAS = [
  '/csp-report',      // la manda el navegador, sin cabeceras nuestras
  '/errores-cliente', // los errores de una app vieja también interesan
  '/auth/logout',     // poder cerrar sesión siempre
];

/** '9.2.0' → [9, 2, 0]; 'v9.2' → [9, 2, 0]; lo que no se entiende → null. */
function parsearVersion(texto) {
  if (typeof texto !== 'string') return null;
  const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?\s*$/.exec(texto);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}

/** <0 si a < b, 0 si iguales, >0 si a > b (arrays de parsearVersion). */
function compararVersiones(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** true si la versión que manda la app no llega a la mínima. */
function esAnterior(versionApp, minima) {
  const min = parsearVersion(minima);
  if (!min) return false; // mínima vacía o mal escrita → no se exige nada
  const v = parsearVersion(versionApp);
  if (!v) return true;    // sin cabecera o ilegible → «muy vieja»
  return compararVersiones(v, min) < 0;
}

function esExenta(ruta) {
  return EXENTAS.some((e) => ruta === e || ruta.startsWith(`${e}/`));
}

/**
 * Se lee `process.env` en cada petición (no al cargar el módulo) para que los
 * tests puedan cambiarla; en producción cambia con un reinicio del contenedor.
 */
function exigirVersionMinima(req, res, next) {
  const minima = (process.env.APP_VERSION_MINIMA || '').trim();
  if (!minima || req.method === 'OPTIONS' || esExenta(req.path)) return next();

  const versionApp = req.get(CABECERA);
  if (!esAnterior(versionApp, minima)) return next();

  return res.status(426).json({
    success: false,
    code: CODIGO,
    message: 'Hay una versión nueva de la app. Recarga para seguir.',
    version_minima: minima,
  });
}

/** Token de morgan: la versión de la app, o «-» si no la manda. */
function tokenVersionApp(req) {
  const v = req.headers?.[CABECERA];
  return typeof v === 'string' && v ? v.slice(0, 20) : '-';
}

module.exports = {
  exigirVersionMinima,
  tokenVersionApp,
  parsearVersion,
  compararVersiones,
  esAnterior,
  esExenta,
  EXENTAS,
  CODIGO_APP_DESACTUALIZADA: CODIGO,
};
