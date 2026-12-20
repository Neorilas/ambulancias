'use strict';

/**
 * Retención de los datos personales de los presupuestos (v69, mapa §2.16 y
 * §6.5). Plazo decidido por el usuario: 2 meses (PRESUPUESTO_RETENCION_MESES).
 *
 *   - Borradores y enviados con la validez pasada hace más de 2 meses, y los
 *     rechazados (cuenta la última entre su validez y su rechazo): se BORRAN
 *     (las líneas, en CASCADE).
 *   - Los ACEPTADOS se guardan siempre. Pasado el plazo desde la última fecha
 *     entre su validez y su servicio, se vacían contacto, cargo, email y
 *     teléfono y se marca `anonimizado_at`. Razón social, documento y el resto
 *     del presupuesto se quedan (también con DNI: decisión del usuario).
 *   - Fichas de cliente sin ningún presupuesto y sin uso desde el límite: se
 *     BORRAN. Con presupuestos pero sin uso desde el límite: se les vacían los
 *     mismos 4 campos de contacto.
 *
 * Copia de `limpiezaRegistros.service`: por tandas, fechas de Node (nunca
 * NOW()), no lanza nunca y no escribe datos personales en el log. Los backups
 * conservan lo borrado hasta que caducan (docs/BACKUPS.md).
 */

const { query } = require('../config/database');
const logger = require('../utils/logger.utils');
const { fechaEnEspana } = require('../utils/fecha.utils');
const { PRESUPUESTO_RETENCION_MESES } = require('../config/constants');

const TANDA = 500;
const TANDAS_MAX = 100;

/** Mismo día `meses` atrás, en UTC (el 31 cae al último día del mes más corto). */
function haceMeses(meses, desde) {
  const d = new Date(desde.getTime());
  const dia = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - meses);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dia, ultimo));
  return d;
}

/** 'YYYY-MM-DD' de hoy en España menos `meses`: el límite para las columnas DATE. */
function limiteFecha(meses, ahora) {
  const [a, m, d] = fechaEnEspana(ahora).split('-').map(Number);
  const f = haceMeses(meses, new Date(Date.UTC(a, m - 1, d)));
  const dd = (n) => String(n).padStart(2, '0');
  return `${f.getUTCFullYear()}-${dd(f.getUTCMonth() + 1)}-${dd(f.getUTCDate())}`;
}

async function borrarPorTandas(sql, params) {
  let total = 0;
  for (let i = 0; i < TANDAS_MAX; i++) {
    const [r] = await query(`${sql} LIMIT ${TANDA}`, params);
    total += r.affectedRows;
    if (r.affectedRows < TANDA) break;
  }
  return total;
}

async function purgarPresupuestos(ahora = new Date()) {
  try {
    const limite = limiteFecha(PRESUPUESTO_RETENCION_MESES, ahora);
    // Las fichas llevan instante (DATETIME UTC): el límite es hoy − 2 meses a la misma hora
    const limiteInstante = haceMeses(PRESUPUESTO_RETENCION_MESES, ahora);

    const borrados = await borrarPorTandas(
      `DELETE FROM presupuestos
        WHERE (estado IN ('borrador', 'enviado') AND valido_hasta < ?)
           OR (estado = 'rechazado' AND GREATEST(valido_hasta, COALESCE(DATE(cerrado_at), valido_hasta)) < ?)`,
      [limite, limite]);

    const [aceptados] = await query(
      `UPDATE presupuestos
          SET cliente_contacto = NULL, cliente_cargo = NULL, cliente_email = NULL, cliente_telefono = NULL,
              anonimizado_at = ?
        WHERE estado = 'aceptado' AND anonimizado_at IS NULL
          AND GREATEST(valido_hasta, COALESCE(servicio_fecha_fin, servicio_fecha, valido_hasta)) < ?`,
      [ahora, limite]);

    const clientesBorrados = await borrarPorTandas(
      `DELETE FROM clientes
        WHERE NOT EXISTS (SELECT 1 FROM presupuestos p WHERE p.cliente_id = clientes.id)
          AND COALESCE(ultimo_uso_at, created_at) < ?`,
      [limiteInstante]);

    const [fichas] = await query(
      `UPDATE clientes
          SET contacto = NULL, cargo = NULL, email = NULL, telefono = NULL, anonimizado_at = ?
        WHERE anonimizado_at IS NULL AND COALESCE(ultimo_uso_at, created_at) < ?
          AND EXISTS (SELECT 1 FROM presupuestos p WHERE p.cliente_id = clientes.id)`,
      [ahora, limiteInstante]);

    const resultado = {
      borrados,
      anonimizados: aceptados.affectedRows,
      clientes_borrados: clientesBorrados,
      clientes_anonimizados: fichas.affectedRows,
    };
    if (Object.values(resultado).some(n => n > 0)) {
      logger.info(`Retención de presupuestos (>${PRESUPUESTO_RETENCION_MESES} meses): ${borrados} borrados, ${resultado.anonimizados} aceptados anonimizados, ${clientesBorrados} fichas borradas y ${resultado.clientes_anonimizados} anonimizadas`);
    }
    return resultado;
  } catch (err) {
    logger.error('Error en la retención de presupuestos:', err.message);
    return { borrados: 0, anonimizados: 0, clientes_borrados: 0, clientes_anonimizados: 0, error: err.message };
  }
}

module.exports = { purgarPresupuestos, haceMeses, limiteFecha, TANDA };
