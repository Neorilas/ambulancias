'use strict';

/**
 * Tests de controllers/ropa.controller.js (MAPA_CODIGO.md §2.14).
 * Lo que importa: stock por suma y por talla, candado de la prenda antes de
 * sumar, empleado XOR destino, devolución con tope por empleado (y el de baja
 * admitido), recuento solo de las tallas contadas y filtros del historial.
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const ctrl = require('../../../controllers/ropa.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const ADMIN = { id: 67, username: 'fjtamayo', roles: ['administrador'] };
const PRENDA = { id: 3, nombre: 'Polo', activo: 1 };

function conexion(respuestas) {
  const ejecutadas = [];
  const conn = {
    query: jest.fn(async (sql, params) => {
      ejecutadas.push({ sql, params });
      const r = respuestas.find(([trozo]) => sql.includes(trozo));
      return r ? [typeof r[1] === 'function' ? r[1](params, ejecutadas) : r[1]] : [[]];
    }),
  };
  transaction.mockReset();
  transaction.mockImplementation(async (cb) => cb(conn));
  return { conn, ejecutadas };
}
const LOCK = (prenda = PRENDA) => ['FROM ropa_prendas WHERE id = ? FOR UPDATE', prenda ? [prenda] : []];
const STOCK = (stock) => ['SELECT COALESCE(SUM(cantidad), 0) AS stock FROM ropa_movimientos', [{ stock }]];
const NETO = (neto) => ['AS neto FROM ropa_movimientos', [{ neto }]];
const INSERTA = ['INSERT INTO ropa_movimientos', { insertId: 100 }];
const insertados = (ej) => ej.filter(e => e.sql.includes('INSERT INTO ropa_movimientos'));

function llamar(fn, req) {
  const res = mockRes();
  const next = mockNext();
  return fn(req, res, next).then(() => ({ res, next }));
}
const peticion = (extra) => mockReq({ user: ADMIN, ...extra });
const FILA_PRENDA = [{ id: 3, nombre: 'Polo', activo: 1, talla: 'M', stock: '5' }];

describe('ropa.controller', () => {
  beforeEach(() => {
    query.mockReset();
    transaction.mockReset();
    logAudit.mockReset();
  });

  describe('pivotar / listPrendas', () => {
    it('reparte el stock en las 8 tallas con ceros y total', async () => {
      query.mockResolvedValueOnce([[
        { id: 3, nombre: 'Polo', activo: 1, talla: 'M', stock: '5' },
        { id: 3, nombre: 'Polo', activo: 1, talla: 'XL', stock: '2' },
        { id: 4, nombre: 'Gorra', activo: 0, talla: null, stock: '0' },
      ]]);
      const { res } = await llamar(ctrl.listPrendas, peticion());
      const { tallas, prendas } = res._json.data;
      expect(tallas).toHaveLength(8);
      expect(prendas[0]).toMatchObject({ id: 3, activo: true, total: 7 });
      expect(prendas[0].stock).toEqual({ XS: 0, S: 0, M: 5, L: 0, XL: 2, XXL: 0, '3XL': 0, '4XL': 0 });
      expect(prendas[1]).toMatchObject({ id: 4, activo: false, total: 0 });
      expect(typeof prendas[0].stock.M).toBe('number');
    });
  });

  describe('createPrenda', () => {
    it('400 sin nombre y con 101 caracteres', async () => {
      expect((await llamar(ctrl.createPrenda, peticion({ body: {} }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.createPrenda, peticion({ body: { nombre: 'x'.repeat(101) } }))).res.statusCode).toBe(400);
    });

    it('409 con el nombre repetido', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]);
      const { res } = await llamar(ctrl.createPrenda, peticion({ body: { nombre: 'Polo' } }));
      expect(res.statusCode).toBe(409);
    });

    it('crea, audita y usa la hora de la app', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 3 }]).mockResolvedValueOnce([[{ id: 3, nombre: 'Polo', activo: 1, talla: null, stock: '0' }]]);
      const { res } = await llamar(ctrl.createPrenda, peticion({ body: { nombre: ' Polo ' } }));
      expect(res.statusCode).toBe(201);
      expect(query.mock.calls[1][0]).not.toMatch(/NOW\(\)/);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'create_prenda_ropa', details: { nombre: 'Polo' } }));
    });
  });

  describe('updatePrenda', () => {
    const existente = () => query.mockResolvedValueOnce([[{ id: 3, nombre: 'Polo', activo: 1, talla: 'M', stock: '5' }]]);

    it('404 con id raro o inexistente', async () => {
      expect((await llamar(ctrl.updatePrenda, peticion({ params: { id: 'abc' }, body: {} }))).res.statusCode).toBe(404);
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.updatePrenda, peticion({ params: { id: '9' }, body: { activo: false } }))).res.statusCode).toBe(404);
    });

    it('400: activo no booleano, sin cambios, nombre vacío o largo', async () => {
      existente();
      expect((await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { activo: 'no' } }))).res.statusCode).toBe(400);
      existente();
      expect((await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: {} }))).res.statusCode).toBe(400);
      existente();
      expect((await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { nombre: ' ' } }))).res.statusCode).toBe(400);
      existente();
      expect((await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { nombre: 'x'.repeat(101) } }))).res.statusCode).toBe(400);
    });

    it('409 al cambiar a un nombre que ya está activo', async () => {
      existente();
      query.mockResolvedValueOnce([[{ id: 8 }]]);
      const { res } = await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { nombre: 'Gorra' } }));
      expect(res.statusCode).toBe(409);
    });

    it('retirar audita el cambio de activo', async () => {
      existente();
      query.mockResolvedValueOnce([{}]).mockResolvedValueOnce([[{ id: 3, nombre: 'Polo', activo: 0, talla: 'M', stock: '5' }]]);
      const { res } = await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { activo: false } }));
      expect(res._json.message).toBe('Prenda retirada');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'update_prenda_ropa', details: expect.objectContaining({ cambios: { activo: { antes: 1, despues: 0 } } }),
      }));
    });

    it('reactivar dice «reactivada»; sin cambios reales no audita', async () => {
      query.mockResolvedValueOnce([[{ id: 3, nombre: 'Polo', activo: 0, talla: null, stock: '0' }]])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([[{ id: 3, nombre: 'Polo', activo: 1, talla: null, stock: '0' }]]);
      const r1 = await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { activo: true } }));
      expect(r1.res._json.message).toBe('Prenda reactivada');
      logAudit.mockReset();
      existente();
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{}]).mockResolvedValueOnce([[{ id: 3, nombre: 'Polo', activo: 1, talla: 'M', stock: '5' }]]);
      const r2 = await llamar(ctrl.updatePrenda, peticion({ params: { id: '3' }, body: { nombre: 'Polo' } }));
      expect(r2.res._json.message).toBe('Prenda guardada');
      expect(logAudit).not.toHaveBeenCalled();
    });
  });

  describe('createMovimiento: validación', () => {
    const base = { tipo: 'entrada', prenda_id: 3, talla: 'M', cantidad: 2 };
    const casos = [
      ['tipo ajuste', { tipo: 'ajuste' }],
      ['sin prenda', { prenda_id: undefined }],
      ['talla en minúsculas', { talla: 'xl' }],
      ['talla 5XL', { talla: '5XL' }],
      ['cantidad 0', { cantidad: 0 }],
      ['cantidad 10001', { cantidad: 10001 }],
      ['cantidad 2.5', { cantidad: '2.5' }],
      ['notas largas', { notas: 'x'.repeat(256) }],
      ['entrada con empleado', { empleado_id: 5 }],
      ['entrada con destino', { destino: 'X' }],
      ['entrega sin destinatario', { tipo: 'entrega' }],
      ['entrega con los dos', { tipo: 'entrega', empleado_id: 5, destino: 'X' }],
      ['entrega con destino de 151', { tipo: 'entrega', destino: 'x'.repeat(151) }],
      ['empleado no válido', { tipo: 'entrega', empleado_id: 'abc' }],
      ['devolución sin destinatario', { tipo: 'devolucion' }],
    ];
    it.each(casos)('400: %s', async (_n, extra) => {
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: { ...base, ...extra } }));
      expect(res.statusCode).toBe(400);
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  describe('createMovimiento: entrada y entrega', () => {
    const entrada = { tipo: 'entrada', prenda_id: 3, talla: 'M', cantidad: 4 };
    const entrega = { tipo: 'entrega', prenda_id: 3, talla: 'M', cantidad: 3, empleado_id: 5 };
    const prendaFinal = () => query.mockResolvedValueOnce([FILA_PRENDA]);

    it('404 si la prenda no existe', async () => {
      conexion([LOCK(null)]);
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: entrada }));
      expect(res.statusCode).toBe(404);
    });

    it('409 entrada a prenda retirada', async () => {
      conexion([LOCK({ ...PRENDA, activo: 0 })]);
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: entrada }));
      expect(res.statusCode).toBe(409);
    });

    it('entrada suma con signo positivo y sin destinatario', async () => {
      const { ejecutadas } = conexion([LOCK(), INSERTA]);
      prendaFinal();
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: entrada }));
      expect(res.statusCode).toBe(201);
      expect(res._json.message).toBe('Entrada apuntada');
      const [ins] = insertados(ejecutadas);
      expect(ins.params.slice(0, 7)).toEqual([3, 'M', 'entrada', 4, null, null, null]);
    });

    it('422 si el empleado de la entrega está de baja', async () => {
      conexion([LOCK(), ['FROM users WHERE id = ? AND activo = 1', []]]);
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: entrega }));
      expect(res.statusCode).toBe(422);
    });

    it('409 con lo que queda, o con nada', async () => {
      conexion([LOCK(), ['FROM users', [{ id: 5 }]], STOCK('2')]);
      const a = await llamar(ctrl.createMovimiento, peticion({ body: entrega }));
      expect(a.res.statusCode).toBe(409);
      expect(a.res._json.message).toBe('De esa talla solo quedan 2');
      conexion([LOCK(), ['FROM users', [{ id: 5 }]], STOCK('0')]);
      const b = await llamar(ctrl.createMovimiento, peticion({ body: entrega }));
      expect(b.res._json.message).toBe('De esa talla no queda nada');
    });

    it('entrega a empleado inserta -3 y bloquea la prenda antes de sumar', async () => {
      const { ejecutadas } = conexion([LOCK(), ['FROM users', [{ id: 5 }]], STOCK('5'), INSERTA]);
      prendaFinal();
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: entrega }));
      expect(res.statusCode).toBe(201);
      const [ins] = insertados(ejecutadas);
      expect(ins.params.slice(0, 7)).toEqual([3, 'M', 'entrega', -3, 5, null, null]);
      const iLock = ejecutadas.findIndex(e => e.sql.includes('FOR UPDATE'));
      const iSuma = ejecutadas.findIndex(e => e.sql.includes('SUM(cantidad)'));
      expect(iLock).toBeLessThan(iSuma);
    });

    it('entrega a texto libre deja empleado a NULL, y a prenda retirada con stock sí', async () => {
      const { ejecutadas } = conexion([LOCK({ ...PRENDA, activo: 0 }), STOCK('5'), INSERTA]);
      prendaFinal();
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: { ...entrega, empleado_id: undefined, destino: 'Evento X' } }));
      expect(res.statusCode).toBe(201);
      expect(insertados(ejecutadas)[0].params.slice(4, 6)).toEqual([null, 'Evento X']);
    });
  });

  describe('createMovimiento: devolución', () => {
    const dev = { tipo: 'devolucion', prenda_id: 3, talla: 'M', cantidad: 2, empleado_id: 5 };

    it('suma +2 con empleado, admite empleado de baja y mira el neto tras el candado', async () => {
      const { ejecutadas } = conexion([LOCK(), ['SELECT id FROM users WHERE id = ?', [{ id: 5 }]], NETO('3'), INSERTA]);
      query.mockResolvedValueOnce([FILA_PRENDA]);
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: dev }));
      expect(res.statusCode).toBe(201);
      expect(res._json.message).toBe('Devolución apuntada');
      expect(insertados(ejecutadas)[0].params.slice(2, 5)).toEqual(['devolucion', 2, 5]);
      const sqlUsers = ejecutadas.find(e => e.sql.includes('FROM users')).sql;
      expect(sqlUsers).not.toMatch(/activo|deleted_at/);
      const iLock = ejecutadas.findIndex(e => e.sql.includes('FOR UPDATE'));
      const iNeto = ejecutadas.findIndex(e => e.sql.includes('AS neto'));
      expect(iLock).toBeLessThan(iNeto);
    });

    it('422 si el empleado no existe', async () => {
      conexion([LOCK(), ['FROM users', []]]);
      expect((await llamar(ctrl.createMovimiento, peticion({ body: dev }))).res.statusCode).toBe(422);
    });

    it('409 con más de lo que tiene, y con neto 0', async () => {
      conexion([LOCK(), ['FROM users', [{ id: 5 }]], NETO('1')]);
      const a = await llamar(ctrl.createMovimiento, peticion({ body: dev }));
      expect(a.res.statusCode).toBe(409);
      expect(a.res._json.message).toBe('Ese empleado solo tiene 1 de esa talla');
      conexion([LOCK(), ['FROM users', [{ id: 5 }]], NETO('0')]);
      const b = await llamar(ctrl.createMovimiento, peticion({ body: dev }));
      expect(b.res._json.message).toBe('A ese empleado no le consta ninguna de esa talla');
    });

    it('con destino no consulta el neto, y vale con la prenda retirada', async () => {
      const { ejecutadas } = conexion([LOCK({ ...PRENDA, activo: 0 }), INSERTA]);
      query.mockResolvedValueOnce([FILA_PRENDA]);
      const { res } = await llamar(ctrl.createMovimiento, peticion({ body: { ...dev, empleado_id: undefined, destino: 'Evento X' } }));
      expect(res.statusCode).toBe(201);
      expect(ejecutadas.some(e => e.sql.includes('AS neto'))).toBe(false);
    });
  });

  describe('recuentoPrenda', () => {
    const peti = (body, id = '3') => peticion({ params: { id }, body });

    it('400 y 404 de validación', async () => {
      expect((await llamar(ctrl.recuentoPrenda, peti({ tallas: {} }, 'abc'))).res.statusCode).toBe(404);
      for (const body of [{ tallas: {} }, { tallas: [] }, {}, { tallas: { '5XL': 1 } }, { tallas: { M: -1 } }, { tallas: { M: 1 }, notas: 'x'.repeat(256) }]) {
        expect((await llamar(ctrl.recuentoPrenda, peti(body))).res.statusCode).toBe(400);
      }
    });

    it('404 si la prenda no existe', async () => {
      conexion([LOCK(null)]);
      expect((await llamar(ctrl.recuentoPrenda, peti({ tallas: { M: 1 } }))).res.statusCode).toBe(404);
    });

    it('ajusta solo las tallas contadas y con diferencia, y audita', async () => {
      const { ejecutadas } = conexion([LOCK(), [STOCK('x')[0], ((p) => [{ stock: p[1] === 'M' ? 7 : 3 }])], INSERTA]);
      query.mockResolvedValueOnce([FILA_PRENDA]);
      const { res } = await llamar(ctrl.recuentoPrenda, peti({ tallas: { XL: 3, M: 4 } }));
      expect(res._json.message).toBe('Recuento apuntado: 1 talla ajustada');
      const ins = insertados(ejecutadas);
      expect(ins).toHaveLength(1);
      expect(ins[0].params.slice(0, 2)).toEqual([3, 'M']);
      expect(ins[0].params[2]).toBe(-3);
      expect(ins[0].params[3]).toBe('Recuento');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'recuento_ropa',
        details: { prenda: 'Polo', tallas: [{ talla: 'M', antes: 7, contado: 4, diferencia: -3 }] },
      }));
    });

    it('si cuadra no apunta ni audita; varias tallas en plural', async () => {
      conexion([LOCK(), STOCK('4')]);
      query.mockResolvedValueOnce([FILA_PRENDA]);
      const a = await llamar(ctrl.recuentoPrenda, peti({ tallas: { M: 4 } }));
      expect(a.res._json.message).toBe('El recuento cuadra: no se ha apuntado nada');
      expect(logAudit).not.toHaveBeenCalled();
      conexion([LOCK(), STOCK('0'), INSERTA]);
      query.mockResolvedValueOnce([FILA_PRENDA]);
      const b = await llamar(ctrl.recuentoPrenda, peti({ tallas: { M: 4, L: 2 }, notas: 'Inventario' }));
      expect(b.res._json.message).toBe('Recuento apuntado: 2 tallas ajustadas');
    });
  });

  describe('listMovimientos', () => {
    const lista = async (q) => {
      query.mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([[{ id: 1 }]]);
      return llamar(ctrl.listMovimientos, peticion({ query: q }));
    };

    it('400: tipo raro, empleado raro, empleado con entrada, prenda rara', async () => {
      for (const q of [{ tipo: 'x' }, { empleado: 'abc' }, { empleado: '3', tipo: 'entrada' }, { prenda_id: 'x' }]) {
        expect((await llamar(ctrl.listMovimientos, peticion({ query: q }))).res.statusCode).toBe(400);
      }
    });

    it('empleado y devolución filtran por tipo y empleado', async () => {
      const { res } = await lista({ empleado: '3', tipo: 'devolucion', prenda_id: '2' });
      expect(res.statusCode).toBe(200);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('m.tipo = ?');
      expect(sql).toContain('m.empleado_id = ?');
      expect(params).toEqual([2, 'devolucion', 3]);
    });

    it('«otros» sin tipo mira entrega y devolución con empleado NULL', async () => {
      await lista({ empleado: 'otros' });
      const [sql] = query.mock.calls[0];
      expect(sql).toContain('m.empleado_id IS NULL');
      expect(sql).toContain("m.tipo IN ('entrega', 'devolucion')");
    });

    it('tipo suelto y paginación', async () => {
      await lista({ tipo: 'entrada', page: '2' });
      expect(query.mock.calls[0][1]).toEqual(['entrada']);
      expect(query.mock.calls[1][1]).toEqual(['entrada', 50, 50]);
    });
  });

  describe('listEmpleados', () => {
    it('solo id, nombre y activo', async () => {
      query.mockResolvedValueOnce([[{ id: 1, nombre: 'Ana', activo: 1, email: 'x', dni: 'y' }, { id: 2, nombre: 'Luis', activo: 0 }]]);
      const { res } = await llamar(ctrl.listEmpleados, peticion());
      expect(res._json.data).toEqual([{ id: 1, nombre: 'Ana', activo: true }, { id: 2, nombre: 'Luis', activo: false }]);
    });
  });

  describe('entregado', () => {
    it('400 sin empleado o con uno raro', async () => {
      expect((await llamar(ctrl.entregado, peticion({ query: {} }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.entregado, peticion({ query: { empleado: 'abc' } }))).res.statusCode).toBe(400);
    });

    it('números con su signo: entrega 5 y devolución 2', async () => {
      query.mockResolvedValueOnce([[{ prenda_id: 3, prenda: 'Polo', talla: 'M', entregado: '5', devuelto: '2', neto: '3' }]]);
      const { res } = await llamar(ctrl.entregado, peticion({ query: { empleado: '5' } }));
      expect(res._json.data[0]).toMatchObject({ entregado: 5, devuelto: 2, neto: 3 });
      expect(query.mock.calls[0][1]).toEqual([5]);
    });

    it('«otros» filtra por empleado NULL', async () => {
      query.mockResolvedValueOnce([[]]);
      await llamar(ctrl.entregado, peticion({ query: { empleado: 'otros' } }));
      expect(query.mock.calls[0][0]).toContain('m.empleado_id IS NULL');
    });
  });

  it('un error de BD va a next', async () => {
    query.mockRejectedValue(new Error('caída'));
    for (const [fn, req] of [
      [ctrl.listPrendas, peticion()],
      [ctrl.createPrenda, peticion({ body: { nombre: 'A' } })],
      [ctrl.listMovimientos, peticion()],
      [ctrl.listEmpleados, peticion()],
      [ctrl.entregado, peticion({ query: { empleado: '1' } })],
      [ctrl.updatePrenda, peticion({ params: { id: '1' }, body: {} })],
    ]) {
      const { next } = await llamar(fn, req);
      expect(next).toHaveBeenCalled();
    }
  });
});
