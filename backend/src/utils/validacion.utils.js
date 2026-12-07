/**
 * utils/validacion.utils.js
 * Lectura y validación de valores que llegan por la API (cuerpo y query):
 * texto limpio, ids, enteros acotados y fechas de caducidad. Los comparten
 * almacen.controller.js y medicacion.controller.js (un controlador no importa
 * a otro: test de arquitectura).
 */

'use strict';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Escapa los comodines de LIKE (\ % _) para buscar el texto tal cual. */
function escaparLike(t) {
  return t.replace(/[\\%_]/g, c => `\\${c}`);
}

/** Texto recortado y sin espacios dobles, o null si viene vacío. */
function texto(v) {
  if (v === undefined || v === null) return null;
  const t = String(v).trim().replace(/\s+/g, ' ');
  return t || null;
}

/** Id positivo; null si no viene, NaN si viene y no lo es. */
function idOpcional(v) {
  const t = texto(v);
  if (t === null) return null;
  return /^[1-9]\d{0,9}$/.test(t) ? Number(t) : NaN;
}

/** Entero dentro de [min, max]; NaN si no lo es. Acepta número o texto. */
function entero(v, min, max) {
  const t = texto(v);
  if (t === null || !/^-?\d{1,9}$/.test(t)) return NaN;
  const n = Number(t);
  return n >= min && n <= max ? n : NaN;
}

/**
 * Caducidad: 'YYYY-MM-DD' que existe, null si viene vacía (no caduca) y
 * undefined si viene y no vale.
 */
function caducidadValida(v) {
  const t = texto(v);
  if (t === null) return null;
  if (!FECHA.test(t)) return undefined;
  const d = new Date(`${t}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t) return undefined;
  const anio = Number(t.slice(0, 4));
  return anio >= 2000 && anio <= 2100 ? t : undefined;
}

module.exports = { escaparLike, texto, idOpcional, entero, caducidadValida };
