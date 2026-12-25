/**
 * utils/pdfPresupuesto.js
 * El PDF del presupuesto (v69, MAPA_CODIGO.md §2.17), con jsPDF +
 * jspdf-autotable en el navegador y la misma estructura que
 * `pdfInformeTecnico.js`: jsPDF y autoTable se INYECTAN (los tests usan uno
 * falso) y solo `descargarPdfPresupuesto` los importa con `import()`, para que
 * el chunk `pdf-*` quede fuera del precache de la PWA.
 *
 * Pinta `documentoPresupuesto()` (utils/presupuestos.js), el mismo objeto que
 * la vista previa: así no pueden diferir. Copia la maqueta aprobada
 * (docs/planes/presupuestos/presupuesto-maqueta.html): A4 vertical, 14 mm de
 * margen, Helvetica y la paleta de la marca. Sin CIF o dirección de la
 * empresa esas líneas no salen (ya lo decide `documentoPresupuesto`).
 *
 * WinAnsi: un emoji en un texto sale roto. Se acepta (mapa §2.17).
 */

import { documentoPresupuesto, nombreFicheroPdf } from './presupuestos.js';

const AZUL = [30, 42, 74];       // #1E2A4A
const ROJO = [220, 38, 38];      // #DC2626
const GRIS = [107, 114, 128];    // #6B7280
const LINEA = [217, 222, 231];   // #D9DEE7
const FONDO = [244, 246, 250];   // #F4F6FA
const FILA_PAR = [250, 251, 253]; // #FAFBFD
const TEXTO = [31, 41, 55];      // #1F2937
const CAMPO = [156, 163, 175];   // #9CA3AF

const MARGEN = 14;
const ANCHO_PAGINA = 210;
const ALTO_PAGINA = 297;
const ANCHO = ANCHO_PAGINA - 2 * MARGEN; // 182
const LIMITE_Y = ALTO_PAGINA - 16;       // el pie ocupa lo de abajo
const ALTO_LOGO = 20;                    // mm; acaba antes de la raya de 34,5

const ALTO_SELLO = 24;                   // mm; sellos de calidad, en la cabecera (con menos no se leen)
const INICIO_TITULO = 131;               // mm; donde empieza el bloque de «PRESUPUESTO»

const pt = (doc, puntos, factor = 1.15) => (puntos / doc.internal.scaleFactor) * factor;

/** Una línea de texto en la fuente y color dados (no deja el estado cambiado a medias). */
function poner(doc, texto, x, y, { fuente = 'helvetica', estilo = 'normal', tamano = 9, color = TEXTO, align, baseline = 'top' } = {}) {
  doc.setFont(fuente, estilo);
  doc.setFontSize(tamano);
  doc.setTextColor(...color);
  doc.text(Array.isArray(texto) ? texto : String(texto), x, y, { align, baseline });
}

/** Líneas ya partidas al ancho, con la fuente puesta (el ancho depende de ella). */
function partir(doc, texto, ancho, { estilo = 'normal', tamano = 9 } = {}) {
  doc.setFont('helvetica', estilo);
  doc.setFontSize(tamano);
  return doc.splitTextToSize(String(texto), ancho);
}

/** Nueva página si `alto` no cabe; devuelve la y donde seguir. */
function asegurar(doc, y, alto) {
  if (y + alto <= LIMITE_Y) return y;
  doc.addPage();
  return MARGEN;
}

// ── Sellos de calidad ───────────────────────────────────────────────────────

/** Los sellos, centrados en el hueco de la cabecera entre el logo y el título. */
function pintarSellos(doc, sellos, desde) {
  const gap = 6;
  const total = sellos.reduce((s, l) => s + ALTO_SELLO * l.ratio, 0) + gap * (sellos.length - 1);
  let x = (desde + INICIO_TITULO - total) / 2;
  for (const s of sellos) {
    doc.addImage(s.dataUrl, 'JPEG', x, 8.5, ALTO_SELLO * s.ratio, ALTO_SELLO);
    x += ALTO_SELLO * s.ratio + gap;
  }
}

// ── Cabecera ────────────────────────────────────────────────────────────────

