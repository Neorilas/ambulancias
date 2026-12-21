/**
 * controllers/presupuestos.controller.js
 * Presupuestos, clientes, numeración y ajustes de la empresa (v69,
 * MAPA_CODIGO.md §2.17).
 *
 * Solo `gestionar_presupuestos` (administrador; el superadmin por código), y
 * OCULTO para el resto: lo pone presupuestos.routes.js (404, no 403).
 *
 * El SQL está en services/presupuestos.service.js. Aquí: leer el cuerpo,
 * recalcular los totales (el cliente nunca manda un total), transacciones y
 * auditoría. LA AUDITORÍA NUNCA LLEVA contacto, cargo, email ni teléfono
 * (`audit_logs` dura 24 meses): solo ids, números y NOMBRES de campos.
 */

'use strict';

const { query, transaction } = require('../config/database');
const { success, created, error, notFound } = require('../utils/response.utils');
const { ahora, fechaEnEspana } = require('../utils/fecha.utils');
const { logAudit } = require('../services/auditoria.service');
const { texto, idOpcional, entero, escaparLike } = require('../utils/validacion.utils');
const {
  aCentimos, deCentimos, totalesPresupuesto, numeroPresupuesto, sumarDiasIso,
  aniosContadorEditables, normalizarDocumento, errorDocumento,
} = require('../utils/presupuestos.utils');
const svc = require('../services/presupuestos.service');
const { PRESUPUESTO_ESTADOS, PRESUPUESTO_LOGO_DEFECTO, PRESUPUESTO_NUMERO_MAX, PRESUPUESTO_VALIDEZ_DIAS } = require('../config/constants');

const { ErrorDeNegocio } = svc;

async function auditar(req, action, entityType, entityId, details) {
  await logAudit({
    userId:     req.user.id,
    userInfo:   req.user.username,
    action,
    entityType,
    entityId,
    details,
    ip:         req.ip,
    userAgent:  req.headers['user-agent'],
  });
}

/** Un ErrorDeNegocio se contesta con su código; el resto lo recoge el middleware de errores. */
function contestar(res, err, next) {
  if (err instanceof ErrorDeNegocio) return error(res, err.message, err.status);
  return next(err);
}

/** Texto largo (descripción, detalle): se recorta pero se respetan los saltos de línea. */
function largo(v) {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  return t || null;
}

