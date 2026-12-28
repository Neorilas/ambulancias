'use strict';

/**
 * utils/extraccionCv.utils.js
 * Las REGLAS con que se sacan nombre, email y teléfono del texto de un CV
 * (docs/MAPA_CODIGO.md §2.16). Funciones puras, sin BD: un sitio único para
 * ajustarlas cuando la revisión de `postulante_correcciones` diga qué falla.
 *
 * Para ajustar: las listas de abajo (PALABRAS_NO_NOMBRE, ENCABEZADOS,
 * EMAIL_DOMINIOS_EXCLUIDOS, EMAIL_LOCAL_EXCLUIDO) y las funciones `nombreDe` y
 * `emailDe`. Cada regla tiene tests con CV inventados en
 * __tests__/unit/utils/extraccionCv.utils.test.js: añadir ahí el caso nuevo.
 */

const { telefonoDe } = require('./postulantes.utils');
const { POSTULANTE_TIPOS_CARNET } = require('../config/constants');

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
  'nacionalidad espana madrid ' +
  // sectores y servicios que titulan un CV; sin «civil», «salud», «socorro» ni «vital»: también son nombres o apellidos
  'proteccion voluntario voluntaria voluntariado bombero bomberos bombera auxilios rescate ' +
  'salvamento socorrismo seguridad urgencias sanidad celador celadora teleoperador teleoperadora'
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

// ── Perfil (TES / enfermería / medicina) ─────────────────────────────────────

/**
 * Cada perfil, con sus pistas y lo que pesa cada una (sobre el texto en
 * minúsculas y sin tildes). Gana el perfil con más puntos (cada pista cuenta
 * hasta 3 veces); con empate, medicina > enfermería > TES, y con menos de
 * PERFIL_MINIMO puntos no se clasifica: mejor «sin clasificar» que un perfil
 * mal puesto. Los títulos pesan más que una mención suelta porque un CV de
 * médico nombra a enfermeras y uno de enfermera, el transporte sanitario.
 * Para ajustar: tocar estas listas y añadir el CV que falló al test.
 */
const PISTAS_PERFIL = {
  medicina: [
    [/\b(?:grado|licenciad[oa]|licenciatura|doctor(?:ad[oa]|a)?)\s+(?:universitari[oa]\s+)?(?:en\s+)?medicina\b/g, 3],
    [/\bmedic[oa](?:\/a)?\s+(?:especialista|adjunt[oa]|residente|intern[oa]|general|de\s+(?:familia|urgencias|emergencias|atencion\s+primaria|empresa)|en\s+(?:urgencias|emergencias))\b/g, 3],
    [/\bespecialidad\s+en\s+medicina\b|\bmedicina\s+(?:familiar|de\s+familia|intensiva|interna)\b/g, 2],
    [/\bmir\b|\bmedic[oa]\/a\b/g, 2],
    [/\bfacultativ[oa]\b/g, 1],   // suelto no basta: hay facultativos que no son médicos
  ],
  enfermeria: [
    [/\b(?:grado|diplomad[oa]|diplomatura|licenciad[oa])\s+(?:universitari[oa]\s+)?(?:en\s+)?enfermeria\b/g, 3],
    [/\benfermer[oa](?:\/a)?\b/g, 2],
    [/\bd\.?u\.?e\.?(?![a-z])|\bdui\b/g, 2],
  ],
  tes: [
    [/\btecnic[oa](?:\/a)?\s+(?:superior\s+)?(?:en|de)\s+(?:emergencias\s+sanitarias|transporte\s+sanitario)\b/g, 3],
    [/\bemergencias\s+sanitarias\b|\b(?:conductor|conductora)(?:\/a)?\s+(?:de\s+)?ambulancias?\b|\btecnic[oa](?:\/a)?\s+de\s+ambulancias?\b/g, 2],
    [/\btes\b/g, 2],
    [/\btransporte\s+sanitario\b/g, 1],
  ],
};
/** Lo que se quita antes de buscar: «auxiliar de enfermería» (TCAE) no es enfermería. */
const NO_ES_ENFERMERIA = /\b(?:tecnic[oa]s?(?:\/a)?\s+(?:en\s+)?)?(?:cuidados\s+)?auxiliar(?:es)?(?:\s+(?:de|en))?\s+enfermeria\b|\baux\.?\s+(?:de\s+)?enfermeria\b|\btcae\b/g;
/** En el asunto basta la palabra suelta («Candidatura enfermera», «CV médico»). */
const PISTAS_ASUNTO = {
  medicina: /\bmedic[oa]s?\b|\bmedicina\b/,
  enfermeria: /\benfermer[oa]s?\b|\benfermeria\b|\bdue\b/,
  // «técnico» suelto no: «CV técnico de mantenimiento» no es TES
  tes: /\btes\b|\btecnic[oa]s?\s(?:en|de)\s(?:emergencias|transporte|ambulancias?)\b|\bemergencias\ssanitarias\b|\btransporte\ssanitario\b|\bambulancias?\b/,
};
const PERFIL_MINIMO = 2;
const ORDEN_PERFIL = ['medicina', 'enfermeria', 'tes'];   // desempate

