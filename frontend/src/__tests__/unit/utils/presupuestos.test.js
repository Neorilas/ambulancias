import { describe, it, expect } from 'vitest';
import {
  aCentimos, totalesPresupuesto, numeroPresupuesto, sumarDiasIso, aniosContadorEditables, normalizarDocumento,
  errorDocumento, etiquetaDocumento, leerImporte, fmtEuros, fmtFechaIso, estadoEfectivo, nombreFicheroPdf,
  avisoNumeracion, faltanDatosEmpresa, lineaVacia, formularioInicial, payloadPresupuesto, totalesFormulario,
  validarPresupuesto, presupuestoDesdeFormulario, documentoPresupuesto, emisorDeAjustes, fmtIban,
  leerHorarioTexto, trabajoDesdePresupuesto, claveLogo, logoPresupuesto, textoProteccionDatos, LOGOS_PRESUPUESTO,
} from '../../../utils/presupuestos.js';

const AJUSTES = {
  empresa_nombre: 'VAP Servicios Sanitarios S.L.U.', empresa_cif: null, empresa_direccion: null,
  empresa_email: 'info@vapss.net', empresa_telefono: '626 704 054', empresa_web: 'vapss.net',
  pago_medio: 'Transferencia bancaria', pago_banco: 'BBVA', pago_iban: 'ES6801822256390201577900',
  pago_titular: 'VAP Servicios Sanitarios S.L.U.', pago_cuando: 'Por adelantado, en un único pago', validez_dias: 7,
  condiciones_defecto: [
    { titulo: 'Validez', texto: '{validez_dias} días desde su fecha para reservar el servicio.' },
    { titulo: 'Aceptación', texto: 'devuélvanos este presupuesto firmado y sellado.' },
  ],
};

/** El formulario de la maqueta aprobada (PR 311/2026). */
function formMaqueta(extra = {}) {
  return {
    ...formularioInicial({ ajustes: AJUSTES, hoyIso: '2026-12-18' }),
    cliente_tipo_documento: 'cif', cliente_documento: 'gb 123-456-789', cliente_documento_extranjero: true,
    cliente_nombre: 'Corotana Commercial Ltd', cliente_cargo: 'Resp. de Operaciones', cliente_email: 'reba@lantern.com',
    cliente_telefono: '+44 7838 641771', cliente_web: 'lanternfestivalglobal.com',
    servicio: 'Preventivo', lugar: 'Oasiz Madrid', servicio_fecha: '2027-02-13', servicio_horario: '16:30 – 21:30',
    descripcion: 'Cobertura sanitaria',
    lineas: [
      { concepto: 'Ambulancia UVI móvil como SVB', detalle: 'Dotación: 2 TES', unidades: '1', horas: '5', importe: '400,00' },
      { concepto: 'Vehículo de coordinación', detalle: '', unidades: '3', horas: '5', importe: '300' },
      { concepto: 'Equipo de medios acuáticos', detalle: '', unidades: '2', horas: '5', importe: '300' },
    ],
    ...extra,
  };
}

