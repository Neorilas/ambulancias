/**
 * utils/presupuestos.utils.js
 * Lógica pura de los presupuestos (v69, MAPA_CODIGO.md §2.17): importes en
 * céntimos, número «PR n/aaaa», fechas de validez y documentos de cliente.
 *
 * SIN `require` a propósito: lo carga scripts/espejos.test.mjs sin `npm ci`.
 * Espejo en frontend/src/utils/presupuestos.js: si cambias una regla, cambia
 * las dos (el test de espejos lo comprueba).
 */

'use strict';

const PREFIJO = 'PR';
const LETRAS_DNI = 'TRWAGMYFPDXBNJZSQVHLCKE';
const LETRAS_CIF = 'ABCDEFGHJNPQRSUVW';
const CONTROL_LETRA = 'JABCDEFGHI';
const AVISO_EXTRANJERO = 'Si es de otro país, marca «Documento de otro país».';

/** Euros (número o texto con punto) → céntimos enteros. Lanza si no es un número. */
function aCentimos(v) {
  const c = Math.round(Number(v) * 100);
  if (!Number.isFinite(c)) throw new Error('Importe no válido');
  return c;
}

/** Céntimos enteros → euros con 2 decimales, como texto para un DECIMAL. */
function deCentimos(c) {
  return (c / 100).toFixed(2);
}

/**
 * Totales en céntimos. `ivaPct` null = exento. La cuota se redondea una sola
 * vez, sobre la base; el IVA se guarda con 2 decimales (21, 10, 7,5…).
 */
function totalesPresupuesto(lineas, ivaPct) {
  const base = (lineas || []).reduce((suma, l) => suma + aCentimos(l.importe), 0);
  const cuota = ivaPct === null || ivaPct === undefined
    ? 0
    : Math.round(base * Math.round(Number(ivaPct) * 100) / 10000);
  return { base, cuota, total: base + cuota };
}

function numeroPresupuesto(numero, anio) {
  return `${PREFIJO} ${numero}/${anio}`;
}

/** 'YYYY-MM-DD' + días, sin pasar por la zona horaria. */
function sumarDiasIso(iso, dias) {
  const [a, m, d] = String(iso).split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d + Number(dias)));
  const dd = (n) => String(n).padStart(2, '0');
  return `${f.getUTCFullYear()}-${dd(f.getUTCMonth() + 1)}-${dd(f.getUTCDate())}`;
}

/** Años cuya numeración se puede ajustar: el actual y el siguiente. */
function aniosContadorEditables(hoyIso) {
  const anio = Number(String(hoyIso).slice(0, 4));
  return [anio, anio + 1];
}

/** Mayúsculas y sin espacios, puntos, guiones ni barras. */
function normalizarDocumento(v) {
  return String(v ?? '').toUpperCase().replace(/[\s.\-/]/g, '');
}

function errorDni(doc) {
  const dni = /^(\d{8})([A-Z])$/.exec(doc);
  if (dni) {
    return LETRAS_DNI[Number(dni[1]) % 23] === dni[2]
      ? null
      : `La letra del DNI/NIE no cuadra. ${AVISO_EXTRANJERO}`;
  }
  const nie = /^([XYZ])(\d{7})([A-Z])$/.exec(doc);
  if (nie) {
    const n = Number(`${'XYZ'.indexOf(nie[1])}${nie[2]}`);
    return LETRAS_DNI[n % 23] === nie[3]
      ? null
      : `La letra del DNI/NIE no cuadra. ${AVISO_EXTRANJERO}`;
  }
  return `Formato de DNI/NIE no válido. ${AVISO_EXTRANJERO}`;
}

function errorCif(doc) {
  const m = /^([A-Z])(\d{7})([0-9A-J])$/.exec(doc);
  const mal = `El CIF no es válido. ${AVISO_EXTRANJERO}`;
  if (!m || !LETRAS_CIF.includes(m[1])) return mal;
  const cifras = m[2].split('').map(Number);
  let suma = 0;
  cifras.forEach((c, i) => {
    if (i % 2 === 1) { suma += c; return; }   // posiciones pares (2, 4, 6)
    const doble = c * 2;                       // posiciones impares: cifras del doble
    suma += Math.floor(doble / 10) + (doble % 10);
  });
  const control = (10 - (suma % 10)) % 10;
  const esperadaLetra = CONTROL_LETRA[control];
  const soloLetra = 'PQRSNW'.includes(m[1]);
  const soloCifra = 'ABEH'.includes(m[1]);
  const dado = m[3];
  const vale = soloLetra ? dado === esperadaLetra
    : soloCifra ? dado === String(control)
      : dado === String(control) || dado === esperadaLetra;
  return vale ? null : mal;
}

/** null si el documento vale; si no, el texto del error. */
function errorDocumento(tipo, documento, extranjero) {
  const doc = normalizarDocumento(documento);
  if (extranjero) return /^[A-Z0-9]{2,20}$/.test(doc) ? null : 'Documento no válido';
  if (!doc) return 'Documento no válido';
  return tipo === 'dni' ? errorDni(doc) : errorCif(doc);
}

/** 'CIF', 'DNI' o 'NIE' (un dni que empieza por X, Y o Z). */
function etiquetaDocumento(tipo, documento) {
  if (tipo !== 'dni') return 'CIF';
  return /^[XYZ]/.test(normalizarDocumento(documento)) ? 'NIE' : 'DNI';
}

/**
 * El horario del servicio escrito a mano → `{ desde, hasta }` en 'HH:mm', o null si
 * no se entiende. Acepta «16:30 – 21:30», «16:30-21:30», «16.30 a 21.30» y
 * «de 16:30 a 21:30». Horas de 00 a 23, minutos de 00 a 59. Pasa al trabajo como
 * horas del evento (v70, §2.17).
 */
function leerHorarioTexto(texto) {
  const m = /^\s*(?:de\s+)?(\d{1,2})[:.](\d{2})\s*(?:–|—|-|a|hasta)\s*(\d{1,2})[:.](\d{2})\s*(?:h|hs|horas)?\s*$/i
    .exec(String(texto ?? ''));
  if (!m) return null;
  const [h1, m1, h2, m2] = [m[1], m[2], m[3], m[4]].map(Number);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return null;
  const hm = (h, mi) => `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  return { desde: hm(h1, m1), hasta: hm(h2, m2) };
}

module.exports = {
  aCentimos, deCentimos, totalesPresupuesto, numeroPresupuesto, sumarDiasIso,
  aniosContadorEditables, normalizarDocumento, errorDocumento, etiquetaDocumento, leerHorarioTexto,
};
