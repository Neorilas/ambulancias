import { describe, it, expect, vi, afterEach } from 'vitest';
import { jsPDF } from 'jspdf';
import { autoTable } from 'jspdf-autotable';
import { construirPdfPresupuesto, logoParaPdf, descargarPdfPresupuesto } from '../../../utils/pdfPresupuesto.js';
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

function construir(d, logo = null, sellos = []) {
  const textos = [];
  // jsPDF pone `text` como propiedad de la instancia: se envuelve tras el constructor
  class Grabador extends jsPDF {
    constructor(...a) {
      super(...a);
      const original = this.text.bind(this);
      this.text = (t, ...resto) => { textos.push(Array.isArray(t) ? t.join(' ') : String(t)); return original(t, ...resto); };
    }
  }
  const doc = construirPdfPresupuesto(Grabador, autoTable, d, logo, sellos);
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
    const jpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDlKKKK6DM//9k=';
    const { doc } = construir(documento(), { dataUrl: jpg, ratio: 389 / 200 });
    expect(doc.getNumberOfPages()).toBe(1);
  });

  describe('sellos de calidad', () => {
    const DOS = [{ dataUrl: 'iso', ratio: 400 / 312 }, { dataUrl: 'une', ratio: 400 / 312 }];
    // Anota en qué página y dónde cae cada imagen
    function conSellos(lineas, sellos = DOS, logo = null) {
      const puestos = [];
      class Grabador extends jsPDF {
        constructor(...a) {
          super(...a);
          this.addImage = (dataUrl, _f, x, y, w, h) => { puestos.push({ dataUrl, x, y, w, h, pagina: this.getCurrentPageInfo().pageNumber }); };
        }
      }
      construirPdfPresupuesto(Grabador, autoTable, documento({ lineas }), logo, sellos);
      return { puestos };
    }

    it('van en la cabecera de la primera página, entre el logo y el título, con los dos logos', () => {
      for (const ratio of [329 / 200, 389 / 200]) {
        const [logo, iso, une, ...resto] = conSellos(40, DOS, { dataUrl: 'logo', ratio }).puestos;
        expect(resto).toEqual([]); // solo una vez, aunque haya más páginas
        expect([iso.dataUrl, une.dataUrl, iso.pagina, une.pagina]).toEqual(['iso', 'une', 1, 1]);
        expect(iso.x).toBeGreaterThan(logo.x + logo.w);
        expect(une.x).toBeGreaterThan(iso.x + iso.w);
        expect(une.x + une.w).toBeLessThan(131);     // donde empieza «PRESUPUESTO»
        expect(iso.y + iso.h).toBeLessThan(34.5);    // la raya de la cabecera
      }
    });

    it('el sello que no se pudo cargar no sale', () => {
      expect(conSellos(3, [null, DOS[1]]).puestos.map(p => p.dataUrl)).toEqual(['une']);
      expect(conSellos(3, [null, null]).puestos).toEqual([]);
    });
  });

  it('la protección de datos va detrás de la aceptación, en su misma página y sin pisar el pie', () => {
    for (let n = 1; n <= 30; n++) {
      const puestos = [];
      class Grabador extends jsPDF {
        constructor(...a) {
          super(...a);
          const original = this.text.bind(this);
          this.text = (t, x, y, ...r) => { puestos.push({ t: String(t), y, pagina: this.getCurrentPageInfo().pageNumber }); return original(t, x, y, ...r); };
        }
      }
      construirPdfPresupuesto(Grabador, autoTable, documento({ lineas: n }), null);
      const acepta = puestos.find(p => p.t === 'ACEPTACIÓN DEL CLIENTE');
      const titulo = puestos.find(p => p.t === 'PROTECCIÓN DE DATOS');
      const fin = puestos.find(p => p.t.includes('Getafe (Madrid)'));
      expect([titulo.pagina, fin.pagina]).toEqual([acepta.pagina, acepta.pagina]);
      expect(titulo.y).toBeGreaterThan(acepta.y + 35);
      expect(fin.y).toBeLessThan(282);
    }
  });

  it('el título acaba en el margen derecho, contando el espacio entre letras', () => {
    let fin = 0;
    class Grabador extends jsPDF {
      constructor(...a) {
        super(...a);
        const original = this.text.bind(this);
        this.text = (t, x, ...r) => { if (t === 'PRESUPUESTO') fin = x + 10 * this.getCharSpace(); return original(t, x, ...r); };
      }
    }
    construirPdfPresupuesto(Grabador, autoTable, documento(), null);
    expect(fin).toBeCloseTo(196);
  });

  it('sin texto de protección de datos no sale el apartado', () => {
    expect(construir({ ...documento(), proteccionDatos: null }).texto).not.toContain('PROTECCIÓN DE DATOS');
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

describe('logoParaPdf', () => {
  const Original = global.Image;
  afterEach(() => { global.Image = Original; vi.restoreAllMocks(); });
  const VIANA = { clave: 'viana', fichero: 'logos/logo-viana.jpg', ratio: 389 / 200 };

  it('carga el JPEG del logo elegido y lo devuelve con su proporción natural', async () => {
    const pedidas = [];
    global.Image = class {
      naturalWidth = 389; naturalHeight = 200;
      set src(v) { pedidas.push(v); setTimeout(() => this.onload()); }
    };
    const ctx = { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    const aDataUrl = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AAA');
    const r = await logoParaPdf(VIANA);
    expect(pedidas[0]).toMatch(/logos\/logo-viana\.jpg$/);
    expect(aDataUrl).toHaveBeenCalledWith('image/jpeg', 0.92);
    expect(r.dataUrl).toBe('data:image/jpeg;base64,AAA');
    expect(r.ratio).toBeCloseTo(389 / 200);
    expect(ctx.fillRect).toHaveBeenCalled(); // fondo blanco: el JPEG no tiene transparencia
  });

  it('sin tamaño natural usa la proporción del logo', async () => {
    global.Image = class { set src(_v) { setTimeout(() => this.onload()); } };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), fillRect: vi.fn() });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AAA');
    expect((await logoParaPdf(VIANA)).ratio).toBeCloseTo(389 / 200, 2);
  });

  it('sin logo, sin contexto de canvas o si la imagen falla, null', async () => {
    expect(await logoParaPdf(null)).toBeNull();
    global.Image = class { set src(_v) { setTimeout(() => this.onload()); } };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(await logoParaPdf(VIANA)).toBeNull();
    global.Image = class { set src(_v) { setTimeout(() => this.onerror()); } };
    expect(await logoParaPdf(VIANA)).toBeNull();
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
