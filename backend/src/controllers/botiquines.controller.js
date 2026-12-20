/**
 * controllers/botiquines.controller.js
 * Botiquines (v68, MAPA_CODIGO.md §2.15): altas, stock propio, traspasos con
 * el almacén y asignación a las ambulancias de un trabajo.
 *
 * Admin y gestor (permiso `gestionar_botiquines`, rutas con
 * ocultarSinPermiso). El stock no se guarda: es la suma de los movimientos
 * por (botiquín, lote). Cargar un botiquín es un traspaso: resta del almacén
 * (`salida_botiquin`) y suma al botiquín (`carga`), enlazados. Gastar de un
 * botiquín (gastoServicio.controller) NO toca el almacén.
 *
 * Orden de bloqueo en todo el módulo: asignación → botiquín → lote del almacén.
 */

'use strict';

const { query, transaction } = require('../config/database');
const { success, created, error, notFound, paginated } = require('../utils/response.utils');
const { ahora, fechaEnEspana, diaYHoraEnEspana } = require('../utils/fecha.utils');
const { logAudit } = require('../services/auditoria.service');
const { escaparLike, texto, idOpcional, entero } = require('../utils/validacion.utils');
const { STOCK_LOTES, bloquearLote } = require('../services/material.service');
const S = require('../services/botiquines.service');

const MAX = { nombre: 100, notas: 255, buscar: 100 };
const MAX_CANTIDAD = 100000;
const VEHICULO = `COALESCE(NULLIF(v.alias, ''), SUBSTRING_INDEX(v.matricula, '__del_', 1), 'Solo personal')`;
const ESTADOS_CERRADOS = ['finalizada', 'cancelada'];

