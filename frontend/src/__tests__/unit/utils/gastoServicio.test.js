import { describe, it, expect } from 'vitest';
import {
  textoCaducidad, fechaCaducidad, totalMedicacion, textoGasto, separarLotes, quedanConCola, avisoCaducidad,
  lineasElegidas, tandaValida, horaTanda, diaYHora, totalPorMedicamento, textosJuntos, cuerpoGastoCierre, SIN_GASTO,
} from '../../../utils/gastoServicio.js';

const ADRE = { lote_id: 1, medicamento_id: 2, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', caducidad: '2027-03-31', quedan: 5, es_suero: false };
const SUERO = { lote_id: 3, medicamento_id: 4, nombre: 'SUERO FISIOLOGICO', tipo_dosis: 'botes', caducidad: null, quedan: 2, es_suero: true };

describe('gastoServicio (front)', () => {
  it('caducidades: corta como el envase, y «sin fecha»', () => {
    expect(textoCaducidad('2027-03-31')).toBe('cad. 03/2027');
    expect(textoCaducidad(null)).toBe('sin fecha');
    expect(fechaCaducidad('2027-03-31')).toBe('03/2027');
    expect(fechaCaducidad(null)).toBe('Sin fecha');
  });

  it('texto del cierre: textos uno tras otro y la medicación sumada por lote, sin lo quitado', () => {
    const tandas = [
      { material: 'gasas', medicacion: [{ ...ADRE, cantidad: 1 }, { ...SUERO, cantidad: 1, quitada_at: 'x' }] },
      { material: '  ', medicacion: [{ ...ADRE, cantidad: 2 }, { ...SUERO, cantidad: 1 }] },
    ];
    expect(textoGasto(tandas)).toBe('gasas\nMedicación:\n3 × ADRENALINA (cad. 03/2027)\n1 × SUERO FISIOLOGICO (sin fecha)');
    expect(textoGasto([])).toBe('');
    expect(textoGasto(undefined)).toBe('');
    expect(totalMedicacion(undefined)).toEqual([]);
    expect(textosJuntos([{ material: 'a' }, { material: '' }, { material: ' b ' }])).toBe('a · b');
  });

  it('separa medicación y sueros, y descuenta lo que espera en la cola (no lo rechazado)', () => {
    expect(separarLotes([ADRE, SUERO])).toEqual({ medicacion: [ADRE], sueros: [SUERO] });
    expect(separarLotes(undefined)).toEqual({ medicacion: [], sueros: [] });
    const r = quedanConCola([ADRE, SUERO], [
      { estado: 'pendiente', medicacion: [{ lote_id: 1, cantidad: 2 }] },
      { estado: 'rechazada', medicacion: [{ lote_id: 1, cantidad: 3 }] },
      { estado: 'pendiente', medicacion: [{ lote_id: 3, cantidad: 5 }] },
      { estado: 'pendiente' },
    ]);
    expect(r.map(l => l.quedan)).toEqual([3, 0]);
    expect(quedanConCola(undefined, undefined)).toEqual([]);
  });

  it('aviso de caducidad: comprobar la fecha, o avisar si el lote no la tiene', () => {
    expect(avisoCaducidad(ADRE)).toMatch(/es 03\/2027/);
    expect(avisoCaducidad(SUERO)).toMatch(/no tiene caducidad apuntada: avisa a la oficina/);
  });

  it('las líneas elegidas, en el orden de la lista y sin las de 0', () => {
    expect(lineasElegidas({ 3: 1, 1: 0 }, [ADRE, SUERO])).toEqual([
      { lote_id: 3, medicamento_id: 4, nombre: 'SUERO FISIOLOGICO', tipo_dosis: 'botes', es_suero: true, caducidad: null, cantidad: 1 },
    ]);
    expect(lineasElegidas(undefined, undefined)).toEqual([]);
    expect(tandaValida(' ', [])).toBe(false);
    expect(tandaValida('x', [])).toBe(true);
    expect(tandaValida('', [{}])).toBe(true);
    expect(tandaValida(null, null)).toBe(false);
  });

  it('horas en España', () => {
    expect(horaTanda('2026-12-19T09:15:00Z')).toBe('10:15');
    expect(horaTanda(null)).toBe('');
    expect(horaTanda('nada')).toBe('');
    expect(diaYHora('2026-12-19T17:22:00Z')).toBe('19/12 a las 18:22');
    expect(diaYHora(null)).toBe('');
    expect(diaYHora('nada')).toBe('');
  });

  it('total del trabajo: por medicamento, de todas las ambulancias', () => {
    const g1 = { tandas: [{ medicacion: [{ ...ADRE, cantidad: 1 }] }] };
    const g2 = { tandas: [{ medicacion: [{ ...ADRE, lote_id: 9, cantidad: 2 }, { ...SUERO, cantidad: 3 }] }] };
    expect(totalPorMedicamento([g1, g2, null])).toEqual([
      { nombre: 'ADRENALINA', tipo_dosis: 'inyectable', es_suero: false, cantidad: 3 },
      { nombre: 'SUERO FISIOLOGICO', tipo_dosis: 'botes', es_suero: true, cantidad: 3 },
    ]);
    expect(totalPorMedicamento(undefined)).toEqual([]);
  });

  it('lo que va a /finalizar', () => {
    expect(cuerpoGastoCierre({ hayTandas: true, revisado: true })).toEqual({ gasto_revisado: true });
    expect(cuerpoGastoCierre({ hayTandas: false, sinGasto: true })).toEqual({ gasto_revisado: false, material_usado: SIN_GASTO });
    expect(cuerpoGastoCierre({ hayTandas: false, sinGasto: false })).toEqual({ gasto_revisado: false, material_usado: '' });
  });
});
