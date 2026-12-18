/**
 * controllers/ropa.controller.js
 * Ropa del almacén (v66): prendas y movimientos por talla (MAPA_CODIGO.md §2.14).
 *
 * Mismo permiso y mismo 404 que el resto del almacén (almacen.routes.js).
 * El stock no se guarda: es la suma de `cantidad` (con signo) por (prenda,
 * talla). El candado es la fila de la prenda (FOR UPDATE): toda escritura que
 * lee el stock o lo que tiene un empleado la bloquea antes de sumar.
 */

'use strict';

const { query, transaction } = require('../config/database');
const { success, created, error, notFound, paginated } = require('../utils/response.utils');
const { ahora } = require('../utils/fecha.utils');
const { logAudit } = require('../services/auditoria.service');
const { texto, idOpcional, entero } = require('../utils/validacion.utils');
const { TALLAS_ROPA, TIPOS_MOV_ROPA } = require('../config/constants');

const MAX = { nombre: 100, destino: 150, notas: 255 };
const MAX_CANTIDAD = 10000;

const NOMBRE = (a) => `NULLIF(TRIM(CONCAT(COALESCE(${a}.nombre, ''), ' ', COALESCE(${a}.apellidos, ''))), '')`;

async function auditar(req, action, entityType, entityId, details) {
  await logAudit({
    userId:    req.user.id,
    userInfo:  req.user.username,
    action,
    entityType,
    entityId,
    details,
    ip:        req.ip,
    userAgent: req.headers['user-agent'],
  });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function stockVacio() {
  return Object.fromEntries(TALLAS_ROPA.map(t => [t, 0]));
}

/** De filas (id, nombre, activo, talla, stock) a una prenda con las 8 tallas. */
function pivotar(filas) {
  const porId = new Map();
  for (const f of filas) {
    let p = porId.get(f.id);
    if (!p) {
      p = { id: f.id, nombre: f.nombre, activo: Boolean(f.activo), stock: stockVacio(), total: 0 };
      porId.set(f.id, p);
    }
    if (f.talla) {
      const n = Number(f.stock);
      p.stock[f.talla] = n;
      p.total += n;
    }
  }
  return [...porId.values()];
}

async function leerPrendas(conn = null, id = null) {
  const sql = `SELECT p.id, p.nombre, p.activo, m.talla, COALESCE(SUM(m.cantidad), 0) AS stock
                 FROM ropa_prendas p
                 LEFT JOIN ropa_movimientos m ON m.prenda_id = p.id
                ${id ? 'WHERE p.id = ?' : ''}
                GROUP BY p.id, p.nombre, p.activo, m.talla
                ORDER BY p.nombre, p.id`;
  const [filas] = await (conn || { query }).query(sql, id ? [id] : []);
  return pivotar(filas);
}

async function bloquearPrenda(conn, id) {
  const [filas] = await conn.query('SELECT id, nombre, activo FROM ropa_prendas WHERE id = ? FOR UPDATE', [id]);
  return filas[0] || null;
}

/** Siempre después de bloquearPrenda en la misma transacción. */
async function stockTalla(conn, prendaId, talla) {
  const [[f]] = await conn.query(
    'SELECT COALESCE(SUM(cantidad), 0) AS stock FROM ropa_movimientos WHERE prenda_id = ? AND talla = ?',
    [prendaId, talla]
  );
  return Number(f.stock);
}

/** Lo que tiene ahora ese empleado de esa prenda y talla. Solo tras bloquearPrenda. */
async function netoEmpleado(conn, prendaId, talla, empleadoId) {
  const [[f]] = await conn.query(
    `SELECT COALESCE(-SUM(cantidad), 0) AS neto FROM ropa_movimientos
      WHERE prenda_id = ? AND talla = ? AND empleado_id = ? AND tipo IN ('entrega', 'devolucion')`,
    [prendaId, talla, empleadoId]
  );
  return Number(f.neto);
}

async function nombreRepetido(nombre, excepto = null) {
  const [filas] = await query(
    `SELECT id FROM ropa_prendas WHERE nombre = ? AND activo = 1 ${excepto ? 'AND id <> ?' : ''} LIMIT 1`,
    excepto ? [nombre, excepto] : [nombre]
  );
  return filas.length > 0;
}

function leerTalla(v) {
  return typeof v === 'string' && TALLAS_ROPA.includes(v) ? v : null;
}

// ── Prendas ───────────────────────────────────────────────────────────────────

/** GET /almacen/ropa/prendas — todas (activas y retiradas); la pantalla filtra. */
async function listPrendas(req, res, next) {
  try {
    return success(res, { tallas: TALLAS_ROPA, prendas: await leerPrendas() });
  } catch (err) {
    next(err);
  }
}

/** POST /almacen/ropa/prendas */
async function createPrenda(req, res, next) {
  try {
    const nombre = texto(req.body?.nombre);
    if (!nombre) return error(res, 'El nombre es obligatorio', 400);
    if (nombre.length > MAX.nombre) return error(res, `El nombre no puede pasar de ${MAX.nombre} caracteres`, 400);
    if (await nombreRepetido(nombre)) return error(res, `Ya hay una prenda «${nombre}»`, 409);
    const t = ahora();
    const [r] = await query(
      'INSERT INTO ropa_prendas (nombre, created_at, updated_at) VALUES (?, ?, ?)',
      [nombre, t, t]
    );
    await auditar(req, 'create_prenda_ropa', 'ropa_prenda', r.insertId, { nombre });
    const [prenda] = await leerPrendas(null, r.insertId);
    return created(res, prenda, 'Prenda añadida');
  } catch (err) {
    next(err);
  }
}

/** PUT /almacen/ropa/prendas/:id — { nombre?, activo? } */
async function updatePrenda(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Prenda');
    const [antes] = await leerPrendas(null, id);
    if (!antes) return notFound(res, 'Prenda');

    const datos = {};
    if (req.body?.nombre !== undefined) {
      const nombre = texto(req.body.nombre);
      if (!nombre) return error(res, 'El nombre es obligatorio', 400);
      if (nombre.length > MAX.nombre) return error(res, `El nombre no puede pasar de ${MAX.nombre} caracteres`, 400);
      datos.nombre = nombre;
    }
    if (req.body?.activo !== undefined) {
      if (typeof req.body.activo !== 'boolean') return error(res, 'activo tiene que ser verdadero o falso', 400);
      datos.activo = req.body.activo ? 1 : 0;
    }
    const campos = Object.keys(datos);
    if (campos.length === 0) return error(res, 'No hay nada que cambiar', 400);

    const nombreFinal = datos.nombre ?? antes.nombre;
    const activoFinal = datos.activo ?? (antes.activo ? 1 : 0);
    if (activoFinal && (datos.nombre || datos.activo) && await nombreRepetido(nombreFinal, id)) {
      return error(res, `Ya hay una prenda «${nombreFinal}»`, 409);
    }

    await query(
      `UPDATE ropa_prendas SET ${campos.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      [...campos.map(c => datos[c]), ahora(), id]
    );
    const cambios = {};
    for (const c of campos) {
      const previo = c === 'activo' ? (antes.activo ? 1 : 0) : antes[c];
      if (previo !== datos[c]) cambios[c] = { antes: previo, despues: datos[c] };
    }
    if (Object.keys(cambios).length) {
      await auditar(req, 'update_prenda_ropa', 'ropa_prenda', id, { nombre: nombreFinal, cambios });
    }
    const [despues] = await leerPrendas(null, id);
    const mensaje = cambios.activo
      ? (datos.activo ? 'Prenda reactivada' : 'Prenda retirada')
      : 'Prenda guardada';
    return success(res, despues, mensaje);
  } catch (err) {
    next(err);
  }
}

// ── Movimientos ───────────────────────────────────────────────────────────────

/** POST /almacen/ropa/movimientos — entrada, entrega o devolución. */
async function createMovimiento(req, res, next) {
  try {
    const b = req.body || {};
    const tipo = texto(b.tipo);
    if (!['entrada', 'entrega', 'devolucion'].includes(tipo)) return error(res, 'Tipo de movimiento no válido', 400);
    const prendaId = idOpcional(b.prenda_id);
    if (!prendaId) return error(res, 'Falta la prenda', 400);
    const talla = leerTalla(b.talla);
    if (!talla) return error(res, 'Talla no válida', 400);
    const cantidad = entero(b.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(cantidad)) return error(res, `La cantidad tiene que ser un número entero entre 1 y ${MAX_CANTIDAD}`, 400);
    const notas = texto(b.notas);
    if (notas && notas.length > MAX.notas) return error(res, `Las notas no pueden pasar de ${MAX.notas} caracteres`, 400);

    const empleadoId = idOpcional(b.empleado_id);
    const destino = texto(b.destino);
    if (tipo === 'entrada') {
      if (empleadoId !== null || destino) return error(res, 'Una entrada no lleva destinatario', 400);
    } else {
      if (Number.isNaN(empleadoId)) return error(res, 'Empleado no válido', 400);
      if (empleadoId && destino) return error(res, 'O un empleado o un destino, no los dos', 400);
      if (!empleadoId && !destino) {
        return error(res, tipo === 'entrega'
          ? 'Di a quién se entrega: un empleado o un destino'
          : 'Di quién lo devuelve: un empleado o un destino', 400);
      }
      if (destino && destino.length > MAX.destino) return error(res, `El destino no puede pasar de ${MAX.destino} caracteres`, 400);
    }

    const resultado = await transaction(async (conn) => {
      const prenda = await bloquearPrenda(conn, prendaId);
      if (!prenda) return { noExiste: true };
      if (tipo === 'entrada' && !prenda.activo) {
        return { fallo: 'Esa prenda está retirada: reactívala antes de darle entrada', estado: 409 };
      }
      if (tipo === 'entrega') {
        if (empleadoId) {
          const [emp] = await conn.query(
            'SELECT id FROM users WHERE id = ? AND activo = 1 AND deleted_at IS NULL', [empleadoId]);
          if (!emp.length) return { fallo: 'Ese empleado no existe o está de baja', estado: 422 };
        }
        const stock = await stockTalla(conn, prendaId, talla);
        if (cantidad > stock) {
          return { fallo: stock > 0 ? `De esa talla solo quedan ${stock}` : 'De esa talla no queda nada', estado: 409 };
        }
      }
      if (tipo === 'devolucion' && empleadoId) {
        const [emp] = await conn.query('SELECT id FROM users WHERE id = ?', [empleadoId]);
        if (!emp.length) return { fallo: 'Ese empleado no existe', estado: 422 };
        const neto = await netoEmpleado(conn, prendaId, talla, empleadoId);
        if (cantidad > neto) {
          return { fallo: neto > 0 ? `Ese empleado solo tiene ${neto} de esa talla` : 'A ese empleado no le consta ninguna de esa talla', estado: 409 };
        }
      }
      const t = ahora();
      const [r] = await conn.query(
        `INSERT INTO ropa_movimientos (prenda_id, talla, tipo, cantidad, empleado_id, destino, notas, user_id, fecha, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [prendaId, talla, tipo, tipo === 'entrega' ? -cantidad : cantidad,
          tipo === 'entrada' ? null : (empleadoId || null),
          tipo === 'entrada' ? null : (empleadoId ? null : destino),
          notas, req.user.id, t, t]
      );
      return { id: r.insertId };
    });
    if (resultado.noExiste) return notFound(res, 'Prenda');
    if (resultado.fallo) return error(res, resultado.fallo, resultado.estado);

    const [prenda] = await leerPrendas(null, prendaId);
    const mensaje = { entrada: 'Entrada apuntada', entrega: 'Entrega apuntada', devolucion: 'Devolución apuntada' }[tipo];
    return created(res, { id: resultado.id, prenda }, mensaje);
  } catch (err) {
    next(err);
  }
}