function cabecera(doc, d, logo, sellos) {
  if (logo?.dataUrl) {
    doc.addImage(logo.dataUrl, 'JPEG', MARGEN, 10, ALTO_LOGO * logo.ratio, ALTO_LOGO);
  }
  if (sellos.length) pintarSellos(doc, sellos, MARGEN + (logo?.dataUrl ? ALTO_LOGO * logo.ratio : 0));
  const derecha = ANCHO_PAGINA - MARGEN;
  // jsPDF no cuenta el espacio entre letras al alinear a la derecha: se le resta a mano
  const espacio = 1.1;
  doc.setCharSpace(espacio);
  poner(doc, 'PRESUPUESTO', derecha - espacio * ('PRESUPUESTO'.length - 1), 9, { estilo: 'bold', tamano: 20, color: AZUL, align: 'right' });
  doc.setCharSpace(0);
  const filas = [['Número', d.numero, TEXTO], ['Fecha', d.fecha, TEXTO], ['Válido hasta', d.validoHasta, ROJO]];
  let y = 19;
  for (const [etiqueta, valor, color] of filas) {
    poner(doc, etiqueta, derecha - 36, y, { tamano: 9, color: GRIS, align: 'right' });
    poner(doc, valor, derecha, y, { estilo: 'bold', tamano: 9, color, align: 'right' });
    y += 4.4;
  }
  doc.setDrawColor(...AZUL);
  doc.setLineWidth(0.9);
  doc.line(MARGEN, 34.5, derecha, 34.5);
  return 38.5;
}

// ── Emisor y cliente ────────────────────────────────────────────────────────

const PAD_X = 3.5;
const PAD_Y = 2.5;

function medirParte(doc, titulo, parte, ancho) {
  const interior = ancho - 2 * PAD_X;
  const nombre = partir(doc, parte.nombre, interior, { estilo: 'bold', tamano: 10.5 });
  const lineas = parte.lineas.map(l => partir(doc, l, interior));
  const alto = PAD_Y + 3.4 + nombre.length * pt(doc, 10.5) + lineas.reduce((s, l) => s + l.length * pt(doc, 9), 0) + PAD_Y;
  return { titulo, nombre, lineas, alto };
}

function pintarParte(doc, m, x, y, ancho, alto) {
  doc.setDrawColor(...LINEA);
  doc.setLineWidth(0.25);
  doc.roundedRect(x, y, ancho, alto, 2, 2, 'S');
  let yy = y + PAD_Y;
  poner(doc, m.titulo.toUpperCase(), x + PAD_X, yy, { estilo: 'bold', tamano: 7.5, color: GRIS });
  yy += 3.4;
  poner(doc, m.nombre, x + PAD_X, yy, { estilo: 'bold', tamano: 10.5, color: AZUL });
  yy += m.nombre.length * pt(doc, 10.5);
  for (const l of m.lineas) {
    poner(doc, l, x + PAD_X, yy, { tamano: 9 });
    yy += l.length * pt(doc, 9);
  }
}

function partes(doc, d, y) {
  const gap = 4;
  const ancho = (ANCHO - gap) / 2;
  const a = medirParte(doc, 'Emisor', d.emisor, ancho);
  const b = medirParte(doc, 'Cliente', d.cliente, ancho);
  const alto = Math.max(a.alto, b.alto);
  y = asegurar(doc, y, alto);
  pintarParte(doc, a, MARGEN, y, ancho, alto);
  pintarParte(doc, b, MARGEN + ancho + gap, y, ancho, alto);
  return y + alto + 3.5;
}

// ── Resumen del servicio ────────────────────────────────────────────────────

const PESO_RESUMEN = { Servicio: 2.2, Lugar: 1.6, Fecha: 1, Horario: 1 };

function resumen(doc, items, y) {
  const total = items.reduce((s, i) => s + (PESO_RESUMEN[i.etiqueta] || 1), 0);
  const columnas = items.map(i => {
    const ancho = (ANCHO * (PESO_RESUMEN[i.etiqueta] || 1)) / total;
    return { ...i, ancho, lineas: partir(doc, i.valor, ancho - 2 * PAD_X, { estilo: 'bold', tamano: 10 }) };
  });
  const alto = 2 + 3.4 + Math.max(...columnas.map(c => c.lineas.length)) * pt(doc, 10) + 2;
  y = asegurar(doc, y, alto);
  doc.setFillColor(...FONDO);
  doc.roundedRect(MARGEN, y, ANCHO, alto, 2, 2, 'F');
  let x = MARGEN;
  columnas.forEach((c, i) => {
    if (i > 0) {
      doc.setDrawColor(...LINEA);
      doc.setLineWidth(0.25);
      doc.line(x, y, x, y + alto);
    }
    poner(doc, c.etiqueta.toUpperCase(), x + PAD_X, y + 2, { estilo: 'bold', tamano: 7.5, color: GRIS });
    poner(doc, c.lineas, x + PAD_X, y + 2 + 3.4, { estilo: 'bold', tamano: 10, color: AZUL });
    x += c.ancho;
  });
  return y + alto;
}

