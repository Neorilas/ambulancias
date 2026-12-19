/**
 * controllers/medicacion.controller.js
 * Medicación de las ambulancias y de Enfermería (MAPA_CODIGO.md §2.13):
 * catálogo, ubicaciones, lotes con caducidad, descarte y reposición.
 *
 * Solo administradores y superadmin y oculto para el resto (las rutas están en
 * almacen.routes.js, que ya responde 404 a quien no tiene gestionar_almacen).
 *
 * El stock NO se guarda: es la suma de los movimientos de cada lote. Toda
 * resta va tras el FOR UPDATE del lote y nunca lo deja en negativo; corregir
 * es apuntar un ajuste. Las fechas salen de ahora() y «hoy» de
 * fechaEnEspana(): nunca NOW() ni CURDATE().
 */

'use strict';

const { query, transaction } = require('../config/database');
const { success, created, error, notFound, paginated } = require('../utils/response.utils');
const { ahora, fechaEnEspana, instanteEnEspana } = require('../utils/fecha.utils');
const { logAudit } = require('../services/auditoria.service');
const { TIPOS_DOSIS, TIPOS_MOV_MEDICACION, MEDICACION_DIAS_AVISO } = require('../config/constants');
const { caducidadValida, entero, texto, idOpcional, escaparLike } = require('../utils/validacion.utils');
const S = require('../services/medicacion.service');

const MAX = { nombre: 150, notas: 255, motivo: 255 };
const MAX_CANTIDAD = 100000;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const ESTADOS_CADUCIDAD = ['caducado', 'pronto', 'sin_fecha'];
// Filtros «de grupo» del historial: un nombre que junta varios tipos.
const GRUPOS_TIPO = {
  descartes: ['descarte_caducidad', 'descarte_otro'],
  reposiciones: ['reposicion'],
  usos: ['uso'],
  traslados: ['traslado_salida', 'traslado_entrada'],
  altas: ['alta', 'carga_inicial'],
  ajustes: ['ajuste', 'cambio_fecha'],
};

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

/** Primer valor de un parámetro de query (puede llegar repetido). */
function un(v) {
  return texto(Array.isArray(v) ? v[0] : v);
}

function notasValidas(req, res) {
  const notas = texto(req.body?.notas);
  if (notas && notas.length > MAX.notas) {
    error(res, `Las notas no pueden pasar de ${MAX.notas} caracteres`, 400);
    return { fallo: true };
  }
  return { notas };
}

// ── Catálogo ──────────────────────────────────────────────────────────────────

/** GET /almacen/medicamentos — el catálogo entero (son unas decenas). */
async function listMedicamentos(req, res, next) {
  try {
    const [filas] = await query(
      `SELECT id, nombre, tipo_dosis, es_suero, minimo_ambulancia, activo
         FROM medicamentos ORDER BY nombre, tipo_dosis`
    );
    return success(res, filas.map(f => ({
      ...f, minimo_ambulancia: Number(f.minimo_ambulancia), activo: Boolean(f.activo), es_suero: Boolean(Number(f.es_suero)),
    })));
  } catch (err) {
    next(err);
  }
}

/** Valida nombre, tipo y mínimo de un medicamento; `parcial` deja pasar lo que no viene. */
function datosMedicamento(body, parcial) {
  const out = {};
  if (!parcial || body?.nombre !== undefined) {
    const nombre = texto(body?.nombre);
    if (!nombre) return { fallo: 'El nombre es obligatorio' };
    if (nombre.length > MAX.nombre) return { fallo: `El nombre no puede pasar de ${MAX.nombre} caracteres` };
    out.nombre = nombre;
  }
  if (!parcial || body?.tipo_dosis !== undefined) {
    if (!TIPOS_DOSIS.includes(body?.tipo_dosis)) return { fallo: 'Tipo de dosis no válido' };
    out.tipo_dosis = body.tipo_dosis;
  }
  if (!parcial || body?.minimo_ambulancia !== undefined) {
    const minimo = body?.minimo_ambulancia === undefined || body?.minimo_ambulancia === ''
      ? 0 : entero(body.minimo_ambulancia, 0, 1000);
    if (Number.isNaN(minimo)) return { fallo: 'El mínimo tiene que ser un número entero, 0 o más' };
    out.minimo_ambulancia = minimo;
  }
  if (body?.activo !== undefined) {
    if (typeof body.activo !== 'boolean') return { fallo: 'activo tiene que ser verdadero o falso' };
    out.activo = body.activo ? 1 : 0;
  }
  // «Suero» (v67): va en el desplegable «Sueros» del gasto en la asignación.
  // Sin decirlo, al crear se deduce del nombre, como hizo la migración.
  if (body?.es_suero !== undefined) {
    if (typeof body.es_suero !== 'boolean') return { fallo: 'es_suero tiene que ser verdadero o falso' };
    out.es_suero = body.es_suero ? 1 : 0;
  } else if (!parcial && out.nombre) {
    out.es_suero = /suero/i.test(out.nombre) ? 1 : 0;
  }
  return { datos: out };
}

