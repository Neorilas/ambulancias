/**
 * services/material.service.js
 * SQL compartido del almacén de material (v44, MAPA_CODIGO.md §2.10): el stock
 * por lote y el candado del lote. Lo usan el almacén y los botiquines (un
 * controlador no importa a otro, arquitectura.test.js).
 */

'use strict';

// Stock por lote. Un lote sin movimientos (recién creado y vaciado por un
// error de alta) da 0, no NULL.
const STOCK_LOTES = `SELECT l.id, l.producto_id, l.caducidad, COALESCE(SUM(m.cantidad), 0) AS stock
                       FROM material_lotes l
                       LEFT JOIN material_movimientos m ON m.lote_id = l.id
                      GROUP BY l.id, l.producto_id, l.caducidad`;

/** Stock del lote bloqueándolo hasta el fin de la transacción. null si no existe. */
async function bloquearLote(conn, loteId) {
  const [lotes] = await conn.query(
    `SELECT l.id, l.producto_id, DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad, p.nombre, p.activo
       FROM material_lotes l JOIN material_productos p ON p.id = l.producto_id
      WHERE l.id = ? FOR UPDATE`,
    [loteId]
  );
  if (!lotes[0]) return null;
  const [suma] = await conn.query(
    'SELECT COALESCE(SUM(cantidad), 0) AS stock FROM material_movimientos WHERE lote_id = ?',
    [loteId]
  );
  return { ...lotes[0], stock: Number(suma[0].stock) };
}

module.exports = { STOCK_LOTES, bloquearLote };