describe('espejo del backend', () => {
  it('importes, número y fechas', () => {
    expect(aCentimos('12.50')).toBe(1250);
    expect(() => aCentimos('x')).toThrow();
    expect(totalesPresupuesto([{ importe: 1000 }], 21)).toEqual({ base: 100000, cuota: 21000, total: 121000 });
    expect(totalesPresupuesto([{ importe: 10 }], null).cuota).toBe(0);
    expect(numeroPresupuesto(311, 2026)).toBe('PR 311/2026');
    expect(sumarDiasIso('2026-12-18', 7)).toBe('2026-12-25');
    expect(aniosContadorEditables('2026-12-20')).toEqual([2026, 2027]);
  });

  it('documentos: DNI, NIE, CIF y extranjero', () => {
    expect(normalizarDocumento(' 12.345.678-z ')).toBe('12345678Z');
    expect(errorDocumento('dni', '12345678Z', false)).toBeNull();
    expect(errorDocumento('dni', '12345678A', false)).toMatch(/letra del DNI/);
    expect(errorDocumento('dni', 'X1234567L', false)).toBeNull();
    expect(errorDocumento('dni', '12', false)).toMatch(/Formato/);
    expect(errorDocumento('cif', 'B12345674', false)).toBeNull();
    expect(errorDocumento('cif', 'A58818501', false)).toBeNull();
    expect(errorDocumento('cif', 'B12345678', false)).toMatch(/CIF no es válido/);
    expect(errorDocumento('cif', 'P1234567D', false)).toBeNull();
    expect(errorDocumento('cif', 'GB123456789', true)).toBeNull();
    expect(errorDocumento('cif', 'GB123456789', false)).toContain('Documento de otro país');
    expect(errorDocumento('cif', '', true)).toBe('Documento no válido');
    expect(errorDocumento('cif', '', false)).toBe('Documento no válido');
    expect(etiquetaDocumento('cif', 'B1')).toBe('CIF');
    expect(etiquetaDocumento('dni', '12345678Z')).toBe('DNI');
    expect(etiquetaDocumento('dni', 'x1234567l')).toBe('NIE');
  });
});

describe('importes en pantalla', () => {
  it('leerImporte entiende «1.000,50», «1000,5» y «1000.50»', () => {
    expect(leerImporte('1.000,50')).toBe(1000.5);
    expect(leerImporte('1000,5')).toBe(1000.5);
    expect(leerImporte('1000.50')).toBe(1000.5);
    expect(leerImporte('1.000')).toBe(1000);
    expect(leerImporte('1.234.567,89')).toBe(1234567.89);
    expect(leerImporte(' 12 € ')).toBe(12);
    expect(leerImporte('-50,25')).toBe(-50.25);
    expect(leerImporte(7)).toBe(7);
  });

  it('lo que no se entiende es NaN', () => {
    for (const v of ['', '   ', 'abc', '1,2,3', '12a', null, undefined, NaN, Infinity]) expect(leerImporte(v)).toBeNaN();
  });

  it('fmtEuros fuerza el punto de millar y usa un espacio normal', () => {
    expect(fmtEuros(1000)).toBe('1.000,00 €');
    expect(fmtEuros('400.00')).toBe('400,00 €');
    expect(fmtEuros(1234567.5)).toBe('1.234.567,50 €');
    expect(fmtEuros(-50.25)).toBe('-50,25 €');
    expect(fmtEuros('x')).toBe('0,00 €');
    expect(fmtEuros(1000)).not.toContain('\u00a0');
  });

  it('fmtFechaIso no pasa por Date', () => {
    expect(fmtFechaIso('2026-12-18')).toBe('18/12/2026');
    expect(fmtFechaIso('2026-12-18T00:00:00.000Z')).toBe('18/12/2026');
    expect(fmtFechaIso(null)).toBe('');
    expect(fmtFechaIso('nada')).toBe('');
  });

  it('fmtIban agrupa de 4 en 4', () => {
    expect(fmtIban('es6801822256390201577900')).toBe('ES68 0182 2256 3902 0157 7900');
    expect(fmtIban(null)).toBe('');
  });
});