/** POST /almacen/medicamentos — { nombre, tipo_dosis, minimo_ambulancia? } */
async function createMedicamento(req, res, next) {
  try {
    const { fallo, datos } = datosMedicamento(req.body, false);
    if (fallo) return error(res, fallo, 400);
    const [existe] = await query(
      'SELECT id, activo FROM medicamentos WHERE nombre = ? AND tipo_dosis = ?',
      [datos.nombre, datos.tipo_dosis]
    );
    if (existe[0]) {
      return error(res, existe[0].activo
        ? 'Ya hay un medicamento con ese nombre y tipo'
        : 'Ya existe con ese nombre y tipo, pero está desactivado: actívalo', 409);
    }
    const t = ahora();
    const [r] = await query(
      `INSERT INTO medicamentos (nombre, tipo_dosis, es_suero, minimo_ambulancia, activo, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [datos.nombre, datos.tipo_dosis, datos.es_suero, datos.minimo_ambulancia, t, t]
    );
    await auditar(req, 'create_medicamento', 'medicamento', r.insertId, datos);
    return created(res, { id: r.insertId }, 'Medicamento creado');
  } catch (err) {
    next(err);
  }
}

/** PUT /almacen/medicamentos/:id — nombre, tipo_dosis, minimo_ambulancia, activo. */
async function updateMedicamento(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Medicamento');
    const { fallo, datos } = datosMedicamento(req.body, true);
    if (fallo) return error(res, fallo, 400);
    if (Object.keys(datos).length === 0) return error(res, 'No hay nada que cambiar', 400);
    const [filas] = await query('SELECT id, nombre, tipo_dosis, minimo_ambulancia, activo FROM medicamentos WHERE id = ?', [id]);
    const antes = filas[0];
    if (!antes) return notFound(res, 'Medicamento');
    const nombre = datos.nombre ?? antes.nombre;
    const tipo = datos.tipo_dosis ?? antes.tipo_dosis;
    const [otro] = await query(
      'SELECT id FROM medicamentos WHERE nombre = ? AND tipo_dosis = ? AND id <> ?', [nombre, tipo, id]);
    if (otro[0]) return error(res, 'Ya hay un medicamento con ese nombre y tipo', 409);

    const columnas = Object.keys(datos);
    await query(
      `UPDATE medicamentos SET ${columnas.map(c => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      [...columnas.map(c => datos[c]), ahora(), id]
    );
    await auditar(req, 'update_medicamento', 'medicamento', id, datos);
    return success(res, { id }, 'Medicamento actualizado');
  } catch (err) {
    next(err);
  }
}

// ── Ubicaciones ───────────────────────────────────────────────────────────────

/**
 * GET /almacen/medicacion/ubicaciones — las activas con su resumen.
 * `?disponibles=1` añade los vehículos vivos que aún no son ubicación.
 */
async function listUbicaciones(req, res, next) {
  try {
    const hoy = fechaEnEspana();
    const limite = S.sumarDias(hoy, MEDICACION_DIAS_AVISO);
    const [filas] = await query(
      `SELECT u.id, u.tipo, u.vehicle_id, u.usa_minimo, ${S.NOMBRE_UBICACION} AS nombre,
              COALESCE(SUM(ls.stock > 0 AND ls.caducidad IS NOT NULL AND ls.caducidad < ?), 0) AS caducados,
              COALESCE(SUM(ls.stock > 0 AND ls.caducidad IS NOT NULL AND ls.caducidad >= ? AND ls.caducidad <= ?), 0) AS por_caducar,
              COALESCE(SUM(ls.stock > 0 AND ls.caducidad IS NULL), 0) AS sin_fecha,
              COUNT(ls.id) AS lotes
         ${S.FROM_UBICACIONES}
         LEFT JOIN (${S.STOCK_LOTES_MED}) ls ON ls.ubicacion_id = u.id
        WHERE ${S.UBICACION_ACTIVA}
        GROUP BY u.id, u.tipo, u.vehicle_id, u.nombre, u.usa_minimo, v.alias, v.matricula
        ORDER BY u.id`,
      [hoy, hoy, limite]
    );
    const pendientes = await S.pendientesReponer({}, hoy);
    const porUbic = new Map();
    for (const p of pendientes) {
      const e = porUbic.get(p.ubicacion_id) || { bajo: 0, tarjetas: 0 };
      e.tarjetas += 1;
      if (p.bajo_minimo) e.bajo += 1;
      porUbic.set(p.ubicacion_id, e);
    }
    const ubicaciones = filas.map(f => ({
      id: f.id,
      tipo: f.tipo,
      vehicle_id: f.vehicle_id,
      nombre: f.nombre,
      usa_minimo: Boolean(f.usa_minimo),
      caducados: Number(f.caducados),
      por_caducar: Number(f.por_caducar),
      sin_fecha: Number(f.sin_fecha),
      bajo_minimo: porUbic.get(f.id)?.bajo || 0,
      pendientes_reponer: porUbic.get(f.id)?.tarjetas || 0,
      tiene_lotes: Number(f.lotes) > 0,
    }));
    const data = { ubicaciones, dias_aviso: MEDICACION_DIAS_AVISO, hoy };

    if (un(req.query?.disponibles) === '1') {
      const [vehiculos] = await query(
        `SELECT v.id, v.alias, SUBSTRING_INDEX(v.matricula, '__del_', 1) AS matricula
           FROM vehicles v
           LEFT JOIN medicacion_ubicaciones u ON u.vehicle_id = v.id AND u.activa = 1
          WHERE v.deleted_at IS NULL AND u.id IS NULL
          ORDER BY v.alias, v.matricula`
      );
      data.disponibles = vehiculos;
    }
    return success(res, data);
  } catch (err) {
    next(err);
  }
}

/** POST /almacen/medicacion/ubicaciones — { vehicle_id, usa_minimo }: la crea o reactiva la que había. */
async function createUbicacion(req, res, next) {
  try {
    const vehiculoId = idOpcional(req.body?.vehicle_id);
    if (!vehiculoId) return error(res, 'Elige un vehículo', 400);
    if (req.body?.usa_minimo !== undefined && typeof req.body.usa_minimo !== 'boolean') {
      return error(res, 'usa_minimo tiene que ser verdadero o falso', 400);
    }
    const usaMinimo = req.body?.usa_minimo ? 1 : 0;

    const [veh] = await query(
      'SELECT id, alias FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehiculoId]);
    if (!veh[0]) return notFound(res, 'Vehículo');

    const t = ahora();
    let resultado;
    try {
      resultado = await transaction(async (conn) => {
      const [previa] = await conn.query(
        'SELECT id, activa FROM medicacion_ubicaciones WHERE vehicle_id = ? FOR UPDATE', [vehiculoId]);
      if (previa[0]) {
        if (previa[0].activa) return { yaEs: true };
        await conn.query(
          'UPDATE medicacion_ubicaciones SET activa = 1, usa_minimo = ?, updated_by = ?, updated_at = ? WHERE id = ?',
          [usaMinimo, req.user.id, t, previa[0].id]);
        return { id: previa[0].id, reactivada: true };
      }
      const [r] = await conn.query(
        `INSERT INTO medicacion_ubicaciones (tipo, vehicle_id, activa, usa_minimo, updated_by, created_at, updated_at)
         VALUES ('ambulancia', ?, 1, ?, ?, ?, ?)`,
        [vehiculoId, usaMinimo, req.user.id, t, t]);
      return { id: r.insertId };
      });
    } catch (err) {
      // Doble clic: el segundo INSERT choca con uq_medicacion_ubic_vehiculo (o deadlock del bloqueo de hueco).
      if (err?.code === 'ER_DUP_ENTRY' || err?.code === 'ER_LOCK_DEADLOCK') resultado = { yaEs: true };
      else throw err;
    }
    if (resultado.yaEs) return error(res, 'Ese vehículo ya está en medicación', 409);

    await auditar(req, 'medicacion_ubicacion_alta', 'medicacion_ubicacion', resultado.id,
      { vehiculo: veh[0].alias, usa_minimo: Boolean(usaMinimo), reactivada: Boolean(resultado.reactivada) });
    return created(res, { id: resultado.id }, 'Vehículo añadido a medicación');
  } catch (err) {
    next(err);
  }
}

/** PUT /almacen/medicacion/ubicaciones/:id — { usa_minimo } */
async function updateUbicacion(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Ubicación');
    if (typeof req.body?.usa_minimo !== 'boolean') return error(res, 'usa_minimo tiene que ser verdadero o falso', 400);
    const usaMinimo = req.body.usa_minimo ? 1 : 0;
    const [filas] = await query(
      'SELECT id, tipo, usa_minimo FROM medicacion_ubicaciones WHERE id = ? AND activa = 1', [id]);
    if (!filas[0]) return notFound(res, 'Ubicación');
    if (filas[0].tipo !== 'ambulancia') return error(res, 'Solo las ambulancias tienen lista mínima', 400);
    await query(
      'UPDATE medicacion_ubicaciones SET usa_minimo = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      [usaMinimo, req.user.id, ahora(), id]);
    await auditar(req, 'medicacion_ubicacion_minimo', 'medicacion_ubicacion', id,
      { usa_minimo: { antes: Boolean(filas[0].usa_minimo), despues: Boolean(usaMinimo) } });
    return success(res, { id, usa_minimo: Boolean(usaMinimo) }, 'Ubicación actualizada');
  } catch (err) {
    next(err);
  }
}

/** DELETE /almacen/medicacion/ubicaciones/:id — la desactiva; con stock, 409; Enfermería o ampulario, 400. */
async function deleteUbicacion(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Ubicación');
    const resultado = await transaction(async (conn) => {
      const [filas] = await conn.query(
        'SELECT id, tipo FROM medicacion_ubicaciones WHERE id = ? AND activa = 1 FOR UPDATE', [id]);
      if (!filas[0]) return { noExiste: true };
      if (filas[0].tipo !== 'ambulancia') return { fija: true };
      const [[{ stock }]] = await conn.query(
        `SELECT COALESCE(SUM(m.cantidad), 0) AS stock
           FROM medicacion_lotes l JOIN medicacion_movimientos m ON m.lote_id = l.id
          WHERE l.ubicacion_id = ?`, [id]);
      if (Number(stock) > 0) return { conStock: true };
      await conn.query(
        'UPDATE medicacion_ubicaciones SET activa = 0, updated_by = ?, updated_at = ? WHERE id = ?',
        [req.user.id, ahora(), id]);
      return { ok: true };
    });
    if (resultado.noExiste) return notFound(res, 'Ubicación');
    if (resultado.fija) return error(res, 'Enfermería y los ampularios no se pueden quitar', 400);
    if (resultado.conStock) return error(res, 'Tiene medicación: trasládala o descártala antes', 409);
    await auditar(req, 'medicacion_ubicacion_baja', 'medicacion_ubicacion', id, {});
    return success(res, { id }, 'Quitada de medicación');
  } catch (err) {
    next(err);
  }
}

/**
 * Agrupa las filas (un lote por fila) en medicamentos con sus lotes. Pura.
 * `faltantes`: medicamentos con mínimo que no tienen lote (solo si la
 * ubicación usa mínimo): salen con stock 0 para que se vea lo que falta.
 */
function agruparMedicamentos(filas, hoy, faltantes, usaMinimo) {
  const mapa = new Map();
  const grupo = (f) => {
    if (!mapa.has(f.medicamento_id)) {
      mapa.set(f.medicamento_id, {
        medicamento_id: f.medicamento_id,
        nombre: f.nombre,
        tipo_dosis: f.tipo_dosis,
        minimo: usaMinimo ? Number(f.minimo_ambulancia) : 0,
        stock: 0,
        stock_valido: 0,
        lotes: [],
      });
    }
    return mapa.get(f.medicamento_id);
  };
  for (const f of filas) {
    const g = grupo(f);
    const stock = Number(f.stock);
    g.lotes.push({ id: f.lote_id, caducidad: f.caducidad || null, stock });
    g.stock += stock;
    if (!f.caducidad || f.caducidad >= hoy) g.stock_valido += stock;
  }
  for (const f of faltantes) grupo(f);
  return [...mapa.values()].sort((a, b) =>
    a.nombre.localeCompare(b.nombre, 'es') || a.tipo_dosis.localeCompare(b.tipo_dosis));
}

/** GET /almacen/medicacion/ubicaciones/:id — sus medicamentos con los lotes. `?vacios=1` enseña los lotes a 0. */
async function getUbicacion(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Ubicación');
    const hoy = fechaEnEspana();
    const [ubic] = await query(
      `SELECT u.id, u.tipo, u.vehicle_id, u.usa_minimo, ${S.NOMBRE_UBICACION} AS nombre
         ${S.FROM_UBICACIONES} WHERE u.id = ? AND ${S.UBICACION_ACTIVA}`, [id]);
    if (!ubic[0]) return notFound(res, 'Ubicación');
    const usaMinimo = Boolean(ubic[0].usa_minimo);
    const vacios = un(req.query?.vacios) === '1';

    const [filas] = await query(
      `SELECT ls.id AS lote_id, DATE_FORMAT(ls.caducidad, '%Y-%m-%d') AS caducidad, ls.stock,
              m.id AS medicamento_id, m.nombre, m.tipo_dosis, m.minimo_ambulancia
         FROM (${S.STOCK_LOTES_MED}) ls
         JOIN medicamentos m ON m.id = ls.medicamento_id
        WHERE ls.ubicacion_id = ?${vacios ? '' : ' AND ls.stock <> 0'}
        ORDER BY m.nombre, m.tipo_dosis, (ls.caducidad IS NULL), ls.caducidad`,
      [id]
    );
    let faltantes = [];
    if (usaMinimo) {
      const [meds] = await query(
        `SELECT id AS medicamento_id, nombre, tipo_dosis, minimo_ambulancia
           FROM medicamentos WHERE activo = 1 AND minimo_ambulancia > 0`);
      faltantes = meds;
    }
    const [[{ n }]] = await query(
      'SELECT COUNT(*) AS n FROM medicacion_lotes WHERE ubicacion_id = ?', [id]);

    return success(res, {
      ubicacion: {
        id: ubic[0].id, tipo: ubic[0].tipo, vehicle_id: ubic[0].vehicle_id,
        nombre: ubic[0].nombre, usa_minimo: usaMinimo, tiene_lotes: Number(n) > 0,
      },
      medicamentos: agruparMedicamentos(filas, hoy, faltantes, usaMinimo),
      dias_aviso: MEDICACION_DIAS_AVISO,
      hoy,
    });
  } catch (err) {
    next(err);
  }
}

// ── Lotes y movimientos ───────────────────────────────────────────────────────

/** POST /almacen/medicacion/ubicaciones/:id/lotes — alta: { medicamento_id, caducidad|null, cantidad, notas } */
async function altaLote(req, res, next) {
  try {
    const ubicacionId = idOpcional(req.params.id);
    if (!ubicacionId) return notFound(res, 'Ubicación');
    const medicamentoId = idOpcional(req.body?.medicamento_id);
    if (!medicamentoId) return error(res, 'Elige un medicamento', 400);
    const cantidad = entero(req.body?.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(cantidad)) return error(res, 'La cantidad tiene que ser un número entero, 1 o más', 400);
    const caducidad = caducidadValida(req.body?.caducidad);
    if (caducidad === undefined) return error(res, 'La caducidad no es una fecha válida', 400);
    const { fallo, notas } = notasValidas(req, res);
    if (fallo) return;

    const resultado = await transaction(async (conn) => {
      const [ub] = await conn.query(
        'SELECT id FROM medicacion_ubicaciones WHERE id = ? AND activa = 1', [ubicacionId]);
      if (!ub[0]) return { sinUbicacion: true };
      const [med] = await conn.query('SELECT id, nombre FROM medicamentos WHERE id = ? AND activo = 1', [medicamentoId]);
      if (!med[0]) return { sinMedicamento: true };
      const loteId = await S.loteDe(conn, ubicacionId, medicamentoId, caducidad);
      const movimientoId = await S.apuntar(conn, {
        loteId, tipo: 'alta', cantidad, notas, userId: req.user.id });
      return { loteId, movimientoId };
    });
    if (resultado.sinUbicacion) return notFound(res, 'Ubicación');
    if (resultado.sinMedicamento) return error(res, 'Medicamento no válido', 400);
    return created(res, { lote_id: resultado.loteId, movimiento_id: resultado.movimientoId }, 'Medicación añadida');
  } catch (err) {
    next(err);
  }
}

/**
 * Esqueleto de una resta sobre un lote: valida, bloquea, comprueba que hay
 * bastante y apunta. `hacer(conn, lote, cantidad)` devuelve lo que cuelga de
 * la respuesta. Devuelve `{ lote, ...hecho }`, `{ noExiste }` o `{ sinStock }`.
 */
async function restarDelLote(conn, loteId, cantidad, hacer) {
  const lote = await S.bloquearLoteMed(conn, loteId);
  if (!lote) return { noExiste: true };
  if (cantidad > lote.stock) return { sinStock: lote.stock };
  return { lote, ...(await hacer(conn, lote)) };
}

function respuestaDeResta(res, r) {
  if (r.noExiste) return notFound(res, 'Lote');
  if (r.sinStock !== undefined) return error(res, `De ese lote solo quedan ${Math.max(0, r.sinStock)}`, 409);
  return null;
}

/** POST /almacen/medicacion/lotes/:id/uso — { cantidad, notas } */
async function usoLote(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Lote');
    const cantidad = entero(req.body?.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(cantidad)) return error(res, 'La cantidad tiene que ser un número entero, 1 o más', 400);
    const { fallo, notas } = notasValidas(req, res);
    if (fallo) return;

    const r = await transaction(conn => restarDelLote(conn, id, cantidad, async (c) => ({
      movimientoId: await S.apuntar(c, { loteId: id, tipo: 'uso', cantidad: -cantidad, notas, userId: req.user.id }),
    })));
    const respuesta = respuestaDeResta(res, r);
    if (respuesta) return respuesta;
    return created(res, { lote_id: id, movimiento_id: r.movimientoId, stock: r.lote.stock - cantidad }, 'Uso apuntado');
  } catch (err) {
    next(err);
  }
}