// ── Títulos de sección y descripción ────────────────────────────────────────

function titulo(doc, texto, x, y, ancho) {
  poner(doc, texto.toUpperCase(), x, y, { estilo: 'bold', tamano: 8, color: AZUL });
  doc.setDrawColor(...LINEA);
  doc.setLineWidth(0.25);
  doc.line(x, y + 4, x + ancho, y + 4);
  return y + 6;
}

function descripcion(doc, texto, y) {
  y = asegurar(doc, y, 18);
  y = titulo(doc, 'Descripción del servicio', MARGEN, y, ANCHO);
  const lineas = partir(doc, texto, ANCHO, { tamano: 9 });
  for (const l of lineas) {
    y = asegurar(doc, y, 4);
    poner(doc, l, MARGEN, y, { tamano: 9 });
    y += 4;
  }
  return y + 1.5;
}

// ── Tabla de conceptos ──────────────────────────────────────────────────────

function tabla(doc, autoTable, lineas, y) {
  // El concepto va en negrita y el detalle debajo: se parte aquí con cada
  // fuente (el ancho depende de ella) y se pinta en didDrawCell
  const interior = ANCHO - 14 - 14 - 28 - 6;
  const partidas = lineas.map(l => ({
    concepto: partir(doc, l.concepto, interior, { estilo: 'bold', tamano: 9 }),
    detalle: l.detalle ? partir(doc, l.detalle, interior, { tamano: 9 }) : [],
  }));
  const alto = pt(doc, 9);

  autoTable(doc, {
    startY: y,
    margin: { left: MARGEN, right: MARGEN, bottom: ALTO_PAGINA - LIMITE_Y },
    theme: 'plain',
    rowPageBreak: 'avoid',
    head: [['Concepto', 'Uds.', 'Horas', 'Importe']],
    body: lineas.map((l, i) => [
      [...partidas[i].concepto, ...partidas[i].detalle].join('\n'), l.unidades, l.horas, l.importe,
    ]),
    styles: { font: 'helvetica', fontSize: 9, textColor: TEXTO, cellPadding: { top: 1.5, bottom: 1.5, left: 3, right: 3 },
      lineColor: LINEA, lineWidth: { bottom: 0.25 }, valign: 'top' },
    headStyles: { fillColor: AZUL, textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold', lineWidth: 0, cellPadding: { top: 2, bottom: 2, left: 3, right: 3 } },
    alternateRowStyles: { fillColor: FILA_PAR },
    columnStyles: {
      1: { cellWidth: 14, halign: 'right' },
      2: { cellWidth: 14, halign: 'right' },
      3: { cellWidth: 28, halign: 'right' },
    },
    didParseCell: (data) => {
      if (data.section === 'head' && data.column.index > 0) data.cell.styles.halign = 'right';
    },
    willDrawCell: (data) => {
      // El texto del concepto lo pinta didDrawCell, con negrita y gris
      if (data.section === 'body' && data.column.index === 0) data.cell.text = [];
    },
    didDrawCell: (data) => {
      if (data.section !== 'body' || data.column.index !== 0) return;
      const p = partidas[data.row.index];
      if (!p) return;
      let yy = data.cell.y + 1.5;
      const x = data.cell.x + 3;
      for (const l of p.concepto) {
        poner(doc, l, x, yy, { estilo: 'bold', tamano: 9, color: AZUL });
        yy += alto;
      }
      for (const l of p.detalle) {
        poner(doc, l, x, yy, { tamano: 8.5, color: GRIS });
        yy += alto;
      }
    },
  });
  return doc.lastAutoTable.finalY;
}

// ── Totales ─────────────────────────────────────────────────────────────────

function totales(doc, t, y) {
  const ancho = 72;
  const x = ANCHO_PAGINA - MARGEN - ancho;
  y = asegurar(doc, y + 2, 21);
  for (const [etiqueta, valor] of [['Base imponible', t.base], [t.ivaEtiqueta, t.iva]]) {
    poner(doc, etiqueta, x + 3, y + 1, { tamano: 9 });
    poner(doc, valor, x + ancho - 3, y + 1, { tamano: 9, align: 'right' });
    y += 5.4;
  }
  doc.setFillColor(...AZUL);
  doc.rect(x, y, ancho, 8, 'F');
  poner(doc, 'TOTAL', x + 3, y + 2.2, { estilo: 'bold', tamano: 11.5, color: [255, 255, 255] });
  poner(doc, t.total, x + ancho - 3, y + 2.2, { estilo: 'bold', tamano: 11.5, color: [255, 255, 255], align: 'right' });
  return y + 8;
}

// ── Forma de pago y condiciones ─────────────────────────────────────────────

function pagoYCondiciones(doc, d, y) {
  const gap = 6;
  const colPago = (ANCHO - gap) / 2.45;
  const colCond = ANCHO - gap - colPago;
  const xCond = MARGEN + colPago + gap;

  // Pago: etiqueta y valor en dos columnas
  const anchoEtq = 15;
  const filasPago = (d.pago || []).map(f => ({
    ...f,
    lineas: partir(doc, f.valor, colPago - anchoEtq - 3, { estilo: 'bold', tamano: f.mono ? 8.5 : 9 }),
  }));
  const altoPago = filasPago.reduce((s, f) => s + f.lineas.length * 3.9 + 1, 0);

  // Condiciones: «n. Título: texto». El título va en negrita y el texto sigue en
  // su línea: se deja hueco con espacios del ancho del título al partir
  const condiciones = d.condiciones.map((c, i) => {
    const marca = c.titulo ? `${c.titulo}: ` : '';
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    const anchoMarca = marca ? doc.getTextWidth(marca) : 0;
    doc.setFont('helvetica', 'normal');
    const hueco = marca ? Math.ceil(anchoMarca / Math.max(doc.getTextWidth(' '), 0.1)) : 0;
    const lineas = partir(doc, `${' '.repeat(hueco)}${c.texto}`, colCond - 5);
    return { n: `${i + 1}.`, marca, lineas };
  });
  const altoCond = condiciones.reduce((s, c) => s + c.lineas.length * 3.9 + 0.6, 0);

  const alto = 6 + Math.max(d.pago ? altoPago : 0, altoCond);
  y = asegurar(doc, y + 3, alto);

  if (d.pago) {
    let yy = titulo(doc, 'Forma de pago', MARGEN, y, colPago);
    for (const f of filasPago) {
      poner(doc, f.etiqueta, MARGEN, yy, { tamano: 9, color: GRIS });
      poner(doc, f.lineas, MARGEN + anchoEtq, yy, {
        fuente: f.mono ? 'courier' : 'helvetica', estilo: f.mono ? 'normal' : 'bold', tamano: f.mono ? 8.5 : 9,
      });
      yy += f.lineas.length * 3.9 + 1;
    }
  }
  if (condiciones.length) {
    let yy = titulo(doc, 'Condiciones', xCond, y, colCond);
    for (const c of condiciones) {
      poner(doc, c.n, xCond, yy, { tamano: 9 });
      poner(doc, c.lineas, xCond + 5, yy, { tamano: 9 });
      if (c.marca) poner(doc, c.marca, xCond + 5, yy, { estilo: 'bold', tamano: 9, color: AZUL });
      yy += c.lineas.length * 3.9 + 0.6;
    }
  }
  return y + alto;
}

// ── Aceptación ──────────────────────────────────────────────────────────────

function aceptacion(doc, texto, y, altoDatos) {
  const alto = 39;
  // Sin partirse entre páginas, y con la protección de datos en la misma hoja (nunca sola en otra)
  y = asegurar(doc, y + 4, alto + altoDatos);
  doc.setDrawColor(...AZUL);
  doc.setLineWidth(0.5);
  doc.setLineDashPattern([2, 1.5], 0);
  doc.roundedRect(MARGEN, y, ANCHO, alto, 2, 2, 'S');
  doc.setLineDashPattern([], 0);

  const x0 = MARGEN + 4;
  const interior = ANCHO - 8;
  poner(doc, 'ACEPTACIÓN DEL CLIENTE', x0, y + 3, { estilo: 'bold', tamano: 7.5, color: GRIS });
  poner(doc, texto, x0, y + 7.4, { tamano: 8.5 });

  const gap = 6;
  const col = (interior - 2 * gap) / 3;
  const campos = [
    ['Nombre y apellidos', x0, y + 12, col, 7.5],
    ['Cargo', x0 + col + gap, y + 12, col, 7.5],
    ['Fecha', x0 + 2 * (col + gap), y + 12, col, 7.5],
    ['Firma', x0, y + 22.5, 2 * col + gap, 13],
    ['Sello', x0 + 2 * (col + gap), y + 22.5, col, 13],
  ];
  doc.setDrawColor(...CAMPO);
  doc.setLineWidth(0.25);
  for (const [etiqueta, x, yy, ancho, altoCampo] of campos) {
    poner(doc, etiqueta, x, yy + 0.5, { tamano: 7.5, color: GRIS });
    doc.line(x, yy + altoCampo, x + ancho, yy + altoCampo);
  }
  return y + alto;
}

// ── Protección de datos ─────────────────────────────────────────────────────

const LETRA_DATOS = 7;
const INTERLINEA_DATOS = 2.9;

function medirDatos(doc, texto) {
  if (!texto) return { lineas: [], alto: 0 };
  const lineas = partir(doc, texto, ANCHO - 2, { tamano: LETRA_DATOS });
  return { lineas, alto: 3 + (lineas.length + 1) * INTERLINEA_DATOS };
}

function proteccionDatos(doc, lineas, y) {
  y += 3;
  poner(doc, 'PROTECCIÓN DE DATOS', MARGEN, y, { estilo: 'bold', tamano: LETRA_DATOS, color: GRIS });
  for (const l of lineas) {
    y += INTERLINEA_DATOS;
    poner(doc, l, MARGEN, y, { tamano: LETRA_DATOS, color: GRIS });
  }
}

// ── Pie en todas las páginas ────────────────────────────────────────────────

function pies(doc, d) {
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setDrawColor(...LINEA);
    doc.setLineWidth(0.25);
    doc.line(MARGEN, ALTO_PAGINA - 12, ANCHO_PAGINA - MARGEN, ALTO_PAGINA - 12);
    poner(doc, d.pie, MARGEN, ALTO_PAGINA - 10, { tamano: 7.5, color: GRIS });
    poner(doc, `${d.numero} · Pág. ${i} de ${n}`, ANCHO_PAGINA - MARGEN, ALTO_PAGINA - 10, { tamano: 7.5, color: GRIS, align: 'right' });
  }
}