describe('estado, nombre del PDF y avisos', () => {
  it('«caducado» se calcula: enviado con la validez pasada', () => {
    expect(estadoEfectivo({ estado: 'enviado', valido_hasta: '2026-12-10' }, '2026-12-20')).toBe('caducado');
    expect(estadoEfectivo({ estado: 'enviado', valido_hasta: '2026-12-20' }, '2026-12-20')).toBe('enviado');
    expect(estadoEfectivo({ estado: 'borrador', valido_hasta: '2020-01-01' }, '2026-12-20')).toBe('borrador');
    expect(estadoEfectivo({ estado: 'aceptado', valido_hasta: '2020-01-01' }, '2026-12-20')).toBe('aceptado');
    expect(estadoEfectivo(null, '2026-12-20')).toBeUndefined();
  });

  it('nombreFicheroPdf: sin tildes ni símbolos', () => {
    expect(nombreFicheroPdf({ numero: 311, anio: 2026, cliente_nombre: 'Peñalara & Hijos, S.L.' })).toBe('Presupuesto_PR_311-2026_Penalara_Hijos_S_L.pdf');
    expect(nombreFicheroPdf({ numero: 5, anio: 2027, cliente_nombre: '' })).toBe('Presupuesto_PR_5-2027.pdf');
    expect(nombreFicheroPdf({})).toBe('Presupuesto_borrador.pdf');
  });

  it('avisoNumeracion: el año en curso sin contador', () => {
    const num = [{ anio: 2026, configurado: false }, { anio: 2027, configurado: false }];
    expect(avisoNumeracion(num, '2026-12-20')).toBe(true);
    expect(avisoNumeracion([{ anio: 2026, configurado: true }], '2026-12-20')).toBe(false);
    expect(avisoNumeracion([], '2026-12-20')).toBe(true);
    expect(avisoNumeracion(null, '2026-12-20')).toBe(false);
  });

  it('faltanDatosEmpresa: CIF y dirección', () => {
    expect(faltanDatosEmpresa(AJUSTES)).toEqual(['cif', 'direccion']);
    expect(faltanDatosEmpresa({ ...AJUSTES, empresa_cif: 'B12345674' })).toEqual(['direccion']);
    expect(faltanDatosEmpresa({ ...AJUSTES, empresa_cif: 'B12345674', empresa_direccion: ' Calle 1 ' })).toEqual([]);
    expect(faltanDatosEmpresa(null)).toEqual(['cif', 'direccion']);
  });

  it('emisorDeAjustes copia la empresa y el pago', () => {
    expect(emisorDeAjustes(AJUSTES)).toMatchObject({ nombre: 'VAP Servicios Sanitarios S.L.U.', cif: null, pago_banco: 'BBVA' });
    expect(emisorDeAjustes(null).nombre).toBe('');
  });
});