/**
 * POST /almacen/medicacion/lotes/:id/descarte — { motivo: 'caducidad'|'otro',
 * cantidad (por defecto todo el lote), notas }. «Otro» exige nota; «caducidad»
 * exige que el lote tenga fecha. Si aún no ha caducado se acepta (el front
 * pide confirmación). También va a la auditoría: es lo que se quiere controlar.
 */
async function descarteLote(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Lote');
    const motivo = req.body?.motivo;
    if (motivo !== 'caducidad' && motivo !== 'otro') return error(res, 'El motivo tiene que ser caducidad u otro', 400);
    const { fallo, notas } = notasValidas(req, res);
    if (fallo) return;
    if (motivo === 'otro' && !notas) return error(res, 'Explica en las notas por qué se descarta', 400);
    const pedida = req.body?.cantidad === undefined || req.body?.cantidad === null || req.body?.cantidad === ''
      ? null : entero(req.body.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(pedida)) return error(res, 'La cantidad tiene que ser un número entero, 1 o más', 400);

    const r = await transaction(async (conn) => {
      const lote = await S.bloquearLoteMed(conn, id);
      if (!lote) return { noExiste: true };
      if (motivo === 'caducidad' && !lote.caducidad) return { sinFecha: true };
      const cantidad = pedida ?? lote.stock;
      if (cantidad < 1) return { sinStock: lote.stock };
      if (cantidad > lote.stock) return { sinStock: lote.stock };
      const movimientoId = await S.apuntar(conn, {
        loteId: id, tipo: motivo === 'caducidad' ? 'descarte_caducidad' : 'descarte_otro',
        cantidad: -cantidad, notas, userId: req.user.id });
      return { lote, cantidad, movimientoId };
    });
    if (r.sinFecha) return error(res, 'Un lote sin fecha no se puede descartar por caducidad: ponle fecha o descártalo como «otro»', 400);
    const respuesta = respuestaDeResta(res, r);
    if (respuesta) return respuesta;

    await auditar(req, 'medicacion_descarte', 'medicacion_movimiento', r.movimientoId, {
      medicamento: r.lote.nombre, tipo_dosis: r.lote.tipo_dosis, lote_id: id,
      ubicacion_id: r.lote.ubicacion_id, caducidad: r.lote.caducidad, cantidad: r.cantidad, motivo, notas,
    });
    return created(res, { lote_id: id, movimiento_id: r.movimientoId, cantidad: r.cantidad }, 'Descarte apuntado');
  } catch (err) {
    next(err);
  }
}

