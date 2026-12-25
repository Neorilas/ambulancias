/**
 * utils/presupuestos.js
 * Lógica de los presupuestos (v69, MAPA_CODIGO.md §2.17): importes, número,
 * documento del cliente, formulario y, sobre todo, `documentoPresupuesto()`,
 * el objeto que pintan LA VISTA PREVIA y EL PDF (así no pueden diferir).
 *
 * La primera parte es ESPEJO de backend/src/utils/presupuestos.utils.js
 * (scripts/espejos.test.mjs la compara). Sin imports: el test de espejos la
 * carga sin `npm ci` (nada de dateUtils.js ni de React).
 */

// ── Espejo del backend ─────────────────────────────────────────────────────

const PREFIJO = 'PR';
const LETRAS_DNI = 'TRWAGMYFPDXBNJZSQVHLCKE';
const LETRAS_CIF = 'ABCDEFGHJNPQRSUVW';
const CONTROL_LETRA = 'JABCDEFGHI';
const AVISO_EXTRANJERO = 'Si es de otro país, marca «Documento de otro país».';

export function aCentimos(v) {
  const c = Math.round(Number(v) * 100);
  if (!Number.isFinite(c)) throw new Error('Importe no válido');
  return c;
}

export function totalesPresupuesto(lineas, ivaPct) {
  const base = (lineas || []).reduce((suma, l) => suma + aCentimos(l.importe), 0);
  const cuota = ivaPct === null || ivaPct === undefined
    ? 0
    : Math.round(base * Math.round(Number(ivaPct) * 100) / 10000);
  return { base, cuota, total: base + cuota };
}

export function numeroPresupuesto(numero, anio) {
  return `${PREFIJO} ${numero}/${anio}`;
}

export function sumarDiasIso(iso, dias) {
  const [a, m, d] = String(iso).split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d + Number(dias)));
  const dd = (n) => String(n).padStart(2, '0');
  return `${f.getUTCFullYear()}-${dd(f.getUTCMonth() + 1)}-${dd(f.getUTCDate())}`;
}

export function aniosContadorEditables(hoyIso) {
  const anio = Number(String(hoyIso).slice(0, 4));
  return [anio, anio + 1];
}

