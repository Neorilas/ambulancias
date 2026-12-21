'use strict';

jest.mock('../../../config/database', () => ({ query: jest.fn(), transaction: jest.fn() }));

const { query } = require('../../../config/database');
const svc = require('../../../services/revisionMaterial.service');

const PRODUCTOS = [{ id: 1, nombre: 'Pulsi' }, { id: 2, nombre: 'DESA' }, { id: 3, nombre: 'Fonendo' }];
const todo = (presente = true) => PRODUCTOS.map(p => ({ producto_id: p.id, presente }));

describe('normalizarRevision', () => {
  it('todo presente: ok y nota null', () => {
    expect(svc.normalizarRevision({ items: todo() }, PRODUCTOS))
      .toEqual({ items: todo(), faltan: 0, nota: null });
  });
  it('todo presente con observaciones: guarda la nota recortada', () => {
    const r = svc.normalizarRevision({ items: todo(), nota: '  Todo en su sitio  ' }, PRODUCTOS);
    expect(r.nota).toBe('Todo en su sitio');
    expect(r.faltan).toBe(0);
  });
  it('todo presente con nota de espacios: null, sin validarla', () => {
    expect(svc.normalizarRevision({ items: todo(), nota: '   ' }, PRODUCTOS).nota).toBeNull();
  });
  it('falta uno sin nota: error', () => {
    const items = todo(); items[1].presente = false;
    expect(svc.normalizarRevision({ items }, PRODUCTOS).error).toMatch(/Explica qué ha pasado/);
  });
  it('falta uno con nota «aaaaa»: error', () => {
    const items = todo(); items[1].presente = false;
    expect(svc.normalizarRevision({ items, nota: 'aaaaa' }, PRODUCTOS).error).toMatch(/Explica qué ha pasado/);
  });
  it('falta uno con nota válida: ok y cuenta las faltas', () => {
    const items = todo(); items[1].presente = false; items[2].presente = false;
    const r = svc.normalizarRevision({ items, nota: 'Se quedó en la base' }, PRODUCTOS);
    expect(r).toMatchObject({ faltan: 2, nota: 'Se quedó en la base' });
  });
  it('producto repetido, desconocido o que falta: error de lista cambiada o repetido', () => {
    expect(svc.normalizarRevision({ items: [...todo(), todo()[0]] }, PRODUCTOS).error).toMatch(/repetido/);
    expect(svc.normalizarRevision({ items: [...todo().slice(0, 2), { producto_id: 99, presente: true }] }, PRODUCTOS).error)
      .toMatch(/ha cambiado/);
    expect(svc.normalizarRevision({ items: todo().slice(0, 2) }, PRODUCTOS).error).toMatch(/ha cambiado/);
  });
  it('presente no booleano: error', () => {
    const items = todo(); items[0].presente = 'true';
    expect(svc.normalizarRevision({ items }, PRODUCTOS).error).toMatch(/está o no está/);
  });
  it('forma inválida: error', () => {
    expect(svc.normalizarRevision(null, PRODUCTOS).error).toBeDefined();
    expect(svc.normalizarRevision({ items: 'x' }, PRODUCTOS).error).toBeDefined();
  });
  it('nota demasiado larga: error', () => {
    expect(svc.normalizarRevision({ items: todo(), nota: 'a b'.repeat(1000) }, PRODUCTOS).error).toMatch(/2000/);
  });
});

describe('exigeRevision / revisionInicioPendiente', () => {
  it('con ambulancia y trabajo normal: sí; solo personal: no; logística nave: no; botiquín: sí', () => {
    expect(svc.exigeRevision({ solo_personal: 0, trabajo: { tipo: 'traslado' } })).toBe(true);
    expect(svc.exigeRevision({ solo_personal: 0 })).toBe(true);
    expect(svc.exigeRevision({ solo_personal: 1 })).toBe(false);
    expect(svc.exigeRevision({ solo_personal: 0, trabajo: { tipo: 'logistica_nave' } })).toBe(false);
    expect(svc.exigeRevision({ solo_personal: 0, trabajo: { tipo: 'botiquin' } })).toBe(true);
  });
  it('un vehículo sin revisión (v76: VIR, SVA) no la exige; con 1 o sin la marca, sí', () => {
    expect(svc.exigeRevision({ solo_personal: 0, vehiculo_revision_material: 0 })).toBe(false);
    expect(svc.exigeRevision({ solo_personal: 0, vehiculo_revision_material: '0' })).toBe(false);
    expect(svc.exigeRevision({ solo_personal: 0, vehiculo_revision_material: 1 })).toBe(true);
    expect(svc.exigeRevision({ solo_personal: 0, vehiculo_revision_material: null })).toBe(true);
    expect(svc.exigeRevision({ solo_personal: 0 })).toBe(true);
    expect(svc.revisionInicioPendiente({ solo_personal: 0, vehiculo_revision_material: 0, revision_material: { inicio: null } })).toBe(false);
  });
  it('esVirSva: V.I.R.-01 y V.A.L. sí; VALDEMORO y otros no', () => {
    expect(svc.esVirSva('V.I.R.-01')).toBe(true);
    expect(svc.esVirSva('VIR 2')).toBe(true);
    expect(svc.esVirSva('V.A.L.')).toBe(true);
    expect(svc.esVirSva('VALDEMORO')).toBe(false);
    expect(svc.esVirSva('Ambulancia 01')).toBe(false);
    expect(svc.esVirSva(null)).toBe(false);
  });
  it('pendiente solo si se exige, no está exenta y no hay revisión de inicio', () => {
    const base = { solo_personal: 0, revision_material: { inicio: null, fin: null } };
    expect(svc.revisionInicioPendiente(base)).toBe(true);
    expect(svc.revisionInicioPendiente({ ...base, revision_material_exenta: true })).toBe(false);
    expect(svc.revisionInicioPendiente({ ...base, revision_material: { inicio: { id: 1 } } })).toBe(false);
    expect(svc.revisionInicioPendiente({ ...base, solo_personal: 1 })).toBe(false);
  });
});

