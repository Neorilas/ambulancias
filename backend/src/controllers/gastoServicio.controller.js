/**
 * controllers/gastoServicio.controller.js
 * Material y medicación gastados durante el servicio, por tandas (v67,
 * MAPA_CODIGO.md §2.10 «Gasto durante el servicio»). Rutas en
 * asignaciones.routes.js; el cierre (finalizarAsignacion) lee las tandas con
 * gastoServicio.service.
 *
 * Quién: apuntar, corregir y quitar, cualquiera de la ambulancia y gestión,
 * con la asignación iniciada y sin finalizar; verlo, además, cualquier
 * coordinador del trabajo (solo ve).
 */

'use strict';

const { query, transaction } = require('../config/database');
const { success, created, error, notFound, forbidden } = require('../utils/response.utils');
const { logAudit } = require('../services/auditoria.service');
const { ahora, fechaEnEspana } = require('../utils/fecha.utils');
const { FichajeRechazado } = require('../utils/fichajeRechazado');
const S = require('../services/gastoServicio.service');
const med = require('../services/medicacion.service');
const B = require('../services/botiquines.service');

const MSG_TRAMO = 'El material de un trabajo encadenado se apunta en la ambulancia de la salida';

async function cargar(req, res, { apuntar = false } = {}) {
  const asig = await S.cargarAsignacion(req.params.id);
  if (!asig) { notFound(res, 'Asignación'); return null; }
  const puede = apuntar ? S.puedeApuntarGasto(asig, req.user) : S.puedeVerGasto(asig, req.user);
  if (!puede) {
    forbidden(res, apuntar
      ? 'Solo los de la ambulancia pueden apuntar material gastado'
      : 'No tienes acceso a esta asignación');
    return null;
  }
  return asig;
}

/** Lo que devuelven todas: las tandas, si se puede apuntar y quién cerró. */
async function respuesta(asig, user) {
  const tandas = await S.leerGasto(asig.id);
  return {
    tandas,
    total_medicacion: S.totalMedicacion(tandas),
    // Los botiquines que lleva la asignación (v68): origen posible de una tanda
    botiquines: await B.botiquinesDeAsignacion({ query }, asig.id),
    abierta: !S.motivoCerrada(asig),
    puede_apuntar: S.puedeApuntarGasto(asig, user) && !S.motivoCerrada(asig) && !asig.tramo_de,
    finalizado_at: asig.finalizado_at || null,
    finalizado_por: asig.finalizado_por_nombre || null,
  };
}

// GET /asignaciones/:id/gasto
async function getGasto(req, res, next) {
  try {
    const asig = await cargar(req, res);
    if (!asig) return undefined;
    return success(res, await respuesta(asig, req.user));
  } catch (err) {
    next(err);
  }
}

// GET /asignaciones/:id/medicacion-disponible — los lotes con existencias de
// ESA ambulancia, sin caducados. Sin historial ni otras ubicaciones: /almacen
// sigue oculto.
async function getMedicacionDisponible(req, res, next) {
  try {
    const asig = await cargar(req, res, { apuntar: true });
    if (!asig) return undefined;
    const hoy = fechaEnEspana();
    return success(res, { ...(await S.medicacionDisponible(asig, hoy)), hoy });
  } catch (err) {
    next(err);
  }
}

/** Lo ya guardado con ese cliente_id (reenvío de la cola sin red), o null. */
async function tandaDeCliente(asigId, clienteId) {
  if (!clienteId) return null;
  const [rows] = await query(
    'SELECT id FROM asignacion_gasto_tandas WHERE asignacion_id = ? AND cliente_id = ?', [asigId, clienteId]);
  return rows[0]?.id || null;
}