function puntosPerfil(texto) {
  const t = sinTildes(String(texto || '').slice(0, MAX_TEXTO)).replace(NO_ES_ENFERMERIA, ' ');
  const puntos = {};
  for (const [perfil, pistas] of Object.entries(PISTAS_PERFIL)) {
    puntos[perfil] = pistas.reduce((suma, [re, peso]) => suma + peso * Math.min(3, (t.match(re) || []).length), 0);
  }
  return puntos;
}

function ganador(puntos) {
  let mejor = null;
  for (const p of ORDEN_PERFIL) if ((puntos[p] || 0) > (mejor ? puntos[mejor] : 0)) mejor = p;
  return mejor && puntos[mejor] >= PERFIL_MINIMO ? mejor : null;
}

/** El perfil de un texto de CV: 'tes' | 'enfermeria' | 'medicina' | null (sin clasificar). */
function perfilDe(texto) {
  return ganador(puntosPerfil(texto));
}

/** El perfil del correo: el cuerpo con las reglas del CV y el asunto con la palabra suelta. */
function perfilDeCorreo(asunto, cuerpo) {
  const puntos = puntosPerfil(cuerpo);
  const a = sinTildes(String(asunto || '').slice(0, 500)).replace(NO_ES_ENFERMERIA, ' ');
  for (const [perfil, re] of Object.entries(PISTAS_ASUNTO)) if (re.test(a)) puntos[perfil] += PERFIL_MINIMO;
  return ganador(puntos);
}

// ── Carnet de conducir ───────────────────────────────────────────────────────

/** Tipos que se reconocen, en el orden en que se guardan y se enseñan (los comparte el filtro de la lista). */
const TIPOS_CARNET = POSTULANTE_TIPOS_CARNET;
const ES_TIPO = new Set(TIPOS_CARNET.map(t => t.toLowerCase()));
/** Los de moto no se guardan, pero hay que verlos: «carnet A2» no es un B y «A y B» sí lo es. */
const TIPO_MOTO = /^(?:am|a[12]?)$/;
/** Dónde empieza a hablarse del carnet. */
// Espacios ACOTADOS ({1,3}, [\s:]{0,6}): con `\s*:?\s*` una racha de 20 000
// espacios tras «carnet» costaba O(n²), ~1 s de event loop por CV (revisión).
const CARNET_DISPARADOR = /\b(?:carnets?|carnes?|permisos?|licencias?)\s{1,3}(?:de\s{1,3})?(?:conducir|conduccion)\b|\b(?:carnets?|carnes?|permisos?)\b(?=[\s:]{0,6}(?:tipo\s{1,3}|clase\s{1,3})?(?:btp|[bcd]1?)(?![a-z0-9]))/g;
/** Palabras que pueden ir entre los tipos sin cortar la lista («B y C1 desde 2015»). */
const RELLENO_CARNET = new Set((
  'tipo tipos clase clases de del y e o u con carnet carnets carne carnes permiso permisos ' +
  'conducir conduccion desde ano anos vigente en vigor el la los las'
).split(' '));
/** Lo que dice «no tengo»: justo delante del disparador o como primera palabra tras él. */
const SIN_CARNET_ANTES = /\b(?:sin|no\s+(?:tengo|dispongo\s+de|tiene|dispone\s+de))\s*$/;
/**
 * Un tipo que aún se está sacando («Carnet C (en progreso)», «C1 en trámite»):
 * no se tiene. Se mira justo detrás del tipo, sobre las palabras ya partidas.
 */
const EN_CURSO = /^(?:en (?:curso|progreso|tramites?|proceso)|obteniendo(?:me)?(?:lo|la)?|sacando(?:me)?(?:lo|la)?|pendiente|estudiando|preparando(?:me)?(?:lo|la)?)\b/;

/** Los tipos que siguen a un disparador, hasta la primera palabra que no es de la lista. */
function tiposTras(resto) {
  // La línea del disparador o, si ahí no queda nada («Carnet de conducir:» y
  // los tipos debajo), la siguiente con texto
  const lineas = resto.slice(0, 200).split(/\n/);
  const linea = /[a-z0-9]/.test(lineas[0]) ? lineas[0] : (lineas.slice(1).find(l => /[a-z0-9]/.test(l)) || '');
  const palabras = linea.slice(0, 80)
    .replace(/\bc\/\s*/g, ' calle ')               // «C/ Mayor» no es un carnet C
    .replace(/\s*\+\s*/g, '+')
    .split(/[\s,;:.()\-–]+/).filter(Boolean);
  const tipos = [];
  let afirma = false;
  let niega = false;
  let enCurso = false;
  let moto = false;
  for (const [i, w] of palabras.entries()) {
    if (ES_TIPO.has(w)) { tipos.push(w.toUpperCase()); continue; }
    if (TIPO_MOTO.test(w)) { moto = true; continue; }
    if (i === 0 && (w === 'si' || w === 'no')) { afirma = w === 'si'; niega = w === 'no'; continue; }
    // «en» es relleno («en vigor»), así que «en progreso» se mira antes
    if (EN_CURSO.test(palabras.slice(i, i + 2).join(' '))) {
      enCurso = true;
      tipos.pop();                                 // solo el tipo de justo delante: «B y C (en curso)» = B
      break;
    }
    if (RELLENO_CARNET.has(w) || /^\d{1,4}$/.test(w)) continue;
    break;
  }
  return { tipos, afirma, niega, enCurso, moto };
}

