/**
 * La app se ha mudado de vapss.net/app/ a app.vapss.net (2026-11-30).
 *
 * El build de /app/ lleva VITE_DIRECCION_ANTIGUA=true (.env.production) y, en
 * vez de la app, enseña una pantalla que manda a la dirección nueva: ni login
 * ni llamadas a la API. Detalle en docs/MAPA_CODIGO.md → «Dos direcciones».
 */

export const DIRECCION_NUEVA = 'https://app.vapss.net/';

export function esDireccionAntigua(env = import.meta.env) {
  return env.VITE_DIRECCION_ANTIGUA === 'true';
}

/**
 * Da de baja el service worker de este origen. Con él se van su caché (la app
 * vieja ya no abre sin red) y su suscripción push: el backend recibe un 410 en
 * el próximo aviso y la borra, así que nadie sigue recibiendo avisos en una
 * app que ya no deja entrar. Las cachés se borran aparte porque `unregister`
 * no las toca.
 */
export async function darDeBajaServiceWorker(nav = globalThis.navigator, cachesApi = globalThis.caches) {
  try {
    const registros = (await nav?.serviceWorker?.getRegistrations?.()) ?? [];
    await Promise.all(registros.map((r) => r.unregister()));
    const claves = (await cachesApi?.keys?.()) ?? [];
    await Promise.all(claves.map((k) => cachesApi.delete(k)));
  } catch {
    /* sin SW o sin permiso: la pantalla de aviso sale igual */
  }
}
