'use strict';

/**
 * Retención de registros con datos personales (hardening T1, RGPD 5.1.e;
 * mapa §6.5). Plazos decididos por el usuario el 2026-12-07 (los de la
 * propuesta por defecto):
 *
 *   - `audit_logs`: 24 meses (guardan IP y navegador de cada acción).
 *     Se quedan siempre las filas que son la PRUEBA de un borrado o de una
 *     anonimización (`ACCIONES_QUE_SE_QUEDAN`): sin ellas no se podría
 *     demostrar qué borró la retención ni cuándo (docs/BACKUPS.md §8).
 *   - `impersonaciones`: 12 meses desde `inicio_at`.
 *   - Chat individual con Administración: 6 meses por MENSAJE (decisión del
 *     2026-12-08), no la conversación: el chat de cada empleado se queda y
 *     sigue funcionando. Las difusiones también (mismo día): sus copias en
 *     cada chat como un mensaje más, y la fila de `chat_difusiones` (texto y
 *     autor) por su `created_at`. Sin adjuntos ni contadores que cuelguen del
 *     mensaje: `chat_lecturas` guarda un id (no FK) y `ultimo_mensaje_id` de
 *     la conversación puede quedar apuntando a un borrado (LEFT JOIN: la
 *     lista sale sin vista previa).
 *
 * Copia de `limpiezaErrores.service`: por tandas de 5000, fecha de Node
 * (nunca NOW()), no lanza nunca. Deja una línea `purga_registros` en la
 * auditoría con los recuentos, solo si ha borrado algo.
 */

const { query }  = require('../config/database');
const { logAudit } = require('./auditoria.service');
const logger     = require('../utils/logger.utils');

const MESES_AUDITORIA       = 24;
const MESES_IMPERSONACIONES = 12;
const MESES_CHAT_INDIVIDUAL = 6;
const TANDA       = 5000;
const TANDAS_MAX  = 100; // tope por pasada: 500 000 filas
const ACCIONES_QUE_SE_QUEDAN = ['purga_retencion', 'purga_registros', 'anonimizar_usuario',
  // La prueba de que un CV se borró, y cuándo (mapa §2.16)
  'anonimizar_postulantes', 'anonimizar_postulante'];

/** Mismo día del mes `meses` atrás, en UTC (el 31 cae al último día del mes). */
function haceMeses(meses, desde) {
  const d = new Date(desde.getTime());
  const dia = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - meses);
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dia, ultimo));
  return d;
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

async function purgarRegistros(ahora = new Date()) {
  try {
    const corteAuditoria = haceMeses(MESES_AUDITORIA, ahora);
    const corteImp       = haceMeses(MESES_IMPERSONACIONES, ahora);
    const corteChat      = haceMeses(MESES_CHAT_INDIVIDUAL, ahora);
    const auditoria = await borrarPorTandas(
      `DELETE FROM audit_logs WHERE created_at < ?
          AND action NOT IN (${ACCIONES_QUE_SE_QUEDAN.map(() => '?').join(', ')})`,
      [corteAuditoria, ...ACCIONES_QUE_SE_QUEDAN]);
    const impersonaciones = await borrarPorTandas(
      'DELETE FROM impersonaciones WHERE inicio_at < ?', [corteImp]);
    // DELETE de una tabla con subconsulta (el multi-tabla no admite LIMIT).
    // Su propio try: si falla, lo ya borrado arriba se audita igual.
    // Primero los mensajes (copias de difusión incluidas) y luego las
    // difusiones: la FK de chat_mensajes.difusion_id es ON DELETE SET NULL.
    let chatIndividual = 0;
    let difusiones = 0;
    try {
      chatIndividual = await borrarPorTandas(
        `DELETE FROM chat_mensajes WHERE created_at < ?
            AND conversacion_id IN (SELECT id FROM chat_conversaciones WHERE tipo = 'administracion')`,
        [corteChat]);
      difusiones = await borrarPorTandas(
        'DELETE FROM chat_difusiones WHERE created_at < ?', [corteChat]);
    } catch (err) {
      logger.error('Error en la retención del chat individual:', err.message);
    }

    if (auditoria || impersonaciones || chatIndividual || difusiones) {
      logger.info(`Retención de registros: ${auditoria} de auditoría (>${MESES_AUDITORIA} meses), ${impersonaciones} impersonaciones (>${MESES_IMPERSONACIONES} meses), ${chatIndividual} mensajes del chat individual y ${difusiones} difusiones (>${MESES_CHAT_INDIVIDUAL} meses)`);
      await logAudit({
        userId: null, userInfo: 'sistema (retención)', action: 'purga_registros',
        details: {
          audit_logs: auditoria, impersonaciones, chat_individual: chatIndividual,
          chat_difusiones: difusiones,
          corte_audit_logs: corteAuditoria.toISOString(),
          corte_impersonaciones: corteImp.toISOString(),
          corte_chat_individual: corteChat.toISOString(),
        },
      });
    }
    return { auditoria, impersonaciones, chatIndividual, difusiones };
  } catch (err) {
    logger.error('Error en la retención de registros:', err.message);
    return { auditoria: 0, impersonaciones: 0, chatIndividual: 0, difusiones: 0, error: err.message };
  }
}

module.exports = {
  purgarRegistros, haceMeses,
  MESES_AUDITORIA, MESES_IMPERSONACIONES, MESES_CHAT_INDIVIDUAL, TANDA, ACCIONES_QUE_SE_QUEDAN,
};
