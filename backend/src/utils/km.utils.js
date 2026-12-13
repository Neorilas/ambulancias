/**
 * utils/km.utils.js
 * Espejo de frontend/src/utils/kmUtils.js (parseKm): mismo criterio para
 * distinguir el "." de miles («45.000») de un decimal mal tecleado
 * («4.5»), pero aquí como `customSanitizer` de express-validator — solo
 * limpia la cadena, la validación de que sea un entero la sigue haciendo
 * `isInt()` después.
 */

'use strict';

const { KM_SALTO_AVISO, KM_SALTO_BLOQUEO, KM_MAXIMO } = require('../config/constants');

const RE_MILES = /^\d{1,3}(\.\d{3})+$/;

/** Quita el "." solo cuando el patrón es exactamente el de miles en español. */
function limpiarMilesKm(valor) {
  if (typeof valor !== 'string') return valor;
  const raw = valor.trim();
  return RE_MILES.test(raw) ? raw.replace(/\./g, '') : raw;
}

/** Los topes que el frontend necesita para avisar antes de enviar. */
const KM_UMBRALES = Object.freeze({ aviso: KM_SALTO_AVISO, bloqueo: KM_SALTO_BLOQUEO, maximo: KM_MAXIMO });

const conMiles = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/**
 * Cuánto sube `kmFin` sobre la última lectura conocida: la mayor entre los km
 * de inicio de la asignación y los actuales del vehículo, que es también el
 * mínimo que admite el cierre.
 *
 * `nivel`: 'ok', 'aviso' (hay que confirmarlo) o 'bloqueo' (no se admite).
 * Sin ninguna lectura previa (vehículo a 0, su valor por defecto) no hay con
 * qué comparar: 'ok'.
 */
function evaluarSaltoKm(kmFin, { km_inicio, vehiculo_km_actual } = {}) {
  const referencia = Math.max(Number(km_inicio) || 0, Number(vehiculo_km_actual) || 0);
  if (kmFin == null || !referencia) return { nivel: 'ok', salto: null, texto: null };
  const salto = Number(kmFin) - referencia;
  const nivel = salto > KM_SALTO_BLOQUEO ? 'bloqueo' : salto > KM_SALTO_AVISO ? 'aviso' : 'ok';
  const texto = nivel === 'ok' ? null
    : `Has puesto ${conMiles(kmFin)} km: son ${conMiles(salto)} km más que la última lectura (${conMiles(referencia)} km).`;
  return { nivel, salto, texto };
}

module.exports = { limpiarMilesKm, evaluarSaltoKm, KM_UMBRALES };