describe('guardarRevision / revisionesDe', () => {
  beforeEach(() => query.mockReset());
  it('guarda la cabecera y un item por producto con el nombre copiado', async () => {
    const conn = { execute: jest.fn().mockResolvedValue([{ insertId: 9 }]) };
    const id = await svc.guardarRevision(conn, {
      asignacionId: 5, momento: 'inicio', items: todo(), faltan: 0, nota: null, userId: 3, productos: PRODUCTOS,
    });
    expect(id).toBe(9);
    expect(conn.execute).toHaveBeenCalledTimes(1 + PRODUCTOS.length);
    expect(conn.execute.mock.calls[1][1]).toEqual([9, 1, 'Pulsi', 1]);
    expect(conn.execute.mock.calls[0][1][5]).toBeInstanceOf(Date);
  });
  it('revisionesDe sin filas: ambas null y una sola consulta', async () => {
    query.mockResolvedValueOnce([[]]);
    expect(await svc.revisionesDe(5)).toEqual({ inicio: null, fin: null });
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('revisionesDe monta inicio y fin con sus items', async () => {
    query.mockResolvedValueOnce([[
      { id: 1, momento: 'inicio', faltan: 1, nota: 'x', created_at: 'd', user_id: 3, user_nombre: 'A', user_apellidos: 'B' },
    ]]).mockResolvedValueOnce([[
      { revision_id: 1, producto_id: 1, nombre: 'Pulsi', presente: 0 },
    ]]);
    const r = await svc.revisionesDe(5);
    expect(r.fin).toBeNull();
    expect(r.inicio).toMatchObject({ faltan: 1, user: { id: 3 }, items: [{ producto_id: 1, nombre: 'Pulsi', presente: false }] });
    expect(r.inicio.repuesto_at).toBeNull();
    expect(r.inicio.repuesto_por).toBeNull();
  });
  it('revisionesDe devuelve cuándo y quién repuso lo que faltaba (v51)', async () => {
    const cuando = new Date('2026-12-06T10:00:00Z');
    query.mockResolvedValueOnce([[
      { id: 2, momento: 'fin', faltan: 1, nota: 'x', created_at: 'd', user_id: 3, user_nombre: 'A', user_apellidos: 'B',
        repuesto_at: cuando, rep_id: 7, rep_nombre: 'Ana', rep_apellidos: 'Gil' },
    ]]).mockResolvedValueOnce([[]]);
    const r = await svc.revisionesDe(5);
    expect(query.mock.calls[0][0]).toContain('rm.repuesto_por');
    expect(r.fin.repuesto_at).toBe(cuando);
    expect(r.fin.repuesto_por).toEqual({ id: 7, nombre: 'Ana', apellidos: 'Gil' });
    expect(r.fin.descartado).toBe(false);
  });

  it('revisionesDe dice si la falta se descartó (v59)', async () => {
    query.mockResolvedValueOnce([[
      { id: 2, momento: 'fin', faltan: 1, nota: null, created_at: 'd', user_id: 3, user_nombre: 'A', user_apellidos: 'B',
        repuesto_at: new Date(), descartado: 1, rep_id: 7, rep_nombre: 'Ana', rep_apellidos: 'Gil' },
    ]]).mockResolvedValueOnce([[]]);
    const r = await svc.revisionesDe(5);
    expect(query.mock.calls[0][0]).toContain('rm.descartado');
    expect(r.fin.descartado).toBe(true);
  });
});
