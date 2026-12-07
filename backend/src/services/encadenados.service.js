/**
 * services/encadenados.service.js
 * Trabajos encadenados (mapa §6.1): varios eventos en una misma salida de la
 * ambulancia. La asignación «raíz» lleva salida, fotos, km, revisión y cierre;
 * cada trabajo encadenado es una fila de `asignaciones_libres` con
 * `tramo_de` = id de la raíz que solo guarda su evento. Sin req/res.
 */

'use strict';

const { query } = require('../config/database');

/** Fragmento de WHERE para los informes: las filas que NO son un tramo. */
const SQL_NO_TRAMO = 'al.tramo_de IS NULL';

/** La asignación raíz de una cadena: la propia si no es un tramo. */
const raizDe = asig => asig.tramo_de ?? asig.id;

/** ¿Esta asignación es un tramo (evento encadenado)? */
const esTramo = asig => !!(asig && asig.tramo_de);

/**
 * Por qué NO se puede encadenar un trabajo a esta raíz, o null si se puede.
 * Exclusiones de la v1: solo personal, jornadas (horario por días), y raíz
 * ya cerrada o cancelada.
 */
function motivoNoEncadena(raiz) {
  if (!raiz) return 'La asignación no existe';
  if (raiz.solo_personal) return 'No se puede encadenar a una asignación de solo personal';
  if (Array.isArray(raiz.jornadas) && raiz.jornadas.length) {
    return 'No se puede encadenar a una asignación con horario por días';
  }
  if (raiz.estado === 'finalizada') return 'La ambulancia ya ha vuelto: crea un trabajo normal';
  if (raiz.estado === 'cancelada') return 'La asignación está cancelada';
  return null;
}

/** Los tramos vivos de una raíz (no borrados ni cancelados), por hora prevista. */
async function tramosDe(raizId, ejecutar = query) {
  const [rows] = await ejecutar(
    `SELECT al.id, al.trabajo_id, al.estado, al.fecha_inicio, al.fecha_fin,
            al.llegada_servicio_at, al.fin_servicio_at, al.motivo_fin,
            t.identificador, t.nombre, t.tipo, t.ubicacion, t.ubicacion_url,
            t.evento_inicio, t.evento_fin
     FROM asignaciones_libres al
     LEFT JOIN trabajos t ON t.id = al.trabajo_id
     WHERE al.tramo_de = ? AND al.deleted_at IS NULL AND al.estado <> 'cancelada'
     ORDER BY al.fecha_inicio, al.id`,
    [raizId]
  );
  return rows || [];
}

/** La raíz de un tramo, sin cargar sus tramos otra vez. */
async function leerRaiz(tramo) {
  // require perezoso: asignaciones.service importa este módulo
  const { getAsignacionCompleta } = require('./asignaciones.service');
  return getAsignacionCompleta(tramo.tramo_de, { sinTramos: true });
}

/**
 * La fila de la cadena (raíz o tramo) con evento abierto: llegada y sin fin.
 * `excluirId` deja fuera la propia fila que va a pulsar.
 */
function eventoAbiertoEnCadena(raiz, tramos = [], excluirId = 0) {
  const filas = [raiz, ...(tramos || [])].filter(Boolean);
  return filas.find(f => f.id !== excluirId && f.llegada_servicio_at && !f.fin_servicio_at) || null;
}

/** Texto de un trabajo de la cadena para los mensajes: «TRB-… «nombre»». */
function nombreTrabajo(fila) {
  const ident = fila.identificador ?? fila.trabajo_identificador ?? null;
  const nombre = fila.nombre ?? fila.trabajo_nombre ?? null;
  if (ident && nombre) return `${ident} «${nombre}»`;
  return ident || nombre || `asignación #${fila.id}`;
}

/**
 * Qué eventos de la cadena quedan sin marcar al cerrar: filas (raíz, si la
 * hay, y tramos vivos) sin llegada (falta «inicio») o con llegada y sin fin
 * (falta «fin»). Cada fila: `{ trabajo, nombre, falta }`.
 */
function eventosIncompletos(filas) {
  const out = [];
  for (const f of filas || []) {
    if (f.estado === 'cancelada') continue;
    const falta = !f.llegada_servicio_at ? 'inicio' : (!f.fin_servicio_at ? 'fin' : null);
    if (!falta) continue;
    out.push({
      trabajo: f.identificador ?? f.trabajo_identificador ?? null,
      nombre:  f.nombre ?? f.trabajo_nombre ?? null,
      falta,
    });
  }
  return out;
}

module.exports = {
  SQL_NO_TRAMO,
  raizDe,
  esTramo,
  motivoNoEncadena,
  tramosDe,
  leerRaiz,
  eventoAbiertoEnCadena,
  nombreTrabajo,
  eventosIncompletos,
};
