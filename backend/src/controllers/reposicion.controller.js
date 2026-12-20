/**
 * controllers/reposicion.controller.js
 * Reposición del material gastado en las ambulancias (v48, MAPA_CODIGO.md §2.11).
 *
 * Cada cierre de asignación que gastó material (`gasto_material = 1`, lo pone
 * `finalizarAsignacion` con utils/gastoMaterial.js) queda pendiente hasta que
 * administración o un gestor lo marca «Repuesto». El menú enseña cuántos hay
 * pendientes.
 *
 * Desde la v51 también las faltas de la revisión de material (§2.11 «Faltas
 * de la revisión»): cada revisión con `faltan > 0` queda pendiente hasta que
 * alguien la marca «Repuesto». El contador del menú suma las dos cosas.
 *
 * GET    /reposicion?estado=pendiente|repuesto   lista (cierres con gasto)
 * GET    /reposicion/pendientes                  { pendientes: n } (contador del menú: gasto + faltas)
 * GET    /reposicion/faltas?estado=...           lista (revisiones con faltas)
 * POST   /reposicion/faltas/:id/repuesto         marca la revisión repuesta (:id = id de la revisión)
 * POST   /reposicion/faltas/:id/descartado       la descarta: sale de pendientes sin reponer nada (v59)
 * DELETE /reposicion/faltas/:id/repuesto         deshace la marca (repuesto o descartado)
 * GET    /reposicion/botiquines?estado=...       lista (botiquines con gasto, una tarjeta por asignación y botiquín; v68)
 * POST   /reposicion/botiquines/:id/repuesto     marca repuesto (:id = fila de asignacion_botiquines)
 * POST   /reposicion/botiquines/:id/descartado   la descarta
 * DELETE /reposicion/botiquines/:id/repuesto     deshace la marca
 * POST   /reposicion/:id/repuesto                marca repuesto (:id = asignación)
 * POST   /reposicion/:id/descartado              la descarta (v59)
 * DELETE /reposicion/:id/repuesto                deshace la marca (pulsado por error)
 *
 * «Descartar» (v59) usa las mismas columnas _at/_por que «Repuesto» y además
 * pone la marca `descartado`: todo lo que mira «pendiente» (contador, ficha
 * del vehículo, listVehicles) sigue leyendo solo `*_repuesto_at IS NULL`.
 */

'use strict';

const { query } = require('../config/database');
const { success, error, notFound } = require('../utils/response.utils');
const { ahora } = require('../utils/fecha.utils');
const { logAudit } = require('../services/auditoria.service');
const { huboGastoMaterial } = require('../utils/gastoMaterial');
const { WHERE_BOTIQUIN } = require('../services/botiquines.service');

const LIMITE_REPUESTOS = 100;

// Revisiones de material con faltas de asignaciones que siguen vivas
const WHERE_FALTA = `rm.faltan > 0 AND al.deleted_at IS NULL`;

// Solo cierres de verdad: ni borrados ni de trabajos borrados
const WHERE_BASE = `al.estado = 'finalizada' AND al.deleted_at IS NULL AND al.gasto_material = 1`;

/**
 * Red para los cierres que se quedaron sin `gasto_material`: los que hizo el
 * backend viejo en los segundos entre la migración v48 y el arranque del
 * nuevo (la migración solo clasifica lo que ya había). Se clasifican aquí
 * con el mismo criterio que el cierre. Casi siempre no hay ninguno: es un
 * SELECT con índice.
 */
async function clasificarSinMarcar() {
  const [filas] = await query(
    `SELECT al.id, al.material_usado,
            (SELECT COUNT(*) FROM asignacion_material m WHERE m.asignacion_id = al.id) AS productos
       FROM asignaciones_libres al
      WHERE al.estado = 'finalizada' AND al.gasto_material IS NULL`);
  for (const f of filas || []) {
    await query(
      `UPDATE asignaciones_libres SET gasto_material = ? WHERE id = ? AND gasto_material IS NULL`,
      [huboGastoMaterial(f.material_usado, Number(f.productos)) ? 1 : 0, f.id]);
  }
}

