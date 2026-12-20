'use strict';

/**
 * Tests de controllers/reposicion.controller.js (v48, MAPA_CODIGO.md §2.11).
 *
 * Lo que importa: que el listado traiga lo que administración necesita para
 * reponer (texto del equipo, productos, trabajo y, sobre todo, la ambulancia),
 * que marcar repuesto apunte quién y cuándo sin pisar una marca que ya hay, y
 * que todo cambio quede en la auditoría.
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const { query } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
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
    query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 4 }]]).mockResolvedValueOnce([[{ n: 2 }]]).mockResolvedValueOnce([[{ n: 0 }]]);
    const res = mockRes();
    await ctrl.pendientes(mockReq({ user: GESTOR }), res, mockNext());
    expect(query.mock.calls[1][0]).toMatch(/gasto_material = 1.*material_repuesto_at IS NULL/s);
    // v51: más las revisiones con faltas sin reponer
    expect(query.mock.calls[2][0]).toMatch(/asignacion_revisiones_material.*rm\.faltan > 0.*rm\.repuesto_at IS NULL/s);
    expect(res.json.mock.calls[0][0].data).toEqual({ pendientes: 6 });
  });

  it('pendientes: una revisión de fin que repite lo que faltaba al iniciar no suma otra vez', async () => {
    query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 1 }]]).mockResolvedValueOnce([[{ n: 0 }]]);
    await ctrl.pendientes(mockReq({ user: GESTOR }), mockRes(), mockNext());
    const sql = query.mock.calls[2][0];
    expect(sql).toMatch(/NOT \(rm\.momento = 'fin' AND EXISTS/);
    expect(sql).toMatch(/ri\.momento = 'inicio'.*ri\.repuesto_at IS NULL/s);
    // Mismos nombres sin orden: los dos lados con GROUP_CONCAT ordenado de lo no presente
    expect(sql.match(/GROUP_CONCAT\(i\.nombre ORDER BY i\.nombre/g)).toHaveLength(2);
    expect(sql.match(/i\.presente = 0/g)).toHaveLength(2);
  });

  it('clasifica al vuelo los cierres que se quedaron sin gasto_material (ventana del despliegue)', async () => {
    query
      .mockResolvedValueOnce([[
        { id: 900, material_usado: '2 gasas', productos: 0 },
        { id: 901, material_usado: 'Sin gasto de material', productos: 0 },
      ]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ n: 1 }]])
      .mockResolvedValueOnce([[{ n: 0 }]])
      .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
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
        .mockResolvedValueOnce([[{ n: 3 }]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      const res = mockRes();
      await ctrl.marcarRepuesto(mockReq({ user: GESTOR, params: { id: '501' } }), res, mockNext());

      const [sql, params] = query.mock.calls[1];
      expect(sql).toMatch(/SET material_repuesto_at = \?, material_repuesto_por = \?/);
      expect(sql).toMatch(/material_repuesto_at IS NULL/);
      expect(params[0]).toBeInstanceOf(Date);
      expect(params.slice(1)).toEqual([9, 0, 501]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'material_repuesto', entityId: 501 }));
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 501, repuesto: true, descartado: false, pendientes: 3 });
    });

    it('descartar el gasto: material_descartado = 1 y se audita como descartado', async () => {
      query
        .mockResolvedValueOnce([[{ id: 501, material_repuesto_at: null, matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 2 }]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      const res = mockRes();
      await ctrl.descartar(mockReq({ user: GESTOR, params: { id: '501' } }), res, mockNext());
      const [sql, params] = query.mock.calls[1];
      expect(sql).toMatch(/material_descartado = \?/);
      expect(params.slice(1)).toEqual([9, 1, 501]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'material_descartado', entityId: 501 }));
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 501, repuesto: true, descartado: true, pendientes: 2 });
    });

    it('si ya estaba repuesto no audita otra vez', async () => {
      query
        .mockResolvedValueOnce([[{ id: 501, material_repuesto_at: new Date(), matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 0 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 3 }]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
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
        .mockResolvedValueOnce([[{ n: 4 }]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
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

  describe('faltas de la revisión (v51)', () => {
    const REV = {
      id: 77, asignacion_id: 501, momento: 'fin', faltan: 2, nota: 'Se rompió', created_at: '2026-12-05 10:00:00',
      repuesto_at: null, trabajo_id: 12, vehicle_id: 3, matricula: '1234ABC', vehiculo_alias: 'UVI 5',
      trabajo_identificador: 'TRB-2026-0012', trabajo_nombre: 'Partido',
      revisado_por_nombre: 'Ana', revisado_por_apellidos: 'Pérez', repuesto_por_nombre: null, repuesto_por_apellidos: null,
    };

    it('lista pendientes con ambulancia, trabajo y lo que faltaba (una sola consulta de ítems)', async () => {
      query
        .mockResolvedValueOnce([[REV]])
        .mockResolvedValueOnce([[{ revision_id: 77, nombre: 'Pulsi' }, { revision_id: 77, nombre: 'DESA' }]]);
      const res = mockRes();
      await ctrl.listFaltas(mockReq({ user: GESTOR, query: {} }), res, mockNext());
      const [sql] = query.mock.calls[0];
      expect(sql).toMatch(/rm\.faltan > 0 AND al\.deleted_at IS NULL/);
      expect(sql).toMatch(/rm\.repuesto_at IS NULL/);
      expect(sql).toMatch(/ORDER BY rm\.created_at DESC, rm\.id DESC/);
      expect(query.mock.calls[1][0]).toMatch(/presente = 0/);
      expect(res.json.mock.calls[0][0].data[0]).toMatchObject({
        id: 77, asignacion_id: 501, momento: 'fin', faltan: 2, nota: 'Se rompió',
        revisado_por: 'Ana Pérez', faltaban: ['Pulsi', 'DESA'],
        vehiculo: { id: 3, matricula: '1234ABC', alias: 'UVI 5' },
        trabajo: { id: 12, identificador: 'TRB-2026-0012', nombre: 'Partido' },
        repuesto_at: null, repuesto_por: null,
      });
    });

    it('repuestos: los últimos marcados primero, con tope, y sin ítems si no hay filas', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await ctrl.listFaltas(mockReq({ user: GESTOR, query: { estado: 'repuesto' } }), res, mockNext());
      const [sql] = query.mock.calls[0];
      expect(sql).toMatch(/rm\.repuesto_at IS NOT NULL/);
      expect(sql).toMatch(/ORDER BY rm\.repuesto_at DESC/);
      expect(sql).toMatch(/LIMIT 100/);
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('un estado desconocido es 400', async () => {
      const res = mockRes();
      await ctrl.listFaltas(mockReq({ user: GESTOR, query: { estado: 'x' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('marca repuesta con quién y cuándo, la condición en el WHERE, audita y devuelve el contador', async () => {
      query
        .mockResolvedValueOnce([[{ id: 77, asignacion_id: 501, momento: 'fin', matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 1 }]])
        .mockResolvedValueOnce([[{ n: 2 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      const res = mockRes();
      await ctrl.marcarFaltaRepuesta(mockReq({ user: GESTOR, params: { id: '77' } }), res, mockNext());
      const [sql, params] = query.mock.calls[1];
      expect(sql).toMatch(/SET repuesto_at = \?, repuesto_por = \?/);
      expect(sql).toMatch(/repuesto_at IS NULL/);
      expect(params[0]).toBeInstanceOf(Date);
      expect(params.slice(1)).toEqual([9, 0, 77]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'falta_material_repuesta', entityType: 'asignacion', entityId: 501,
        details: { vehiculo: '1234ABC', momento: 'fin', revision_id: 77 },
      }));
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 77, repuesto: true, descartado: false, pendientes: 3 });
    });

    it('descartar la falta: misma marca que repuesto pero con descartado = 1 y su propia auditoría', async () => {
      query
        .mockResolvedValueOnce([[{ id: 77, asignacion_id: 501, momento: 'inicio', matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 1 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      const res = mockRes();
      await ctrl.descartarFalta(mockReq({ user: GESTOR, params: { id: '77' } }), res, mockNext());
      const [sql, params] = query.mock.calls[1];
      expect(sql).toMatch(/SET repuesto_at = \?, repuesto_por = \?, descartado = \?/);
      expect(sql).toMatch(/repuesto_at IS NULL/);
      expect(params.slice(1)).toEqual([9, 1, 77]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'falta_material_descartada', entityId: 501 }));
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 77, repuesto: true, descartado: true, pendientes: 1 });
    });

    it('deshacer la falta también quita el descartado', async () => {
      query
        .mockResolvedValueOnce([[{ id: 77, asignacion_id: 501, momento: 'inicio', matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 2 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      await ctrl.desmarcarFaltaRepuesta(mockReq({ user: GESTOR, params: { id: '77' } }), mockRes(), mockNext());
      expect(query.mock.calls[1][0]).toMatch(/descartado = 0/);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'falta_material_repuesta_deshecha' }));
    });

    it('doble marcar: si no cambia ninguna fila no audita ni pisa nada', async () => {
      query
        .mockResolvedValueOnce([[{ id: 77, asignacion_id: 501, momento: 'fin', matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 0 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 1 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      const res = mockRes();
      await ctrl.marcarFaltaRepuesta(mockReq({ user: GESTOR, params: { id: '77' } }), res, mockNext());
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('deshacer la vuelve a dejar pendiente y lo audita', async () => {
      query
        .mockResolvedValueOnce([[{ id: 77, asignacion_id: 501, momento: 'inicio', matricula: null }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ n: 0 }]])
        .mockResolvedValueOnce([[{ n: 1 }]])
        .mockResolvedValueOnce([[{ n: 0 }]]); // botiquines (v68)
      const res = mockRes();
      await ctrl.desmarcarFaltaRepuesta(mockReq({ user: GESTOR, params: { id: '77' } }), res, mockNext());
      expect(query.mock.calls[1][0]).toMatch(/SET repuesto_at = NULL, repuesto_por = NULL/);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'falta_material_repuesta_deshecha' }));
    });

    it('una revisión sin faltas, borrada o inexistente es 404; un id raro, 400', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await ctrl.marcarFaltaRepuesta(mockReq({ user: GESTOR, params: { id: '5' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
      expect(query).toHaveBeenCalledTimes(1);
      const res2 = mockRes();
      await ctrl.marcarFaltaRepuesta(mockReq({ user: GESTOR, params: { id: 'abc' } }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(400);
    });
  });

  describe('botiquines (v68)', () => {
    const FILA_B = {
      id: 31, asignacion_id: 501, botiquin_id: 4, repuesto_at: null, descartado: 0, botiquin_nombre: 'Carreras',
      trabajo_id: 12, vehicle_id: 3, finalizado_at: '2026-12-20 17:41:01',
      matricula: '1234ABC', vehiculo_alias: 'UVI 5', trabajo_identificador: 'TRB-2026-0012', trabajo_nombre: 'Carrera',
      cerrado_por_nombre: 'Ana', cerrado_por_apellidos: 'Pérez', repuesto_por_nombre: null, repuesto_por_apellidos: null,
    };

    it('lista una tarjeta por (asignación, botiquín) con sus textos y líneas sumadas', async () => {
      query.mockResolvedValueOnce([[FILA_B]])
        .mockResolvedValueOnce([[{ asignacion_id: 501, botiquin_id: 4, material: ' 3 gasas ' }]])
        .mockResolvedValueOnce([[{ asignacion_id: 501, botiquin_id: 4, lote_id: 8, producto_id: 3, nombre: 'Gasas', presentacion: 'Caja', caducidad: '2028-05-31', cantidad: '3' }]]);
      const res = mockRes();
      await ctrl.listBotiquines(mockReq({ user: GESTOR, query: {} }), res, mockNext());
      const [sql] = query.mock.calls[0];
      expect(sql).toMatch(/al\.estado = 'finalizada'/);
      expect(sql).toMatch(/ab\.repuesto_at IS NULL/);
      expect(sql).toMatch(/LEFT JOIN vehicles v/);
      expect(query.mock.calls[2][0]).toMatch(/abm\.quitada_at IS NULL/);
      expect(res.json.mock.calls[0][0].data).toEqual([expect.objectContaining({
        id: 31, botiquin: { id: 4, nombre: 'Carreras' }, asignacion_id: 501, textos: ['3 gasas'], solo_personal: false,
        lineas: [expect.objectContaining({ nombre: 'Gasas', cantidad: 3, caducidad: '2028-05-31' })],
        trabajo: expect.objectContaining({ id: 12 }), cerrado_por: 'Ana Pérez', descartado: false,
      })]);
    });

    it('repuestos: los últimos marcados, con tope; estado raro, 400; sin filas no pide más', async () => {
      query.mockResolvedValueOnce([[]]);
      await ctrl.listBotiquines(mockReq({ user: GESTOR, query: { estado: 'repuesto' } }), mockRes(), mockNext());
      expect(query.mock.calls[0][0]).toMatch(/ab\.repuesto_at IS NOT NULL/);
      expect(query.mock.calls[0][0]).toMatch(/ORDER BY ab\.repuesto_at DESC/);
      expect(query.mock.calls[0][0]).toMatch(/LIMIT 100/);
      expect(query).toHaveBeenCalledTimes(1);
      const res = mockRes();
      await ctrl.listBotiquines(mockReq({ user: GESTOR, query: { estado: 'otro' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('«Repuesto» con la condición en el WHERE, audita y devuelve el contador (suma los botiquines)', async () => {
      query.mockResolvedValueOnce([[{ id: 31, asignacion_id: 501, botiquin_id: 4, botiquin_nombre: 'Carreras', trabajo_id: 12, matricula: '1234ABC' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 1 }]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 2 }]]);
      const res = mockRes();
      await ctrl.marcarBotiquinRepuesto(mockReq({ user: GESTOR, params: { id: '31' } }), res, mockNext());
      expect(query.mock.calls[1][0]).toMatch(/UPDATE asignacion_botiquines SET repuesto_at = \?.*repuesto_at IS NULL/s);
      expect(query.mock.calls[1][1]).toEqual([expect.any(Date), 9, 0, 31]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'botiquin_repuesto', entityType: 'botiquin', entityId: 4 }));
      expect(res.json.mock.calls[0][0].data).toEqual({ id: 31, repuesto: true, descartado: false, pendientes: 3 });
      // No toca stock ni la marca de la asignación
      expect(query.mock.calls.some(([sql]) => /botiquin_movimientos|UPDATE asignaciones_libres/.test(sql))).toBe(false);
    });

    it('descartar y deshacer usan sus acciones; sin gasto de botiquín, 404; id raro, 400', async () => {
      const fila = [[{ id: 31, asignacion_id: 501, botiquin_id: 4, botiquin_nombre: 'Carreras', trabajo_id: 12, matricula: null }]];
      query.mockResolvedValueOnce(fila).mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 0 }]]);
      await ctrl.descartarBotiquin(mockReq({ user: GESTOR, params: { id: '31' } }), mockRes(), mockNext());
      expect(query.mock.calls[1][1]).toEqual([expect.any(Date), 9, 1, 31]);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'botiquin_descartado_reposicion' }));
      query.mockReset(); logAudit.mockReset();
      query.mockResolvedValueOnce(fila).mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 1 }]]);
      await ctrl.desmarcarBotiquinRepuesto(mockReq({ user: GESTOR, params: { id: '31' } }), mockRes(), mockNext());
      expect(query.mock.calls[1][0]).toMatch(/repuesto_at = NULL, repuesto_por = NULL, descartado = 0/);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'botiquin_repuesto_deshecho' }));
      query.mockReset();
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await ctrl.marcarBotiquinRepuesto(mockReq({ user: GESTOR, params: { id: '99' } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
      const res2 = mockRes();
      await ctrl.marcarBotiquinRepuesto(mockReq({ user: GESTOR, params: { id: 'x' } }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(400);
    });

    it('un segundo «Repuesto» (affectedRows 0) no audita', async () => {
      query.mockResolvedValueOnce([[{ id: 31, asignacion_id: 501, botiquin_id: 4, botiquin_nombre: 'C', trabajo_id: 1, matricula: null }]])
        .mockResolvedValueOnce([{ affectedRows: 0 }])
        .mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 0 }]]).mockResolvedValueOnce([[{ n: 0 }]]);
      await ctrl.marcarBotiquinRepuesto(mockReq({ user: GESTOR, params: { id: '31' } }), mockRes(), mockNext());
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('el contador suma el gasto, las faltas y los botiquines pendientes', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ n: 4 }]]).mockResolvedValueOnce([[{ n: 2 }]]).mockResolvedValueOnce([[{ n: 5 }]]);
      const res = mockRes();
      await ctrl.pendientes(mockReq({ user: GESTOR }), res, mockNext());
      expect(query.mock.calls[3][0]).toMatch(/asignacion_botiquines ab.*ab\.repuesto_at IS NULL/s);
      expect(res.json.mock.calls[0][0].data).toEqual({ pendientes: 11 });
    });
  });
});