/** POST /almacen/medicacion/lotes/:id/recuento — { stock_real, notas }: ajuste por la diferencia. */
async function recuentoLote(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Lote');
    const real = entero(req.body?.stock_real, 0, MAX_CANTIDAD);
    if (Number.isNaN(real)) return error(res, 'Lo contado tiene que ser un número entero, 0 o más', 400);
    const { fallo, notas } = notasValidas(req, res);
    if (fallo) return;

    const r = await transaction(async (conn) => {
      const lote = await S.bloquearLoteMed(conn, id);
      if (!lote) return { noExiste: true };
      const diferencia = real - lote.stock;
      if (diferencia === 0) return { lote, diferencia };
      const movimientoId = await S.apuntar(conn, {
        loteId: id, tipo: 'ajuste', cantidad: diferencia, notas: notas || 'Recuento', userId: req.user.id });
      return { lote, diferencia, movimientoId };
    });
    if (r.noExiste) return notFound(res, 'Lote');
    if (r.diferencia === 0) {
      return success(res, { lote_id: id, stock: real, diferencia: 0 }, 'El recuento cuadra: no se ha apuntado nada');
    }
    return created(res, { lote_id: id, stock: real, diferencia: r.diferencia, movimiento_id: r.movimientoId }, 'Recuento apuntado');
  } catch (err) {
    next(err);
  }
}