async function auditar(req, action, entityId, details) {
  await logAudit({
    userId:    req.user.id,
    userInfo:  req.user.username,
    action,
    entityType: 'botiquin',
    entityId,
    details,
    ip:        req.ip,
    userAgent: req.headers['user-agent'],
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** 'dd/MM HH:mm–HH:mm' (o con la fecha del fin si cambia de día), hora de España. */
function tramoHorario(inicio, fin) {
  const a = diaYHoraEnEspana(new Date(inicio));
  const b = diaYHoraEnEspana(new Date(fin));
  return a.slice(0, 5) === b.slice(0, 5) ? `${a}–${b.slice(6)}` : `${a} – ${b}`;
}

/** «En UVI-07 · TRB-2026-0130, 21/12 08:00–14:00» */
function textoOcupado(s) {
  const donde = [s.ambulancia, s.identificador].filter(Boolean).join(' · ');
  return `En ${donde || 'otra asignación'}, ${tramoHorario(s.fecha_inicio, s.fecha_fin)}`;
}

async function nombreRepetido(nombre, excepto = null) {
  const [filas] = await query(
    `SELECT id FROM botiquines WHERE nombre = ? AND activo = 1 ${excepto ? 'AND id <> ?' : ''} LIMIT 1`,
    excepto ? [nombre, excepto] : [nombre]
  );
  return filas.length > 0;
}

function leerCantidad(v) {
  const n = entero(v, 1, MAX_CANTIDAD);
  return Number.isNaN(n) ? null : n;
}

/** El botiquín con sus totales de stock, o null. */
async function leerBotiquin(id) {
  const hoy = fechaEnEspana();
  const [filas] = await query(
    `SELECT b.id, b.nombre, b.notas, b.activo,
            COALESCE(SUM(CASE WHEN s.stock > 0 THEN s.stock END), 0) AS unidades,
            COALESCE(SUM(s.stock > 0), 0) AS lineas,
            DATE_FORMAT(MIN(CASE WHEN s.stock > 0 THEN s.caducidad END), '%Y-%m-%d') AS proxima_caducidad,
            COALESCE(SUM(s.stock > 0 AND s.caducidad < ?), 0) AS caducados
       FROM botiquines b
       LEFT JOIN (${S.STOCK_BOTIQUIN}) s ON s.botiquin_id = b.id
      WHERE b.id = ?
      GROUP BY b.id`,
    [hoy, id]
  );
  const b = filas[0];
  if (!b) return null;
  return {
    ...b,
    activo: Boolean(b.activo),
    unidades: Number(b.unidades),
    lineas: Number(b.lineas),
    caducados: Number(b.caducados),
  };
}

// ── Botiquines ────────────────────────────────────────────────────────────────

/** GET /botiquines?retirados=1 — la lista con su stock y dónde está cada uno. */
async function listBotiquines(req, res, next) {
  try {
    const hoy = fechaEnEspana();
    const conRetirados = ['1', 'true'].includes(String(req.query?.retirados));
    const [filas] = await query(
      `SELECT b.id, b.nombre, b.notas, b.activo,
              COALESCE(SUM(CASE WHEN s.stock > 0 THEN s.stock END), 0) AS unidades,
              COALESCE(SUM(s.stock > 0), 0) AS lineas,
              DATE_FORMAT(MIN(CASE WHEN s.stock > 0 THEN s.caducidad END), '%Y-%m-%d') AS proxima_caducidad,
              COALESCE(SUM(s.stock > 0 AND s.caducidad < ?), 0) AS caducados
         FROM botiquines b
         LEFT JOIN (${S.STOCK_BOTIQUIN}) s ON s.botiquin_id = b.id
        ${conRetirados ? '' : 'WHERE b.activo = 1'}
        GROUP BY b.id
        ORDER BY b.activo DESC, b.nombre, b.id`,
      [hoy]
    );
    const [abiertas] = await query(
      `SELECT ab.botiquin_id, al.id AS asignacion_id, al.estado, al.fecha_inicio, al.fecha_fin,
              t.id AS trabajo_id, t.identificador, t.nombre AS trabajo, ${VEHICULO} AS ambulancia
         FROM asignacion_botiquines ab
         JOIN asignaciones_libres al ON al.id = ab.asignacion_id
         LEFT JOIN trabajos t ON t.id = al.trabajo_id
         LEFT JOIN vehicles v ON v.id = al.vehicle_id
        WHERE al.deleted_at IS NULL AND al.estado IN ('programada', 'activa')
        ORDER BY al.fecha_inicio, al.id`
    );
    const enServicio = new Map();
    const proxima = new Map();
    for (const a of abiertas) {
      const destino = a.estado === 'activa' ? enServicio : proxima;
      if (!destino.has(a.botiquin_id)) destino.set(a.botiquin_id, a);
    }
    const botiquines = filas.map(b => ({
      ...b,
      activo: Boolean(b.activo),
      unidades: Number(b.unidades),
      lineas: Number(b.lineas),
      caducados: Number(b.caducados),
      en_servicio: enServicio.get(b.id) || null,
      proxima: proxima.get(b.id) || null,
    }));
    return success(res, { botiquines, hoy });
  } catch (err) {
    next(err);
  }
}

/** POST /botiquines — { nombre, notas? } */
async function createBotiquin(req, res, next) {
  try {
    const nombre = texto(req.body?.nombre);
    const notas = texto(req.body?.notas);
    if (!nombre) return error(res, 'El nombre es obligatorio', 400);
    if (nombre.length > MAX.nombre) return error(res, `El nombre no puede pasar de ${MAX.nombre} caracteres`, 400);
    if (notas && notas.length > MAX.notas) return error(res, `Las notas no pueden pasar de ${MAX.notas} caracteres`, 400);
    if (await nombreRepetido(nombre)) return error(res, `Ya hay un botiquín «${nombre}»`, 409);
    const t = ahora();
    const [r] = await query(
      'INSERT INTO botiquines (nombre, notas, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [nombre, notas, req.user.id, t, t]
    );
    await auditar(req, 'create_botiquin', r.insertId, { nombre, notas });
    return created(res, await leerBotiquin(r.insertId), 'Botiquín creado');
  } catch (err) {
    next(err);
  }
}

/** GET /botiquines/:id — la ficha: stock por lote, dónde está y las últimas asignaciones. */
async function getBotiquin(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const botiquin = await leerBotiquin(id);
    if (!botiquin) return notFound(res, 'Botiquín');

    const [stock] = await query(
      `SELECT s.lote_id, s.producto_id, p.nombre, p.presentacion, p.tipo,
              DATE_FORMAT(s.caducidad, '%Y-%m-%d') AS caducidad, s.stock AS cantidad
         FROM (${S.STOCK_BOTIQUIN}) s
         JOIN material_productos p ON p.id = s.producto_id
        WHERE s.botiquin_id = ? AND s.stock <> 0
        ORDER BY p.nombre, s.caducidad IS NULL, s.caducidad, s.lote_id`,
      [id]
    );
    const [todas] = await query(
      `SELECT al.id AS asignacion_id, al.estado, al.fecha_inicio, al.fecha_fin,
              t.id AS trabajo_id, t.identificador, t.nombre AS trabajo, ${VEHICULO} AS ambulancia
         FROM asignacion_botiquines ab
         JOIN asignaciones_libres al ON al.id = ab.asignacion_id
         LEFT JOIN trabajos t ON t.id = al.trabajo_id
         LEFT JOIN vehicles v ON v.id = al.vehicle_id
        WHERE ab.botiquin_id = ? AND al.deleted_at IS NULL
        ORDER BY al.fecha_inicio DESC, al.id DESC
        LIMIT 200`,
      [id]
    );
    const [pendientes] = await query(
      `SELECT ab.asignacion_id FROM asignacion_botiquines ab
         JOIN asignaciones_libres al ON al.id = ab.asignacion_id
        WHERE ab.botiquin_id = ? AND ab.repuesto_at IS NULL AND ${S.WHERE_BOTIQUIN}`,
      [id]
    );
    const porReponer = new Set(pendientes.map(p => p.asignacion_id));
    const conMarca = todas.map(a => ({ ...a, pendiente_reponer: porReponer.has(a.asignacion_id) }));
    const abiertas = conMarca.filter(a => a.estado === 'programada' || a.estado === 'activa');
    const cerradas = conMarca.filter(a => a.estado !== 'programada' && a.estado !== 'activa').slice(0, 10);

    return success(res, {
      ...botiquin,
      stock: stock.map(f => ({ ...f, cantidad: Number(f.cantidad) })),
      asignaciones: [...abiertas, ...cerradas],
      hoy: fechaEnEspana(),
    });
  } catch (err) {
    next(err);
  }
}

/** PUT /botiquines/:id — { nombre?, notas?, activo? } */
async function updateBotiquin(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const b = req.body || {};
    const cambios = {};
    if (b.nombre !== undefined) {
      const nombre = texto(b.nombre);
      if (!nombre) return error(res, 'El nombre es obligatorio', 400);
      if (nombre.length > MAX.nombre) return error(res, `El nombre no puede pasar de ${MAX.nombre} caracteres`, 400);
      cambios.nombre = nombre;
    }
    if (b.notas !== undefined) {
      const notas = texto(b.notas);
      if (notas && notas.length > MAX.notas) return error(res, `Las notas no pueden pasar de ${MAX.notas} caracteres`, 400);
      cambios.notas = notas;
    }
    if (b.activo !== undefined) {
      if (typeof b.activo !== 'boolean') return error(res, 'activo tiene que ser verdadero o falso', 400);
      cambios.activo = b.activo ? 1 : 0;
    }
    if (!Object.keys(cambios).length) return error(res, 'No hay nada que cambiar', 400);

    const resultado = await transaction(async (conn) => {
      const antes = await S.bloquearBotiquin(conn, id);
      if (!antes) return { status: 404, mensaje: 'Botiquín no encontrado' };
      const activoFinal = cambios.activo ?? (antes.activo ? 1 : 0);
      const nombreFinal = cambios.nombre ?? antes.nombre;
      if (activoFinal && (cambios.nombre !== undefined || cambios.activo === 1)) {
        const [rep] = await conn.query(
          'SELECT id FROM botiquines WHERE nombre = ? AND activo = 1 AND id <> ? LIMIT 1',
          [nombreFinal, id]
        );
        if (rep.length) return { status: 409, mensaje: `Ya hay un botiquín «${nombreFinal}»` };
      }
      if (cambios.activo === 0 && antes.activo) {
        const [[con]] = await conn.query(
          `SELECT COUNT(*) AS n FROM (
             SELECT lote_id FROM botiquin_movimientos WHERE botiquin_id = ? GROUP BY lote_id HAVING SUM(cantidad) <> 0
           ) x`,
          [id]
        );
        if (Number(con.n) > 0) {
          return { status: 409, mensaje: 'El botiquín todavía tiene material: devuélvelo al almacén o descártalo antes de retirarlo' };
        }
        const [abiertas] = await conn.query(
          `SELECT al.id FROM asignacion_botiquines ab JOIN asignaciones_libres al ON al.id = ab.asignacion_id
            WHERE ab.botiquin_id = ? AND al.deleted_at IS NULL AND al.estado IN ('programada', 'activa') LIMIT 1`,
          [id]
        );
        if (abiertas.length) {
          return { status: 409, mensaje: 'El botiquín va en una asignación abierta: quítalo del trabajo antes de retirarlo' };
        }
      }
      const campos = Object.keys(cambios);
      await conn.query(
        `UPDATE botiquines SET ${campos.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        [...campos.map(c => cambios[c]), ahora(), id]
      );
      return { antes };
    });
    if (resultado.status) return error(res, resultado.mensaje, resultado.status);

    await auditar(req, 'update_botiquin', id, { nombre: resultado.antes.nombre, cambios });
    return success(res, await leerBotiquin(id), 'Botiquín actualizado');
  } catch (err) {
    next(err);
  }
}

/** GET /botiquines/:id/movimientos?page&limit — el historial, el más reciente primero. */
async function listMovimientos(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const q = req.query || {};
    const page = Math.max(1, entero(q.page, 1, 100000) || 1);
    const limit = Math.min(100, Math.max(1, entero(q.limit, 1, 100) || 50));
    const [existe] = await query('SELECT id FROM botiquines WHERE id = ?', [id]);
    if (!existe[0]) return notFound(res, 'Botiquín');
    const [[{ total }]] = await query('SELECT COUNT(*) AS total FROM botiquin_movimientos WHERE botiquin_id = ?', [id]);
    const [filas] = await query(
      `SELECT bm.id, bm.tipo, bm.cantidad, bm.lote_id, DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad,
              p.id AS producto_id, p.nombre AS producto, p.presentacion, bm.notas, bm.fecha,
              bm.asignacion_id, t.id AS trabajo_id, t.identificador AS trabajo_identificador,
              NULLIF(TRIM(CONCAT(COALESCE(u.nombre, ''), ' ', COALESCE(u.apellidos, ''))), '') AS usuario
         FROM botiquin_movimientos bm
         JOIN material_lotes l ON l.id = bm.lote_id
         JOIN material_productos p ON p.id = l.producto_id
         LEFT JOIN users u ON u.id = bm.user_id
         LEFT JOIN asignaciones_libres al ON al.id = bm.asignacion_id
         LEFT JOIN trabajos t ON t.id = al.trabajo_id
        WHERE bm.botiquin_id = ?
        ORDER BY bm.fecha DESC, bm.id DESC
        LIMIT ? OFFSET ?`,
      [id, limit, (page - 1) * limit]
    );
    return paginated(res, { data: filas, total: Number(total), page, limit });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /botiquines/almacen?buscar= — lotes del almacén con stock y sin caducar,
 * para «Añadir del almacén». Existe aparte porque el gestor no ve /almacen.
 */
async function listAlmacen(req, res, next) {
  try {
    const buscar = texto(Array.isArray(req.query?.buscar) ? req.query.buscar[0] : req.query?.buscar);
    if (buscar && buscar.length > MAX.buscar) return error(res, `La búsqueda no puede pasar de ${MAX.buscar} caracteres`, 400);
    const params = [fechaEnEspana()];
    if (buscar) params.push(`%${escaparLike(buscar)}%`);
    const [filas] = await query(
      `SELECT ls.id AS lote_id, p.id AS producto_id, p.nombre, p.presentacion, p.tipo,
              DATE_FORMAT(ls.caducidad, '%Y-%m-%d') AS caducidad, ls.stock
         FROM (${STOCK_LOTES}) ls
         JOIN material_productos p ON p.id = ls.producto_id
        WHERE ls.stock > 0 AND (ls.caducidad IS NULL OR ls.caducidad >= ?)
          ${buscar ? 'AND p.nombre LIKE ?' : ''}
        ORDER BY p.nombre, ls.caducidad IS NULL, ls.caducidad, ls.id
        LIMIT 100`,
      params
    );
    return success(res, filas.map(f => ({ ...f, stock: Number(f.stock) })));
  } catch (err) {
    next(err);
  }
}

// ── Stock: traspasos, descartes y recuentos ───────────────────────────────────

/** POST /botiquines/:id/carga — { lote_id, cantidad }: del almacén al botiquín. */
async function cargar(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const loteId = idOpcional(req.body?.lote_id);
    if (!loteId) return error(res, 'Falta el lote del que sale', 400);
    const cantidad = leerCantidad(req.body?.cantidad);
    if (!cantidad) return error(res, `La cantidad tiene que ser un número entero entre 1 y ${MAX_CANTIDAD}`, 400);

    const hoy = fechaEnEspana();
    const t = ahora();
    const r = await transaction(async (conn) => {
      const botiquin = await S.bloquearBotiquin(conn, id);
      if (!botiquin) return { status: 404, mensaje: 'Botiquín no encontrado' };
      if (!botiquin.activo) return { status: 409, mensaje: 'Ese botiquín está retirado' };
      const lote = await bloquearLote(conn, loteId);
      if (!lote) return { status: 404, mensaje: 'Lote no encontrado' };
      if (!lote.activo) return { status: 409, mensaje: 'Ese producto está retirado del almacén' };
      if (cantidad > lote.stock) {
        return {
          status: 409,
          mensaje: lote.stock > 0 ? `De ese lote solo quedan ${lote.stock} en el almacén` : 'De ese lote no queda nada en el almacén',
        };
      }
      if (lote.caducidad && lote.caducidad < hoy) return { status: 409, mensaje: 'Ese lote está caducado' };
      const notas = `Botiquín ${botiquin.nombre}`.slice(0, 255);
      const [m] = await conn.query(
        `INSERT INTO material_movimientos (lote_id, tipo, cantidad, botiquin_id, notas, user_id, fecha, created_at)
         VALUES (?, 'salida_botiquin', ?, ?, ?, ?, ?, ?)`,
        [loteId, -cantidad, id, notas, req.user.id, t, t]
      );
      await S.apuntarBotiquin(conn, {
        botiquinId: id, loteId, tipo: 'carga', cantidad, materialMovimientoId: m.insertId,
        notas: 'Del almacén', userId: req.user.id,
      });
      return { botiquin, lote };
    });
    if (r.status) return error(res, r.mensaje, r.status);

    await auditar(req, 'botiquin_carga', id, {
      botiquin: r.botiquin.nombre, producto: r.lote.nombre, lote_id: loteId, caducidad: r.lote.caducidad, cantidad,
    });
    return created(res, await leerBotiquin(id), 'Material añadido al botiquín');
  } catch (err) {
    next(err);
  }
}

/** POST /botiquines/:id/devolucion — { lote_id, cantidad }: del botiquín al almacén. */
async function devolver(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const loteId = idOpcional(req.body?.lote_id);
    if (!loteId) return error(res, 'Falta el lote', 400);
    const cantidad = leerCantidad(req.body?.cantidad);
    if (!cantidad) return error(res, `La cantidad tiene que ser un número entero entre 1 y ${MAX_CANTIDAD}`, 400);

    const t = ahora();
    const r = await transaction(async (conn) => {
      const botiquin = await S.bloquearBotiquin(conn, id);
      if (!botiquin) return { status: 404, mensaje: 'Botiquín no encontrado' };
      const lote = await S.stockLoteBotiquin(conn, id, loteId);
      if (!lote) return { status: 404, mensaje: 'Lote no encontrado' };
      if (cantidad > lote.stock) {
        return {
          status: 409,
          mensaje: lote.stock > 0 ? `Del lote solo quedan ${lote.stock} en el botiquín` : 'Del lote no queda nada en el botiquín',
        };
      }
      const [m] = await conn.query(
        `INSERT INTO material_movimientos (lote_id, tipo, cantidad, botiquin_id, notas, user_id, fecha, created_at)
         VALUES (?, 'devolucion_botiquin', ?, ?, ?, ?, ?, ?)`,
        [loteId, cantidad, id, `Botiquín ${botiquin.nombre}`.slice(0, 255), req.user.id, t, t]
      );
      await S.apuntarBotiquin(conn, {
        botiquinId: id, loteId, tipo: 'devolucion', cantidad: -cantidad, materialMovimientoId: m.insertId,
        notas: 'Devuelto al almacén', userId: req.user.id,
      });
      return { botiquin, lote };
    });
    if (r.status) return error(res, r.mensaje, r.status);

    await auditar(req, 'botiquin_devolucion', id, {
      botiquin: r.botiquin.nombre, producto: r.lote.nombre, lote_id: loteId, cantidad,
    });
    return success(res, await leerBotiquin(id), 'Material devuelto al almacén');
  } catch (err) {
    next(err);
  }
}

/** POST /botiquines/:id/descarte — { lote_id, cantidad, notas }: caducado, roto… Solo baja el botiquín. */
async function descartar(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const loteId = idOpcional(req.body?.lote_id);
    if (!loteId) return error(res, 'Falta el lote', 400);
    const cantidad = leerCantidad(req.body?.cantidad);
    if (!cantidad) return error(res, `La cantidad tiene que ser un número entero entre 1 y ${MAX_CANTIDAD}`, 400);
    const notas = texto(req.body?.notas);
    if (!notas) return error(res, 'Di el motivo del descarte', 400);
    if (notas.length > MAX.notas) return error(res, `El motivo no puede pasar de ${MAX.notas} caracteres`, 400);

    const r = await transaction(async (conn) => {
      const botiquin = await S.bloquearBotiquin(conn, id);
      if (!botiquin) return { status: 404, mensaje: 'Botiquín no encontrado' };
      const lote = await S.stockLoteBotiquin(conn, id, loteId);
      if (!lote) return { status: 404, mensaje: 'Lote no encontrado' };
      if (cantidad > lote.stock) {
        return {
          status: 409,
          mensaje: lote.stock > 0 ? `Del lote solo quedan ${lote.stock} en el botiquín` : 'Del lote no queda nada en el botiquín',
        };
      }
      await S.apuntarBotiquin(conn, {
        botiquinId: id, loteId, tipo: 'descarte', cantidad: -cantidad, notas, userId: req.user.id,
      });
      return { botiquin, lote };
    });
    if (r.status) return error(res, r.mensaje, r.status);

    await auditar(req, 'botiquin_descarte', id, {
      botiquin: r.botiquin.nombre, producto: r.lote.nombre, lote_id: loteId, cantidad, motivo: notas,
    });
    return success(res, await leerBotiquin(id), 'Descarte apuntado');
  } catch (err) {
    next(err);
  }
}

/** POST /botiquines/:id/recuento — { lote_id, cantidad_real, notas? }: ajuste por la diferencia. */
async function recontar(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Botiquín');
    const loteId = idOpcional(req.body?.lote_id);
    if (!loteId) return error(res, 'Falta el lote', 400);
    const real = entero(req.body?.cantidad_real, 0, MAX_CANTIDAD);
    if (Number.isNaN(real)) return error(res, `La cantidad contada tiene que ser un número entero entre 0 y ${MAX_CANTIDAD}`, 400);
    const notas = texto(req.body?.notas);
    if (notas && notas.length > MAX.notas) return error(res, `Las notas no pueden pasar de ${MAX.notas} caracteres`, 400);

    const r = await transaction(async (conn) => {
      const botiquin = await S.bloquearBotiquin(conn, id);
      if (!botiquin) return { status: 404, mensaje: 'Botiquín no encontrado' };
      const lote = await S.stockLoteBotiquin(conn, id, loteId);
      if (!lote) return { status: 404, mensaje: 'Lote no encontrado' };
      // El material entra en el botiquín solo por traspaso del almacén: el
      // recuento ajusta lotes que ya han estado en él, no crea stock nuevo.
      const [[hist]] = await conn.query(
        'SELECT COUNT(*) AS n FROM botiquin_movimientos WHERE botiquin_id = ? AND lote_id = ?', [id, loteId]
      );
      if (!Number(hist.n)) return { status: 409, mensaje: 'Ese lote no ha estado en el botiquín: añádelo desde el almacén' };
      const diferencia = real - lote.stock;
      if (diferencia !== 0) {
        await S.apuntarBotiquin(conn, {
          botiquinId: id, loteId, tipo: 'ajuste', cantidad: diferencia,
          notas: notas || 'Recuento', userId: req.user.id,
        });
      }
      return { botiquin, lote, diferencia };
    });
    if (r.status) return error(res, r.mensaje, r.status);

    if (r.diferencia !== 0) {
      await auditar(req, 'botiquin_recuento', id, {
        botiquin: r.botiquin.nombre, producto: r.lote.nombre, lote_id: loteId,
        antes: r.lote.stock, despues: real, diferencia: r.diferencia,
      });
    }
    return success(res, await leerBotiquin(id), r.diferencia === 0 ? 'La cantidad ya cuadraba' : 'Recuento apuntado');
  } catch (err) {
    next(err);
  }
}

// ── Asignación a las ambulancias de un trabajo ────────────────────────────────

/**
 * GET /botiquines/para-asignacion/:asignacionId — los botiquines activos para
 * el selector: `ya_lleva` y `ocupado` (texto de dónde está si choca la hora).
 */
async function paraAsignacion(req, res, next) {
  try {
    const asignacionId = idOpcional(req.params.asignacionId);
    if (!asignacionId) return notFound(res, 'Asignación');
    const [asigs] = await query(
      'SELECT id, tramo_de, fecha_inicio, fecha_fin FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL',
      [asignacionId]
    );
    if (!asigs[0]) return notFound(res, 'Asignación');
    const [botiquines] = await query('SELECT id, nombre FROM botiquines WHERE activo = 1 ORDER BY nombre, id');
    const [llevados] = await query('SELECT botiquin_id FROM asignacion_botiquines WHERE asignacion_id = ?', [asignacionId]);
    const yaLleva = new Set(llevados.map(l => l.botiquin_id));
    const data = [];
    for (const b of botiquines) {
      let ocupado = null;
      if (!yaLleva.has(b.id)) {
        const solapes = await S.solapesBotiquin({ query }, b.id, asigs[0]);
        if (solapes[0]) ocupado = textoOcupado(solapes[0]);
      }
      data.push({ id: b.id, nombre: b.nombre, ya_lleva: yaLleva.has(b.id), ocupado });
    }
    return success(res, data);
  } catch (err) {
    next(err);
  }
}

/** POST /botiquines/asignaciones/:asignacionId — { botiquin_id }: el botiquín va en esa ambulancia. */
async function asignar(req, res, next) {
  try {
    const asignacionId = idOpcional(req.params.asignacionId);
    if (!asignacionId) return notFound(res, 'Asignación');
    const botiquinId = idOpcional(req.body?.botiquin_id);
    if (!botiquinId) return error(res, 'Falta el botiquín', 400);

    const r = await transaction(async (conn) => {
      const [asigs] = await conn.query(
        `SELECT id, trabajo_id, estado, tramo_de, fecha_inicio, fecha_fin
           FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
        [asignacionId]
      );
      const asig = asigs[0];
      if (!asig) return { status: 404, mensaje: 'Asignación no encontrada' };
      if (asig.tramo_de) return { status: 400, mensaje: 'Los botiquines van en la ambulancia de la salida' };
      if (ESTADOS_CERRADOS.includes(asig.estado)) return { status: 409, mensaje: 'Esa asignación ya está cerrada' };
      const botiquin = await S.bloquearBotiquin(conn, botiquinId);
      if (!botiquin) return { status: 404, mensaje: 'Botiquín no encontrado' };
      if (!botiquin.activo) return { status: 409, mensaje: 'Ese botiquín está retirado' };
      const solapes = await S.solapesBotiquin(conn, botiquinId, asig);
      if (solapes[0]) return { status: 409, mensaje: `El botiquín «${botiquin.nombre}» ya va: ${textoOcupado(solapes[0])}` };
      // El candado del botiquín serializa: mirar antes basta, sin INSERT IGNORE
      // (que se tragaría cualquier otro error como «ya iba»).
      const [ya] = await conn.query(
        'SELECT 1 FROM asignacion_botiquines WHERE asignacion_id = ? AND botiquin_id = ?', [asignacionId, botiquinId]
      );
      if (ya[0]) return { botiquin, asig, nuevo: false };
      await conn.query(
        'INSERT INTO asignacion_botiquines (asignacion_id, botiquin_id, asignado_por, created_at) VALUES (?, ?, ?, ?)',
        [asignacionId, botiquinId, req.user.id, ahora()]
      );
      return { botiquin, asig, nuevo: true };
    });
    if (r.status) return error(res, r.mensaje, r.status);

    if (r.nuevo) {
      await auditar(req, 'asignar_botiquin', botiquinId, {
        botiquin: r.botiquin.nombre, asignacion_id: asignacionId, trabajo_id: r.asig.trabajo_id,
      });
    }
    return success(res, { botiquines: await S.botiquinesDeAsignacion({ query }, asignacionId) },
      r.nuevo ? 'Botiquín añadido' : 'Ese botiquín ya iba en la ambulancia');
  } catch (err) {
    next(err);
  }
}

/** DELETE /botiquines/asignaciones/:asignacionId/:botiquinId — lo quita de la ambulancia. */
async function quitar(req, res, next) {
  try {
    const asignacionId = idOpcional(req.params.asignacionId);
    const botiquinId = idOpcional(req.params.botiquinId);
    if (!asignacionId) return notFound(res, 'Asignación');
    if (!botiquinId) return notFound(res, 'Botiquín');

    const r = await transaction(async (conn) => {
      const [asigs] = await conn.query(
        'SELECT id, trabajo_id, estado FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [asignacionId]
      );
      const asig = asigs[0];
      if (!asig) return { status: 404, mensaje: 'Asignación no encontrada' };
      if (ESTADOS_CERRADOS.includes(asig.estado)) return { status: 409, mensaje: 'Esa asignación ya está cerrada' };
      const botiquin = await S.bloquearBotiquin(conn, botiquinId);
      if (!botiquin) return { status: 404, mensaje: 'Botiquín no encontrado' };
      const [lleva] = await conn.query(
        'SELECT id FROM asignacion_botiquines WHERE asignacion_id = ? AND botiquin_id = ?',
        [asignacionId, botiquinId]
      );
      if (!lleva[0]) return { status: 404, mensaje: 'Ese botiquín no iba en esa ambulancia' };
      const [gasto] = await conn.query(
        'SELECT id FROM asignacion_gasto_tandas WHERE asignacion_id = ? AND botiquin_id = ? LIMIT 1',
        [asignacionId, botiquinId]
      );
      if (gasto[0]) {
        return { status: 409, mensaje: `De «${botiquin.nombre}» ya se ha apuntado gasto en esta asignación: no se puede quitar` };
      }
      await conn.query('DELETE FROM asignacion_botiquines WHERE id = ?', [lleva[0].id]);
      return { botiquin, asig };
    });
    if (r.status) return error(res, r.mensaje, r.status);

    await auditar(req, 'quitar_botiquin', botiquinId, {
      botiquin: r.botiquin.nombre, asignacion_id: asignacionId, trabajo_id: r.asig.trabajo_id,
    });
    return success(res, { botiquines: await S.botiquinesDeAsignacion({ query }, asignacionId) }, 'Botiquín quitado');
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listBotiquines,
  createBotiquin,
  getBotiquin,
  updateBotiquin,
  listMovimientos,
  listAlmacen,
  cargar,
  devolver,
  descartar,
  recontar,
  paraAsignacion,
  asignar,
  quitar,
};
