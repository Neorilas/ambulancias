/**
 * services/gastoServicio.service.js
 * Material y medicación gastados DURANTE el servicio, por tandas (v67,
 * MAPA_CODIGO.md §2.10 «Gasto durante el servicio»).
 *
 * Cada «Guardar» de alguien de la ambulancia es una tanda: el material en
 * texto libre (como siempre, sin catálogo ni cantidades) y, si acaso, la
 * medicación y los sueros cargados en la ambulancia, que SÍ restan del lote
 * con un movimiento `uso` (§2.13). Al cerrar, `material_usado` se monta aquí
 * con todas las tandas, para que ficha, historial, auditoría y Reposición
 * sigan leyendo el texto de siempre.
 *
 * SQL y reglas puras; la autorización y las transacciones, en
 * gastoServicio.controller. No importa ningún controlador.
 */

'use strict';

const { query } = require('../config/database');
const { PERMISSIONS } = require('../config/constants');
const { hasPermission } = require('../middleware/roles.middleware');
const coordinadores = require('./coordinadores.service');
const { rolEnAsignacion, esCoordinador } = require('./asignaciones.service');
const { STOCK_LOTES_MED, NOMBRE_UBICACION, USUARIO } = require('./medicacion.service');
const { textoCaducidad, totalMedicacion, textoGasto } = require('../utils/gastoTexto.utils');

const MAX_TEXTO = 2000;
const MAX_LINEAS = 30;
const MAX_CANTIDAD = 99;
// Un `apuntado_at` del móvil más adelantado que esto no se cree
const MARGEN_RELOJ_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIN_GASTO = 'Sin gasto de material';

/**
 * La asignación con lo justo para decidir quién puede qué: estado, sellos,
 * vehículo, miembros y coordinadores. Más ligera que getAsignacionCompleta
 * (fotos, incidencias, revisiones…), que aquí no hacen falta.
 */
async function cargarAsignacion(id) {
  const [rows] = await query(
    `SELECT al.id, al.user_id, al.vehicle_id, al.trabajo_id, al.estado, al.solo_personal, al.tramo_de,
            al.inicio_real_at, al.finalizado_at, al.finalizado_por,
            v.alias AS vehiculo_alias, v.matricula,
            ${USUARIO('uf')} AS finalizado_por_nombre
       FROM asignaciones_libres al
       LEFT JOIN vehicles v ON v.id = al.vehicle_id
       LEFT JOIN users uf ON uf.id = al.finalizado_por
      WHERE al.id = ? AND al.deleted_at IS NULL`,
    [id]
  );
  const asig = rows[0];
  if (!asig) return null;
  asig.solo_personal = !!Number(asig.solo_personal);
  const [miembros] = await query(
    'SELECT user_id, rol FROM asignacion_usuarios WHERE asignacion_id = ? ORDER BY orden, created_at',
    [id]
  );
  asig.responsables = miembros.filter(m => m.rol === 'responsable').map(m => ({ id: m.user_id }));
  asig.personal = miembros.filter(m => m.rol === 'personal').map(m => ({ id: m.user_id }));
  asig.trabajo = asig.trabajo_id ? { coordinadores: await coordinadores.coordinadoresDe(asig.trabajo_id) } : null;
  return asig;
}

/**
 * Apuntar, corregir o quitar gasto: cualquiera de la ambulancia (conductores
 * y equipo: decisión del usuario, 2026-12-19) y gestión. El coordinador solo
 * si va en ella (entonces es miembro); si no, solo lo ve.
 */
function puedeApuntarGasto(asig, user) {
  return hasPermission(user, PERMISSIONS.MANAGE_TRABAJOS) || !!rolEnAsignacion(asig, user.id);
}

/** Verlo: los de la ambulancia, cualquier coordinador del trabajo y gestión. */
function puedeVerGasto(asig, user) {
  return puedeApuntarGasto(asig, user) || esCoordinador(asig, user.id);
}

/** ¿Está abierta para apuntar? Iniciada y sin finalizar. null si sí; el motivo si no. */
function motivoCerrada(asig) {
  if (asig.estado === 'finalizada') return 'La asignación ya está finalizada: ya no se puede cambiar el material gastado';
  if (asig.estado === 'cancelada') return 'La asignación está cancelada';
  if (!asig.inicio_real_at || asig.estado !== 'activa') return 'Primero hay que pulsar «Inicio de la asignación»';
  return null;
}