/** POST /almacen/medicacion/lotes/:id/traslado — { ubicacion_id, cantidad }: pareja salida/entrada enlazada. */
async function trasladoLote(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Lote');
    const destinoId = idOpcional(req.body?.ubicacion_id);
    if (!destinoId) return error(res, 'Elige a dónde trasladarlo', 400);
    const cantidad = entero(req.body?.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(cantidad)) return error(res, 'La cantidad tiene que ser un número entero, 1 o más', 400);

    const r = await transaction(async (conn) => {
      const lote = await S.bloquearLoteMed(conn, id);
      if (!lote) return { noExiste: true };
      if (lote.ubicacion_id === destinoId) return { mismoSitio: true };
      const [destino] = await conn.query(
        'SELECT id FROM medicacion_ubicaciones WHERE id = ? AND activa = 1', [destinoId]);
      if (!destino[0]) return { sinDestino: true };
      if (cantidad > lote.stock) return { sinStock: lote.stock };
      const salidaId = await S.apuntar(conn, {
        loteId: id, tipo: 'traslado_salida', cantidad: -cantidad, userId: req.user.id });
      const loteDestino = await S.loteDe(conn, destinoId, lote.medicamento_id, lote.caducidad);
      const entradaId = await S.apuntar(conn, {
        loteId: loteDestino, tipo: 'traslado_entrada', cantidad, relacionadoId: salidaId, userId: req.user.id });
      await conn.query('UPDATE medicacion_movimientos SET relacionado_id = ? WHERE id = ?', [entradaId, salidaId]);
      return { lote, salidaId, entradaId, loteDestino };
    });
    if (r.mismoSitio) return error(res, 'El destino es la misma ubicación', 400);
    if (r.sinDestino) return error(res, 'Destino no válido', 400);
    const respuesta = respuestaDeResta(res, r);
    if (respuesta) return respuesta;
    return created(res, {
      lote_id: id, lote_destino_id: r.loteDestino, salida_id: r.salidaId, entrada_id: r.entradaId,
    }, 'Traslado apuntado');
  } catch (err) {
    next(err);
  }
}

/**
 * POST /almacen/medicacion/lotes/:id/fecha — { caducidad, cantidad }. Si es
 * todo el lote y no hay otro con esa fecha: UPDATE de la caducidad (auditoría
 * medicacion_fecha). Si no: pareja `cambio_fecha` −/+ hacia el lote de esa
 * fecha (así un lote «Sin fecha» de 5 se parte en 3 + 2).
 */
async function fechaLote(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Lote');
    const caducidad = caducidadValida(req.body?.caducidad);
    if (!caducidad) return error(res, 'Pon una fecha de caducidad válida', 400);
    const pedida = req.body?.cantidad === undefined || req.body?.cantidad === null || req.body?.cantidad === ''
      ? null : entero(req.body.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(pedida)) return error(res, 'La cantidad tiene que ser un número entero, 1 o más', 400);

    const r = await transaction(async (conn) => {
      const lote = await S.bloquearLoteMed(conn, id);
      if (!lote) return { noExiste: true };
      if (lote.caducidad === caducidad) return { igual: true };
      const cantidad = pedida ?? lote.stock;
      if (cantidad < 1 || cantidad > lote.stock) return { sinStock: lote.stock };
      const [otro] = await conn.query(
        `SELECT id FROM medicacion_lotes
          WHERE ubicacion_id = ? AND medicamento_id = ? AND cad_clave = ? AND id <> ? FOR UPDATE`,
        [lote.ubicacion_id, lote.medicamento_id, caducidad, id]);
      if (cantidad === lote.stock && !otro[0]) {
        await conn.query('UPDATE medicacion_lotes SET caducidad = ? WHERE id = ?', [caducidad, id]);
        return { lote, modo: 'actualizada', cantidad };
      }
      const salidaId = await S.apuntar(conn, {
        loteId: id, tipo: 'cambio_fecha', cantidad: -cantidad, notas: `Nueva fecha ${caducidad}`, userId: req.user.id });
      const destino = otro[0]
        ? otro[0].id
        : await S.loteDe(conn, lote.ubicacion_id, lote.medicamento_id, caducidad);
      const entradaId = await S.apuntar(conn, {
        loteId: destino, tipo: 'cambio_fecha', cantidad, notas: `Antes ${lote.caducidad || 'sin fecha'}`,
        relacionadoId: salidaId, userId: req.user.id });
      await conn.query('UPDATE medicacion_movimientos SET relacionado_id = ? WHERE id = ?', [entradaId, salidaId]);
      return { lote, modo: 'partida', cantidad, loteDestino: destino };
    });
    if (r.igual) return error(res, 'El lote ya tiene esa fecha', 400);
    const respuesta = respuestaDeResta(res, r);
    if (respuesta) return respuesta;

    if (r.modo === 'actualizada') {
      await auditar(req, 'medicacion_fecha', 'medicacion_lote', id, {
        medicamento: r.lote.nombre, caducidad: { antes: r.lote.caducidad, despues: caducidad } });
      return success(res, { lote_id: id, caducidad }, 'Fecha puesta');
    }
    return created(res, { lote_id: id, lote_destino_id: r.loteDestino, cantidad: r.cantidad }, 'Fecha puesta');
  } catch (err) {
    next(err);
  }
}

// ── Reposición ────────────────────────────────────────────────────────────────

/**
 * Los descartes de (ubicación, medicamento) con algo sin reponer y sin cerrar,
 * del más antiguo al más nuevo, BLOQUEADOS. Todo son lecturas con bloqueo
 * (FOR UPDATE) para ver lo último confirmado: una consulta normal leería la
 * foto de antes de esperar el bloqueo y dos reposiciones a la vez repondrían
 * lo mismo dos veces.
 */