describe('formulario', () => {
  it('uno nuevo parte de los ajustes y de hoy', () => {
    const f = formularioInicial({ ajustes: AJUSTES, hoyIso: '2026-12-18' });
    expect(f).toMatchObject({ fecha: '2026-12-18', validez_dias: '7', iva_exento: true, cliente_tipo_documento: 'cif' });
    expect(f.lineas).toEqual([lineaVacia()]);
    expect(f.condiciones).toHaveLength(2);
    expect(f.pago_cuando).toBe('Por adelantado, en un único pago');
  });

  it('con la ficha de un cliente, rellena sus datos', () => {
    const f = formularioInicial({
      ajustes: AJUSTES, hoyIso: '2026-12-18',
      cliente: { id: 3, tipo_documento: 'dni', documento: '12345678Z', documento_extranjero: 0, razon_social: 'Ana', email: 'a@b.es' },
    });
    expect(f).toMatchObject({ cliente_id: 3, cliente_tipo_documento: 'dni', cliente_nombre: 'Ana', cliente_email: 'a@b.es', cliente_contacto: '' });
  });

  it('uno guardado: los importes con coma, IVA y condiciones', () => {
    const f = formularioInicial({
      hoyIso: '2026-12-18',
      presupuesto: {
        cliente_id: 3, cliente_tipo_documento: 'cif', cliente_documento: 'B12345674', cliente_documento_extranjero: 0,
        cliente_nombre: 'X SL', fecha: '2026-12-18', validez_dias: 10, servicio_fecha: '2027-02-13', iva_porcentaje: '21.00',
        lineas: [{ concepto: 'A', detalle: null, unidades: '1.00', horas: null, importe: '400.50' }],
        condiciones: [{ titulo: 'T', texto: 'x' }],
      },
    });
    expect(f).toMatchObject({ iva_exento: false, iva_porcentaje: '21', validez_dias: '10', servicio_fecha: '2027-02-13' });
    expect(f.lineas[0]).toEqual({ concepto: 'A', detalle: '', unidades: '1', horas: '', importe: '400,5' });
    const exento = formularioInicial({ presupuesto: { fecha: '2026-12-18', lineas: [], iva_porcentaje: null }, ajustes: AJUSTES });
    expect(exento.iva_exento).toBe(true);
    expect(exento.lineas).toEqual([lineaVacia()]);
  });

  it('payloadPresupuesto normaliza y lee los importes', () => {
    const p = payloadPresupuesto(formMaqueta());
    expect(p).toMatchObject({
      cliente_documento: 'GB123456789', cliente_documento_extranjero: true, cliente_contacto: null,
      validez_dias: 7, iva_porcentaje: null, servicio_horario: '16:30 – 21:30',
    });
    expect(p.lineas[0]).toEqual({ concepto: 'Ambulancia UVI móvil como SVB', detalle: 'Dotación: 2 TES', unidades: 1, horas: 5, importe: 400 });
    expect(p.lineas[1].detalle).toBeNull();
    expect(payloadPresupuesto(formMaqueta({ iva_exento: false, iva_porcentaje: '21' })).iva_porcentaje).toBe(21);
  });

  it('totalesFormulario: exento y 21 %; una línea que no se entiende vale 0', () => {
    expect(totalesFormulario(formMaqueta())).toEqual({ base: 1000, cuota: 0, total: 1000 });
    expect(totalesFormulario(formMaqueta({ iva_exento: false, iva_porcentaje: '21' }))).toEqual({ base: 1000, cuota: 210, total: 1210 });
    const f = formMaqueta();
    f.lineas[0].importe = 'abc';
    expect(totalesFormulario(f).base).toBe(600);
    expect(totalesFormulario(formMaqueta({ iva_exento: false, iva_porcentaje: 'x' })).cuota).toBe(0);
  });

  describe('validarPresupuesto', () => {
    it('uno bueno no da errores', () => expect(validarPresupuesto(formMaqueta())).toEqual({}));

    it('documento mal, nombre vacío, correo mal', () => {
      const e = validarPresupuesto(formMaqueta({
        cliente_documento_extranjero: false, cliente_nombre: ' ', cliente_email: 'no-es-correo',
      }));
      expect(e.cliente_documento).toMatch(/CIF no es válido/);
      expect(e.cliente_nombre).toBe('Falta la razón social');
      expect(e.cliente_email).toBe('El correo no es válido');
      expect(validarPresupuesto(formMaqueta({ cliente_tipo_documento: 'dni', cliente_nombre: '' })).cliente_nombre).toBe('Falta el nombre y apellidos');
    });

    it('fecha, validez y fin del servicio', () => {
      expect(validarPresupuesto(formMaqueta({ fecha: '' })).fecha).toBe('Falta la fecha');
      expect(validarPresupuesto(formMaqueta({ validez_dias: '0' })).validez_dias).toBe('De 1 a 365 días');
      expect(validarPresupuesto(formMaqueta({ validez_dias: '366' })).validez_dias).toBe('De 1 a 365 días');
      expect(validarPresupuesto(formMaqueta({ servicio_fecha_fin: '2027-02-10' })).servicio_fecha_fin).toMatch(/anterior/);
      expect(validarPresupuesto(formMaqueta({ servicio_fecha: '', servicio_fecha_fin: '2027-02-10' })).servicio_fecha).toBe('Falta la fecha de inicio');
    });

    it('líneas: concepto, importe, unidades y horas', () => {
      const f = formMaqueta();
      f.lineas = [{ concepto: '', detalle: '', unidades: 'x', horas: '-1', importe: 'abc' }, ...f.lineas];
      const e = validarPresupuesto(f);
      expect(e.lineas[0]).toEqual({ concepto: 'Falta el concepto', importe: 'Importe no válido', unidades: 'No válido', horas: 'No válido' });
      expect(e.lineas[1]).toEqual({});
      f.lineas[0] = { ...f.lineas[1], importe: '99999999' };
      expect(validarPresupuesto(f).lineas[0].importe).toBe('Importe no válido');
    });

    it('IVA fuera de rango, total negativo y condición sin texto', () => {
      expect(validarPresupuesto(formMaqueta({ iva_exento: false, iva_porcentaje: '150' })).iva_porcentaje).toBe('De 0 a 100');
      const f = formMaqueta();
      f.lineas = [{ concepto: 'Descuento', detalle: '', unidades: '', horas: '', importe: '-5' }];
      expect(validarPresupuesto(f).total).toBe('El total no puede ser negativo');
      expect(validarPresupuesto(formMaqueta({ condiciones: [{ titulo: 'x', texto: ' ' }] })).condiciones).toBe('Una condición no tiene texto');
    });
  });
});

