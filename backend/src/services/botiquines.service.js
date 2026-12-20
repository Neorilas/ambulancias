/**
 * services/botiquines.service.js
 * SQL compartido de los botiquines (v68, MAPA_CODIGO.md §2.15): el stock, los
 * candados y el único INSERT de `botiquin_movimientos`. Lo usan el
 * controlador de botiquines, el del gasto durante el servicio y Reposición
 * (un controlador no importa a otro).
 *
 * El stock de un botiquín NO se guarda: es la suma de `cantidad` (con signo)
 * de sus movimientos, por (botiquín, lote del almacén). Orden de bloqueo en
 * todo el módulo: asignación → botiquín → lote del almacén.
 */

'use strict';

const { ahora } = require('../utils/fecha.utils');

// Stock por (botiquín, lote). `SUM` llega como texto: Number().
const STOCK_BOTIQUIN = `SELECT bm.botiquin_id, bm.lote_id, l.producto_id, l.caducidad, SUM(bm.cantidad) AS stock
                          FROM botiquin_movimientos bm JOIN material_lotes l ON l.id = bm.lote_id
                         GROUP BY bm.botiquin_id, bm.lote_id, l.producto_id, l.caducidad`;

// Asignación finalizada con gasto de un botiquín (texto o líneas sin quitar):
// la condición de Reposición y de la ficha del botiquín. `ab` es
// asignacion_botiquines y `al` asignaciones_libres.
const WHERE_BOTIQUIN = `al.estado = 'finalizada' AND al.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM asignacion_gasto_tandas g
               WHERE g.asignacion_id = ab.asignacion_id AND g.botiquin_id = ab.botiquin_id
                 AND (TRIM(COALESCE(g.material, '')) <> ''
                      OR EXISTS (SELECT 1 FROM asignacion_botiquin_material abm
                                  WHERE abm.tanda_id = g.id AND abm.quitada_at IS NULL)))`;

/** El botiquín bloqueado hasta el fin de la transacción. null si no existe. */
async function bloquearBotiquin(conn, id) {
  const [filas] = await conn.query('SELECT id, nombre, activo FROM botiquines WHERE id = ? FOR UPDATE', [id]);
  return filas[0] ? { ...filas[0], activo: Boolean(filas[0].activo) } : null;
}

/**
 * Lo que hay de un lote en un botiquín, con los datos del lote. Solo tras
 * bloquearBotiquin. FOR SHARE: lectura actual, no la foto de REPEATABLE READ
 * (con dos lotes en la misma transacción la foto se fija en la primera suma y
 * no vería el `uso` que otra transacción confirmó mientras esperaba el
 * candado: el stock podría quedar negativo; trampa (1) de la v67).
 * null si el lote no existe.
 */
async function stockLoteBotiquin(conn, botiquinId, loteId) {
  const [lotes] = await conn.query(
    `SELECT l.id, l.producto_id, DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad,
            p.nombre, p.presentacion, p.tipo
       FROM material_lotes l JOIN material_productos p ON p.id = l.producto_id
      WHERE l.id = ?`,
    [loteId]
  );
  if (!lotes[0]) return null;
  const [suma] = await conn.query(
    'SELECT COALESCE(SUM(cantidad), 0) AS stock FROM botiquin_movimientos WHERE botiquin_id = ? AND lote_id = ? FOR SHARE',
    [botiquinId, loteId]
  );
  return { ...lotes[0], stock: Number(suma[0].stock) };
}

/** EL único INSERT en botiquin_movimientos. `cantidad` va con signo. Devuelve el id. */
async function apuntarBotiquin(conn, {
  botiquinId, loteId, tipo, cantidad, notas = null,
  materialMovimientoId = null, asignacionId = null, relacionadoId = null, userId = null,
}) {
  const t = ahora();
  const [r] = await conn.query(
    `INSERT INTO botiquin_movimientos
       (botiquin_id, lote_id, tipo, cantidad, material_movimiento_id, asignacion_id, relacionado_id, notas, user_id, fecha, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [botiquinId, loteId, tipo, cantidad, materialMovimientoId, asignacionId, relacionadoId, notas, userId, t, t]
  );
  return r.insertId;
}

/** Los botiquines que lleva una asignación: [{id, nombre}]. `conn` puede ser la transacción o { query }. */
async function botiquinesDeAsignacion(conn, asignacionId) {
  const [filas] = await conn.query(
    `SELECT b.id, b.nombre FROM asignacion_botiquines ab
       JOIN botiquines b ON b.id = ab.botiquin_id
      WHERE ab.asignacion_id = ? ORDER BY b.nombre, b.id`,
    [asignacionId]
  );
  return filas;
}

/**
 * Otras asignaciones abiertas (programada|activa) que llevan ese botiquín y
 * se solapan en el tiempo con `asig` ({id, tramo_de, fecha_inicio, fecha_fin}
 * tal como salen de la BD). Se excluye la propia cadena de tramos. LEFT JOIN
 * vehicles: una asignación «solo personal» no tiene vehículo.
 */
async function solapesBotiquin(conn, botiquinId, asig) {
  const [filas] = await conn.query(
    `SELECT al.id, al.fecha_inicio, al.fecha_fin, t.identificador, t.nombre,
            COALESCE(NULLIF(v.alias, ''), SUBSTRING_INDEX(v.matricula, '__del_', 1), 'Solo personal') AS ambulancia
       FROM asignacion_botiquines ab
       JOIN asignaciones_libres al ON al.id = ab.asignacion_id
       LEFT JOIN trabajos t ON t.id = al.trabajo_id
       LEFT JOIN vehicles v ON v.id = al.vehicle_id
      WHERE ab.botiquin_id = ? AND al.id <> ? AND al.deleted_at IS NULL
        AND al.estado IN ('programada','activa')
        AND al.fecha_inicio < ? AND al.fecha_fin > ?
        AND COALESCE(al.tramo_de, al.id) <> ?`,
    [botiquinId, asig.id, asig.fecha_fin, asig.fecha_inicio, asig.tramo_de || asig.id]
  );
  return filas;
}

/**
 * Lotes de un botiquín con stock > 0 y sin caducar (los que se pueden
 * gastar): [{lote_id, producto_id, nombre, presentacion, tipo, caducidad, quedan}].
 */
async function lotesDisponiblesBotiquin(conn, botiquinId, hoy) {
  const [filas] = await conn.query(
    `SELECT s.lote_id, s.producto_id, p.nombre, p.presentacion, p.tipo,
            DATE_FORMAT(s.caducidad, '%Y-%m-%d') AS caducidad, s.stock AS quedan
       FROM (${STOCK_BOTIQUIN}) s
       JOIN material_productos p ON p.id = s.producto_id
      WHERE s.botiquin_id = ? AND s.stock > 0 AND (s.caducidad IS NULL OR s.caducidad >= ?)
      ORDER BY p.nombre, s.caducidad IS NULL, s.caducidad, s.lote_id`,
    [botiquinId, hoy]
  );
  return filas.map(f => ({ ...f, quedan: Number(f.quedan) }));
}

module.exports = {
  STOCK_BOTIQUIN,
  WHERE_BOTIQUIN,
  bloquearBotiquin,
  stockLoteBotiquin,
  apuntarBotiquin,
  botiquinesDeAsignacion,
  solapesBotiquin,
  lotesDisponiblesBotiquin,
};
