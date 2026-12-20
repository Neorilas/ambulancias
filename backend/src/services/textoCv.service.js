/**
 * services/textoCv.service.js
 * El texto de un CV adjunto (PDF o DOCX) para sacar de él nombre, email y
 * teléfono (docs/MAPA_CODIGO.md §2.16). Todo en el servidor.
 *
 *   - PDF: unpdf (el mismo lector de facturas), 3 primeras páginas, 10 s, en
 *     un worker_thread con tope de memoria que se mata al vencer el plazo:
 *     un PDF hostil no puede congelar la API (textoCvPdf.worker.js).
 *     Un PDF escaneado no tiene texto: devuelve '' (no hay OCR).
 *   - DOCX: SIN dependencia. Un DOCX es un ZIP; se lee el directorio central,
 *     se inflan `word/document.xml` (y las cabeceras, donde muchas plantillas
 *     ponen el nombre) con zlib y se sacan los `<w:t>`. Contra un ZIP bomba:
 *     un PRESUPUESTO TOTAL de bytes inflados (no por entrada), cada nombre una
 *     sola vez y como mucho 1 cuerpo + 3 cabeceras antes de inflar nada.
 *   - DOC (binario antiguo): sin extracción, ''. Se queda con el correo.
 *
 * Nunca lanza: un fallo devuelve '' y el correo se importa con sus datos.
 */

'use strict';

const zlib = require('zlib');
const path = require('path');
const { Worker } = require('worker_threads');
const { textoDePdf } = require('./lectorFacturas.service');
const logger = require('../utils/logger.utils');

const MAX_TEXTO = 50000;
const PDF_PAGINAS = 3;
const PDF_TIMEOUT_MS = 10000;
const MAX_XML_BYTES = 10 * 1024 * 1024;   // descomprimido, EN TOTAL para todo el DOCX
const PDF_MEMORIA_MB = 256;                // tope del worker del PDF
const MAX_ENTRADAS_ZIP = 2000;
const MAX_CABECERAS = 3;

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/**
 * El contenido (inflado) de las entradas que `quiere` acepta, o [] si no es un
 * ZIP legible. `quiere(nombre)` devuelve true si la quiere; `maxEntradas` es
 * cuántas se inflan como mucho. Un nombre repetido se lee una vez, y entre
 * todas no pasan de MAX_XML_BYTES inflados.
 */
function entradasDeZip(zip, quiere, maxEntradas = Infinity) {
  // Fin del directorio central: en los últimos 22 + 65535 bytes
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) return [];
  const total = Math.min(zip.readUInt16LE(eocd + 10), MAX_ENTRADAS_ZIP);
  let pos = zip.readUInt32LE(eocd + 16);
  const salida = [];
  const vistos = new Set();
  let presupuesto = MAX_XML_BYTES;
  for (let n = 0; n < total && salida.length < maxEntradas && presupuesto > 0; n++) {
    if (zip.readUInt32LE(pos) !== CENTRAL_SIG) break;
    const metodo = zip.readUInt16LE(pos + 10);
    const comprimido = zip.readUInt32LE(pos + 20);
    const descomprimido = zip.readUInt32LE(pos + 24);
    const largoNombre = zip.readUInt16LE(pos + 28);
    const largoExtra = zip.readUInt16LE(pos + 30);
    const largoComentario = zip.readUInt16LE(pos + 32);
    const local = zip.readUInt32LE(pos + 42);
    const nombre = zip.toString('utf8', pos + 46, pos + 46 + largoNombre);
    pos += 46 + largoNombre + largoExtra + largoComentario;
    if (vistos.has(nombre) || !quiere(nombre)) continue;
    vistos.add(nombre);
    // ZIP64 o declarado enorme: no se lee
    if (comprimido === 0xFFFFFFFF || descomprimido === 0xFFFFFFFF || descomprimido > presupuesto) continue;
    if (zip.readUInt32LE(local) !== LOCAL_SIG) continue;
    const inicio = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const datos = zip.subarray(inicio, inicio + comprimido);
    let xml;
    if (metodo === 0) xml = datos.subarray(0, presupuesto);
    else if (metodo === 8) xml = zlib.inflateRawSync(datos, { maxOutputLength: presupuesto });
    else continue;
    presupuesto -= xml.length;
    salida.push({ nombre, xml: xml.toString('utf8') });
  }
  return salida;
}

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodificar = (s) => s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (_, hex, dec, nom) => {
  if (nom) return ENTIDADES[nom];
  const cp = hex ? parseInt(hex, 16) : parseInt(dec, 10);
  return cp > 0 && cp <= 0x10FFFF ? String.fromCodePoint(cp) : '';
});

