import { describe, it, expect } from 'vitest';
import { agruparFaltas, nombreAmbulancia, textoContador } from '../../../utils/reposicion.js';

const rev = (id, asignacion_id, momento, faltaban, extra = {}) =>
  ({ id, asignacion_id, momento, faltaban, repuesto_at: null, descartado: false, ...extra });
const ids = (grupos) => grupos.map(g => g.revisiones.map(r => r.id));

describe('agruparFaltas', () => {
  it('junta inicio y fin de la misma asignación si falta lo mismo (sin importar el orden), inicio primero', () => {
    const g = agruparFaltas([rev(2, 10, 'fin', ['B', 'A']), rev(3, 11, 'inicio', ['X']), rev(1, 10, 'inicio', ['A', 'B'])]);
    expect(ids(g)).toEqual([[1, 2], [3]]);
    expect(g[0].clave).toBe('1-2');
  });

  it('no junta si falta algo distinto', () => {
    expect(ids(agruparFaltas([rev(2, 10, 'fin', ['A']), rev(1, 10, 'inicio', ['A', 'B'])]))).toEqual([[2], [1]]);
  });

  it('no junta revisiones de asignaciones distintas ni dos del mismo momento', () => {
    expect(ids(agruparFaltas([rev(2, 11, 'fin', ['A']), rev(1, 10, 'inicio', ['A'])]))).toEqual([[2], [1]]);
    expect(ids(agruparFaltas([rev(2, 10, 'inicio', ['A']), rev(1, 10, 'inicio', ['A'])]))).toEqual([[2], [1]]);
  });

  it('no junta si están en distinto estado (una repuesta y otra descartada)', () => {
    const g = agruparFaltas([
      rev(2, 10, 'fin', ['A'], { repuesto_at: 'x', descartado: true }),
      rev(1, 10, 'inicio', ['A'], { repuesto_at: 'x' }),
    ]);
    expect(ids(g)).toEqual([[2], [1]]);
  });

  it('sin nombres de lo que faltaba no junta, y una lista vacía da vacío', () => {
    expect(ids(agruparFaltas([rev(2, 10, 'fin', []), rev(1, 10, 'inicio', [])]))).toEqual([[2], [1]]);
    expect(agruparFaltas(undefined)).toEqual([]);
  });
});

describe('nombreAmbulancia y textoContador', () => {
  it('alias, matrícula, solo personal', () => {
    expect(nombreAmbulancia({ vehiculo: { alias: 'UVI', matricula: 'M' } })).toBe('UVI');
    expect(nombreAmbulancia({ vehiculo: { matricula: 'M' } })).toBe('M');
    expect(nombreAmbulancia({ solo_personal: true })).toBe('Solo personal (sin ambulancia)');
    expect(textoContador(0)).toBe('');
    expect(textoContador(120)).toBe('99+');
  });
});
