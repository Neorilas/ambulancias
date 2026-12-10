import { describe, it, expect } from 'vitest';
import {
  ordenarUbicaciones, etiquetaUbicacion, estadoLote, claseEstadoLote, textoEstadoLote, textoReposicion,
  filtrarMedicacion, contarFiltros, bajoMinimoMed, proximaCaducidad, paramsHistorial, FILTROS_MEDICACION,
} from '../../../utils/medicacion.js';

const HOY = '2026-12-07';
const DIAS = 30;

describe('ordenarUbicaciones', () => {
  it('UVI-1, UVI-2, UVI-10 en orden numérico y Enfermería al final', () => {
    const lista = [
      { id: 1, tipo: 'enfermeria', nombre: 'Enfermería' },
      { id: 2, tipo: 'ambulancia', nombre: 'UVI-10' },
      { id: 3, tipo: 'ambulancia', nombre: 'UVI-2' },
      { id: 4, tipo: 'ambulancia', nombre: 'UVI-1' },
    ];
    expect(ordenarUbicaciones(lista).map(u => u.nombre)).toEqual(['UVI-1', 'UVI-2', 'UVI-10', 'Enfermería']);
    // no toca la lista original
    expect(lista[0].nombre).toBe('Enfermería');
  });

  it('los ampularios van detrás de las ambulancias y antes de Enfermería', () => {
    const lista = [
      { id: 1, tipo: 'enfermeria', nombre: 'Enfermería' },
      { id: 5, tipo: 'ampulario', nombre: 'Ampulario críticos 1' },
      { id: 6, tipo: 'ampulario', nombre: 'Ampulario 2' },
      { id: 7, tipo: 'ampulario', nombre: 'Ampulario 1' },
      { id: 2, tipo: 'ambulancia', nombre: 'UVI-1' },
    ];
    expect(ordenarUbicaciones(lista).map(u => u.nombre))
      .toEqual(['UVI-1', 'Ampulario 1', 'Ampulario 2', 'Ampulario críticos 1', 'Enfermería']);
  });
});

describe('etiquetaUbicacion', () => {
  it('añade los caducados, en singular y plural', () => {
    expect(etiquetaUbicacion({ nombre: 'UVI-1', caducados: 0 })).toBe('UVI-1');
    expect(etiquetaUbicacion({ nombre: 'UVI-1' })).toBe('UVI-1');
    expect(etiquetaUbicacion({ nombre: 'UVI-1', caducados: 1 })).toBe('UVI-1 · 1 caducado');
    expect(etiquetaUbicacion({ nombre: 'UVI-1', caducados: 3 })).toBe('UVI-1 · 3 caducados');
  });
});

describe('estadoLote', () => {
  it('sin fecha, caducado, pronto (hasta hoy + días) y ok', () => {
    expect(estadoLote(null, HOY, DIAS)).toBe('sin_fecha');
    expect(estadoLote('2026-12-06', HOY, DIAS)).toBe('caducado');
    expect(estadoLote('2026-12-07', HOY, DIAS)).toBe('pronto');
    expect(estadoLote('2027-01-06', HOY, DIAS)).toBe('pronto');
    expect(estadoLote('2027-01-07', HOY, DIAS)).toBe('ok');
  });
});

describe('claseEstadoLote / textoEstadoLote', () => {
  it('colores por estado', () => {
    expect(claseEstadoLote('caducado')).toContain('text-bad-600');
    expect(claseEstadoLote('pronto')).toContain('text-warn-700');
    expect(claseEstadoLote('sin_fecha')).toContain('text-neutral-500');
    expect(claseEstadoLote('ok')).toContain('text-neutral-700');
  });
  it('textos', () => {
    expect(textoEstadoLote(null, HOY)).toBe('sin fecha');
    expect(textoEstadoLote('2026-12-06', HOY)).toBe('caducó hace 1 día');
    expect(textoEstadoLote('2026-12-01', HOY)).toBe('caducó hace 6 días');
    expect(textoEstadoLote('2026-12-07', HOY)).toBe('caduca hoy');
    expect(textoEstadoLote('2026-12-08', HOY)).toBe('caduca en 1 día');
    expect(textoEstadoLote('2026-12-27', HOY)).toBe('caduca en 20 días');
  });
});

describe('textoReposicion', () => {
  it('repuesto del todo: cuánto, cuándo, quién y la caducidad nueva', () => {
    const t = textoReposicion({
      cantidad: -5, repuesto: 5, pendiente: 0, cierre: null,
      reposiciones: [{ fecha: '2026-12-04T09:00:00Z', cantidad: 5, user: 'Luis', caducidad_nueva: '2027-06-01' }],
    });
    expect(t).toBe('Repuesto 5/5 el 04/12 por Luis · cad. 01/06/2027');
  });
  it('repuesto sin nombre ni caducidad', () => {
    expect(textoReposicion({ cantidad: -2, repuesto: 2, pendiente: 0, reposiciones: [{ fecha: '2026-12-04T09:00:00Z', cantidad: 2 }] }))
      .toBe('Repuesto 2/2 el 04/12');
  });
  it('pendiente, con y sin lo repuesto hasta ahora', () => {
    expect(textoReposicion({ cantidad: -5, repuesto: 0, pendiente: 5, reposiciones: [] })).toBe('Pendiente: 5');
    expect(textoReposicion({ cantidad: -5, repuesto: 3, pendiente: 2, reposiciones: [{ fecha: '2026-12-04T09:00:00Z', cantidad: 3 }] }))
      .toBe('Repuesto 3/5 · Pendiente: 2');
    expect(textoReposicion({ cantidad: -5 })).toBe('Pendiente: 5');
  });
  it('cerrado sin reponer, con su motivo', () => {
    expect(textoReposicion({ cantidad: -5, repuesto: 0, pendiente: 0, cierre: { motivo: 'Ya no se lleva' } }))
      .toBe('Cerrado sin reponer: Ya no se lleva');
    expect(textoReposicion({ cantidad: -5, cierre: {} })).toBe('Cerrado sin reponer: sin motivo');
  });
});