function numeroONulo(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Compara un valor de BD con el del cuerpo: '21.00' y 21 son lo mismo; null y '' también. */
function iguales(a, b) {
  const x = typeof a === 'boolean' ? Number(a) : (a ?? '');
  const y = typeof b === 'boolean' ? Number(b) : (b ?? '');
  if (x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) return Number(x) === Number(y);
  return String(x) === String(y);
}

// Campos del presupuesto que se comparan en `update` para la auditoría
const CAMPOS_COMPARADOS = [
  'cliente_tipo_documento', 'cliente_documento', 'cliente_documento_extranjero', 'cliente_nombre',
  'cliente_direccion', 'cliente_contacto', 'cliente_cargo', 'cliente_email', 'cliente_telefono', 'cliente_web',
  'fecha', 'validez_dias', 'servicio', 'lugar', 'servicio_fecha', 'servicio_fecha_fin', 'servicio_horario',
  'descripcion', 'iva_porcentaje', 'pago_cuando', 'logo',
];

/** El cuerpo ya limpio (los validadores de la ruta han pasado). */
function leerCuerpo(b) {
  const lineas = (Array.isArray(b.lineas) ? b.lineas : []).map(l => ({
    concepto: texto(l.concepto),
    detalle: largo(l.detalle),
    unidades: numeroONulo(l.unidades),
    horas: numeroONulo(l.horas),
    importe: aCentimos(l.importe) / 100,
  }));
  return {
    cliente_tipo_documento: b.cliente_tipo_documento,
    cliente_documento: normalizarDocumento(b.cliente_documento),
    cliente_documento_extranjero: b.cliente_documento_extranjero === true,
    cliente_nombre: texto(b.cliente_nombre),
    cliente_direccion: texto(b.cliente_direccion),
    cliente_contacto: texto(b.cliente_contacto),
    cliente_cargo: texto(b.cliente_cargo),
    cliente_email: texto(b.cliente_email),
    cliente_telefono: texto(b.cliente_telefono),
    cliente_web: texto(b.cliente_web),
    fecha: b.fecha,
    validez_dias: b.validez_dias === undefined || b.validez_dias === null ? null : Number(b.validez_dias),
    servicio: texto(b.servicio),
    lugar: texto(b.lugar),
    servicio_fecha: texto(b.servicio_fecha),
    servicio_fecha_fin: texto(b.servicio_fecha_fin),
    servicio_horario: texto(b.servicio_horario),
    descripcion: largo(b.descripcion),
    iva_porcentaje: b.iva_porcentaje === undefined || b.iva_porcentaje === null ? null : Number(b.iva_porcentaje),
    pago_cuando: texto(b.pago_cuando),
    // null = no vino (una PWA de antes del selector): el alta pone el de por defecto y la
    // edición conserva el que tenía. Las rutas ya rechazan uno que no existe.
    logo: b.logo || null,
    condiciones: Array.isArray(b.condiciones)
      ? b.condiciones.map(c => ({ titulo: texto(c.titulo) || '', texto: texto(c.texto) }))
      : null,
    lineas,
  };
}

/** Totales en DECIMAL para guardar; null si el total sale negativo. */
function calcularTotales(datos) {
  const t = totalesPresupuesto(datos.lineas, datos.iva_porcentaje);
  if (t.total < 0) return null;
  return { base: deCentimos(t.base), cuota_iva: deCentimos(t.cuota), total: deCentimos(t.total) };
}

const MSG_TOTAL_NEGATIVO = 'El total del presupuesto no puede ser negativo';

// ── Presupuestos ─────────────────────────────────────────────────────────────

const LIMITE_LISTA = 20;

/** GET /presupuestos?estado=&anio=&cliente_id=&q=&page=&limit= */
async function list(req, res, next) {
  try {
    const hoy = fechaEnEspana();
    const q = req.query || {};
    const donde = [];
    const params = [];

    const estado = texto(q.estado);
    if (estado === 'caducado') {
      donde.push(svc.SQL_CADUCADO);
      params.push(hoy);
    } else if (estado === 'enviado') {
      // «Enviado» a secas son los vigentes: los pasados de fecha son «caducado»
      donde.push(`p.estado = 'enviado' AND p.valido_hasta >= ?`);
      params.push(hoy);
    } else if (PRESUPUESTO_ESTADOS.includes(estado)) {
      donde.push('p.estado = ?');
      params.push(estado);
    }

    const anio = entero(q.anio, 2000, 2100);
    if (!Number.isNaN(anio) && texto(q.anio) !== null) { donde.push('p.anio = ?'); params.push(anio); }
    const clienteId = idOpcional(q.cliente_id);
    if (clienteId) { donde.push('p.cliente_id = ?'); params.push(clienteId); }

    const busca = texto(q.q);
    if (busca) {
      const sinPr = busca.replace(/^pr\s*/i, '');
      const comoNumero = /^(\d{1,7})(?:\/(\d{4}))?$/.exec(sinPr);
      const like = `%${escaparLike(busca)}%`;
      // Un «-» o «.» normaliza a vacío: sin esto, LIKE '%%' sobre el documento lo trae todo
      const doc = normalizarDocumento(busca);
      let cond = `(p.cliente_nombre LIKE ? OR ${doc ? 'p.cliente_documento LIKE ? OR ' : ''}p.servicio LIKE ? OR p.lugar LIKE ?`;
      params.push(like, ...(doc ? [`%${escaparLike(doc)}%`] : []), like, like);
      if (comoNumero) {
        cond += comoNumero[2] ? ' OR (p.numero = ? AND p.anio = ?)' : ' OR p.numero = ?';
        params.push(Number(comoNumero[1]));
        if (comoNumero[2]) params.push(Number(comoNumero[2]));
      }
      donde.push(`${cond})`);
    }

    const page = Math.max(1, entero(q.page, 1, 100000) || 1);
    const limit = Math.min(100, Math.max(1, entero(q.limit, 1, 100) || LIMITE_LISTA));
    const where = donde.length ? `WHERE ${donde.join(' AND ')}` : '';

    const [[{ total }]] = await query(`SELECT COUNT(*) AS total FROM presupuestos p ${where}`, params);
    const [filas] = await query(
      `SELECT p.id, p.anio, p.numero, p.estado,
              DATE_FORMAT(p.fecha, '%Y-%m-%d') AS fecha,
              DATE_FORMAT(p.valido_hasta, '%Y-%m-%d') AS valido_hasta,
              p.cliente_id, p.cliente_nombre, p.cliente_documento, p.servicio, p.lugar, p.iva_porcentaje, p.total,
              (CASE WHEN ${svc.SQL_CADUCADO} THEN 'caducado' ELSE p.estado END) AS estado_efectivo
         FROM presupuestos p ${where}
        ORDER BY p.anio DESC, p.numero DESC LIMIT ? OFFSET ?`,
      [hoy, ...params, limit, (page - 1) * limit]
    );
    const [aniosFilas] = await query('SELECT DISTINCT anio FROM presupuestos ORDER BY anio DESC');
    const numeracion = await svc.estadoContadores(query, aniosContadorEditables(hoy));

    return success(res, {
      data: filas, total: Number(total), page, limit,
      anios: (aniosFilas || []).map(f => Number(f.anio)),
      numeracion,
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * Los trabajos que cuelgan del presupuesto (v70), sin los borrados. Solo identificador,
 * nombre, estado y salida: lo demás, en la ficha del trabajo.
 */
async function trabajosDelPresupuesto(id) {
  const [filas] = (await query(
    `SELECT id, identificador, nombre, estado, fecha_inicio FROM trabajos
      WHERE presupuesto_id = ? AND deleted_at IS NULL ORDER BY fecha_inicio, id`, [id])) || [[]];
  return filas || [];
}

/** GET /presupuestos/:id */
async function get(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Presupuesto');
    const p = await svc.leerPresupuesto(query, id, fechaEnEspana());
    if (!p) return notFound(res, 'Presupuesto');
    return success(res, { ...p, trabajos: await trabajosDelPresupuesto(id) });
  } catch (err) {
    return next(err);
  }
}

const COLUMNAS_INSERT = `anio, numero, estado, fecha, validez_dias, valido_hasta, cliente_id,
  cliente_tipo_documento, cliente_documento, cliente_documento_extranjero, cliente_nombre, cliente_direccion,
  cliente_contacto, cliente_cargo, cliente_email, cliente_telefono, cliente_web,
  servicio, lugar, servicio_fecha, servicio_fecha_fin, servicio_horario, descripcion,
  iva_porcentaje, base, cuota_iva, total, pago_cuando, condiciones, emisor, logo, created_by, updated_by, created_at, updated_at`;

/** INSERT del presupuesto en borrador dentro de la transacción; devuelve el id. */
async function insertarPresupuesto(conn, { anio, numero, datos, clienteId, totales, emisor, userId }) {
  const t = ahora();
  const [r] = await conn.query(
    `INSERT INTO presupuestos (${COLUMNAS_INSERT}) VALUES (?, ?, 'borrador', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [anio, numero, datos.fecha, datos.validez_dias, sumarDiasIso(datos.fecha, datos.validez_dias), clienteId,
      datos.cliente_tipo_documento, datos.cliente_documento, datos.cliente_documento_extranjero ? 1 : 0,
      datos.cliente_nombre, datos.cliente_direccion, datos.cliente_contacto, datos.cliente_cargo,
      datos.cliente_email, datos.cliente_telefono, datos.cliente_web,
      datos.servicio, datos.lugar, datos.servicio_fecha, datos.servicio_fecha_fin, datos.servicio_horario,
      datos.descripcion, datos.iva_porcentaje, totales.base, totales.cuota_iva, totales.total, datos.pago_cuando,
      JSON.stringify(datos.condiciones), JSON.stringify(emisor), datos.logo, userId, userId, t, t]
  );
  return r.insertId;
}

/** POST /presupuestos */
async function create(req, res, next) {
  try {
    const datos = leerCuerpo(req.body);
    const totales = calcularTotales(datos);
    if (!totales) return error(res, MSG_TOTAL_NEGATIVO, 400);

    const resultado = await transaction(async (conn) => {
      const ajustes = await svc.leerAjustes(conn);
      if (datos.validez_dias === null) datos.validez_dias = ajustes?.validez_dias ?? PRESUPUESTO_VALIDEZ_DIAS;
      if (datos.condiciones === null) datos.condiciones = ajustes?.condiciones_defecto ?? [];
      if (datos.logo === null) datos.logo = PRESUPUESTO_LOGO_DEFECTO;
      // La ficha primero: un documento mal no gasta número
      const clienteId = await svc.guardarCliente(conn, datos, req.user.id);
      const anio = Number(datos.fecha.slice(0, 4));
      const numero = await svc.siguienteNumero(conn, anio);
      const id = await insertarPresupuesto(conn, {
        anio, numero, datos, clienteId, totales, emisor: svc.emisorDeAjustes(ajustes), userId: req.user.id,
      });
      await svc.guardarLineas(conn, id, datos.lineas);
      return { id, anio, numero, clienteId };
    });

    await auditar(req, 'create_presupuesto', 'presupuesto', resultado.id,
      { numero: numeroPresupuesto(resultado.numero, resultado.anio), cliente_id: resultado.clienteId });
    const p = await svc.leerPresupuesto(query, resultado.id, fechaEnEspana());
    return created(res, p, 'Presupuesto creado');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return error(res, 'Ese número de presupuesto ya existe: vuelve a intentarlo', 409);
    return contestar(res, err, next);
  }
}

/** PUT /presupuestos/:id */
async function update(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Presupuesto');
    const datos = leerCuerpo(req.body);
    const totales = calcularTotales(datos);
    if (!totales) return error(res, MSG_TOTAL_NEGATIVO, 400);

    const resultado = await transaction(async (conn) => {
      const antes = await svc.leerPresupuesto(conn, id, fechaEnEspana(), { bloquear: true });
      if (!antes) return { noExiste: true };
      if (antes.estado === 'aceptado') {
        throw new ErrorDeNegocio('Un presupuesto aceptado no se edita: duplícalo', 409);
      }
      const ajustes = await svc.leerAjustes(conn);
      if (datos.validez_dias === null) datos.validez_dias = antes.validez_dias;
      if (datos.condiciones === null) datos.condiciones = antes.condiciones;
      if (datos.logo === null) datos.logo = antes.logo || PRESUPUESTO_LOGO_DEFECTO;
      const clienteId = await svc.guardarCliente(conn, datos, req.user.id);
      // El número no cambia; el emisor solo se vuelve a copiar mientras es borrador
      const emisor = antes.estado === 'borrador' ? svc.emisorDeAjustes(ajustes) : antes.emisor;
      await conn.query(
        `UPDATE presupuestos SET
           fecha = ?, validez_dias = ?, valido_hasta = ?, cliente_id = ?,
           cliente_tipo_documento = ?, cliente_documento = ?, cliente_documento_extranjero = ?, cliente_nombre = ?,
           cliente_direccion = ?, cliente_contacto = ?, cliente_cargo = ?, cliente_email = ?, cliente_telefono = ?,
           cliente_web = ?, servicio = ?, lugar = ?, servicio_fecha = ?, servicio_fecha_fin = ?, servicio_horario = ?,
           descripcion = ?, iva_porcentaje = ?, base = ?, cuota_iva = ?, total = ?, pago_cuando = ?,
           condiciones = ?, emisor = ?, logo = ?, anonimizado_at = NULL, updated_by = ?, updated_at = ?
         WHERE id = ?`,
        [datos.fecha, datos.validez_dias, sumarDiasIso(datos.fecha, datos.validez_dias), clienteId,
          datos.cliente_tipo_documento, datos.cliente_documento, datos.cliente_documento_extranjero ? 1 : 0,
          datos.cliente_nombre, datos.cliente_direccion, datos.cliente_contacto, datos.cliente_cargo,
          datos.cliente_email, datos.cliente_telefono, datos.cliente_web, datos.servicio, datos.lugar,
          datos.servicio_fecha, datos.servicio_fecha_fin, datos.servicio_horario, datos.descripcion,
          datos.iva_porcentaje, totales.base, totales.cuota_iva, totales.total, datos.pago_cuando,
          JSON.stringify(datos.condiciones), JSON.stringify(emisor), datos.logo, req.user.id, ahora(), id]
      );
      await svc.guardarLineas(conn, id, datos.lineas);
      const cambiados = CAMPOS_COMPARADOS.filter(c => !iguales(antes[c], datos[c]));
      return { antes, cambiados };
    });

    if (resultado.noExiste) return notFound(res, 'Presupuesto');
    await auditar(req, 'update_presupuesto', 'presupuesto', id, {
      numero: numeroPresupuesto(resultado.antes.numero, resultado.antes.anio),
      campos: resultado.cambiados, lineas: datos.lineas.length,
    });
    const p = await svc.leerPresupuesto(query, id, fechaEnEspana());
    return success(res, p, 'Presupuesto guardado');
  } catch (err) {
    return contestar(res, err, next);
  }
}

/** POST /presupuestos/:id/estado  { estado } */
async function cambiarEstado(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Presupuesto');
    const nuevo = req.body?.estado;
    if (!PRESUPUESTO_ESTADOS.includes(nuevo)) return error(res, 'Estado no válido', 400);

    const resultado = await transaction(async (conn) => {
      const p = await svc.leerPresupuesto(conn, id, fechaEnEspana(), { bloquear: true });
      if (!p) return null;
      const t = ahora();
      const cierra = nuevo === 'aceptado' || nuevo === 'rechazado';
      await conn.query(
        `UPDATE presupuestos SET estado = ?, enviado_at = ?, cerrado_at = ?, updated_by = ?, updated_at = ? WHERE id = ?`,
        [nuevo,
          nuevo === 'enviado' && !p.enviado_at ? t : p.enviado_at,
          cierra ? t : null,
          req.user.id, t, id]
      );
      return { antes: p.estado, numero: numeroPresupuesto(p.numero, p.anio) };
    });
    if (!resultado) return notFound(res, 'Presupuesto');

    await auditar(req, 'estado_presupuesto', 'presupuesto', id,
      { numero: resultado.numero, antes: resultado.antes, despues: nuevo });
    const p = await svc.leerPresupuesto(query, id, fechaEnEspana());
    return success(res, { ...p, trabajos: await trabajosDelPresupuesto(id) }, 'Estado cambiado');
  } catch (err) {
    return contestar(res, err, next);
  }
}

/** POST /presupuestos/:id/duplicar — un borrador nuevo con número nuevo y la fecha de hoy. */
async function duplicar(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Presupuesto');
    const hoy = fechaEnEspana();

    const resultado = await transaction(async (conn) => {
      const o = await svc.leerPresupuesto(conn, id, hoy);
      if (!o) return null;
      // El cliente, de la ficha ACTUAL si existe; si no, de la copia del original
      let cliente = {
        cliente_tipo_documento: o.cliente_tipo_documento, cliente_documento: o.cliente_documento,
        cliente_documento_extranjero: o.cliente_documento_extranjero,
        cliente_nombre: o.cliente_nombre, cliente_direccion: o.cliente_direccion,
        cliente_contacto: o.cliente_contacto, cliente_cargo: o.cliente_cargo,
        cliente_email: o.cliente_email, cliente_telefono: o.cliente_telefono, cliente_web: o.cliente_web,
      };
      let clienteId = o.cliente_id;
      if (clienteId) {
        const [fichas] = await conn.query(
          `SELECT id, tipo_documento, documento, documento_extranjero, razon_social, direccion, web,
                  contacto, cargo, email, telefono FROM clientes WHERE id = ?`, [clienteId]);
        const f = fichas?.[0];
        if (f) {
          cliente = {
            cliente_tipo_documento: f.tipo_documento, cliente_documento: f.documento,
            cliente_documento_extranjero: f.documento_extranjero, cliente_nombre: f.razon_social,
            cliente_direccion: f.direccion, cliente_contacto: f.contacto, cliente_cargo: f.cargo,
            cliente_email: f.email, cliente_telefono: f.telefono, cliente_web: f.web,
          };
          await conn.query('UPDATE clientes SET ultimo_uso_at = ? WHERE id = ?', [ahora(), f.id]);
        } else {
          clienteId = null;
        }
      }
      const ajustes = await svc.leerAjustes(conn);
      const datos = {
        ...cliente,
        cliente_documento_extranjero: !!Number(cliente.cliente_documento_extranjero),
        fecha: hoy, validez_dias: o.validez_dias,
        servicio: o.servicio, lugar: o.lugar, servicio_fecha: null, servicio_fecha_fin: null,
        servicio_horario: o.servicio_horario, descripcion: o.descripcion,
        iva_porcentaje: o.iva_porcentaje === null ? null : Number(o.iva_porcentaje),
        pago_cuando: o.pago_cuando, condiciones: o.condiciones, logo: o.logo || PRESUPUESTO_LOGO_DEFECTO,
        lineas: o.lineas.map(l => ({
          concepto: l.concepto, detalle: l.detalle,
          unidades: numeroONulo(l.unidades), horas: numeroONulo(l.horas), importe: Number(l.importe),
        })),
      };
      const totales = calcularTotales(datos);
      const anio = Number(hoy.slice(0, 4));
      const numero = await svc.siguienteNumero(conn, anio);
      const nuevoId = await insertarPresupuesto(conn, {
        anio, numero, datos, clienteId, totales, emisor: svc.emisorDeAjustes(ajustes), userId: req.user.id,
      });
      await svc.guardarLineas(conn, nuevoId, datos.lineas);
      return { nuevoId, anio, numero, origen: numeroPresupuesto(o.numero, o.anio) };
    });
    if (!resultado) return notFound(res, 'Presupuesto');

    await auditar(req, 'duplicar_presupuesto', 'presupuesto', resultado.nuevoId, {
      numero: numeroPresupuesto(resultado.numero, resultado.anio), desde: resultado.origen,
    });
    const p = await svc.leerPresupuesto(query, resultado.nuevoId, hoy);
    return created(res, p, 'Presupuesto duplicado');
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return error(res, 'Ese número de presupuesto ya existe: vuelve a intentarlo', 409);
    return contestar(res, err, next);
  }
}

/** DELETE /presupuestos/:id — solo un borrador; el número no vuelve a darse (max_usado). */
async function remove(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Presupuesto');

    const resultado = await transaction(async (conn) => {
      const [filas] = await conn.query(
        'SELECT id, anio, numero, estado FROM presupuestos WHERE id = ? FOR UPDATE', [id]);
      const p = filas?.[0];
      if (!p) return null;
      if (p.estado !== 'borrador') {
        throw new ErrorDeNegocio('Solo se pueden borrar los borradores', 409);
      }
      await conn.query('DELETE FROM presupuestos WHERE id = ?', [id]);
      return numeroPresupuesto(p.numero, p.anio);
    });
    if (!resultado) return notFound(res, 'Presupuesto');

    await auditar(req, 'delete_presupuesto', 'presupuesto', id, { numero: resultado });
    return success(res, null, 'Presupuesto borrado');
  } catch (err) {
    return contestar(res, err, next);
  }
}

/**
 * POST /presupuestos/:id/trabajos/:trabajoId — vincula un trabajo que ya existe y aún
 * no tiene presupuesto (409 si ya tiene uno). No exige que el presupuesto esté aceptado:
 * el aviso de «ya no está aceptado» lo da la pantalla.
 */
async function vincularTrabajo(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    const trabajoId = idOpcional(req.params.trabajoId);
    if (!id) return notFound(res, 'Presupuesto');
    if (!trabajoId) return notFound(res, 'Trabajo');

    const resultado = await transaction(async (conn) => {
      const [pres] = await conn.query('SELECT id, anio, numero FROM presupuestos WHERE id = ? FOR UPDATE', [id]);
      if (!pres?.length) return { falta: 'Presupuesto' };
      const [trab] = await conn.query(
        'SELECT id, identificador, presupuesto_id FROM trabajos WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [trabajoId]);
      if (!trab?.length) return { falta: 'Trabajo' };
      if (trab[0].presupuesto_id) throw new ErrorDeNegocio('Ese trabajo ya está enlazado a un presupuesto', 409);
      await conn.query('UPDATE trabajos SET presupuesto_id = ? WHERE id = ?', [id, trabajoId]);
      return { numero: numeroPresupuesto(pres[0].numero, pres[0].anio), identificador: trab[0].identificador };
    });
    if (resultado.falta) return notFound(res, resultado.falta);

    await auditar(req, 'vincular_trabajo_presupuesto', 'presupuesto', id,
      { numero: resultado.numero, trabajo_id: trabajoId, trabajo: resultado.identificador });
    return success(res, { trabajos: await trabajosDelPresupuesto(id) }, 'Trabajo vinculado');
  } catch (err) {
    return contestar(res, err, next);
  }
}

/** DELETE /presupuestos/:id/trabajos/:trabajoId — lo desvincula (`presupuesto_id = NULL`). */
async function desvincularTrabajo(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    const trabajoId = idOpcional(req.params.trabajoId);
    if (!id) return notFound(res, 'Presupuesto');
    if (!trabajoId) return notFound(res, 'Trabajo');

    const resultado = await transaction(async (conn) => {
      const [trab] = await conn.query(
        'SELECT id, identificador FROM trabajos WHERE id = ? AND presupuesto_id = ? AND deleted_at IS NULL FOR UPDATE',
        [trabajoId, id]);
      if (!trab?.length) return null;
      await conn.query('UPDATE trabajos SET presupuesto_id = NULL WHERE id = ?', [trabajoId]);
      return trab[0].identificador;
    });
    if (!resultado) return notFound(res, 'Trabajo');

    await auditar(req, 'desvincular_trabajo_presupuesto', 'presupuesto', id,
      { trabajo_id: trabajoId, trabajo: resultado });
    return success(res, { trabajos: await trabajosDelPresupuesto(id) }, 'Trabajo desvinculado');
  } catch (err) {
    return contestar(res, err, next);
  }
}

// ── Ajustes de la empresa ────────────────────────────────────────────────────

const MAX_AJUSTES = {
  empresa_nombre: 200, empresa_cif: 20, empresa_direccion: 300, empresa_email: 150, empresa_telefono: 40,
  empresa_web: 150, pago_medio: 100, pago_banco: 100, pago_iban: 40, pago_titular: 200, pago_cuando: 200,
};

/** IBAN: letras y cifras, 2 letras + 2 cifras + 11 a 30, y el módulo 97 de ISO 13616. */
function ibanValido(iban) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const movido = iban.slice(4) + iban.slice(0, 4);
  const numerico = movido.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let resto = 0;
  for (const d of numerico) resto = (resto * 10 + Number(d)) % 97;
  return resto === 1;
}

function respuestaAjustes(a) {
  return { ...a, faltan: svc.faltanAjustes(a) };
}

/** GET /presupuestos/ajustes */
async function getAjustes(_req, res, next) {
  try {
    const a = await svc.leerAjustes(query);
    if (!a) return notFound(res, 'Ajustes');
    return success(res, respuestaAjustes(a));
  } catch (err) {
    return next(err);
  }
}

/** PUT /presupuestos/ajustes — cada apartado se guarda por separado: solo cambian las claves que vienen. */
async function putAjustes(req, res, next) {
  try {
    const b = req.body || {};
    const cambios = {};
    for (const [campo, max] of Object.entries(MAX_AJUSTES)) {
      if (!(campo in b)) continue;
      let v = texto(b[campo]);
      if (v && v.length > max) return error(res, `${campo}: máximo ${max} caracteres`, 400);
      if (campo === 'pago_iban' && v) {
        v = v.replace(/\s/g, '').toUpperCase();
        if (!ibanValido(v)) return error(res, 'El IBAN no es válido', 400);
      }
      if (campo === 'empresa_nombre' && !v) return error(res, 'El nombre de la empresa es obligatorio', 400);
      cambios[campo] = v;
    }
    if ('validez_dias' in b) {
      const d = entero(b.validez_dias, 1, 365);
      if (Number.isNaN(d)) return error(res, 'La validez es de 1 a 365 días', 400);
      cambios.validez_dias = d;
    }
    if ('condiciones_defecto' in b) {
      const lista = b.condiciones_defecto;
      if (!Array.isArray(lista) || lista.length > 20) return error(res, 'Condiciones no válidas', 400);
      const limpias = lista.map(c => ({ titulo: texto(c?.titulo) || '', texto: texto(c?.texto) }));
      if (limpias.some(c => !c.texto || c.texto.length > 500 || c.titulo.length > 60)) {
        return error(res, 'Cada condición necesita texto (hasta 500 caracteres) y un título de hasta 60', 400);
      }
      cambios.condiciones_defecto = limpias;
    }
    const campos = Object.keys(cambios);
    if (!campos.length) return error(res, 'No hay nada que guardar', 400);

    const antes = await svc.leerAjustes(query);
    if (!antes) return notFound(res, 'Ajustes');
    const sets = campos.map(c => `${c} = ?`);
    const valores = campos.map(c => (c === 'condiciones_defecto' ? JSON.stringify(cambios[c]) : cambios[c]));
    await query(
      `UPDATE presupuesto_ajustes SET ${sets.join(', ')}, updated_by = ?, updated_at = ? WHERE id = 1`,
      [...valores, req.user.id, ahora()]
    );

    const detalle = {};
    for (const c of campos) {
      detalle[c] = c === 'condiciones_defecto'
        ? { antes: antes[c].length, despues: cambios[c].length }
        : { antes: antes[c] ?? null, despues: cambios[c] };
    }
    await auditar(req, 'update_ajustes_presupuestos', 'presupuesto_ajustes', 1, detalle);
    const a = await svc.leerAjustes(query);
    return success(res, respuestaAjustes(a), 'Ajustes guardados');
  } catch (err) {
    return next(err);
  }
}

// ── Numeración ───────────────────────────────────────────────────────────────

/** GET /presupuestos/contadores */
async function getContadores(_req, res, next) {
  try {
    const data = await svc.estadoContadores(query, aniosContadorEditables(fechaEnEspana()));
    return success(res, data);
  } catch (err) {
    return next(err);
  }
}

/** PUT /presupuestos/contadores/:anio  { ultimo } */
async function putContador(req, res, next) {
  try {
    const hoy = fechaEnEspana();
    const editables = aniosContadorEditables(hoy);
    const anio = Number(req.params.anio);
    if (!editables.includes(anio)) {
      return error(res, `Solo se puede ajustar la numeración de ${editables[0]} y ${editables[1]}`, 400);
    }
    const ultimo = entero(req.body?.ultimo, 0, PRESUPUESTO_NUMERO_MAX);
    if (Number.isNaN(ultimo)) {
      return error(res, `El último número es un entero de 0 a ${PRESUPUESTO_NUMERO_MAX}`, 400);
    }

    const cambio = await transaction((conn) => svc.fijarUltimo(conn, anio, ultimo, req.user.id));
    await auditar(req, 'contador_presupuestos', 'presupuesto_contador', anio,
      { anio, antes: cambio.antes, despues: cambio.despues });
    const [estado] = await svc.estadoContadores(query, [anio]);
    return success(res, { ...estado, siguiente: ultimo + 1 }, 'Numeración guardada');
  } catch (err) {
    return contestar(res, err, next);
  }
}

// ── Clientes ─────────────────────────────────────────────────────────────────

const COLUMNAS_CLIENTE = `c.id, c.tipo_documento, c.documento, c.documento_extranjero, c.razon_social, c.direccion,
  c.web, c.contacto, c.cargo, c.email, c.telefono, c.notas, c.ultimo_uso_at, c.anonimizado_at, c.updated_at`;

/** GET /presupuestos/clientes?q=&page=&limit= (con limit=10 sirve para el autocompletado) */
async function listClientes(req, res, next) {
  try {
    const q = req.query || {};
    const donde = [];
    const params = [];
    const busca = texto(q.q);
    if (busca) {
      const doc = normalizarDocumento(busca);
      donde.push(doc ? '(c.razon_social LIKE ? OR c.documento LIKE ?)' : 'c.razon_social LIKE ?');
      params.push(`%${escaparLike(busca)}%`);
      if (doc) params.push(`%${escaparLike(doc)}%`);
    }
    const page = Math.max(1, entero(q.page, 1, 100000) || 1);
    const limit = Math.min(100, Math.max(1, entero(q.limit, 1, 100) || LIMITE_LISTA));
    const where = donde.length ? `WHERE ${donde.join(' AND ')}` : '';
    const [[{ total }]] = await query(`SELECT COUNT(*) AS total FROM clientes c ${where}`, params);
    const [filas] = await query(
      `SELECT ${COLUMNAS_CLIENTE},
              (SELECT COUNT(*) FROM presupuestos p WHERE p.cliente_id = c.id) AS n_presupuestos
         FROM clientes c ${where}
        ORDER BY c.razon_social, c.id LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    return success(res, { data: filas, total: Number(total), page, limit });
  } catch (err) {
    return next(err);
  }
}

/** GET /presupuestos/clientes/documento/:doc — 404 si no hay ficha con ese documento. */
async function clientePorDocumento(req, res, next) {
  try {
    const doc = normalizarDocumento(req.params.doc);
    if (!doc) return notFound(res, 'Cliente');
    const [filas] = await query(`SELECT ${COLUMNAS_CLIENTE} FROM clientes c WHERE c.documento = ?`, [doc]);
    if (!filas?.[0]) return notFound(res, 'Cliente');
    return success(res, filas[0]);
  } catch (err) {
    return next(err);
  }
}

/** GET /presupuestos/clientes/:id — la ficha y sus presupuestos. */
async function getCliente(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Cliente');
    const [filas] = await query(`SELECT ${COLUMNAS_CLIENTE} FROM clientes c WHERE c.id = ?`, [id]);
    if (!filas?.[0]) return notFound(res, 'Cliente');
    const hoy = fechaEnEspana();
    const [presupuestos] = await query(
      `SELECT p.id, p.anio, p.numero, p.estado, DATE_FORMAT(p.fecha, '%Y-%m-%d') AS fecha, p.servicio, p.total,
              (CASE WHEN ${svc.SQL_CADUCADO} THEN 'caducado' ELSE p.estado END) AS estado_efectivo
         FROM presupuestos p WHERE p.cliente_id = ? ORDER BY p.anio DESC, p.numero DESC`,
      [hoy, id]
    );
    return success(res, { ...filas[0], presupuestos: presupuestos || [] });
  } catch (err) {
    return next(err);
  }
}

const CAMPOS_CLIENTE = ['tipo_documento', 'documento', 'documento_extranjero', 'razon_social', 'direccion',
  'web', 'contacto', 'cargo', 'email', 'telefono', 'notas'];

/** PUT /presupuestos/clientes/:id — no toca ningún presupuesto (llevan su copia). */
async function updateCliente(req, res, next) {
  try {
    const id = idOpcional(req.params.id);
    if (!id) return notFound(res, 'Cliente');
    const b = req.body || {};
    const nuevo = {
      tipo_documento: b.tipo_documento,
      documento: normalizarDocumento(b.documento),
      documento_extranjero: b.documento_extranjero === true ? 1 : 0,
      razon_social: texto(b.razon_social),
      direccion: texto(b.direccion),
      web: texto(b.web),
      contacto: texto(b.contacto),
      cargo: texto(b.cargo),
      email: texto(b.email),
      telefono: texto(b.telefono),
      notas: texto(b.notas),
    };
    if (!nuevo.razon_social) return error(res, 'Falta la razón social', 400);
    const fallo = errorDocumento(nuevo.tipo_documento, nuevo.documento, !!nuevo.documento_extranjero);
    if (fallo) return error(res, fallo, 400);

    const [filas] = await query(`SELECT ${COLUMNAS_CLIENTE} FROM clientes c WHERE c.id = ?`, [id]);
    const antes = filas?.[0];
    if (!antes) return notFound(res, 'Cliente');
    const [otros] = await query(
      'SELECT id, razon_social FROM clientes WHERE documento = ? AND id <> ?', [nuevo.documento, id]);
    if (otros?.[0]) return error(res, `Ese documento ya es de ${otros[0].razon_social}`, 409);

    try {
      await query(
        `UPDATE clientes SET tipo_documento = ?, documento = ?, documento_extranjero = ?, razon_social = ?,
                direccion = ?, web = ?, contacto = ?, cargo = ?, email = ?, telefono = ?, notas = ?,
                anonimizado_at = NULL, updated_by = ?, updated_at = ? WHERE id = ?`,
        [nuevo.tipo_documento, nuevo.documento, nuevo.documento_extranjero, nuevo.razon_social, nuevo.direccion,
          nuevo.web, nuevo.contacto, nuevo.cargo, nuevo.email, nuevo.telefono, nuevo.notas,
          req.user.id, ahora(), id]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return error(res, 'Ese documento ya es de otra ficha', 409);
      throw err;
    }

    const campos = CAMPOS_CLIENTE.filter(c => !iguales(antes[c], nuevo[c]));
    await auditar(req, 'update_cliente', 'cliente', id, { cliente_id: id, campos });
    const [despues] = await query(`SELECT ${COLUMNAS_CLIENTE} FROM clientes c WHERE c.id = ?`, [id]);
    return success(res, despues[0], 'Cliente guardado');
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  list, get, create, update, cambiarEstado, duplicar, remove, vincularTrabajo, desvincularTrabajo,
  getAjustes, putAjustes, getContadores, putContador,
  listClientes, clientePorDocumento, getCliente, updateCliente,
  ibanValido,
};
