'use strict';

/**
 * Tests de controllers/botiquines.controller.js (v68, MAPA_CODIGO.md §2.15).
 * Lo que importa: el traspaso crea DOS movimientos enlazados con signos
 * opuestos, no se puede sacar más de lo que hay (almacén ni botiquín), el
 * solape bloquea con el dónde, el tramo y lo cerrado no admiten botiquín, y
 * no se quita un botiquín del que ya se ha gastado.
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const ctrl = require('../../../controllers/botiquines.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const GESTOR = { id: 9, username: 'gestor', roles: ['gestor'] };
const BOT = { id: 4, nombre: 'Carreras', activo: 1 };
const HOY = '2026-12-20';

/** Una conexión que responde por trozo de SQL; devuelve también lo ejecutado. */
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
const LOCK_BOT = (b = BOT) => ['FROM botiquines WHERE id = ? FOR UPDATE', b ? [b] : []];
const LOTE_ALMACEN = (caducidad = '2027-05-31') => ['FROM material_lotes l JOIN material_productos p ON p.id = l.producto_id\n      WHERE l.id = ? FOR UPDATE',
  [{ id: 8, producto_id: 3, caducidad, nombre: 'Gasas', activo: 1 }]];
const STOCK_ALMACEN = (stock) => ['FROM material_movimientos WHERE lote_id = ?', [{ stock }]];
const LOTE_BOT = (caducidad = '2027-05-31') => ['FROM material_lotes l JOIN material_productos p ON p.id = l.producto_id\n      WHERE l.id = ?',
  [{ id: 8, producto_id: 3, caducidad, nombre: 'Gasas', presentacion: 'Caja', tipo: 'producto' }]];
const STOCK_BOT = (stock) => ['FROM botiquin_movimientos WHERE botiquin_id = ? AND lote_id = ? FOR SHARE', [{ stock }]];
const INS_MAT = ['INSERT INTO material_movimientos', { insertId: 700 }];
const INS_BOT = ['INSERT INTO botiquin_movimientos', { insertId: 800 }];
const HIST_BOT = (n = 1) => ['SELECT COUNT(*) AS n FROM botiquin_movimientos WHERE botiquin_id = ? AND lote_id = ?', [{ n }]];
const insertados = (ej, tabla) => ej.filter(e => e.sql.includes(`INSERT INTO ${tabla}`));

function llamar(fn, req) {
  const res = mockRes();
  const next = mockNext();
  return fn(req, res, next).then(() => ({ res, next }));
}
const peticion = (extra) => mockReq({ user: GESTOR, ...extra });
const FICHA = { id: 4, nombre: 'Carreras', notas: null, activo: 1, unidades: '10', lineas: '1', proxima_caducidad: null, caducados: '0' };

