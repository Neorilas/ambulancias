'use strict';

/**
 * Tests de controllers/medicacion.controller.js (MAPA_CODIGO.md §2.13).
 *
 * Lo que importa: que el stock salga de sumar movimientos, que ninguna resta
 * deje un lote en negativo (409), que el descarte por caducidad exija fecha,
 * que la reposición exija caducidad y se reparta entre los descartes, que el
 * traslado apunte dos movimientos enlazados, que la carga de la lista mínima
 * respete `usa_minimo`, y que avisos y caducidades usen 30 días y el «hoy» de
 * España.
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));
jest.mock('../../../utils/fecha.utils', () => ({
  ...jest.requireActual('../../../utils/fecha.utils'),
  fechaEnEspana: jest.fn(() => '2026-12-07'),
}));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const { fechaEnEspana } = require('../../../utils/fecha.utils');
const ctrl = require('../../../controllers/medicacion.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const ADMIN = { id: 67, username: 'fjtamayo', roles: ['administrador'] };

const LOTE = { id: 4, ubicacion_id: 1, medicamento_id: 7, caducidad: '2026-12-01', nombre: 'ADRENALINA', tipo_dosis: 'inyectable' };
const LOTE_SIN_FECHA = { ...LOTE, caducidad: null };

/** Conexión de la transacción: cada consulta se responde por un trozo de su SQL. */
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

/** Las respuestas de bloquearLoteMed: el lote y su suma. */
const LOCK = (lote, stock) => [
  ['FROM medicacion_lotes l JOIN medicamentos m', [lote]],
  ['SELECT COALESCE(SUM(cantidad), 0) AS stock FROM medicacion_movimientos', [{ stock }]],
];
const INSERTA = ['INSERT INTO medicacion_movimientos', { insertId: 100 }];
const apuntados = (ejecutadas) => ejecutadas.filter(e => e.sql.includes('INSERT INTO medicacion_movimientos'));

function llamar(fn, req) {
  const res = mockRes();
  const next = mockNext();
  return fn(req, res, next).then(() => ({ res, next }));
}
const peticion = (extra) => mockReq({ user: ADMIN, ...extra });