// Lo que faltaba en una revisión, como texto comparable (NULL si no hay nombres)
const faltabanDe = (alias) => `(SELECT GROUP_CONCAT(i.nombre ORDER BY i.nombre SEPARATOR '|')
     FROM asignacion_revision_material_items i WHERE i.revision_id = ${alias}.id AND i.presente = 0)`;

/**
 * Una revisión de fin sin reponer que repite exactamente lo que faltaba en la
 * de inicio (también sin reponer) es el mismo aviso: la pantalla las junta en
 * una tarjeta (`agruparFaltas` del front) y el contador no la suma dos veces.
 * Mismo criterio: mismos nombres, sin orden, y alguno.
 */
const ES_FALTA_REPETIDA = `rm.momento = 'fin' AND EXISTS (
  SELECT 1 FROM asignacion_revisiones_material ri
   WHERE ri.asignacion_id = rm.asignacion_id AND ri.momento = 'inicio'
     AND ri.faltan > 0 AND ri.repuesto_at IS NULL
     AND ${faltabanDe('ri')} = ${faltabanDe('rm')})`;

async function contarPendientes() {
  await clasificarSinMarcar();
  const [rows] = await query(
    `SELECT COUNT(*) AS n FROM asignaciones_libres al
      WHERE ${WHERE_BASE} AND al.material_repuesto_at IS NULL`);
  const [faltas] = await query(
    `SELECT COUNT(*) AS n
       FROM asignacion_revisiones_material rm
       JOIN asignaciones_libres al ON al.id = rm.asignacion_id
      WHERE ${WHERE_FALTA} AND rm.repuesto_at IS NULL AND NOT (${ES_FALTA_REPETIDA})`);
  // El gasto de los botiquines (v68), al final: los tests encolan por orden
  const [botiquines] = await query(
    `SELECT COUNT(*) AS n
       FROM asignacion_botiquines ab
       JOIN asignaciones_libres al ON al.id = ab.asignacion_id
      WHERE ${WHERE_BOTIQUIN} AND ab.repuesto_at IS NULL`);
  return Number(rows[0]?.n || 0) + Number(faltas[0]?.n || 0) + Number(botiquines?.[0]?.n || 0);
}

// GET /reposicion/pendientes
async function pendientes(req, res, next) {
  try {
    return success(res, { pendientes: await contarPendientes() });
  } catch (err) { next(err); }
}

