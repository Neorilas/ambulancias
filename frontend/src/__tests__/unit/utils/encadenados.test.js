import { describe, it, expect } from 'vitest';
import {
  eventosDeLaCadena, eventoActual, eventoAbierto, eventosSinTerminar, textoFalta, textoTramo,
  puedeEncadenar, padreSinEvento, payloadEncadenado, equipoPrecargado, ambulanciasEncadenables,
  atrasoEncadenado, textoFechaFormulario,
} from '../../../utils/encadenados.js';

const raiz = (over = {}) => ({
  id: 1, trabajo_id: 10, tramo_de: null, estado: 'activa',
  fecha_inicio: '2026-10-15T06:00:00Z', fecha_fin: '2026-10-15T14:00:00Z',
  llegada_servicio_at: null, fin_servicio_at: null,
  trabajo: { identificador: 'TRB-1', nombre: 'Cobertura', tipo: 'cobertura_evento', ubicacion: 'Retiro',
             evento_inicio: '2026-10-15T07:00:00Z', evento_fin: '2026-10-15T10:00:00Z' },
  tramos: [], ...over,
});
const tramo = (over = {}) => ({
  id: 2, trabajo_id: 11, estado: 'programada', identificador: 'TRB-2', nombre: 'Traslado', tipo: 'traslado',
  ubicacion: 'Hospital', fecha_inicio: '2026-10-15T11:30:00Z', fecha_fin: '2026-10-15T12:30:00Z',
  evento_inicio: null, evento_fin: null, llegada_servicio_at: null, fin_servicio_at: null, ...over,
});

describe('eventosDeLaCadena', () => {
  it('sin cadena, vacío', () => {
    expect(eventosDeLaCadena(null)).toEqual([]);
    expect(eventosDeLaCadena(raiz())).toEqual([]);
  });

  it('en la raíz: su evento y el de cada tramo, por hora prevista', () => {
    const e = eventosDeLaCadena(raiz({ tramos: [tramo(), tramo({ id: 3, identificador: 'TRB-3', evento_inicio: '2026-10-15T10:30:00Z' })] }));
    expect(e.map(x => x.identificador)).toEqual(['TRB-1', 'TRB-3', 'TRB-2']);
    expect(e[0]).toMatchObject({ esRaiz: true, previsto_inicio: '2026-10-15T07:00:00Z', tipo: 'cobertura_evento' });
    expect(e[2]).toMatchObject({ esRaiz: false, previsto_inicio: '2026-10-15T11:30:00Z', ubicacion: 'Hospital' });
  });

  it('en un tramo: los mismos, desde asig.raiz; los cancelados no cuentan', () => {
    const asig = { id: 2, tramo_de: 1, estado: 'programada',
      raiz: { id: 1, trabajo_id: 10, trabajo_identificador: 'TRB-1', trabajo_nombre: 'Cobertura',
              fecha_inicio: '2026-10-15T06:00:00Z', fecha_fin: '2026-10-15T14:00:00Z', estado: 'activa' },
      tramos: [tramo(), tramo({ id: 4, estado: 'cancelada' })] };
    const e = eventosDeLaCadena(asig);
    expect(e.map(x => x.id)).toEqual([1, 2]);
    expect(e[0].previsto_fin).toBe('2026-10-15T14:00:00Z');
  });

  it('un tramo sin su raíz cargada solo da los tramos', () => {
    expect(eventosDeLaCadena({ id: 2, tramo_de: 1, tramos: [tramo()] }).map(x => x.id)).toEqual([2]);
  });
});

describe('eventoActual y eventoAbierto', () => {
  const eventos = (a, b) => eventosDeLaCadena(raiz({ ...a, tramos: [tramo(b)] }));
  it('el abierto manda; si no, el primero sin llegada; si todo está hecho, null', () => {
    expect(eventoActual(eventos({}, {})).identificador).toBe('TRB-1');
    expect(eventoActual(eventos({ llegada_servicio_at: 'x', fin_servicio_at: 'y' }, {})).identificador).toBe('TRB-2');
    expect(eventoActual(eventos({ llegada_servicio_at: 'x' }, {})).identificador).toBe('TRB-1');
    expect(eventoActual(eventos({ llegada_servicio_at: 'x', fin_servicio_at: 'y' },
      { llegada_servicio_at: 'x', fin_servicio_at: 'y' }))).toBeNull();
    expect(eventoActual(null)).toBeNull();
  });
  it('eventoAbierto deja fuera el indicado', () => {
    const ev = eventos({ llegada_servicio_at: 'x' }, {});
    expect(eventoAbierto(ev)?.id).toBe(1);
    expect(eventoAbierto(ev, 1)).toBeNull();
    expect(eventoAbierto(null)).toBeNull();
  });
});

