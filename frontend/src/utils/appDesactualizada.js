/**
 * utils/appDesactualizada.js
 * La reacción de la app al 426 `APP_DESACTUALIZADA` del backend.
 *
 * La app manda su versión en `X-App-Version` (services/api.js) y el backend,
 * si tiene `APP_VERSION_MINIMA` puesta y esta app no llega, contesta 426
 * (backend/src/middleware/versionApp.middleware.js). Entonces:
 * - se pide ya al service worker que busque la versión nueva: si la hay, se
 *   instala sola (`skipWaiting`) y `SWUpdater` recarga sin preguntar, como
 *   en cualquier actualización;
 * - y se avisa a `AvisoAppDesactualizada`, que enseña «Hay una versión nueva»
 *   con un botón de recargar, por si lo anterior no basta.
 * La sesión no se toca: tras recargar, la versión nueva sigue con el mismo
 * token.
 */

export const CODIGO_APP_DESACTUALIZADA = 'APP_DESACTUALIZADA';
export const EVENTO_APP_DESACTUALIZADA = 'app-desactualizada';

let desactualizada = false;

/**
 * true si el error de axios es el 426 del contrato de versión. Basta el 426:
 * el backend no lo usa para nada más, y en las descargas (`responseType:
 * 'blob'`, facturas y exportaciones) el cuerpo llega como Blob y no se puede
 * leer `code`.
 */
export function esAppDesactualizada(error) {
  return error?.response?.status === 426;
}

/** Si ya ha llegado algún 426 en esta carga de la página. */
export function appDesactualizada() {
  return desactualizada;
}

/** Solo para los tests. */
export function _reiniciar() {
  desactualizada = false;
}

async function registroSW() {
  try {
    return (await navigator.serviceWorker?.getRegistration?.()) || null;
  } catch {
    return null;
  }
}

/** Pide al SW que mire si hay versión nueva. Nunca lanza. */
export async function buscarActualizacion() {
  const reg = await registroSW();
  try {
    await reg?.update?.();
  } catch {
    // sin red o sin SW: el botón de recargar sigue ahí
  }
  return reg;
}

/**
 * Marca la app como desactualizada y lo avisa una vez por carga de página
 * (cada petición rechazada llega aquí; el aviso y la búsqueda, solo la
 * primera).
 */
export function avisarAppDesactualizada() {
  if (desactualizada) return;
  desactualizada = true;
  buscarActualizacion();
  window.dispatchEvent(new CustomEvent(EVENTO_APP_DESACTUALIZADA));
}

/**
 * El botón «Recargar»: busca la versión nueva, activa la que esté esperando
 * (si el SW no lo ha hecho ya solo) y recarga la página.
 */
export async function recargarConVersionNueva() {
  const reg = await buscarActualizacion();
  reg?.waiting?.postMessage?.({ type: 'SKIP_WAITING' });
  window.location.reload();
}

/** Clave (sessionStorage nativo, por pestaña) con la hora de la última
 *  recarga por un chunk que ya no existe. */
export const CLAVE_RECARGA_CHUNK = 'vapss:recargaPorChunkViejo';
/** Dentro de este margen no se vuelve a recargar: se enseña el aviso. */
export const MARGEN_RECARGA_CHUNK_MS = 60_000;
/** Lo que se espera como mucho a que el SW nuevo se active antes de recargar. */
export const ESPERA_SW_MS = 8_000;

/** URL del fichero que no cargó, sacada del mensaje del error de Vite. */
export function urlDelError(error) {
  const m = String(error?.message || '').match(/(https?:\/\/[^\s'"]+|\/[^\s'"]+\.(?:js|css))/);
  return m ? m[1] : null;
}

/**
 * true si el fichero ya no está en el servidor (404, o el fallback de la SPA
 * devolviendo HTML en vez de JS/CSS). false si no se puede saber: sin red el
 * fallo es de cobertura y recargar a mitad de una captura o un cierre
 * perdería lo que el técnico lleva hecho.
 */
export async function esChunkViejo(url) {
  if (!url) return false;
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (r.status === 404) return true;
    return r.ok && (r.headers.get('content-type') || '').includes('text/html');
  } catch {
    return false;
  }
}

function leerMarca() {
  try {
    return { ok: true, valor: Number(window.sessionStorage.getItem(CLAVE_RECARGA_CHUNK)) || 0 };
  } catch {
    return { ok: false, valor: 0 };
  }
}

function ponerMarca() {
  try {
    window.sessionStorage.setItem(CLAVE_RECARGA_CHUNK, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

/**
 * Espera a que el SW nuevo (si lo hay) quede activo, con tope: si se recarga
 * antes, el SW viejo sirve el `index.html` viejo del precaché y el chunk
 * vuelve a fallar.
 */
function esperarSWActivo(reg) {
  const sw = reg?.installing || reg?.waiting;
  if (!sw) return Promise.resolve();
  return new Promise(resolve => {
    const tope = setTimeout(resolve, ESPERA_SW_MS);
    sw.addEventListener?.('statechange', () => {
      if (sw.state === 'activated' || sw.state === 'redundant') {
        clearTimeout(tope);
        resolve();
      }
    });
  });
}

/** Recarga con la versión nueva esperando a que su SW se active. */
export async function recargarTrasChunkViejo() {
  const reg = await buscarActualizacion();
  reg?.waiting?.postMessage?.({ type: 'SKIP_WAITING' });
  await esperarSWActivo(reg);
  window.location.reload();
}

/**
 * Chunk viejo tras un despliegue. Una pestaña abierta antes del deploy sigue
 * con el `index` anterior y, al abrir una pantalla `lazy()` (Almacén,
 * Facturas…), pide un `Pagina-<hash viejo>.js` que ya no está en el
 * servidor: llega el `index.html` del fallback y sale «Failed to fetch
 * dynamically imported module». Vite avisa con `vite:preloadError` (también
 * para TensorFlow, jsPDF…, por eso se mira antes que el fichero de verdad ya
 * no existe). Se recarga una vez por minuto y pestaña como mucho; dentro del
 * minuto, o si no hay dónde apuntar la marca, solo el aviso.
 */
export function instalarRecargaPorChunkViejo() {
  window.addEventListener('vite:preloadError', async (e) => {
    if (!(await esChunkViejo(urlDelError(e.payload)))) return;
    const marca = leerMarca();
    if (!marca.ok || Date.now() - marca.valor < MARGEN_RECARGA_CHUNK_MS || !ponerMarca()) {
      avisarAppDesactualizada();
      return;
    }
    await recargarTrasChunkViejo();
  });
}