// GET /reposicion?estado=pendiente|repuesto
async function listReposicion(req, res, next) {
  try {
    const estado = req.query.estado || 'pendiente';
    if (!['pendiente', 'repuesto'].includes(estado)) return error(res, 'estado tiene que ser pendiente o repuesto', 400);
    const repuesto = estado === 'repuesto';
    if (!repuesto) await clasificarSinMarcar();

    // Pendientes: los más antiguos arriba (los que más llevan esperando).
    // Repuestos: los últimos marcados, con tope (es un histórico).
    const [rows] = await query(
      `SELECT al.id, al.trabajo_id, al.vehicle_id, al.solo_personal,
              al.material_usado, al.finalizado_at,
              al.material_repuesto_at, al.material_repuesto_por, al.material_descartado,
              v.matricula, v.alias AS vehiculo_alias,
              t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre,
              fp.nombre AS cerrado_por_nombre, fp.apellidos AS cerrado_por_apellidos,
              rp.nombre AS repuesto_por_nombre, rp.apellidos AS repuesto_por_apellidos
         FROM asignaciones_libres al
         LEFT JOIN vehicles v  ON v.id  = al.vehicle_id
         LEFT JOIN trabajos t  ON t.id  = al.trabajo_id
         LEFT JOIN users    fp ON fp.id = al.finalizado_por
         LEFT JOIN users    rp ON rp.id = al.material_repuesto_por
        WHERE ${WHERE_BASE}
          AND al.material_repuesto_at IS ${repuesto ? 'NOT NULL' : 'NULL'}
        ORDER BY ${repuesto ? 'al.material_repuesto_at DESC, al.id DESC' : 'al.finalizado_at DESC, al.id DESC'}
        ${repuesto ? `LIMIT ${LIMITE_REPUESTOS}` : ''}`);

    // El equipo que firmó el cierre: los de la asignación, responsable primero
    const ids = rows.map(r => r.id);
    const equipo = new Map();
    const productos = new Map();
    if (ids.length) {
      const marcas = ids.map(() => '?').join(',');
      const [miembros] = await query(
        `SELECT au.asignacion_id, u.nombre, u.apellidos, au.rol
           FROM asignacion_usuarios au JOIN users u ON u.id = au.user_id
          WHERE au.asignacion_id IN (${marcas})
          ORDER BY au.asignacion_id, au.rol = 'responsable' DESC, au.orden`, ids);
      for (const m of miembros) {
        if (!equipo.has(m.asignacion_id)) equipo.set(m.asignacion_id, []);
        equipo.get(m.asignacion_id).push({ nombre: [m.nombre, m.apellidos].filter(Boolean).join(' '), rol: m.rol });
      }
      const [items] = await query(
        `SELECT am.asignacion_id, am.cantidad, p.id AS producto_id, p.nombre, p.presentacion
           FROM asignacion_material am JOIN material_productos p ON p.id = am.producto_id
          WHERE am.asignacion_id IN (${marcas})
          ORDER BY am.id`, ids);
      for (const it of items) {
        if (!productos.has(it.asignacion_id)) productos.set(it.asignacion_id, []);
        productos.get(it.asignacion_id).push({ producto_id: it.producto_id, nombre: it.nombre, presentacion: it.presentacion, cantidad: it.cantidad });
      }
    }

    const nombre = (n, a) => [n, a].filter(Boolean).join(' ') || null;
    const lista = rows.map(r => ({
      id:             r.id,
      material_usado: r.material_usado,
      productos:      productos.get(r.id) || [],
      finalizado_at:  r.finalizado_at,
      cerrado_por:    nombre(r.cerrado_por_nombre, r.cerrado_por_apellidos),
      equipo:         equipo.get(r.id) || [],
      vehiculo:       r.vehicle_id ? { id: r.vehicle_id, matricula: r.matricula, alias: r.vehiculo_alias } : null,
      solo_personal:  !!r.solo_personal,
      trabajo:        r.trabajo_id ? { id: r.trabajo_id, identificador: r.trabajo_identificador, nombre: r.trabajo_nombre } : null,
      repuesto_at:    r.material_repuesto_at,
      // NULL con fecha = dado por repuesto al estrenar la pantalla (v48)
      repuesto_por:   r.material_repuesto_at ? nombre(r.repuesto_por_nombre, r.repuesto_por_apellidos) : null,
      descartado:     !!r.material_descartado,
    }));
    return success(res, lista);
  } catch (err) { next(err); }
}

