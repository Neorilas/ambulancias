/**
 * utils/fichajeRechazado.js
 * Lo que se descubre ya dentro de una transacción, con las filas bloqueadas:
 * se deshace lo hecho en ella y se contesta con `status` y el mensaje.
 * Lo usan las asignaciones (jornadas, cierre, llegada de un tramo) y el alta
 * de un trabajo encadenado.
 */

'use strict';

class FichajeRechazado extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

module.exports = { FichajeRechazado };
