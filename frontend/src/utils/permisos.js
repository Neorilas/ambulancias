/**
 * utils/permisos.js
 * El permiso de cámara de ESTE navegador: consultarlo y pedirlo.
 *
 * Lo que una web NO puede hacer: cambiar sus permisos ni abrir los ajustes del
 * navegador o del móvil. Con el permiso en 'denied', getUserMedia falla al
 * momento y el navegador ya no pregunta; solo lo deshace el usuario a mano.
 * Por eso aquí solo se consulta, se pide cuando aún está sin decidir, y se
 * sabe en qué navegador estamos para enseñarle los pasos que le sirven
 * (PasosDesbloqueoCamara).
 */

import { esIOS } from './push.js';

/**
 * 'granted' | 'prompt' | 'denied' | 'desconocido'.
 * Firefox y los Safari antiguos lanzan con { name: 'camera' }: 'desconocido',
 * y entonces la única forma de saberlo es pedir la cámara (pedirCamara).
 */
export async function estadoCamara() {
  try {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'desconocido';
    const status = await navigator.permissions.query({ name: 'camera' });
    return ['granted', 'prompt', 'denied'].includes(status?.state) ? status.state : 'desconocido';
  } catch {
    return 'desconocido';
  }
}

/**
 * Avisa con `cb()` cuando el permiso puede haber cambiado: el `change` del
 * propio permiso y, además, al volver a la pestaña (visibilitychange), que es
 * lo fiable al regresar de los ajustes de Android. Devuelve la baja.
 */
export function vigilarCamara(cb) {
  let status = null;
  let vivo = true;
  const alVolver = () => { if (document.visibilityState === 'visible') cb(); };
  document.addEventListener('visibilitychange', alVolver);

  (async () => {
    try {
      if (!navigator.permissions?.query) return;
      const s = await navigator.permissions.query({ name: 'camera' });
      if (!vivo || !s) return;
      status = s;
      status.onchange = () => cb();
    } catch { /* navegador sin el permiso 'camera': queda el visibilitychange */ }
  })();

  return () => {
    vivo = false;
    document.removeEventListener('visibilitychange', alVolver);
    if (status) status.onchange = null;
  };
}

/**
 * Pide la cámara y la suelta en el acto. Es lo que saca el aviso del navegador
 * cuando el permiso está sin decidir.
 * 'granted' | 'denied' | 'sin-camara' | 'error'.
 */
export async function pedirCamara() {
  if (!navigator.mediaDevices?.getUserMedia) return 'error';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true });
    stream.getTracks().forEach((t) => t.stop());
    return 'granted';
  } catch (err) {
    if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') return 'denied';
    if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') return 'sin-camara';
    return 'error';
  }
}

/**
 * 'ios' | 'samsung' | 'chrome' | 'otro'. Samsung va antes que Chrome porque
 * su user agent también lleva «Chrome». En iPhone todos los navegadores son
 * Safari por dentro y los permisos se tocan en el mismo sitio.
 */
export function navegadorActual() {
  if (esIOS()) return 'ios';
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
  if (/SamsungBrowser/i.test(ua)) return 'samsung';
  if (/Chrome|CriOS|Chromium/i.test(ua) && !/Edg|OPR|Firefox/i.test(ua)) return 'chrome';
  return 'otro';
}