/** POST /almacen/ropa/prendas/:id/recuento — { tallas: { M: 3 }, notas? } */
async function recuentoPrenda(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Prenda');
    const notas = texto(req.body?.notas);
    if (notas && notas.length > MAX.notas) return error(res, `Las notas no pueden pasar de ${MAX.notas} caracteres`, 400);
    const crudas = req.body?.tallas;
    if (!crudas || typeof crudas !== 'object' || Array.isArray(crudas)) return error(res, 'No has contado ninguna talla', 400);
    const contadas = new Map();
    for (const [talla, valor] of Object.entries(crudas)) {
      if (!TALLAS_ROPA.includes(talla)) return error(res, `Talla no válida: ${talla}`, 400);
      const real = entero(valor, 0, MAX_CANTIDAD);
      if (Number.isNaN(real)) return error(res, 'Lo contado tiene que ser un número entero, 0 o más', 400);
      contadas.set(talla, real);
    }
    if (contadas.size === 0) return error(res, 'No has contado ninguna talla', 400);

    const resultado = await transaction(async (conn) => {
      const prenda = await bloquearPrenda(conn, id);
      if (!prenda) return { noExiste: true };
      const t = ahora();
      const detalle = [];
      for (const talla of TALLAS_ROPA) {
        if (!contadas.has(talla)) continue;
        const antes = await stockTalla(conn, id, talla);
        const contado = contadas.get(talla);
        const diferencia = contado - antes;
        if (diferencia === 0) continue;
        await conn.query(
          `INSERT INTO ropa_movimientos (prenda_id, talla, tipo, cantidad, notas, user_id, fecha, created_at)
           VALUES (?, ?, 'ajuste', ?, ?, ?, ?, ?)`,
          [id, talla, diferencia, notas || 'Recuento', req.user.id, t, t]
        );
        detalle.push({ talla, antes, contado, diferencia });
      }
      return { prenda, detalle };
    });
    if (resultado.noExiste) return notFound(res, 'Prenda');

    const { prenda, detalle } = resultado;
    if (detalle.length) {
      await auditar(req, 'recuento_ropa', 'ropa_prenda', id, { prenda: prenda.nombre, tallas: detalle });
    }
    const [final] = await leerPrendas(null, id);
    const mensaje = detalle.length === 0
      ? 'El recuento cuadra: no se ha apuntado nada'
      : `Recuento apuntado: ${detalle.length} ${detalle.length === 1 ? 'talla ajustada' : 'tallas ajustadas'}`;
    return success(res, { prenda: final, ajustes: detalle }, mensaje);
  } catch (err) {
    next(err);
  }
}

