/**
 * services/tareasProgramadas.service.js
 *
 * Envoltorio común de las tareas programadas que `server.js` lanza con
 * `setInterval` dentro del proceso HTTP (auto-activar, limpieza de errores,
 * buzón de facturas, retención). Garantiza tres cosas que `setInterval` no da:
 *
 *   1. Sin solape en el mismo proceso: si la pasada anterior de esa tarea sigue
 *      en marcha, la nueva se salta (setInterval no espera a nadie).
 *   2. Sin solape entre contenedores: candado de MySQL `GET_LOCK(..., 0)`. Con
 *      dos backends a la vez (deploy que se solapa, una réplica) solo uno hace
 *      la pasada; el otro se la salta, y así los push no salen dobles.
 *   3. Registro: `tareas_programadas` (v52) guarda cuándo empezó y acabó la
 *      última pasada de cada tarea, cuánto duró, en qué contenedor y su error.
 *
 * TRAMPA (la razón de la conexión dedicada): los candados de `GET_LOCK` son de
 * la CONEXIÓN, no del proceso. Con `query()` suelto el `GET_LOCK` y el
 * `RELEASE_LOCK` pueden ir por conexiones distintas del pool: el RELEASE no
 * libera nada (devuelve 0) y el candado se queda puesto hasta que esa conexión
 * muera, o peor, otra pasada que reciba esa conexión lo «tendría» sin haberlo
 * pedido. Por eso se coge una conexión del pool, se toma y se suelta en ella,
 * y no se devuelve al pool hasta haber soltado. Si la conexión se cae a mitad,
 * MySQL suelta el candado solo.
 *
 * Nunca lanza, como los servicios que envuelve: un rechazo sin dueño en un
 * setInterval tiraría la API entera (`unhandledRejection` → exit).
 */

'use strict';

const os     = require('os');
const { pool, query } = require('../config/database');
const logger = require('../utils/logger.utils');
const { ahora } = require('../utils/fecha.utils');

/** Las tareas con una pasada en marcha en ESTE proceso. */
const enMarcha = new Set();

/** Contenedor que corre la pasada (en Docker, el id corto del contenedor). */
const INSTANCIA = os.hostname().slice(0, 100);

/** Tope del texto del error que se guarda (la columna es VARCHAR(1000)). */
const MAX_ERROR = 1000;

/**
 * Nombre del candado. Los de GET_LOCK son de todo el servidor MySQL, no de la
 * base: se prefija con la base (`DATABASE()` en la propia query) para que otra
 * base del mismo MySQL (una copia, PRE) no se los quite. MySQL admite 64
 * caracteres.
 */
function nombreCandado(nombre) {
  return `tarea:${nombre}`;
}

async function registrarInicio(nombre, inicio) {
  try {
    await query(
      `INSERT INTO tareas_programadas (nombre, ultima_inicio_at, ultima_fin_at, duracion_ms, instancia)
       VALUES (?, ?, NULL, NULL, ?)
       ON DUPLICATE KEY UPDATE ultima_inicio_at = VALUES(ultima_inicio_at),
                               ultima_fin_at = NULL, duracion_ms = NULL,
                               instancia = VALUES(instancia)`,
      [nombre, inicio, INSTANCIA]
    );
  } catch (err) {
    // Sin registro la tarea corre igual: el registro es lo secundario (p. ej.
    // la v52 no se ha aplicado todavía).
    logger.warn(`Tarea ${nombre}: no se pudo registrar el inicio: ${err.message}`);
  }
}

async function registrarFin(nombre, fin, duracionMs, error) {
  try {
    await query(
      `UPDATE tareas_programadas
          SET ultima_fin_at = ?, duracion_ms = ?, ultimo_error = ?,
              ultimo_ok_at = IF(? IS NULL, ?, ultimo_ok_at)
        WHERE nombre = ?`,
      [fin, duracionMs, error, error, fin, nombre]
    );
  } catch (err) {
    logger.warn(`Tarea ${nombre}: no se pudo registrar el fin: ${err.message}`);
  }
}

/**
 * Ejecuta una pasada de la tarea `nombre` si nadie más la está haciendo.
 *
 * @param {string}   nombre  identificador estable (PK en tareas_programadas)
 * @param {Function} fn      async () => any — la pasada en sí
 * @returns {Promise<{ejecutada: boolean, motivo?: string, error?: string}>}
 *   motivo: 'en_marcha' (solape en este proceso), 'candado' (la tiene otro
 *   proceso), 'sin_conexion' (no se pudo pedir el candado).
 */
async function ejecutarTarea(nombre, fn) {
  if (enMarcha.has(nombre)) {
    logger.warn(`Tarea ${nombre}: la pasada anterior sigue en marcha; esta se salta`);
    return { ejecutada: false, motivo: 'en_marcha' };
  }
  enMarcha.add(nombre);

  let conn = null;
  let candado = false;
  try {
    try {
      conn = await pool.getConnection();
      const [[fila]] = await conn.query(
        "SELECT GET_LOCK(CONCAT(IFNULL(DATABASE(), ''), ':', ?), 0) AS ok",
        [nombreCandado(nombre)]
      );
      candado = Number(fila && fila.ok) === 1;
    } catch (err) {
      logger.error(`Tarea ${nombre}: no se pudo pedir el candado, se salta la pasada: ${err.message}`);
      return { ejecutada: false, motivo: 'sin_conexion' };
    }
    if (!candado) {
      // Otro contenedor la está haciendo ahora mismo: lo normal en un deploy
      // que se solapa. No es un error.
      logger.info(`Tarea ${nombre}: la está haciendo otro proceso; esta pasada se salta`);
      return { ejecutada: false, motivo: 'candado' };
    }

    const inicio = ahora();
    await registrarInicio(nombre, inicio);
    let error = null;
    try {
      await fn();
    } catch (err) {
      error = String((err && err.message) || err).slice(0, MAX_ERROR);
      logger.error(`Tarea ${nombre}: error en la pasada: ${error}`);
    }
    const fin = ahora();
    await registrarFin(nombre, fin, fin - inicio, error);
    return error ? { ejecutada: true, error } : { ejecutada: true };
  } finally {
    if (conn) {
      let soltada = !candado;
      if (candado) {
        try {
          await conn.query(
            "SELECT RELEASE_LOCK(CONCAT(IFNULL(DATABASE(), ''), ':', ?)) AS ok",
            [nombreCandado(nombre)]
          );
          soltada = true;
        } catch (err) {
          logger.error(`Tarea ${nombre}: no se pudo soltar el candado: ${err.message}`);
        }
      }
      // Si no se pudo soltar, la conexión NO vuelve al pool: llevaría el
      // candado puesto a la siguiente query de negocio. Se destruye y MySQL
      // lo suelta al cerrarla.
      try {
        if (soltada) conn.release(); else conn.destroy();
      } catch (_) { /* nada que hacer */ }
    }
    enMarcha.delete(nombre);
  }
}

/**
 * Devuelve una función sin argumentos para setInterval/setTimeout que pasa la
 * tarea por `ejecutarTarea`. La promesa que devuelve nunca rechaza.
 */
function programable(nombre, fn) {
  return () => ejecutarTarea(nombre, fn);
}

module.exports = { ejecutarTarea, programable, nombreCandado, _enMarcha: enMarcha };