/**
 * Valida una tanda tal como llega. Un lote repetido se suma.
 * @returns {{ material:string, medicacion:{lote_id:number,cantidad:number}[], cliente_id:string|null,
 *             momento:'servicio'|'cierre', apuntado_at:Date|null } | { error:string }}
 */
function normalizarTanda(body) {
  const b = body || {};
  if (b.material != null && typeof b.material !== 'string') return { error: 'El material tiene que ser texto' };
  const material = (b.material || '').trim();
  if (material.length > MAX_TEXTO) return { error: `El material no puede pasar de ${MAX_TEXTO} caracteres` };

  const raw = b.medicacion == null ? [] : b.medicacion;
  if (!Array.isArray(raw)) return { error: 'La medicación tiene que ser una lista' };
  if (raw.length > MAX_LINEAS) return { error: `Como mucho ${MAX_LINEAS} lotes por tanda` };
  const porLote = new Map();
  for (const l of raw) {
    const id = Number(l?.lote_id);
    const c = Number(l?.cantidad);
    if (!Number.isInteger(id) || id < 1) return { error: 'Lote de medicación no válido' };
    if (!Number.isInteger(c) || c < 1 || c > MAX_CANTIDAD) {
      return { error: `La cantidad de cada medicamento tiene que ir de 1 a ${MAX_CANTIDAD}` };
    }
    porLote.set(id, (porLote.get(id) || 0) + c);
  }
  const medicacion = [...porLote].map(([lote_id, cantidad]) => ({ lote_id, cantidad }));

  if (!material && !medicacion.length) {
    return { error: 'Escribe el material gastado o marca la medicación que habéis usado' };
  }
  if (medicacion.length && b.caducidades_revisadas !== true) {
    return { error: 'Marca «He comprobado que las caducidades coinciden con lo administrado»' };
  }

  let cliente_id = null;
  if (b.cliente_id != null) {
    if (typeof b.cliente_id !== 'string' || !UUID.test(b.cliente_id)) return { error: 'cliente_id no válido' };
    cliente_id = b.cliente_id.toLowerCase();
  }
  const momento = b.momento === 'cierre' ? 'cierre' : 'servicio';
  const apuntado = b.apuntado_at ? new Date(b.apuntado_at) : null;
  return {
    material, medicacion, cliente_id, momento,
    apuntado_at: apuntado && !Number.isNaN(apuntado.getTime()) ? apuntado : null,
  };
}

/**
 * Cuándo se apuntó: el reloj del móvil (la tanda pudo esperar sin red) solo
 * si cae entre el inicio de la asignación y ahora + 5 min; si no, la llegada.
 * Contrato de fechas: el reloj del servidor manda.
 */
function fechaApuntado(apuntadoAt, inicioReal, llegada) {
  if (!apuntadoAt) return llegada;
  const t = apuntadoAt.getTime();
  const desde = inicioReal ? new Date(inicioReal).getTime() : -Infinity;
  if (t < desde || t > llegada.getTime() + MARGEN_RELOJ_MS) return llegada;
  return apuntadoAt;
}

/** La ubicación de medicación de la ambulancia, o null si no es ubicación (o está quitada). */
async function ubicacionDe(vehicleId, ejecutar = query) {
  if (!vehicleId) return null;
  const [rows] = await ejecutar(
    `SELECT u.id, ${NOMBRE_UBICACION} AS nombre
       FROM medicacion_ubicaciones u LEFT JOIN vehicles v ON v.id = u.vehicle_id
      WHERE u.tipo = 'ambulancia' AND u.vehicle_id = ? AND u.activa = 1`,
    [vehicleId]
  );
  return rows[0] || null;
}

/**
 * Los lotes con existencias de la ambulancia, SIN los caducados (decisión del
 * usuario: «no debería haberlos»). Los «Sin fecha» sí, como «sin fecha».
 * @returns {{ ubicacion, motivo: null|'sin_ambulancia'|'no_es_ubicacion'|'sin_cargar', lotes }}
 */