// marca: 'repuesto' | 'descartado' | null (deshacer)
async function cambiarMarca(req, res, next, marca) {
  const repuesto = !!marca;
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return error(res, 'Id no válido', 400);

    const [filas] = await query(
      `SELECT al.id, al.material_repuesto_at, v.matricula
         FROM asignaciones_libres al LEFT JOIN vehicles v ON v.id = al.vehicle_id
        WHERE al.id = ? AND ${WHERE_BASE}`, [id]);
    if (!filas.length) return notFound(res, 'No hay material gastado en esa asignación');

    // La condición va en el WHERE: dos «Repuesto» a la vez no pisan quién lo marcó
    const [r] = repuesto
      ? await query(
          `UPDATE asignaciones_libres SET material_repuesto_at = ?, material_repuesto_por = ?, material_descartado = ?
            WHERE id = ? AND material_repuesto_at IS NULL`, [ahora(), req.user.id, marca === 'descartado' ? 1 : 0, id])
      : await query(
          `UPDATE asignaciones_libres SET material_repuesto_at = NULL, material_repuesto_por = NULL, material_descartado = 0
            WHERE id = ? AND material_repuesto_at IS NOT NULL`, [id]);

    if (r?.affectedRows) {
      logAudit({
        userId:     req.user.id,
        userInfo:   req.user.username,
        action:     ACCION_GASTO[marca] || 'material_repuesto_deshecho',
        entityType: 'asignacion', entityId: id,
        details:    { vehiculo: filas[0].matricula || null },
        ip:         req.ip,
      });
    }
    return success(res, { id, repuesto, descartado: marca === 'descartado', pendientes: await contarPendientes() },
      MENSAJE[marca] || 'Vuelve a estar pendiente');
  } catch (err) { next(err); }
}

const MENSAJE = { repuesto: 'Material marcado como repuesto', descartado: 'Aviso descartado' };
const ACCION_GASTO = { repuesto: 'material_repuesto', descartado: 'material_descartado' };
const ACCION_FALTA = { repuesto: 'falta_material_repuesta', descartado: 'falta_material_descartada' };

// GET /reposicion/faltas?estado=pendiente|repuesto
async function listFaltas(req, res, next) {
  try {
    const estado = req.query.estado || 'pendiente';
    if (!['pendiente', 'repuesto'].includes(estado)) return error(res, 'estado tiene que ser pendiente o repuesto', 400);
    const repuesto = estado === 'repuesto';

    const [rows] = await query(
      `SELECT rm.id, rm.asignacion_id, rm.momento, rm.faltan, rm.nota, rm.created_at,
              rm.repuesto_at, rm.descartado, al.trabajo_id, al.vehicle_id,
              v.matricula, v.alias AS vehiculo_alias,
              t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre,
              ru.nombre AS revisado_por_nombre, ru.apellidos AS revisado_por_apellidos,
              rp.nombre AS repuesto_por_nombre, rp.apellidos AS repuesto_por_apellidos
         FROM asignacion_revisiones_material rm
         JOIN asignaciones_libres al ON al.id = rm.asignacion_id
         LEFT JOIN vehicles v  ON v.id  = al.vehicle_id
         LEFT JOIN trabajos t  ON t.id  = al.trabajo_id
         LEFT JOIN users    ru ON ru.id = rm.user_id
         LEFT JOIN users    rp ON rp.id = rm.repuesto_por
        WHERE ${WHERE_FALTA}
          AND rm.repuesto_at IS ${repuesto ? 'NOT NULL' : 'NULL'}
        ORDER BY ${repuesto ? 'rm.repuesto_at DESC, rm.id DESC' : 'rm.created_at DESC, rm.id DESC'}
        ${repuesto ? `LIMIT ${LIMITE_REPUESTOS}` : ''}`);

    // Qué faltaba: una sola consulta para todas las revisiones
    const faltaban = new Map();
    if (rows.length) {
      const ids = rows.map(r => r.id);
      const [items] = await query(
        `SELECT revision_id, nombre FROM asignacion_revision_material_items
          WHERE revision_id IN (${ids.map(() => '?').join(',')}) AND presente = 0
          ORDER BY revision_id, producto_id`, ids);
      for (const it of items || []) {
        if (!faltaban.has(it.revision_id)) faltaban.set(it.revision_id, []);
        faltaban.get(it.revision_id).push(it.nombre);
      }
    }

    const nombre = (n, a) => [n, a].filter(Boolean).join(' ') || null;
    return success(res, rows.map(r => ({
      id:            r.id,
      asignacion_id: r.asignacion_id,
      momento:       r.momento,
      faltan:        Number(r.faltan),
      nota:          r.nota,
      created_at:    r.created_at,
      revisado_por:  nombre(r.revisado_por_nombre, r.revisado_por_apellidos),
      vehiculo:      r.vehicle_id ? { id: r.vehicle_id, matricula: r.matricula, alias: r.vehiculo_alias } : null,
      trabajo:       r.trabajo_id ? { id: r.trabajo_id, identificador: r.trabajo_identificador, nombre: r.trabajo_nombre } : null,
      faltaban:      faltaban.get(r.id) || [],
      repuesto_at:   r.repuesto_at,
      repuesto_por:  r.repuesto_at ? nombre(r.repuesto_por_nombre, r.repuesto_por_apellidos) : null,
      descartado:    !!r.descartado,
    })));
  } catch (err) { next(err); }
}

