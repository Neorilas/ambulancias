'use strict';

const { query, transaction } = require('../../../config/database');

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const ctrl = require('../../../controllers/gastoServicio.controller');
const S = require('../../../services/gastoServicio.service');
const med = require('../../../services/medicacion.service');
const { logAudit } = require('../../../services/auditoria.service');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');
const { PERMISSIONS } = require('../../../config/constants');

const UUID = '3f2b8c1e-6a4d-4e2b-9c1a-0d7e5f4a3b2c';
const tec = (id) => ({ id, username: `u${id}`, roles: ['tecnico'], permissions: [] });
const GESTOR = { id: 99, username: 'g', roles: ['gestor'], permissions: [PERMISSIONS.MANAGE_TRABAJOS] };
const asigBase = (extra = {}) => ({
  id: 1, user_id: 2, vehicle_id: 4, estado: 'activa', inicio_real_at: new Date(Date.now() - 3600000),
  matricula: '1234ABC', tramo_de: null, solo_personal: false,
  responsables: [{ id: 2 }], personal: [{ id: 3 }], trabajo: { coordinadores: [{ id: 7 }] }, ...extra,
});
const LOTE = { id: 30, ubicacion_id: 8, medicamento_id: 5, caducidad: '2027-03-31', nombre: 'ADRENALINA', stock: 5 };

async function llamar(fn, { user = tec(3), params = { id: '1' }, body = {} } = {}) {
  const res = mockRes();
  const next = mockNext();
  await fn(mockReq({ user, params, body }), res, next);
  if (next.mock.calls.length) throw next.mock.calls[0][0];
  return res;
}

