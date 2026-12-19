/**
 * services/medicacion.service.js
 * SQL y reglas compartidas de la medicación de ambulancias y Enfermería
 * (MAPA_CODIGO.md §2.13): la suma de stock, el bloqueo de lote, el único
 * INSERT de movimientos, el reparto de una reposición y los avisos.
 *
 * Como en el almacén, el stock NO se guarda: es la suma de `cantidad` (con
 * signo) de los movimientos de cada lote.
 *
 * No importa ningún controlador (lo usan el controlador y la migración v60).
 */

'use strict';

const { query } = require('../config/database');
const { ahora } = require('../utils/fecha.utils');
const { MEDICACION_DIAS_AVISO } = require('../config/constants');

const TIPOS_DESCARTE = ['descarte_caducidad', 'descarte_otro'];
const DESCARTES_SQL = TIPOS_DESCARTE.map(t => `'${t}'`).join(', ');

// Una ubicación cuenta si está activa y, si es un vehículo, no está dado de
// baja (borrado lógico): su historial sigue en BD pero no sale en ningún sitio.
const FROM_UBICACIONES = `FROM medicacion_ubicaciones u LEFT JOIN vehicles v ON v.id = u.vehicle_id`;
const UBICACION_ACTIVA = `u.activa = 1 AND (u.vehicle_id IS NULL OR v.deleted_at IS NULL)`;
// Ampulario: su propio `nombre` (v64). Ambulancia: alias o matrícula.
const NOMBRE_UBICACION = `CASE WHEN u.tipo = 'enfermeria' THEN 'Enfermería'
       WHEN u.tipo = 'ampulario' THEN u.nombre
       ELSE COALESCE(NULLIF(v.alias, ''), SUBSTRING_INDEX(v.matricula, '__del_', 1)) END`;

// Stock por lote. Un lote sin movimientos da 0, no NULL.
const STOCK_LOTES_MED = `SELECT l.id, l.ubicacion_id, l.medicamento_id, l.caducidad, COALESCE(SUM(m.cantidad), 0) AS stock
                           FROM medicacion_lotes l
                           LEFT JOIN medicacion_movimientos m ON m.lote_id = l.id
                          GROUP BY l.id, l.ubicacion_id, l.medicamento_id, l.caducidad`;

/**
 * ¿Este alias es una VAL o una VIR? Solo lo mira la migración: se quitan los
 * caracteres que no son letra ni número, se pasa a mayúsculas y se mira si
 * empieza por VAL o VIR («V.A.L.» → VAL, «V.I.R.-01» → VIR01).
 * Riesgo aceptado: «VALDEMORO» también caería.
 */
function esValVir(alias) {
  if (alias === undefined || alias === null) return false;
  const limpio = String(alias).replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
  return limpio.startsWith('VAL') || limpio.startsWith('VIR');
}

