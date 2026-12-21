'use strict';

/**
 * Tests de controllers/presupuestos.controller.js (+ services/presupuestos.service.js).
 *
 * Lo que importa: la numeración (LAST_INSERT_ID en la MISMA conexión, el año
 * de la fecha, el contador que no baja de `max_usado`), una ficha por
 * documento, los totales recalculados en el backend, el aceptado que no se
 * edita, el borrador como único borrable y que la auditoría NUNCA lleve
 * contacto, cargo, email ni teléfono.
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const { fechaEnEspana } = require('../../../utils/fecha.utils');
const ctrl = require('../../../controllers/presupuestos.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const ADMIN = { id: 67, username: 'fjtamayo', roles: ['administrador'], permissions: ['gestionar_presupuestos'] };
const HOY = fechaEnEspana();
const ANIO = Number(HOY.slice(0, 4));

const AJUSTES = {
  empresa_nombre: 'VAP Servicios Sanitarios S.L.U.', empresa_cif: null, empresa_direccion: null,
  empresa_email: 'info@vapss.net', empresa_telefono: '626 704 054', empresa_web: 'vapss.net',
  pago_medio: 'Transferencia bancaria', pago_banco: 'BBVA', pago_iban: 'ES68 0182 2256 3902 0157 7900',
  pago_titular: 'VAP Servicios Sanitarios S.L.U.', pago_cuando: 'Por adelantado', validez_dias: 7,
  condiciones_defecto: [{ titulo: 'Validez', texto: '{validez_dias} días' }],
};

const CUERPO = {
  cliente_tipo_documento: 'cif', cliente_documento: 'gb 123-456-789', cliente_documento_extranjero: true,
  cliente_nombre: 'Corotana Commercial Ltd', cliente_contacto: 'Reba Minett', cliente_cargo: 'Operaciones',
  cliente_email: 'secreto@cliente.com', cliente_telefono: '+44 7838 641771', cliente_web: 'lanternfestivalglobal.com',
  fecha: HOY, validez_dias: 7, servicio: 'Preventivo', lugar: 'Oasiz Madrid',
  servicio_fecha: '2027-02-13', servicio_horario: '16:30 – 21:30',
  lineas: [
    { concepto: 'Ambulancia UVI móvil como SVB', detalle: 'Dotación: 2 TES', unidades: 1, horas: 5, importe: 400 },
    { concepto: 'Vehículo de coordinación', unidades: 3, horas: 5, importe: 300 },
    { concepto: 'Equipo de medios acuáticos', unidades: 2, horas: 5, importe: 300 },
  ],
  iva_porcentaje: null,
  condiciones: [{ titulo: 'Validez', texto: '{validez_dias} días' }],
};

/**
 * BD simulada. `conn` y `query` comparten manejador pero se anotan aparte: así
 * se comprueba qué fue dentro de la transacción. `r` sobrescribe respuestas
 * (fragmento de SQL → resultado o función).
 */
function montarBD(r = {}) {
  const dentro = [];
  const fuera = [];
  const responder = (sql, params) => {
    for (const [fragmento, valor] of Object.entries(r)) {
      if (sql.includes(fragmento)) return typeof valor === 'function' ? valor(sql, params) : valor;
    }
    if (sql.includes('FROM presupuesto_ajustes')) return [[AJUSTES]];
    if (sql.includes('SELECT LAST_INSERT_ID() AS id')) return [[{ id: 7 }]];
    if (sql.includes('SELECT LAST_INSERT_ID() AS n')) return [[{ n: 312 }]];
    if (sql.includes('INSERT INTO presupuestos')) return [{ insertId: 50 }];
    if (sql.includes('FROM presupuestos p WHERE p.id = ?')) {
      return [[{ id: 50, anio: ANIO, numero: 312, estado: 'borrador', condiciones: [], emisor: {}, validez_dias: 7 }]];
    }
    return [[]];
  };
  const conn = { query: jest.fn(async (sql, params) => { dentro.push({ sql, params }); return responder(sql, params); }) };
  query.mockReset();
  query.mockImplementation(async (sql, params) => { fuera.push({ sql, params }); return responder(sql, params); });
  transaction.mockReset();
  transaction.mockImplementation(async (cb) => cb(conn));
  return { dentro, fuera, conn };
}

const sqlDe = (llamadas, fragmento) => llamadas.find(c => c.sql.includes(fragmento));
const auditorias = (accion) => logAudit.mock.calls.map(c => c[0]).filter(a => a.action === accion);

async function llamar(fn, reqExtra = {}) {
  const req = mockReq({ user: ADMIN, ...reqExtra });
  const res = mockRes();
  const next = mockNext();
  await fn(req, res, next);
  return { res, next, body: res._json };
}

beforeEach(() => {
  logAudit.mockReset();
});

