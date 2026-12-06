'use strict';

jest.mock('../../../config/database', () => ({ query: jest.fn() }));

const { query } = require('../../../config/database');
const m = require('../../../services/miembrosTrabajo.service');

describe('miembrosTrabajo.service', () => {
  beforeEach(() => query.mockReset());

  it('FILTRO_PROPIOS y FILTRO_CHAT llevan 3 parámetros (los placeholders y propios/paramsChat casan)', () => {
    expect(m.FILTRO_PROPIOS.match(/\?/g)).toHaveLength(3);
    expect(m.FILTRO_CHAT.match(/\?/g)).toHaveLength(3);
    expect(m.propios(7)).toEqual([7, 7, 7]);
    expect(m.paramsChat(7)).toEqual([7, 7, 7]);
    expect(m.FILTRO_PROPIOS + m.FILTRO_CHAT).not.toContain('trabajo_vehiculo');
  });

  it('FILTRO_PROPIOS sigue viendo toda asignación no cancelada; FILTRO_CHAT solo las vivas', () => {
    expect(m.FILTRO_PROPIOS).toContain("alp.estado <> 'cancelada'");
    expect(m.FILTRO_CHAT).toContain("alc.estado IN ('programada','activa')");
    expect(m.FILTRO_CHAT).toContain('alc.deleted_at IS NULL');
    expect(m.FILTRO_CHAT).not.toContain('finalizada');
  });

  it('idsMiembrosTrabajo une los 3 orígenes, deja fuera la asignación terminada o cancelada y solo usuarios activos', async () => {
    query.mockResolvedValue([[{ id: 3 }, { id: 5 }]]);
    const ids = await m.idsMiembrosTrabajo(42);
    expect(ids).toEqual([3, 5]);
    const [sql, params] = query.mock.calls[0];
    for (const t of ['trabajo_coordinadores', 'asignacion_usuarios', 'trabajo_usuarios']) {
      expect(sql).toContain(t);
    }
    expect(sql.match(/UNION/g)).toHaveLength(2);
    expect(sql).not.toContain('trabajo_vehiculo');
    expect(sql).toContain("alp.estado IN ('programada','activa')");
    expect(sql).toContain('alp.deleted_at IS NULL');
    expect(sql).toContain('u.activo = 1 AND u.deleted_at IS NULL');
    expect(params).toEqual([42, 42, 42]);
  });
});