describe('medicacion.controller', () => {
  beforeEach(() => {
    query.mockReset();
    transaction.mockReset();
    logAudit.mockReset();
    fechaEnEspana.mockReturnValue('2026-12-07');
  });

  describe('catálogo', () => {
    it('lista con números y booleanos', async () => {
      query.mockResolvedValueOnce([[{ id: 1, nombre: 'A', tipo_dosis: 'blister', minimo_ambulancia: '2', activo: 1 }]]);
      const { res } = await llamar(ctrl.listMedicamentos, peticion());
      expect(res._json.data[0]).toMatchObject({ minimo_ambulancia: 2, activo: true });
    });

    it.each([
      [{ nombre: '', tipo_dosis: 'blister' }],
      [{ nombre: 'X', tipo_dosis: 'jarabe' }],
      [{ nombre: 'X', tipo_dosis: 'blister', minimo_ambulancia: 'x' }],
      [{ nombre: 'x'.repeat(151), tipo_dosis: 'blister' }],
    ])('crear con datos mal: 400 (%j)', async (body) => {
      const { res } = await llamar(ctrl.createMedicamento, peticion({ body }));
      expect(res.statusCode).toBe(400);
    });

    it('editar: activo tiene que ser booleano', async () => {
      const { res } = await llamar(ctrl.updateMedicamento, peticion({ params: { id: '3' }, body: { activo: 'false' } }));
      expect(res.statusCode).toBe(400);
    });

    it('crear: 409 si ya hay uno con ese nombre y tipo (activo o no)', async () => {
      query.mockResolvedValueOnce([[{ id: 1, activo: 1 }]]);
      expect((await llamar(ctrl.createMedicamento, peticion({ body: { nombre: 'NOLOTIL', tipo_dosis: 'blister' } }))).res.statusCode).toBe(409);
      query.mockResolvedValueOnce([[{ id: 1, activo: 0 }]]);
      const { res } = await llamar(ctrl.createMedicamento, peticion({ body: { nombre: 'NOLOTIL', tipo_dosis: 'blister' } }));
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toMatch(/desactivado/);
    });

    it('crear: lo da de alta y lo audita', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 50 }]);
      const { res } = await llamar(ctrl.createMedicamento, peticion({ body: { nombre: ' NOLOTIL ', tipo_dosis: 'blister', minimo_ambulancia: 3 } }));
      expect(res.statusCode).toBe(201);
      // v67: sin decirlo, un nombre sin «suero» no es suero
      expect(query.mock.calls[1][1].slice(0, 4)).toEqual(['NOLOTIL', 'blister', 0, 3]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'create_medicamento', entityId: 50 }));
    });

    it('crear (v67): «suero» en el nombre lo marca como suero; la casilla manda si viene', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 51 }]);
      await llamar(ctrl.createMedicamento, peticion({ body: { nombre: 'Suero fisiológico', tipo_dosis: 'botes' } }));
      expect(query.mock.calls[1][1][2]).toBe(1);
      query.mockReset();
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 52 }]);
      await llamar(ctrl.createMedicamento, peticion({ body: { nombre: 'Suero X', tipo_dosis: 'botes', es_suero: false } }));
      expect(query.mock.calls[1][1][2]).toBe(0);
      expect((await llamar(ctrl.createMedicamento, peticion({ body: { nombre: 'A', tipo_dosis: 'botes', es_suero: 'si' } }))).res.statusCode).toBe(400);
    });

    it('listar (v67): es_suero como booleano', async () => {
      query.mockResolvedValueOnce([[{ id: 1, nombre: 'SUERO', tipo_dosis: 'botes', es_suero: 1, minimo_ambulancia: '2', activo: 1 }]]);
      const { res } = await llamar(ctrl.listMedicamentos, peticion({}));
      expect(res._json.data[0]).toEqual(expect.objectContaining({ es_suero: true, minimo_ambulancia: 2, activo: true }));
    });

    it('actualizar: 404, 400 sin cambios, 409 por duplicado y OK con auditoría', async () => {
      expect((await llamar(ctrl.updateMedicamento, peticion({ params: { id: 'x' }, body: { activo: false } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.updateMedicamento, peticion({ params: { id: '3' }, body: {} }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.updateMedicamento, peticion({ params: { id: '3' }, body: { activo: false } }))).res.statusCode).toBe(404);
      query.mockResolvedValueOnce([[{ id: 3, nombre: 'A', tipo_dosis: 'blister' }]]).mockResolvedValueOnce([[{ id: 9 }]]);
      expect((await llamar(ctrl.updateMedicamento, peticion({ params: { id: '3' }, body: { nombre: 'B' } }))).res.statusCode).toBe(409);
      query.mockReset();
      query.mockResolvedValueOnce([[{ id: 3, nombre: 'A', tipo_dosis: 'blister' }]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([{}]);
      const { res } = await llamar(ctrl.updateMedicamento, peticion({ params: { id: '3' }, body: { minimo_ambulancia: 4, activo: false } }));
      expect(res.statusCode).toBe(200);
      expect(query.mock.calls[2][0]).toContain('minimo_ambulancia = ?, activo = ?');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'update_medicamento' }));
    });
  });

  describe('ubicaciones', () => {
    it('lista con resumen (30 días y hoy en España) y los vehículos disponibles', async () => {
      query
        .mockResolvedValueOnce([[{ id: 1, tipo: 'ambulancia', vehicle_id: 5, usa_minimo: 1, nombre: 'UVI-1', caducados: '2', por_caducar: '1', sin_fecha: '0', lotes: '3' },
                                 { id: 2, tipo: 'enfermeria', vehicle_id: null, usa_minimo: 0, nombre: 'Enfermería', caducados: '0', por_caducar: '0', sin_fecha: '0', lotes: '0' }]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 9, medicamento: 'C', tipo_dosis: 'inyectable', stock_valido: '0', minimo: '4' }]])
        .mockResolvedValueOnce([[{ id: 8, alias: 'V.A.L.', matricula: '1234ABC' }]]);
      const { res } = await llamar(ctrl.listUbicaciones, peticion({ query: { disponibles: '1' } }));
      const d = res._json.data;
      expect(query.mock.calls[0][1]).toEqual(['2026-12-07', '2026-12-07', '2027-01-06']);
      expect(d.dias_aviso).toBe(30);
      expect(d.ubicaciones[0]).toMatchObject({ caducados: 2, por_caducar: 1, bajo_minimo: 1, pendientes_reponer: 1, tiene_lotes: true, usa_minimo: true });
      expect(d.ubicaciones[1]).toMatchObject({ tipo: 'enfermeria', tiene_lotes: false, bajo_minimo: 0 });
      expect(d.disponibles).toEqual([{ id: 8, alias: 'V.A.L.', matricula: '1234ABC' }]);
      // un vehículo dado de baja no sale
      expect(query.mock.calls[0][0]).toContain('v.deleted_at IS NULL');
    });

    it('crear: 400 sin vehículo, 404 si está borrado, 409 si ya es ubicación', async () => {
      expect((await llamar(ctrl.createUbicacion, peticion({ body: {} }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5 } }))).res.statusCode).toBe(404);
      query.mockResolvedValueOnce([[{ id: 5, alias: 'V.A.L.' }]]);
      conexion([['SELECT id, activa FROM medicacion_ubicaciones', [{ id: 2, activa: 1 }]]]);
      expect((await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5 } }))).res.statusCode).toBe(409);
    });

    it('crear: nueva con usa_minimo desmarcado por defecto; o reactiva la que había', async () => {
      query.mockResolvedValueOnce([[{ id: 5, alias: 'V.A.L.' }]]);
      const { ejecutadas } = conexion([['INSERT INTO medicacion_ubicaciones', { insertId: 12 }]]);
      const { res } = await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5 } }));
      expect(res.statusCode).toBe(201);
      expect(ejecutadas.at(-1).params.slice(0, 2)).toEqual([5, 0]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_ubicacion_alta', entityId: 12 }));

      query.mockResolvedValueOnce([[{ id: 5, alias: 'V.A.L.' }]]);
      const otra = conexion([['SELECT id, activa FROM medicacion_ubicaciones', [{ id: 3, activa: 0 }]]]);
      const r2 = await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5, usa_minimo: true } }));
      expect(r2.res.statusCode).toBe(201);
      expect(otra.ejecutadas.at(-1).sql).toContain('SET activa = 1');
    });

    it('crear: usa_minimo no booleano da 400; el doble clic (ER_DUP_ENTRY) da 409 y otro error sigue', async () => {
      expect((await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5, usa_minimo: 'false' } }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[{ id: 5, alias: 'UVI-3' }]]);
      transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
      expect((await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5 } }))).res.statusCode).toBe(409);
      query.mockResolvedValueOnce([[{ id: 5, alias: 'UVI-3' }]]);
      transaction.mockRejectedValueOnce(new Error('caída'));
      const { next } = await llamar(ctrl.createUbicacion, peticion({ body: { vehicle_id: 5 } }));
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });

    it('actualizar usa_minimo: valida, 404, 400 en Enfermería y audita', async () => {
      expect((await llamar(ctrl.updateUbicacion, peticion({ params: { id: '1' }, body: { usa_minimo: 'si' } }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.updateUbicacion, peticion({ params: { id: '1' }, body: { usa_minimo: true } }))).res.statusCode).toBe(404);
      query.mockResolvedValueOnce([[{ id: 2, tipo: 'enfermeria', usa_minimo: 0 }]]);
      expect((await llamar(ctrl.updateUbicacion, peticion({ params: { id: '2' }, body: { usa_minimo: true } }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[{ id: 5, tipo: 'ampulario', usa_minimo: 0 }]]);
      expect((await llamar(ctrl.updateUbicacion, peticion({ params: { id: '5' }, body: { usa_minimo: true } }))).res.statusCode).toBe(400);
      query.mockResolvedValueOnce([[{ id: 1, tipo: 'ambulancia', usa_minimo: 0 }]]).mockResolvedValueOnce([{}]);
      const { res } = await llamar(ctrl.updateUbicacion, peticion({ params: { id: '1' }, body: { usa_minimo: true } }));
      expect(res.statusCode).toBe(200);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_ubicacion_minimo' }));
    });

    it('quitar: 404, 400 en Enfermería, 409 con stock, y la desactiva si está vacía', async () => {
      conexion([]);
      expect((await llamar(ctrl.deleteUbicacion, peticion({ params: { id: '1' } }))).res.statusCode).toBe(404);
      conexion([['SELECT id, tipo FROM medicacion_ubicaciones', [{ id: 2, tipo: 'enfermeria' }]]]);
      expect((await llamar(ctrl.deleteUbicacion, peticion({ params: { id: '2' } }))).res.statusCode).toBe(400);
      conexion([['SELECT id, tipo FROM medicacion_ubicaciones', [{ id: 5, tipo: 'ampulario' }]]]);
      expect((await llamar(ctrl.deleteUbicacion, peticion({ params: { id: '5' } }))).res.statusCode).toBe(400);
      conexion([['SELECT id, tipo FROM medicacion_ubicaciones', [{ id: 1, tipo: 'ambulancia' }]],
                ['SELECT COALESCE(SUM(m.cantidad)', [{ stock: '3' }]]]);
      const conStock = await llamar(ctrl.deleteUbicacion, peticion({ params: { id: '1' } }));
      expect(conStock.res.statusCode).toBe(409);
      expect(conStock.res._json.message).toMatch(/trasládala o descártala/);
      const { ejecutadas } = conexion([['SELECT id, tipo FROM medicacion_ubicaciones', [{ id: 1, tipo: 'ambulancia' }]],
                                       ['SELECT COALESCE(SUM(m.cantidad)', [{ stock: '0' }]]]);
      const { res } = await llamar(ctrl.deleteUbicacion, peticion({ params: { id: '1' } }));
      expect(res.statusCode).toBe(200);
      expect(ejecutadas.at(-1).sql).toContain('SET activa = 0');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_ubicacion_baja' }));
    });

    it('detalle: agrupa lotes por medicamento, stock válido sin caducados, y añade los del mínimo que faltan', async () => {
      query
        .mockResolvedValueOnce([[{ id: 1, tipo: 'ambulancia', vehicle_id: 5, usa_minimo: 1, nombre: 'UVI-1' }]])
        .mockResolvedValueOnce([[
          { lote_id: 1, caducidad: '2026-12-01', stock: '5', medicamento_id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo_ambulancia: 7 },
          { lote_id: 2, caducidad: '2027-01-10', stock: '2', medicamento_id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo_ambulancia: 7 },
          { lote_id: 3, caducidad: null, stock: '1', medicamento_id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo_ambulancia: 7 }]])
        .mockResolvedValueOnce([[{ medicamento_id: 7, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo_ambulancia: 7 },
                                 { medicamento_id: 8, nombre: 'ADIRO', tipo_dosis: 'pastillas', minimo_ambulancia: 1 }]])
        .mockResolvedValueOnce([[{ n: 3 }]]);
      const { res } = await llamar(ctrl.getUbicacion, peticion({ params: { id: '1' } }));
      const d = res._json.data;
      expect(d.ubicacion).toMatchObject({ nombre: 'UVI-1', usa_minimo: true, tiene_lotes: true });
      expect(d.medicamentos.map(m => m.nombre)).toEqual(['ADIRO', 'ADRENALINA']);
      expect(d.medicamentos[0]).toMatchObject({ stock: 0, minimo: 1, lotes: [] });
      expect(d.medicamentos[1]).toMatchObject({ stock: 8, stock_valido: 3, minimo: 7 });
      expect(d.dias_aviso).toBe(30);
      expect(query.mock.calls[1][0]).toContain('ls.stock <> 0');
    });

    it('detalle: sin mínimo no añade faltantes; vacios=1 enseña los lotes a 0; 404', async () => {
      query.mockResolvedValueOnce([[{ id: 2, tipo: 'enfermeria', vehicle_id: null, usa_minimo: 0, nombre: 'Enfermería' }]])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 0 }]]);
      const { res } = await llamar(ctrl.getUbicacion, peticion({ params: { id: '2' }, query: { vacios: '1' } }));
      expect(res._json.data.medicamentos).toEqual([]);
      expect(res._json.data.ubicacion.tiene_lotes).toBe(false);
      expect(query.mock.calls[1][0]).not.toContain('ls.stock <> 0');
      query.mockResolvedValueOnce([[]]);
      expect((await llamar(ctrl.getUbicacion, peticion({ params: { id: '9' } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.getUbicacion, peticion({ params: { id: 'x' } }))).res.statusCode).toBe(404);
    });
  });

  describe('alta', () => {
    it('valida: medicamento, cantidad, caducidad y notas', async () => {
      const p = (body) => peticion({ params: { id: '1' }, body });
      expect((await llamar(ctrl.altaLote, p({ cantidad: 1 }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.altaLote, p({ medicamento_id: 7, cantidad: 0 }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.altaLote, p({ medicamento_id: 7, cantidad: 1, caducidad: '31/12/2028' }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.altaLote, p({ medicamento_id: 7, cantidad: 1, notas: 'x'.repeat(256) }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.altaLote, peticion({ params: { id: 'x' }, body: {} }))).res.statusCode).toBe(404);
    });

    it('apunta un `alta` en el lote (nuevo o existente)', async () => {
      const { ejecutadas } = conexion([
        ['SELECT id FROM medicacion_ubicaciones', [{ id: 1 }]],
        ['SELECT id, nombre FROM medicamentos', [{ id: 7 }]],
        ['INSERT INTO medicacion_lotes', { insertId: 4 }], INSERTA]);
      const { res } = await llamar(ctrl.altaLote, peticion({ params: { id: '1' }, body: { medicamento_id: 7, cantidad: 3, caducidad: '2027-05-01' } }));
      expect(res.statusCode).toBe(201);
      expect(ejecutadas.find(e => e.sql.includes('INTO medicacion_lotes')).params.slice(0, 3)).toEqual([7, 1, '2027-05-01']);
      expect(apuntados(ejecutadas)[0].params.slice(0, 3)).toEqual([4, 'alta', 3]);
    });

    it('404 si la ubicación no está activa; 400 si el medicamento no vale', async () => {
      conexion([]);
      expect((await llamar(ctrl.altaLote, peticion({ params: { id: '1' }, body: { medicamento_id: 7, cantidad: 1 } }))).res.statusCode).toBe(404);
      conexion([['SELECT id FROM medicacion_ubicaciones', [{ id: 1 }]]]);
      expect((await llamar(ctrl.altaLote, peticion({ params: { id: '1' }, body: { medicamento_id: 7, cantidad: 1 } }))).res.statusCode).toBe(400);
    });
  });

  describe('uso', () => {
    it('resta con el lote bloqueado y apunta cantidad negativa', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE, 5), INSERTA]);
      const { res } = await llamar(ctrl.usoLote, peticion({ params: { id: '4' }, body: { cantidad: 2 } }));
      expect(res.statusCode).toBe(201);
      expect(res._json.data.stock).toBe(3);
      expect(ejecutadas[0].sql).toContain('FOR UPDATE');
      expect(apuntados(ejecutadas)[0].params.slice(0, 3)).toEqual([4, 'uso', -2]);
    });
    it('409 «De ese lote solo quedan N» si no alcanza, y no apunta nada', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE, 1), INSERTA]);
      const { res } = await llamar(ctrl.usoLote, peticion({ params: { id: '4' }, body: { cantidad: 2 } }));
      expect(res.statusCode).toBe(409);
      expect(res._json.message).toBe('De ese lote solo quedan 1');
      expect(apuntados(ejecutadas)).toHaveLength(0);
    });
    it('404 si no existe y 400 con cantidad mala', async () => {
      conexion([]);
      expect((await llamar(ctrl.usoLote, peticion({ params: { id: '4' }, body: { cantidad: 1 } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.usoLote, peticion({ params: { id: '4' }, body: { cantidad: 'x' } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.usoLote, peticion({ params: { id: 'x' }, body: { cantidad: 1 } }))).res.statusCode).toBe(404);
    });
  });

  describe('descarte', () => {
    it('por caducidad: por defecto todo el lote; apunta descarte_caducidad y lo audita', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE, 5), INSERTA]);
      const { res } = await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad' } }));
      expect(res.statusCode).toBe(201);
      expect(apuntados(ejecutadas)[0].params.slice(0, 3)).toEqual([4, 'descarte_caducidad', -5]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'medicacion_descarte', entityType: 'medicacion_movimiento', entityId: 100,
        details: expect.objectContaining({ medicamento: 'ADRENALINA', cantidad: 5, motivo: 'caducidad' }) }));
    });
    it('parcial', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE, 5), INSERTA]);
      await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad', cantidad: 2 } }));
      expect(apuntados(ejecutadas)[0].params[2]).toBe(-2);
    });
    it('lote sin fecha por caducidad: 400', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE_SIN_FECHA, 5), INSERTA]);
      const { res } = await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad' } }));
      expect(res.statusCode).toBe(400);
      expect(apuntados(ejecutadas)).toHaveLength(0);
    });
    it('«otro» exige nota y sí vale sin fecha', async () => {
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'otro' } }))).res.statusCode).toBe(400);
      const { ejecutadas } = conexion([...LOCK(LOTE_SIN_FECHA, 5), INSERTA]);
      const { res } = await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'otro', cantidad: 1, notas: 'Ampolla rota' } }));
      expect(res.statusCode).toBe(201);
      expect(apuntados(ejecutadas)[0].params.slice(0, 3)).toEqual([4, 'descarte_otro', -1]);
    });
    it('409 por stock insuficiente o lote vacío; 400 por motivo o cantidad mala; 404', async () => {
      conexion([...LOCK(LOTE, 2), INSERTA]);
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad', cantidad: 3 } }))).res.statusCode).toBe(409);
      conexion([...LOCK(LOTE, 0), INSERTA]);
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad' } }))).res.statusCode).toBe(409);
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'roto' } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad', cantidad: 'x' } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: 'x' }, body: { motivo: 'caducidad' } }))).res.statusCode).toBe(404);
      conexion([]);
      expect((await llamar(ctrl.descarteLote, peticion({ params: { id: '4' }, body: { motivo: 'caducidad' } }))).res.statusCode).toBe(404);
    });
  });

  describe('recuento', () => {
    it('apunta solo la diferencia; si cuadra no apunta nada', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE, 5), INSERTA]);
      const { res } = await llamar(ctrl.recuentoLote, peticion({ params: { id: '4' }, body: { stock_real: 3 } }));
      expect(res.statusCode).toBe(201);
      expect(apuntados(ejecutadas)[0].params.slice(0, 4)).toEqual([4, 'ajuste', -2, 'Recuento']);
      const cuadra = conexion([...LOCK(LOTE, 5), INSERTA]);
      const r2 = await llamar(ctrl.recuentoLote, peticion({ params: { id: '4' }, body: { stock_real: 5 } }));
      expect(r2.res.statusCode).toBe(200);
      expect(apuntados(cuadra.ejecutadas)).toHaveLength(0);
    });
    it('400 y 404', async () => {
      expect((await llamar(ctrl.recuentoLote, peticion({ params: { id: '4' }, body: { stock_real: -1 } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.recuentoLote, peticion({ params: { id: 'x' }, body: { stock_real: 1 } }))).res.statusCode).toBe(404);
      conexion([]);
      expect((await llamar(ctrl.recuentoLote, peticion({ params: { id: '4' }, body: { stock_real: 1 } }))).res.statusCode).toBe(404);
    });
  });

  describe('traslado', () => {
    it('apunta salida y entrada enlazadas, la entrada en el lote del destino con la misma caducidad', async () => {
      let n = 100;
      const { ejecutadas } = conexion([
        ...LOCK(LOTE, 5),
        ['SELECT id FROM medicacion_ubicaciones', [{ id: 2 }]],
        ['INSERT INTO medicacion_lotes', { insertId: 44 }],
        ['INSERT INTO medicacion_movimientos', () => ({ insertId: n++ })]]);
      const { res } = await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { ubicacion_id: 2, cantidad: 2 } }));
      expect(res.statusCode).toBe(201);
      const [salida, entrada] = apuntados(ejecutadas);
      expect(salida.params.slice(0, 3)).toEqual([4, 'traslado_salida', -2]);
      expect(entrada.params.slice(0, 3)).toEqual([44, 'traslado_entrada', 2]);
      expect(entrada.params[5]).toBe(100); // relacionado_id = la salida
      const enlace = ejecutadas.find(e => e.sql.startsWith('UPDATE medicacion_movimientos SET relacionado_id'));
      expect(enlace.params).toEqual([101, 100]);
      expect(ejecutadas.find(e => e.sql.includes('INTO medicacion_lotes')).params.slice(0, 3)).toEqual([7, 2, '2026-12-01']);
    });
    it('400 al mismo sitio o destino no válido; 409 sin stock; 400 sin destino; 404', async () => {
      conexion([...LOCK(LOTE, 5)]);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { ubicacion_id: 1, cantidad: 1 } }))).res.statusCode).toBe(400);
      conexion([...LOCK(LOTE, 5)]);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { ubicacion_id: 2, cantidad: 1 } }))).res.statusCode).toBe(400);
      const { ejecutadas } = conexion([...LOCK(LOTE, 1), ['SELECT id FROM medicacion_ubicaciones', [{ id: 2 }]], INSERTA]);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { ubicacion_id: 2, cantidad: 2 } }))).res.statusCode).toBe(409);
      expect(apuntados(ejecutadas)).toHaveLength(0);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { cantidad: 2 } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { ubicacion_id: 2, cantidad: 'x' } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: 'x' }, body: { ubicacion_id: 2, cantidad: 2 } }))).res.statusCode).toBe(404);
      conexion([]);
      expect((await llamar(ctrl.trasladoLote, peticion({ params: { id: '4' }, body: { ubicacion_id: 2, cantidad: 2 } }))).res.statusCode).toBe(404);
    });
  });

  describe('fecha', () => {
    it('lote entero sin otro con esa fecha: UPDATE de la caducidad y auditoría', async () => {
      const { ejecutadas } = conexion([...LOCK(LOTE_SIN_FECHA, 5), ['SELECT id FROM medicacion_lotes', []]]);
      const { res } = await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2027-03-01' } }));
      expect(res.statusCode).toBe(200);
      expect(ejecutadas.at(-1)).toMatchObject({ sql: 'UPDATE medicacion_lotes SET caducidad = ? WHERE id = ?', params: ['2027-03-01', 4] });
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_fecha', entityId: 4 }));
    });
    it('partida: pareja cambio_fecha enlazada hacia el lote de esa fecha', async () => {
      let n = 100;
      const { ejecutadas } = conexion([
        ...LOCK(LOTE_SIN_FECHA, 5), ['SELECT id FROM medicacion_lotes', []],
        ['INSERT INTO medicacion_lotes', { insertId: 45 }],
        ['INSERT INTO medicacion_movimientos', () => ({ insertId: n++ })]]);
      const { res } = await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2027-03-01', cantidad: 3 } }));
      expect(res.statusCode).toBe(201);
      const [salida, entrada] = apuntados(ejecutadas);
      expect(salida.params.slice(0, 3)).toEqual([4, 'cambio_fecha', -3]);
      expect(entrada.params.slice(0, 3)).toEqual([45, 'cambio_fecha', 3]);
      expect(ejecutadas.some(e => e.sql.startsWith('UPDATE medicacion_lotes'))).toBe(false);
      expect(logAudit).not.toHaveBeenCalled();
    });
    it('entera pero ya hay un lote con esa fecha: se junta en él con una pareja', async () => {
      const { ejecutadas } = conexion([
        ...LOCK(LOTE_SIN_FECHA, 5), ['SELECT id FROM medicacion_lotes', [{ id: 60 }]], INSERTA]);
      const { res } = await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2027-03-01' } }));
      expect(res.statusCode).toBe(201);
      expect(apuntados(ejecutadas)[1].params[0]).toBe(60);
    });
    it('400 sin fecha o igual; 409 sin stock; 404', async () => {
      expect((await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: {} }))).res.statusCode).toBe(400);
      conexion([...LOCK(LOTE, 5)]);
      expect((await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2026-12-01' } }))).res.statusCode).toBe(400);
      conexion([...LOCK(LOTE_SIN_FECHA, 2)]);
      expect((await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2027-03-01', cantidad: 3 } }))).res.statusCode).toBe(409);
      conexion([]);
      expect((await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2027-03-01' } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.fechaLote, peticion({ params: { id: 'x' }, body: { caducidad: '2027-03-01' } }))).res.statusCode).toBe(404);
      expect((await llamar(ctrl.fechaLote, peticion({ params: { id: '4' }, body: { caducidad: '2027-03-01', cantidad: 'x' } }))).res.statusCode).toBe(400);
    });
  });

  describe('reposición', () => {
    const base = { ubicacion_id: 1, medicamento_id: 7, cantidad: 6, caducidad: '2027-06-01' };
    // Dos descartes (5 y 3); el primero ya tiene 2 repuestos → pendientes 3 y 3.
    const FILAS_DESCARTES = [
      { id: 10, cantidad: -5, cierre_at: null, repuesto: 2 },
      { id: 11, cantidad: -3, cierre_at: null, repuesto: null },
    ];

    it('exige caducidad válida y no caducada', async () => {
      expect((await llamar(ctrl.createReposicion, peticion({ body: { ...base, caducidad: null } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.createReposicion, peticion({ body: { ...base, caducidad: 'mañana' } }))).res.statusCode).toBe(400);
      const r = await llamar(ctrl.createReposicion, peticion({ body: { ...base, caducidad: '2026-12-01' } }));
      expect(r.res.statusCode).toBe(400);
      expect(r.res._json.message).toMatch(/caducado/);
    });
    it('400 sin ubicación o medicamento, o con cantidad mala', async () => {
      expect((await llamar(ctrl.createReposicion, peticion({ body: { ...base, ubicacion_id: undefined } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.createReposicion, peticion({ body: { ...base, cantidad: 0 } }))).res.statusCode).toBe(400);
    });

    it('reparte entre los descartes (antiguo primero) con repone_id y apunta el sobrante sin enlace, todo al mismo lote', async () => {
      let n = 200;
      const { ejecutadas } = conexion([
        ['SELECT id FROM medicacion_ubicaciones', [{ id: 1 }]],
        ['SELECT id FROM medicamentos', [{ id: 7 }]],
        ['FROM medicacion_movimientos d', FILAS_DESCARTES],
        ['INSERT INTO medicacion_lotes', { insertId: 50 }],
        ['INSERT INTO medicacion_movimientos', () => ({ insertId: n++ })]]);
      const { res } = await llamar(ctrl.createReposicion, peticion({ body: { ...base, cantidad: 8 } }));
      expect(res.statusCode).toBe(201);
      const lecturaDescartes = ejecutadas.find(e => e.sql.includes('FROM medicacion_movimientos d'));
      expect(lecturaDescartes.sql).toContain('FOR UPDATE');
      const ap = apuntados(ejecutadas);
      expect(ap.map(a => [a.params[0], a.params[1], a.params[2], a.params[4]])).toEqual([
        [50, 'reposicion', 3, 10], [50, 'reposicion', 3, 11], [50, 'reposicion', 2, null]]);
      expect(res._json.data).toMatchObject({ lote_id: 50, sobrante: 2 });
      expect(res._json.data.repuestos).toEqual([{ descarte_id: 10, cantidad: 3 }, { descarte_id: 11, cantidad: 3 }]);
    });
    it('reposición parcial: solo toca el primer descarte', async () => {
      const { ejecutadas } = conexion([
        ['SELECT id FROM medicacion_ubicaciones', [{ id: 1 }]], ['SELECT id FROM medicamentos', [{ id: 7 }]],
        ['FROM medicacion_movimientos d', FILAS_DESCARTES], ['INSERT INTO medicacion_lotes', { insertId: 50 }], INSERTA]);
      await llamar(ctrl.createReposicion, peticion({ body: { ...base, cantidad: 2 } }));
      expect(apuntados(ejecutadas)).toHaveLength(1);
      expect(apuntados(ejecutadas)[0].params[4]).toBe(10);
    });
    it('sin descartes pendientes: reposición por mínimo, sin enlace', async () => {
      const { ejecutadas } = conexion([
        ['SELECT id FROM medicacion_ubicaciones', [{ id: 1 }]], ['SELECT id FROM medicamentos', [{ id: 7 }]],
        ['INSERT INTO medicacion_lotes', { insertId: 50 }], INSERTA]);
      const { res } = await llamar(ctrl.createReposicion, peticion({ body: base }));
      expect(res.statusCode).toBe(201);
      expect(apuntados(ejecutadas)[0].params[4]).toBeNull();
      // Se repone aunque el medicamento esté desactivado: no filtra por activo.
      expect(ejecutadas.find(e => e.sql.includes('FROM medicamentos')).sql).not.toContain('activo');
    });
    it('404 sin ubicación activa; 400 con medicamento no válido', async () => {
      conexion([]);
      expect((await llamar(ctrl.createReposicion, peticion({ body: base }))).res.statusCode).toBe(404);
      conexion([['SELECT id FROM medicacion_ubicaciones', [{ id: 1 }]]]);
      expect((await llamar(ctrl.createReposicion, peticion({ body: base }))).res.statusCode).toBe(400);
    });
  });

  describe('cerrar / reabrir un descarte', () => {
    it('400 sin motivo', async () => {
      expect((await llamar(ctrl.cerrarDescarte, peticion({ params: { id: '10' }, body: {} }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.cerrarDescarte, peticion({ params: { id: '10' }, body: { motivo: 'x'.repeat(256) } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.cerrarDescarte, peticion({ params: { id: 'x' }, body: { motivo: 'x' } }))).res.statusCode).toBe(404);
    });
    it('cierra con la condición en el WHERE y audita', async () => {
      const { ejecutadas } = conexion([
        ['FROM medicacion_movimientos d', [{ id: 10, cantidad: -5, cierre_at: null, repuesto: 3 }]],
        ['UPDATE medicacion_movimientos SET cierre_at', { affectedRows: 1 }]]);
      const { res } = await llamar(ctrl.cerrarDescarte, peticion({ params: { id: '10' }, body: { motivo: 'Ya no se lleva' } }));
      expect(res.statusCode).toBe(200);
      expect(ejecutadas.at(-1).sql).toContain('cierre_at IS NULL');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_descarte_cerrado', details: { motivo: 'Ya no se lleva', pendiente: 2 } }));
    });
    it('409 si no queda nada pendiente o si otro lo cerró a la vez; 404', async () => {
      conexion([['FROM medicacion_movimientos d', [{ id: 10, cantidad: -5, cierre_at: null, repuesto: 5 }]]]);
      expect((await llamar(ctrl.cerrarDescarte, peticion({ params: { id: '10' }, body: { motivo: 'x' } }))).res.statusCode).toBe(409);
      conexion([['FROM medicacion_movimientos d', [{ id: 10, cantidad: -5, cierre_at: null, repuesto: null }]],
                ['UPDATE medicacion_movimientos SET cierre_at', { affectedRows: 0 }]]);
      expect((await llamar(ctrl.cerrarDescarte, peticion({ params: { id: '10' }, body: { motivo: 'x' } }))).res.statusCode).toBe(409);
      conexion([]);
      expect((await llamar(ctrl.cerrarDescarte, peticion({ params: { id: '10' }, body: { motivo: 'x' } }))).res.statusCode).toBe(404);
    });
    it('reabrir: deshace el cierre; 409 si no estaba cerrado', async () => {
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      expect((await llamar(ctrl.reabrirDescarte, peticion({ params: { id: '10' } }))).res.statusCode).toBe(200);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_descarte_reabierto' }));
      query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      expect((await llamar(ctrl.reabrirDescarte, peticion({ params: { id: '10' } }))).res.statusCode).toBe(409);
      expect((await llamar(ctrl.reabrirDescarte, peticion({ params: { id: 'x' } }))).res.statusCode).toBe(404);
    });
  });

  describe('sembrar la lista mínima', () => {
    const MEDS = ['SELECT id, minimo_ambulancia FROM medicamentos', [{ id: 7, minimo_ambulancia: 7 }, { id: 8, minimo_ambulancia: 1 }]];

    it('400 sin indicar ubicaciones', async () => {
      expect((await llamar(ctrl.sembrar, peticion({ body: {} }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.sembrar, peticion({ body: { ubicacion_ids: [] } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.sembrar, peticion({ body: { ubicacion_ids: ['x'] } }))).res.statusCode).toBe(400);
    });

    it('todas_vacias: carga las activas con usa_minimo sin lotes y salta las ya cargadas', async () => {
      const { ejecutadas } = conexion([
        ['SELECT u.id FROM medicacion_ubicaciones', [{ id: 1 }, { id: 2 }]],
        MEDS,
        ['SELECT u.id, u.activa, u.usa_minimo', (p) => [{ id: p[0], activa: 1, usa_minimo: 1, deleted_at: null }]],
        ['SELECT COUNT(*) AS n FROM medicacion_lotes', (p) => [{ n: p[0] === 2 ? 4 : 0 }]],
        ['INSERT INTO medicacion_lotes', { insertId: 70 }], INSERTA]);
      const { res } = await llamar(ctrl.sembrar, peticion({ body: { todas_vacias: true } }));
      expect(res.statusCode).toBe(200);
      expect(res._json.data).toEqual({ cargadas: [1], saltadas: [{ ubicacion_id: 2, motivo: 'ya cargada' }] });
      const ap = apuntados(ejecutadas);
      expect(ap.map(a => [a.params[1], a.params[2]])).toEqual([['carga_inicial', 7], ['carga_inicial', 1]]);
      // lotes «Sin fecha»
      expect(ejecutadas.filter(e => e.sql.includes('INTO medicacion_lotes'))[0].params[2]).toBeNull();
      // la fila de la ubicación se bloquea para que un doble clic no duplique
      expect(ejecutadas.find(e => e.sql.includes('SELECT u.id, u.activa')).sql).toContain('FOR UPDATE');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'medicacion_sembrar' }));
    });

    it('respeta usa_minimo y las desactivadas o con vehículo de baja', async () => {
      const filas = {
        1: { id: 1, activa: 1, usa_minimo: 0, deleted_at: null },
        2: { id: 2, activa: 0, usa_minimo: 1, deleted_at: null },
        3: { id: 3, activa: 1, usa_minimo: 1, deleted_at: new Date() },
      };
      const { ejecutadas } = conexion([MEDS,
        ['SELECT u.id, u.activa', (p) => (filas[p[0]] ? [filas[p[0]]] : [])], INSERTA]);
      const { res } = await llamar(ctrl.sembrar, peticion({ body: { ubicacion_ids: [1, 2, 3, 4, 1] } }));
      expect(res._json.data.cargadas).toEqual([]);
      expect(res._json.data.saltadas.map(s => [s.ubicacion_id, s.motivo])).toEqual([
        [1, 'no usa la lista mínima'], [2, 'no activa'], [3, 'no activa'], [4, 'no activa']]);
      expect(apuntados(ejecutadas)).toHaveLength(0);
      expect(res._json.message).toBe('No había nada que cargar');
    });
  });

  describe('caducidades', () => {
    const FILAS = [
      { lote_id: 1, caducidad: '2026-12-01', stock: '5', ubicacion_id: 1, ubicacion: 'UVI-1', medicamento: 'ADRENALINA' },
      { lote_id: 2, caducidad: '2026-12-20', stock: '2', ubicacion_id: 1, ubicacion: 'UVI-1', medicamento: 'ADRENALINA' },
      { lote_id: 3, caducidad: '2027-06-01', stock: '9', ubicacion_id: 2, ubicacion: 'UVI-2', medicamento: 'ATROPINA' },
      { lote_id: 4, caducidad: null, stock: '4', ubicacion_id: 2, ubicacion: 'UVI-2', medicamento: 'ATROPINA' },
    ];

    it('clasifica con 30 días y el «hoy» de España, y devuelve los tres recuentos', async () => {
      query.mockResolvedValueOnce([FILAS]);
      const { res } = await llamar(ctrl.listCaducidades, peticion());
      const d = res._json.data;
      expect(d.hoy).toBe('2026-12-07');
      expect(d.dias_aviso).toBe(30);
      expect(d.recuentos).toEqual({ caducado: 1, pronto: 1, sin_fecha: 1 });
      expect(d.lotes.map(l => [l.lote_id, l.estado])).toEqual([[1, 'caducado'], [2, 'pronto'], [4, 'sin_fecha']]);
      expect(d.lotes[0].stock).toBe(5);
      expect(query.mock.calls[0][0]).toContain('ls.stock > 0');
    });
    it('el «hoy» se calcula con fechaEnEspana: a otro día, otro resultado', async () => {
      fechaEnEspana.mockReturnValue('2026-12-21');
      query.mockResolvedValueOnce([FILAS]);
      const { res } = await llamar(ctrl.listCaducidades, peticion());
      expect(res._json.data.recuentos.caducado).toBe(2);
    });
    it('filtra por estado y por ubicación; 400 con filtros malos', async () => {
      query.mockResolvedValueOnce([FILAS]);
      const { res } = await llamar(ctrl.listCaducidades, peticion({ query: { estado: 'pronto', ubicacion_id: '1' } }));
      expect(res._json.data.lotes.map(l => l.lote_id)).toEqual([2]);
      expect(res._json.data.recuentos).toEqual({ caducado: 1, pronto: 1, sin_fecha: 1 });
      expect(query.mock.calls[0][0]).toContain('AND u.id = ?');
      expect(query.mock.calls[0][1]).toEqual([1]);
      expect((await llamar(ctrl.listCaducidades, peticion({ query: { estado: 'ok' } }))).res.statusCode).toBe(400);
      expect((await llamar(ctrl.listCaducidades, peticion({ query: { ubicacion_id: 'x' } }))).res.statusCode).toBe(400);
    });
  });

  describe('pendientes y avisos', () => {
    it('pendientes: tarjetas y umbral; 400 con ubicación mala', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]);
      const { res } = await llamar(ctrl.listPendientes, peticion({ query: { ubicacion_id: '3' } }));
      expect(res._json.data).toEqual({ dias_aviso: 30, tarjetas: [] });
      expect(query.mock.calls[0][1]).toEqual([3]);
      expect((await llamar(ctrl.listPendientes, peticion({ query: { ubicacion_id: 'x' } }))).res.statusCode).toBe(400);
    });
    it('avisos: lo del menú con el umbral de 30 días y hoy en España', async () => {
      query.mockResolvedValueOnce([[{ caducados: '2', por_caducar: '1', sin_fecha: '0' }]])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]);
      const { res } = await llamar(ctrl.getAvisos, peticion());
      expect(res._json.data).toEqual({ caducados: 2, por_caducar: 1, sin_fecha: 0, pendientes_reponer: 0, dias_aviso: 30 });
      expect(query.mock.calls[0][1]).toEqual(['2026-12-07', '2026-12-07', '2027-01-06']);
    });
    it('un fallo de BD va a next', async () => {
      query.mockRejectedValueOnce(new Error('caída'));
      const { next } = await llamar(ctrl.getAvisos, peticion());
      expect(next).toHaveBeenCalled();
    });
  });

  describe('historial', () => {
    const DESCARTE = (id, extra = {}) => ({ id, tipo: 'descarte_caducidad', cantidad: -5, fecha: new Date('2026-12-01T10:00:00Z'),
      cierre_at: null, cierre_motivo: null, cierre_usuario: null, ubicacion: 'UVI-1', medicamento: 'ADRENALINA', ...extra });

    it('trae el estado de reposición de cada descarte: repuesto, pendiente y cerrado', async () => {
      query
        .mockResolvedValueOnce([[{ total: 3 }]])
        .mockResolvedValueOnce([[
          DESCARTE(10),
          DESCARTE(11),
          DESCARTE(12, { cierre_at: new Date('2026-12-03T10:00:00Z'), cierre_motivo: 'Ya no se lleva', cierre_usuario: 'Ana Pérez' }),
          { id: 13, tipo: 'uso', cantidad: -1, ubicacion: 'UVI-1', medicamento: 'ADRENALINA' }]])
        .mockResolvedValueOnce([[
          { repone_id: 10, cantidad: 3, fecha: new Date('2026-12-02T09:00:00Z'), caducidad_nueva: '2027-06-01', usuario: 'Luis' },
          { repone_id: 10, cantidad: 2, fecha: new Date('2026-12-04T09:00:00Z'), caducidad_nueva: '2027-07-01', usuario: 'Luis' }]]);
      const { res } = await llamar(ctrl.listMovimientos, peticion());
      const d = res._json.data;
      expect(d[0]).toMatchObject({ id: 10, repuesto: 5, pendiente: 0, cierre: null });
      expect(d[0].reposiciones).toEqual([
        expect.objectContaining({ cantidad: 3, user: 'Luis', caducidad_nueva: '2027-06-01' }),
        expect.objectContaining({ cantidad: 2 })]);
      expect(d[1]).toMatchObject({ id: 11, repuesto: 0, pendiente: 5, cierre: null });
      expect(d[2]).toMatchObject({ id: 12, pendiente: 0, cierre: { user: 'Ana Pérez', motivo: 'Ya no se lleva' } });
      expect(d[3]).not.toHaveProperty('repuesto');
      expect(d[0]).not.toHaveProperty('cierre_at');
      expect(res._json.pagination.total).toBe(3);
      expect(query.mock.calls[2][1]).toEqual([[10, 11, 12]]);
    });

    it('sin descartes no consulta reposiciones', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([[{ id: 13, tipo: 'uso', cantidad: -1 }]]);
      await llamar(ctrl.listMovimientos, peticion());
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('filtros: el grupo «descartes» junta los dos tipos; ubicación, medicamento y días en España', async () => {
      query.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]]);
      await llamar(ctrl.listMovimientos, peticion({ query: {
        tipo: 'descartes', ubicacion_id: '3', medicamento: '50%', desde: '2026-12-01', hasta: '2026-12-31', page: '2', limit: '10' } }));
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('m.tipo IN (?, ?)');
      expect(sql).toContain('l.ubicacion_id = ?');
      expect(sql).toContain('med.nombre LIKE ?');
      expect(params.slice(0, 4)).toEqual([3, 'descarte_caducidad', 'descarte_otro', '%50\\%%']);
      expect(params[4].toISOString()).toBe('2026-11-30T23:00:00.000Z');
      expect(params[5].toISOString()).toBe('2026-12-31T23:00:00.000Z');
      expect(query.mock.calls[1][1].slice(-2)).toEqual([10, 10]);
    });

    it('un tipo exacto vale; 400 con tipo, fecha o ubicación malos', async () => {
      query.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]]);
      await llamar(ctrl.listMovimientos, peticion({ query: { tipo: 'traslado_salida' } }));
      expect(query.mock.calls[0][1]).toEqual(['traslado_salida']);
      for (const q of [{ tipo: 'constructor' }, { tipo: 'robo' }, { desde: '01/12/2026' }, { hasta: 'x' }, { ubicacion_id: 'x' }, { medicamento: 'x'.repeat(151) }]) {
        expect((await llamar(ctrl.listMovimientos, peticion({ query: q }))).res.statusCode).toBe(400);
      }
    });
  });
});