describe('numeración', () => {
  it('crear: el contador y su LAST_INSERT_ID van en la MISMA conexión de la transacción', async () => {
    const { dentro, fuera } = montarBD();
    const { res, body } = await llamar(ctrl.create, { body: CUERPO });
    expect(res.statusCode).toBe(201);
    const alta = sqlDe(dentro, 'INSERT INTO presupuesto_contadores');
    expect(alta.sql).toContain('LAST_INSERT_ID(1)');
    expect(alta.sql).toContain('ultimo = LAST_INSERT_ID(ultimo + 1)');
    // max_usado va DESPUÉS de ultimo: MySQL asigna de izquierda a derecha
    expect(alta.sql.indexOf('ultimo = LAST_INSERT_ID')).toBeLessThan(alta.sql.indexOf('max_usado = GREATEST'));
    expect(sqlDe(dentro, 'SELECT LAST_INSERT_ID() AS n')).toBeDefined();
    expect(fuera.some(c => c.sql.includes('presupuesto_contadores'))).toBe(false);
    expect(body.data.id).toBe(50);
  });

  it('crear: el año del número es el de la fecha del presupuesto', async () => {
    const { dentro } = montarBD();
    await llamar(ctrl.create, { body: { ...CUERPO, fecha: '2027-01-02' } });
    expect(sqlDe(dentro, 'INSERT INTO presupuesto_contadores').params[0]).toBe(2027);
    const ins = sqlDe(dentro, 'INSERT INTO presupuestos');
    expect(ins.params.slice(0, 2)).toEqual([2027, 312]);
  });

  it('crear: valido_hasta = fecha + validez, y nace en borrador con el emisor copiado', async () => {
    const { dentro } = montarBD();
    await llamar(ctrl.create, { body: { ...CUERPO, fecha: '2026-12-18', validez_dias: 7 } });
    const ins = sqlDe(dentro, 'INSERT INTO presupuestos');
    expect(ins.sql).toContain("'borrador'");
    expect(ins.params).toContain('2026-12-25');
    const emisor = JSON.parse(ins.params.find(p => typeof p === 'string' && p.startsWith('{"nombre"')));
    expect(emisor).toMatchObject({ nombre: 'VAP Servicios Sanitarios S.L.U.', cif: null, pago_banco: 'BBVA' });
  });

  it('un documento mal no gasta número', async () => {
    const { dentro } = montarBD();
    const { res, body } = await llamar(ctrl.create, {
      body: { ...CUERPO, cliente_documento_extranjero: false, cliente_documento: 'B12345678' },
    });
    expect(res.statusCode).toBe(400);
    expect(body.message).toMatch(/El CIF no es válido/);
    expect(dentro.some(c => c.sql.includes('presupuesto_contadores'))).toBe(false);
    expect(logAudit).not.toHaveBeenCalled();
  });

  it('un número repetido (ER_DUP_ENTRY) es un 409', async () => {
    montarBD();
    transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
    const { res } = await llamar(ctrl.create, { body: CUERPO });
    expect(res.statusCode).toBe(409);
  });

  it('un fallo inesperado pasa al middleware de errores', async () => {
    montarBD();
    transaction.mockRejectedValueOnce(new Error('se cayó la BD'));
    const { next } = await llamar(ctrl.create, { body: CUERPO });
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });
});

describe('contador (PUT /contadores/:anio)', () => {
  it('311 → el siguiente es 312, con FOR UPDATE y quién lo cambió', async () => {
    const { dentro } = montarBD({
      'FROM presupuesto_contadores WHERE anio = ? FOR UPDATE': [[{ ultimo: 5, max_usado: 0 }]],
      'FROM presupuesto_contadores c': [[{ anio: ANIO, ultimo: 311, max_usado: 0, updated_at: new Date(), updated_by_nombre: 'Ana' }]],
    });
    const { res, body } = await llamar(ctrl.putContador, { params: { anio: String(ANIO) }, body: { ultimo: 311 } });
    expect(res.statusCode).toBe(200);
    expect(body.data.siguiente).toBe(312);
    expect(sqlDe(dentro, 'FOR UPDATE')).toBeDefined();
    const guardado = sqlDe(dentro, 'INSERT INTO presupuesto_contadores');
    expect(guardado.params.slice(0, 3)).toEqual([ANIO, 311, ADMIN.id]);
    expect(auditorias('contador_presupuestos')[0].details).toEqual({ anio: ANIO, antes: 5, despues: 311 });
  });

  it('por debajo de max_usado → 409 y el mensaje lleva el número', async () => {
    montarBD({ 'FOR UPDATE': [[{ ultimo: 312, max_usado: 312 }]] });
    const { res, body } = await llamar(ctrl.putContador, { params: { anio: String(ANIO) }, body: { ultimo: 300 } });
    expect(res.statusCode).toBe(409);
    expect(body.message).toBe(`La app ya ha dado el PR 312/${ANIO}: el último número no puede ser menor que 312`);
    expect(logAudit).not.toHaveBeenCalled();
  });

  it('igual a max_usado → vale', async () => {
    montarBD({
      'FOR UPDATE': [[{ ultimo: 400, max_usado: 312 }]],
      'FROM presupuesto_contadores c': [[{ anio: ANIO, ultimo: 312, max_usado: 312 }]],
    });
    const { res } = await llamar(ctrl.putContador, { params: { anio: String(ANIO) }, body: { ultimo: 312 } });
    expect(res.statusCode).toBe(200);
  });

  it('un año sin fila se puede fijar (sin max_usado que respetar)', async () => {
    const { dentro } = montarBD({ 'FOR UPDATE': [[]], 'FROM presupuesto_contadores c': [[]] });
    const { res } = await llamar(ctrl.putContador, { params: { anio: String(ANIO + 1) }, body: { ultimo: 0 } });
    expect(res.statusCode).toBe(200);
    expect(sqlDe(dentro, 'INSERT INTO presupuesto_contadores').params[1]).toBe(0);
  });

  it('un año que no es el actual ni el siguiente → 400, sin tocar nada', async () => {
    const { dentro } = montarBD();
    const { res, body } = await llamar(ctrl.putContador, { params: { anio: String(ANIO - 1) }, body: { ultimo: 10 } });
    expect(res.statusCode).toBe(400);
    expect(body.message).toBe(`Solo se puede ajustar la numeración de ${ANIO} y ${ANIO + 1}`);
    expect(dentro).toHaveLength(0);
  });

  it('un último número que no es un entero de 0 a 999999 → 400', async () => {
    montarBD();
    for (const ultimo of [-1, 1000000, 'abc', 1.5, undefined]) {
      const { res } = await llamar(ctrl.putContador, { params: { anio: String(ANIO) }, body: { ultimo } });
      expect(res.statusCode).toBe(400);
    }
  });

  it('GET /contadores: el año en curso y el siguiente, con configurado=false si no hay fila', async () => {
    montarBD({ 'FROM presupuesto_contadores c': [[{ anio: ANIO + 1, ultimo: 4, max_usado: 4 }]] });
    const { body } = await llamar(ctrl.getContadores);
    expect(body.data.map(d => [d.anio, d.configurado, d.siguiente])).toEqual([[ANIO, false, 1], [ANIO + 1, true, 5]]);
  });
});