/** Filtro `empleado`: id positivo u 'otros'. Devuelve { id } | { otros } | { malo }. */
function leerEmpleado(v) {
  const t = texto(Array.isArray(v) ? v[0] : v);
  if (t === null) return {};
  if (t === 'otros') return { otros: true };
  const id = idOpcional(t);
  return id ? { id } : { malo: true };
}

/** GET /almacen/ropa/movimientos?tipo=&empleado=&prenda_id=&page=&limit= */
async function listMovimientos(req, res, next) {
  try {
    const q = req.query || {};
    const page = Math.max(1, entero(q.page, 1, 100000) || 1);
    const limit = Math.min(100, Math.max(1, entero(q.limit, 1, 100) || 50));
    const tipo = texto(Array.isArray(q.tipo) ? q.tipo[0] : q.tipo);
    if (tipo && !TIPOS_MOV_ROPA.includes(tipo)) return error(res, 'Tipo no válido', 400);
    const emp = leerEmpleado(q.empleado);
    if (emp.malo) return error(res, 'Empleado no válido', 400);
    const prenda = idOpcional(q.prenda_id);
    if (Number.isNaN(prenda)) return error(res, 'Filtro no válido', 400);
    const hayEmpleado = Boolean(emp.id || emp.otros);
    if (hayEmpleado && tipo && tipo !== 'entrega' && tipo !== 'devolucion') {
      return error(res, 'El empleado solo vale para entregas y devoluciones', 400);
    }

    const where = [];
    const params = [];
    if (prenda) { where.push('m.prenda_id = ?'); params.push(prenda); }
    if (hayEmpleado) {
      if (tipo) { where.push('m.tipo = ?'); params.push(tipo); }
      else where.push("m.tipo IN ('entrega', 'devolucion')");
      if (emp.id) { where.push('m.empleado_id = ?'); params.push(emp.id); }
      else where.push('m.empleado_id IS NULL');
    } else if (tipo) {
      where.push('m.tipo = ?');
      params.push(tipo);
    }
    const condicion = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [[{ total }]] = await query(`SELECT COUNT(*) AS total FROM ropa_movimientos m ${condicion}`, params);
    const [filas] = await query(
      `SELECT m.id, m.tipo, m.talla, m.cantidad, m.destino, m.notas, m.fecha,
              p.id AS prenda_id, p.nombre AS prenda,
              m.empleado_id, ${NOMBRE('e')} AS empleado, ${NOMBRE('u')} AS usuario
         FROM ropa_movimientos m
         JOIN ropa_prendas p ON p.id = m.prenda_id
         LEFT JOIN users e ON e.id = m.empleado_id
         LEFT JOIN users u ON u.id = m.user_id
        ${condicion}
        ORDER BY m.fecha DESC, m.id DESC
        LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    return paginated(res, { data: filas, total: Number(total), page, limit });
  } catch (err) {
    next(err);
  }
}

/** GET /almacen/ropa/empleados — solo id, nombre y si está activo. */
async function listEmpleados(req, res, next) {
  try {
    const [filas] = await query(
      `SELECT u.id, ${NOMBRE('u')} AS nombre, (u.activo = 1 AND u.deleted_at IS NULL) AS activo
         FROM users u
        WHERE (u.activo = 1 AND u.deleted_at IS NULL)
           OR EXISTS (SELECT 1 FROM ropa_movimientos r WHERE r.empleado_id = u.id)
        ORDER BY u.nombre, u.apellidos, u.id`
    );
    return success(res, filas.map(f => ({ id: f.id, nombre: f.nombre, activo: Boolean(f.activo) })));
  } catch (err) {
    next(err);
  }
}

/** GET /almacen/ropa/entregado?empleado=<id|otros> — lo entregado, devuelto y neto por prenda y talla. */
async function entregado(req, res, next) {
  try {
    const emp = leerEmpleado(req.query?.empleado);
    if (emp.malo || (!emp.id && !emp.otros)) return error(res, 'Empleado no válido', 400);
    const [filas] = await query(
      `SELECT p.id AS prenda_id, p.nombre AS prenda, m.talla,
              SUM(CASE WHEN m.tipo = 'entrega' THEN -m.cantidad ELSE 0 END) AS entregado,
              SUM(CASE WHEN m.tipo = 'devolucion' THEN m.cantidad ELSE 0 END) AS devuelto,
              -SUM(m.cantidad) AS neto
         FROM ropa_movimientos m JOIN ropa_prendas p ON p.id = m.prenda_id
        WHERE m.tipo IN ('entrega', 'devolucion') AND ${emp.id ? 'm.empleado_id = ?' : 'm.empleado_id IS NULL'}
        GROUP BY p.id, p.nombre, m.talla
        ORDER BY p.nombre, p.id, m.talla`,
      emp.id ? [emp.id] : []
    );
    return success(res, filas.map(f => ({
      ...f,
      entregado: Number(f.entregado),
      devuelto: Number(f.devuelto),
      neto: Number(f.neto),
    })));
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listPrendas,
  createPrenda,
  updatePrenda,
  createMovimiento,
  recuentoPrenda,
  listMovimientos,
  listEmpleados,
  entregado,
  pivotar,
};
