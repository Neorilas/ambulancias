#!/usr/bin/env node
/**
 * scripts/migrar.js
 * Aplica las migraciones pendientes y sale en rojo si alguna falla.
 *
 * Lo usa el deploy del backend (.github/workflows/deploy-backend.yml) ANTES de
 * sustituir el contenedor que está sirviendo, en un contenedor de un solo uso
 * con la imagen nueva:
 *
 *   docker compose run --rm --no-deps backend node scripts/migrar.js
 *
 * Por qué aquí y no al arrancar: `up -d` tira el contenedor viejo y levanta el
 * nuevo sin solape. Si la migración falla en el arranque, el nuevo ya sirve con
 * el esquema a medias y el viejo ya no existe. Así, si falla, el deploy se para
 * y el viejo sigue en pie. El arranque (server.js) sigue corriendo
 * runMigrations() y, si falla, solo lo registra: con `restart: unless-stopped`
 * un servidor que se negase a arrancar dejaría la API caída en bucle tras un
 * reinicio del Hetzner.
 *
 * Códigos de salida: 0 = esquema al día (haya aplicado algo o no);
 * 1 = una migración ha fallado o no se pudo conectar a MySQL.
 *
 * Uso: node scripts/migrar.js
 */

'use strict';

// En el contenedor las variables DB_* vienen de docker-compose; en local, del
// .env del backend. dotenv no pisa las que ya existen.
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const db = require('../src/config/database');
const { runMigrations } = require('../src/config/migrations');
const logger = require('../src/utils/logger.utils');

/** Espera a MySQL como el arranque (server.js → connectWithRetry). */
async function esperarBd(intentos, esperaMs) {
  for (let i = intentos; ; i--) {
    try {
      await db.testConnection();
      return true;
    } catch (err) {
      logger.error(`Migrar: error conectando a MySQL (${i - 1} intentos restantes): ${err.message}`);
      if (i <= 1) return false;
      await new Promise((r) => setTimeout(r, esperaMs));
    }
  }
}

/**
 * @returns {Promise<number>} el código de salida
 */
async function migrar({ intentos = 10, esperaMs = 3000 } = {}) {
  try {
    if (!(await esperarBd(intentos, esperaMs))) {
      logger.error('Migrar: no se pudo conectar a MySQL. No se aplica nada.');
      return 1;
    }
    const { aplicadas, fallida } = await runMigrations();
    if (fallida) {
      logger.error(`Migrar: la migración '${fallida}' ha fallado ` +
                   `(${aplicadas.length} aplicadas antes). Esquema incompleto.`);
      return 1;
    }
    logger.info(`Migrar: esquema al día (${aplicadas.length} aplicadas ahora)`);
    return 0;
  } finally {
    // Sin cerrar el pool el proceso no termina y el deploy se quedaría colgado.
    await db.pool.end().catch(() => {});
  }
}

if (require.main === module) {
  migrar().then(
    (codigo) => process.exit(codigo),
    (err) => {
      logger.error(`Migrar: error inesperado: ${err.message}`, err.stack);
      process.exit(1);
    },
  );
}

module.exports = { migrar };