async function descartesPendientesBloqueados(conn, ubicacionId, medicamentoId) {
  const [filas] = await conn.query(
    `SELECT d.id, d.cantidad, d.cierre_at, r.cantidad AS repuesto
       FROM medicacion_movimientos d
       JOIN medicacion_lotes l ON l.id = d.lote_id
       LEFT JOIN medicacion_movimientos r ON r.repone_id = d.id
      WHERE l.ubicacion_id = ? AND l.medicamento_id = ?
        AND d.tipo IN (${S.DESCARTES_SQL}) AND d.cierre_at IS NULL
      ORDER BY d.fecha, d.id
        FOR UPDATE`,
    [ubicacionId, medicamentoId]
  );
  const porId = new Map();
  for (const f of filas) {
    const d = porId.get(f.id) || { id: f.id, cantidad: f.cantidad, cierre_at: f.cierre_at, repuesto: 0 };
    d.repuesto += Number(f.repuesto || 0);
    porId.set(f.id, d);
  }
  return [...porId.values()]
    .map(d => ({ id: d.id, pendiente: S.pendienteDeDescarte(d) }))
    .filter(d => d.pendiente > 0);
}

/**
 * POST /almacen/medicacion/reposiciones — { ubicacion_id, medicamento_id,
 * caducidad (obligatoria), cantidad, notas }. Reparte entre los descartes
 * pendientes (el más antiguo primero) con una `reposicion` por descarte y
 * `repone_id`; lo que sobra va sin enlace. Todo al mismo lote.
 */
async function createReposicion(req, res, next) {
  try {
    const ubicacionId = idOpcional(req.body?.ubicacion_id);
    const medicamentoId = idOpcional(req.body?.medicamento_id);
    if (!ubicacionId || !medicamentoId) return error(res, 'Falta la ubicación o el medicamento', 400);
    const cantidad = entero(req.body?.cantidad, 1, MAX_CANTIDAD);
    if (Number.isNaN(cantidad)) return error(res, 'La cantidad tiene que ser un número entero, 1 o más', 400);
    const caducidad = caducidadValida(req.body?.caducidad);
    if (!caducidad) return error(res, 'La reposición necesita la fecha de caducidad del lote nuevo', 400);
    if (caducidad < fechaEnEspana()) return error(res, 'Lo que se repone no puede venir ya caducado', 400);
    const { fallo, notas } = notasValidas(req, res);
    if (fallo) return;

    const r = await transaction(async (conn) => {
      const [ub] = await conn.query(
        'SELECT id FROM medicacion_ubicaciones WHERE id = ? AND activa = 1', [ubicacionId]);
      if (!ub[0]) return { sinUbicacion: true };
      // Sin «activo = 1»: un medicamento desactivado puede tener descartes pendientes que reponer.
      const [med] = await conn.query('SELECT id FROM medicamentos WHERE id = ?', [medicamentoId]);
      if (!med[0]) return { sinMedicamento: true };

      const pendientes = await descartesPendientesBloqueados(conn, ubicacionId, medicamentoId);
      const { reparto, sobrante } = S.repartirReposicion(pendientes, cantidad);
      const loteId = await S.loteDe(conn, ubicacionId, medicamentoId, caducidad);
      const movimientos = [];
      for (const parte of reparto) {
        movimientos.push(await S.apuntar(conn, {
          loteId, tipo: 'reposicion', cantidad: parte.cantidad, notas, reponeId: parte.descarteId, userId: req.user.id }));
      }
      if (sobrante > 0) {
        movimientos.push(await S.apuntar(conn, {
          loteId, tipo: 'reposicion', cantidad: sobrante, notas, userId: req.user.id }));
      }
      return { loteId, reparto, sobrante, movimientos };
    });
    if (r.sinUbicacion) return notFound(res, 'Ubicación');
    if (r.sinMedicamento) return error(res, 'Medicamento no válido', 400);
    return created(res, {
      lote_id: r.loteId,
      repuestos: r.reparto.map(p => ({ descarte_id: p.descarteId, cantidad: p.cantidad })),
      sobrante: r.sobrante,
    }, 'Reposición apuntada');
  } catch (err) {
    next(err);
  }
}

/** POST /almacen/medicacion/descartes/:id/cerrar — { motivo }: lo da por no repuesto, sin reponerlo. */
async function cerrarDescarte(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Descarte');
    const motivo = texto(req.body?.motivo);
    if (!motivo) return error(res, 'Explica por qué no se repone', 400);
    if (motivo.length > MAX.motivo) return error(res, `El motivo no puede pasar de ${MAX.motivo} caracteres`, 400);

    const r = await transaction(async (conn) => {
      const [filas] = await conn.query(
        `SELECT d.id, d.cantidad, d.cierre_at, r.cantidad AS repuesto
           FROM medicacion_movimientos d
           LEFT JOIN medicacion_movimientos r ON r.repone_id = d.id
          WHERE d.id = ? AND d.tipo IN (${S.DESCARTES_SQL})
            FOR UPDATE`, [id]);
      if (!filas[0]) return { noExiste: true };
      const pendiente = S.pendienteDeDescarte({
        cantidad: filas[0].cantidad, cierre_at: filas[0].cierre_at,
        repuesto: filas.reduce((s, f) => s + Number(f.repuesto || 0), 0) });
      if (pendiente <= 0) return { nadaPendiente: true };
      const [u] = await conn.query(
        `UPDATE medicacion_movimientos SET cierre_at = ?, cierre_por = ?, cierre_motivo = ?
          WHERE id = ? AND cierre_at IS NULL`,
        [ahora(), req.user.id, motivo, id]);
      if (u.affectedRows === 0) return { nadaPendiente: true };
      return { pendiente };
    });
    if (r.noExiste) return notFound(res, 'Descarte');
    if (r.nadaPendiente) return error(res, 'Ese descarte no tiene nada pendiente de reponer', 409);
    await auditar(req, 'medicacion_descarte_cerrado', 'medicacion_movimiento', id, { motivo, pendiente: r.pendiente });
    return success(res, { id }, 'Descarte cerrado sin reponer');
  } catch (err) {
    next(err);
  }
}

/** DELETE /almacen/medicacion/descartes/:id/cerrar — deshace el cierre. */
async function reabrirDescarte(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Descarte');
    const [u] = await query(
      `UPDATE medicacion_movimientos SET cierre_at = NULL, cierre_por = NULL, cierre_motivo = NULL
        WHERE id = ? AND cierre_at IS NOT NULL AND tipo IN (${S.DESCARTES_SQL})`, [id]);
    if (u.affectedRows === 0) return error(res, 'Ese descarte no está cerrado', 409);
    await auditar(req, 'medicacion_descarte_reabierto', 'medicacion_movimiento', id, {});
    return success(res, { id }, 'Descarte reabierto');
  } catch (err) {
    next(err);
  }
}