describe('cliente (una ficha por documento)', () => {
  it('documento nuevo o existente: INSERT … ON DUPLICATE KEY con el documento normalizado', async () => {
    const { dentro } = montarBD();
    await llamar(ctrl.create, { body: CUERPO });
    const ficha = sqlDe(dentro, 'INSERT INTO clientes');
    expect(ficha.sql).toContain('ON DUPLICATE KEY UPDATE');
    expect(ficha.sql).toContain('id = LAST_INSERT_ID(id)');
    expect(ficha.sql).toContain('anonimizado_at = NULL');
    expect(ficha.params[1]).toBe('GB123456789');
    const ins = sqlDe(dentro, 'INSERT INTO presupuestos');
    expect(ins.params).toContain(7); // cliente_id de la ficha
  });

  it('CIF con el control mal o DNI con la letra mal → 400', async () => {
    montarBD();
    const cif = await llamar(ctrl.create, { body: { ...CUERPO, cliente_documento_extranjero: false, cliente_documento: 'B12345678' } });
    expect(cif.res.statusCode).toBe(400);
    const dni = await llamar(ctrl.create, {
      body: { ...CUERPO, cliente_tipo_documento: 'dni', cliente_documento_extranjero: false, cliente_documento: '12345678A' },
    });
    expect(dni.res.statusCode).toBe(400);
    expect(dni.body.message).toMatch(/letra del DNI/);
  });

  it('extranjero → vale con solo el formato genérico', async () => {
    montarBD();
    const { res } = await llamar(ctrl.create, { body: CUERPO });
    expect(res.statusCode).toBe(201);
  });

  it('updateCliente con un documento que es de otra ficha → 409', async () => {
    montarBD({
      'FROM clientes c WHERE c.id = ?': [[{ id: 3, documento: 'B12345674', razon_social: 'Mi ficha' }]],
      'SELECT id, razon_social FROM clientes WHERE documento': [[{ id: 9, razon_social: 'Otra SL' }]],
    });
    const { res, body } = await llamar(ctrl.updateCliente, {
      params: { id: '3' },
      body: { tipo_documento: 'cif', documento: 'a58818501', razon_social: 'Mi ficha' },
    });
    expect(res.statusCode).toBe(409);
    expect(body.message).toBe('Ese documento ya es de Otra SL');
  });

  it('updateCliente guarda, no toca presupuestos y audita solo los nombres de los campos', async () => {
    const { fuera } = montarBD({
      'FROM clientes c WHERE c.id = ?': [[{ id: 3, tipo_documento: 'cif', documento: 'B12345674', documento_extranjero: 0, razon_social: 'Mi ficha', email: null }]],
      'SELECT id, razon_social FROM clientes WHERE documento': [[]],
    });
    const { res } = await llamar(ctrl.updateCliente, {
      params: { id: '3' },
      body: { tipo_documento: 'cif', documento: 'B12345674', razon_social: 'Mi ficha SL', email: 'secreto@cliente.com' },
    });
    expect(res.statusCode).toBe(200);
    expect(fuera.some(c => c.sql.includes('UPDATE presupuestos'))).toBe(false);
    const a = auditorias('update_cliente')[0];
    expect(a.details).toEqual({ cliente_id: 3, campos: ['razon_social', 'email'] });
    expect(JSON.stringify(a)).not.toContain('secreto@cliente.com');
  });

  it('updateCliente: un UNIQUE que salta de golpe también es un 409', async () => {
    montarBD({
      'FROM clientes c WHERE c.id = ?': [[{ id: 3, documento: 'B12345674', razon_social: 'Mi ficha' }]],
      'SELECT id, razon_social FROM clientes WHERE documento': [[]],
      'UPDATE clientes SET tipo_documento': () => { throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }); },
    });
    const { res } = await llamar(ctrl.updateCliente, {
      params: { id: '3' }, body: { tipo_documento: 'cif', documento: 'B12345674', razon_social: 'X' },
    });
    expect(res.statusCode).toBe(409);
  });

  it('updateCliente: sin razón social o con documento mal → 400; sin ficha → 404', async () => {
    montarBD({ 'FROM clientes c WHERE c.id = ?': [[]], 'SELECT id, razon_social FROM clientes WHERE documento': [[]] });
    const sinNombre = await llamar(ctrl.updateCliente, { params: { id: '3' }, body: { tipo_documento: 'cif', documento: 'B12345674' } });
    expect(sinNombre.res.statusCode).toBe(400);
    const mal = await llamar(ctrl.updateCliente, { params: { id: '3' }, body: { tipo_documento: 'cif', documento: 'B1', razon_social: 'X' } });
    expect(mal.res.statusCode).toBe(400);
    const no = await llamar(ctrl.updateCliente, { params: { id: '3' }, body: { tipo_documento: 'cif', documento: 'B12345674', razon_social: 'X' } });
    expect(no.res.statusCode).toBe(404);
  });

  it('clientePorDocumento normaliza el documento y da 404 si no hay ficha', async () => {
    const { fuera } = montarBD({ 'FROM clientes c WHERE c.documento = ?': [[]] });
    const { res } = await llamar(ctrl.clientePorDocumento, { params: { doc: 'b-12.345.674' } });
    expect(res.statusCode).toBe(404);
    expect(fuera[0].params).toEqual(['B12345674']);
  });

  it('clientePorDocumento con ficha la devuelve', async () => {
    montarBD({ 'FROM clientes c WHERE c.documento = ?': [[{ id: 1, razon_social: 'Corotana' }]] });
    const { body } = await llamar(ctrl.clientePorDocumento, { params: { doc: 'GB123456789' } });
    expect(body.data.razon_social).toBe('Corotana');
  });

  it('getCliente: la ficha con sus presupuestos; sin ficha, 404', async () => {
    montarBD({
      'FROM clientes c WHERE c.id = ?': [[{ id: 1, razon_social: 'Corotana' }]],
      'WHERE p.cliente_id = ?': [[{ id: 50, numero: 312 }]],
    });
    const { body } = await llamar(ctrl.getCliente, { params: { id: '1' } });
    expect(body.data.presupuestos).toHaveLength(1);
    montarBD({ 'FROM clientes c WHERE c.id = ?': [[]] });
    expect((await llamar(ctrl.getCliente, { params: { id: '1' } })).res.statusCode).toBe(404);
  });

  it('listClientes busca por razón social y documento, con el recuento de presupuestos', async () => {
    const { fuera } = montarBD({
      'COUNT(*) AS total FROM clientes': [[{ total: 1 }]],
      'FROM clientes c': [[{ id: 1, razon_social: 'Corotana', n_presupuestos: 2 }]],
    });
    const { body } = await llamar(ctrl.listClientes, { query: { q: 'gb 123', limit: '10' } });
    expect(body.data.total).toBe(1);
    const lista = fuera.find(c => c.sql.includes('n_presupuestos'));
    expect(lista.sql).toContain('c.razon_social LIKE ? OR c.documento LIKE ?');
    expect(lista.params.slice(0, 2)).toEqual(['%gb 123%', '%GB123%']);
    expect(lista.params.slice(-2)).toEqual([10, 0]);
  });
});

