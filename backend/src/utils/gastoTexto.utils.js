/**
 * utils/gastoTexto.utils.js
 * El texto `material_usado` que monta el cierre con las tandas de gasto (v67,
 * MAPA_CODIGO.md §2.10). Puro y sin dependencias: su espejo es
 * frontend/src/utils/gastoServicio.js y lo vigila scripts/espejos.test.mjs.
 */

'use strict';

/** '2027-03-31' → 'cad. 03/2027' (lo que trae el envase); null → 'sin fecha'. */
function textoCaducidad(caducidad) {
  if (!caducidad) return 'sin fecha';
  const [a, m] = String(caducidad).split('-');
  return `cad. ${m}/${a}`;
}

/**
 * La medicación de todas las tandas sumada por lote (sin las líneas
 * quitadas), en orden de nombre. Es lo único que se suma: el texto no.
 */
function totalMedicacion(tandas) {
  const porLote = new Map();
  for (const t of tandas) {
    for (const l of t.medicacion || []) {
      if (l.quitada_at) continue;
      const ya = porLote.get(l.lote_id);
      if (ya) ya.cantidad += l.cantidad;
      else porLote.set(l.lote_id, { ...l });
    }
  }
  return [...porLote.values()].sort((a, b) =>
    String(a.nombre).localeCompare(String(b.nombre), 'es') || String(a.caducidad).localeCompare(String(b.caducidad)));
}

/**
 * El material de los botiquines sumado por (botiquín, lote), sin las líneas
 * quitadas, en orden de botiquín y producto. Cada elemento lleva
 * `botiquin_id` y `botiquin_nombre` de su tanda. La clave es botiquín + lote:
 * el mismo lote del almacén puede estar en varios botiquines.
 */
function totalBotiquin(tandas) {
  const porClave = new Map();
  for (const t of tandas) {
    if (!t.botiquin_id) continue;
    for (const l of t.botiquin || []) {
      if (l.quitada_at) continue;
      const clave = `${t.botiquin_id}:${l.lote_id}`;
      const ya = porClave.get(clave);
      if (ya) ya.cantidad += l.cantidad;
      else porClave.set(clave, { ...l, botiquin_id: t.botiquin_id, botiquin_nombre: t.botiquin_nombre });
    }
  }
  return [...porClave.values()].sort((a, b) =>
    String(a.botiquin_nombre).localeCompare(String(b.botiquin_nombre), 'es')
    || String(a.nombre).localeCompare(String(b.nombre), 'es')
    || String(a.caducidad).localeCompare(String(b.caducidad)));
}

/**
 * El texto `material_usado` del cierre: los textos de las tandas uno tras
 * otro y, debajo, «Medicación:» con una línea por lote. Vacío si no hay nada.
 * Solo lo de la AMBULANCIA: las tandas de botiquín (`botiquin_id`) quedan
 * fuera (Reposición las lee aparte, mapa §2.11 «Botiquines»).
 * Espejo en el frontend (utils/gastoServicio.js, `textoGasto`), para el
 * resumen de «Confirmar»: lo vigila scripts/espejos.test.mjs.
 */
function textoGasto(todas) {
  const tandas = todas.filter(t => !t.botiquin_id);
  const lineas = tandas.map(t => (t.material || '').trim()).filter(Boolean);
  const med = totalMedicacion(tandas);
  if (med.length) {
    lineas.push('Medicación:');
    for (const l of med) lineas.push(`${l.cantidad} × ${l.nombre} (${textoCaducidad(l.caducidad)})`);
  }
  return lineas.join('\n');
}

module.exports = { textoCaducidad, totalMedicacion, totalBotiquin, textoGasto };