describe('botiquines.controller', () => {
  beforeEach(() => {
    query.mockReset();
    transaction.mockReset();
    logAudit.mockReset();
  });

  describe('alta y edición', () => {
    it('400 sin nombre o con nombre/notas largos; 409 si ya hay uno activo igual', async () => {
      expect((await llamar(ctrl.createBotiquin, peticion({ body: {} }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.createBotiquin, peticion({ body: { nombre: 'x'.repeat(101) } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.createBotiquin, peticion({ body: { nombre: 'a', notas: 'x'.repeat(256) } }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[{ id: 1 }]]);
      const { res } = await llamar(ctrl.createBotiquin, peticion({ body: { nombre: 'Carreras' } }));
      expect(res.statusCode).toBe(409);
    });

    it('crea el botiquín sin material y audita', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 4 }]).mockResolvedValueOnce([[FICHA]]);
      const { res } = await llamar(ctrl.createBotiquin, peticion({ body: { nombre: ' Kickboxing ', notas: 'cuadrilátero' } }));
      expect(res.statusCode).toBe(201);
      expect(query.mock.calls[1][1].slice(0, 3)).toEqual(['Kickboxing', 'cuadrilátero', 9]);
      expect(res._json.data).toMatchObject({ id: 4, activo: true, unidades: 10 });
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'create_botiquin', entityType: 'botiquin', entityId: 4 }));
    });

    it('retirar con stock: 409; con asignación abierta: 409; vacío y sin asignaciones: lo retira', async () => {
      let r = conexion([LOCK_BOT(), ['HAVING SUM(cantidad)', [{ n: 3 }]]]);
      let { res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { activo: false } }));
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/todavía tiene material/);

      r = conexion([LOCK_BOT(), ['HAVING SUM(cantidad)', [{ n: 0 }]], ['al.estado IN', [{ id: 77 }]]]);
      ({ res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { activo: false } })));
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/asignación abierta/);
      expect(r.ejecutadas.some(e => e.sql.includes('UPDATE botiquines'))).toBe(false);

      r = conexion([LOCK_BOT(), ['HAVING SUM(cantidad)', [{ n: 0 }]]]);
      query.mockResolvedValueOnce([[{ ...FICHA, activo: 0 }]]);
      ({ res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { activo: false } })));
      expect(res.statusCode).toBe(200);
      expect(r.ejecutadas.some(e => e.sql.includes('UPDATE botiquines SET activo = ?'))).toBe(true);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'update_botiquin' }));
    });

    it('renombrar a un nombre que ya tiene otro activo: 409; 404 si no existe; 400 sin cambios', async () => {
      conexion([LOCK_BOT(), ['AND activo = 1 AND id <> ?', [{ id: 9 }]]]);
      let { res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { nombre: 'Otro' } }));
      expect(res.statusCode).toBe(409);
      conexion([LOCK_BOT(null)]);
      ({ res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { notas: 'x' } })));
      expect(res.statusCode).toBe(404);
      ({ res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: {} })));
      expect(res.statusCode).toBe(400);
      ({ res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { activo: 'si' } })));
      expect(res.statusCode).toBe(400);
    });

    it('reactivar comprueba el nombre', async () => {
      conexion([LOCK_BOT({ ...BOT, activo: 0 }), ['AND activo = 1 AND id <> ?', [{ id: 9 }]]]);
      const { res } = await llamar(ctrl.updateBotiquin, peticion({ params: { id: '4' }, body: { activo: true } }));
      expect(res.statusCode).toBe(409);
    });
  });

  describe('lecturas', () => {
    it('la lista trae en servicio y próxima por botiquín, y los retirados solo si se piden', async () => {
      query.mockResolvedValueOnce([[FICHA, { ...FICHA, id: 5, nombre: 'Kick' }]])
        .mockResolvedValueOnce([[
          { botiquin_id: 4, asignacion_id: 1, estado: 'activa', ambulancia: 'UVI-07', identificador: 'TRB-1' },
          { botiquin_id: 4, asignacion_id: 2, estado: 'programada', ambulancia: 'UVI-08', identificador: 'TRB-2' },
        ]]);
      const { res } = await llamar(ctrl.listBotiquines, peticion());
      expect(query.mock.calls[0][0]).toContain('WHERE b.activo = 1');
      const [a, b] = res._json.data.botiquines;
      expect(a.en_servicio.asignacion_id).toBe(1);
      expect(a.proxima.asignacion_id).toBe(2);
      expect(b.en_servicio).toBeNull();
      expect(res._json.data.hoy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      query.mockReset();
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]);
      await llamar(ctrl.listBotiquines, peticion({ query: { retirados: '1' } }));
      expect(query.mock.calls[0][0]).not.toContain('WHERE b.activo = 1');
    });

    it('la ficha: 404 si no existe; con stock, asignaciones y pendiente de reponer', async () => {
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.getBotiquin, peticion({ params: { id: '4' } }))).res.statusCode).toBe(404);
      query.mockReset();
      query.mockResolvedValueOnce([[FICHA]])
        .mockResolvedValueOnce([[{ lote_id: 8, producto_id: 3, nombre: 'Gasas', cantidad: '7', caducidad: '2027-05-31' }]])
        .mockResolvedValueOnce([[
          { asignacion_id: 1, estado: 'finalizada', fecha_inicio: new Date() },
          { asignacion_id: 2, estado: 'programada', fecha_inicio: new Date() },
        ]])
        .mockResolvedValueOnce([[{ asignacion_id: 1 }]]);
      const { res } = await llamar(ctrl.getBotiquin, peticion({ params: { id: '4' } }));
      const d = res._json.data;
      expect(d.stock[0].cantidad).toBe(7);
      // las abiertas primero
      expect(d.asignaciones.map(a => [a.asignacion_id, a.pendiente_reponer])).toEqual([[2, false], [1, true]]);
      expect(query.mock.calls[3][0]).toMatch(/ab\.repuesto_at IS NULL AND al\.estado = 'finalizada'/);
    });

    it('movimientos paginados; 404 si no existe', async () => {
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.listMovimientos, peticion({ params: { id: '4' } }))).res.statusCode).toBe(404);
      query.mockReset();
      query.mockResolvedValueOnce([[{ id: 4 }]]).mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([[{ id: 1, tipo: 'carga', cantidad: 5 }]]);
      const { res } = await llamar(ctrl.listMovimientos, peticion({ params: { id: '4' }, query: { page: '2', limit: '10' } }));
      expect(res.statusCode).toBe(200);
      expect(query.mock.calls[2][1]).toEqual([4, 10, 10]);
    });

    it('almacén: lotes con stock y sin caducar, con búsqueda escapada', async () => {
      query.mockResolvedValueOnce([[{ lote_id: 8, nombre: 'Gasas', stock: '12' }]]);
      const { res } = await llamar(ctrl.listAlmacen, peticion({ query: { buscar: '100%' } }));
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('ls.stock > 0 AND (ls.caducidad IS NULL OR ls.caducidad >= ?)');
      expect(sql).toContain('p.nombre LIKE ?');
      expect(params[1]).toBe('%100\\%%');
      expect(res._json.data[0].stock).toBe(12);
      const larga = await llamar(ctrl.listAlmacen, peticion({ query: { buscar: 'x'.repeat(101) } }));
      expect(larga.res.statusCode).toBe(400);
    });
  });

  describe('carga (almacén → botiquín)', () => {
    it('crea los dos movimientos enlazados con signos opuestos y audita', async () => {
      const { ejecutadas } = conexion([LOCK_BOT(), LOTE_ALMACEN(), STOCK_ALMACEN(20), INS_MAT, INS_BOT]);
      query.mockResolvedValueOnce([[FICHA]]);
      const { res } = await llamar(ctrl.cargar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 10 } }));
      expect(res.statusCode).toBe(201);
      const mat = insertados(ejecutadas, 'material_movimientos')[0];
      expect(mat.sql).toContain("'salida_botiquin'");
      expect(mat.params.slice(0, 3)).toEqual([8, -10, 4]);
      const bot = insertados(ejecutadas, 'botiquin_movimientos')[0];
      // botiquin, lote, tipo, cantidad, material_movimiento_id
      expect(bot.params.slice(0, 5)).toEqual([4, 8, 'carga', 10, 700]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'botiquin_carga', entityId: 4 }));
    });

    it.each([
      ['lote que no existe', [LOCK_BOT(), ['FROM material_lotes l JOIN material_productos p ON p.id = l.producto_id\n      WHERE l.id = ? FOR UPDATE', []]], 404, /Lote no encontrado/],
      ['sin bastante en el almacén', [LOCK_BOT(), LOTE_ALMACEN(), STOCK_ALMACEN(4)], 409, /solo quedan 4 en el almacén/],
      ['almacén vacío', [LOCK_BOT(), LOTE_ALMACEN(), STOCK_ALMACEN(0)], 409, /no queda nada en el almacén/],
      ['lote caducado', [LOCK_BOT(), LOTE_ALMACEN('2020-01-31'), STOCK_ALMACEN(50)], 409, /caducado/],
      ['producto retirado del almacén', [LOCK_BOT(), ['FROM material_lotes l JOIN material_productos p ON p.id = l.producto_id\n      WHERE l.id = ? FOR UPDATE',
        [{ id: 8, producto_id: 3, caducidad: '2027-05-31', nombre: 'Gasas', activo: 0 }]], STOCK_ALMACEN(50)], 409, /producto está retirado/],
      ['botiquín retirado', [LOCK_BOT({ ...BOT, activo: 0 })], 409, /retirado/],
      ['botiquín que no existe', [LOCK_BOT(null)], 404, /Botiquín no encontrado/],
    ])('%s: no apunta nada', async (_n, respuestas, status, msg) => {
      const { ejecutadas } = conexion(respuestas);
      const { res } = await llamar(ctrl.cargar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 10 } }));
      expect(res.statusCode).toBe(status);
      expect(res._json.message).toMatch(msg);
      expect(ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });

    it('400 sin lote o con cantidad rara', async () => {
      expect((await llamar(ctrl.cargar, peticion({ params: { id: '4' }, body: { cantidad: 1 } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.cargar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 0 } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.cargar, peticion({ params: { id: 'x' }, body: { lote_id: 8, cantidad: 1 } }))).res.statusCode).toBe(404);
    });
  });

  describe('devolución, descarte y recuento', () => {
    it('devolver: dos movimientos enlazados (−N en el botiquín, +N en el almacén)', async () => {
      const { ejecutadas } = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(6), INS_MAT, INS_BOT]);
      query.mockResolvedValueOnce([[FICHA]]);
      const { res } = await llamar(ctrl.devolver, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 2 } }));
      expect(res.statusCode).toBe(200);
      expect(insertados(ejecutadas, 'material_movimientos')[0].sql).toContain("'devolucion_botiquin'");
      expect(insertados(ejecutadas, 'material_movimientos')[0].params.slice(0, 3)).toEqual([8, 2, 4]);
      expect(insertados(ejecutadas, 'botiquin_movimientos')[0].params.slice(0, 5)).toEqual([4, 8, 'devolucion', -2, 700]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'botiquin_devolucion' }));
    });

    it('devolver más de lo que hay: 409, y nada apuntado', async () => {
      const { ejecutadas } = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(1)]);
      const { res } = await llamar(ctrl.devolver, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 2 } }));
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/solo quedan 1 en el botiquín/);
      expect(ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });

    it('descartar: exige motivo, solo baja el botiquín (no toca el almacén)', async () => {
      expect((await llamar(ctrl.descartar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 1 } }))).res.statusCode).toBe(400);
      const { ejecutadas } = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(3), INS_BOT]);
      query.mockResolvedValueOnce([[FICHA]]);
      const { res } = await llamar(ctrl.descartar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 3, notas: 'Caducadas' } }));
      expect(res.statusCode).toBe(200);
      expect(insertados(ejecutadas, 'material_movimientos')).toHaveLength(0);
      expect(insertados(ejecutadas, 'botiquin_movimientos')[0].params.slice(0, 4)).toEqual([4, 8, 'descarte', -3]);
      const mas = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(1)]);
      const r = await llamar(ctrl.descartar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad: 3, notas: 'x' } }));
      expect(r.res.statusCode).toBe(409);
      expect(mas.ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });

    it('recuento: apunta el ajuste por la diferencia; si cuadra, no apunta nada', async () => {
      let r = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(5), HIST_BOT(), INS_BOT]);
      query.mockResolvedValueOnce([[FICHA]]);
      let { res } = await llamar(ctrl.recontar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad_real: 8 } }));
      expect(res.statusCode).toBe(200);
      expect(insertados(r.ejecutadas, 'botiquin_movimientos')[0].params.slice(0, 4)).toEqual([4, 8, 'ajuste', 3]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'botiquin_recuento' }));
      logAudit.mockReset();
      r = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(5), HIST_BOT(), INS_BOT]);
      query.mockResolvedValueOnce([[FICHA]]);
      ({ res } = await llamar(ctrl.recontar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad_real: 5 } })));
      expect(res._json.message).toMatch(/cuadraba/);
      expect(r.ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
      expect(logAudit).not.toHaveBeenCalled();
      // contar 0 vale; negativo no
      r = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(5), HIST_BOT(), INS_BOT]);
      query.mockResolvedValueOnce([[FICHA]]);
      ({ res } = await llamar(ctrl.recontar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad_real: 0 } })));
      expect(insertados(r.ejecutadas, 'botiquin_movimientos')[0].params.slice(0, 4)).toEqual([4, 8, 'ajuste', -5]);
      ({ res } = await llamar(ctrl.recontar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad_real: -1 } })));
      expect(res.statusCode).toBe(400);
    });

    it('recuento de un lote que nunca estuvo en el botiquín: 409, no crea stock', async () => {
      const r = conexion([LOCK_BOT(), LOTE_BOT(), STOCK_BOT(0), HIST_BOT(0), INS_BOT]);
      const { res } = await llamar(ctrl.recontar, peticion({ params: { id: '4' }, body: { lote_id: 8, cantidad_real: 50 } }));
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/añádelo desde el almacén/);
      expect(r.ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });
  });

  describe('asignar a una ambulancia', () => {
    const ASIG = { id: 21, trabajo_id: 3, estado: 'programada', tramo_de: null, fecha_inicio: new Date('2026-12-21T07:00:00Z'), fecha_fin: new Date('2026-12-21T13:00:00Z') };
    const LOCK_ASIG = (a = ASIG) => ['FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL FOR UPDATE', a ? [a] : []];
    const SOLAPE = ['FROM asignacion_botiquines ab\n       JOIN asignaciones_libres al', []];
    const peticionAsig = () => peticion({ params: { asignacionId: '21' }, body: { botiquin_id: 4 } });

    it('lo añade y devuelve los que lleva', async () => {
      const { ejecutadas } = conexion([LOCK_ASIG(), LOCK_BOT(), SOLAPE, ['INSERT INTO asignacion_botiquines', { affectedRows: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 4, nombre: 'Carreras' }]]);
      const { res } = await llamar(ctrl.asignar, peticionAsig());
      expect(res.statusCode).toBe(200);
      expect(res._json.data.botiquines).toEqual([{ id: 4, nombre: 'Carreras' }]);
      expect(ejecutadas.find(e => e.sql.includes('INSERT INTO asignacion_botiquines')).params.slice(0, 3)).toEqual([21, 4, 9]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'asignar_botiquin', entityId: 4 }));
    });

    it('la comprobación del solape excluye la propia asignación y su cadena, y deja pasar LEFT JOIN a vehicles', async () => {
      const { ejecutadas } = conexion([LOCK_ASIG({ ...ASIG, tramo_de: null }), LOCK_BOT(), SOLAPE, ['INSERT INTO asignacion_botiquines', { affectedRows: 1 }]]);
      query.mockResolvedValueOnce([[]]);
      await llamar(ctrl.asignar, peticionAsig());
      const s = ejecutadas.find(e => e.sql.includes('al.fecha_inicio < ?'));
      expect(s.sql).toMatch(/LEFT JOIN vehicles v/);
      expect(s.sql).toMatch(/COALESCE\(al\.tramo_de, al\.id\) <> \?/);
      // botiquín, asignación, fin, inicio, raíz
      expect(s.params).toEqual([4, 21, ASIG.fecha_fin, ASIG.fecha_inicio, 21]);
    });

    it('si ya lo llevaba, 200 sin duplicar ni auditar', async () => {
      const { ejecutadas } = conexion([LOCK_ASIG(), LOCK_BOT(), SOLAPE, ['SELECT 1 FROM asignacion_botiquines', [{ 1: 1 }]]]);
      query.mockResolvedValueOnce([[{ id: 4, nombre: 'Carreras' }]]);
      const { res } = await llamar(ctrl.asignar, peticionAsig());
      expect(res.statusCode).toBe(200);
      expect(res._json.message).toMatch(/ya iba/);
      expect(logAudit).not.toHaveBeenCalled();
      expect(ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });

    it('solape con otra asignación abierta: 409 con dónde está, y no inserta', async () => {
      const { ejecutadas } = conexion([LOCK_ASIG(), LOCK_BOT(), ['FROM asignacion_botiquines ab\n       JOIN asignaciones_libres al', [{
        id: 30, fecha_inicio: new Date('2026-12-21T07:00:00Z'), fecha_fin: new Date('2026-12-21T12:00:00Z'),
        identificador: 'TRB-2026-0130', nombre: 'Carrera', ambulancia: 'UVI-07',
      }]]]);
      const { res } = await llamar(ctrl.asignar, peticionAsig());
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/UVI-07 · TRB-2026-0130, 21\/12 08:00–13:00/);
      expect(ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });

    it.each([
      ['asignación inexistente', [LOCK_ASIG(null)], 404],
      ['tramo de un encadenado', [LOCK_ASIG({ ...ASIG, tramo_de: 5 })], 400],
      ['finalizada', [LOCK_ASIG({ ...ASIG, estado: 'finalizada' })], 409],
      ['cancelada', [LOCK_ASIG({ ...ASIG, estado: 'cancelada' })], 409],
      ['botiquín inexistente', [LOCK_ASIG(), LOCK_BOT(null)], 404],
      ['botiquín retirado', [LOCK_ASIG(), LOCK_BOT({ ...BOT, activo: 0 })], 409],
    ])('%s', async (_n, respuestas, status) => {
      const { ejecutadas } = conexion(respuestas);
      const { res } = await llamar(ctrl.asignar, peticionAsig());
      expect(res.statusCode).toBe(status);
      expect(ejecutadas.some(e => e.sql.includes('INSERT'))).toBe(false);
    });

    it('400 sin botiquín_id; 404 con id de asignación raro', async () => {
      expect((await llamar(ctrl.asignar, peticion({ params: { asignacionId: '21' }, body: {} }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.asignar, peticion({ params: { asignacionId: 'x' }, body: { botiquin_id: 4 } }))).res.statusCode).toBe(404);
    });
  });

  describe('quitar de una ambulancia', () => {
    const LOCK_ASIG = (estado = 'programada') => ['FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [{ id: 21, trabajo_id: 3, estado }]];
    const LLEVA = ['FROM asignacion_botiquines WHERE asignacion_id = ? AND botiquin_id = ?', [{ id: 55 }]];
    const peticionQuitar = () => peticion({ params: { asignacionId: '21', botiquinId: '4' } });

    it('lo quita y audita', async () => {
      const { ejecutadas } = conexion([LOCK_ASIG(), LOCK_BOT(), LLEVA]);
      query.mockResolvedValueOnce([[]]);
      const { res } = await llamar(ctrl.quitar, peticionQuitar());
      expect(res.statusCode).toBe(200);
      expect(ejecutadas.find(e => e.sql.includes('DELETE FROM asignacion_botiquines')).params).toEqual([55]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'quitar_botiquin' }));
    });

    it('con gasto de ese botiquín en la asignación: 409 y no lo borra', async () => {
      const { ejecutadas } = conexion([LOCK_ASIG(), LOCK_BOT(), LLEVA, ['FROM asignacion_gasto_tandas WHERE asignacion_id = ? AND botiquin_id = ?', [{ id: 9 }]]]);
      const { res } = await llamar(ctrl.quitar, peticionQuitar());
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/ya se ha apuntado gasto/);
      expect(ejecutadas.some(e => e.sql.includes('DELETE'))).toBe(false);
    });

    it.each([
      ['asignación finalizada', [LOCK_ASIG('finalizada')], 409],
      ['no lo llevaba', [LOCK_ASIG(), LOCK_BOT(), ['FROM asignacion_botiquines WHERE asignacion_id = ? AND botiquin_id = ?', []]], 404],
      ['botiquín inexistente', [LOCK_ASIG(), LOCK_BOT(null)], 404],
    ])('%s', async (_n, respuestas, status) => {
      conexion(respuestas);
      expect((await llamar(ctrl.quitar, peticionQuitar())).res.statusCode).toBe(status);
    });

    it('404 con ids raros', async () => {
      expect((await llamar(ctrl.quitar, peticion({ params: { asignacionId: 'x', botiquinId: '4' } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.quitar, peticion({ params: { asignacionId: '21', botiquinId: 'x' } }))).res.statusCode).toBe(404);
    });
  });

  describe('para-asignacion', () => {
    it('marca los que ya lleva y los ocupados con su texto', async () => {
      const asig = { id: 21, tramo_de: null, fecha_inicio: new Date('2026-12-21T07:00:00Z'), fecha_fin: new Date('2026-12-21T13:00:00Z') };
      query.mockResolvedValueOnce([[asig]])
        .mockResolvedValueOnce([[{ id: 4, nombre: 'Carreras' }, { id: 5, nombre: 'Kickboxing' }, { id: 6, nombre: 'Rally' }]])
        .mockResolvedValueOnce([[{ botiquin_id: 4 }]])
        .mockResolvedValueOnce([[]]) // Kickboxing libre
        .mockResolvedValueOnce([[{ id: 30, fecha_inicio: new Date('2026-12-21T08:00:00Z'), fecha_fin: new Date('2026-12-21T10:00:00Z'), identificador: 'TRB-9', ambulancia: 'UVI-07' }]]);
      const { res } = await llamar(ctrl.paraAsignacion, peticion({ params: { asignacionId: '21' } }));
      expect(res._json.data).toEqual([
        { id: 4, nombre: 'Carreras', ya_lleva: true, ocupado: null },
        { id: 5, nombre: 'Kickboxing', ya_lleva: false, ocupado: null },
        { id: 6, nombre: 'Rally', ya_lleva: false, ocupado: 'En UVI-07 · TRB-9, 21/12 09:00–11:00' },
      ]);
    });

    it('404 si la asignación no existe o el id es raro', async () => {
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.paraAsignacion, peticion({ params: { asignacionId: '21' } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.paraAsignacion, peticion({ params: { asignacionId: 'x' } }))).res.statusCode).toBe(404);
    });
  });

  it('un fallo de la BD sigue a next', async () => {
    query.mockRejectedValueOnce(new Error('caída'));
    const { next } = await llamar(ctrl.listBotiquines, peticion());
    expect(next).toHaveBeenCalled();
    expect(HOY).toBeTruthy();
  });
});