describe('eventosSinTerminar', () => {
  it('lo que falta en la raíz y los tramos; vacío sin tramos, en un tramo o con todo hecho', () => {
    const asig = raiz({ llegada_servicio_at: 'x', fin_servicio_at: 'y',
      tramos: [tramo({ llegada_servicio_at: 'x' }), tramo({ id: 3, identificador: 'TRB-3', fecha_inicio: '2026-10-15T12:00:00Z' })] });
    expect(eventosSinTerminar(asig)).toEqual([
      { id: 2, trabajo: 'TRB-2', nombre: 'Traslado', falta: 'fin' },
      { id: 3, trabajo: 'TRB-3', nombre: 'Traslado', falta: 'inicio' },
    ]);
    expect(eventosSinTerminar(raiz())).toEqual([]);
    expect(eventosSinTerminar({ id: 2, tramo_de: 1 })).toEqual([]);
    expect(eventosSinTerminar(null)).toEqual([]);
    expect(eventosSinTerminar(raiz({ llegada_servicio_at: 'x', fin_servicio_at: 'y',
      tramos: [tramo({ llegada_servicio_at: 'x', fin_servicio_at: 'y' })] }))).toEqual([]);
  });

  it('textoFalta dice qué botón y de qué trabajo', () => {
    expect(textoFalta({ trabajo: 'TRB-2', nombre: 'Traslado', falta: 'inicio' }))
      .toBe('Falta «Inicio evento/servicio» de TRB-2 «Traslado»');
    expect(textoFalta({ trabajo: 'TRB-2', falta: 'fin' })).toBe('Falta «Fin evento/servicio» de TRB-2');
  });
});

describe('textoTramo', () => {
  it('tipo · identificador · hora · ubicación, con lo que haya', () => {
    const [, e] = eventosDeLaCadena(raiz({ tramos: [tramo()] }));
    expect(textoTramo(e)).toMatch(/^Traslado · TRB-2 · \d\d:\d\d · Hospital$/);
    expect(textoTramo({ tipo: 'raro', identificador: 'TRB-9' })).toBe('raro · TRB-9');
    expect(textoTramo(null)).toBe('');
  });
});

describe('puedeEncadenar y padreSinEvento', () => {
  it('con vehículo, sin jornadas y abierta', () => {
    expect(puedeEncadenar({ vehicle_id: 7, estado: 'programada' })).toBe(true);
    expect(puedeEncadenar({ vehicle_id: 7, estado: 'activa', jornadas: [] })).toBe(true);
    expect(puedeEncadenar({ vehicle_id: 7, estado: 'finalizada' })).toBe(false);
    expect(puedeEncadenar({ vehicle_id: 7, estado: 'activa', jornadas: [{}] })).toBe(false);
    expect(puedeEncadenar({ solo_personal: true, vehicle_id: null, estado: 'activa' })).toBe(false);
    expect(puedeEncadenar(null)).toBe(false);
  });
  it('padreSinEvento', () => {
    expect(padreSinEvento({})).toBe(true);
    expect(padreSinEvento({ evento_inicio: 'a', evento_fin: 'b' })).toBe(false);
  });
});

