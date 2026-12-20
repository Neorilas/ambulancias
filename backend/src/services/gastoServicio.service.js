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
const { textoCaducidad, totalMedicacion, totalBotiquin, textoGasto } = require('../utils/gastoTexto.utils');
const { botiquinesDeAsignacion, lotesDisponiblesBotiquin } = require('./botiquines.service');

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
 * Lista de líneas {lote_id, cantidad} con las mismas reglas para la
 * medicación y para el botiquín. Un lote repetido se suma.
 */
function leerLineas(raw, { lista, lote, cantidad }) {
  if (raw == null) return { lineas: [] };
  if (!Array.isArray(raw)) return { error: `${lista} tiene que ser una lista` };
  if (raw.length > MAX_LINEAS) return { error: `Como mucho ${MAX_LINEAS} lotes por tanda` };
  const porLote = new Map();
  for (const l of raw) {
    const id = Number(l?.lote_id);
    const c = Number(l?.cantidad);
    if (!Number.isInteger(id) || id < 1) return { error: lote };
    if (!Number.isInteger(c) || c < 1 || c > MAX_CANTIDAD) {
      return { error: `La cantidad de ${cantidad} tiene que ir de 1 a ${MAX_CANTIDAD}` };
    }
    porLote.set(id, (porLote.get(id) || 0) + c);
  }
  return { lineas: [...porLote].map(([lote_id, cantidad]) => ({ lote_id, cantidad })) };
}

/**
 * Valida una tanda tal como llega. Un lote repetido se suma. Un solo origen:
 * `botiquin_id` null = la ambulancia (con su `medicacion`); con valor = ese
 * botiquín (con sus líneas en `botiquin`, sin medicación de la ambulancia).
 * @returns {{ material:string, medicacion:{lote_id:number,cantidad:number}[], botiquin_id:number|null,
 *             botiquin:{lote_id:number,cantidad:number}[], cliente_id:string|null,
 *             momento:'servicio'|'cierre', apuntado_at:Date|null } | { error:string }}
 */
function normalizarTanda(body) {
  const b = body || {};
  if (b.material != null && typeof b.material !== 'string') return { error: 'El material tiene que ser texto' };
  const material = (b.material || '').trim();
  if (material.length > MAX_TEXTO) return { error: `El material no puede pasar de ${MAX_TEXTO} caracteres` };

  const med = leerLineas(b.medicacion, {
    lista: 'La medicación', lote: 'Lote de medicación no válido', cantidad: 'cada medicamento',
  });
  if (med.error) return { error: med.error };
  const medicacion = med.lineas;

  let botiquin_id = null;
  if (b.botiquin_id != null) {
    botiquin_id = Number(b.botiquin_id);
    if (!Number.isInteger(botiquin_id) || botiquin_id < 1) return { error: 'Botiquín no válido' };
  }
  const bot = leerLineas(b.botiquin, {
    lista: 'El material del botiquín', lote: 'Lote del botiquín no válido', cantidad: 'cada producto del botiquín',
  });
  if (bot.error) return { error: bot.error };
  const botiquin = bot.lineas;
  if (botiquin.length && !botiquin_id) return { error: 'Falta decir de qué botiquín sale el material' };
  if (botiquin_id && medicacion.length) return { error: 'La medicación de la ambulancia va en otra tanda' };

  if (!material && !medicacion.length && !botiquin.length) {
    return { error: 'Escribe el material gastado o marca la medicación que habéis usado' };
  }
  if ((medicacion.length || botiquin.length) && b.caducidades_revisadas !== true) {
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
    material, medicacion, botiquin_id, botiquin, cliente_id, momento,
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
 * Además, los botiquines que lleva la asignación con sus lotes (v68), también
 * cuando la ambulancia no tiene medicación cargada o no es ambulancia.
 * @returns {{ ubicacion, motivo: null|'sin_ambulancia'|'no_es_ubicacion'|'sin_cargar', lotes, botiquines }}
 */
async function medicacionDisponible(asig, hoy) {
  const ambulancia = await medicacionDeAmbulancia(asig, hoy);
  return { ...ambulancia, botiquines: await botiquinesDisponibles(asig.id, hoy) };
}

async function medicacionDeAmbulancia(asig, hoy) {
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

/** Los botiquines de la asignación con sus lotes gastables: [{id, nombre, lotes}]. */
async function botiquinesDisponibles(asignacionId, hoy) {
  const lista = await botiquinesDeAsignacion({ query }, asignacionId);
  const salida = [];
  for (const b of lista) {
    salida.push({ id: b.id, nombre: b.nombre, lotes: await lotesDisponiblesBotiquin({ query }, b.id, hoy) });
  }
  return salida;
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
            g.botiquin_id, b.nombre AS botiquin_nombre, g.apuntado_at, g.created_at, g.editado_at, ${USUARIO('ue')} AS editado_por_nombre
       FROM asignacion_gasto_tandas g
       LEFT JOIN users u ON u.id = g.user_id
       LEFT JOIN users ue ON ue.id = g.editado_por
       LEFT JOIN botiquines b ON b.id = g.botiquin_id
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
  const [lineasBot] = await ejecutar(
    `SELECT abm.id, abm.tanda_id, abm.lote_id, abm.producto_id, DATE_FORMAT(abm.caducidad, '%Y-%m-%d') AS caducidad,
            abm.cantidad, abm.quitada_at, ${USUARIO('uq')} AS quitada_por_nombre,
            p.nombre, p.presentacion
       FROM asignacion_botiquin_material abm
       JOIN material_productos p ON p.id = abm.producto_id
       LEFT JOIN users uq ON uq.id = abm.quitada_por
      WHERE abm.tanda_id IN (${ids.map(() => '?').join(',')})
      ORDER BY abm.id`,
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
    botiquin: lineasBot.filter(l => l.tanda_id === t.id).map(l => ({
      id: l.id, lote_id: l.lote_id, producto_id: l.producto_id, nombre: l.nombre, presentacion: l.presentacion,
      caducidad: l.caducidad || null, cantidad: Number(l.cantidad),
      quitada_at: l.quitada_at || null, quitada_por: l.quitada_por_nombre || null,
    })),
  }));
}

module.exports = {
  MAX_TEXTO, MAX_LINEAS, MAX_CANTIDAD, SIN_GASTO, MARGEN_RELOJ_MS,
  cargarAsignacion, puedeApuntarGasto, puedeVerGasto, motivoCerrada,
  normalizarTanda, fechaApuntado, ubicacionDe, medicacionDisponible, leerGasto,
  textoCaducidad, totalMedicacion, totalBotiquin, textoGasto,
};