describe('gastoServicio.controller', () => {
  let cargar;
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    query.mockReset();
    transaction.mockReset();
    transaction.mockImplementation(async (cb) => cb({ query: (sql, p) => query(sql, p), execute: (sql, p) => query(sql, p) }));
    cargar = jest.spyOn(S, 'cargarAsignacion').mockResolvedValue(asigBase());
    jest.spyOn(S, 'leerGasto').mockResolvedValue([]);
    jest.spyOn(S, 'ubicacionDe').mockResolvedValue({ id: 8, nombre: 'UVI-07' });
  });

  describe('GET gasto', () => {
    it('404 si no existe; 403 a quien no va ni coordina', async () => {
      cargar.mockResolvedValueOnce(null);
      expect((await llamar(ctrl.getGasto)).statusCode).toBe(404);
      expect((await llamar(ctrl.getGasto, { user: tec(8) })).statusCode).toBe(403);
    });

    it('el coordinador que no va lo ve, sin poder apuntar', async () => {
      const res = await llamar(ctrl.getGasto, { user: tec(7) });
      expect(res.statusCode).toBe(200);
      expect(res._json.data).toEqual(expect.objectContaining({ tandas: [], abierta: true, puede_apuntar: false }));
    });

    it('el equipo puede apuntar mientras está abierta; cerrada, no', async () => {
      expect((await llamar(ctrl.getGasto)).
        _json.data.puede_apuntar).toBe(true);
      cargar.mockResolvedValueOnce(asigBase({ estado: 'finalizada', finalizado_at: new Date(), finalizado_por_nombre: 'Luis' }));
      const d = (await llamar(ctrl.getGasto))._json.data;
      expect(d).toEqual(expect.objectContaining({ abierta: false, puede_apuntar: false, finalizado_por: 'Luis' }));
    });
  });

  describe('GET medicacion-disponible', () => {
    it('solo los de la ambulancia y gestión', async () => {
      expect((await llamar(ctrl.getMedicacionDisponible, { user: tec(7) })).statusCode).toBe(403);
      jest.spyOn(S, 'medicacionDisponible').mockResolvedValue({ ubicacion: { id: 8 }, motivo: null, lotes: [LOTE] });
      const res = await llamar(ctrl.getMedicacionDisponible, { user: GESTOR });
      expect(res.statusCode).toBe(200);
      expect(res._json.data.lotes).toHaveLength(1);
      expect(res._json.data.hoy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });

  describe('POST tanda', () => {
    it('403 al coordinador que no va; 400 en un tramo y con la tanda vacía', async () => {
      expect((await llamar(ctrl.postTanda, { user: tec(7), body: { material: 'x' } })).statusCode).toBe(403);
      cargar.mockResolvedValueOnce(asigBase({ tramo_de: 9 }));
      expect((await llamar(ctrl.postTanda, { body: { material: 'x' } }))._json.message).toMatch(/salida/);
      const res = await llamar(ctrl.postTanda, { body: { material: ' ' } });
      expect(res.statusCode).toBe(400);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('cliente_id repetido: 200 con la tanda que ya estaba, sin descontar (aunque ya esté cerrada)', async () => {
      cargar.mockResolvedValueOnce(asigBase({ estado: 'finalizada' }));
      query.mockResolvedValueOnce([[{ id: 44 }]]);
      const res = await llamar(ctrl.postTanda, { body: { cliente_id: UUID, medicacion: [{ lote_id: 30, cantidad: 1 }], caducidades_revisadas: true } });
      expect(res.statusCode).toBe(200);
      expect(res._json.data).toEqual(expect.objectContaining({ tanda_id: 44, ya_registrada: true }));
      expect(transaction).not.toHaveBeenCalled();
    });

    it.each([
      ['sin iniciar', { inicio_real_at: null }, /Inicio/],
      ['finalizada', { estado: 'finalizada' }, /finalizada/],
    ])('409 con la asignación %s', async (_n, extra, msg) => {
      cargar.mockResolvedValueOnce(asigBase(extra));
      const res = await llamar(ctrl.postTanda, { body: { material: 'gasas' } });
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(msg);
    });

    it('medicación en una ambulancia que no es ubicación: 400', async () => {
      S.ubicacionDe.mockResolvedValueOnce(null);
      const res = await llamar(ctrl.postTanda, { body: { medicacion: [{ lote_id: 30, cantidad: 1 }], caducidades_revisadas: true } });
      expect(res.statusCode).toBe(400);
    });

    it('texto solo: la apunta y audita', async () => {
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]]) // FOR UPDATE
        .mockResolvedValueOnce([{ insertId: 50 }]);
      const res = await llamar(ctrl.postTanda, { body: { material: 'gasas' } });
      expect(res.statusCode).toBe(201);
      expect(res._json.data.tanda_id).toBe(50);
      const ins = query.mock.calls[1];
      expect(ins[0]).toContain('INSERT INTO asignacion_gasto_tandas');
      expect(ins[1].slice(0, 5)).toEqual([1, 3, 'servicio', 'gasas', null]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'gasto_apuntado', entityId: 1 }));
    });

    it('con medicación: resta del lote con un uso y guarda la caducidad que se vio', async () => {
      const bloquear = jest.spyOn(med, 'bloquearLoteMed').mockResolvedValue(LOTE);
      const apuntar = jest.spyOn(med, 'apuntar').mockResolvedValue(700);
      query.mockResolvedValueOnce([[]]) // cliente_id libre
        .mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]])
        .mockResolvedValueOnce([{ insertId: 51 }])
        .mockResolvedValueOnce([{}]);
      const res = await llamar(ctrl.postTanda, { body: { cliente_id: UUID, medicacion: [{ lote_id: 30, cantidad: 2 }], caducidades_revisadas: true } });
      expect(res.statusCode).toBe(201);
      expect(bloquear).toHaveBeenCalledWith(expect.anything(), 30);
      expect(apuntar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ loteId: 30, tipo: 'uso', cantidad: -2, notas: 'Asignación #1' }));
      const linea = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO asignacion_medicacion'));
      expect(linea[1]).toEqual([51, 30, 5, '2027-03-31', 2, 700, expect.any(Date)]);
    });

    it.each([
      ['un lote que ya no existe', null, 409, /ya no existe/],
      ['un lote de otra ambulancia', { ...LOTE, ubicacion_id: 9 }, 400, /no es de esta ambulancia/],
      ['un lote caducado', { ...LOTE, caducidad: '2020-01-31' }, 409, /caducado/],
      ['sin bastante stock', { ...LOTE, stock: 1 }, 409, /solo quedan 1/],
    ])('%s: no apunta nada', async (_n, lote, status, msg) => {
      jest.spyOn(med, 'bloquearLoteMed').mockResolvedValue(lote);
      const apuntar = jest.spyOn(med, 'apuntar');
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]])
        .mockResolvedValueOnce([{ insertId: 52 }]);
      const res = await llamar(ctrl.postTanda, { body: { medicacion: [{ lote_id: 30, cantidad: 2 }], caducidades_revisadas: true } });
      expect(res.statusCode).toBe(status);
      expect(res._json.message).toMatch(msg);
      expect(apuntar).not.toHaveBeenCalled();
    });

    it('si el cierre ganó la carrera, 409 dentro de la transacción', async () => {
      query.mockResolvedValueOnce([[{ estado: 'finalizada', inicio_real_at: new Date() }]]);
      const res = await llamar(ctrl.postTanda, { body: { material: 'gasas' } });
      expect(res.statusCode).toBe(409);
      expect(query.mock.calls.some(([sql]) => sql.includes('INSERT INTO asignacion_gasto_tandas'))).toBe(false);
    });

    it('doble envío simultáneo con el mismo cliente_id: el segundo da 200 con la del primero', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ id: 60 }]]);
      transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
      const res = await llamar(ctrl.postTanda, { body: { cliente_id: UUID, material: 'gasas' } });
      expect(res.statusCode).toBe(200);
      expect(res._json.data).toEqual(expect.objectContaining({ tanda_id: 60, ya_registrada: true }));
    });

    it('un duplicado que no es de este cliente_id sigue a next', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]);
      transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
      await expect(llamar(ctrl.postTanda, { body: { cliente_id: UUID, material: 'gasas' } })).rejects.toThrow('dup');
    });

    it('otro error de la BD sigue a next', async () => {
      transaction.mockRejectedValueOnce(new Error('caída'));
      await expect(llamar(ctrl.postTanda, { body: { material: 'gasas' } })).rejects.toThrow('caída');
    });
  });

  describe('PUT texto de una tanda', () => {
    it('409 cerrada; 400 sin texto; 404 de otra asignación', async () => {
      cargar.mockResolvedValueOnce(asigBase({ estado: 'finalizada' }));
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: { material: 'a' } })).statusCode).toBe(409);
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: {} })).statusCode).toBe(400);
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: { material: 'x'.repeat(2001) } })).statusCode).toBe(400);
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]]).mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: { material: 'a' } })).statusCode).toBe(404);
      // finalizada mientras se corregía: 409 dentro de la transacción
      query.mockResolvedValueOnce([[{ estado: 'finalizada', inicio_real_at: new Date() }]]);
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: { material: 'a' } })).statusCode).toBe(409);
    });

    it('vaciar el texto solo si la tanda lleva medicación', async () => {
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]]).mockResolvedValueOnce([[{ id: 5, material: 'gasas', n_med: 0 }]]);
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: { material: '' } })).statusCode).toBe(400);
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]]).mockResolvedValueOnce([[{ id: 5, material: 'gasas', n_med: 1 }]]).mockResolvedValueOnce([{}]);
      expect((await llamar(ctrl.putTanda, { params: { id: '1', tandaId: '5' }, body: { material: '' } })).statusCode).toBe(200);
    });

    it('cualquiera de la ambulancia corrige, y queda auditado con el antes y el después', async () => {
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]]).mockResolvedValueOnce([[{ id: 5, material: 'gasas', n_med: 0 }]]).mockResolvedValueOnce([{}]);
      const res = await llamar(ctrl.putTanda, { user: tec(2), params: { id: '1', tandaId: '5' }, body: { material: ' 3 gasas ' } });
      expect(res.statusCode).toBe(200);
      expect(query.mock.calls[2][1]).toEqual(['3 gasas', expect.any(Date), 2, 5]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'gasto_texto_corregido', details: { tanda_id: 5, antes: 'gasas', despues: '3 gasas' },
      }));
    });
  });

  describe('DELETE línea de medicación', () => {
    const params = { id: '1', lineaId: '9' };
    const LINEA = { id: 9, lote_id: 30, cantidad: 2, movimiento_id: 700, quitada_at: null, tanda_id: 5, caducidad: '2027-03-31', nombre: 'ADRENALINA' };

    it('devuelve el stock con un ajuste enlazado al uso, sin borrarlo', async () => {
      jest.spyOn(med, 'bloquearLoteMed').mockResolvedValue(LOTE);
      const apuntar = jest.spyOn(med, 'apuntar').mockResolvedValue(701);
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]])
        .mockResolvedValueOnce([[LINEA]])
        .mockResolvedValueOnce([{}]);
      const res = await llamar(ctrl.deleteLineaMedicacion, { params });
      expect(res.statusCode).toBe(200);
      expect(apuntar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ loteId: 30, tipo: 'ajuste', cantidad: 2, relacionadoId: 700 }));
      expect(query.mock.calls[2][0]).toContain('UPDATE asignacion_medicacion SET quitada_at');
      expect(query.mock.calls.some(([sql]) => /DELETE/.test(sql))).toBe(false);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'gasto_linea_quitada' }));
    });

    it('ya quitada (doble toque): 200 sin apuntar nada; de otra asignación: 404', async () => {
      const apuntar = jest.spyOn(med, 'apuntar');
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]])
        .mockResolvedValueOnce([[{ ...LINEA, quitada_at: new Date() }]]);
      expect((await llamar(ctrl.deleteLineaMedicacion, { params })).statusCode).toBe(200);
      expect(apuntar).not.toHaveBeenCalled();
      expect(logAudit).not.toHaveBeenCalled();
      query.mockResolvedValueOnce([[{ estado: 'activa', inicio_real_at: new Date() }]]).mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.deleteLineaMedicacion, { params })).statusCode).toBe(404);
    });

    it('si se cerró mientras tanto, 409', async () => {
      query.mockResolvedValueOnce([[{ estado: 'finalizada', inicio_real_at: new Date() }]]);
      expect((await llamar(ctrl.deleteLineaMedicacion, { params })).statusCode).toBe(409);
      expect((await llamar(ctrl.deleteLineaMedicacion, { user: tec(7), params })).statusCode).toBe(403);
    });
  });
});