describe('documentoPresupuesto: lo que pintan la vista y el PDF', () => {
  const documento = (extra = {}, ajustes = AJUSTES) => {
    const p = presupuestoDesdeFormulario(formMaqueta(extra), { emisor: emisorDeAjustes(ajustes), numero: 311, anio: 2026 });
    return documentoPresupuesto({ ...p, valido_hasta: '2026-12-25' }, '2026-12-18');
  };

  it('el caso de la maqueta: número, fechas, totales exentos y pago', () => {
    const d = documento();
    expect(d.numero).toBe('PR 311/2026');
    expect(d.fecha).toBe('18/12/2026');
    expect(d.validoHasta).toBe('25/12/2026');
    expect(d.lineas.map(l => [l.concepto, l.unidades, l.horas, l.importe])).toEqual([
      ['Ambulancia UVI móvil como SVB', '1', '5', '400,00 €'],
      ['Vehículo de coordinación', '3', '5', '300,00 €'],
      ['Equipo de medios acuáticos', '2', '5', '300,00 €'],
    ]);
    expect(d.totales).toEqual({ base: '1.000,00 €', ivaEtiqueta: 'IVA', iva: 'Exento', total: '1.000,00 €' });
    expect(d.pago).toEqual([
      { etiqueta: 'Medio', valor: 'Transferencia bancaria', mono: false },
      { etiqueta: 'Banco', valor: 'BBVA', mono: false },
      { etiqueta: 'IBAN', valor: 'ES68 0182 2256 3902 0157 7900', mono: true },
      { etiqueta: 'Titular', valor: 'VAP Servicios Sanitarios S.L.U.', mono: false },
      { etiqueta: 'Concepto', valor: 'PR 311/2026' },
      { etiqueta: 'Cuándo', valor: 'Por adelantado, en un único pago' },
    ]);
    expect(d.aceptacion).toBe('Acepto el presupuesto PR 311/2026 y sus condiciones.');
    expect(d.resumen.map(r => r.etiqueta)).toEqual(['Servicio', 'Lugar', 'Fecha', 'Horario']);
    expect(d.resumen[2].valor).toBe('13/02/2027');
  });

  it('sin CIF ni dirección de la empresa esas líneas no salen (nunca «[pendiente]»)', () => {
    const d = documento();
    expect(d.emisor.lineas).toEqual(['info@vapss.net · 626 704 054']);
    expect(JSON.stringify(d)).not.toMatch(/pendiente|CIF null/i);
    const con = documento({}, { ...AJUSTES, empresa_cif: 'B12345674', empresa_direccion: 'Calle Mayor 1' });
    expect(con.emisor.lineas).toEqual(['CIF B12345674', 'Calle Mayor 1', 'info@vapss.net · 626 704 054']);
  });

  it('el cliente: razón social, documento con su etiqueta, contacto, correo, teléfono·web y dirección, sin vacías', () => {
    const d = documento();
    expect(d.cliente.nombre).toBe('Corotana Commercial Ltd');
    expect(d.cliente.lineas).toEqual([
      'CIF GB123456789', 'Resp. de Operaciones', 'reba@lantern.com', '+44 7838 641771 · lanternfestivalglobal.com',
    ]);
    const persona = documento({
      cliente_tipo_documento: 'dni', cliente_documento: '12345678Z', cliente_documento_extranjero: false,
      cliente_nombre: 'Ana Pérez', cliente_contacto: 'Ana', cliente_cargo: 'Gerente', cliente_direccion: 'Calle 2',
      cliente_email: '', cliente_telefono: '', cliente_web: '',
    });
    expect(persona.cliente.lineas).toEqual(['DNI 12345678Z', 'Ana · Gerente', 'Calle 2']);
    expect(documento({ cliente_tipo_documento: 'dni', cliente_documento: 'X1234567L', cliente_documento_extranjero: false }).cliente.lineas[0]).toBe('NIE X1234567L');
  });

  it('un cliente anonimizado queda con razón social, documento y dirección', () => {
    const d = documento({ cliente_contacto: '', cliente_cargo: '', cliente_email: '', cliente_telefono: '', cliente_web: '', cliente_direccion: 'Calle 2' });
    expect(d.cliente.lineas).toEqual(['CIF GB123456789', 'Calle 2']);
  });

  it('el resumen solo lleva lo que tiene valor; sin nada, null', () => {
    const vacio = documento({ servicio: '', lugar: '', servicio_fecha: '', servicio_horario: '' });
    expect(vacio.resumen).toBeNull();
    expect(documento({ servicio: '', lugar: '', servicio_horario: '' }).resumen.map(r => r.etiqueta)).toEqual(['Fecha']);
  });

  it('un servicio de varios días: «13/02 – 15/02/2027»; entre años, las dos fechas', () => {
    expect(documento({ servicio_fecha_fin: '2027-02-15' }).resumen[2].valor).toBe('13/02 – 15/02/2027');
    expect(documento({ servicio_fecha: '2026-12-30', servicio_fecha_fin: '2027-01-02' }).resumen[2].valor).toBe('30/12/2026 – 02/01/2027');
    expect(documento({ servicio_fecha_fin: '2027-02-13' }).resumen[2].valor).toBe('13/02/2027');
  });

  it('IVA del 21 %: etiqueta con el porcentaje y la cuota', () => {
    const d = documento({ iva_exento: false, iva_porcentaje: '21' });
    expect(d.totales).toEqual({ base: '1.000,00 €', ivaEtiqueta: 'IVA 21 %', iva: '210,00 €', total: '1.210,00 €' });
  });

  it('las condiciones llevan {validez_dias} y {numero} ya sustituidos', () => {
    const d = documento({ condiciones: [{ titulo: 'Validez', texto: '{validez_dias} días para {numero}.' }] });
    expect(d.condiciones).toEqual([{ titulo: 'Validez', texto: '7 días para PR 311/2026.' }]);
  });

  it('el pago: sin datos de pago ni «cuándo», null', () => {
    const vacio = { ...AJUSTES, pago_medio: '', pago_banco: '', pago_iban: '', pago_titular: '' };
    expect(documento({ pago_cuando: '' }, vacio).pago).toBeNull();
    expect(documento({ pago_cuando: 'Al contado' }, vacio).pago).toEqual([
      { etiqueta: 'Concepto', valor: 'PR 311/2026' }, { etiqueta: 'Cuándo', valor: 'Al contado' },
    ]);
  });

  it('antes de guardar, el número dice que se asigna al guardar y no hay «Concepto» de pago', () => {
    const p = presupuestoDesdeFormulario(formMaqueta(), { emisor: emisorDeAjustes(AJUSTES) });
    const d = documentoPresupuesto(p, '2026-12-18');
    expect(d.numero).toBe('PR (se asigna al guardar)');
    expect(d.pago.some(f => f.etiqueta === 'Concepto')).toBe(false);
    expect(d.validoHasta).toBe('25/12/2026');
  });

  it('descripción vacía → null; pie con la empresa', () => {
    expect(documento({ descripcion: '  ' }).descripcion).toBeNull();
    expect(documento().pie).toBe('VAP Servicios Sanitarios S.L.U. · vapss.net · info@vapss.net · 626 704 054');
  });

  it('presupuestoDesdeFormulario con una fecha o validez inválidas no revienta', () => {
    const p = presupuestoDesdeFormulario(formMaqueta({ fecha: '', validez_dias: 'x' }), { emisor: {} });
    expect(p.valido_hasta).toBe('');
    expect(p.validez_dias).toBe(7);
    expect(p.anio).toBeNull();
  });
});