// :id = id de la REVISIÓN (no de la asignación)
async function cambiarMarcaFalta(req, res, next, marca) {
  const repuesto = !!marca;
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return error(res, 'Id no válido', 400);

    const [filas] = await query(
      `SELECT rm.id, rm.asignacion_id, rm.momento, v.matricula
         FROM asignacion_revisiones_material rm
         JOIN asignaciones_libres al ON al.id = rm.asignacion_id
         LEFT JOIN vehicles v ON v.id = al.vehicle_id
        WHERE rm.id = ? AND ${WHERE_FALTA}`, [id]);
    if (!filas.length) return notFound(res, 'No hay material que falte en esa revisión');

    // La condición va en el WHERE: dos «Repuesto» a la vez no pisan quién lo marcó
    const [r] = repuesto
      ? await query(
          `UPDATE asignacion_revisiones_material SET repuesto_at = ?, repuesto_por = ?, descartado = ?
            WHERE id = ? AND repuesto_at IS NULL`, [ahora(), req.user.id, marca === 'descartado' ? 1 : 0, id])
      : await query(
          `UPDATE asignacion_revisiones_material SET repuesto_at = NULL, repuesto_por = NULL, descartado = 0
            WHERE id = ? AND repuesto_at IS NOT NULL`, [id]);

    if (r?.affectedRows) {
      logAudit({
        userId:     req.user.id,
        userInfo:   req.user.username,
        action:     ACCION_FALTA[marca] || 'falta_material_repuesta_deshecha',
        entityType: 'asignacion', entityId: filas[0].asignacion_id,
        details:    { vehiculo: filas[0].matricula || null, momento: filas[0].momento, revision_id: id },
        ip:         req.ip,
      });
    }
    return success(res, { id, repuesto, descartado: marca === 'descartado', pendientes: await contarPendientes() },
      MENSAJE[marca] || 'Vuelve a estar pendiente');
  } catch (err) { next(err); }
}

