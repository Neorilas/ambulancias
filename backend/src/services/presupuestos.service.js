/**
 * services/presupuestos.service.js
 * SQL de los presupuestos (v69, MAPA_CODIGO.md §2.17): numeración, fichas de
 * cliente, líneas, ajustes de la empresa y lectura del presupuesto.
 *
 * Todo lo que escribe recibe la `conn` de `transaction()`: `LAST_INSERT_ID()`
 * es por CONEXIÓN, así que el INSERT del contador y su SELECT tienen que ir en
 * la misma. Las fechas-hora, con `ahora()` (nunca NOW()); «hoy» lo pone quien
 * llama, con `fechaEnEspana()`.
 */

'use strict';

const { ahora } = require('../utils/fecha.utils');
const {
  normalizarDocumento, errorDocumento, numeroPresupuesto,
} = require('../utils/presupuestos.utils');

/** Un fallo «de negocio» con su código HTTP: el controlador lo convierte en respuesta. */
class ErrorDeNegocio extends Error {
  constructor(mensaje, status = 400) {
    super(mensaje);
    this.status = status;
  }
}

/** Fijar el último número por debajo de lo que la app ya ha dado. */
class ContadorPorDebajoError extends ErrorDeNegocio {
  constructor(anio, maxUsado) {
    super(`La app ya ha dado el ${numeroPresupuesto(maxUsado, anio)}: el último número no puede ser menor que ${maxUsado}`, 409);
    this.maxUsado = maxUsado;
  }
}

// DATE_FORMAT: un DATE leído con la sesión en UTC llega como Date a medianoche
// y el navegador lo pintaría el día anterior (nunca `new Date(texto)`).
const COLUMNAS = `p.id, p.anio, p.numero, p.estado,
  DATE_FORMAT(p.fecha, '%Y-%m-%d') AS fecha, p.validez_dias,
  DATE_FORMAT(p.valido_hasta, '%Y-%m-%d') AS valido_hasta,
  p.cliente_id, p.cliente_tipo_documento, p.cliente_documento, p.cliente_documento_extranjero,
  p.cliente_nombre, p.cliente_direccion, p.cliente_contacto, p.cliente_cargo,
  p.cliente_email, p.cliente_telefono, p.cliente_web,
  p.servicio, p.lugar,
  DATE_FORMAT(p.servicio_fecha, '%Y-%m-%d') AS servicio_fecha,
  DATE_FORMAT(p.servicio_fecha_fin, '%Y-%m-%d') AS servicio_fecha_fin,
  p.servicio_horario, p.descripcion, p.iva_porcentaje, p.base, p.cuota_iva, p.total,
  p.pago_cuando, p.condiciones, p.emisor, p.logo, p.enviado_at, p.cerrado_at, p.anonimizado_at,
  p.created_at, p.updated_at`;

// «Caducado» no se guarda: es un enviado con la validez pasada. Un parámetro: hoy ('YYYY-MM-DD').
const SQL_CADUCADO = `(p.estado = 'enviado' AND p.valido_hasta < ?)`;

/** Ejecuta con una conexión de transacción o con el `query` del pool. Devuelve [filas]. */
function ejecutar(db, sql, params) {
  return typeof db === 'function' ? db(sql, params) : db.query(sql, params);
}

/** mysql2 devuelve el JSON ya parseado; un driver que lo dé como texto también vale. */
function aJson(v, porDefecto) {
  if (v === null || v === undefined) return porDefecto;
  if (typeof v === 'string') {
    try { return JSON.parse(v); } catch { return porDefecto; }
  }
  return v;
}

// ── Numeración ───────────────────────────────────────────────────────────────

/**
 * El número siguiente del año, dentro de la transacción del alta. El
 * `ON DUPLICATE KEY UPDATE` bloquea la fila del contador: dos altas a la vez
 * salen una detrás de otra. MySQL aplica las asignaciones de izquierda a
 * derecha: `max_usado` va DESPUÉS de `ultimo` para ver el valor ya subido.
 */
