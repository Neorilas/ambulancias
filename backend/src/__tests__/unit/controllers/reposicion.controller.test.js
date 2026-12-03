'use strict';

/**
 * Tests de controllers/reposicion.controller.js (v48, MAPA_CODIGO.md §2.11).
 *
 * Lo que importa: que el listado traiga lo que administración necesita para
 * reponer (texto del equipo, productos, trabajo y, sobre todo, la ambulancia),
 * que marcar repuesto apunte quién y cuándo sin pisar una marca que ya hay, y
 * que todo cambio quede en la auditoría.
 */

jest.mock('../../../controllers/admin.controller', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const { query } = require('../../../config/database');
const { logAudit } = require('../../../controllers/admin.controller');
const ctrl = require('../../../controllers/reposicion.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const GESTOR = { id: 9, username: 'gestor', roles: ['gestor'] };

const FILA = {
  id: 501, trabajo_id: 12, vehicle_id: 3, solo_personal: 0,
  material_usado: '1 × Paracetamol 1g (Pastillas)', finalizado_at: '2026-11-19 17:41:01',
  material_repuesto_at: null, material_repuesto_por: null,
  matricula: '1234ABC', vehiculo_alias: 'UVI 5',
  trabajo_identificador: 'TRB-2026-0012', trabajo_nombre: 'Partido',
  cerrado_por_nombre: 'Ana', cerrado_por_apellidos: 'Pérez',
  repuesto_por_nombre: null, repuesto_por_apellidos: null,
};

describe('reposicion.controller', () => {
  beforeEach(() => {
    query.mockReset();
    logAudit.mockReset();
  });

  describe('listReposicion', () => {
    it('pendientes: ambulancia, trabajo, texto del equipo, productos y equipo', async () => {
      query
        .mockResolvedValueOnce([[]])          // clasificarSinMarcar
        .mockResolvedValueOnce([[FILA]])
        .mockResolvedValueOnce([[{ asignacion_id: 501, nombre: 'Ana', apellidos: 'Pérez', rol: 'responsable' }]])
        .mockResolvedValueOnce([[{ asignacion_id: 501, cantidad: 1, producto_id: 8, nombre: 'Paracetamol 1g', presentacion: 'Pastillas' }]]);
      const res = mockRes();
      await ctrl.listReposicion(mockReq({ user: GESTOR, query: {} }), res, mockNext());

      const [sql] = query.mock.calls[1];
      expect(sql).toMatch(/gasto_material = 1/);
      expect(sql).toMatch(/material_repuesto_at IS NULL/);
      expect(sql).toMatch(/ORDER BY al\.finalizado_at DESC/);
      const item = res.json.mock.calls[0][0].data[0];
      expect(item).toMatchObject({
        id: 501,
        material_usado: '1 × Paracetamol 1g (Pastillas)',
        vehiculo: { id: 3, matricula: '1234ABC', alias: 'UVI 5' },
        trabajo: { id: 12, identificador: 'TRB-2026-0012', nombre: 'Partido' },
        cerrado_por: 'Ana Pérez',
        equipo: [{ nombre: 'Ana Pérez', rol: 'responsable' }],
        productos: [{ producto_id: 8, nombre: 'Paracetamol 1g', presentacion: 'Pastillas', cantidad: 1 }],
        repuesto_at: null, repuesto_por: null,
      });
    });

    it('repuestos: los últimos marcados primero, con tope', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await ctrl.listReposicion(mockReq({ user: GESTOR, query: { estado: 'repuesto' } }), res, mockNext());
      const [sql] = query.mock.calls[0];
      expect(sql).toMatch(/material_repuesto_at IS NOT NULL/);
      expect(sql).toMatch(/ORDER BY al\.material_repuesto_at DESC/);
      expect(sql).toMatch(/LIMIT 100/);
      expect(query).toHaveBeenCalledTimes(1); // sin filas no busca equipo ni productos
    });

    it('un estado desconocido es 400', async () => {
      const res = mockRes();
      await ctrl.listReposicion(mockReq({ user: GESTOR, query: { estado: 'todo' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(query).not.toHaveBeenCalled();
    });
  });

  it('pendientes: cuenta solo los cierres con gasto sin reponer', async () => {
    query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 4 }]]);
    const res = mockRes();
    await ctrl.pendientes(mockReq({ user: GESTOR }), res, mockNext());
    expect(query.mock.calls[1][0]).toMatch(/gasto_material = 1.*material_repuesto_at IS NULL/s);
    expect(res.json.mock.calls[0][0].data).toEqual({ pendientes: 4 });
  });

  it('clasifica al vuelo los cierres que se quedaron sin gasto_material (ventana del despliegue)', async () => {
    query
      .mockResolvedValueOnce([[
        { id: 900, material_usado: '2 gasas', productos: 0 },
        { id: 901, material_usado: 'Sin gasto de material', productos: 0 },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ n: 1 }]]);
    const res = mockRes();
    await ctrl.pendientes(mockReq({ user: GESTOR }), res, mockNext());
    const updates = query.mock.calls.filter(([sql]) => sql.includes('SET gasto_material = ?'));
    expect(updates.map(([sql, p]) => [p[1], p[0], /gasto_material IS NULL/.test(sql)])).toEqual([[900, 1, true], [901, 0, true]]);
    expect(res.json.mock.calls[0][0].data).toEqual({ pendientes: 1 });
  });

  describe('marcar / desmarcar', () => {
    it('marca repuesto con quién y cuándo, sin pisar otra marca, y lo audita', async () => {
      query
        .mockResolvedValueOnce([[{ id: 501, material_repuesto_at: null, matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 3 }]]);
      const res = mockRes();
      await ctrl.marcarRepuesto(mockReq({ user: GESTOR, params: { id: '501' } }), res, mockNext());

      const [sql, params] = query.mock.calls[1];
      expect(sql).toMatch(/SET material_repuesto_at = \?, material_repuesto_por = \?/);
      expect(sql).toMatch(/material_repuesto_at IS NULL/);
      expect(params[0]).toBeInstanceOf(Date);
      expect(params.slice(1)).toEqual([9, 501]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'material_repuesto', entityId: 501 }));
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 501, repuesto: true, pendientes: 3 });
    });

    it('si ya estaba repuesto no audita otra vez', async () => {
      query
        .mockResolvedValueOnce([[{ id: 501, material_repuesto_at: new Date(), matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 0 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 3 }]]);
      const res = mockRes();
      await ctrl.marcarRepuesto(mockReq({ user: GESTOR, params: { id: '501' } }), res, mockNext());
      expect(logAudit).not.toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalledWith(400);
    });

    it('deshacer vuelve a dejarlo pendiente y lo audita', async () => {
      query
        .mockResolvedValueOnce([[{ id: 501, material_repuesto_at: new Date(), matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 4 }]]);
      const res = mockRes();
      await ctrl.desmarcarRepuesto(mockReq({ user: GESTOR, params: { id: '501' } }), res, mockNext());
      expect(query.mock.calls[1][0]).toMatch(/SET material_repuesto_at = NULL, material_repuesto_por = NULL/);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'material_repuesto_deshecho' }));
    });

    it('una asignación sin gasto (o que no existe) es 404', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await ctrl.marcarRepuesto(mockReq({ user: GESTOR, params: { id: '5' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('un id que no es número es 400', async () => {
      const res = mockRes();
      await ctrl.marcarRepuesto(mockReq({ user: GESTOR, params: { id: 'abc' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });
  });
});