const MEDS = [
  { medicamento_id: 1, nombre: 'ADRENALINA', minimo: 7, stock: 8, stock_valido: 3,
    lotes: [{ id: 1, caducidad: '2026-12-01', stock: 5 }, { id: 2, caducidad: '2027-03-01', stock: 3 }] },
  { medicamento_id: 2, nombre: 'ATROPINA', minimo: 5, stock: 5, stock_valido: 5,
    lotes: [{ id: 3, caducidad: '2026-12-20', stock: 5 }, { id: 4, caducidad: null, stock: 0 }] },
  { medicamento_id: 3, nombre: 'ADIRO', minimo: 1, stock: 2, stock_valido: 2, lotes: [{ id: 5, caducidad: null, stock: 2 }] },
  { medicamento_id: 4, nombre: 'Ácido', minimo: 0, stock: 0, stock_valido: 0, lotes: [] },
];

describe('filtrarMedicacion', () => {
  it('busca sin tildes ni mayúsculas', () => {
    expect(filtrarMedicacion(MEDS, { q: 'acido' }, HOY, DIAS).map(m => m.nombre)).toEqual(['Ácido']);
    expect(filtrarMedicacion(MEDS, { q: 'adr' }, HOY, DIAS).map(m => m.nombre)).toEqual(['ADRENALINA']);
  });
  it('los chips miran solo los lotes con existencias', () => {
    expect(filtrarMedicacion(MEDS, { estado: 'caducados' }, HOY, DIAS).map(m => m.nombre)).toEqual(['ADRENALINA']);
    expect(filtrarMedicacion(MEDS, { estado: 'pronto' }, HOY, DIAS).map(m => m.nombre)).toEqual(['ATROPINA']);
    // el lote sin fecha de ATROPINA está a 0: no cuenta
    expect(filtrarMedicacion(MEDS, { estado: 'sin_fecha' }, HOY, DIAS).map(m => m.nombre)).toEqual(['ADIRO']);
    expect(filtrarMedicacion(MEDS, { estado: 'bajo' }, HOY, DIAS).map(m => m.nombre)).toEqual(['ADRENALINA']);
  });
  it('un estado que no es de esta vista no filtra', () => {
    expect(filtrarMedicacion(MEDS, { estado: 'caducidad' }, HOY, DIAS)).toHaveLength(4);
    expect(filtrarMedicacion(MEDS, {}, HOY, DIAS)).toHaveLength(4);
  });
});

describe('contarFiltros / bajoMinimoMed / proximaCaducidad', () => {
  it('cuenta cada chip', () => {
    expect(contarFiltros(MEDS, HOY, DIAS)).toEqual({ '': 4, caducados: 1, pronto: 1, sin_fecha: 1, bajo: 1 });
    expect(FILTROS_MEDICACION.map(f => f.key)).toEqual(['', 'caducados', 'pronto', 'sin_fecha', 'bajo']);
  });
  it('bajo mínimo: stock válido < mínimo, y 0 es «sin mínimo»', () => {
    expect(bajoMinimoMed(MEDS[0])).toBe(true);
    expect(bajoMinimoMed(MEDS[1])).toBe(false);
    expect(bajoMinimoMed(MEDS[3])).toBe(false);
  });
  it('la próxima caducidad es la más cercana con existencias y fecha', () => {
    expect(proximaCaducidad(MEDS[0])).toBe('2026-12-01');
    expect(proximaCaducidad(MEDS[1])).toBe('2026-12-20');
    expect(proximaCaducidad(MEDS[2])).toBeNull();
    expect(proximaCaducidad(MEDS[3])).toBeNull();
  });
});

describe('paramsHistorial', () => {
  it('mapea los filtros de la URL a los de la API', () => {
    expect(paramsHistorial({ ubicacion: '3', tipo: 'descartes', buscar: 'adre', desde: '2026-12-01', hasta: '2026-12-31' }))
      .toEqual({ ubicacion_id: '3', tipo: 'descartes', medicamento: 'adre', desde: '2026-12-01', hasta: '2026-12-31' });
  });
  it('un tipo que no es de esta vista (el del stock) se ignora', () => {
    expect(paramsHistorial({ tipo: 'producto' }).tipo).toBe('');
    expect(paramsHistorial().tipo).toBe('');
  });
});