async function siguienteNumero(conn, anio) {
  await conn.query(
    `INSERT INTO presupuesto_contadores (anio, ultimo, max_usado, updated_at)
     VALUES (?, LAST_INSERT_ID(1), 1, ?)
     ON DUPLICATE KEY UPDATE ultimo = LAST_INSERT_ID(ultimo + 1),
                             max_usado = GREATEST(max_usado, ultimo),
                             updated_at = VALUES(updated_at)`,
    [anio, ahora()]
  );
  const [[fila]] = await conn.query('SELECT LAST_INSERT_ID() AS n');
  return Number(fila.n);
}

/** [{ anio, ultimo|null, max_usado, configurado, siguiente, updated_by_nombre, updated_at }] de esos años. */
async function estadoContadores(db, anios) {
  const [filas] = await ejecutar(db,
    `SELECT c.anio, c.ultimo, c.max_usado, c.updated_at,
            NULLIF(TRIM(CONCAT(COALESCE(u.nombre, ''), ' ', COALESCE(u.apellidos, ''))), '') AS updated_by_nombre
       FROM presupuesto_contadores c LEFT JOIN users u ON u.id = c.updated_by
      WHERE c.anio IN (${anios.map(() => '?').join(', ')})`,
    anios
  );
  return anios.map((anio) => {
    const f = (filas || []).find(x => Number(x.anio) === Number(anio));
    return {
      anio,
      ultimo: f ? Number(f.ultimo) : null,
      max_usado: f ? Number(f.max_usado) : 0,
      configurado: !!f,
      siguiente: (f ? Number(f.ultimo) : 0) + 1,
      updated_by_nombre: f?.updated_by_nombre ?? null,
      updated_at: f?.updated_at ?? null,
    };
  });
}

/**
 * Indica a mano el último número que ya existe. Nunca por debajo de
 * `max_usado` (lo que la app ha dado de verdad): los borradores borrados y la
 * retención quitan filas, así que un MAX(numero) permitiría repetir un número
 * que ya recibió un cliente.
 */
