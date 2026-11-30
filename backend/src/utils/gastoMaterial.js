/**
 * utils/gastoMaterial.js
 * ¿Un cierre de asignación gastó material de la ambulancia? (v48,
 * MAPA_CODIGO.md §2.11 «Reposición de material»).
 *
 * Desde la v7.2.1 el cierre pregunta «¿Has gastado material? No / Sí», y el
 * «No» guarda el texto exacto «Sin gasto de material». Pero antes el campo
 * era libre, y una app vieja en caché todavía lo manda libre: «Nada», «Sin
 * gastos», «0 asistencias | 0 material», «No hay que reponer»… Esto lee el
 * texto como lo leería una persona.
 *
 * Criterio, por orden:
 *   1. Si eligió productos del almacén, hubo gasto. Siempre.
 *   2. El texto se parte en trozos (líneas, puntos, comas, «;»). Hubo gasto
 *      si **algún** trozo no es ni un «no he gastado» ni un comentario sin
 *      material (recuento de asistencias/traslados, «se hace limpieza»…).
 *
 * Ante la duda, gasto: un aviso de más le cuesta a administración un clic en
 * «Repuesto»; uno de menos es una ambulancia que sale sin material. Por eso
 * «Escrito por chat» o «Material sin reponer» cuentan como gasto.
 * Afinado contra los cierres de PRO a 2026-11-30 (ver los tests).
 */

'use strict';

const SIN_GASTO = 'Sin gasto de material';

/** minúsculas, sin tildes, espacios simples; los saltos de línea se quedan (separan trozos) */
function normalizar(s) {
  return String(s)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[ºª°]/g, ' ')
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

// Un trozo que dice «no he gastado nada»
const NEGATIVOS = [
  /^(no|nada|ninguno|ninguna|cero|0|o|ok|to ok|todo ok|todo correcto|-)$/,
  // «sin gasto(s) (de) material», «sin material (gastado)», «sin gastos», «sin gasto de materia»
  /^sin (ningun )?(gastos?|material|consumo)( de)?( materiale?s?| materia)?( gastado| utilizado| usado)?$/,
  // «ningún gasto», «ningún material»
  /^ningun (gasto|material)( gastado| utilizado| usado)?$/,
  // «0 material», «o material»
  /^(0|o|cero|no) (material|gasto)s?( gastado| utilizado| usado)?$/,
  // «material gastado 0», «material: 0»
  /^material( gastado| utilizado| usado)?:? (0|cero|ninguno|nada)$/,
  // «no se ha utilizado nada», «no hemos usado nada», «no se usa material», «no se gasta material»
  /^no (se )?(ha |han |hemos |he )?(utilizad|usad|usa|utiliza|gasta|gastad|consumid)\w*( nada| material| ningun material)?$/,
  // «no material utilizado»
  /^no material( gastado| utilizado| usado)?$/,
  // «no hay que reponer», «ni guna asistencia no hay que reponer». No «no hay
  // material»: eso suele decir que FALTA material, no que no se gastó.
  /^(ni guna asistencia )?no hay (que reponer|gastos?)$/,
];

// Lo que puede acompañar a «se hace limpieza…» sin dejar de ser neutro.
// Todo anclado con $: «se hace limpieza y se gastó 1 suero» NO es neutro.
const TAREA = '(limpieza|desinfeccion|revision)';
const COMPLEMENTO_TAREA = `( y ${TAREA})*( del? (la )?(vehiculo|ambulancia|interior|material( fungible)?|botiquin))?( y se deja la hoja( en el casillero)?)?`;

// Un trozo que no habla de material gastado: recuentos de asistencias,
// el día de un servicio largo, la limpieza o revisión, el repostaje…
const NEUTROS = [
  /^(dia|jornada) \d+$/,
  /^(\d+|o|una?|ninguna?|ni guna|no|cero|sin) (asistencias?|asitencias?|traslados?|translados?|pacientes?|atenciones?|atendidos?)( leves?)?$/,
  /^(asistencias?|traslados?|translados?|pacientes?) ?:? ?\d+$/,
  /^\d+ asistencias? ?\/ ?\d+ traslados?$/,
  /^no s[ei] ha (hecho|realizado) ninguna (asistencia|atencion)$/,
  /^\*? ?vehiculo repostado$/,
  new RegExp(`^se (hace|realiza) (la )?${TAREA}${COMPLEMENTO_TAREA}$`),
  new RegExp(`^(y )?${TAREA}${COMPLEMENTO_TAREA}$`),
  /^se deja la hoja( en el casillero)?$/,
  /^no se abr\w* el botiquin( rojo)?( se queda en la uvi \d+)?( \+ hoja)?$/,
];

const SEPARADORES = /[\n\r|;,.]+/;

function trozos(texto) {
  return normalizar(texto)
    .split(SEPARADORES)
    .map(t => t.replace(/^[\s:*·•\-–]+|[\s:*·•\-–]+$/g, '').trim())
    .filter(Boolean);
}

function esNegativoONeutro(t) {
  return NEGATIVOS.some(r => r.test(t)) || NEUTROS.some(r => r.test(t));
}

/**
 * @param {string|null} texto   material_usado tal como se guarda
 * @param {number} nProductos   productos del almacén apuntados (asignacion_material)
 * @returns {boolean} true si hubo gasto de material
 */
function huboGastoMaterial(texto, nProductos = 0) {
  if (nProductos > 0) return true;
  if (texto == null) return false;
  const partes = trozos(texto);
  if (!partes.length) return false;
  return partes.some(t => !esNegativoONeutro(t));
}

module.exports = { huboGastoMaterial, normalizar, trozos, SIN_GASTO };
