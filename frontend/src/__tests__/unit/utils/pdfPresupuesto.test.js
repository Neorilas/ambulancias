import { describe, it, expect, vi, afterEach } from 'vitest';
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { construirPdfPresupuesto, logoComoPng, descargarPdfPresupuesto } from '../../../utils/pdfPresupuesto.js';
import { documentoPresupuesto, emisorDeAjustes, formularioInicial, presupuestoDesdeFormulario } from '../../../utils/presupuestos.js';

// `save` descarga de verdad en el navegador: aquí solo apunta el nombre del fichero
const guardados = vi.hoisted(() => []);
vi.mock('jspdf', async (importarOriginal) => {
  const orig = await importarOriginal();
  class JsPdfSinDescarga extends orig.jsPDF {
    constructor(...a) { super(...a); this.save = (nombre) => { guardados.push(nombre); }; }
  }
  return { ...orig, jsPDF: JsPdfSinDescarga };
});

const AJUSTES = {
  empresa_nombre: 'VAP Servicios Sanitarios S.L.U.', empresa_cif: null, empresa_direccion: null,
  empresa_email: 'info@vapss.net', empresa_telefono: '626 704 054', empresa_web: 'vapss.net',
  pago_medio: 'Transferencia bancaria', pago_banco: 'BBVA', pago_iban: 'ES6801822256390201577900',
  pago_titular: 'VAP', pago_cuando: 'Por adelantado', validez_dias: 7,
  condiciones_defecto: [{ titulo: 'Validez', texto: '{validez_dias} días desde su fecha.' }],
};

function documento({ lineas = 3, cif = 'B12345674', tipo = 'cif', ajustes = AJUSTES } = {}) {
  const f = {
    ...formularioInicial({ ajustes, hoyIso: '2026-12-18' }),
    cliente_tipo_documento: tipo, cliente_documento: tipo === 'dni' ? '12345678Z' : cif, cliente_nombre: 'Cliente de prueba',
    servicio: 'Preventivo', servicio_fecha: '2027-02-13', descripcion: 'Cobertura sanitaria',
    lineas: Array.from({ length: lineas }, (_, i) => ({ concepto: `Concepto ${i + 1}`, detalle: `Detalle largo del concepto ${i + 1}`, unidades: '1', horas: '5', importe: '400' })),
  };
  const p = presupuestoDesdeFormulario(f, { emisor: emisorDeAjustes(ajustes), numero: 311, anio: 2026 });
  return documentoPresupuesto(p, '2026-12-18');
}

function construir(d, logo = null) {
  const textos = [];
  // jsPDF pone `text` como propiedad de la instancia: se envuelve tras el constructor
  class Grabador extends jsPDF {
    constructor(...a) {
      super(...a);
      const original = this.text.bind(this);
      this.text = (t, ...resto) => { textos.push(Array.isArray(t) ? t.join(' ') : String(t)); return original(t, ...resto); };
    }
  }
  const doc = construirPdfPresupuesto(Grabador, autoTable, d, logo);
  return { doc, texto: textos.join('\n') };
}

describe('construirPdfPresupuesto', () => {
  it('tres conceptos: una página con número, total y «Pág. 1 de 1»', () => {
    const { doc, texto } = construir(documento());
    expect(doc.getNumberOfPages()).toBe(1);
    expect(texto).toContain('PR 311/2026');
    expect(texto).toContain('1.200,00');
    expect(texto).toContain('PR 311/2026 · Pág. 1 de 1');
    expect(texto).toContain('Concepto 2');
    expect(texto).toContain('Acepto el presupuesto PR 311/2026');
  });

  it('con muchos conceptos salta de página y numera todas', () => {
    const { doc, texto } = construir(documento({ lineas: 40 }));
    const n = doc.getNumberOfPages();
    expect(n).toBeGreaterThan(1);
    expect(texto).toContain(`Pág. ${n} de ${n}`);
    expect(texto).toContain('Concepto 40');
  });

  it('sin logo sale igual; con logo lo inserta', () => {
    expect(() => construir(documento(), null)).not.toThrow();
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const { doc } = construir(documento(), { dataUrl: png, ratio: 380 / 90 });
    expect(doc.getNumberOfPages()).toBe(1);
  });

  it('el CIF de la empresa solo sale si lo hay', () => {
    expect(construir(documento()).texto).not.toMatch(/CIF B99999990/);
    const con = documento({ ajustes: { ...AJUSTES, empresa_cif: 'B99999990' } });
    expect(construir(con).texto).toContain('CIF B99999990');
  });

  it('un cliente persona dice DNI', () => {
    expect(construir(documento({ tipo: 'dni' })).texto).toContain('DNI 12345678Z');
  });

  it('sin descripción ni resumen ni pago también se construye', () => {
    const d = { ...documento(), descripcion: null, resumen: null, pago: null, condiciones: [] };
    expect(construir(d).doc.getNumberOfPages()).toBe(1);
  });
});

describe('logoComoPng', () => {
  const Original = global.Image;
  afterEach(() => { global.Image = Original; vi.restoreAllMocks(); });

  it('dibuja el SVG en un canvas y devuelve el PNG', async () => {
    global.Image = class { set src(_v) { setTimeout(() => this.onload()); } };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAA');
    const r = await logoComoPng('/x.svg');
    expect(r.dataUrl).toBe('data:image/png;base64,AAA');
    expect(r.ratio).toBeCloseTo(380 / 90);
  });

  it('sin contexto de canvas o si la imagen falla, null', async () => {
    global.Image = class { set src(_v) { setTimeout(() => this.onload()); } };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(await logoComoPng('/x.svg')).toBeNull();
    global.Image = class { set src(_v) { setTimeout(() => this.onerror()); } };
    expect(await logoComoPng('/x.svg')).toBeNull();
  });
});

describe('descargarPdfPresupuesto', () => {
  it('genera y descarga con el nombre del presupuesto', async () => {
    global.Image = class { set src(_v) { setTimeout(() => this.onerror()); } };
    const f = formularioInicial({ ajustes: AJUSTES, hoyIso: '2026-12-18' });
    f.cliente_nombre = 'Ana'; f.cliente_documento = '12345678Z'; f.cliente_tipo_documento = 'dni';
    f.lineas = [{ concepto: 'A', detalle: '', unidades: '1', horas: '', importe: '10' }];
    const p = presupuestoDesdeFormulario(f, { emisor: emisorDeAjustes(AJUSTES), numero: 5, anio: 2026 });
    await descargarPdfPresupuesto(p, '2026-12-18');
    expect(guardados).toEqual(['Presupuesto_PR_5-2026_Ana.pdf']);
  });
});
