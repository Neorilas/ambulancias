'use strict';

/**
 * utils/postulantes.utils.js
 * Funciones puras (sin BD ni req/res) de los postulantes: las usan el buzón
 * de RRHH y el controlador (MAPA_CODIGO.md §2.16).
 */

const crypto = require('crypto');
const { esPdf } = require('./facturas.utils');

const OLE  = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
const ZIP  = Buffer.from([0x50, 0x4B, 0x03, 0x04]);
const MIMES = {
  pdf:  'application/pdf',
  doc:  'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/**
 * El tipo de un adjunto lo dan los BYTES (y la extensión para DOC/DOCX, que
 * comparten contenedor con otros formatos), nunca el mimetype del correo.
 * Devuelve { tipo, mime } o null si no es un PDF, DOC o DOCX.
 */
function tipoAdjunto(buffer, nombre) {
  if (!Buffer.isBuffer(buffer)) return null;
  const n = String(nombre || '').trim().toLowerCase();
  if (esPdf(buffer)) return { tipo: 'pdf', mime: MIMES.pdf };
  if (buffer.length >= OLE.length && buffer.subarray(0, OLE.length).equals(OLE) && n.endsWith('.doc')) {
    return { tipo: 'doc', mime: MIMES.doc };
  }
  if (buffer.length >= ZIP.length && buffer.subarray(0, ZIP.length).equals(ZIP) && n.endsWith('.docx')) {
    return { tipo: 'docx', mime: MIMES.docx };
  }
  return null;
}

const MAX_TEXTO_TELEFONO = 20000;
// Móvil o fijo español, con o sin prefijo y con separadores opcionales.
// El prefijo también admite un separador entre sus cifras («+ 3 4 7 1 2…»):
// hay PDF que extraen el texto con un espacio entre cada carácter, y sin esto
// el número arrancaba en el 7 pegado al «4» del prefijo y se descartaba
// (revisión de correcciones, 2026-12-21). «34» sin «+» solo vale delante de un
// 6-9 y suelto (\b): «28034 612…» no lo toma como prefijo.
const TELEFONO = /(?:\+[\s.]?3[\s.]?4|0[\s.]?0[\s.]?3[\s.]?4|\b3[\s.]?4(?=[\s.-]?[6789]))?[\s.-]?[6789](?:[\s.-]?\d){8}/g;

/**
 * El primer teléfono español del texto, normalizado a «+34 6XX XXX XXX», o
 * null. Heurístico. La entrada se recorta antes de la regex (lección de
 * `IMPORTE` en §2.8: un texto enorme no puede colgar el proceso).
 */
function telefonoDe(texto) {
  const t = String(texto || '').slice(0, MAX_TEXTO_TELEFONO);
  for (const m of t.matchAll(TELEFONO)) {
    // Un número pegado a otros dígitos es parte de otra cifra (DNI, IBAN…)
    const antes = t[m.index - 1];
    const despues = t[m.index + m[0].length];
    if ((antes && /\d/.test(antes)) || (despues && /\d/.test(despues))) continue;
    let digitos = m[0].replace(/\D/g, '');
    if (digitos.startsWith('0034')) digitos = digitos.slice(4);
    else if (digitos.length === 11 && digitos.startsWith('34')) digitos = digitos.slice(2);
    if (digitos.length !== 9 || !/^[6789]/.test(digitos)) continue;
    return `+34 ${digitos.slice(0, 3)} ${digitos.slice(3, 6)} ${digitos.slice(6)}`;
  }
  return null;
}

const REMITENTE_AUTOMATICO = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)(?:[+._-][^@]*)?@/i;

/**
 * ¿Es un correo automático (rebote, boletín, respuesta automática)? `headers`
 * es un objeto plano { 'auto-submitted': '…', … } o un Map, con las claves en
 * minúsculas. No son candidatos: no se descargan.
 */
function esCorreoAutomatico(headers, de) {
  const h = (nombre) => {
    const v = headers instanceof Map ? headers.get(nombre) : headers?.[nombre];
    return v === undefined || v === null ? '' : String(Array.isArray(v) ? v[0] : v).trim().toLowerCase();
  };
  const autoSubmitted = h('auto-submitted');
  if (autoSubmitted && autoSubmitted !== 'no') return true;
  if (h('list-id') || h('list-unsubscribe')) return true;
  if (['bulk', 'list', 'junk'].includes(h('precedence'))) return true;
  return REMITENTE_AUTOMATICO.test(String(de || '').trim());
}

/**
 * Cabeceras de un bloque de texto crudo (lo que devuelve imapflow en
 * `headers`: un Buffer) a un objeto { nombre-en-minúsculas: valor }. Une las
 * líneas plegadas. Si ya es un objeto, lo devuelve tal cual.
 */
function cabecerasDe(crudo) {
  if (crudo && !Buffer.isBuffer(crudo) && typeof crudo === 'object') return crudo;
  const texto = Buffer.isBuffer(crudo) ? crudo.toString('latin1') : String(crudo || '');
  const salida = {};
  const desplegado = texto.replace(/\r?\n[ \t]+/g, ' ');
  for (const linea of desplegado.split(/\r?\n/)) {
    const i = linea.indexOf(':');
    if (i < 1) continue;
    const nombre = linea.slice(0, i).trim().toLowerCase();
    if (!(nombre in salida)) salida[nombre] = linea.slice(i + 1).trim();
  }
  return salida;
}

/** SHA-256 en hex del Message-ID sin <> y en minúsculas; sin él, del respaldo. */
function hashMessageId(messageId, respaldo) {
  const id = String(messageId || '').trim().replace(/^<|>$/g, '').trim().toLowerCase();
  const base = id || String(respaldo || '');
  return crypto.createHash('sha256').update(base).digest('hex');
}

/** Nombre de descarga seguro: `CV_<nombre-o-email>_<id>.<ext>`. Solo [A-Za-z0-9._-]. */
function nombreDescargaCv(postulante, adjunto) {
  const limpio = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_.]+|[_.]+$/g, '').slice(0, 60);
  const quien = limpio(postulante?.nombre) || limpio(postulante?.email) || 'postulante';
  const ext = ['pdf', 'doc', 'docx'].includes(adjunto?.tipo) ? adjunto.tipo : 'bin';
  return `CV_${quien}_${postulante?.id}.${ext}`;
}

/** Texto recortado a `n` caracteres, o null si viene vacío. */
function recortar(texto, n) {
  if (texto === undefined || texto === null) return null;
  const t = String(texto);
  if (!t.trim()) return null;
  return t.length > n ? t.slice(0, n) : t;
}

module.exports = { tipoAdjunto, telefonoDe, esCorreoAutomatico, cabecerasDe, hashMessageId, nombreDescargaCv, recortar, MIMES };