describe('presupuesto', () => {
  it('los totales los recalcula el backend: exento y 21 %', async () => {
    const { dentro } = montarBD();
    await llamar(ctrl.create, { body: { ...CUERPO, total: 1, base: 1 } });
    let ins = sqlDe(dentro, 'INSERT INTO presupuestos');
    expect(ins.params).toEqual(expect.arrayContaining(['1000.00', '0.00']));

    dentro.length = 0;
    await llamar(ctrl.create, { body: { ...CUERPO, iva_porcentaje: 21 } });
    ins = sqlDe(dentro, 'INSERT INTO presupuestos');
    expect(ins.params).toEqual(expect.arrayContaining([21, '1000.00', '210.00', '1210.00']));
  });

  it('un total negativo → 400, sin abrir la transacción', async () => {
    montarBD();
    const { res, body } = await llamar(ctrl.create, { body: { ...CUERPO, lineas: [{ concepto: 'Descuento', importe: -50 }] } });
    expect(res.statusCode).toBe(400);
    expect(body.message).toMatch(/negativo/);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('las líneas se reinsertan con su orden', async () => {
    const { dentro } = montarBD();
    await llamar(ctrl.create, { body: CUERPO });
    expect(sqlDe(dentro, 'DELETE FROM presupuesto_lineas')).toBeDefined();
    const ins = sqlDe(dentro, 'INSERT INTO presupuesto_lineas');
    expect(ins.params[0].map(f => f.slice(1, 3))).toEqual([[1, 'Ambulancia UVI móvil como SVB'], [2, 'Vehículo de coordinación'], [3, 'Equipo de medios acuáticos']]);
    expect(ins.params[0][0][6]).toBe(400);
  });

  it('sin validez ni condiciones en el cuerpo, usa las de los ajustes', async () => {
    const { dentro } = montarBD();
    const { validez_dias: _v, condiciones: _c, ...sinEllas } = CUERPO;
    await llamar(ctrl.create, { body: sinEllas });
    const ins = sqlDe(dentro, 'INSERT INTO presupuestos');
    expect(ins.params).toContain(JSON.stringify(AJUSTES.condiciones_defecto));
    expect(ins.params[3]).toBe(7);
  });

  it('editar un aceptado → 409', async () => {
    const { dentro } = montarBD({ 'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'aceptado', condiciones: [], emisor: {} }]] });
    const { res, body } = await llamar(ctrl.update, { params: { id: '50' }, body: CUERPO });
    expect(res.statusCode).toBe(409);
    expect(body.message).toBe('Un presupuesto aceptado no se edita: duplícalo');
    expect(dentro.some(c => c.sql.includes('UPDATE presupuestos'))).toBe(false);
  });

  it('editar un borrador: bloquea la fila, vuelve a copiar el emisor, no cambia el número y audita sin datos de contacto', async () => {
    const { dentro } = montarBD({
      'FROM presupuestos p WHERE p.id = ?': [[{
        id: 50, anio: ANIO, numero: 312, estado: 'borrador', condiciones: [], emisor: { nombre: 'viejo' },
        cliente_documento: 'GB123456789', cliente_nombre: 'Corotana Commercial Ltd', cliente_email: 'secreto@cliente.com',
        cliente_tipo_documento: 'cif', cliente_documento_extranjero: 1, iva_porcentaje: null, validez_dias: 7,
        fecha: HOY, servicio: 'Preventivo', lugar: 'Oasiz Madrid', servicio_fecha: '2027-02-13',
        servicio_horario: '16:30 – 21:30',
      }]],
    });
    const { res } = await llamar(ctrl.update, {
      params: { id: '50' }, body: { ...CUERPO, cliente_email: 'otro@cliente.com', lugar: 'Otro sitio' },
    });
    expect(res.statusCode).toBe(200);
    expect(sqlDe(dentro, 'p.id = ? FOR UPDATE')).toBeDefined();
    const upd = sqlDe(dentro, 'UPDATE presupuestos SET');
    expect(upd.sql).not.toMatch(/numero\s*=/);
    expect(upd.sql).toContain('anonimizado_at = NULL');
    expect(upd.params.find(p => typeof p === 'string' && p.startsWith('{"nombre"'))).toContain('VAP Servicios');
    const a = auditorias('update_presupuesto')[0];
    expect(a.details.campos).toEqual(expect.arrayContaining(['cliente_email', 'lugar']));
    expect(a.details.campos).not.toContain('servicio');
    expect(a.details.lineas).toBe(3);
    expect(JSON.stringify(a)).not.toMatch(/cliente\.com|44 7838|Reba/);
  });

  describe('logo (v73)', () => {
    // COLUMNAS_INSERT acaba en «…, emisor, logo, created_by, updated_by, created_at, updated_at»
    const logoDelInsert = (dentro) => sqlDe(dentro, 'INSERT INTO presupuestos').params.at(-5);

    it('sin logo en el cuerpo, VAPSS; con «viana», se guarda', async () => {
      const { dentro } = montarBD();
      await llamar(ctrl.create, { body: CUERPO });
      expect(logoDelInsert(dentro)).toBe('vapss');
      dentro.length = 0;
      await llamar(ctrl.create, { body: { ...CUERPO, logo: 'viana' } });
      expect(logoDelInsert(dentro)).toBe('viana');
    });

    it('al editar se guarda y, si cambia, sale en los campos de la auditoría', async () => {
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'enviado', condiciones: [], emisor: {}, logo: 'vapss', validez_dias: 7 }]],
      });
      await llamar(ctrl.update, { params: { id: '50' }, body: { ...CUERPO, logo: 'viana' } });
      const upd = sqlDe(dentro, 'UPDATE presupuestos SET');
      expect(upd.sql).toContain('logo = ?');
      expect(upd.params.at(-4)).toBe('viana');
      expect(auditorias('update_presupuesto')[0].details.campos).toContain('logo');
    });

    it('editar sin logo en el cuerpo (una PWA de antes) conserva el que tenía y no lo da por cambiado', async () => {
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'borrador', condiciones: [], emisor: {}, logo: 'viana', validez_dias: 7 }]],
      });
      await llamar(ctrl.update, { params: { id: '50' }, body: CUERPO });
      expect(sqlDe(dentro, 'UPDATE presupuestos SET').params.at(-4)).toBe('viana');
      expect(auditorias('update_presupuesto')[0].details.campos).not.toContain('logo');
    });

    it('al duplicar se mantiene el logo del original', async () => {
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[{
          id: 50, anio: ANIO, numero: 312, estado: 'aceptado', cliente_id: null, validez_dias: 7, condiciones: [], emisor: {},
          logo: 'viana', cliente_tipo_documento: 'cif', cliente_documento: 'B12345674', cliente_nombre: 'X',
        }]],
        'FROM presupuesto_lineas': [[{ orden: 1, concepto: 'L', detalle: null, unidades: null, horas: null, importe: '10.00' }]],
      });
      await llamar(ctrl.duplicar, { params: { id: '50' } });
      expect(logoDelInsert(dentro)).toBe('viana');
    });
  });

  it('editar uno enviado conserva su emisor (solo el borrador lo vuelve a copiar)', async () => {
    const { dentro } = montarBD({
      'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'enviado', condiciones: [], emisor: { nombre: 'del envío' }, validez_dias: 7 }]],
    });
    await llamar(ctrl.update, { params: { id: '50' }, body: CUERPO });
    const upd = sqlDe(dentro, 'UPDATE presupuestos SET');
    expect(upd.params).toContain(JSON.stringify({ nombre: 'del envío' }));
  });

  it('un presupuesto que no existe → 404', async () => {
    montarBD({ 'FROM presupuestos p WHERE p.id = ?': [[]] });
    expect((await llamar(ctrl.update, { params: { id: '9' }, body: CUERPO })).res.statusCode).toBe(404);
    expect((await llamar(ctrl.get, { params: { id: '9' } })).res.statusCode).toBe(404);
    expect((await llamar(ctrl.cambiarEstado, { params: { id: '9' }, body: { estado: 'enviado' } })).res.statusCode).toBe(404);
    expect((await llamar(ctrl.duplicar, { params: { id: '9' } })).res.statusCode).toBe(404);
    expect((await llamar(ctrl.get, { params: { id: 'abc' } })).res.statusCode).toBe(404);
  });

  describe('estado', () => {
    it('enviado fija enviado_at la primera vez; aceptar y rechazar, cerrado_at; volver atrás lo vacía', async () => {
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'borrador', enviado_at: null, condiciones: [], emisor: {} }]],
      });
      await llamar(ctrl.cambiarEstado, { params: { id: '50' }, body: { estado: 'enviado' } });
      let upd = sqlDe(dentro, 'UPDATE presupuestos SET estado');
      expect(upd.params[0]).toBe('enviado');
      expect(upd.params[1]).toBeInstanceOf(Date);
      expect(upd.params[2]).toBeNull();

      dentro.length = 0;
      await llamar(ctrl.cambiarEstado, { params: { id: '50' }, body: { estado: 'aceptado' } });
      upd = sqlDe(dentro, 'UPDATE presupuestos SET estado');
      expect(upd.params[2]).toBeInstanceOf(Date);

      dentro.length = 0;
      await llamar(ctrl.cambiarEstado, { params: { id: '50' }, body: { estado: 'borrador' } });
      upd = sqlDe(dentro, 'UPDATE presupuestos SET estado');
      expect(upd.params[2]).toBeNull();
      expect(auditorias('estado_presupuesto').map(a => [a.details.antes, a.details.despues]))
        .toEqual([['borrador', 'enviado'], ['borrador', 'aceptado'], ['borrador', 'borrador']]);
    });

    it('enviado_at no se pisa si ya estaba', async () => {
      const antes = new Date('2026-12-01T10:00:00Z');
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'rechazado', enviado_at: antes, condiciones: [], emisor: {} }]],
      });
      await llamar(ctrl.cambiarEstado, { params: { id: '50' }, body: { estado: 'enviado' } });
      expect(sqlDe(dentro, 'UPDATE presupuestos SET estado').params[1]).toBe(antes);
    });

    it('«caducado» no se guarda: un estado que no es de los 4 → 400', async () => {
      montarBD();
      expect((await llamar(ctrl.cambiarEstado, { params: { id: '50' }, body: { estado: 'caducado' } })).res.statusCode).toBe(400);
    });
  });

  describe('duplicar', () => {
    const ORIGINAL = {
      id: 50, anio: ANIO, numero: 312, estado: 'aceptado', cliente_id: 7, validez_dias: 10, servicio: 'Preventivo',
      lugar: 'Oasiz', servicio_fecha: '2027-02-13', servicio_fecha_fin: null, servicio_horario: '16:30 – 21:30',
      descripcion: 'Texto', iva_porcentaje: '21.00', pago_cuando: 'Por adelantado', condiciones: [{ titulo: 'A', texto: 'b' }],
      emisor: {}, cliente_tipo_documento: 'cif', cliente_documento: 'VIEJO', cliente_nombre: 'Nombre viejo',
    };
    const LINEA = { orden: 1, concepto: 'Línea', detalle: null, unidades: '1.00', horas: '5.00', importe: '400.00' };

    it('un borrador nuevo, con número nuevo y la fecha de hoy, sin las fechas del servicio y con el cliente de la ficha ACTUAL', async () => {
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[ORIGINAL]],
        'FROM presupuesto_lineas': [[LINEA]],
        'FROM clientes WHERE id = ?': [[{
          id: 7, tipo_documento: 'cif', documento: 'GB123456789', documento_extranjero: 1, razon_social: 'Nombre nuevo',
          direccion: null, web: null, contacto: null, cargo: null, email: null, telefono: null,
        }]],
      });
      const { res } = await llamar(ctrl.duplicar, { params: { id: '50' } });
      expect(res.statusCode).toBe(201);
      const ins = sqlDe(dentro, 'INSERT INTO presupuestos');
      expect(ins.params.slice(0, 2)).toEqual([ANIO, 312]);
      expect(ins.params[2]).toBe(HOY);
      expect(ins.params).toContain('GB123456789');
      expect(ins.params).toContain('Nombre nuevo');
      expect(ins.params).not.toContain('Nombre viejo');
      expect(ins.params).not.toContain('2027-02-13');
      expect(ins.params).toContain('Preventivo');
      expect(ins.params).toEqual(expect.arrayContaining([21, '400.00', '84.00', '484.00']));
      expect(sqlDe(dentro, 'UPDATE clientes SET ultimo_uso_at')).toBeDefined();
      expect(auditorias('duplicar_presupuesto')).toHaveLength(1);
    });

    it('si la ficha ya no existe, usa la copia del original y queda sin ficha', async () => {
      const { dentro } = montarBD({
        'FROM presupuestos p WHERE p.id = ?': [[ORIGINAL]],
        'FROM presupuesto_lineas': [[LINEA]],
        'FROM clientes WHERE id = ?': [[]],
      });
      await llamar(ctrl.duplicar, { params: { id: '50' } });
      const ins = sqlDe(dentro, 'INSERT INTO presupuestos');
      expect(ins.params).toContain('Nombre viejo');
      expect(ins.params).toContain(null);
    });
  });

  describe('borrar', () => {
    it('solo un borrador; si no, 409', async () => {
      const { dentro } = montarBD({ 'SELECT id, anio, numero, estado FROM presupuestos': [[{ id: 50, anio: ANIO, numero: 312, estado: 'enviado' }]] });
      const { res } = await llamar(ctrl.remove, { params: { id: '50' } });
      expect(res.statusCode).toBe(409);
      expect(dentro.some(c => c.sql.startsWith('DELETE FROM presupuestos'))).toBe(false);
    });

    it('un borrador se borra de verdad y se audita el número; el contador no se toca', async () => {
      const { dentro } = montarBD({ 'SELECT id, anio, numero, estado FROM presupuestos': [[{ id: 50, anio: ANIO, numero: 312, estado: 'borrador' }]] });
      const { res } = await llamar(ctrl.remove, { params: { id: '50' } });
      expect(res.statusCode).toBe(200);
      expect(sqlDe(dentro, 'DELETE FROM presupuestos WHERE id = ?')).toBeDefined();
      expect(dentro.some(c => c.sql.includes('presupuesto_contadores'))).toBe(false);
      expect(auditorias('delete_presupuesto')[0].details).toEqual({ numero: `PR 312/${ANIO}` });
    });

    it('uno que no existe → 404', async () => {
      montarBD({ 'SELECT id, anio, numero, estado FROM presupuestos': [[]] });
      expect((await llamar(ctrl.remove, { params: { id: '50' } })).res.statusCode).toBe(404);
    });
  });

  // v70: los trabajos que cuelgan del presupuesto
  describe('trabajos del presupuesto (v70)', () => {
    const TRABAJOS = [{ id: 3, identificador: 'TRB-2026-0003', nombre: 'Concierto', estado: 'previsto', fecha_inicio: new Date() }];

    it('GET /:id los trae, sin los borrados', async () => {
      const { fuera } = montarBD({ 'FROM trabajos': [TRABAJOS] });
      const { res } = await llamar(ctrl.get, { params: { id: '50' } });
      expect(res._json.data.trabajos).toEqual(TRABAJOS);
      const q = sqlDe(fuera, 'FROM trabajos');
      expect(q.sql).toContain('deleted_at IS NULL');
      expect(q.params).toEqual([50]);
    });

    it('cambiar el estado de un aceptado con trabajos no los toca y los devuelve', async () => {
      const { dentro } = montarBD({
        'FROM trabajos': [TRABAJOS],
        'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, anio: ANIO, numero: 312, estado: 'aceptado', condiciones: [], emisor: {} }]],
      });
      const { res } = await llamar(ctrl.cambiarEstado, { params: { id: '50' }, body: { estado: 'borrador' } });
      expect(res.statusCode).toBe(200);
      expect(res._json.data.trabajos).toEqual(TRABAJOS);
      expect(dentro.some(c => c.sql.includes('trabajos'))).toBe(false);
    });

    describe('vincular', () => {
      const PRES = [[{ id: 50, anio: ANIO, numero: 312 }]];

      it('un trabajo sin presupuesto se vincula y se audita (sin datos de contacto)', async () => {
        const { dentro } = montarBD({
          'SELECT id, anio, numero FROM presupuestos': PRES,
          'SELECT id, identificador, presupuesto_id FROM trabajos': [[{ id: 3, identificador: 'TRB-2026-0003', presupuesto_id: null }]],
          'FROM trabajos WHERE presupuesto_id': [TRABAJOS],
        });
        const { res } = await llamar(ctrl.vincularTrabajo, { params: { id: '50', trabajoId: '3' } });
        expect(res.statusCode).toBe(200);
        expect(sqlDe(dentro, 'UPDATE trabajos SET presupuesto_id = ? WHERE id = ?').params).toEqual([50, 3]);
        expect(auditorias('vincular_trabajo_presupuesto')[0].details)
          .toEqual({ numero: `PR 312/${ANIO}`, trabajo_id: 3, trabajo: 'TRB-2026-0003' });
      });

      it('si el trabajo ya tiene presupuesto, 409 y no escribe', async () => {
        const { dentro } = montarBD({
          'SELECT id, anio, numero FROM presupuestos': PRES,
          'SELECT id, identificador, presupuesto_id FROM trabajos': [[{ id: 3, identificador: 'TRB-2026-0003', presupuesto_id: 9 }]],
        });
        const { res } = await llamar(ctrl.vincularTrabajo, { params: { id: '50', trabajoId: '3' } });
        expect(res.statusCode).toBe(409);
        expect(dentro.some(c => c.sql.startsWith('UPDATE trabajos'))).toBe(false);
        expect(auditorias('vincular_trabajo_presupuesto')).toHaveLength(0);
      });

      it('presupuesto o trabajo que no existen → 404', async () => {
        montarBD({ 'SELECT id, anio, numero FROM presupuestos': [[]] });
        expect((await llamar(ctrl.vincularTrabajo, { params: { id: '50', trabajoId: '3' } })).res.statusCode).toBe(404);
        montarBD({ 'SELECT id, anio, numero FROM presupuestos': PRES, 'SELECT id, identificador, presupuesto_id FROM trabajos': [[]] });
        expect((await llamar(ctrl.vincularTrabajo, { params: { id: '50', trabajoId: '3' } })).res.statusCode).toBe(404);
      });
    });

    describe('desvincular', () => {
      it('pone presupuesto_id a NULL y lo audita', async () => {
        const { dentro } = montarBD({
          'SELECT id, identificador FROM trabajos': [[{ id: 3, identificador: 'TRB-2026-0003' }]],
          'FROM trabajos WHERE presupuesto_id': [[]],
        });
        const { res } = await llamar(ctrl.desvincularTrabajo, { params: { id: '50', trabajoId: '3' } });
        expect(res.statusCode).toBe(200);
        expect(sqlDe(dentro, 'SET presupuesto_id = NULL').params).toEqual([3]);
        expect(auditorias('desvincular_trabajo_presupuesto')[0].details).toEqual({ trabajo_id: 3, trabajo: 'TRB-2026-0003' });
      });

      it('un trabajo que no es de ese presupuesto → 404', async () => {
        const { dentro } = montarBD({ 'SELECT id, identificador FROM trabajos': [[]] });
        const { res } = await llamar(ctrl.desvincularTrabajo, { params: { id: '50', trabajoId: '3' } });
        expect(res.statusCode).toBe(404);
        expect(dentro.some(c => c.sql.startsWith('UPDATE trabajos'))).toBe(false);
      });
    });
  });

  describe('listado', () => {
    it('devuelve filas, total, años y la numeración, y calcula el estado efectivo en SQL con la fecha de hoy', async () => {
      const { fuera } = montarBD({
        'COUNT(*) AS total FROM presupuestos': [[{ total: 41 }]],
        'SELECT p.id, p.anio': [[{ id: 1, estado_efectivo: 'caducado' }]],
        'SELECT DISTINCT anio': [[{ anio: 2027 }, { anio: 2026 }]],
      });
      const { body } = await llamar(ctrl.list, { query: {} });
      expect(body.data.total).toBe(41);
      expect(body.data.anios).toEqual([2027, 2026]);
      expect(body.data.numeracion).toHaveLength(2);
      const lista = fuera.find(c => c.sql.includes('SELECT p.id, p.anio'));
      expect(lista.sql).toContain("CASE WHEN (p.estado = 'enviado' AND p.valido_hasta < ?) THEN 'caducado'");
      expect(lista.sql).toContain('ORDER BY p.anio DESC, p.numero DESC');
      expect(lista.params[0]).toBe(HOY);
      expect(lista.params.slice(-2)).toEqual([20, 0]);
    });

    it('filtro «caducado» = enviado con la validez pasada; «enviado» = solo los vigentes', async () => {
      const { fuera } = montarBD({ 'COUNT(*) AS total FROM presupuestos': [[{ total: 0 }]] });
      await llamar(ctrl.list, { query: { estado: 'caducado' } });
      let cuenta = fuera.find(c => c.sql.includes('COUNT(*) AS total FROM presupuestos'));
      expect(cuenta.sql).toContain("(p.estado = 'enviado' AND p.valido_hasta < ?)");
      expect(cuenta.params).toEqual([HOY]);

      fuera.length = 0;
      await llamar(ctrl.list, { query: { estado: 'enviado' } });
      cuenta = fuera.find(c => c.sql.includes('COUNT(*) AS total FROM presupuestos'));
      expect(cuenta.sql).toContain("p.estado = 'enviado' AND p.valido_hasta >= ?");

      fuera.length = 0;
      await llamar(ctrl.list, { query: { estado: 'aceptado', anio: '2026', cliente_id: '7' } });
      cuenta = fuera.find(c => c.sql.includes('COUNT(*) AS total FROM presupuestos'));
      expect(cuenta.params).toEqual(['aceptado', 2026, 7]);
    });

    it('«311» y «PR 311/2026» buscan también por número', async () => {
      const { fuera } = montarBD({ 'COUNT(*) AS total FROM presupuestos': [[{ total: 0 }]] });
      await llamar(ctrl.list, { query: { q: '311' } });
      let cuenta = fuera.find(c => c.sql.includes('COUNT(*) AS total FROM presupuestos'));
      expect(cuenta.sql).toContain('OR p.numero = ?');
      expect(cuenta.params.at(-1)).toBe(311);

      fuera.length = 0;
      await llamar(ctrl.list, { query: { q: 'PR 311/2026' } });
      cuenta = fuera.find(c => c.sql.includes('COUNT(*) AS total FROM presupuestos'));
      expect(cuenta.sql).toContain('(p.numero = ? AND p.anio = ?)');
      expect(cuenta.params.slice(-2)).toEqual([311, 2026]);
    });

    it('una búsqueda que normaliza a documento vacío («-») no filtra por documento', async () => {
      const { fuera } = montarBD({ 'COUNT(*) AS total FROM presupuestos': [[{ total: 0 }]] });
      await llamar(ctrl.list, { query: { q: '-' } });
      const cuenta = fuera.find(c => c.sql.includes('COUNT(*) AS total FROM presupuestos'));
      expect(cuenta.sql).not.toContain('p.cliente_documento LIKE');
      expect(cuenta.params).not.toContain('%%');
    });
  });

  it('GET /:id devuelve el presupuesto con sus líneas', async () => {
    montarBD({ 'FROM presupuesto_lineas': [[{ orden: 1, concepto: 'A', importe: '1.00' }]] });
    const { body } = await llamar(ctrl.get, { params: { id: '50' } });
    expect(body.data.lineas).toHaveLength(1);
  });

  it('el JSON que llega como texto también se lee', async () => {
    montarBD({
      'FROM presupuestos p WHERE p.id = ?': [[{ id: 50, condiciones: '[{"titulo":"A","texto":"b"}]', emisor: '{"nombre":"X"}' }]],
    });
    const { body } = await llamar(ctrl.get, { params: { id: '50' } });
    expect(body.data.condiciones).toEqual([{ titulo: 'A', texto: 'b' }]);
    expect(body.data.emisor).toEqual({ nombre: 'X' });
  });
});

