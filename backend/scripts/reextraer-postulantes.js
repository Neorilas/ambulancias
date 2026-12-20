#!/usr/bin/env node
/**
 * scripts/reextraer-postulantes.js
 * Repite la extracción (nombre, email, teléfono, perfil y carnet) en TODOS los
 * postulantes sin anonimizar, como el botón «Volver a sacar los datos» de la
 * ficha (postulantes.service.reextraer): no pisa lo corregido a mano. Sirve
 * tras la v72 (perfil y carnet de los ya importados) y tras ajustar reglas.
 *
 *   docker exec ambulancia-backend node scripts/reextraer-postulantes.js
 *
 * Escribe en la BD: en PRO, solo con el sí del usuario. La salida son solo
 * recuentos (ni nombres ni datos). Uno a uno: un PDF lento no bloquea a los demás.
 */

'use strict';

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const db = require('../src/config/database');
const { reextraer } = require('../src/services/postulantes.service');
const { logAudit } = require('../src/services/auditoria.service');

(async () => {
  let codigo = 0;
  try {
    const [filas] = await db.query('SELECT id FROM postulantes WHERE anonimizado_at IS NULL ORDER BY id');
    const cuenta = { revisados: 0, cambiados: 0, errores: 0, perfil: 0, carnet: 0 };
    for (const { id } of filas) {
      cuenta.revisados++;
      try {
        const r = await reextraer(id);
        const campos = Object.keys(r?.cambios || {});
        if (campos.length) cuenta.cambiados++;
        if (campos.includes('perfil')) cuenta.perfil++;
        if (campos.includes('carnet')) cuenta.carnet++;
      } catch (err) {
        cuenta.errores++;
        console.error(`Postulante ${id}: ${err.code || err.status || 'error'}`);
      }
    }
    await logAudit({
      userId: null, userInfo: 'sistema (script reextraer-postulantes)', action: 'reextraer_postulantes',
      entityType: 'postulante', entityId: null, details: cuenta,
    });
    console.log(`Revisados ${cuenta.revisados}, con cambios ${cuenta.cambiados} ` +
      `(perfil ${cuenta.perfil}, carnet ${cuenta.carnet}), errores ${cuenta.errores}`);
    if (cuenta.errores) codigo = 1;
  } catch (err) {
    console.error(`No se pudo terminar: ${err.code || err.message}`);
    codigo = 1;
  } finally {
    await db.pool.end().catch(() => {});
    process.exit(codigo);
  }
})();