/** El texto de un `document.xml`: los `<w:t>`, un salto por párrafo y por `<w:br/>`. */
function textoDeXml(xml) {
  let salida = '';
  const re = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/w:p>|<w:tab\s*\/>|<w:(?:br|cr)\b[^>]*\/>/g;
  for (const m of xml.matchAll(re)) {
    if (m[1] !== undefined) salida += decodificar(m[1]);
    else if (m[0].startsWith('<w:tab')) salida += '\t';
    else salida += '\n';
  }
  return salida;
}

/** El texto de un DOCX: cabeceras primero (el nombre suele estar ahí) y luego el cuerpo. */
function textoDeDocx(buffer) {
  try {
    let nCabeceras = 0;
    const partes = entradasDeZip(buffer, (n) => {
      if (n === 'word/document.xml') return true;
      if (/^word\/header\d{0,3}\.xml$/.test(n) && nCabeceras < MAX_CABECERAS) { nCabeceras++; return true; }
      return false;
    }, MAX_CABECERAS + 1);
    const cabeceras = partes.filter(p => p.nombre !== 'word/document.xml').slice(0, MAX_CABECERAS);
    const cuerpo = partes.filter(p => p.nombre === 'word/document.xml');
    return [...cabeceras, ...cuerpo].map(p => textoDeXml(p.xml)).join('\n');
  } catch (err) {
    logger.warn(`Texto de CV: no se pudo leer el DOCX (${err.code || err.name || 'error'})`);
    return '';
  }
}

/** Texto limpio (sin NUL ni líneas vacías repetidas) y con tope. */
function limpiar(texto) {
  return String(texto || '')
    .replace(/\0/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXTO);
}

/**
 * El texto de un PDF en un worker_thread: se mata si pasa del plazo (+2 s de
 * margen para arrancar) o del tope de memoria. '' si falla. En los tests
 * (jest mockea unpdf, que no llega a un worker) se lee en el mismo hilo.
 */
function textoDePdfAislado(buffer) {
  if (process.env.JEST_WORKER_ID) return textoDePdf(buffer, { paginas: PDF_PAGINAS, timeoutMs: PDF_TIMEOUT_MS });
  return new Promise((resolver) => {
    let hecho = false;
    const fin = (texto) => { if (!hecho) { hecho = true; clearTimeout(reloj); resolver(texto || ''); } };
    const worker = new Worker(path.join(__dirname, 'textoCvPdf.worker.js'), {
      workerData: { buffer, paginas: PDF_PAGINAS, timeoutMs: PDF_TIMEOUT_MS },
      resourceLimits: { maxOldGenerationSizeMb: PDF_MEMORIA_MB, maxYoungGenerationSizeMb: 32 },
    });
    const reloj = setTimeout(() => {
      logger.warn('Texto de CV: el PDF tardaba demasiado; se corta');
      worker.terminate().catch(() => {});
      fin('');
    }, PDF_TIMEOUT_MS + 2000);
    worker.once('message', (texto) => { fin(String(texto || '')); worker.terminate().catch(() => {}); });
    worker.once('error', (err) => { logger.warn(`Texto de CV: fallo leyendo el PDF (${err.code || err.name || 'error'})`); fin(''); });
    worker.once('exit', () => fin(''));
  });
}

/**
 * El texto de un adjunto ya validado por sus bytes (`tipo` = 'pdf' | 'doc' |
 * 'docx'). '' si no se puede sacar. Nunca lanza.
 */
async function textoDeAdjunto(buffer, tipo) {
  try {
    if (!Buffer.isBuffer(buffer)) return '';
    if (tipo === 'pdf') return limpiar(await textoDePdfAislado(buffer));
    if (tipo === 'docx') return limpiar(textoDeDocx(buffer));
    return '';
  } catch {
    return '';
  }
}

module.exports = { textoDeAdjunto, textoDeDocx, textoDeXml, MAX_TEXTO };