// GET /reposicion/botiquines?estado=pendiente|repuesto — una tarjeta por
// (asignación, botiquín) con gasto. Lo leído de los datos estructurados: el
// texto del cierre (`material_usado`) solo lleva lo de la ambulancia.
async function listBotiquines(req, res, next) {
  try {
    const estado = req.query.estado || 'pendiente';
    if (!['pendiente', 'repuesto'].includes(estado)) return error(res, 'estado tiene que ser pendiente o repuesto', 400);
    const repuesto = estado === 'repuesto';

    const [rows] = await query(
      `SELECT ab.id, ab.asignacion_id, ab.botiquin_id, ab.repuesto_at, ab.descartado,
              b.nombre AS botiquin_nombre,
              al.trabajo_id, al.vehicle_id, al.finalizado_at,
              v.matricula, v.alias AS vehiculo_alias,
              t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre,
              fp.nombre AS cerrado_por_nombre, fp.apellidos AS cerrado_por_apellidos,
              rp.nombre AS repuesto_por_nombre, rp.apellidos AS repuesto_por_apellidos
         FROM asignacion_botiquines ab
         JOIN asignaciones_libres al ON al.id = ab.asignacion_id
         JOIN botiquines b ON b.id = ab.botiquin_id
         LEFT JOIN vehicles v  ON v.id  = al.vehicle_id
         LEFT JOIN trabajos t  ON t.id  = al.trabajo_id
         LEFT JOIN users    fp ON fp.id = al.finalizado_por
         LEFT JOIN users    rp ON rp.id = ab.repuesto_por
        WHERE ${WHERE_BOTIQUIN}
          AND ab.repuesto_at IS ${repuesto ? 'NOT NULL' : 'NULL'}
        ORDER BY ${repuesto ? 'ab.repuesto_at DESC, ab.id DESC' : 'al.finalizado_at DESC, ab.id DESC'}
        ${repuesto ? `LIMIT ${LIMITE_REPUESTOS}` : ''}`);

    const textos = new Map();
    const lineas = new Map();
    if (rows.length) {
      const asigs = [...new Set(rows.map(r => r.asignacion_id))];
      const marcas = asigs.map(() => '?').join(',');
      const [tandas] = await query(
        `SELECT g.asignacion_id, g.botiquin_id, g.material
           FROM asignacion_gasto_tandas g
          WHERE g.asignacion_id IN (${marcas}) AND g.botiquin_id IS NOT NULL
            AND TRIM(COALESCE(g.material, '')) <> ''
          ORDER BY g.apuntado_at, g.id`, asigs);
      for (const t of tandas || []) {
        const k = `${t.asignacion_id}:${t.botiquin_id}`;
        if (!textos.has(k)) textos.set(k, []);
        textos.get(k).push(t.material.trim());
      }
      const [items] = await query(
        `SELECT g.asignacion_id, abm.botiquin_id, abm.lote_id, abm.producto_id, p.nombre, p.presentacion,
                DATE_FORMAT(abm.caducidad, '%Y-%m-%d') AS caducidad, SUM(abm.cantidad) AS cantidad
           FROM asignacion_botiquin_material abm
           JOIN asignacion_gasto_tandas g ON g.id = abm.tanda_id
           JOIN material_productos p ON p.id = abm.producto_id
          WHERE g.asignacion_id IN (${marcas}) AND abm.quitada_at IS NULL
          GROUP BY g.asignacion_id, abm.botiquin_id, abm.lote_id, abm.producto_id, p.nombre, p.presentacion, abm.caducidad
          ORDER BY p.nombre, abm.caducidad`, asigs);
      for (const it of items || []) {
        const k = `${it.asignacion_id}:${it.botiquin_id}`;
        if (!lineas.has(k)) lineas.set(k, []);
        lineas.get(k).push({
          lote_id: it.lote_id, producto_id: it.producto_id, nombre: it.nombre, presentacion: it.presentacion,
          caducidad: it.caducidad || null, cantidad: Number(it.cantidad),
        });
      }
    }

    const nombre = (n, a) => [n, a].filter(Boolean).join(' ') || null;
    return success(res, rows.map(r => {
      const k = `${r.asignacion_id}:${r.botiquin_id}`;
      return {
        id:            r.id,
        botiquin:      { id: r.botiquin_id, nombre: r.botiquin_nombre },
        asignacion_id: r.asignacion_id,
        trabajo:       r.trabajo_id ? { id: r.trabajo_id, identificador: r.trabajo_identificador, nombre: r.trabajo_nombre } : null,
        vehiculo:      r.vehicle_id ? { id: r.vehicle_id, matricula: r.matricula, alias: r.vehiculo_alias } : null,
        solo_personal: !r.vehicle_id,
        finalizado_at: r.finalizado_at,
        cerrado_por:   nombre(r.cerrado_por_nombre, r.cerrado_por_apellidos),
        textos:        textos.get(k) || [],
        lineas:        lineas.get(k) || [],
        repuesto_at:   r.repuesto_at,
        repuesto_por:  r.repuesto_at ? nombre(r.repuesto_por_nombre, r.repuesto_por_apellidos) : null,
        descartado:    !!r.descartado,
      };
    }));
  } catch (err) { next(err); }
}