/**
 * POST /almacen/medicacion/sembrar — carga la lista mínima como lotes «Sin
 * fecha» con un movimiento `carga_inicial`. `{ ubicacion_ids }` o
 * `{ todas_vacias: true }`. Solo ubicaciones activas con `usa_minimo` y que
 * NUNCA han tenido lotes, con la fila de la ubicación bloqueada: un doble clic
 * no duplica nada. Devuelve { cargadas, saltadas }.
 */
async function sembrar(req, res, next) {
  try {
    const todas = req.body?.todas_vacias === true;
    let ids = [];
    if (!todas) {
      const lista = req.body?.ubicacion_ids;
      if (!Array.isArray(lista) || lista.length === 0 || lista.length > 100) {
        return error(res, 'Indica las ubicaciones o todas_vacias', 400);
      }
      ids = lista.map(v => idOpcional(v));
      if (ids.some(v => !v)) return error(res, 'Ubicación no válida', 400);
      ids = [...new Set(ids)];
    }

    const r = await transaction(async (conn) => {
      if (todas) {
        const [filas] = await conn.query(
          `SELECT u.id ${S.FROM_UBICACIONES}
            WHERE ${S.UBICACION_ACTIVA} AND u.usa_minimo = 1 ORDER BY u.id`);
        ids = filas.map(f => f.id);
      }
      const [meds] = await conn.query(
        'SELECT id, minimo_ambulancia FROM medicamentos WHERE activo = 1 AND minimo_ambulancia > 0 ORDER BY id');
      const cargadas = [];
      const saltadas = [];
      for (const ubicacionId of ids) {
        const [ub] = await conn.query(
          `SELECT u.id, u.activa, u.usa_minimo, v.deleted_at
             FROM medicacion_ubicaciones u LEFT JOIN vehicles v ON v.id = u.vehicle_id
            WHERE u.id = ? FOR UPDATE OF u`, [ubicacionId]);
        const u = ub[0];
        if (!u || !u.activa || u.deleted_at) { saltadas.push({ ubicacion_id: ubicacionId, motivo: 'no activa' }); continue; }
        if (!u.usa_minimo) { saltadas.push({ ubicacion_id: ubicacionId, motivo: 'no usa la lista mínima' }); continue; }
        const [[{ n }]] = await conn.query(
          'SELECT COUNT(*) AS n FROM medicacion_lotes WHERE ubicacion_id = ?', [ubicacionId]);
        if (Number(n) > 0) { saltadas.push({ ubicacion_id: ubicacionId, motivo: 'ya cargada' }); continue; }
        for (const med of meds) {
          const loteId = await S.loteDe(conn, ubicacionId, med.id, null);
          await S.apuntar(conn, {
            loteId, tipo: 'carga_inicial', cantidad: Number(med.minimo_ambulancia), notas: 'Lista mínima', userId: req.user.id });
        }
        cargadas.push(ubicacionId);
      }
      return { cargadas, saltadas };
    });
    await auditar(req, 'medicacion_sembrar', 'medicacion_ubicacion', null, r);
    return success(res, r, r.cargadas.length ? 'Lista mínima cargada' : 'No había nada que cargar');
  } catch (err) {
    next(err);
  }
}

// ── Consultas ─────────────────────────────────────────────────────────────────

/**
 * GET /almacen/medicacion/caducidades — `?estado=caducado|pronto|sin_fecha&ubicacion_id=`:
 * lotes con stock de las ubicaciones activas, por caducidad ascendente (sin
 * fecha al final). Los tres recuentos respetan la ubicación, no el estado.
 */
async function listCaducidades(req, res, next) {
  try {
    const estado = un(req.query?.estado);
    if (estado && !ESTADOS_CADUCIDAD.includes(estado)) return error(res, 'Estado no válido', 400);
    const ubicacion = idOpcional(un(req.query?.ubicacion_id));
    if (Number.isNaN(ubicacion)) return error(res, 'Filtro no válido', 400);
    const hoy = fechaEnEspana();

    const [filas] = await query(
      `SELECT ls.id AS lote_id, DATE_FORMAT(ls.caducidad, '%Y-%m-%d') AS caducidad, ls.stock,
              u.id AS ubicacion_id, u.tipo AS ubicacion_tipo, ${S.NOMBRE_UBICACION} AS ubicacion,
              m.id AS medicamento_id, m.nombre AS medicamento, m.tipo_dosis
         ${S.FROM_UBICACIONES}
         JOIN (${S.STOCK_LOTES_MED}) ls ON ls.ubicacion_id = u.id AND ls.stock > 0
         JOIN medicamentos m ON m.id = ls.medicamento_id
        WHERE ${S.UBICACION_ACTIVA}${ubicacion ? ' AND u.id = ?' : ''}
        ORDER BY (ls.caducidad IS NULL), ls.caducidad, u.id, m.nombre`,
      ubicacion ? [ubicacion] : []
    );
    const lotes = filas
      .map(f => ({ ...f, stock: Number(f.stock), estado: S.estadoLote(f.caducidad, hoy) }))
      .filter(f => f.estado !== 'ok');
    const recuentos = { caducado: 0, pronto: 0, sin_fecha: 0 };
    for (const l of lotes) recuentos[l.estado] += 1;
    return success(res, {
      dias_aviso: MEDICACION_DIAS_AVISO,
      hoy,
      recuentos,
      lotes: estado ? lotes.filter(l => l.estado === estado) : lotes,
    });
  } catch (err) {
    next(err);
  }
}

/** GET /almacen/medicacion/pendientes — `?ubicacion_id=`: tarjetas por (ubicación, medicamento). */
async function listPendientes(req, res, next) {
  try {
    const ubicacion = idOpcional(un(req.query?.ubicacion_id));
    if (Number.isNaN(ubicacion)) return error(res, 'Filtro no válido', 400);
    const tarjetas = await S.pendientesReponer({ ubicacionId: ubicacion || undefined }, fechaEnEspana());
    return success(res, { dias_aviso: MEDICACION_DIAS_AVISO, tarjetas });
  } catch (err) {
    next(err);
  }
}

/** GET /almacen/medicacion/avisos — los números del menú y de las pestañas. */
async function getAvisos(req, res, next) {
  try {
    return success(res, await S.contarAvisos(fechaEnEspana()));
  } catch (err) {
    next(err);
  }
}

/** 'YYYY-MM-DD' → instante en que empezó ese día en España; null si no vale. */
function inicioDia(texto_) {
  if (!texto_ || !FECHA.test(texto_)) return null;
  const [a, m, d] = texto_.split('-').map(Number);
  return instanteEnEspana(a, m, d);
}