export function normalizarDocumento(v) {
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
  let suma = 0;
  m[2].split('').map(Number).forEach((c, i) => {
    if (i % 2 === 1) { suma += c; return; }
    const doble = c * 2;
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

export function errorDocumento(tipo, documento, extranjero) {
  const doc = normalizarDocumento(documento);
  if (extranjero) return /^[A-Z0-9]{2,20}$/.test(doc) ? null : 'Documento no válido';
  if (!doc) return 'Documento no válido';
  return tipo === 'dni' ? errorDni(doc) : errorCif(doc);
}

export function etiquetaDocumento(tipo, documento) {
  if (tipo !== 'dni') return 'CIF';
  return /^[XYZ]/.test(normalizarDocumento(documento)) ? 'NIE' : 'DNI';
}

/**
 * El horario del servicio escrito a mano → `{ desde, hasta }` en 'HH:mm', o null si
 * no se entiende. Acepta «16:30 – 21:30», «16:30-21:30», «16.30 a 21.30» y
 * «de 16:30 a 21:30». Horas de 00 a 23, minutos de 00 a 59. Pasa al trabajo como
 * horas del evento (v70, §2.17).
 */
export function leerHorarioTexto(texto) {
  const m = /^\s*(?:de\s+)?(\d{1,2})[:.](\d{2})\s*(?:–|—|-|a|hasta)\s*(\d{1,2})[:.](\d{2})\s*(?:h|hs|horas)?\s*$/i
    .exec(String(texto ?? ''));
  if (!m) return null;
  const [h1, m1, h2, m2] = [m[1], m[2], m[3], m[4]].map(Number);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return null;
  const hm = (h, mi) => `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  return { desde: hm(h1, m1), hasta: hm(h2, m2) };
}

// ── Importes y fechas para pantalla ────────────────────────────────────────

/**
 * Lo que escribe una persona → número. «1.000,50», «1000,5» y «1000.50».
 * NaN si no se entiende (también con el texto vacío: quien lo llama decide).
 */
export function leerImporte(texto) {
  if (typeof texto === 'number') return Number.isFinite(texto) ? texto : NaN;
  let t = String(texto ?? '').replace(/[\s€]/g, '');
  if (t === '') return NaN;
  if (t.includes(',')) {
    t = t.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) {
    t = t.replace(/\./g, '');          // «1.000»: el punto es de millar
  }
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

const FORMATO_EUROS = new Intl.NumberFormat('es-ES', {
  style: 'currency', currency: 'EUR', useGrouping: 'always',
});

/** 1000 → «1.000,00 €» (con el punto de millar forzado y un espacio normal). */
export function fmtEuros(euros) {
  const n = Number(euros);
  return FORMATO_EUROS.format(Number.isFinite(n) ? n : 0).replace(/\u00a0/g, ' ');
}

function fmtNumero(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  return n.toLocaleString('es-ES', { maximumFractionDigits: 2, useGrouping: false });
}

/** 'YYYY-MM-DD' → 'DD/MM/YYYY', sin pasar por Date (zona horaria). */
export function fmtFechaIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** `enviado` pasada su validez es «caducado»: no se guarda, se calcula. */
export function estadoEfectivo(p, hoyIso) {
  if (p?.estado === 'enviado' && p.valido_hasta && String(p.valido_hasta).slice(0, 10) < hoyIso) {
    return 'caducado';
  }
  return p?.estado;
}

/** Nombre del PDF: Presupuesto_PR_311-2026_Cliente.pdf (sin nada que rompa un nombre de fichero). */
export function nombreFicheroPdf(p) {
  const cliente = String(p?.cliente_nombre ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  const num = p?.numero ? `PR_${p.numero}-${p.anio}` : 'borrador';
  return `Presupuesto_${num}${cliente ? `_${cliente}` : ''}.pdf`;
}

/** ¿Hay que avisar de que el año en curso no tiene contador? `numeracion` = lista del backend. */
export function avisoNumeracion(numeracion, hoyIso) {
  if (!Array.isArray(numeracion)) return false;
  const anio = Number(String(hoyIso).slice(0, 4));
  const fila = numeracion.find(n => Number(n.anio) === anio);
  return !fila || !fila.configurado;
}

/** Qué falta de la empresa para el PDF: ['cif', 'direccion'] o []. */
export function faltanDatosEmpresa(ajustes) {
  const vacio = (v) => !String(v ?? '').trim();
  const faltan = [];
  if (vacio(ajustes?.empresa_cif)) faltan.push('cif');
  if (vacio(ajustes?.empresa_direccion)) faltan.push('direccion');
  return faltan;
}

/** Lo que se copia al presupuesto como `emisor`: las líneas de la empresa y del pago de los ajustes. */
export function emisorDeAjustes(a) {
  return {
    nombre: a?.empresa_nombre ?? '', cif: a?.empresa_cif ?? null, direccion: a?.empresa_direccion ?? null,
    email: a?.empresa_email ?? null, telefono: a?.empresa_telefono ?? null, web: a?.empresa_web ?? null,
    pago_medio: a?.pago_medio ?? null, pago_banco: a?.pago_banco ?? null, pago_iban: a?.pago_iban ?? null,
    pago_titular: a?.pago_titular ?? null,
  };
}

/** IBAN en grupos de 4 («ES68 0182 …»). */
export function fmtIban(iban) {
  const t = String(iban ?? '').replace(/\s/g, '').toUpperCase();
  return t.replace(/(.{4})/g, '$1 ').trim();
}

// ── Formulario ↔ API ───────────────────────────────────────────────────────

export const lineaVacia = () => ({ concepto: '', detalle: '', unidades: '', horas: '', importe: '' });

const aTexto = (v) => (v === null || v === undefined ? '' : String(v));
const importeAForm = (v) => (v === null || v === undefined || v === '' ? '' : String(Number(v)).replace('.', ','));

/**
 * Estado del formulario. Con `presupuesto`, el suyo; si no, uno nuevo con los
 * valores por defecto de los ajustes y, si viene, la ficha de `cliente`.
 */
export function formularioInicial({ presupuesto, ajustes, cliente, hoyIso } = {}) {
  if (presupuesto) {
    const p = presupuesto;
    return {
      cliente_id: p.cliente_id ?? null,
      cliente_tipo_documento: p.cliente_tipo_documento || 'cif',
      cliente_documento: aTexto(p.cliente_documento),
      cliente_documento_extranjero: !!Number(p.cliente_documento_extranjero),
      cliente_nombre: aTexto(p.cliente_nombre),
      cliente_direccion: aTexto(p.cliente_direccion),
      cliente_contacto: aTexto(p.cliente_contacto),
      cliente_cargo: aTexto(p.cliente_cargo),
      cliente_email: aTexto(p.cliente_email),
      cliente_telefono: aTexto(p.cliente_telefono),
      cliente_web: aTexto(p.cliente_web),
      servicio: aTexto(p.servicio),
      lugar: aTexto(p.lugar),
      servicio_fecha: aTexto(p.servicio_fecha).slice(0, 10),
      servicio_fecha_fin: aTexto(p.servicio_fecha_fin).slice(0, 10),
      servicio_horario: aTexto(p.servicio_horario),
      descripcion: aTexto(p.descripcion),
      fecha: aTexto(p.fecha).slice(0, 10),
      validez_dias: String(p.validez_dias ?? 7),
      lineas: (p.lineas?.length ? p.lineas : [lineaVacia()]).map(l => ({
        concepto: aTexto(l.concepto), detalle: aTexto(l.detalle),
        unidades: importeAForm(l.unidades), horas: importeAForm(l.horas), importe: importeAForm(l.importe),
      })),
      iva_exento: p.iva_porcentaje === null || p.iva_porcentaje === undefined,
      iva_porcentaje: p.iva_porcentaje === null || p.iva_porcentaje === undefined ? '21' : importeAForm(p.iva_porcentaje),
      pago_cuando: aTexto(p.pago_cuando),
      logo: claveLogo(p.logo),
      condiciones: (p.condiciones || []).map(c => ({ titulo: aTexto(c.titulo), texto: aTexto(c.texto) })),
    };
  }
  const c = cliente || {};
  return {
    cliente_id: c.id ?? null,
    cliente_tipo_documento: c.tipo_documento || 'cif',
    cliente_documento: aTexto(c.documento),
    cliente_documento_extranjero: !!Number(c.documento_extranjero),
    cliente_nombre: aTexto(c.razon_social),
    cliente_direccion: aTexto(c.direccion),
    cliente_contacto: aTexto(c.contacto),
    cliente_cargo: aTexto(c.cargo),
    cliente_email: aTexto(c.email),
    cliente_telefono: aTexto(c.telefono),
    cliente_web: aTexto(c.web),
    servicio: '', lugar: '', servicio_fecha: '', servicio_fecha_fin: '', servicio_horario: '',
    descripcion: '',
    fecha: hoyIso || '',
    validez_dias: String(ajustes?.validez_dias ?? 7),
    lineas: [lineaVacia()],
    iva_exento: true,
    iva_porcentaje: '21',
    pago_cuando: aTexto(ajustes?.pago_cuando),
    logo: LOGO_DEFECTO,
    condiciones: (ajustes?.condiciones_defecto || []).map(x => ({ titulo: aTexto(x.titulo), texto: aTexto(x.texto) })),
  };
}

const nulo = (v) => { const t = String(v ?? '').trim(); return t === '' ? null : t; };
const numeroONulo = (v) => { const t = String(v ?? '').trim(); return t === '' ? null : leerImporte(t); };

/** El cuerpo que espera el backend. */
export function payloadPresupuesto(form) {
  return {
    cliente_tipo_documento: form.cliente_tipo_documento,
    cliente_documento: normalizarDocumento(form.cliente_documento),
    cliente_documento_extranjero: !!form.cliente_documento_extranjero,
    cliente_nombre: String(form.cliente_nombre ?? '').trim(),
    cliente_direccion: nulo(form.cliente_direccion),
    cliente_contacto: nulo(form.cliente_contacto),
    cliente_cargo: nulo(form.cliente_cargo),
    cliente_email: nulo(form.cliente_email),
    cliente_telefono: nulo(form.cliente_telefono),
    cliente_web: nulo(form.cliente_web),
    fecha: form.fecha,
    validez_dias: Number(form.validez_dias),
    servicio: nulo(form.servicio),
    lugar: nulo(form.lugar),
    servicio_fecha: nulo(form.servicio_fecha),
    servicio_fecha_fin: nulo(form.servicio_fecha_fin),
    servicio_horario: nulo(form.servicio_horario),
    descripcion: nulo(form.descripcion),
    lineas: form.lineas.map(l => ({
      concepto: String(l.concepto ?? '').trim(),
      detalle: nulo(l.detalle),
      unidades: numeroONulo(l.unidades),
      horas: numeroONulo(l.horas),
      importe: leerImporte(l.importe),
    })),
    iva_porcentaje: form.iva_exento ? null : leerImporte(form.iva_porcentaje),
    pago_cuando: nulo(form.pago_cuando),
    logo: claveLogo(form.logo),
    condiciones: (form.condiciones || []).map(c => ({
      titulo: String(c.titulo ?? '').trim(), texto: String(c.texto ?? '').trim(),
    })),
  };
}

/** Totales del formulario en euros (las líneas que no se entienden valen 0). */
export function totalesFormulario(form) {
  const lineas = form.lineas.map(l => {
    const n = leerImporte(l.importe);
    return { importe: Number.isFinite(n) ? n : 0 };
  });
  const iva = form.iva_exento ? null : leerImporte(form.iva_porcentaje);
  const t = totalesPresupuesto(lineas, Number.isFinite(iva) ? iva : null);
  return { base: t.base / 100, cuota: t.cuota / 100, total: t.total / 100 };
}

/** Errores por campo (objeto vacío = vale). */
export function validarPresupuesto(form) {
  const e = {};
  const errDoc = errorDocumento(form.cliente_tipo_documento, form.cliente_documento, form.cliente_documento_extranjero);
  if (errDoc) e.cliente_documento = errDoc;
  if (!String(form.cliente_nombre ?? '').trim()) {
    e.cliente_nombre = form.cliente_tipo_documento === 'dni' ? 'Falta el nombre y apellidos' : 'Falta la razón social';
  }
  if (form.cliente_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(form.cliente_email).trim())) {
    e.cliente_email = 'El correo no es válido';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.fecha || '')) e.fecha = 'Falta la fecha';
  const dias = Number(form.validez_dias);
  if (!Number.isInteger(dias) || dias < 1 || dias > 365) e.validez_dias = 'De 1 a 365 días';
  if (form.servicio_fecha_fin && form.servicio_fecha && form.servicio_fecha_fin < form.servicio_fecha) {
    e.servicio_fecha_fin = 'El fin no puede ser anterior al inicio';
  }
  if (form.servicio_fecha_fin && !form.servicio_fecha) e.servicio_fecha = 'Falta la fecha de inicio';
  const lineasErr = form.lineas.map(l => {
    const le = {};
    if (!String(l.concepto ?? '').trim()) le.concepto = 'Falta el concepto';
    const imp = leerImporte(l.importe);
    if (!Number.isFinite(imp) || Math.abs(imp) > 9999999.99) le.importe = 'Importe no válido';
    for (const campo of ['unidades', 'horas']) {
      const t = String(l[campo] ?? '').trim();
      if (t === '') continue;
      const n = leerImporte(t);
      if (!Number.isFinite(n) || n < 0 || n > 99999) le[campo] = 'No válido';
    }
    return le;
  });
  if (lineasErr.some(le => Object.keys(le).length)) e.lineas = lineasErr;
  if (!form.iva_exento) {
    const iva = leerImporte(form.iva_porcentaje);
    if (!Number.isFinite(iva) || iva < 0 || iva > 100) e.iva_porcentaje = 'De 0 a 100';
  }
  if (!e.lineas && totalesFormulario(form).total < 0) e.total = 'El total no puede ser negativo';
  if ((form.condiciones || []).some(c => !String(c.texto ?? '').trim())) {
    e.condiciones = 'Una condición no tiene texto';
  }
  return e;
}

/**
 * Un presupuesto «de papel» a partir del formulario (para la vista previa
 * antes de guardar). `numero` null = aún sin asignar.
 */
export function presupuestoDesdeFormulario(form, { emisor, numero = null, anio = null } = {}) {
  const payload = payloadPresupuesto(form);
  const validez = Number.isInteger(payload.validez_dias) ? payload.validez_dias : 7;
  const valido = /^\d{4}-\d{2}-\d{2}$/.test(form.fecha || '') ? sumarDiasIso(form.fecha, validez) : '';
  const t = totalesFormulario(form);
  return {
    ...payload,
    numero,
    anio: anio ?? (Number(String(form.fecha).slice(0, 4)) || null),
    valido_hasta: valido,
    validez_dias: validez,
    emisor: emisor || {},
    lineas: payload.lineas.map(l => ({ ...l, importe: Number.isFinite(l.importe) ? l.importe : 0 })),
    base: t.base, cuota_iva: t.cuota, total: t.total,
  };
}

// ── El documento: lo que pintan la vista y el PDF ──────────────────────────

/**
 * Los dos logos (v73). Solo cambia la imagen: el emisor y la numeración PR son
 * los mismos. `ratio` = ancho / alto del JPEG de public/logos (recortado a 200 px de alto).
 */
export const LOGO_DEFECTO = 'vapss';
export const LOGOS_PRESUPUESTO = {
  vapss: { clave: 'vapss', etiqueta: 'VAPSS', fichero: 'logos/logo-vapss.jpg', ratio: 329 / 200 },
  viana: { clave: 'viana', etiqueta: 'Viana Alonso', fichero: 'logos/logo-viana.jpg', ratio: 389 / 200 },
};

/** La clave del logo; cualquier cosa que no sea uno de los dos, el de por defecto. */
export function claveLogo(v) {
  return Object.hasOwn(LOGOS_PRESUPUESTO, v) ? v : LOGO_DEFECTO;
}

export const logoPresupuesto = (v) => LOGOS_PRESUPUESTO[claveLogo(v)];

/**
 * Sellos de calidad de la empresa (ZENIT, los de vapss.net/certificaciones-…): salen en
 * la cabecera de TODOS los presupuestos, sea cual sea el logo. No se guardan en BD.
 */
export const SELLOS_CALIDAD = [
  { clave: 'iso-9001', etiqueta: 'ISO 9001, empresa certificada por ZENIT', fichero: 'logos/sello-iso-9001.jpg', ratio: 400 / 312 },
  { clave: 'une-179002', etiqueta: 'UNE 179002, empresa certificada por ZENIT', fichero: 'logos/sello-une-179002.jpg', ratio: 400 / 312 },
];

/** Protección de datos, en letra pequeña al final. Texto literal de la empresa: no se retoca. */
export const TEXTO_PROTECCION_DATOS = 'De acuerdo con el Reglamento Europeo de Protección de Datos (UE) 2016/679, '
  + 'la Ley Orgánica 3/2018 de Protección de Datos Personales y Garantía de Derechos Digitales y la LSSICE, '
  + 'informamos que los datos de carácter personal recogidos, incluyendo direcciones de correo electrónico, '
  + 'forman parte de archivos propiedad de VAP SERVICIOS SANITARIOS, S.L. con la finalidad de atender la gestión '
  + 'interna de la actividad y facilitar el desarrollo de los servicios solicitados y/o contratados. Los interesados '
  + 'podrán solicitar la información adicional disponible sobre tratamiento de datos personales y ejercitar sus '
  + 'derechos respecto de sus datos en Calle de la Calidad, 18 Bloque 4 Nave 9 – 28906 – Getafe (Madrid)';

const unir = (...partes) => partes.map(x => String(x ?? '').trim()).filter(Boolean).join(' · ');

function fechasServicio(ini, fin) {
  if (!ini) return '';
  const a = fmtFechaIso(ini);
  if (!fin || fin === ini) return a;
  const b = fmtFechaIso(fin);
  return ini.slice(0, 4) === fin.slice(0, 4) ? `${a.slice(0, 5)} – ${b}` : `${a} – ${b}`;
}

/**
 * El presupuesto ya compuesto para pintar. Sin CIF o dirección de la empresa,
 * esas líneas no salen (nunca «[pendiente]»); un cliente anonimizado queda
 * solo con razón social, documento y dirección.
 */
export function documentoPresupuesto(p, hoyIso) {
  void hoyIso;
  const em = p.emisor || {};
  const numero = p.numero ? numeroPresupuesto(p.numero, p.anio) : null;
  const numeroTexto = numero || 'PR (se asigna al guardar)';

  const emisor = {
    nombre: em.nombre || '',
    lineas: [
      em.cif ? `CIF ${em.cif}` : '',
      em.direccion || '',
      unir(em.email, em.telefono),
    ].filter(Boolean),
  };

  const cliente = {
    nombre: p.cliente_nombre || '',
    lineas: [
      p.cliente_documento ? `${etiquetaDocumento(p.cliente_tipo_documento, p.cliente_documento)} ${p.cliente_documento}` : '',
      unir(p.cliente_contacto, p.cliente_cargo),
      p.cliente_email || '',
      unir(p.cliente_telefono, p.cliente_web),
      p.cliente_direccion || '',
    ].filter(Boolean),
  };

  const resumenItems = [
    ['Servicio', p.servicio || ''],
    ['Lugar', p.lugar || ''],
    ['Fecha', fechasServicio(String(p.servicio_fecha ?? '').slice(0, 10), String(p.servicio_fecha_fin ?? '').slice(0, 10))],
    ['Horario', p.servicio_horario || ''],
  ].filter(([, v]) => String(v).trim() !== '').map(([etiqueta, valor]) => ({ etiqueta, valor }));

  const lineas = (p.lineas || []).map(l => ({
    concepto: l.concepto || '',
    detalle: l.detalle || '',
    unidades: fmtNumero(l.unidades),
    horas: fmtNumero(l.horas),
    importe: fmtEuros(l.importe),
  }));

  const exento = p.iva_porcentaje === null || p.iva_porcentaje === undefined;
  const ivaTxt = exento ? '' : fmtNumero(p.iva_porcentaje);
  const totales = {
    base: fmtEuros(p.base),
    ivaEtiqueta: exento ? 'IVA' : `IVA ${ivaTxt} %`,
    iva: exento ? 'Exento' : fmtEuros(p.cuota_iva),
    total: fmtEuros(p.total),
  };

  const pagoFilas = [
    ['Medio', em.pago_medio], ['Banco', em.pago_banco], ['IBAN', fmtIban(em.pago_iban)],
    ['Titular', em.pago_titular],
  ].filter(([, v]) => String(v ?? '').trim() !== '').map(([etiqueta, valor]) => ({ etiqueta, valor, mono: etiqueta === 'IBAN' }));
  const cuando = String(p.pago_cuando ?? '').trim();
  const pago = pagoFilas.length || cuando
    ? [
      ...pagoFilas,
      ...(numero ? [{ etiqueta: 'Concepto', valor: numero }] : []),
      ...(cuando ? [{ etiqueta: 'Cuándo', valor: cuando }] : []),
    ]
    : null;

  const condiciones = (p.condiciones || []).map(c => ({
    titulo: c.titulo || '',
    texto: String(c.texto || '')
      .replace(/\{validez_dias\}/g, String(p.validez_dias ?? ''))
      .replace(/\{numero\}/g, numeroTexto),
  }));

  return {
    numero: numeroTexto,
    fecha: fmtFechaIso(p.fecha),
    validoHasta: fmtFechaIso(p.valido_hasta),
    emisor,
    cliente,
    resumen: resumenItems.length ? resumenItems : null,
    descripcion: String(p.descripcion ?? '').trim() || null,
    lineas,
    totales,
    pago,
    condiciones,
    logo: logoPresupuesto(p.logo),
    sellos: SELLOS_CALIDAD,
    aceptacion: `Acepto el presupuesto ${numeroTexto} y sus condiciones.`,
    proteccionDatos: TEXTO_PROTECCION_DATOS,
    pie: unir(em.nombre, em.web, em.email, em.telefono),
  };
}

// ── Del presupuesto aceptado al trabajo (v70, §2.17) ───────────────────────

const DESCRIPCION_TRABAJO_MAX = 5000; // el tope de `descripcion` en trabajos.routes.js

/**
 * Lo que el formulario «Nuevo trabajo» recibe de un presupuesto aceptado.
 * Devuelve `{ inicial, referencia }`:
 *  - `inicial`: valores ya puestos. La salida y la vuelta a base quedan VACÍAS a
 *    propósito (el servicio del presupuesto no es la salida de la ambulancia).
 *  - `referencia`: lo que se enseña al lado, para guiar esas horas.
 * La descripción lleva el texto del presupuesto, su número, la razón social y lo
 * contratado. NUNCA contacto, correo, teléfono ni importes: la ve todo el equipo.
 */
export function trabajoDesdePresupuesto(p) {
  const numero = numeroPresupuesto(p.numero, p.anio);
  const razon = String(p.cliente_nombre ?? '').trim();
  const lineas = (p.lineas || []).map((l) => {
    const uds = l.unidades === null || l.unidades === undefined || l.unidades === '' ? null : Number(l.unidades);
    const detalle = String(l.detalle ?? '').replace(/\s*\n\s*/g, ' ').trim();
    return `${uds ? `${uds} × ` : ''}${String(l.concepto ?? '').trim()}${detalle ? ` — ${detalle}` : ''}`;
  });
  const partes = [
    String(p.descripcion ?? '').trim(),
    `Presupuesto ${numero}${razon ? ` · ${razon}` : ''}${lineas.length ? `\n${lineas.map(l => `- ${l}`).join('\n')}` : ''}`,
  ].filter(Boolean);
  let descripcion = partes.join('\n\n');
  if (descripcion.length > DESCRIPCION_TRABAJO_MAX) descripcion = `${descripcion.slice(0, DESCRIPCION_TRABAJO_MAX - 1)}…`;

  const horario = leerHorarioTexto(p.servicio_horario);
  const ini = String(p.servicio_fecha ?? '').slice(0, 10);
  const fin = String(p.servicio_fecha_fin ?? '').slice(0, 10);
  const variosDias = !!ini && !!fin && fin > ini;
  return {
    inicial: {
      nombre: String(p.servicio ?? '').trim() || razon,
      tipo: 'cobertura_evento',
      ubicacion: String(p.lugar ?? '').trim(),
      descripcion,
      previsto: true,
      evento_desde: horario?.desde || '',
      evento_hasta: horario?.hasta || '',
    },
    referencia: {
      numero,
      fechas: !ini ? '' : variosDias ? `${fmtFechaIso(ini).slice(0, 5)} – ${fmtFechaIso(fin)}` : fmtFechaIso(ini),
      horario: String(p.servicio_horario ?? '').trim(),
      varios_dias: variosDias,
      conceptos: lineas,
    },
  };
}
