'use strict';

/**
 * Teléfono de contacto del trabajo (v75): el de quien gestiona el evento o el
 * del paciente del traslado. Texto libre corto, porque se escribe de muchas
 * formas («600 12 34 56», «+34 91-123-45-67», «(91) 123 45 67»), pero solo con
 * cifras, espacios y `+ ( ) . -`, y con al menos 6 cifras: acaba como botón
 * «Llamar» (`tel:`) en el móvil de toda la gente del trabajo.
 *
 * ESPEJO de frontend/src/utils/telefono.js (scripts/espejos.test.mjs).
 * Puro: sin require de BD, logger ni paquetes.
 */
const MAX_TELEFONO_CONTACTO = 30;
const CARACTERES_TELEFONO = /^[+\d\s().-]+$/;
const MIN_CIFRAS_TELEFONO = 6;

/** true si `valor` es un teléfono aceptable (ya sin espacios a los lados). */
function esTelefonoContacto(valor) {
  if (typeof valor !== 'string') return false;
  const t = valor.trim();
  if (!t || t.length > MAX_TELEFONO_CONTACTO) return false;
  if (!CARACTERES_TELEFONO.test(t)) return false;
  return (t.match(/\d/g) || []).length >= MIN_CIFRAS_TELEFONO;
}

module.exports = { MAX_TELEFONO_CONTACTO, esTelefonoContacto };
