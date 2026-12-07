'use strict';

/**
 * Tests de services/medicacion.service.js: el reconocimiento de VAL/VIR de la
 * migración, el reparto de una reposición entre descartes, el pendiente de un
 * descarte (incluidos los cerrados), las tarjetas de Reponer y los avisos.
 */

const { query } = require('../../../config/database');
const S = require('../../../services/medicacion.service');

describe('medicacion.service', () => {
  beforeEach(() => query.mockReset());

  describe('esValVir', () => {
    it.each(['V.A.L.', 'VAL-1', 'V.I.R.-01', 'VIR', 'val 2066JSC', ' v i r '])('%s sí', (alias) => {
      expect(S.esValVir(alias)).toBe(true);
    });
    it.each(['UVI-03', 'SVB-01', '', null, undefined, 'UVI-VAL'])('%s no', (alias) => {
      expect(S.esValVir(alias)).toBe(false);
    });
    it('VALDEMORO también caería (riesgo aceptado, documentado)', () => {
      expect(S.esValVir('VALDEMORO')).toBe(true);
    });
  });

  describe('sumarDias / estadoLote', () => {
    it('suma días de calendario cruzando mes y año', () => {
      expect(S.sumarDias('2026-12-07', 30)).toBe('2027-01-06');
      expect(S.sumarDias('2028-02-28', 1)).toBe('2028-02-29');
    });
    it('caducado = antes de hoy; hoy y +30 aún valen; sin fecha aparte', () => {
      expect(S.estadoLote('2026-12-06', '2026-12-07')).toBe('caducado');
      expect(S.estadoLote('2026-12-07', '2026-12-07')).toBe('pronto');
      expect(S.estadoLote('2027-01-06', '2026-12-07')).toBe('pronto');
      expect(S.estadoLote('2027-01-07', '2026-12-07')).toBe('ok');
      expect(S.estadoLote(null, '2026-12-07')).toBe('sin_fecha');
    });
  });

  describe('repartirReposicion', () => {
    const D = [{ id: 1, pendiente: 5 }, { id: 2, pendiente: 3 }, { id: 3, pendiente: 4 }];

    it('reparte del más antiguo al más nuevo', () => {
      expect(S.repartirReposicion(D, 6)).toEqual({
        reparto: [{ descarteId: 1, cantidad: 5 }, { descarteId: 2, cantidad: 1 }], sobrante: 0 });
    });
    it('una reposición parcial no toca los siguientes', () => {
      expect(S.repartirReposicion(D, 3)).toEqual({ reparto: [{ descarteId: 1, cantidad: 3 }], sobrante: 0 });
    });
    it('lo que sobra va sin enlace', () => {
      expect(S.repartirReposicion(D, 15)).toEqual({
        reparto: [{ descarteId: 1, cantidad: 5 }, { descarteId: 2, cantidad: 3 }, { descarteId: 3, cantidad: 4 }],
        sobrante: 3 });
    });
    it('sin descartes pendientes todo es sobrante', () => {
      expect(S.repartirReposicion([], 4)).toEqual({ reparto: [], sobrante: 4 });
      expect(S.repartirReposicion([{ id: 1, pendiente: 0 }], 4)).toEqual({ reparto: [], sobrante: 4 });
    });
  });

  describe('pendienteDeDescarte', () => {
    it('lo descartado menos lo repuesto', () => {
      expect(S.pendienteDeDescarte({ cantidad: -5, repuesto: 3 })).toBe(2);
      expect(S.pendienteDeDescarte({ cantidad: '-5' })).toBe(5);
    });
    it('repuesto del todo, o de más: 0', () => {
      expect(S.pendienteDeDescarte({ cantidad: -5, repuesto: 5 })).toBe(0);
      expect(S.pendienteDeDescarte({ cantidad: -5, repuesto: 7 })).toBe(0);
    });
    it('cerrado sin reponer: 0 aunque no se haya repuesto nada', () => {
      expect(S.pendienteDeDescarte({ cantidad: -5, cierre_at: new Date() })).toBe(0);
    });
  });

  describe('agruparPendientes', () => {
    const base = { ubicacion_id: 1, ubicacion: 'UVI-1', ubicacion_tipo: 'ambulancia', medicamento_id: 7, medicamento: 'ADRENALINA', tipo_dosis: 'inyectable' };

    it('una sola tarjeta con descartes y bajo mínimo; sugerido = el mayor', () => {
      const t = S.agruparPendientes(
        [{ ...base, id: 10, fecha: 'f', tipo: 'descarte_caducidad', descartado: 5, pendiente: 5, usuario: 'Ana', caducidad: '2026-12-01' }],
        [{ ...base, stock_valido: 2, minimo: 7 }]);
      expect(t).toHaveLength(1);
      expect(t[0]).toMatchObject({ total_pendiente: 5, sugerido: 5, bajo_minimo: { stock_valido: 2, minimo: 7 } });
      expect(t[0].descartes[0]).toMatchObject({ id: 10, pendiente: 5, user: 'Ana' });
    });
    it('solo bajo mínimo: sugerido = lo que falta', () => {
      const t = S.agruparPendientes([], [{ ...base, stock_valido: 3, minimo: 7 }]);
      expect(t[0].sugerido).toBe(4);
    });
    it('ordena las ubicaciones UVI-2 antes que UVI-10', () => {
      const t = S.agruparPendientes([], [
        { ...base, ubicacion_id: 10, ubicacion: 'UVI-10', stock_valido: 0, minimo: 1 },
        { ...base, ubicacion_id: 2, ubicacion: 'UVI-2', stock_valido: 0, minimo: 1 }]);
      expect(t.map(x => x.ubicacion)).toEqual(['UVI-2', 'UVI-10']);
    });
  });

  describe('pendientesReponer', () => {
    it('filtra en JS los cerrados/repuestos y los que ya llegan al mínimo, y filtra por ubicación', async () => {
      query
        .mockResolvedValueOnce([[
          { id: 1, pendiente: '2', descartado: '5', ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 7, medicamento: 'A', tipo_dosis: 'inyectable' },
          { id: 2, pendiente: '0', descartado: '5', ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 8, medicamento: 'B', tipo_dosis: 'inyectable' },
        ]])
        .mockResolvedValueOnce([[
          { ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 9, medicamento: 'C', tipo_dosis: 'inyectable', stock_valido: '1', minimo: '4' },
          { ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 10, medicamento: 'D', tipo_dosis: 'inyectable', stock_valido: '4', minimo: '4' },
        ]]);
      const t = await S.pendientesReponer({ ubicacionId: 1 }, '2026-12-07');
      expect(t.map(x => x.medicamento)).toEqual(['A', 'C']);
      const [sqlDescartes, pD] = query.mock.calls[0];
      const [sqlBajos, pB] = query.mock.calls[1];
      expect(sqlDescartes).toContain('d.cierre_at IS NULL');
      expect(sqlDescartes).toContain('u.id = ?');
      expect(pD).toEqual([1]);
      // «bajo mínimo» no cuenta los caducados, solo si la ubicación ya tiene lotes, y solo con usa_minimo
      expect(sqlBajos).toContain('l.caducidad IS NULL OR l.caducidad >= ?');
      expect(sqlBajos).toContain('u.usa_minimo = 1');
      expect(sqlBajos).toContain('EXISTS (SELECT 1 FROM medicacion_lotes');
      expect(pB).toEqual(['2026-12-07', 1]);
      // las ubicaciones de vehículos dados de baja no cuentan
      expect(sqlDescartes).toContain('v.deleted_at IS NULL');
    });
  });

  describe('contarAvisos', () => {
    it('junta los lotes con las tarjetas pendientes y devuelve el umbral', async () => {
      query
        .mockResolvedValueOnce([[{ caducados: '3', por_caducar: '2', sin_fecha: '40' }]])
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 9, medicamento: 'C', tipo_dosis: 'inyectable', stock_valido: '0', minimo: '4' }]]);
      const a = await S.contarAvisos('2026-12-07');
      expect(a).toEqual({ caducados: 3, por_caducar: 2, sin_fecha: 40, pendientes_reponer: 1, dias_aviso: 30 });
      expect(query.mock.calls[0][1]).toEqual(['2026-12-07', '2026-12-07', '2027-01-06']);
    });
  });

  describe('apuntar y loteDe', () => {
    it('apuntar hace el único INSERT y devuelve el id', async () => {
      const conn = { query: jest.fn().mockResolvedValue([{ insertId: 77 }]) };
      const id = await S.apuntar(conn, { loteId: 3, tipo: 'uso', cantidad: -2, userId: 9 });
      expect(id).toBe(77);
      expect(conn.query.mock.calls[0][0]).toContain('INSERT INTO medicacion_movimientos');
      expect(conn.query.mock.calls[0][1].slice(0, 7)).toEqual([3, 'uso', -2, null, null, null, 9]);
    });
    it('loteDe usa LAST_INSERT_ID(id) y no nombra cad_clave', async () => {
      const conn = { query: jest.fn().mockResolvedValue([{ insertId: 5 }]) };
      expect(await S.loteDe(conn, 1, 2, '')).toBe(5);
      const [sql, params] = conn.query.mock.calls[0];
      expect(sql).toContain('ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)');
      expect(sql).not.toMatch(/INSERT INTO medicacion_lotes \([^)]*cad_clave/);
      expect(params.slice(0, 3)).toEqual([2, 1, null]);
    });
    it('bloquearLoteMed: null si no existe; con stock si existe', async () => {
      const vacio = { query: jest.fn().mockResolvedValue([[]]) };
      expect(await S.bloquearLoteMed(vacio, 1)).toBeNull();
      const conn = { query: jest.fn()
        .mockResolvedValueOnce([[{ id: 1, ubicacion_id: 2, medicamento_id: 3, caducidad: '2027-01-01', nombre: 'X' }]])
        .mockResolvedValueOnce([[{ stock: '4' }]]) };
      expect(await S.bloquearLoteMed(conn, 1)).toMatchObject({ id: 1, stock: 4 });
      expect(conn.query.mock.calls[0][0]).toContain('FOR UPDATE');
    });
  });
});
