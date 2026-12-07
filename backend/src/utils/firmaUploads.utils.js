'use strict';

/**
 * Firma de las URLs de /uploads (fotos de vehículos y asignaciones).
 *
 * Antes /uploads se servía a cualquiera con la URL, para siempre y con caché
 * pública de 7 días: una URL reenviada, en un log o en el historial de un
 * ex-empleado seguía abriendo la foto. Ahora la API devuelve cada URL con
 * `?e=<caducidad>&s=<firma>` y `server.js` da 404 a lo que no venga firmado.
 *
 * Porqués y trampas:
 * - Se firma al RESPONDER, nunca al guardar: en la BD queda la ruta limpia
 *   (`retencion.service.js` y `deleteFile` la usan para borrar el fichero).
 * - La caducidad se redondea a tramos de 12 h: la misma foto da la MISMA URL
 *   durante 12 h, así la caché del navegador y del service worker sirve.
 *   Una URL vale entre 24 y 36 h desde que se emite.
 * - Clave derivada del secreto JWT de acceso: sin variable nueva en el .env de
 *   PRO. Rotar ese secreto invalida todas las URLs, que es lo que se quiere.
 * - `<img>` no manda la cabecera Authorization: por eso firma en la URL y no
 *   sesión.
 */

const crypto = require('crypto');

const TRAMO_MS    = 12 * 60 * 60 * 1000;
const VIGENCIA_MS = 36 * 60 * 60 * 1000;

function clave() {
  const secreto = process.env.JWT_ACCESS_SECRET;
  if (!secreto) throw new Error('JWT_ACCESS_SECRET no definido: no se pueden firmar fotos');
  return crypto.createHmac('sha256', secreto).update('uploads-v1').digest();
}

function firmar(ruta, exp) {
  return crypto.createHmac('sha256', clave()).update(`${ruta}|${exp}`).digest('base64url').slice(0, 22);
}

/** '/uploads/x/y.jpg' → '/uploads/x/y.jpg?e=…&s=…'. Lo que no es de /uploads se deja igual. */
function firmarUrl(url, ahoraMs = Date.now()) {
  if (typeof url !== 'string' || !url.startsWith('/uploads/') || url.includes('?')) return url;
  const exp = Math.floor((Math.floor(ahoraMs / TRAMO_MS) * TRAMO_MS + VIGENCIA_MS) / 1000);
  return `${url}?e=${exp}&s=${firmar(url, exp)}`;
}

function firmaValida(ruta, e, s, ahoraMs = Date.now()) {
  if (typeof e !== 'string' || typeof s !== 'string' || !/^\d{1,12}$/.test(e)) return false;
  const exp = Number(e);
  if (exp * 1000 < ahoraMs) return false;
  const esperada = Buffer.from(firmar(ruta, exp));
  const recibida = Buffer.from(s);
  return esperada.length === recibida.length && crypto.timingSafeEqual(esperada, recibida);
}

/** Firma `campo` en cada fila (muta y devuelve el mismo array). */
function firmarImagenes(filas, campo = 'image_url', ahoraMs = Date.now()) {
  for (const f of filas || []) {
    if (f && f[campo]) f[campo] = firmarUrl(f[campo], ahoraMs);
  }
  return filas;
}

module.exports = { firmarUrl, firmaValida, firmarImagenes, TRAMO_MS, VIGENCIA_MS };
