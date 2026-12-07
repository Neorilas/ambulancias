'use strict';

/**
 * Comprobaciones al dejar la ambulancia (v62, MAPA_CODIGO.md §6.1).
 *
 * Paso del cierre de una asignación CON ambulancia, entre el kilometraje y las
 * incidencias: tres casillas fijas (basura, luces, climatización), dónde se ha
 * aparcado (nave o calle) y la casilla que toca según el sitio (enchufada en
 * la nave, cortacorrientes quitado en la calle). Todas tienen que venir
 * marcadas: es una lista de «hecho», no un informe de lo que falta.
 *
 * Se guarda tal cual en `asignaciones_libres.comprobaciones_fin` (JSON), solo
 * con las claves que aplican: la casilla del otro sitio no se guarda aunque
 * llegue, para que el dato no diga algo que no se preguntó.
 *
 * El espejo de la lista para la pantalla está en
 * frontend/src/utils/comprobacionesFin.js: si cambia una clave, las dos.
 */

const COMUNES = ['basura', 'luces', 'climatizacion'];
const POR_SITIO = { nave: 'enchufada', calle: 'cortacorrientes' };

const MSG_FALTA =
  'Faltan las comprobaciones al dejar la ambulancia. Si no te aparecen, cierra y vuelve a abrir la app para actualizarla';

/**
 * @param {*} entrada  el `comprobaciones_fin` del cuerpo de /finalizar
 * @returns {{error: string}|{valor: object}}
 */
function normalizarComprobaciones(entrada) {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) return { error: MSG_FALTA };
  const aparcada = entrada.aparcada;
  if (!Object.prototype.hasOwnProperty.call(POR_SITIO, aparcada)) {
    return { error: 'Indica si la ambulancia queda aparcada en la nave o en la calle' };
  }
  const claves = [...COMUNES, POR_SITIO[aparcada]];
  if (claves.some(k => entrada[k] !== true)) {
    return { error: 'Marca todas las comprobaciones al dejar la ambulancia antes de finalizar' };
  }
  const valor = { aparcada };
  for (const k of claves) valor[k] = true;
  return { valor };
}

module.exports = { normalizarComprobaciones, COMUNES, POR_SITIO, MSG_FALTA };