const ACCION_BOTIQUIN = { repuesto: 'botiquin_repuesto', descartado: 'botiquin_descartado_reposicion' };

// :id = fila de asignacion_botiquines (asignación + botiquín). No toca stock:
// reponer de verdad es «Añadir del almacén» en la ficha del botiquín.
async function cambiarMarcaBotiquin(req, res, next, marca) {
  const repuesto = !!marca;
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) return error(res, 'Id no válido', 400);

    const [filas] = await query(
      `SELECT ab.id, ab.asignacion_id, ab.botiquin_id, b.nombre AS botiquin_nombre, al.trabajo_id, v.matricula
         FROM asignacion_botiquines ab
         JOIN asignaciones_libres al ON al.id = ab.asignacion_id
         JOIN botiquines b ON b.id = ab.botiquin_id
         LEFT JOIN vehicles v ON v.id = al.vehicle_id
        WHERE ab.id = ? AND ${WHERE_BOTIQUIN}`, [id]);
    if (!filas.length) return notFound(res, 'No hay material gastado de ese botiquín en esa asignación');

    // La condición va en el WHERE: dos «Repuesto» a la vez no pisan quién lo marcó
    const [r] = repuesto
      ? await query(
          `UPDATE asignacion_botiquines SET repuesto_at = ?, repuesto_por = ?, descartado = ?
            WHERE id = ? AND repuesto_at IS NULL`, [ahora(), req.user.id, marca === 'descartado' ? 1 : 0, id])
      : await query(
          `UPDATE asignacion_botiquines SET repuesto_at = NULL, repuesto_por = NULL, descartado = 0
            WHERE id = ? AND repuesto_at IS NOT NULL`, [id]);

    if (r?.affectedRows) {
      logAudit({
        userId:     req.user.id,
        userInfo:   req.user.username,
        action:     ACCION_BOTIQUIN[marca] || 'botiquin_repuesto_deshecho',
        entityType: 'botiquin', entityId: filas[0].botiquin_id,
        details:    { botiquin: filas[0].botiquin_nombre, asignacion_id: filas[0].asignacion_id,
          trabajo_id: filas[0].trabajo_id, vehiculo: filas[0].matricula || null },
        ip:         req.ip,
      });
    }
    return success(res, { id, repuesto, descartado: marca === 'descartado', pendientes: await contarPendientes() },
      MENSAJE[marca] || 'Vuelve a estar pendiente');
  } catch (err) { next(err); }
}

const marcarBotiquinRepuesto    = (req, res, next) => cambiarMarcaBotiquin(req, res, next, 'repuesto');
const descartarBotiquin         = (req, res, next) => cambiarMarcaBotiquin(req, res, next, 'descartado');
const desmarcarBotiquinRepuesto = (req, res, next) => cambiarMarcaBotiquin(req, res, next, null);

const marcarFaltaRepuesta    = (req, res, next) => cambiarMarcaFalta(req, res, next, 'repuesto');
const descartarFalta         = (req, res, next) => cambiarMarcaFalta(req, res, next, 'descartado');
const desmarcarFaltaRepuesta = (req, res, next) => cambiarMarcaFalta(req, res, next, null);

const marcarRepuesto    = (req, res, next) => cambiarMarca(req, res, next, 'repuesto');
const descartar         = (req, res, next) => cambiarMarca(req, res, next, 'descartado');
const desmarcarRepuesto = (req, res, next) => cambiarMarca(req, res, next, null);

module.exports = {
  listReposicion, pendientes, marcarRepuesto, descartar, desmarcarRepuesto, contarPendientes,
  listFaltas, marcarFaltaRepuesta, descartarFalta, desmarcarFaltaRepuesta,
  listBotiquines, marcarBotiquinRepuesto, descartarBotiquin, desmarcarBotiquinRepuesto,
};