/**
 * Cada descarte con su estado de reposición: lo repuesto (y cuándo, quién y
 * con qué caducidad), lo pendiente y, si se cerró, el cierre.
 */
async function estadoDeReposicion(descartes) {
  if (descartes.length === 0) return new Map();
  const [reps] = await query(
    `SELECT r.repone_id, r.cantidad, r.fecha, DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad_nueva,
            ${S.USUARIO('u')} AS usuario
       FROM medicacion_movimientos r
       JOIN medicacion_lotes l ON l.id = r.lote_id
       LEFT JOIN users u ON u.id = r.user_id
      WHERE r.repone_id IN (?)
      ORDER BY r.fecha, r.id`,
    [descartes.map(d => d.id)]
  );
  const mapa = new Map();
  for (const d of descartes) {
    const propias = reps.filter(r => r.repone_id === d.id);
    const repuesto = propias.reduce((s, r) => s + Number(r.cantidad), 0);
    mapa.set(d.id, {
      repuesto,
      reposiciones: propias.map(r => ({
        fecha: r.fecha, cantidad: Number(r.cantidad), user: r.usuario || null, caducidad_nueva: r.caducidad_nueva || null,
      })),
      pendiente: S.pendienteDeDescarte({ cantidad: d.cantidad, repuesto, cierre_at: d.cierre_at }),
      cierre: d.cierre_at
        ? { fecha: d.cierre_at, user: d.cierre_usuario || null, motivo: d.cierre_motivo || null }
        : null,
    });
  }
  return mapa;
}

/**
 * GET /almacen/medicacion/movimientos — historial paginado, el más reciente
 * primero. Filtros: ubicacion_id, medicamento (texto), tipo (un tipo exacto o
 * un grupo: descartes, reposiciones, usos, traslados, altas, ajustes), desde,
 * hasta (días españoles) y page/limit. Los descartes traen su estado de
 * reposición.
 */
async function listMovimientos(req, res, next) {
  try {
    const q = req.query || {};
    const page = Math.max(1, entero(q.page, 1, 100000) || 1);
    const limit = Math.min(100, Math.max(1, entero(q.limit, 1, 100) || 50));
    const ubicacion = idOpcional(un(q.ubicacion_id));
    if (Number.isNaN(ubicacion)) return error(res, 'Filtro no válido', 400);
    const tipo = un(q.tipo);
    if (tipo && !Object.hasOwn(GRUPOS_TIPO, tipo) && !TIPOS_MOV_MEDICACION.includes(tipo)) return error(res, 'Tipo no válido', 400);
    const buscar = un(q.medicamento);
    if (buscar && buscar.length > MAX.nombre) return error(res, `La búsqueda no puede pasar de ${MAX.nombre} caracteres`, 400);
    const desdeTxt = un(q.desde);
    const hastaTxt = un(q.hasta);
    const desde = inicioDia(desdeTxt);
    const hasta = inicioDia(hastaTxt);
    if ((desdeTxt && !desde) || (hastaTxt && !hasta)) return error(res, 'Fecha no válida', 400);

    const where = [];
    const params = [];
    if (ubicacion) { where.push('l.ubicacion_id = ?'); params.push(ubicacion); }
    if (tipo) {
      const lista = Object.hasOwn(GRUPOS_TIPO, tipo) ? GRUPOS_TIPO[tipo] : [tipo];
      where.push(`m.tipo IN (${lista.map(() => '?').join(', ')})`);
      params.push(...lista);
    }
    // Sin cláusula ESCAPE: la de MySQL por defecto ya es «\».
    if (buscar) { where.push('med.nombre LIKE ?'); params.push(`%${escaparLike(buscar)}%`); }
    if (desde) { where.push('m.fecha >= ?'); params.push(desde); }
    if (hasta) {
      // `hasta` incluye el día entero: hasta el comienzo del siguiente.
      where.push('m.fecha < ?');
      params.push(inicioDia(S.sumarDias(hastaTxt, 1)));
    }
    const condicion = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const desdeJoins = `FROM medicacion_movimientos m
         JOIN medicacion_lotes l ON l.id = m.lote_id
         JOIN medicamentos med ON med.id = l.medicamento_id
         JOIN medicacion_ubicaciones ub ON ub.id = l.ubicacion_id
         LEFT JOIN vehicles v ON v.id = ub.vehicle_id`;

    const [[{ total }]] = await query(`SELECT COUNT(*) AS total ${desdeJoins} ${condicion}`, params);
    const [filas] = await query(
      `SELECT m.id, m.tipo, m.cantidad, m.notas, m.fecha, m.repone_id, m.relacionado_id,
              m.cierre_at, m.cierre_motivo, ${S.USUARIO('cu')} AS cierre_usuario,
              m.lote_id, DATE_FORMAT(l.caducidad, '%Y-%m-%d') AS caducidad,
              ub.id AS ubicacion_id, ub.tipo AS ubicacion_tipo,
              CASE WHEN ub.tipo = 'enfermeria' THEN 'Enfermería'
                   WHEN ub.tipo = 'ampulario' THEN ub.nombre
                   ELSE COALESCE(NULLIF(v.alias, ''), SUBSTRING_INDEX(v.matricula, '__del_', 1)) END AS ubicacion,
              med.id AS medicamento_id, med.nombre AS medicamento, med.tipo_dosis,
              ${S.USUARIO('us')} AS usuario
         ${desdeJoins}
         LEFT JOIN users us ON us.id = m.user_id
         LEFT JOIN users cu ON cu.id = m.cierre_por
        ${condicion}
        ORDER BY m.fecha DESC, m.id DESC
        LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );

    const estados = await estadoDeReposicion(
      filas.filter(f => S.TIPOS_DESCARTE.includes(f.tipo)));
    const data = filas.map(f => {
      const { cierre_at, cierre_motivo, cierre_usuario, ...resto } = f;
      return estados.has(f.id)
        ? { ...resto, cantidad: Number(f.cantidad), ...estados.get(f.id) }
        : { ...resto, cantidad: Number(f.cantidad) };
    });
    return paginated(res, { data, total: Number(total), page, limit });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listMedicamentos,
  createMedicamento,
  updateMedicamento,
  listUbicaciones,
  createUbicacion,
  updateUbicacion,
  deleteUbicacion,
  getUbicacion,
  altaLote,
  usoLote,
  descarteLote,
  recuentoLote,
  trasladoLote,
  fechaLote,
  createReposicion,
  cerrarDescarte,
  reabrirDescarte,
  sembrar,
  listCaducidades,
  listPendientes,
  getAvisos,
  listMovimientos,
  // para los tests
  agruparMedicamentos,
};
