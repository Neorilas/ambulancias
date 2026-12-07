import { describe, it, expect } from 'vitest';
import {
  etiquetaQuienLleva, llevaConductor, unSoloConductor, miembrosIniciales,
} from '../../../utils/miembrosAsignacion.js';
import { conductoresDelTrabajo, formularioInicial, validarTrabajo, ambulanciaVacia } from '../../../utils/trabajos.js';

describe('conductor de la ambulancia', () => {
  it('etiquetaQuienLleva: trabajo, libre y solo personal', () => {
    expect(etiquetaQuienLleva({ trabajo_id: 4 }, 1)).toBe('Conductor');
    expect(etiquetaQuienLleva({ trabajo_id: 4 }, 2)).toBe('Conductores');
    expect(etiquetaQuienLleva({ trabajo_id: null }, 1)).toBe('Responsable');
    expect(etiquetaQuienLleva({ trabajo_id: null }, 2)).toBe('Responsables');
    expect(etiquetaQuienLleva({ trabajo_id: 4, solo_personal: 1 }, 1)).toBe('Responsable');
    expect(etiquetaQuienLleva({}, 1, { enTrabajo: true })).toBe('Conductor');
    expect(llevaConductor({ trabajo_id: 4, solo_personal: 0 })).toBe(true);
  });

  it('unSoloConductor deja el primero y pasa el resto al equipo sin repetir', () => {
    expect(unSoloConductor({ responsables: [2, 3, 4], personal: [4, 5] }))
      .toEqual({ responsables: [2], personal: [3, 4, 5] });
    expect(unSoloConductor({ responsables: [''], personal: [] })).toEqual({ responsables: [''], personal: [] });
  });

  it('miembrosIniciales con unConductor', () => {
    const asig = { responsables: [{ id: 2 }, { id: 3 }], personal: [{ id: 5 }] };
    expect(miembrosIniciales(asig)).toEqual({ responsables: [2, 3], personal: [5] });
    expect(miembrosIniciales(asig, { unConductor: true })).toEqual({ responsables: [2], personal: [3, 5] });
  });

  const trabajo = {
    usuarios: [{ user_id: 21 }, { user_id: 30 }],
    asignaciones: [
      { estado: 'programada', responsables: [{ id: 21, nombre: 'Luis' }] },
      { estado: 'cancelada', responsables: [{ id: 22 }] },
      { estado: 'programada', solo_personal: 1, responsables: [{ id: 23 }] },
      { estado: 'activa', responsables: [{ id: 21, nombre: 'Luis' }] },
    ],
  };

  it('conductoresDelTrabajo excluye canceladas y solo personal, sin repetir', () => {
    expect(conductoresDelTrabajo(trabajo).map(c => c.id)).toEqual([21]);
  });

  it('formularioInicial saca a los conductores del equipo editable', () => {
    expect(formularioInicial(trabajo).usuarios).toEqual([30]);
  });

  it('validarTrabajo: dos conductores o ninguno → error', () => {
    const base = formularioInicial(null);
    const form = (responsables) => ({
      ...base, nombre: 'X', fecha_inicio: '2026-11-01T08:00', fecha_fin: '2026-11-01T20:00',
      coordinadores: ['50'], asignaciones: [{ ...ambulanciaVacia(), vehicle_id: '7', responsables }],
    });
    expect(validarTrabajo(form([20, 21]), { alta: true }).asignaciones).toMatch(/su conductor/);
    expect(validarTrabajo(form(['']), { alta: true }).asignaciones).toMatch(/su conductor/);
    expect(validarTrabajo(form([20]), { alta: true }).asignaciones).toBeUndefined();
  });
});
