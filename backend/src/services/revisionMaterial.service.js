/**
 * services/revisionMaterial.service.js
 * Revisión obligatoria del material de la ambulancia al iniciar y al
 * finalizar una asignación con ambulancia (v50, MAPA_CODIGO.md §6.1
 * «Revisión de material (v50)»).
 *
 * El responsable marca qué equipos están en la ambulancia; si deja alguno sin
 * marcar tiene que explicar qué ha pasado. La lista vive en una tabla
 * (`revision_material_productos`) y cada revisión guarda una COPIA del nombre
 * por fila: renombrar o retirar un producto no reescribe el histórico.
 *
 * El backend exige que el conjunto de productos enviado sea exactamente el de
 * los activos en ese momento: así nadie guarda una revisión a medias.
 * Una revisión no se rehace (UNIQUE asignación+momento): la primera es la que
 * vale, es evidencia.
 */

'use strict';

const { query } = require('../config/database');
const { ahora } = require('../utils/fecha.utils');
const { errorMotivo } = require('../utils/motivo.utils');
const {
  TIPOS_TRABAJO_SIN_REVISION_MATERIAL,
  REVISION_MATERIAL_NOTA_MAX,
} = require('../config/constants');

/** Productos activos, en el orden en que se enseñan. */
async function productosActivos() {
  const [rows] = await query(
    `SELECT id, nombre FROM revision_material_productos WHERE activo = 1 ORDER BY orden, id`
  );
  return rows;
}

/**
 * Valida lo que manda el cliente contra los productos activos.
 * @returns {{ items: {producto_id:number, presente:boolean}[], faltan: number, nota: string|null } | { error: string }}
 */
function normalizarRevision(raw, productos) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.items)) {
    return { error: 'La revisión de material no es válida' };
  }
  if (raw.nota != null && typeof raw.nota !== 'string') {
    return { error: 'La nota de la revisión de material no es válida' };
  }
  const vistos = new Map();
  for (const it of raw.items) {
    const id = Number(it?.producto_id);
    if (!Number.isInteger(id) || id < 1) return { error: 'Producto no válido en la revisión de material' };
    if (typeof it.presente !== 'boolean') return { error: 'Indica si cada producto está o no está' };
    if (vistos.has(id)) return { error: 'Producto repetido en la revisión de material' };
    vistos.set(id, it.presente);
  }
  const activos = new Set(productos.map(p => Number(p.id)));
  const igual = vistos.size === activos.size && [...vistos.keys()].every(id => activos.has(id));
  if (!igual) {
    return { error: 'La lista de material ha cambiado: cierra y vuelve a abrir la revisión' };
  }
  const items = productos.map(p => ({ producto_id: Number(p.id), presente: vistos.get(Number(p.id)) }));
  const faltan = items.filter(i => !i.presente).length;

  const texto = typeof raw.nota === 'string' ? raw.nota.trim() : '';
  if (faltan > 0 && errorMotivo(texto)) {
    return { error: 'Explica qué ha pasado con el material que falta (al menos 5 caracteres)' };
  }
  if (texto.length > REVISION_MATERIAL_NOTA_MAX) {
    return { error: `La nota no puede pasar de ${REVISION_MATERIAL_NOTA_MAX} caracteres` };
  }
  return { items, faltan, nota: texto || null };
}

/**
 * Guarda cabecera + un item por producto, con el nombre copiado. Choca con
 * UNIQUE(asignacion_id, momento) si ya existe (ER_DUP_ENTRY): lo trata el
 * llamador. `conn` es la conexión de la transacción.
 * @returns {Promise<number>} id de la revisión
 */