describe('payloadEncadenado', () => {
  const base = { nombre: 'T', asignaciones: [{ vehicle_id: 7 }] };
  const padre = [{ id: 1, vehicle_id: 7 }, { id: 2, vehicle_id: 8 }];
  it('con la misma ambulancia manda encadenar_a en su asignación y la vuelta a base', () => {
    const p = payloadEncadenado(base, { padreId: 10, ambulancias: padre, vuelta: '2026-10-15T15:00' });
    expect(p.trabajo_padre_id).toBe(10);
    expect(p.asignaciones[0]).toEqual({ vehicle_id: 7, encadenar_a: 1 });
    expect(p.encadenar_a).toBeUndefined();
    expect(p.vuelta_base).toMatch(/^2026-10-15T\d\d:00/);
  });
  it('con dos ambulancias, cada una a la suya; la que cambia de vehículo, sin encadenar_a', () => {
    const p = payloadEncadenado({ asignaciones: [{ vehicle_id: 8 }, { vehicle_id: 9 }, { vehicle_id: 7 }] },
      { padreId: 10, ambulancias: padre, vuelta: '2026-10-15T15:00' });
    expect(p.asignaciones.map(a => a.encadenar_a)).toEqual([2, undefined, 1]);
  });
  it('con otra ambulancia no manda vuelta', () => {
    const p = payloadEncadenado({ ...base, asignaciones: [{ vehicle_id: 9 }] },
      { padreId: 10, ambulancias: padre, vuelta: '2026-10-15T15:00' });
    expect(p.vuelta_base).toBeUndefined();
    expect(p.asignaciones[0].encadenar_a).toBeUndefined();
    expect(p.trabajo_padre_id).toBe(10);
  });
  it('sin vuelta tampoco', () => {
    expect(payloadEncadenado(base, { padreId: 1, ambulancias: padre, vuelta: '' }).vuelta_base).toBeUndefined();
  });
});

describe('equipoPrecargado y ambulanciasEncadenables', () => {
  const trabajo = {
    usuarios: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }, { user_id: 4 }],
    asignaciones: [
      { id: 1, vehicle_id: 7, estado: 'activa', responsables: [{ id: 1 }], personal: [{ id: 2 }] },
      { id: 2, vehicle_id: 8, estado: 'programada', responsables: [{ id: 3 }], personal: [] },
      { id: 3, vehicle_id: 9, estado: 'finalizada', responsables: [{ id: 5 }], personal: [] },
    ],
  };
  it('el equipo no lleva a nadie de ninguna ambulancia', () => {
    expect(equipoPrecargado(trabajo)).toEqual([4]);
  });
  it('solo las abiertas con vehículo', () => {
    expect(ambulanciasEncadenables(trabajo).map(a => a.id)).toEqual([1, 2]);
  });
});

describe('atrasoEncadenado', () => {
  const R = { nombre: 'UVI-1', finActual: '2026-10-15T23:15', finNuevo: '2026-10-15T23:45' };

  it('vuelta y padre que se quedan cortos', () => {
    expect(atrasoEncadenado({ raices: [R], fin: '2026-10-15T23:45', padreFin: '2026-10-15T23:00' })).toEqual({
      vueltas: [{ nombre: 'UVI-1', antes: '2026-10-15T23:15', despues: '2026-10-15T23:45' }],
      padre: { antes: '2026-10-15T23:00', despues: '2026-10-15T23:45' },
    });
  });

  it('nunca adelanta: con todo dentro, null', () => {
    expect(atrasoEncadenado({ raices: [{ ...R, finNuevo: '2026-10-15T23:00' }], fin: '2026-10-15T23:00',
      padreFin: '2026-10-15T23:30' })).toBeNull();
  });

  it('el padre se lleva a la vuelta actual aunque esta no se mueva', () => {
    expect(atrasoEncadenado({ raices: [{ ...R, finNuevo: '2026-10-15T23:00' }], fin: '2026-10-15T22:00',
      padreFin: '2026-10-15T22:30' })).toEqual({ vueltas: [], padre: { antes: '2026-10-15T22:30', despues: '2026-10-15T23:15' } });
  });

  it('sin raíces o sin sus datos, null; sin fin del padre, solo las vueltas', () => {
    expect(atrasoEncadenado({ raices: [], fin: 'x', padreFin: '' })).toBeNull();
    expect(atrasoEncadenado({ fin: 'x' })).toBeNull();
    expect(atrasoEncadenado({ raices: [{ ...R, finActual: '' }], fin: 'x', padreFin: '' })).toBeNull();
    expect(atrasoEncadenado({ raices: [R], fin: '2026-10-15T23:45', padreFin: '' }).padre).toBeNull();
  });
});

describe('textoFechaFormulario', () => {
  it('pasa a dd/MM HH:mm sin tocar la zona', () => {
    expect(textoFechaFormulario('2026-10-15T23:45')).toBe('15/10 23:45');
    expect(textoFechaFormulario('')).toBe('');
    expect(textoFechaFormulario(null)).toBe('');
    expect(textoFechaFormulario('raro')).toBe('raro');
  });
});
