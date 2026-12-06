'use strict';

/**
 * utils/facturas.utils.js
 * Validación de los datos de una factura. Puras (sin BD ni req/res): las usan
 * el controlador, el buzón y el lector de facturas.
 */

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Texto recortado, o null si viene vacío. */
function texto(v) {
  if (v === undefined || v === null) return null;
  const t = String(v).trim().replace(/\s+/g, ' ');
  return t || null;
}

/** 'YYYY-MM-DD' que existe en el calendario, o null. */
function fechaValida(v) {
  const t = texto(v);
  if (!t || !FECHA.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
}

/**
 * Importe en euros: acepta «65,23», «65.23», «1.234» y «1.234,56». undefined si no
 * viene (es opcional); NaN si viene y no se entiende.
 */
function importeValido(v) {
  const t = texto(v);
  if (t === null) return undefined;
  let s = t.replace(/\s|€/g, '');
  // «1.234,56» y «1.234»: el punto es de miles (lo mismo acepta la pantalla)
  if (s.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return NaN;
  return Number(s);
}

/** El fichero empieza por `%PDF-`. El mimetype del navegador no prueba nada. */
function esPdf(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

module.exports = { texto, fechaValida, importeValido, esPdf };