async function fijarUltimo(conn, anio, ultimo, userId) {
  const [[fila]] = await conn.query(
    'SELECT ultimo, max_usado FROM presupuesto_contadores WHERE anio = ? FOR UPDATE', [anio]);
  if (fila && ultimo < Number(fila.max_usado)) throw new ContadorPorDebajoError(anio, Number(fila.max_usado));
  await conn.query(
    `INSERT INTO presupuesto_contadores (anio, ultimo, max_usado, updated_by, updated_at)
     VALUES (?, ?, 0, ?, ?)
     ON DUPLICATE KEY UPDATE ultimo = VALUES(ultimo), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
    [anio, ultimo, userId, ahora()]
  );
  return { antes: fila ? Number(fila.ultimo) : null, despues: ultimo };
}

// ── Clientes ─────────────────────────────────────────────────────────────────

/**
 * Elige o crea la ficha por documento (UNIQUE) y la deja con lo escrito.
 * Devuelve su id. `datos` lleva las claves `cliente_*` del presupuesto.
 * Vuelve a tener contacto: deja de estar anonimizada.
 */
async function guardarCliente(conn, datos, userId) {
  const documento = normalizarDocumento(datos.cliente_documento);
  const extranjero = datos.cliente_documento_extranjero ? 1 : 0;
  const fallo = errorDocumento(datos.cliente_tipo_documento, documento, !!extranjero);
  if (fallo) throw new ErrorDeNegocio(fallo, 400);
  const t = ahora();
  await conn.query(
    `INSERT INTO clientes
       (tipo_documento, documento, documento_extranjero, razon_social, direccion, web,
        contacto, cargo, email, telefono, ultimo_uso_at, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       tipo_documento = VALUES(tipo_documento), documento_extranjero = VALUES(documento_extranjero),
       razon_social = VALUES(razon_social), direccion = VALUES(direccion), web = VALUES(web),
       contacto = VALUES(contacto), cargo = VALUES(cargo), email = VALUES(email), telefono = VALUES(telefono),
       ultimo_uso_at = VALUES(ultimo_uso_at), anonimizado_at = NULL,
       updated_by = VALUES(updated_by), updated_at = VALUES(updated_at), id = LAST_INSERT_ID(id)`,
    [datos.cliente_tipo_documento, documento, extranjero, datos.cliente_nombre,
      datos.cliente_direccion ?? null, datos.cliente_web ?? null,
      datos.cliente_contacto ?? null, datos.cliente_cargo ?? null,
      datos.cliente_email ?? null, datos.cliente_telefono ?? null,
      t, userId, userId, t, t]
  );
  const [[fila]] = await conn.query('SELECT LAST_INSERT_ID() AS id');
  return Number(fila.id);
}

// ── Presupuesto ──────────────────────────────────────────────────────────────

/** El presupuesto con sus líneas y su estado efectivo; null si no existe. `bloquear`: FOR UPDATE. */
async function leerPresupuesto(db, id, hoyIso, { bloquear = false } = {}) {
  const [filas] = await ejecutar(db,
    `SELECT ${COLUMNAS}, (CASE WHEN ${SQL_CADUCADO} THEN 'caducado' ELSE p.estado END) AS estado_efectivo
       FROM presupuestos p WHERE p.id = ?${bloquear ? ' FOR UPDATE' : ''}`,
    [hoyIso, id]
  );
  const p = filas?.[0];
  if (!p) return null;
  const [lineas] = await ejecutar(db,
    `SELECT orden, concepto, detalle, unidades, horas, importe
       FROM presupuesto_lineas WHERE presupuesto_id = ? ORDER BY orden`, [id]);
  return {
    ...p,
    condiciones: aJson(p.condiciones, []),
    emisor: aJson(p.emisor, {}),
    lineas: lineas || [],
  };
}

/** Borra y reinserta las líneas (en la misma transacción que el presupuesto). */
async function guardarLineas(conn, presupuestoId, lineas) {
  await conn.query('DELETE FROM presupuesto_lineas WHERE presupuesto_id = ?', [presupuestoId]);
  if (!lineas.length) return;
  await conn.query(
    'INSERT INTO presupuesto_lineas (presupuesto_id, orden, concepto, detalle, unidades, horas, importe) VALUES ?',
    [lineas.map((l, i) => [presupuestoId, i + 1, l.concepto, l.detalle ?? null, l.unidades ?? null, l.horas ?? null, l.importe])]
  );
}

// ── Ajustes de la empresa ────────────────────────────────────────────────────

/** La fila única de ajustes (id 1) con las condiciones ya como lista, o null. */
async function leerAjustes(db) {
  const [filas] = await ejecutar(db,
    `SELECT a.empresa_nombre, a.empresa_cif, a.empresa_direccion, a.empresa_email, a.empresa_telefono,
            a.empresa_web, a.pago_medio, a.pago_banco, a.pago_iban, a.pago_titular, a.pago_cuando,
            a.validez_dias, a.condiciones_defecto, a.updated_at,
            NULLIF(TRIM(CONCAT(COALESCE(u.nombre, ''), ' ', COALESCE(u.apellidos, ''))), '') AS updated_by_nombre
       FROM presupuesto_ajustes a LEFT JOIN users u ON u.id = a.updated_by WHERE a.id = 1`);
  const a = filas?.[0];
  if (!a) return null;
  return { ...a, condiciones_defecto: aJson(a.condiciones_defecto, []) };
}

/** Lo que se copia al presupuesto como `emisor` (JSON). */
function emisorDeAjustes(a) {
  return {
    nombre: a?.empresa_nombre ?? '',
    cif: a?.empresa_cif ?? null,
    direccion: a?.empresa_direccion ?? null,
    email: a?.empresa_email ?? null,
    telefono: a?.empresa_telefono ?? null,
    web: a?.empresa_web ?? null,
    pago_medio: a?.pago_medio ?? null,
    pago_banco: a?.pago_banco ?? null,
    pago_iban: a?.pago_iban ?? null,
    pago_titular: a?.pago_titular ?? null,
  };
}

/** Qué falta de la empresa para el PDF: ['cif', 'direccion'] o []. */
function faltanAjustes(a) {
  const vacio = (v) => !String(v ?? '').trim();
  const faltan = [];
  if (vacio(a?.empresa_cif)) faltan.push('cif');
  if (vacio(a?.empresa_direccion)) faltan.push('direccion');
  return faltan;
}

module.exports = {
  ErrorDeNegocio, ContadorPorDebajoError,
  COLUMNAS, SQL_CADUCADO, aJson,
  siguienteNumero, estadoContadores, fijarUltimo,
  guardarCliente, leerPresupuesto, guardarLineas,
  leerAjustes, emisorDeAjustes, faltanAjustes,
};