describe('ajustes de la empresa', () => {
  it('GET: dice qué falta (CIF y dirección vacíos)', async () => {
    montarBD();
    const { body } = await llamar(ctrl.getAjustes);
    expect(body.data.faltan).toEqual(['cif', 'direccion']);
  });

  it('GET: con CIF y dirección no falta nada', async () => {
    montarBD({ 'FROM presupuesto_ajustes': [[{ ...AJUSTES, empresa_cif: 'B12345674', empresa_direccion: 'Calle 1' }]] });
    expect((await llamar(ctrl.getAjustes)).body.data.faltan).toEqual([]);
  });

  it('PUT guarda solo lo que viene, audita antes y después y devuelve lo que falta', async () => {
    const { fuera } = montarBD();
    const { res, body } = await llamar(ctrl.putAjustes, { body: { empresa_cif: ' b12345674 ' } });
    expect(res.statusCode).toBe(200);
    const upd = fuera.find(c => c.sql.startsWith('UPDATE presupuesto_ajustes'));
    expect(upd.sql).toContain('empresa_cif = ?');
    expect(upd.sql).not.toContain('pago_iban');
    expect(upd.params[0]).toBe('b12345674');
    expect(body.data).toHaveProperty('faltan');
    expect(auditorias('update_ajustes_presupuestos')[0].details).toEqual({ empresa_cif: { antes: null, despues: 'b12345674' } });
  });

  it('IBAN: sin espacios, con el mod-97; uno mal → 400', async () => {
    const { fuera } = montarBD();
    const mal = await llamar(ctrl.putAjustes, { body: { pago_iban: 'ES68 0182 2256 3902 0157 7901' } });
    expect(mal.res.statusCode).toBe(400);
    const bien = await llamar(ctrl.putAjustes, { body: { pago_iban: 'es68 0182 2256 3902 0157 7900' } });
    expect(bien.res.statusCode).toBe(200);
    expect(fuera.find(c => c.sql.startsWith('UPDATE presupuesto_ajustes')).params[0]).toBe('ES6801822256390201577900');
    expect(ctrl.ibanValido('GB82WEST12345698765432')).toBe(true);
    expect(ctrl.ibanValido('GB82WEST12345698765433')).toBe(false);
    expect(ctrl.ibanValido('1234')).toBe(false);
  });

  it('validaciones: validez de 1 a 365, nombre obligatorio, condiciones con texto, nada que guardar', async () => {
    montarBD();
    expect((await llamar(ctrl.putAjustes, { body: { validez_dias: 0 } })).res.statusCode).toBe(400);
    expect((await llamar(ctrl.putAjustes, { body: { empresa_nombre: '  ' } })).res.statusCode).toBe(400);
    expect((await llamar(ctrl.putAjustes, { body: { condiciones_defecto: [{ titulo: 'x', texto: '' }] } })).res.statusCode).toBe(400);
    expect((await llamar(ctrl.putAjustes, { body: { condiciones_defecto: 'no' } })).res.statusCode).toBe(400);
    expect((await llamar(ctrl.putAjustes, { body: { empresa_cif: 'x'.repeat(21) } })).res.statusCode).toBe(400);
    expect((await llamar(ctrl.putAjustes, { body: {} })).res.statusCode).toBe(400);
  });

  it('las condiciones por defecto se guardan como JSON', async () => {
    const { fuera } = montarBD();
    await llamar(ctrl.putAjustes, { body: { condiciones_defecto: [{ titulo: 'Validez', texto: 'Siete días' }], validez_dias: 10 } });
    const upd = fuera.find(c => c.sql.startsWith('UPDATE presupuesto_ajustes'));
    expect(upd.params).toContain(JSON.stringify([{ titulo: 'Validez', texto: 'Siete días' }]));
    expect(upd.params).toContain(10);
  });
});
