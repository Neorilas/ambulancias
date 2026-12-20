'use strict';

/**
 * utils/extraccionCv.utils.js
 * Las REGLAS con que se sacan nombre, email y teléfono del texto de un CV
 * (docs/MAPA_CODIGO.md §2.15). Funciones puras, sin BD: un sitio único para
 * ajustarlas cuando la revisión de `postulante_correcciones` diga qué falla.
 *
 * Para ajustar: las listas de abajo (PALABRAS_NO_NOMBRE, ENCABEZADOS,
 * EMAIL_DOMINIOS_EXCLUIDOS, EMAIL_LOCAL_EXCLUIDO) y las funciones `nombreDe` y
 * `emailDe`. Cada regla tiene tests con CV inventados en
 * __tests__/unit/utils/extraccionCv.utils.test.js: añadir ahí el caso nuevo.
 */

const { telefonoDe } = require('./postulantes.utils');

const MAX_TEXTO = 20000;

// ── Email ────────────────────────────────────────────────────────────────────

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Correos que nunca son del candidato: la propia empresa y portales de empleo. */
const EMAIL_DOMINIOS_EXCLUIDOS = [
  'vapss.net',
  'infojobs.net', 'indeed.com', 'linkedin.com', 'jobtoday.com', 'tecnoempleo.com', 'trabajando.com',
];
const EMAIL_LOCAL_EXCLUIDO = /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster)(?:[+._-]|$)/i;

/** El primer email del texto que pueda ser del candidato (en minúsculas), o null. */
function emailDe(texto) {
  const t = String(texto || '').slice(0, MAX_TEXTO);
  for (const m of t.matchAll(EMAIL)) {
    const email = m[0].replace(/\.+$/, '').toLowerCase();
    const [local, dominio] = email.split('@');
    if (!local || !dominio || email.length > 190) continue;
    if (EMAIL_LOCAL_EXCLUIDO.test(local)) continue;
    if (EMAIL_DOMINIOS_EXCLUIDOS.some(d => dominio === d || dominio.endsWith(`.${d}`))) continue;
    return email;
  }
  return null;
}

// ── Nombre ───────────────────────────────────────────────────────────────────

const sinTildes = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Palabras que delatan un título, un encabezado o un cargo: esa línea no es un nombre. */
// (en una cadena, no una lista de literales: «tecnico», «conductor»… son nombres de rol y
// sinRolesEnCodigo.test.js los vigila entre comillas; aquí son solo palabras de un CV)
const PALABRAS_NO_NOMBRE = new Set((
  'curriculum curriculo vitae cv resume datos personales personal informacion perfil ' +
  'profesional objetivo resumen contacto experiencia laboral formacion academica estudios ' +
  'educacion idiomas habilidades competencias conocimientos referencias titulacion cursos ' +
  'certificados carnet conducir disponibilidad tecnico tecnica emergencias sanitarias ' +
  'sanitario sanitaria transporte enfermero enfermera enfermeria auxiliar conductor ' +
  'conductora medico medica ambulancia ambulancias socorrista candidato solicitud empleo ' +
  'trabajo presentacion carta direccion telefono email correo movil nacimiento ' +
  'nacionalidad espana madrid'
).split(' '));

/** Encabezados que, sueltos en una línea, no son un nombre (comparados sin tildes). */
const ENCABEZADOS = /^(?:curriculum(?: vitae)?|curriculo|cv|resume|datos personales|perfil|sobre mi)$/;

const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'da', 'do', 'dos', 'di', 'van', 'von', 'el']);
const ETIQUETA_NOMBRE = /^(?:nombre(?: y apellidos| completo)?|apellidos y nombre|name)\s*[:\-–]\s*(.+)$/i;
const PALABRA = /^\p{Lu}[\p{L}'’.-]*$/u;

/** «MARÍA DE LA PEÑA» → «María de la Peña»; lo que ya viene en minúsculas se respeta. */
function tituloSiTodoMayusculas(palabras) {
  const todoMayus = palabras.every(p => p === p.toUpperCase());
  if (!todoMayus) return palabras;
  return palabras.map((p, i) => {
    const bajo = p.toLowerCase();
    if (i > 0 && PARTICULAS.has(bajo)) return bajo;
    return bajo.charAt(0).toUpperCase() + bajo.slice(1);
  });
}

/** ¿Esta línea tiene pinta de nombre de persona? Devuelve el nombre o null. */
function nombreDeLinea(linea) {
  let l = linea.trim();
  const etiquetada = l.match(ETIQUETA_NOMBRE);
  if (etiquetada) l = etiquetada[1].trim();
  if (!l || l.length > 80) return null;
  if (ENCABEZADOS.test(sinTildes(l))) return null;
  if (/[@\d:/\\|•·_]|https?|www\.|linkedin/i.test(l)) return null;
  const palabras = l.split(/\s+/);
  if (palabras.length < 2 || palabras.length > 5) return null;
  if (palabras.some(p => PALABRAS_NO_NOMBRE.has(sinTildes(p).replace(/[^a-z]/g, '')))) return null;
  for (let i = 0; i < palabras.length; i++) {
    const p = palabras[i];
    const particula = PARTICULAS.has(p.toLowerCase()) && i > 0 && i < palabras.length - 1;
    if (!particula && !PALABRA.test(p)) return null;
  }
  return tituloSiTodoMayusculas(palabras).join(' ').slice(0, 150);
}

/**
 * El nombre del candidato: la primera de las primeras líneas del CV que parezca
 * un nombre (2-5 palabras con mayúscula inicial, «de/del/la…» en medio; sin
 * cifras, @, URL ni palabras de encabezado o cargo). null si no hay un
 * candidato claro: es mejor no sacar nada que sacar un título.
 */
function nombreDe(texto) {
  const lineas = String(texto || '').slice(0, MAX_TEXTO).split(/\r?\n/)
    .map(l => l.trim()).filter(Boolean).slice(0, 15);
  for (const linea of lineas) {
    const n = nombreDeLinea(linea);
    if (n) return n;
  }
  return null;
}

// ── Todo junto ───────────────────────────────────────────────────────────────

/** Los tres datos de un texto de CV; cada uno null si no se encuentra. */
function datosDeCv(texto) {
  return { nombre: nombreDe(texto), email: emailDe(texto), telefono: telefonoDe(texto) };
}

const CAMPOS = ['nombre', 'email', 'telefono'];

/**
 * Elige cada dato: el del CV (el primer texto que lo dé; los textos van en el
 * orden de los adjuntos) y, si el CV no lo da, el del correo. Devuelve
 * `{ nombre, email, telefono, nombre_origen, email_origen, telefono_origen }`
 * con origen 'cv' | 'correo' | null (null = no hay dato).
 *
 * @param {string[]} textos  texto de cada adjunto con texto
 * @param {{nombre?, email?, telefono?}} correo  lo sacado del correo
 */
function elegirDatos(textos, correo = {}) {
  const deCv = (textos || []).map(datosDeCv);
  const salida = {};
  for (const campo of CAMPOS) {
    const delCv = deCv.map(d => d[campo]).find(Boolean) || null;
    const delCorreo = correo[campo] || null;
    salida[campo] = delCv || delCorreo;
    salida[`${campo}_origen`] = delCv ? 'cv' : (delCorreo ? 'correo' : null);
  }
  return salida;
}

module.exports = {
  emailDe, nombreDe, nombreDeLinea, datosDeCv, elegirDatos,
  EMAIL_DOMINIOS_EXCLUIDOS, PALABRAS_NO_NOMBRE,
};
