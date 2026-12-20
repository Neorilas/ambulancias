'use strict';

/** Tests de services/botiquines.service.js (v68, MAPA_CODIGO.md §2.15). */

const S = require('../../../services/botiquines.service');

const conn = (...respuestas) => {
  const c = { query: jest.fn() };
  for (const r of respuestas) c.query.mockResolvedValueOnce(r);
  return c;
};

describe('botiquines.service', () => {
  describe('botiquinOcupadoTrasMover', () => {
    const FILA = { botiquin_id: 4, id: 21, tramo_de: null,
      fecha_inicio: new Date('2026-12-21T07:00:00Z'), fecha_fin: new Date('2026-12-21T15:00:00Z') };
    const conExec = (filas, ...respuestas) => {
      const c = conn(...respuestas);
      c.execute = jest.fn().mockResolvedValueOnce([filas]);
      return c;
    };

    it('sin asignaciones no consulta nada', async () => {
      const c = conExec([]);
      expect(await S.botiquinOcupadoTrasMover(c, [])).toBeNull();
      expect(c.execute).not.toHaveBeenCalled();
    });

    it('sin botiquines en esas asignaciones: null, sin bloquear', async () => {
      const c = conExec([]);
      expect(await S.botiquinOcupadoTrasMover(c, [21, 21, null])).toBeNull();
      expect(c.execute.mock.calls[0][1]).toEqual([21]);
      expect(c.query).not.toHaveBeenCalled();
    });

    it('bloquea el botiquín, mira el solape con las horas ya guardadas y da el texto del primero', async () => {
      const c = conExec([FILA],
        [[{ id: 4, nombre: 'Carreras', activo: 1 }]],
        [[{ id: 30, fecha_inicio: new Date('2026-12-21T13:00:00Z'), fecha_fin: new Date('2026-12-21T18:00:00Z'),
            identificador: 'TRB-2026-0130', nombre: 'Carrera', ambulancia: 'UVI-07' }]]);
      const t = await S.botiquinOcupadoTrasMover(c, [21]);
      expect(t).toMatch(/^El botiquín «Carreras» ya va: En UVI-07 · TRB-2026-0130, 21\/12 14:00–19:00$/);
      expect(c.query.mock.calls[0][0]).toContain('FOR UPDATE');
      expect(c.query.mock.calls[1][1]).toEqual([4, 21, FILA.fecha_fin, FILA.fecha_inicio, 21]);
    });

    it('sin solape: null', async () => {
      const c = conExec([FILA], [[{ id: 4, nombre: 'Carreras', activo: 1 }]], [[]]);
      expect(await S.botiquinOcupadoTrasMover(c, [21])).toBeNull();
    });
  });

  it('bloquearBotiquin: FOR UPDATE, activo como booleano, null si no existe', async () => {
    let c = conn([[{ id: 4, nombre: 'Carreras', activo: 1 }]]);
    expect(await S.bloquearBotiquin(c, 4)).toEqual({ id: 4, nombre: 'Carreras', activo: true });
    expect(c.query.mock.calls[0][0]).toContain('FOR UPDATE');
    c = conn([[]]);
    expect(await S.bloquearBotiquin(c, 4)).toBeNull();
  });

  it('stockLoteBotiquin: suma con FOR SHARE (lectura actual) y null si el lote no existe', async () => {
    let c = conn([[{ id: 8, producto_id: 3, caducidad: null, nombre: 'Gasas' }]], [[{ stock: '7' }]]);
    expect(await S.stockLoteBotiquin(c, 4, 8)).toEqual(expect.objectContaining({ id: 8, stock: 7 }));
    expect(c.query.mock.calls[1][0]).toContain('FOR SHARE');
    expect(c.query.mock.calls[1][1]).toEqual([4, 8]);
    c = conn([[]]);
    expect(await S.stockLoteBotiquin(c, 4, 8)).toBeNull();
    expect(c.query).toHaveBeenCalledTimes(1);
  });

  it('apuntarBotiquin: el único INSERT, devuelve el id y lleva los enlaces', async () => {
    const c = conn([{ insertId: 99 }]);
    const id = await S.apuntarBotiquin(c, {
      botiquinId: 4, loteId: 8, tipo: 'uso', cantidad: -2, asignacionId: 21, relacionadoId: 5, notas: 'n', userId: 9,
    });
    expect(id).toBe(99);
    const [sql, p] = c.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO botiquin_movimientos');
    expect(p.slice(0, 9)).toEqual([4, 8, 'uso', -2, null, 21, 5, 'n', 9]);
  });

  it('botiquinesDeAsignacion y lotesDisponiblesBotiquin', async () => {
    let c = conn([[{ id: 4, nombre: 'Carreras' }]]);
    expect(await S.botiquinesDeAsignacion(c, 21)).toEqual([{ id: 4, nombre: 'Carreras' }]);
    c = conn([[{ lote_id: 8, quedan: '3' }]]);
    expect(await S.lotesDisponiblesBotiquin(c, 4, '2026-12-20')).toEqual([{ lote_id: 8, quedan: 3 }]);
    expect(c.query.mock.calls[0][1]).toEqual([4, '2026-12-20']);
  });

  it('solapesBotiquin: usa la raíz de la cadena para excluirla', async () => {
    const c = conn([[]]);
    await S.solapesBotiquin(c, 4, { id: 21, tramo_de: 20, fecha_inicio: 'i', fecha_fin: 'f' });
    expect(c.query.mock.calls[0][1]).toEqual([4, 21, 'f', 'i', 20]);
  });

  it('WHERE_BOTIQUIN pide asignación finalizada y gasto sin quitar', () => {
    expect(S.WHERE_BOTIQUIN).toContain("al.estado = 'finalizada'");
    expect(S.WHERE_BOTIQUIN).toContain('abm.quitada_at IS NULL');
  });
});