async function medicacionDisponible(asig, hoy) {
  if (asig.solo_personal || !asig.vehicle_id) return { ubicacion: null, motivo: 'sin_ambulancia', lotes: [] };
  const ubicacion = await ubicacionDe(asig.vehicle_id);
  if (!ubicacion) return { ubicacion: null, motivo: 'no_es_ubicacion', lotes: [] };
  const [rows] = await query(
    `SELECT ls.id AS lote_id, ls.medicamento_id, DATE_FORMAT(ls.caducidad, '%Y-%m-%d') AS caducidad,
            ls.stock AS quedan, m.nombre, m.tipo_dosis, m.es_suero
       FROM (${STOCK_LOTES_MED}) ls
       JOIN medicamentos m ON m.id = ls.medicamento_id
      WHERE ls.ubicacion_id = ? AND ls.stock > 0 AND (ls.caducidad IS NULL OR ls.caducidad >= ?)
      ORDER BY m.nombre, m.tipo_dosis, ls.caducidad IS NULL, ls.caducidad`,
    [ubicacion.id, hoy]
  );
  const lotes = rows.map(r => ({
    lote_id: r.lote_id, medicamento_id: r.medicamento_id, nombre: r.nombre, tipo_dosis: r.tipo_dosis,
    es_suero: !!Number(r.es_suero), caducidad: r.caducidad || null, quedan: Number(r.quedan),
  }));
  return { ubicacion, motivo: lotes.length ? null : 'sin_cargar', lotes };
}

/**
 * Todas las tandas de la asignación con su medicación (también la quitada,
 * marcada), en orden. `bloquear` lee con FOR SHARE: el cierre lo usa con la
 * asignación ya bloqueada, para ver lo último que haya llegado.
 */
async function leerGasto(asignacionId, ejecutor = query, { bloquear = false } = {}) {
  // `query` o la conexión de una transacción
  const ejecutar = typeof ejecutor === 'function' ? ejecutor : (sql, p) => ejecutor.query(sql, p);
  const [tandas] = await ejecutar(
    `SELECT g.id, g.user_id, ${USUARIO('u')} AS usuario, g.momento, g.material, g.cliente_id,
            g.apuntado_at, g.created_at, g.editado_at, ${USUARIO('ue')} AS editado_por_nombre
       FROM asignacion_gasto_tandas g
       LEFT JOIN users u ON u.id = g.user_id
       LEFT JOIN users ue ON ue.id = g.editado_por
      WHERE g.asignacion_id = ?
      ORDER BY g.apuntado_at, g.id${bloquear ? ' FOR SHARE OF g' : ''}`,
    [asignacionId]
  );
  if (!tandas.length) return [];
  const ids = tandas.map(t => t.id);
  const [lineas] = await ejecutar(
    `SELECT am.id, am.tanda_id, am.lote_id, am.medicamento_id, DATE_FORMAT(am.caducidad, '%Y-%m-%d') AS caducidad,
            am.cantidad, am.quitada_at, ${USUARIO('uq')} AS quitada_por_nombre,
            m.nombre, m.tipo_dosis, m.es_suero
       FROM asignacion_medicacion am
       JOIN medicamentos m ON m.id = am.medicamento_id
       LEFT JOIN users uq ON uq.id = am.quitada_por
      WHERE am.tanda_id IN (${ids.map(() => '?').join(',')})
      ORDER BY am.id`,
    ids
  );
  return tandas.map(t => ({
    ...t,
    material: t.material || '',
    medicacion: lineas.filter(l => l.tanda_id === t.id).map(l => ({
      id: l.id, lote_id: l.lote_id, medicamento_id: l.medicamento_id, nombre: l.nombre,
      tipo_dosis: l.tipo_dosis, es_suero: !!Number(l.es_suero), caducidad: l.caducidad || null,
      cantidad: Number(l.cantidad), quitada_at: l.quitada_at || null, quitada_por: l.quitada_por_nombre || null,
    })),
  }));
}

module.exports = {
  MAX_TEXTO, MAX_LINEAS, MAX_CANTIDAD, SIN_GASTO, MARGEN_RELOJ_MS,
  cargarAsignacion, puedeApuntarGasto, puedeVerGasto, motivoCerrada,
  normalizarTanda, fechaApuntado, ubicacionDe, medicacionDisponible, leerGasto,
  textoCaducidad, totalMedicacion, textoGasto,
};