// ── Del presupuesto aceptado al trabajo (v70) ──
describe('protección de datos', () => {
  it('el responsable es el emisor, con su CIF y su correo si los hay', () => {
    const t = textoProteccionDatos({ nombre: 'VAP Servicios Sanitarios S.L.U.', cif: 'B99999990', email: 'info@vapss.net' });
    expect(t).toMatch(/^Responsable: VAP Servicios Sanitarios S\.L\.U\., CIF B99999990\. Tratamos/);
    expect(t).toContain('portabilidad en info@vapss.net, y reclamar');
  });

  it('sin CIF ni correo no deja huecos; sin emisor no sale', () => {
    const t = textoProteccionDatos({ nombre: 'VAP S.L.U.' });
    expect(t).toMatch(/^Responsable: VAP S\.L\.U\. Tratamos/);
    expect(t).toContain('portabilidad, y reclamar');
    expect(t).not.toMatch(/undefined|null|CIF/);
    expect(textoProteccionDatos({})).toBeNull();
    expect(documentoPresupuesto({}).proteccionDatos).toBeNull();
  });
});

describe('logo del presupuesto (v73)', () => {
  it('solo VAPSS y Viana; cualquier otra cosa, VAPSS', () => {
    expect(Object.keys(LOGOS_PRESUPUESTO)).toEqual(['vapss', 'viana']);
    expect(claveLogo('viana')).toBe('viana');
    for (const v of [undefined, null, '', 'otro', 'toString']) expect(claveLogo(v)).toBe('vapss');
    expect(logoPresupuesto('viana').fichero).toBe('logos/logo-viana.jpg');
  });

  it('el formulario nuevo arranca con VAPSS, uno guardado trae el suyo y el payload lo manda', () => {
    expect(formularioInicial({ ajustes: AJUSTES, hoyIso: '2026-12-18' }).logo).toBe('vapss');
    const f = formularioInicial({ presupuesto: { logo: 'viana', lineas: [] } });
    expect(f.logo).toBe('viana');
    expect(payloadPresupuesto(f).logo).toBe('viana');
    expect(payloadPresupuesto({ ...f, logo: 'raro' }).logo).toBe('vapss');
  });

  it('los sellos de calidad salen con cualquiera de los dos logos', () => {
    for (const logo of ['vapss', 'viana']) {
      expect(documentoPresupuesto({ logo }).sellos.map(s => s.clave)).toEqual(['iso-9001', 'une-179002']);
    }
  });

  it('el documento lleva el logo para la vista y el PDF', () => {
    expect(documentoPresupuesto({ logo: 'viana' }).logo).toMatchObject({ clave: 'viana', etiqueta: 'Viana Alonso' });
    expect(documentoPresupuesto({}).logo.clave).toBe('vapss');
  });
});

