/**
 * utils/ip.utils.js
 * La IP como clave de conteo (limitadores y bloqueo del login).
 */

'use strict';

/**
 * Agrupa las IPv6 por su prefijo /64: un móvil rota su dirección temporal
 * (privacy extensions) varias veces al día y sin esto cada rotación estrenaría
 * cupo, dejando el límite en papel mojado para IPv6.
 *
 * Las IPv4 se devuelven tal cual, también si vienen mapeadas (::ffff:1.2.3.4).
 */
function normalizarIp(ip) {
  if (!ip) return 'desconocida';
  const limpia = ip.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '').replace(/%.*$/, '');
  if (!limpia.includes(':')) return limpia;

  // «::» abrevia grupos a cero: hay que expandirlo antes de cortar, o dos
  // direcciones del mismo /64 (2001:db8::1 y 2001:db8::2) darían claves distintas.
  const [izquierda, derecha] = limpia.split('::');
  let grupos = izquierda ? izquierda.split(':') : [];
  if (derecha !== undefined) {
    const finales = derecha ? derecha.split(':') : [];
    const ceros   = Math.max(0, 8 - grupos.length - finales.length);
    grupos = [...grupos, ...Array(ceros).fill('0'), ...finales];
  }
  return grupos.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

module.exports = { normalizarIp };
