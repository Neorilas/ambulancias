'use strict';

const { query } = require('../../../config/database');
const S = require('../../../services/gastoServicio.service');
const { PERMISSIONS } = require('../../../config/constants');

const UUID = '3f2b8c1e-6a4d-4e2b-9c1a-0d7e5f4a3b2c';
const tec = (id) => ({ id, roles: ['tecnico'], permissions: [] });
const gestor = { id: 99, roles: ['gestor'], permissions: [PERMISSIONS.MANAGE_TRABAJOS] };
const ASIG = {
  id: 1, user_id: 2, responsables: [{ id: 2 }], personal: [{ id: 3 }],
  trabajo: { coordinadores: [{ id: 7 }] }, estado: 'activa', inicio_real_at: new Date('2026-12-19T07:00:00Z'),
};

describe('gastoServicio.service', () => {
  beforeEach(() => { query.mockReset(); });

  describe('quién', () => {
    it('apuntan conductores, equipo y gestión; el coordinador que no va, solo ve', () => {
      expect(S.puedeApuntarGasto(ASIG, tec(2))).toBe(true);
      expect(S.puedeApuntarGasto(ASIG, tec(3))).toBe(true);
      expect(S.puedeApuntarGasto(ASIG, gestor)).toBe(true);
      expect(S.puedeApuntarGasto(ASIG, tec(7))).toBe(false);
      expect(S.puedeVerGasto(ASIG, tec(7))).toBe(true);
      expect(S.puedeVerGasto(ASIG, tec(8))).toBe(false);
    });

    it('solo con la asignación iniciada y sin finalizar', () => {
      expect(S.motivoCerrada(ASIG)).toBeNull();
      expect(S.motivoCerrada({ ...ASIG, estado: 'finalizada' })).toMatch(/finalizada/);
      expect(S.motivoCerrada({ ...ASIG, estado: 'cancelada' })).toMatch(/cancelada/);
      expect(S.motivoCerrada({ ...ASIG, inicio_real_at: null })).toMatch(/Inicio de la asignación/);
      expect(S.motivoCerrada({ ...ASIG, estado: 'programada' })).toMatch(/Inicio/);
    });
  });

  describe('normalizarTanda', () => {
    it('una tanda vacía no vale', () => {
      expect(S.normalizarTanda({}).error).toMatch(/Escribe el material/);
      expect(S.normalizarTanda({ material: '   ', medicacion: [] }).error).toMatch(/Escribe/);
    });

    it('texto libre solo, sin casilla de caducidades', () => {
      expect(S.normalizarTanda({ material: ' 2 gasas ', cliente_id: UUID.toUpperCase() })).toEqual({
        material: '2 gasas', medicacion: [], botiquin_id: null, botiquin: [], cliente_id: UUID, momento: 'servicio', apuntado_at: null,
      });
    });

    it('con medicación pide la casilla y suma un lote repetido', () => {
      expect(S.normalizarTanda({ medicacion: [{ lote_id: 4, cantidad: 1 }] }).error).toMatch(/caducidades/);
      const t = S.normalizarTanda({
        medicacion: [{ lote_id: 4, cantidad: 1 }, { lote_id: 4, cantidad: 2 }, { lote_id: 5, cantidad: 1 }],
        caducidades_revisadas: true, momento: 'cierre', apuntado_at: '2026-12-19T10:00:00Z',
      });
      expect(t.medicacion).toEqual([{ lote_id: 4, cantidad: 3 }, { lote_id: 5, cantidad: 1 }]);
      expect(t.momento).toBe('cierre');
      expect(t.apuntado_at.toISOString()).toBe('2026-12-19T10:00:00.000Z');
    });

    it.each([
      [{ material: 5 }, /texto/],
      [{ material: 'x'.repeat(2001) }, /2000/],
      [{ medicacion: 'no' }, /lista/],
      [{ medicacion: Array.from({ length: 31 }, (_, i) => ({ lote_id: i + 1, cantidad: 1 })) }, /30/],
      [{ medicacion: [{ lote_id: 0, cantidad: 1 }] }, /Lote/],
      [{ medicacion: [{ lote_id: 1, cantidad: 100 }] }, /1 a 99/],
      [{ material: 'a', cliente_id: 'no-es-uuid' }, /cliente_id/],
    ])('rechaza %j', (body, msg) => {
      expect(S.normalizarTanda(body).error).toMatch(msg);
    });

    it('de botiquín: líneas sumadas, casilla obligatoria y un solo origen', () => {
      const t = S.normalizarTanda({
        botiquin_id: 4, botiquin: [{ lote_id: 8, cantidad: 1 }, { lote_id: 8, cantidad: 2 }], caducidades_revisadas: true,
      });
      expect(t.botiquin_id).toBe(4);
      expect(t.botiquin).toEqual([{ lote_id: 8, cantidad: 3 }]);
      expect(S.normalizarTanda({ botiquin_id: 4, botiquin: [{ lote_id: 8, cantidad: 1 }] }).error).toMatch(/caducidades/);
      // Un botiquín sin material cargado vale solo con texto
      expect(S.normalizarTanda({ botiquin_id: 4, material: '2 vendas' }).botiquin_id).toBe(4);
      expect(S.normalizarTanda({ botiquin: [{ lote_id: 8, cantidad: 1 }], caducidades_revisadas: true }).error).toMatch(/botiquín/);
      expect(S.normalizarTanda({
        botiquin_id: 4, material: 'x', medicacion: [{ lote_id: 1, cantidad: 1 }], caducidades_revisadas: true,
      }).error).toMatch(/otra tanda/);
      expect(S.normalizarTanda({ botiquin_id: 'x', material: 'a' }).error).toMatch(/Botiquín/);
      expect(S.normalizarTanda({ botiquin_id: 4, botiquin: 'no', material: 'a' }).error).toMatch(/lista/);
      expect(S.normalizarTanda({ botiquin_id: 4, botiquin: [{ lote_id: 0, cantidad: 1 }], material: 'a' }).error).toMatch(/Lote/);
      expect(S.normalizarTanda({ botiquin_id: 4, botiquin: [{ lote_id: 1, cantidad: 100 }], material: 'a' }).error).toMatch(/1 a 99/);
    });

    it('un apuntado_at que no es fecha se ignora', () => {
      expect(S.normalizarTanda({ material: 'a', apuntado_at: 'ayer' }).apuntado_at).toBeNull();
    });
  });

  describe('fechaApuntado (reloj del móvil)', () => {
    const llegada = new Date('2026-12-19T12:00:00Z');
    const inicio = new Date('2026-12-19T07:00:00Z');
    it('se acepta entre el inicio y ahora + 5 min', () => {
      const t = new Date('2026-12-19T11:00:00Z');
      expect(S.fechaApuntado(t, inicio, llegada)).toBe(t);
      const casi = new Date(llegada.getTime() + 4 * 60000);
      expect(S.fechaApuntado(casi, inicio, llegada)).toBe(casi);
    });
    it('fuera de eso, o sin él, la llegada', () => {
      expect(S.fechaApuntado(null, inicio, llegada)).toBe(llegada);
      expect(S.fechaApuntado(new Date('2026-12-19T06:00:00Z'), inicio, llegada)).toBe(llegada);
      expect(S.fechaApuntado(new Date(llegada.getTime() + 6 * 60000), inicio, llegada)).toBe(llegada);
      expect(S.fechaApuntado(new Date('2020-01-01T00:00:00Z'), null, llegada).toISOString()).toBe('2020-01-01T00:00:00.000Z');
    });
  });

  describe('texto del cierre', () => {
    const tandas = [
      { material: '4 pares de guantes M', medicacion: [
        { lote_id: 1, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 1 },
        { lote_id: 2, nombre: 'ATROPINA', caducidad: null, cantidad: 2, quitada_at: new Date() },
      ] },
      { material: '', medicacion: [{ lote_id: 3, nombre: 'SUERO FISIOLOGICO', caducidad: '2027-11-30', cantidad: 3 }] },
      { material: ' Una manta térmica ', medicacion: [{ lote_id: 1, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 2 }] },
    ];
    it('los textos uno tras otro y la medicación sumada por lote, sin lo quitado', () => {
      expect(S.textoGasto(tandas)).toBe([
        '4 pares de guantes M', 'Una manta térmica', 'Medicación:',
        '3 × ADRENALINA (cad. 03/2027)', '3 × SUERO FISIOLOGICO (cad. 11/2027)',
      ].join('\n'));
      expect(S.totalMedicacion(tandas).map(l => [l.lote_id, l.cantidad])).toEqual([[1, 3], [3, 3]]);
    });
    it('sin nada, vacío; un lote sin fecha dice «sin fecha»', () => {
      expect(S.textoGasto([{ material: '', medicacion: [] }])).toBe('');
      expect(S.textoCaducidad(null)).toBe('sin fecha');
      expect(S.textoGasto([{ medicacion: [{ lote_id: 9, nombre: 'X', caducidad: null, cantidad: 1 }] }]))
        .toBe('Medicación:\n1 × X (sin fecha)');
    });
  });

  describe('texto del cierre con botiquines', () => {
    const tandas = [
      { material: 'guantes', medicacion: [], botiquin_id: null },
      { material: '3 gasas', medicacion: [], botiquin_id: 4, botiquin_nombre: 'Carreras',
        botiquin: [{ lote_id: 8, nombre: 'Gasas', caducidad: null, cantidad: 3 }] },
      { material: '', medicacion: [], botiquin_id: 4, botiquin_nombre: 'Carreras',
        botiquin: [{ lote_id: 8, nombre: 'Gasas', caducidad: null, cantidad: 2 }, { lote_id: 9, nombre: 'Venda', caducidad: null, cantidad: 1, quitada_at: new Date() }] },
      { material: '', medicacion: [], botiquin_id: 5, botiquin_nombre: 'Kickboxing',
        botiquin: [{ lote_id: 8, nombre: 'Gasas', caducidad: null, cantidad: 4 }] },
    ];
    it('el texto de la ambulancia no lleva lo del botiquín', () => {
      expect(S.textoGasto(tandas)).toBe('guantes');
      expect(S.textoGasto(tandas.slice(1))).toBe('');
    });
    it('totalBotiquin suma por botiquín y lote, sin lo quitado', () => {
      expect(S.totalBotiquin(tandas).map(l => [l.botiquin_nombre, l.lote_id, l.cantidad]))
        .toEqual([['Carreras', 8, 5], ['Kickboxing', 8, 4]]);
    });
  });

  describe('consultas', () => {
    it('cargarAsignacion: null si no está; si no, miembros y coordinadores', async () => {
      query.mockResolvedValueOnce([[]]);
      expect(await S.cargarAsignacion(5)).toBeNull();
      query.mockResolvedValueOnce([[{ id: 5, trabajo_id: 3, solo_personal: 0 }]])
        .mockResolvedValueOnce([[{ user_id: 2, rol: 'responsable' }, { user_id: 3, rol: 'personal' }]])
        .mockResolvedValueOnce([[{ id: 7 }]]);
      const a = await S.cargarAsignacion(5);
      expect(a).toEqual(expect.objectContaining({
        solo_personal: false, responsables: [{ id: 2 }], personal: [{ id: 3 }], trabajo: { coordinadores: [{ id: 7 }] },
      }));
      query.mockResolvedValueOnce([[{ id: 6, trabajo_id: null, solo_personal: 1 }]]).mockResolvedValueOnce([[]]);
      expect((await S.cargarAsignacion(6)).trabajo).toBeNull();
    });

    it('medicacionDisponible: sin ambulancia, sin ubicación, sin cargar y con lotes (sin caducados)', async () => {
      // La última consulta de cada caso es la de los botiquines de la asignación (v68)
      query.mockResolvedValueOnce([[]]);
      expect((await S.medicacionDisponible({ solo_personal: true }, '2026-12-19')).motivo).toBe('sin_ambulancia');
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]);
      expect((await S.medicacionDisponible({ vehicle_id: 4 }, '2026-12-19')).motivo).toBe('no_es_ubicacion');
      query.mockResolvedValueOnce([[{ id: 8, nombre: 'UVI-07' }]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[]]);
      expect((await S.medicacionDisponible({ vehicle_id: 4 }, '2026-12-19')).motivo).toBe('sin_cargar');
      query.mockResolvedValueOnce([[{ id: 8, nombre: 'UVI-07' }]]).mockResolvedValueOnce([[
        { lote_id: 1, medicamento_id: 2, caducidad: '2027-03-31', quedan: '5', nombre: 'ADRENALINA', tipo_dosis: 'inyectable', es_suero: 0 },
        { lote_id: 3, medicamento_id: 4, caducidad: null, quedan: 2, nombre: 'SUERO', tipo_dosis: 'botes', es_suero: 1 },
      ]]).mockResolvedValueOnce([[]]);
      const r = await S.medicacionDisponible({ vehicle_id: 4 }, '2026-12-19');
      expect(r.motivo).toBeNull();
      expect(r.botiquines).toEqual([]);
      expect(r.lotes[0]).toEqual(expect.objectContaining({ quedan: 5, es_suero: false }));
      expect(r.lotes[1]).toEqual(expect.objectContaining({ caducidad: null, es_suero: true }));
      const [sql, params] = query.mock.calls.at(-2);
      expect(sql).toContain('ls.caducidad IS NULL OR ls.caducidad >= ?');
      expect(params).toEqual([8, '2026-12-19']);
    });

    it('medicacionDisponible: los botiquines de la asignación, con sus lotes, también sin ambulancia', async () => {
      query.mockResolvedValueOnce([[{ id: 4, nombre: 'Carreras' }]])
        .mockResolvedValueOnce([[{ lote_id: 9, producto_id: 2, nombre: 'Gasas', presentacion: 'Caja', tipo: 'producto', caducidad: null, quedan: '7' }]]);
      const r = await S.medicacionDisponible({ id: 5, solo_personal: true }, '2026-12-19');
      expect(r.motivo).toBe('sin_ambulancia');
      expect(r.botiquines).toEqual([{ id: 4, nombre: 'Carreras', lotes: [expect.objectContaining({ lote_id: 9, quedan: 7 })] }]);
      const [sql, params] = query.mock.calls.at(-1);
      expect(sql).toContain('s.caducidad IS NULL OR s.caducidad >= ?');
      expect(params).toEqual([4, '2026-12-19']);
    });

    it('leerGasto: sin tandas no pide líneas; con ellas, las reparte y marca las quitadas', async () => {
      query.mockResolvedValueOnce([[]]);
      expect(await S.leerGasto(1)).toEqual([]);
      expect(query).toHaveBeenCalledTimes(1);
      query.mockResolvedValueOnce([[{ id: 10, material: null }, { id: 11, material: 'gasas' }]])
        .mockResolvedValueOnce([[
          { id: 1, tanda_id: 10, lote_id: 5, cantidad: '2', caducidad: null, es_suero: 1, nombre: 'SUERO', quitada_at: null },
          { id: 2, tanda_id: 11, lote_id: 6, cantidad: 1, caducidad: '2027-01-31', es_suero: 0, nombre: 'A',
            quitada_at: new Date(), quitada_por_nombre: 'Ana' },
        ]])
        .mockResolvedValueOnce([[{ id: 5, tanda_id: 11, lote_id: 8, producto_id: 3, nombre: 'Gasas', presentacion: 'Caja', caducidad: null, cantidad: '2', quitada_at: null }]]);
      const t = await S.leerGasto(1, query, { bloquear: true });
      expect(query.mock.calls[1][0]).toContain('FOR SHARE OF g');
      expect(t[0]).toEqual(expect.objectContaining({ material: '', medicacion: [expect.objectContaining({ cantidad: 2, es_suero: true })] }));
      expect(t[1].medicacion[0].quitada_por).toBe('Ana');
      expect(t[1].botiquin).toEqual([expect.objectContaining({ lote_id: 8, cantidad: 2, quitada_at: null })]);
      expect(t[0].botiquin).toEqual([]);
    });
  });
});
