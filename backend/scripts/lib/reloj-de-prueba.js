/**
 * scripts/lib/reloj-de-prueba.js
 * Se precarga (`-r`) en el backend que lanza prueba-varios-dias.js. Adelanta
 * SOLO el reloj de ese proceso y deja disparar a mano las tareas de cada
 * minuto. Nunca se carga en el servidor de verdad.
 *
 * Funciona porque el backend tiene un único reloj, el de Node: ningún SQL usa
 * NOW() (contrato de fechas, utils/fecha.utils.js).
 */

'use strict';

if (process.env.APP_ENV !== 'local' || !process.send) {
  throw new Error('reloj-de-prueba solo se carga desde prueba-varios-dias.js, en local');
}

const DateReal = Date;
// Guardado antes de nada: alguna librería reescribe Date.now, y leerlo cada vez
// acabaría llamándose a sí mismo
const ahoraReal = Date.now.bind(Date);
let desfase = 0;

global.Date = new Proxy(DateReal, {
  construct: (T, args) => (args.length ? new T(...args) : new T(ahoraReal() + desfase)),
  apply: (T) => new T(ahoraReal() + desfase).toString(),
  get: (T, clave) => (clave === 'now' ? () => ahoraReal() + desfase : T[clave]),
});

const cadaMinuto = [];
const setIntervalReal = global.setInterval;
global.setInterval = (fn, ms, ...resto) => {
  if (ms === 60 * 1000) cadaMinuto.push(fn);
  return setIntervalReal(fn, ms, ...resto);
};

process.on('message', async ({ id, ponerHora, minuto }) => {
  let error = null;
  try {
    if (ponerHora) desfase = ponerHora - ahoraReal();
    if (minuto) await Promise.all(cadaMinuto.map(fn => fn()));
  } catch (err) {
    error = err.message;
  }
  process.send({ id, error });
});
// Si el script muere, el backend de prueba no se queda suelto
process.on('disconnect', () => process.exit(0));