/**
 * Construye el PDF. `d` es `documentoPresupuesto(p)`; `logo` es
 * `{ dataUrl, ratio }` (JPEG, de `logoParaPdf`) o null: sin logo el PDF sale igual, sin él.
 * `sellos`, los de `d.sellos` ya cargados del mismo modo; el que falle no sale.
 */
export function construirPdfPresupuesto(JsPDF, autoTable, d, logo = null, sellos = []) {
  const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = cabecera(doc, d, logo, sellos.filter(s => s?.dataUrl));
  y = partes(doc, d, y);
  if (d.resumen) y = resumen(doc, d.resumen, y);
  if (d.descripcion) y = descripcion(doc, d.descripcion, y + 1);
  y = tabla(doc, autoTable, d.lineas, y + (d.descripcion ? 0 : 4));
  y = totales(doc, d.totales, y);
  y = pagoYCondiciones(doc, d, y);
  const datos = medirDatos(doc, d.proteccionDatos);
  y = aceptacion(doc, d.aceptacion, y, datos.alto);
  if (datos.lineas.length) proteccionDatos(doc, datos.lineas, y);
  pies(doc, d);
  return doc;
}

/**
 * El logo del presupuesto (`d.logo`, de `LOGOS_PRESUPUESTO`) o un sello (`d.sellos`) como JPEG en data URL:
 * se carga como imagen y se pasa por un canvas a su tamaño natural. Si algo falla
 * (sin red, sin canvas), null: el PDF sale sin logo.
 */
export async function logoParaPdf(logo) {
  if (!logo?.fichero) return null;
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('logo'));
      img.src = `${import.meta.env.BASE_URL}${logo.fichero}`;
    });
    const ancho = img.naturalWidth || Math.round(200 * logo.ratio);
    const alto = img.naturalHeight || 200;
    const canvas = document.createElement('canvas');
    canvas.width = ancho;
    canvas.height = alto;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, ancho, alto);
    ctx.drawImage(img, 0, 0, ancho, alto);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.92), ratio: ancho / alto };
  } catch {
    return null;
  }
}

/** Genera el PDF de un presupuesto (el de la API o el de `presupuestoDesdeFormulario`) y lo descarga. */
export async function descargarPdfPresupuesto(p, hoyIso) {
  const d = documentoPresupuesto(p, hoyIso);
  const [{ jsPDF }, { autoTable }, logo, sellos] = await Promise.all([
    import('jspdf'), import('jspdf-autotable'), logoParaPdf(d.logo),
    Promise.all(d.sellos.map(logoParaPdf)),
  ]);
  construirPdfPresupuesto(jsPDF, autoTable, d, logo, sellos).save(nombreFicheroPdf(p));
}