// POST /asignaciones/:id/gasto — una tanda: { material, medicacion:[{lote_id,
// cantidad}], botiquin_id, botiquin:[{lote_id, cantidad}], caducidades_revisadas,
// cliente_id, apuntado_at, momento }. Un solo origen: la ambulancia (sin
// botiquin_id) o un botiquín de los que lleva (v68); del botiquín resta del
// stock del botiquín, nunca del almacén.
// Idempotente por cliente_id: un envío que llegó pero cuya respuesta se
// perdió no descuenta dos veces (200 con la tanda que ya estaba).
async function postTanda(req, res, next) {
  try {
    const asig = await cargar(req, res, { apuntar: true });
    if (!asig) return undefined;
    if (asig.tramo_de) return error(res, MSG_TRAMO, 400);
    const t = S.normalizarTanda(req.body);
    if (t.error) return error(res, t.error, 400);

    const ya = await tandaDeCliente(asig.id, t.cliente_id);
    if (ya) return success(res, { ...(await respuesta(asig, req.user)), tanda_id: ya, ya_registrada: true }, 'Ya estaba apuntado');

    const cerrada = S.motivoCerrada(asig);
    if (cerrada) return error(res, cerrada, 409);

    let ubicacion = null;
    if (t.medicacion.length) {
      ubicacion = await S.ubicacionDe(asig.vehicle_id);
      if (!ubicacion) return error(res, 'Esta ambulancia no tiene medicación cargada en la app', 400);
    }

    const llegada = ahora();
    const hoy = fechaEnEspana();
    let tandaId;
    const lineasAudit = [];
    const lineasBotiquin = [];
    let botiquinNombre = null;
    try {
      await transaction(async (conn) => {
        // La asignación primero (el cierre la bloquea igual): un «Finalizar»
        // a la vez espera, o esto le espera a él y entonces ve que se cerró.
        const [filas] = await conn.query(
          'SELECT estado, inicio_real_at FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        const cerradaAhora = filas[0] && S.motivoCerrada({ ...asig, ...filas[0] });
        if (cerradaAhora) throw new FichajeRechazado(409, cerradaAhora);

        // Orden de bloqueo: asignación → botiquín (antes del INSERT de la
        // tanda, que ya toma el botiquín en modo compartido por la FK).
        if (t.botiquin_id) {
          const [lleva] = await conn.query(
            'SELECT id FROM asignacion_botiquines WHERE asignacion_id = ? AND botiquin_id = ?', [asig.id, t.botiquin_id]);
          if (!lleva[0]) throw new FichajeRechazado(400, 'Ese botiquín ya no va en esta ambulancia: elige otro origen');
          const botiquin = await B.bloquearBotiquin(conn, t.botiquin_id);
          if (!botiquin) throw new FichajeRechazado(400, 'Ese botiquín ya no va en esta ambulancia: elige otro origen');
          botiquinNombre = botiquin.nombre;
        }

        const [ins] = await conn.query(
          `INSERT INTO asignacion_gasto_tandas
             (asignacion_id, user_id, momento, botiquin_id, material, cliente_id, apuntado_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [asig.id, req.user.id, t.momento, t.botiquin_id, t.material || null, t.cliente_id,
            S.fechaApuntado(t.apuntado_at, asig.inicio_real_at, llegada), llegada]
        );
        tandaId = ins.insertId;

        for (const l of [...t.botiquin].sort((a, b) => a.lote_id - b.lote_id)) {
          const lote = await B.stockLoteBotiquin(conn, t.botiquin_id, l.lote_id);
          if (!lote) throw new FichajeRechazado(409, 'Uno de los lotes ya no existe: vuelve a elegir el material');
          if (lote.caducidad && lote.caducidad < hoy) {
            throw new FichajeRechazado(409, `${lote.nombre} (${S.textoCaducidad(lote.caducidad)}) ya está caducado: elige otro lote`);
          }
          if (lote.stock < l.cantidad) {
            throw new FichajeRechazado(409,
              `Del botiquín ${botiquinNombre} solo quedan ${lote.stock} de ${lote.nombre} (${S.textoCaducidad(lote.caducidad)})`);
          }
          const movId = await B.apuntarBotiquin(conn, {
            botiquinId: t.botiquin_id, loteId: lote.id, tipo: 'uso', cantidad: -l.cantidad,
            asignacionId: asig.id, notas: `Asignación #${asig.id}`, userId: req.user.id,
          });
          await conn.query(
            `INSERT INTO asignacion_botiquin_material
               (tanda_id, botiquin_id, lote_id, producto_id, caducidad, cantidad, movimiento_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [tandaId, t.botiquin_id, lote.id, lote.producto_id, lote.caducidad || null, l.cantidad, movId, llegada]
          );
          lineasBotiquin.push({ lote_id: lote.id, producto: lote.nombre, caducidad: lote.caducidad, cantidad: l.cantidad });
        }

        // Lotes en orden de id: dos tandas a la vez con los mismos lotes no se cruzan
        for (const l of [...t.medicacion].sort((a, b) => a.lote_id - b.lote_id)) {
          const lote = await med.bloquearLoteMed(conn, l.lote_id);
          if (!lote) throw new FichajeRechazado(409, 'Uno de los lotes ya no existe: vuelve a elegir la medicación');
          if (lote.ubicacion_id !== ubicacion.id) {
            throw new FichajeRechazado(400, `${lote.nombre}: ese lote no es de esta ambulancia`);
          }
          if (lote.caducidad && lote.caducidad < hoy) {
            throw new FichajeRechazado(409, `${lote.nombre} (${S.textoCaducidad(lote.caducidad)}) ya está caducado: elige otro lote`);
          }
          if (lote.stock < l.cantidad) {
            throw new FichajeRechazado(409,
              `De ${lote.nombre} (${S.textoCaducidad(lote.caducidad)}) solo quedan ${lote.stock}`);
          }
          const movId = await med.apuntar(conn, {
            loteId: lote.id, tipo: 'uso', cantidad: -l.cantidad, notas: `Asignación #${asig.id}`, userId: req.user.id,
          });
          await conn.query(
            `INSERT INTO asignacion_medicacion
               (tanda_id, lote_id, medicamento_id, caducidad, cantidad, movimiento_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [tandaId, lote.id, lote.medicamento_id, lote.caducidad || null, l.cantidad, movId, llegada]
          );
          lineasAudit.push({ lote_id: lote.id, medicamento: lote.nombre, caducidad: lote.caducidad, cantidad: l.cantidad });
        }
      });
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      // Doble envío simultáneo con el mismo cliente_id: el otro ganó
      if (err?.code === 'ER_DUP_ENTRY' && t.cliente_id) {
        const otro = await tandaDeCliente(asig.id, t.cliente_id);
        if (otro == null) throw err; // el duplicado era de otra clave
        return success(res, { ...(await respuesta(asig, req.user)), tanda_id: otro, ya_registrada: true }, 'Ya estaba apuntado');
      }
      throw err;
    }

    // La medicación ya queda en sus movimientos (§2.13); esto dice quién lo
    // apuntó desde la asignación y de qué ambulancia.
    logAudit({
      userId: req.user.id, userInfo: req.user.username,
      action: 'gasto_apuntado', entityType: 'asignacion', entityId: asig.id,
      details: { vehiculo: asig.matricula, tanda_id: tandaId, momento: t.momento,
        material: t.material || undefined, medicacion: lineasAudit.length ? lineasAudit : undefined,
        botiquin: botiquinNombre ? { id: t.botiquin_id, nombre: botiquinNombre, lineas: lineasBotiquin } : undefined },
      ip: req.ip,
    });
    return created(res, { ...(await respuesta(asig, req.user)), tanda_id: tandaId }, 'Material gastado guardado');
  } catch (err) {
    next(err);
  }
}

/** Una tanda o línea de esta asignación, con la asignación abierta. */
async function cargarParaCorregir(req, res) {
  const asig = await cargar(req, res, { apuntar: true });
  if (!asig) return null;
  const cerrada = S.motivoCerrada(asig);
  if (cerrada) { error(res, cerrada, 409); return null; }
  return asig;
}

// PUT /asignaciones/:id/gasto/tandas/:tandaId — corregir el texto de una tanda
async function putTanda(req, res, next) {
  try {
    const asig = await cargarParaCorregir(req, res);
    if (!asig) return undefined;
    if (typeof req.body?.material !== 'string') return error(res, 'El material tiene que ser texto', 400);
    const material = req.body.material.trim();
    if (material.length > S.MAX_TEXTO) return error(res, `El material no puede pasar de ${S.MAX_TEXTO} caracteres`, 400);

    // En transacción y con la asignación bloqueada, como el DELETE: un PUT que
    // coincida con «Finalizar» no puede cambiar el texto después de que el
    // cierre haya montado `material_usado` con él.
    let tanda = null;
    try {
      await transaction(async (conn) => {
        const [fa] = await conn.query('SELECT estado, inicio_real_at FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        const cerradaAhora = fa[0] && S.motivoCerrada({ ...asig, ...fa[0] });
        if (cerradaAhora) throw new FichajeRechazado(409, cerradaAhora);
        const [filas] = await conn.query(
          `SELECT g.id, g.material,
                  (SELECT COUNT(*) FROM asignacion_medicacion am WHERE am.tanda_id = g.id AND am.quitada_at IS NULL)
                  + (SELECT COUNT(*) FROM asignacion_botiquin_material abm WHERE abm.tanda_id = g.id AND abm.quitada_at IS NULL) AS n_med
             FROM asignacion_gasto_tandas g WHERE g.id = ? AND g.asignacion_id = ? FOR UPDATE OF g`,
          [req.params.tandaId, asig.id]
        );
        tanda = filas[0] || null;
        if (!tanda) return;
        if (!material && !Number(tanda.n_med)) {
          throw new FichajeRechazado(400, 'Escribe el material gastado: la tanda no lleva medicación');
        }
        await conn.query(
          'UPDATE asignacion_gasto_tandas SET material = ?, editado_at = ?, editado_por = ? WHERE id = ?',
          [material || null, ahora(), req.user.id, tanda.id]
        );
      });
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      throw err;
    }
    if (!tanda) return notFound(res, 'Tanda');
    logAudit({
      userId: req.user.id, userInfo: req.user.username,
      action: 'gasto_texto_corregido', entityType: 'asignacion', entityId: asig.id,
      details: { tanda_id: tanda.id, antes: tanda.material || '', despues: material },
      ip: req.ip,
    });
    return success(res, await respuesta(asig, req.user), 'Material corregido');
  } catch (err) {
    next(err);
  }
}

// DELETE /asignaciones/:id/gasto/medicacion/:lineaId — quitar una línea mal
// puesta. El `uso` no se borra: se devuelve con un `ajuste` +N enlazado.
async function deleteLineaMedicacion(req, res, next) {
  try {
    const asig = await cargarParaCorregir(req, res);
    if (!asig) return undefined;
    let linea = null;
    let quitadaAhora = false;
    try {
      await transaction(async (conn) => {
        const [fa] = await conn.query('SELECT estado, inicio_real_at FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        const cerradaAhora = fa[0] && S.motivoCerrada({ ...asig, ...fa[0] });
        if (cerradaAhora) throw new FichajeRechazado(409, cerradaAhora);
        const [filas] = await conn.query(
          `SELECT am.id, am.lote_id, am.cantidad, am.movimiento_id, am.quitada_at, am.tanda_id,
                  DATE_FORMAT(am.caducidad, '%Y-%m-%d') AS caducidad, m.nombre
             FROM asignacion_medicacion am
             JOIN asignacion_gasto_tandas g ON g.id = am.tanda_id
             JOIN medicamentos m ON m.id = am.medicamento_id
            WHERE am.id = ? AND g.asignacion_id = ? FOR UPDATE OF am`,
          [req.params.lineaId, asig.id]
        );
        linea = filas[0] || null;
        if (!linea || linea.quitada_at) return; // ya quitada: nada que hacer (doble toque)
        await med.bloquearLoteMed(conn, linea.lote_id);
        const ajusteId = await med.apuntar(conn, {
          loteId: linea.lote_id, tipo: 'ajuste', cantidad: Number(linea.cantidad),
          notas: `Quitado del gasto de la asignación #${asig.id}`, relacionadoId: linea.movimiento_id, userId: req.user.id,
        });
        await conn.query(
          'UPDATE asignacion_medicacion SET quitada_at = ?, quitada_por = ?, ajuste_id = ? WHERE id = ?',
          [ahora(), req.user.id, ajusteId, linea.id]
        );
        quitadaAhora = true;
      });
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      throw err;
    }
    if (!linea) return notFound(res, 'Línea de medicación');
    if (quitadaAhora) {
      logAudit({
        userId: req.user.id, userInfo: req.user.username,
        action: 'gasto_linea_quitada', entityType: 'asignacion', entityId: asig.id,
        details: { tanda_id: linea.tanda_id, lote_id: linea.lote_id, medicamento: linea.nombre,
          caducidad: linea.caducidad, cantidad: Number(linea.cantidad) },
        ip: req.ip,
      });
    }
    return success(res, await respuesta(asig, req.user), 'Medicación quitada y devuelta al stock de la ambulancia');
  } catch (err) {
    next(err);
  }
}

