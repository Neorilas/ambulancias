/**
 * scripts/espejos.test.mjs
 *
 * Reglas copiadas a mano entre backend (CommonJS) y frontend (ESM). Este test
 * importa LAS DOS copias y compara datos y comportamiento: si alguien cambia
 * una y no la otra, se pone en rojo y no se despliega ninguno de los dos lados
 * (corre en el job `comprobar` de deploy-backend.yml y en el `build` de
 * deploy-frontend.yml).
 *
 * Sin dependencias: `node --test scripts/espejos.test.mjs` desde la raíz del
 * repo, sin `npm ci`. Por eso solo importa módulos PUROS de los dos lados:
 *   - backend: nada que acabe pidiendo `config/database`, `logger.utils` ni un
 *     paquete de node_modules (en el job del frontend no hay backend/node_modules).
 *   - frontend: nada que importe `dateUtils.js` (date-fns) ni React (en el job
 *     del backend no hay frontend/node_modules).
 * Si una regla compartida vive en un módulo con dependencias, se saca su dato
 * a `config/constants.js` / `utils/constants.js` (como MAX_TRAMOS y
 * FLOTA_ESTADOS) o la función pura a un util sin dependencias.
 *
 * Fuera, a propósito (MAPA_CODIGO.md §8, «Una regla que comparten backend y
 * frontend»): `finEventoPrevisto` y `rolEnAsignacion` (el lado del backend vive
 * en asignaciones.controller.js, que pide BD) y el comportamiento de
 * errorHorario/leerHorario (formas de entrada distintas; solo se compara el tope).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const requireBack = createRequire(new URL('../backend/package.json', import.meta.url));
const front = (ruta) => import(new URL(`../frontend/src/${ruta}`, import.meta.url));

const bC   = requireBack('./src/config/constants.js');
const bKm  = requireBack('./src/utils/km.utils.js');
const bMot = requireBack('./src/utils/motivo.utils.js');
const bMap = requireBack('./src/utils/mapas.utils.js');
const bMat = requireBack('./src/utils/matricula.utils.js');
const bFlo = requireBack('./src/utils/flota.utils.js');
const bRol = requireBack('./src/middleware/roles.middleware.js');
const bCmp = requireBack('./src/services/comprobacionesFin.service.js');
const bGas = requireBack('./src/utils/gastoTexto.utils.js');
const bGm  = requireBack('./src/utils/gastoMaterial.js');
const bPre = requireBack('./src/utils/presupuestos.utils.js');
const bTel = requireBack('./src/utils/telefono.utils.js');

const fC   = await front('utils/constants.js');
const fKm  = await front('utils/kmUtils.js');
const fMot = await front('utils/motivo.js');
const fMap = await front('utils/mapas.js');
const fMat = await front('utils/matricula.js');
const fCmp = await front('utils/comprobacionesFin.js');
const fGas = await front('utils/gastoServicio.js');
const fPre = await front('utils/presupuestos.js');
const fTel = await front('utils/telefono.js');

const ordenado = (lista) => [...lista].sort();
const claves = (tipos) => tipos.map(t => t.key);

describe('constantes', () => {
  test('ROLES', () => assert.deepEqual(fC.ROLES, bC.ROLES));
  test('PERMISSIONS', () => assert.deepEqual(fC.PERMISSIONS, bC.PERMISSIONS));
  test('PERMISOS_SIN_MANDO', () => assert.deepEqual(fC.PERMISOS_SIN_MANDO, bC.PERMISOS_SIN_MANDO));
  test('TRABAJO_ESTADOS', () => assert.deepEqual(fC.TRABAJO_ESTADOS, bC.TRABAJO_ESTADOS));
  test('TRABAJO_TIPOS', () => assert.deepEqual(fC.TRABAJO_TIPOS, bC.TRABAJO_TIPOS));

  test('cada tipo y cada estado de trabajo tiene su texto en pantalla', () => {
    // Mismo orden: TrabajoForm y el filtro de TrabajoList pintan las <option> en el de TRABAJO_TIPOS
    assert.deepEqual(Object.keys(fC.TIPO_LABELS), Object.values(bC.TRABAJO_TIPOS));
    assert.deepEqual(ordenado(Object.keys(fC.ESTADO_LABELS)), ordenado(Object.values(bC.TRABAJO_ESTADOS)));
    assert.deepEqual(ordenado(Object.keys(fC.ESTADO_COLORS)), ordenado(Object.values(bC.TRABAJO_ESTADOS)));
  });

  test('fotos: tipos y orden de inicio, fin y general', () => {
    assert.deepEqual(claves(fC.IMAGEN_TIPOS_INICIO), bC.IMAGEN_TIPOS_INICIO);
    assert.deepEqual(claves(fC.IMAGEN_TIPOS_FIN), bC.IMAGEN_TIPOS_FIN);
    assert.deepEqual(claves(fC.IMAGEN_TIPOS_GENERAL), bC.IMAGEN_TIPOS_GENERAL);
    // Todo tipo del ENUM (incluido el histórico 'niveles_liquidos') tiene nombre en pantalla
    assert.deepEqual(ordenado(Object.keys(fC.IMAGEN_TIPO_BY_KEY)), ordenado(bC.IMAGEN_TIPOS));
  });

  test('minutos y umbrales', () => {
    assert.equal(fC.INICIO_ANTICIPADO_MAX_MINUTOS, bC.INICIO_ANTICIPADO_MAX_MINUTOS);
    // Mismo número, distinto nombre: el backend usa INICIO_TARDIO_MINUTOS en finalizarJornada
    assert.equal(fC.FIN_JORNADA_ANTICIPADO_MINUTOS, bC.INICIO_TARDIO_MINUTOS);
    assert.equal(fC.MANTENIMIENTO_INTERVALO_KM, bC.MANTENIMIENTO_INTERVALO_KM);
    assert.equal(fC.MANTENIMIENTO_AVISO_KM, bC.MANTENIMIENTO_AVISO_KM);
    assert.equal(fC.MAX_TRAMOS, bC.MAX_TRAMOS);
  });

  test('chat', () => {
    assert.equal(fC.CHAT_TEXTO_MAX, bC.CHAT_TEXTO_MAX);
    assert.equal(fC.CHAT_PAGINA, bC.CHAT_PAGINA);
    assert.equal(fC.CHAT_ARCHIVO_DIAS, bC.CHAT_ARCHIVO_DIAS);
  });

  test('medicación: tipos de dosis y de movimiento, con su texto en pantalla', () => {
    assert.deepEqual(fC.TIPOS_DOSIS, bC.TIPOS_DOSIS);
    assert.deepEqual(fC.TIPOS_MOV_MEDICACION, bC.TIPOS_MOV_MEDICACION);
    assert.deepEqual(Object.keys(fC.TIPO_DOSIS_LABELS), bC.TIPOS_DOSIS);
    assert.deepEqual(Object.keys(fC.TIPO_MOV_MEDICACION_LABELS), bC.TIPOS_MOV_MEDICACION);
  });

  test('ropa: tallas y tipos de movimiento, con su texto en pantalla', () => {
    assert.deepEqual(fC.TALLAS_ROPA, bC.TALLAS_ROPA);
    assert.deepEqual(fC.TIPOS_MOV_ROPA, bC.TIPOS_MOV_ROPA);
    assert.deepEqual(Object.keys(fC.TIPO_MOV_ROPA_LABELS), bC.TIPOS_MOV_ROPA);
  });

  test('presupuestos: estados, topes y tipos de documento', () => {
    assert.deepEqual(fC.PRESUPUESTO_ESTADOS, bC.PRESUPUESTO_ESTADOS);
    assert.deepEqual(fC.TIPOS_DOCUMENTO_CLIENTE, bC.TIPOS_DOCUMENTO_CLIENTE);
    for (const k of ['PRESUPUESTO_PREFIJO', 'PRESUPUESTO_VALIDEZ_DIAS', 'PRESUPUESTO_MAX_LINEAS',
      'PRESUPUESTO_NUMERO_MAX', 'PRESUPUESTO_RETENCION_MESES']) {
      assert.equal(fC[k], bC[k], k);
    }
    // El texto en pantalla: los 4 guardados y el calculado
    assert.deepEqual(Object.keys(fC.PRESUPUESTO_ESTADO_LABELS), [...bC.PRESUPUESTO_ESTADOS, 'caducado']);
    // El número usa el mismo prefijo en las dos copias
    assert.equal(bPre.numeroPresupuesto(1, 2026).startsWith(`${bC.PRESUPUESTO_PREFIJO} `), true);
  });

  test('postulantes: estados, con su texto en pantalla', () => {
    assert.deepEqual(fC.POSTULANTE_ESTADOS, bC.POSTULANTE_ESTADOS);
    assert.deepEqual(Object.keys(fC.POSTULANTE_ESTADO_LABELS), bC.POSTULANTE_ESTADOS);
    assert.deepEqual(fC.POSTULANTE_PERFILES, bC.POSTULANTE_PERFILES);
    assert.deepEqual(Object.keys(fC.POSTULANTE_PERFIL_LABELS), bC.POSTULANTE_PERFILES);
    assert.deepEqual(fC.POSTULANTE_TIPOS_CARNET, bC.POSTULANTE_TIPOS_CARNET);
    assert.deepEqual(fC.POSTULANTE_FILTROS_CARNET, bC.POSTULANTE_FILTROS_CARNET);
    assert.deepEqual(Object.keys(fC.POSTULANTE_FILTRO_CARNET_LABELS), bC.POSTULANTE_FILTROS_CARNET);
  });

  test('estados del mapa de flota', () => assert.deepEqual(fC.FLOTA_ESTADOS, bFlo.ESTADOS));
});

describe('roles: personal de campo sin mando', () => {
  test('esOperacional (front) = isOperacional (back) para permisos y roles combinados', () => {
    const conjuntos = [
      [], ['trabajo_de_campo'], ['trabajo_de_campo', 'manage_trabajos'],
      ['trabajo_de_campo', 'ver_panel_gestion'], ['manage_users'],
    ];
    for (const permissions of conjuntos) {
      for (const roles of [[], ['tecnico'], ['superadmin'], ['superadmin', 'tecnico'], ['rol_inventado']]) {
        const user = { roles, permissions };
        assert.equal(fC.esOperacional(user), bRol.isOperacional(user),
          `roles: ${roles.join(',') || '(ninguno)'}; permisos: ${permissions.join(',') || '(ninguno)'}`);
      }
    }
    assert.equal(fC.esOperacional(undefined), bRol.isOperacional({}));
    assert.equal(fC.esOperacional({ roles: ['tecnico'] }), bRol.isOperacional({ roles: ['tecnico'] }));
  });

  test('tieneRolDeCampo solo mira el permiso trabajo_de_campo (ni el rol ni el superadmin)', () => {
    assert.equal(bRol.tieneRolDeCampo({ roles: ['tecnico'], permissions: [] }), false);
    assert.equal(bRol.tieneRolDeCampo({ roles: ['superadmin'], permissions: [] }), false);
    assert.equal(bRol.tieneRolDeCampo({ roles: [], permissions: ['trabajo_de_campo'] }), true);
    assert.equal(bRol.tieneRolDeCampo({ roles: ['rol_inventado'], permissions: ['trabajo_de_campo'] }), true);
  });
});

describe('km: lo que el frontend manda y el backend acepta', () => {
  // Lo que hace el backend con un km que llega en el body:
  // customSanitizer(limpiarMilesKm).isInt({ min: 0 }). La regex es la de
  // validator.isInt con sus opciones por defecto (allow_leading_zeroes): no se
  // importa validator para no depender de backend/node_modules.
  const aceptaBackend = (valor) => {
    const limpio = bKm.limpiarMilesKm(valor);
    return /^[-+]?[0-9]+$/.test(String(limpio)) && Number(limpio) >= 0 ? Number(limpio) : null;
  };

  const IGUALES = ['45.000', '1.234.567', '45000', ' 45.000 ', '0', '007', '+5',
    '4.5', '45.5', '1.000.00', '12,5', 'abc', '', '-3', 45000, -3, 4.5];
  for (const valor of IGUALES) {
    test(`${JSON.stringify(valor)}`, () => assert.equal(fKm.parseKm(valor), aceptaBackend(valor)));
  }

  // DIFERENCIAS QUE YA EXISTEN (docs/planes/espejos-front-back.md): el frontend
  // convierte con Number() y acepta lo que el backend rechazaría si le llegara
  // el texto. Como el frontend manda el NÚMERO, el backend lo guarda. Pendiente
  // de decisión del usuario; mientras, el test las fija para que no crezcan.
  const DIFERENCIAS = [
    ['   ', 0], ['5.0', 5], ['1e3', 1000], ['0x1A', 26],
  ];
  for (const [valor, front] of DIFERENCIAS) {
    test(`diferencia conocida ${JSON.stringify(valor)}`, () => {
      assert.equal(fKm.parseKm(valor), front);
      assert.equal(aceptaBackend(valor), null);
    });
  }
});

describe('motivo de fin anticipado', () => {
  test('mismo mínimo', () => assert.equal(fMot.MOTIVO_MIN_CARACTERES, bMot.MOTIVO_MIN_CARACTERES));
  const CASOS = [undefined, null, 42, '', '    ', 'hola', 'aaaaa', 'a a a a a', 'aaaaA', '11111',
    '  ab  ', 'abcde', 'ÁáÁáÁ', 'ñññññ', 'Se puso enfermo el paciente', 'ab ab'];
  for (const motivo of CASOS) {
    test(`${JSON.stringify(motivo)}`, () => assert.equal(fMot.errorMotivo(motivo), bMot.errorMotivo(motivo)));
  }
});

describe('enlace de Google Maps', () => {
  test('mismo largo máximo', () => assert.equal(fMap.MAX_ENLACE_MAPS, bMap.MAX_ENLACE_MAPS));
  const CASOS = [
    'https://maps.app.goo.gl/abc123', 'https://goo.gl/maps/abc', 'https://goo.gl/otra',
    'https://www.google.com/maps/place/Retiro', 'https://google.es/maps', 'https://google.es/mapsx',
    'https://www.google.com/search?q=maps', 'https://maps.google.com/?q=40,-3', 'https://maps.google.es',
    'http://maps.google.com/', 'https://usuario:clave@maps.google.com/', 'https://maps.google.com:8443/',
    'https://maps.google.com.evil.com/', 'https://evil.com/maps', 'javascript:alert(1)', 'no es un enlace',
    '  https://maps.app.goo.gl/abc  ', '', null, 123, `https://maps.google.com/${'x'.repeat(500)}`,
    'HTTPS://MAPS.GOOGLE.COM/',
  ];
  for (const url of CASOS) {
    test(`${JSON.stringify(url).slice(0, 60)}`, () => assert.equal(fMap.esEnlaceGoogleMaps(url), bMap.esEnlaceGoogleMaps(url)));
  }
});

describe('matrícula', () => {
  const CASOS = ['1234BCD', '1234 bcd', '1234-BCD', '1234.bcd', '1234_BCD', '1234AEI', '1234ABC',
    'M1234AB', 'M-1234-AB', 'MA1234', 'M1234', 'ABC1234', '123BCD', '12345BCD', '', '   ',
    null, undefined, 1234, 'UVI-1', 'Ambulancia 1234BCD'];
  for (const valor of CASOS) {
    test(`${JSON.stringify(valor)}`, () => {
      assert.equal(fMat.normalizarMatricula(valor), bMat.normalizarMatricula(valor));
      assert.equal(fMat.esMatricula(valor), bMat.esMatricula(valor));
    });
  }
  // MENSAJE_FORMATO no se compara: cada lado lo escribe para su sitio
  // («va en el campo de arriba» en el formulario, «en el campo Nombre» en la API).
  // extraerMatricula y estaCruzado son solo del backend (lo dice matricula.utils.js).
});

// Comprobaciones al dejar la ambulancia (v62): lo que la pantalla da por
// completo y manda tiene que pasar la validación de la API.
describe('comprobaciones al dejar la ambulancia', () => {
  test('mismas claves comunes y por sitio', () => {
    assert.deepEqual(claves(fCmp.COMPROBACIONES_COMUNES), bCmp.COMUNES);
    assert.deepEqual(Object.fromEntries(Object.entries(fCmp.SITIOS_APARCADA).map(([k, s]) => [k, s.casilla.key])), bCmp.POR_SITIO);
  });
  for (const sitio of Object.keys(fCmp.SITIOS_APARCADA)) {
    test(`todo marcado en ${sitio}: la API lo acepta`, () => {
      const marcadas = Object.fromEntries(fCmp.casillasDe({ aparcada: sitio }).map(c => [c.key, true]));
      const valor = { aparcada: sitio, marcadas };
      assert.equal(fCmp.comprobacionesListas(valor), true);
      assert.equal(bCmp.normalizarComprobaciones(fCmp.cuerpoComprobaciones(valor)).error, undefined);
    });
  }
});

// Gasto durante el servicio (v67): el cierre monta `material_usado` en el
// servidor con las tandas; la pantalla enseña el mismo resumen antes.
describe('gasto durante el servicio', () => {
  const tandas = [
    { material: ' 4 guantes ', medicacion: [
      { lote_id: 2, nombre: 'SUERO FISIOLOGICO', caducidad: null, cantidad: 1 },
      { lote_id: 1, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 1 },
    ] },
    { material: '', medicacion: [
      { lote_id: 1, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 2 },
      { lote_id: 3, nombre: 'ATROPINA', caducidad: '2026-12-31', cantidad: 1, quitada_at: '2026-12-19T10:00:00Z' },
    ] },
  ];
  test('mismo texto del cierre', () => {
    assert.equal(fGas.textoGasto(tandas), bGas.textoGasto(tandas));
    assert.equal(fGas.textoGasto([]), bGas.textoGasto([]));
  });
  test('misma caducidad y mismo total', () => {
    for (const c of ['2027-03-31', null]) assert.equal(fGas.textoCaducidad(c), bGas.textoCaducidad(c));
    assert.deepEqual(fGas.totalMedicacion(tandas), bGas.totalMedicacion(tandas));
  });
  test('mismo «Sin gasto de material»', () => {
    assert.equal(fGas.SIN_GASTO, bGm.SIN_GASTO);
  });
  // Botiquines (v68): el texto del cierre no lleva lo del botiquín, y los
  // totales se suman por (botiquín, lote)
  const conBotiquin = [
    ...tandas,
    { material: '3 gasas', botiquin_id: 4, botiquin_nombre: 'Carreras', medicacion: [], botiquin: [
      { lote_id: 8, nombre: 'Gasas', caducidad: null, cantidad: 3 },
      { lote_id: 9, nombre: 'Venda', caducidad: '2028-01-31', cantidad: 1, quitada_at: '2026-12-19T10:00:00Z' },
    ] },
    { material: '', botiquin_id: 4, botiquin_nombre: 'Carreras', medicacion: [], botiquin: [{ lote_id: 8, nombre: 'Gasas', caducidad: null, cantidad: 2 }] },
    { material: '', botiquin_id: 5, botiquin_nombre: 'Kickboxing', medicacion: [], botiquin: [{ lote_id: 8, nombre: 'Gasas', caducidad: null, cantidad: 4 }] },
  ];
  test('con tandas de botiquín: mismo texto (sin ellas) y mismo total por botiquín', () => {
    assert.equal(fGas.textoGasto(conBotiquin), bGas.textoGasto(conBotiquin));
    assert.equal(fGas.textoGasto(conBotiquin), bGas.textoGasto(tandas));
    assert.equal(fGas.textoGasto(conBotiquin.slice(2)), '');
    assert.deepEqual(fGas.totalBotiquin(conBotiquin), bGas.totalBotiquin(conBotiquin));
    assert.deepEqual(fGas.totalBotiquin(conBotiquin).map(l => [l.botiquin_nombre, l.lote_id, l.cantidad]),
      [['Carreras', 8, 5], ['Kickboxing', 8, 4]]);
  });
});

// Presupuestos (v69): importes, número y documento del cliente. Lo que valida
// el formulario tiene que ser lo mismo que acepta la API.
describe('presupuestos', () => {
  const importes = [0, 1, 2.5, 100, 1000, 1234.56, 0.1 + 0.2, -50.25, 999999.99, '12,5'.replace(',', '.')];
  for (const iva of [null, undefined, 0, 7.5, 10, 21]) {
    test(`totales con IVA ${iva}`, () => {
      const lineas = importes.map(importe => ({ importe }));
      assert.deepEqual(fPre.totalesPresupuesto(lineas, iva), bPre.totalesPresupuesto(lineas, iva));
    });
  }
  test('céntimos: igual, y lanza con lo que no es un número', () => {
    for (const v of [0, 1.005, '3.10', -2.499, 19.99]) assert.equal(fPre.aCentimos(v), bPre.aCentimos(v));
    assert.throws(() => fPre.aCentimos('abc'));
    assert.throws(() => bPre.aCentimos('abc'));
  });
  test('número, validez y años editables', () => {
    assert.equal(fPre.numeroPresupuesto(311, 2026), bPre.numeroPresupuesto(311, 2026));
    assert.equal(bPre.numeroPresupuesto(311, 2026), 'PR 311/2026');
    for (const [f, d] of [['2026-12-18', 7], ['2026-12-31', 1], ['2028-02-28', 1], ['2026-03-01', -1], ['2026-01-01', 365]]) {
      assert.equal(fPre.sumarDiasIso(f, d), bPre.sumarDiasIso(f, d));
    }
    assert.equal(bPre.sumarDiasIso('2026-12-18', 7), '2026-12-25');
    assert.deepEqual(fPre.aniosContadorEditables('2026-12-20'), bPre.aniosContadorEditables('2026-12-20'));
    assert.deepEqual(bPre.aniosContadorEditables('2026-12-20'), [2026, 2027]);
  });

  const DOCUMENTOS = [
    ['dni', '12345678Z'], ['dni', '12345678A'], ['dni', ' 12.345.678-z '], ['dni', 'X1234567L'], ['dni', 'X1234567A'],
    ['dni', 'Y1234567X'], ['dni', 'Z1234567R'], ['dni', '1234567Z'], ['dni', ''], ['dni', 'B12345674'],
    ['cif', 'B12345674'], ['cif', 'A58818501'], ['cif', 'B12345678'], ['cif', 'B-12.345.674'], ['cif', 'P1234567D'],
    ['cif', 'P12345674'], ['cif', 'Q2826000H'], ['cif', 'X1234567L'], ['cif', 'B1234567'], ['cif', ''],
    ['cif', 'GB123456789'], ['cif', 'I12345674'], ['cif', null], ['dni', undefined],
  ];
  for (const [tipo, doc] of DOCUMENTOS) {
    for (const extranjero of [false, true]) {
      test(`documento ${tipo} ${JSON.stringify(doc)} extranjero=${extranjero}`, () => {
        assert.equal(fPre.errorDocumento(tipo, doc, extranjero), bPre.errorDocumento(tipo, doc, extranjero));
        assert.equal(fPre.normalizarDocumento(doc), bPre.normalizarDocumento(doc));
        assert.equal(fPre.etiquetaDocumento(tipo, doc), bPre.etiquetaDocumento(tipo, doc));
      });
    }
  }
  const HORARIOS = ['16:30 – 21:30', '16:30-21:30', '16.30 a 21.30', 'de 16:30 a 21:30', '8:05 - 9:00 h', '00:00-23:59',
    '24:00-25:00', '16:60-17:00', '16:30', 'por la tarde', '', null, undefined, '16 a 21', 'de 16:30 hasta 21:30'];
  for (const h of HORARIOS) {
    test(`leerHorarioTexto ${JSON.stringify(h)}`, () => {
      assert.deepEqual(fPre.leerHorarioTexto(h), bPre.leerHorarioTexto(h));
    });
  }
  test('leerHorarioTexto: formatos conocidos', () => {
    assert.deepEqual(bPre.leerHorarioTexto('de 16.30 a 21.30'), { desde: '16:30', hasta: '21:30' });
    assert.deepEqual(bPre.leerHorarioTexto('8:05-9:00'), { desde: '08:05', hasta: '09:00' });
    assert.equal(bPre.leerHorarioTexto('24:00-25:00'), null);
  });
  test('documentos de ejemplo conocidos', () => {
    assert.equal(bPre.errorDocumento('dni', '12345678Z', false), null);
    assert.notEqual(bPre.errorDocumento('dni', '12345678A', false), null);
    assert.equal(bPre.errorDocumento('dni', 'X1234567L', false), null);
    assert.equal(bPre.errorDocumento('cif', 'B12345674', false), null);
    assert.equal(bPre.errorDocumento('cif', 'A58818501', false), null);
    assert.notEqual(bPre.errorDocumento('cif', 'B12345678', false), null);
    assert.equal(bPre.errorDocumento('cif', 'GB123456789', true), null);
  });
});

describe('teléfono de contacto del trabajo (v75)', () => {
  test('mismo largo máximo', () => assert.equal(fTel.MAX_TELEFONO_CONTACTO, bTel.MAX_TELEFONO_CONTACTO));
  const casos = ['600 12 34 56', '+34 91-123-45-67', '(91) 123.45.67', '600123', '60012', '', '   ',
                 '600 12 34 56 ext 3', 'llamar a Ana', '+'.padEnd(31, '1'), '1'.repeat(30), null, undefined, 600123456];
  for (const v of casos) {
    test(JSON.stringify(v ?? String(v)), () => assert.equal(fTel.esTelefonoContacto(v), bTel.esTelefonoContacto(v)));
  }
  test('casos conocidos', () => {
    assert.equal(bTel.esTelefonoContacto('600 12 34 56'), true);
    assert.equal(bTel.esTelefonoContacto('60012'), false);
    assert.equal(bTel.esTelefonoContacto('llamar a Ana'), false);
    assert.equal(fTel.enlaceTelefono('+34 600-12-34-56'), 'tel:+34600123456');
    assert.equal(fTel.enlaceTelefono('(91) 123 45 67'), 'tel:911234567');
  });
});
