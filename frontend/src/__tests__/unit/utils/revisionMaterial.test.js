import { describe, it, expect } from 'vitest';
import {
  revisionVacia, faltanDe, revisionLista, errorNotaRevision, cuerpoRevision, revisionInicioPendiente,
} from '../../../utils/revisionMaterial.js';

const PRODUCTOS = [{ id: 1, nombre: 'Pulsi' }, { id: 2, nombre: 'DESA' }];

describe('revisionMaterial', () => {
  it('vacía: nada marcado y sin nota', () => {
    expect(revisionVacia()).toEqual({ marcados: {}, nota: '' });
  });

  it('faltanDe: lo que no está marcado', () => {
    expect(faltanDe({ marcados: { 1: true }, nota: '' }, PRODUCTOS)).toEqual([{ id: 2, nombre: 'DESA' }]);
    expect(faltanDe({ marcados: { 1: true, 2: true }, nota: '' }, PRODUCTOS)).toEqual([]);
  });

  it('revisionLista: sin lista no; todo marcado sí (nota opcional); con faltas pide nota válida', () => {
    expect(revisionLista(revisionVacia(), [])).toBe(false);
    expect(revisionLista({ marcados: { 1: true, 2: true }, nota: '' }, PRODUCTOS)).toBe(true);
    expect(revisionLista({ marcados: { 1: true }, nota: '' }, PRODUCTOS)).toBe(false);
    expect(revisionLista({ marcados: { 1: true }, nota: 'aaaaa' }, PRODUCTOS)).toBe(false);
    expect(revisionLista({ marcados: { 1: true }, nota: 'Se quedó en la base' }, PRODUCTOS)).toBe(true);
  });

  it('errorNotaRevision: solo cuando falta algo y la nota no vale', () => {
    expect(errorNotaRevision({ marcados: { 1: true, 2: true }, nota: '' }, PRODUCTOS)).toBeNull();
    expect(errorNotaRevision({ marcados: {}, nota: '' }, PRODUCTOS)).toMatch(/Explica qué ha pasado/);
    expect(errorNotaRevision({ marcados: {}, nota: 'Roto en el servicio' }, PRODUCTOS)).toBeNull();
  });

  it('cuerpoRevision: un item por producto con presente booleano y la nota recortada', () => {
    expect(cuerpoRevision({ marcados: { 1: true }, nota: '  Roto  ' }, PRODUCTOS)).toEqual({
      items: [{ producto_id: 1, presente: true }, { producto_id: 2, presente: false }],
      nota: 'Roto',
    });
  });

  it('revisionInicioPendiente lee lo que calcula el backend', () => {
    expect(revisionInicioPendiente({ revision_material: { inicio_pendiente: true } })).toBe(true);
    expect(revisionInicioPendiente({ revision_material: { inicio_pendiente: false } })).toBe(false);
    expect(revisionInicioPendiente({})).toBe(false);
    expect(revisionInicioPendiente(null)).toBe(false);
  });
});
