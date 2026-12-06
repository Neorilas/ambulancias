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
