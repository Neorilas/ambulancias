/**
 * services/vehiculos.service.js
 * Reglas y consultas de vehículos que comparten varios controladores.
 */

'use strict';

// ── Orden de la flota: por nombre de la ambulancia ────────────
// Alfabético simple dejaría "Ambulancia 10" antes que "Ambulancia 2", que es
// justo lo que el personal no espera. Se ordena por la parte no numérica y
// después por el número como número. La flota es de decenas de vehículos, así
// que renunciar al índice idx_veh_alias en esta consulta no tiene coste real.
const ORDEN_POR_NOMBRE = `
  REGEXP_REPLACE(v.alias, '[0-9]+', '') ASC,
  CAST(REGEXP_SUBSTR(v.alias, '[0-9]+') AS UNSIGNED) ASC,
  v.alias ASC`;

module.exports = { ORDEN_POR_NOMBRE };