/** 'YYYY-MM-DD' + n días, en calendario (sin zonas). */
function sumarDias(fecha, dias) {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/**
 * Estado de un lote por su caducidad. Caducado = caducidad < hoy: vale hasta
 * el final del día que marca. `ok` = más allá del aviso.
 */
function estadoLote(caducidad, hoy, dias = MEDICACION_DIAS_AVISO) {
  if (!caducidad) return 'sin_fecha';
  if (caducidad < hoy) return 'caducado';
  if (caducidad <= sumarDias(hoy, dias)) return 'pronto';
  return 'ok';
}

/**
 * Stock del lote bloqueándolo hasta el fin de la transacción. null si no
 * existe. Trae también la ubicación y el medicamento para los mensajes.
 */
async function bloquearLoteMed(conn, loteId) {
  const [lotes] = await conn.query(
    `SELECT l.id, l.ubicacion_id, l.medicamento_id, DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad,
            m.nombre, m.tipo_dosis
       FROM medicacion_lotes l JOIN medicamentos m ON m.id = l.medicamento_id
      WHERE l.id = ? FOR UPDATE`,
    [loteId]
  );
  if (!lotes[0]) return null;
  // FOR SHARE: lectura actual, no la foto de REPEATABLE READ. Con dos lotes
  // en la misma transacción (gasto v67), la foto se fija en el primer SUM y el
  // segundo no vería el `uso` que otra transacción confirmó mientras se esperaba
  // el bloqueo del lote: el stock podría quedar negativo.
  const [suma] = await conn.query(
    'SELECT COALESCE(SUM(cantidad), 0) AS stock FROM medicacion_movimientos WHERE lote_id = ? FOR SHARE',
    [loteId]
  );
  return { ...lotes[0], stock: Number(suma[0].stock) };
}

/**
 * EL único INSERT en medicacion_movimientos. `cantidad` va con signo.
 * Devuelve el id del movimiento.
 */
async function apuntar(conn, { loteId, tipo, cantidad, notas = null, reponeId = null, relacionadoId = null, userId = null }) {
  const t = ahora();
  const [r] = await conn.query(
    `INSERT INTO medicacion_movimientos
       (lote_id, tipo, cantidad, notas, repone_id, relacionado_id, user_id, fecha, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [loteId, tipo, cantidad, notas, reponeId, relacionadoId, userId, t, t]
  );
  return r.insertId;
}

/**
 * El lote (ubicación, medicamento, caducidad), creándolo si no existe. Sin el
 * `id = LAST_INSERT_ID(id)` el insertId no daría el lote que ya estaba.
 * No se nombra `cad_clave` (columna generada).
 */
async function loteDe(conn, ubicacionId, medicamentoId, caducidad) {
  const [r] = await conn.query(
    `INSERT INTO medicacion_lotes (medicamento_id, ubicacion_id, caducidad, created_at)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
    [medicamentoId, ubicacionId, caducidad || null, ahora()]
  );
  return r.insertId;
}

/**
 * Reparte `cantidad` entre los descartes pendientes, del más antiguo al más
 * nuevo (el orden en que llegan). Lo que sobra va sin enlace (reposición por
 * mínimo). Pura: no toca la BD.
 * @param {{id:number, pendiente:number}[]} descartes
 * @returns {{reparto:{descarteId:number, cantidad:number}[], sobrante:number}}
 */
function repartirReposicion(descartes, cantidad) {
  let resto = cantidad;
  const reparto = [];
  for (const d of descartes) {
    if (resto <= 0) break;
    if (d.pendiente <= 0) continue;
    const parte = Math.min(d.pendiente, resto);
    reparto.push({ descarteId: d.id, cantidad: parte });
    resto -= parte;
  }
  return { reparto, sobrante: resto };
}

/**
 * Pendiente de un descarte: lo descartado menos lo repuesto con su repone_id;
 * 0 si está cerrado sin reponer. `cantidad` viene con signo (negativa).
 */
function pendienteDeDescarte({ cantidad, repuesto = 0, cierre_at = null }) {
  if (cierre_at) return 0;
  return Math.max(0, -Number(cantidad) - Number(repuesto || 0));
}

/**
 * Junta los descartes pendientes y las ubicaciones bajo mínimo en una tarjeta
 * por (ubicación, medicamento). `sugerido` = máx(suma de pendientes, mínimo −
 * stock válido). Pura.
 */
function agruparPendientes(descartes, bajos) {
  const mapa = new Map();
  const tarjeta = (f) => {
    const clave = `${f.ubicacion_id}-${f.medicamento_id}`;
    if (!mapa.has(clave)) {
      mapa.set(clave, {
        ubicacion_id: f.ubicacion_id,
        ubicacion: f.ubicacion,
        ubicacion_tipo: f.ubicacion_tipo,
        medicamento_id: f.medicamento_id,
        medicamento: f.medicamento,
        tipo_dosis: f.tipo_dosis,
        descartes: [],
        bajo_minimo: null,
        total_pendiente: 0,
        sugerido: 0,
      });
    }
    return mapa.get(clave);
  };
  for (const d of descartes) {
    const t = tarjeta(d);
    t.descartes.push({
      id: d.id, fecha: d.fecha, tipo: d.tipo, descartado: Number(d.descartado),
      pendiente: Number(d.pendiente), user: d.usuario || null, caducidad: d.caducidad || null,
    });
    t.total_pendiente += Number(d.pendiente);
  }
  for (const b of bajos) {
    const t = tarjeta(b);
    t.bajo_minimo = { stock_valido: Number(b.stock_valido), minimo: Number(b.minimo) };
  }
  const tarjetas = [...mapa.values()];
  for (const t of tarjetas) {
    const falta = t.bajo_minimo ? t.bajo_minimo.minimo - t.bajo_minimo.stock_valido : 0;
    t.sugerido = Math.max(t.total_pendiente, falta, 0);
  }
  return tarjetas.sort((a, b) =>
    String(a.ubicacion).localeCompare(String(b.ubicacion), 'es', { numeric: true }) ||
    String(a.medicamento).localeCompare(String(b.medicamento), 'es'));
}

const USUARIO = (alias) =>
  `COALESCE(NULLIF(TRIM(CONCAT(COALESCE(${alias}.nombre, ''), ' ', COALESCE(${alias}.apellidos, ''))), ''), ${alias}.username)`;

/**
 * Lo pendiente de reponer, por (ubicación, medicamento):
 *  - descartes con algo sin reponer y sin cerrar;
 *  - «bajo mínimo»: ubicaciones con `usa_minimo` que YA tienen lotes (una
 *    ubicación sin cargar no está «bajo mínimo»: está sin cargar), cuyo stock
 *    válido (sin caducados; los «Sin fecha» cuentan) < mínimo del medicamento.
 * @param {{ubicacionId?:number}} filtro
 * @param {string} hoy 'YYYY-MM-DD' (fechaEnEspana)
 */
async function pendientesReponer(filtro, hoy) {
  const ubic = filtro && filtro.ubicacionId ? filtro.ubicacionId : null;
  const filtroUbic = ubic ? ' AND u.id = ?' : '';
  const pUbic = ubic ? [ubic] : [];

  const [descartes] = await query(
    `SELECT d.id, d.fecha, d.tipo, -d.cantidad AS descartado,
            -d.cantidad - COALESCE((SELECT SUM(r.cantidad) FROM medicacion_movimientos r WHERE r.repone_id = d.id), 0) AS pendiente,
            DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad,
            u.id AS ubicacion_id, u.tipo AS ubicacion_tipo, ${NOMBRE_UBICACION} AS ubicacion,
            m.id AS medicamento_id, m.nombre AS medicamento, m.tipo_dosis,
            ${USUARIO('us')} AS usuario
       FROM medicacion_movimientos d
       JOIN medicacion_lotes l ON l.id = d.lote_id
       JOIN medicacion_ubicaciones u ON u.id = l.ubicacion_id
       LEFT JOIN vehicles v ON v.id = u.vehicle_id
       JOIN medicamentos m ON m.id = l.medicamento_id
       LEFT JOIN users us ON us.id = d.user_id
      WHERE d.tipo IN (${DESCARTES_SQL}) AND d.cierre_at IS NULL
        AND ${UBICACION_ACTIVA}${filtroUbic}
      ORDER BY d.fecha, d.id`,
    pUbic
  );

  const [bajos] = await query(
    `SELECT u.id AS ubicacion_id, u.tipo AS ubicacion_tipo, ${NOMBRE_UBICACION} AS ubicacion,
            m.id AS medicamento_id, m.nombre AS medicamento, m.tipo_dosis, m.minimo_ambulancia AS minimo,
            COALESCE((SELECT SUM(mm.cantidad)
                        FROM medicacion_lotes l JOIN medicacion_movimientos mm ON mm.lote_id = l.id
                       WHERE l.ubicacion_id = u.id AND l.medicamento_id = m.id
                         AND (l.caducidad IS NULL OR l.caducidad >= ?)), 0) AS stock_valido
       ${FROM_UBICACIONES}
       JOIN medicamentos m ON m.activo = 1 AND m.minimo_ambulancia > 0
      WHERE ${UBICACION_ACTIVA} AND u.usa_minimo = 1${filtroUbic}
        AND EXISTS (SELECT 1 FROM medicacion_lotes lx WHERE lx.ubicacion_id = u.id)
      ORDER BY u.id, m.nombre`,
    [hoy, ...pUbic]
  );

  return agruparPendientes(
    descartes.filter(d => Number(d.pendiente) > 0),
    bajos.filter(b => Number(b.stock_valido) < Number(b.minimo))
  );
}

/**
 * Los números del menú y de las pestañas de Almacén: lotes con existencias
 * caducados / por caducar / sin fecha (de las ubicaciones activas) y tarjetas
 * pendientes de reponer.
 */
async function contarAvisos(hoy) {
  const limite = sumarDias(hoy, MEDICACION_DIAS_AVISO);
  const [[fila]] = await query(
    `SELECT COALESCE(SUM(ls.caducidad IS NOT NULL AND ls.caducidad < ?), 0) AS caducados,
            COALESCE(SUM(ls.caducidad IS NOT NULL AND ls.caducidad >= ? AND ls.caducidad <= ?), 0) AS por_caducar,
            COALESCE(SUM(ls.caducidad IS NULL), 0) AS sin_fecha
       ${FROM_UBICACIONES}
       JOIN (${STOCK_LOTES_MED}) ls ON ls.ubicacion_id = u.id AND ls.stock > 0
      WHERE ${UBICACION_ACTIVA}`,
    [hoy, hoy, limite]
  );
  const pendientes = await pendientesReponer({}, hoy);
  return {
    caducados: Number(fila?.caducados || 0),
    por_caducar: Number(fila?.por_caducar || 0),
    sin_fecha: Number(fila?.sin_fecha || 0),
    pendientes_reponer: pendientes.length,
    dias_aviso: MEDICACION_DIAS_AVISO,
  };
}

module.exports = {
  TIPOS_DESCARTE,
  DESCARTES_SQL,
  FROM_UBICACIONES,
  UBICACION_ACTIVA,
  NOMBRE_UBICACION,
  STOCK_LOTES_MED,
  USUARIO,
  esValVir,
  sumarDias,
  estadoLote,
  bloquearLoteMed,
  apuntar,
  loteDe,
  repartirReposicion,
  pendienteDeDescarte,
  agruparPendientes,
  pendientesReponer,
  contarAvisos,
};