/**
 * El carnet de conducir de un texto: `{ carnet: 1 | 0 | null, tipos: [] }`.
 * 1 = lo tiene, con los tipos que se nombren; si no dice ninguno es el B, el
 * carnet de conducir base (o ninguno si lo que nombra es de moto: A, A1, A2, AM),
 * 0 = dice que no tiene, null = el texto no habla del carnet.
 */
function carnetDe(texto) {
  const t = sinTildes(String(texto || '').slice(0, MAX_TEXTO));
  const tipos = new Set();
  let tiene = false;
  let noTiene = false;
  let moto = false;
  for (const m of t.matchAll(CARNET_DISPARADOR)) {
    const r = tiposTras(t.slice(m.index + m[0].length));
    r.tipos.forEach(x => tipos.add(x));
    if (r.moto) moto = true;
    if (r.niega || SIN_CARNET_ANTES.test(t.slice(Math.max(0, m.index - 25), m.index))) noTiene = true;
    else if (r.tipos.length || !r.enCurso) tiene = true;  // «Carnet de conducir: en trámite» no es tenerlo
  }
  // BTP es inconfundible aunque no lo preceda «carnet» (salvo «BTP en curso»)
  if (/\bbtp\b(?![\s:()-]{0,4}(?:en (?:curso|progreso|tramite|proceso)|obteniendo|sacando|pendiente))/.test(t)) tipos.add('BTP');
  const lista = TIPOS_CARNET.filter(x => tipos.has(x));
  if (lista.length) return { carnet: 1, tipos: lista };
  if (tiene) return { carnet: 1, tipos: moto ? [] : ['B'] };
  return { carnet: noTiene ? 0 : null, tipos: [] };
}

/**
 * Lo que escribe una persona al corregir el carnet («B, C1», «b+e y btp»,
 * «no tiene», «sí»): `{ carnet, tipos }`, o null si no se entiende.
 */
function carnetEscrito(valor) {
  const t = sinTildes(String(valor ?? '').trim());
  if (!t) return null;
  if (/^(?:no|ninguno|sin\s+carnet|no\s+tiene)\b/.test(t)) return { carnet: 0, tipos: [] };
  const tipos = new Set(t.replace(/\s*\+\s*/g, '+').split(/[\s,;:.()/]+/).filter(w => ES_TIPO.has(w)).map(w => w.toUpperCase()));
  const lista = TIPOS_CARNET.filter(x => tipos.has(x));
  if (lista.length) return { carnet: 1, tipos: lista };
  if (/^(?:si|tiene)\b/.test(t)) return { carnet: 1, tipos: [] };
  return null;
}

/**
 * Perfil y carnet de un postulante: los textos de los CV primero (todos
 * juntos para el perfil; los tipos de carnet se suman) y, si no dan nada, el
 * correo (asunto + cuerpo). Devuelve
 * `{ perfil, perfil_origen, carnet, carnet_tipos, carnet_origen }` con
 * `carnet_tipos` como 'B,C1' o null y los orígenes 'cv' | 'correo' | null.
 */
function elegirPerfilCarnet(textos, correo = {}) {
  const cv = (textos || []).filter(Boolean).join('\n\n');
  const salida = {};
  const pCv = cv ? perfilDe(cv) : null;
  const pCorreo = pCv ? null : perfilDeCorreo(correo.asunto, correo.cuerpo);
  salida.perfil = pCv || pCorreo;
  salida.perfil_origen = pCv ? 'cv' : (pCorreo ? 'correo' : null);
  let c = cv ? carnetDe(cv) : { carnet: null, tipos: [] };
  let origen = c.carnet !== null ? 'cv' : null;
  if (c.carnet === null) {
    c = carnetDe(`${correo.asunto || ''}\n${correo.cuerpo || ''}`);
    origen = c.carnet !== null ? 'correo' : null;
  }
  salida.carnet = c.carnet;
  salida.carnet_tipos = c.tipos.length ? c.tipos.join(',') : null;
  salida.carnet_origen = origen;
  return salida;
}

module.exports = {
  emailDe, nombreDe, nombreDeLinea, datosDeCv, elegirDatos,
  perfilDe, perfilDeCorreo, carnetDe, carnetEscrito, elegirPerfilCarnet,
  EMAIL_DOMINIOS_EXCLUIDOS, PALABRAS_NO_NOMBRE, PISTAS_PERFIL, TIPOS_CARNET,
};