async function guardarRevision(conn, { asignacionId, momento, items, faltan, nota, userId, productos }) {
  const [res] = await conn.execute(
    `INSERT INTO asignacion_revisiones_material
       (asignacion_id, momento, faltan, nota, user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [asignacionId, momento, faltan, nota, userId || null, ahora()]
  );
  const revisionId = res.insertId;
  const nombres = new Map(productos.map(p => [Number(p.id), p.nombre]));
  for (const it of items) {
    await conn.execute(
      `INSERT INTO asignacion_revision_material_items (revision_id, producto_id, nombre, presente)
       VALUES (?, ?, ?, ?)`,
      [revisionId, it.producto_id, nombres.get(it.producto_id), it.presente ? 1 : 0]
    );
  }
  return revisionId;
}

/** Las revisiones de una asignación: `{ inicio, fin }`, cada una `null` o completa. */
async function revisionesDe(asignacionId) {
  const [cabeceras] = await query(
    `SELECT rm.id, rm.momento, rm.faltan, rm.nota, rm.created_at,
            rm.repuesto_at, rm.descartado,
            u.id AS user_id, u.nombre AS user_nombre, u.apellidos AS user_apellidos,
            rp.id AS rep_id, rp.nombre AS rep_nombre, rp.apellidos AS rep_apellidos
       FROM asignacion_revisiones_material rm
       LEFT JOIN users u  ON u.id  = rm.user_id
       LEFT JOIN users rp ON rp.id = rm.repuesto_por
      WHERE rm.asignacion_id = ?`,
    [asignacionId]
  );
  const res = { inicio: null, fin: null };
  if (!cabeceras || !cabeceras.length) return res;
  const ids = cabeceras.map(c => c.id);
  const [items] = await query(
    `SELECT revision_id, producto_id, nombre, presente
       FROM asignacion_revision_material_items
      WHERE revision_id IN (${ids.map(() => '?').join(',')})
      ORDER BY producto_id`,
    ids
  );
  for (const c of cabeceras) {
    res[c.momento] = {
      id: c.id,
      faltan: Number(c.faltan),
      nota: c.nota,
      created_at: c.created_at,
      user: c.user_id ? { id: c.user_id, nombre: c.user_nombre, apellidos: c.user_apellidos } : null,
      // v51: solo tiene sentido con faltas; NULL = pendiente de reponer
      repuesto_at: c.repuesto_at || null,
      repuesto_por: c.rep_id ? { id: c.rep_id, nombre: c.rep_nombre, apellidos: c.rep_apellidos } : null,
      // v59: la alerta se quitó con «Descartar» (repuesto_at/_por dicen quién y cuándo)
      descartado: !!c.descartado,
      items: (items || [])
        .filter(i => i.revision_id === c.id)
        .map(i => ({ producto_id: i.producto_id, nombre: i.nombre, presente: !!i.presente })),
    };
  }
  return res;
}

/**
 * ¿Este alias es una VIR o una SVA (la V.A.L.)? Solo lo mira la migración v76
 * para sembrar `vehicles.revision_material`. Se quitan los caracteres que no son
 * letra ni número y se pasa a mayúsculas: «V.I.R.-01» → VIR01 (prefijo VIR),
 * «V.A.L.» → VAL (igualdad, para que «VALDEMORO» NO caiga).
 */
function esVirSva(alias) {
  if (alias === undefined || alias === null) return false;
  const limpio = String(alias).replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
  return limpio.startsWith('VIR') || limpio === 'VAL';
}

/**
 * ¿Esta asignación lleva revisión? Solo con ambulancia, de un tipo que la pida
 * y de un vehículo que la lleve (`vehiculo_revision_material` = 0 en la VIR y la
 * SVA, v76; ausente/null = la lleva).
 */
function exigeRevision(asig) {
  return !asig.solo_personal
    && !asig.tramo_de
    && !(asig.trabajo && TIPOS_TRABAJO_SIN_REVISION_MATERIAL.includes(asig.trabajo.tipo))
    && !(asig.vehiculo_revision_material != null && !Number(asig.vehiculo_revision_material));
}

/** Falta la de inicio y no está exenta. */
function revisionInicioPendiente(asig) {
  return exigeRevision(asig)
    && !asig.revision_material_exenta
    && !asig.revision_material?.inicio;
}

module.exports = {
  productosActivos,
  normalizarRevision,
  guardarRevision,
  revisionesDe,
  exigeRevision,
  esVirSva,
  revisionInicioPendiente,
};
