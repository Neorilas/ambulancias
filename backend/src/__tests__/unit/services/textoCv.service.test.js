'use strict';

/**
 * Tests de services/textoCv.service.js. El DOCX se genera aquí (un ZIP real
 * con zlib, sin dependencias) y se lee con el código de verdad. El PDF usa un
 * pdf.js simulado (unpdf es ESM y Jest no lo carga), como en los tests del
 * lector de facturas.
 */

const mockDoc = { numPages: 5, getPage: jest.fn(), destroy: jest.fn() };
jest.mock('unpdf', () => ({ getDocumentProxy: jest.fn() }));

const zlib = require('zlib');
const { getDocumentProxy } = require('unpdf');
const { textoDeAdjunto, textoDeDocx, textoDeXml } = require('../../../services/textoCv.service');

/** Un ZIP mínimo con estas entradas { nombre: contenido } (método 8, o 0 si `sinComprimir`). */
function zip(entradas, { sinComprimir = false } = {}) {
  const locales = [];
  const centrales = [];
  let offset = 0;
  for (const [nombre, texto] of Object.entries(entradas)) {
    const raw = Buffer.from(texto, 'utf8');
    const datos = sinComprimir ? raw : zlib.deflateRawSync(raw);
    const n = Buffer.from(nombre);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(sinComprimir ? 0 : 8, 8);
    local.writeUInt32LE(datos.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(sinComprimir ? 0 : 8, 10);
    central.writeUInt32LE(datos.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locales.push(local, n, datos);
    centrales.push(central, n);
    offset += 30 + n.length + datos.length;
  }
  const dir = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(Object.keys(entradas).length, 8); fin.writeUInt16LE(Object.keys(entradas).length, 10);
  fin.writeUInt32LE(dir.length, 12); fin.writeUInt32LE(offset, 16);
  return Buffer.concat([...locales, dir, fin]);
}

const parrafo = (t) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const documento = (...ps) => `<?xml version="1.0"?><w:document><w:body>${ps.join('')}</w:body></w:document>`;

describe('textoCv.service: DOCX', () => {
  it('saca el texto de document.xml, un salto por párrafo, con entidades y tabulaciones', () => {
    const docx = zip({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': documento(parrafo('María Peñalara'), parrafo('Tel. 611&amp;222'), '<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t></w:r></w:p>'),
    });
    expect(textoDeDocx(docx)).toBe('María Peñalara\nTel. 611&222\na\tb\nc\n');
  });

  it('las cabeceras van antes que el cuerpo (el nombre suele estar ahí)', () => {
    const docx = zip({
      'word/document.xml': documento(parrafo('Cuerpo')),
      'word/header1.xml': `<w:hdr>${parrafo('Lucía Prueba')}</w:hdr>`,
    });
    expect(textoDeDocx(docx)).toBe('Lucía Prueba\n\nCuerpo\n');
  });

  it('entradas sin comprimir (método 0)', () => {
    expect(textoDeDocx(zip({ 'word/document.xml': documento(parrafo('Hola')) }, { sinComprimir: true }))).toBe('Hola\n');
  });

  it('no confunde <w:tab/>, <w:tbl> ni <w:t> con atributos', () => {
    expect(textoDeXml('<w:tbl><w:tr><w:tc><w:p><w:r><w:t foo="1">x</w:t></w:r></w:p></w:tc></w:tr></w:tbl>')).toBe('x\n');
  });

  it('un ZIP bomba (descomprimido > tope) o un fichero que no es ZIP dan vacío, sin lanzar', () => {
    const bomba = zip({ 'word/document.xml': 'a'.repeat(11 * 1024 * 1024) });
    expect(textoDeDocx(bomba)).toBe('');
    expect(textoDeDocx(Buffer.from('esto no es un zip'))).toBe('');
    expect(textoDeDocx(Buffer.alloc(0))).toBe('');
    const truncado = zip({ 'word/document.xml': documento(parrafo('x')) }).subarray(0, 40);
    expect(textoDeDocx(truncado)).toBe('');
  });
});

/** Un ZIP con UNA entrada local y `n` entradas centrales que apuntan a ella con `nombres(i)`. */
function zipRepetido(contenido, n, nombres) {
  const raw = Buffer.from(contenido, 'utf8');
  const datos = zlib.deflateRawSync(raw);
  const n0 = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(datos.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n0.length, 26);
  const centrales = [];
  for (let i = 0; i < n; i++) {
    const nb = Buffer.from(nombres(i));
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(datos.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nb.length, 28);
    c.writeUInt32LE(0, 42);
    centrales.push(c, nb);
  }
  const dir = Buffer.concat(centrales);
  const offset = 30 + n0.length + datos.length;
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(n, 8); fin.writeUInt16LE(n, 10);
  fin.writeUInt32LE(dir.length, 12); fin.writeUInt32LE(offset, 16);
  return Buffer.concat([local, n0, datos, dir, fin]);
}

describe('textoCv.service: DOCX hostil', () => {
  afterEach(() => jest.restoreAllMocks());

  it('mil entradas que apuntan al mismo bloque de 9 MB: como mucho 1 cuerpo + 3 cabeceras y 10 MB inflados EN TOTAL', () => {
    const espia = jest.spyOn(zlib, 'inflateRawSync');
    const docx = zipRepetido('a'.repeat(9 * 1024 * 1024), 1000, (i) => (i % 2 ? `word/header${i}.xml` : 'word/document.xml'));
    expect(textoDeDocx(docx)).toBe('');
    expect(espia.mock.calls.length).toBeLessThanOrEqual(4);
    const inflado = espia.mock.results.reduce((s, r) => s + (r.type === 'return' ? r.value.length : 0), 0);
    expect(inflado).toBeLessThanOrEqual(10 * 1024 * 1024);
  });

  it('el mismo nombre repetido se lee una sola vez', () => {
    const espia = jest.spyOn(zlib, 'inflateRawSync');
    const docx = zipRepetido(documento(parrafo('Uno')), 50, () => 'word/document.xml');
    expect(textoDeDocx(docx)).toBe('Uno\n');
    expect(espia).toHaveBeenCalledTimes(1);
  });
});

describe('textoCv.service: textoDeAdjunto', () => {
  beforeEach(() => {
    getDocumentProxy.mockReset();
    mockDoc.getPage.mockReset();
    mockDoc.destroy.mockReset();
  });

  it('PDF: lee solo las 3 primeras páginas', async () => {
    mockDoc.getPage.mockImplementation(async (n) => ({
      getTextContent: async () => ({ items: [{ str: `Página ${n}`, transform: [1, 0, 0, 1, 50, 800] }] }),
    }));
    getDocumentProxy.mockResolvedValue(mockDoc);
    expect(await textoDeAdjunto(Buffer.from('%PDF-1.4'), 'pdf')).toBe('Página 1\nPágina 2\nPágina 3');
    expect(mockDoc.getPage).toHaveBeenCalledTimes(3);
  });

  it('PDF escaneado (sin texto) o roto: vacío', async () => {
    mockDoc.getPage.mockResolvedValue({ getTextContent: async () => ({ items: [] }) });
    getDocumentProxy.mockResolvedValue(mockDoc);
    expect(await textoDeAdjunto(Buffer.from('%PDF-1.4'), 'pdf')).toBe('');
    getDocumentProxy.mockRejectedValue(new Error('PDF dañado'));
    expect(await textoDeAdjunto(Buffer.from('%PDF-1.4'), 'pdf')).toBe('');
  });

  it('DOCX: texto limpio y con tope de 50 000 caracteres', async () => {
    const largo = 'x'.repeat(60000);
    const texto = await textoDeAdjunto(zip({ 'word/document.xml': documento(parrafo('Hola'), parrafo(largo)) }), 'docx');
    expect(texto.startsWith('Hola\n')).toBe(true);
    expect(texto.length).toBe(50000);
  });

  it('DOC antiguo, tipo desconocido o entrada que no es un Buffer: vacío', async () => {
    expect(await textoDeAdjunto(Buffer.from('cualquiera'), 'doc')).toBe('');
    expect(await textoDeAdjunto(Buffer.from('x'), 'otro')).toBe('');
    expect(await textoDeAdjunto('texto', 'pdf')).toBe('');
    expect(await textoDeAdjunto(null, 'docx')).toBe('');
  });
});