describe('leerHorarioTexto', () => {
  it.each([
    ['16:30 – 21:30', '16:30', '21:30'],
    ['16:30-21:30', '16:30', '21:30'],
    ['16.30 a 21.30', '16:30', '21:30'],
    ['de 16:30 a 21:30', '16:30', '21:30'],
    ['8:05 - 9:00 h', '08:05', '09:00'],
    ['00:00 — 23:59', '00:00', '23:59'],
  ])('%s', (texto, desde, hasta) => {
    expect(leerHorarioTexto(texto)).toEqual({ desde, hasta });
  });

  it.each(['', null, undefined, 'por la tarde', '16:30', '16 a 21', '24:00 - 25:00', '16:60 - 17:00', '16:30 - 21:75'])(
    'no se entiende: %s', (texto) => {
      expect(leerHorarioTexto(texto)).toBeNull();
    });
});

describe('trabajoDesdePresupuesto', () => {
  const P = {
    id: 9, numero: 312, anio: 2026, cliente_nombre: 'Corotana Commercial Ltd',
    cliente_contacto: 'Reba Minett', cliente_email: 'secreto@cliente.com', cliente_telefono: '+44 7838 641771',
    servicio: 'Preventivo Oasiz', lugar: 'Oasiz Madrid', servicio_fecha: '2027-02-13', servicio_fecha_fin: null,
    servicio_horario: '16:30 – 21:30', descripcion: 'Cobertura del festival',
    lineas: [
      { concepto: 'Ambulancia UVI móvil como SVB', detalle: 'Dotación: 2 TES', unidades: '1.00', horas: '5.00', importe: '400.00' },
      { concepto: 'Vehículo de coordinación', detalle: null, unidades: '3.00', importe: '300.00' },
      { concepto: 'Servicio global', detalle: 'línea 1\nlínea 2', unidades: null, importe: '99.00' },
    ],
  };

  it('rellena nombre, tipo, ubicación, previsto y las horas del evento; la salida y la vuelta, vacías', () => {
    const { inicial } = trabajoDesdePresupuesto(P);
    expect(inicial).toMatchObject({
      nombre: 'Preventivo Oasiz', tipo: 'cobertura_evento', ubicacion: 'Oasiz Madrid', previsto: true,
      evento_desde: '16:30', evento_hasta: '21:30',
    });
    expect(inicial).not.toHaveProperty('fecha_inicio');
    expect(inicial).not.toHaveProperty('fecha_fin');
  });

  it('la descripción lleva el texto, el número, la razón social y los conceptos; nunca contacto ni importes', () => {
    const { inicial } = trabajoDesdePresupuesto(P);
    expect(inicial.descripcion).toBe([
      'Cobertura del festival', '',
      'Presupuesto PR 312/2026 · Corotana Commercial Ltd',
      '- 1 × Ambulancia UVI móvil como SVB — Dotación: 2 TES',
      '- 3 × Vehículo de coordinación',
      '- Servicio global — línea 1 línea 2',
    ].join('\n'));
    for (const prohibido of ['Reba', 'secreto@', '7838', '400', '300', '99']) {
      expect(inicial.descripcion).not.toContain(prohibido);
    }
  });

  it('sin servicio usa la razón social; sin descripción empieza por «Presupuesto»; horario ilegible → sin horas', () => {
    const { inicial } = trabajoDesdePresupuesto({ ...P, servicio: '', descripcion: '', servicio_horario: 'por la tarde', lineas: [] });
    expect(inicial.nombre).toBe('Corotana Commercial Ltd');
    expect(inicial.descripcion).toBe('Presupuesto PR 312/2026 · Corotana Commercial Ltd');
    expect(inicial).toMatchObject({ evento_desde: '', evento_hasta: '' });
  });

  it('la referencia: número, fecha, horario, conceptos; un día o varios', () => {
    expect(trabajoDesdePresupuesto(P).referencia).toEqual({
      numero: 'PR 312/2026', fechas: '13/02/2027', horario: '16:30 – 21:30', varios_dias: false,
      conceptos: ['1 × Ambulancia UVI móvil como SVB — Dotación: 2 TES', '3 × Vehículo de coordinación', 'Servicio global — línea 1 línea 2'],
    });
    const varios = trabajoDesdePresupuesto({ ...P, servicio_fecha_fin: '2027-02-15' }).referencia;
    expect(varios).toMatchObject({ fechas: '13/02 – 15/02/2027', varios_dias: true });
    expect(trabajoDesdePresupuesto({ ...P, servicio_fecha: null }).referencia.fechas).toBe('');
  });

  it('una descripción enorme se recorta al tope del trabajo (5000)', () => {
    const { inicial } = trabajoDesdePresupuesto({ ...P, descripcion: 'x'.repeat(5000) });
    expect(inicial.descripcion).toHaveLength(5000);
    expect(inicial.descripcion.endsWith('…')).toBe(true);
  });
});