// DELETE /asignaciones/:id/gasto/botiquin/:lineaId — quitar una línea de
// botiquín mal puesta. El `uso` no se borra: se devuelve con un `ajuste` +N
// enlazado en el botiquín.
async function deleteLineaBotiquin(req, res, next) {
  try {
    const asig = await cargarParaCorregir(req, res);
    if (!asig) return undefined;
    let linea = null;
    let quitadaAhora = false;
    try {
      await transaction(async (conn) => {
        const [fa] = await conn.query('SELECT estado, inicio_real_at FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        const cerradaAhora = fa[0] && S.motivoCerrada({ ...asig, ...fa[0] });
        if (cerradaAhora) throw new FichajeRechazado(409, cerradaAhora);
        const [filas] = await conn.query(
          `SELECT abm.id, abm.botiquin_id, abm.lote_id, abm.cantidad, abm.movimiento_id, abm.quitada_at, abm.tanda_id,
                  DATE_FORMAT(abm.caducidad, '%Y-%m-%d') AS caducidad, p.nombre
             FROM asignacion_botiquin_material abm
             JOIN asignacion_gasto_tandas g ON g.id = abm.tanda_id
             JOIN material_productos p ON p.id = abm.producto_id
            WHERE abm.id = ? AND g.asignacion_id = ? FOR UPDATE OF abm`,
          [req.params.lineaId, asig.id]
        );
        linea = filas[0] || null;
        if (!linea || linea.quitada_at) return; // ya quitada: nada que hacer (doble toque)
        await B.bloquearBotiquin(conn, linea.botiquin_id);
        const ajusteId = await B.apuntarBotiquin(conn, {
          botiquinId: linea.botiquin_id, loteId: linea.lote_id, tipo: 'ajuste', cantidad: Number(linea.cantidad),
          notas: `Quitado del gasto de la asignación #${asig.id}`, relacionadoId: linea.movimiento_id,
          asignacionId: asig.id, userId: req.user.id,
        });
        await conn.query(
          'UPDATE asignacion_botiquin_material SET quitada_at = ?, quitada_por = ?, ajuste_id = ? WHERE id = ?',
          [ahora(), req.user.id, ajusteId, linea.id]
        );
        quitadaAhora = true;
      });
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      throw err;
    }
    if (!linea) return notFound(res, 'Línea del botiquín');
    if (quitadaAhora) {
      logAudit({
        userId: req.user.id, userInfo: req.user.username,
        action: 'gasto_linea_botiquin_quitada', entityType: 'asignacion', entityId: asig.id,
        details: { tanda_id: linea.tanda_id, botiquin_id: linea.botiquin_id, lote_id: linea.lote_id,
          producto: linea.nombre, caducidad: linea.caducidad, cantidad: Number(linea.cantidad) },
        ip: req.ip,
      });
    }
    return success(res, await respuesta(asig, req.user), 'Material quitado y devuelto al botiquín');
  } catch (err) {
    next(err);
  }
}

module.exports = { getGasto, getMedicacionDisponible, postTanda, putTanda, deleteLineaMedicacion, deleteLineaBotiquin };
