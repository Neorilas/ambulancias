import { describe, it, expect } from 'vitest';
import { pasosAsignacion, estadoVisible, PASOS_ASIGNACION, faltaSoloCarroceria } from '../../../utils/pasosAsignacion.js';

describe('faltaSoloCarroceria', () => {
  it('solo cuando lo que falta son caras exteriores', () => {
    expect(faltaSoloCarroceria({ faltantes: ['frontal', 'lateral_izquierdo', 'trasera', 'lateral_derecho'] })).toBe(true);
    expect(faltaSoloCarroceria({ faltantes: ['trasera'] })).toBe(true);
    expect(faltaSoloCarroceria({ faltantes: ['frontal', 'cuentakilometros'] })).toBe(false);
    expect(faltaSoloCarroceria({ faltantes: [] })).toBe(false);
    expect(faltaSoloCarroceria({ completo: false })).toBe(false);
    expect(faltaSoloCarroceria(undefined)).toBe(false);
  });
});

const situaciones = (asig) => pasosAsignacion(asig).map(p => p.situacion);
const fotos = (completo) => ({ inicio: { completo } });

describe('utils/pasosAsignacion', () => {
  it('los pasos llevan el nombre de los botones, y los del evento son opcionales', () => {
    expect(PASOS_ASIGNACION.map(p => p.titulo)).toEqual([
      'Inicio de la asignación', 'Inicio evento/servicio', 'Fin evento/servicio', 'Finalizar asignación',
    ]);
    expect(PASOS_ASIGNACION.filter(p => p.opcional).map(p => p.clave)).toEqual(['llegada', 'fin_evento']);
  });

  describe('pasosAsignacion', () => {
    it('sin asignación o cancelada no hay pasos', () => {
      expect(pasosAsignacion(null)).toBeNull();
      expect(pasosAsignacion({ estado: 'cancelada' })).toBeNull();
    });

    it('programada o activa sin iniciar: toca el inicio', () => {
      expect(situaciones({ estado: 'programada' })).toEqual(['actual', 'pendiente', 'pendiente', 'pendiente']);
      expect(situaciones({ estado: 'activa', progreso: fotos(false) }))
        .toEqual(['actual', 'pendiente', 'pendiente', 'pendiente']);
    });

    it('iniciada con fotos a medias: sigue en el inicio, con el aviso', () => {
      const pasos = pasosAsignacion({ estado: 'activa', inicio_real_at: '2026-10-12T08:00:00Z', progreso: fotos(false) });
      expect(pasos[0]).toMatchObject({ situacion: 'actual', aviso: 'Faltan fotos', hora: null });
      expect(pasos[1].situacion).toBe('pendiente');
    });

    it('v50: sin la revisión de material el inicio no está hecho y el aviso lo dice', () => {
      const asig = {
        estado: 'activa', inicio_real_at: '2026-10-12T08:00:00Z', progreso: fotos(true),
        revision_material: { exigida: true, inicio_pendiente: true },
      };
      expect(pasosAsignacion(asig)[0]).toMatchObject({ situacion: 'actual', aviso: 'Falta la revisión de material' });
      const hecha = { ...asig, revision_material: { exigida: true, inicio_pendiente: false } };
      expect(pasosAsignacion(hecha)[0].situacion).toBe('hecho');
    });

    it('la revisión de material va tras la mecánica: si falta alguna de esas fotos, el aviso son las fotos', () => {
      const asig = { estado: 'activa', inicio_real_at: '2026-12-12T08:00:00Z', revision_material: { inicio_pendiente: true } };
      const con = (faltantes) => pasosAsignacion({ ...asig, progreso: { inicio: { completo: false, faltantes } } })[0].aviso;
      expect(con(['nivel_aceite', 'frontal'])).toBe('Faltan fotos');
      expect(con(['frontal', 'trasera'])).toBe('Falta la revisión de material');
    });

    it('sin el aviso cuando ni siquiera se pulsó el inicio', () => {
      expect(pasosAsignacion({ estado: 'activa', progreso: fotos(false) })[0].aviso).toBeUndefined();
    });

    it('vale también con el `progreso_fotos` de la ficha de un trabajo', () => {
      const asig = { estado: 'activa', inicio_real_at: '2026-10-12T08:00:00Z', progreso_fotos: fotos(false) };
      expect(pasosAsignacion(asig)[0].aviso).toBe('Faltan fotos');
    });

    it('con la mecánica guardada y la carrocería pendiente, el aviso lo dice', () => {
      const progreso = { inicio: { completo: false, faltantes: ['frontal', 'trasera'] } };
      const asig = { estado: 'activa', inicio_real_at: '2026-10-12T08:00:00Z', progreso };
      expect(pasosAsignacion(asig)[0].aviso).toBe('Faltan fotos de la carrocería');
    });

    it('sin datos de fotos no se le pone pega al inicio', () => {
      expect(situaciones({ estado: 'activa', inicio_real_at: '2026-10-12T08:00:00Z' }))
        .toEqual(['hecho', 'actual', 'pendiente', 'pendiente']);
    });

    it('avanza paso a paso y cada hecho lleva su hora', () => {
      const asig = {
        estado: 'activa', progreso: fotos(true),
        inicio_real_at: '2026-10-12T08:00:00Z', llegada_servicio_at: '2026-10-12T08:40:00Z',
      };
      expect(situaciones(asig)).toEqual(['hecho', 'hecho', 'actual', 'pendiente']);
      expect(pasosAsignacion(asig).map(p => p.hora)).toEqual([
        '2026-10-12T08:00:00Z', '2026-10-12T08:40:00Z', null, null,
      ]);
      expect(situaciones({ ...asig, fin_servicio_at: '2026-10-12T12:00:00Z' }))
        .toEqual(['hecho', 'hecho', 'hecho', 'actual']);
    });

    it('cerrada sin pulsar el evento: «no consta», no pendiente (son opcionales)', () => {
      const asig = {
        estado: 'finalizada', inicio_real_at: '2026-10-12T08:00:00Z', finalizado_at: '2026-10-12T14:00:00Z',
      };
      expect(situaciones(asig)).toEqual(['hecho', 'no_consta', 'no_consta', 'hecho']);
      expect(pasosAsignacion(asig)[3].hora).toBe('2026-10-12T14:00:00Z');
    });

    it('cerrada antigua sin hora de inicio ni de cierre: hechos, sin hora', () => {
      const pasos = pasosAsignacion({ estado: 'finalizada' });
      expect(pasos[0]).toMatchObject({ situacion: 'hecho', hora: null });
      expect(pasos[3]).toMatchObject({ situacion: 'hecho', hora: null });
    });
  });

  describe('con jornadas por día (v39)', () => {
    const AHORA = new Date('2026-10-21T12:00:00Z');
    const J = (id, dia, over = {}) => ({ id, inicio: `${dia}T08:00:00Z`, fin: `${dia}T18:00:00Z`,
      inicio_real_at: null, fin_real_at: null, ...over });
    const hecha = (id, dia) => J(id, dia, { inicio_real_at: `${dia}T08:00:00Z`, fin_real_at: `${dia}T18:00:00Z` });
    const base = { estado: 'activa', inicio_real_at: '2026-10-20T06:00:00Z', progreso: fotos(true) };

    it('tres pasos: los del evento se cambian por «Jornadas», con cuántas van', () => {
      const pasos = pasosAsignacion({ ...base, jornadas: [hecha(1, '2026-10-20'), J(2, '2026-10-21'), J(3, '2026-10-22')] }, AHORA);
      expect(pasos.map(p => p.clave)).toEqual(['inicio', 'jornadas', 'cierre']);
      expect(pasos.map(p => p.situacion)).toEqual(['hecho', 'actual', 'pendiente']);
      expect(pasos[1].donde).toBe('1 de 3');
    });

    it('sin nada por fichar, las jornadas están hechas y toca finalizar', () => {
      const pasos = pasosAsignacion({ ...base, jornadas: [hecha(1, '2026-10-20'), hecha(2, '2026-10-21')] }, AHORA);
      expect(pasos.map(p => p.situacion)).toEqual(['hecho', 'hecho', 'actual']);
      expect(pasos[1].donde).toBe('2 de 2');
    });

    it('cerrada sin ninguna jornada fichada: no consta', () => {
      const pasos = pasosAsignacion({ ...base, estado: 'finalizada', jornadas: [J(1, '2026-10-20')] }, AHORA);
      expect(pasos[1].situacion).toBe('no_consta');
    });

    it('la tarjeta de «Mis trabajos» (sin la lista) también vale', () => {
      const pasos = pasosAsignacion({ ...base, num_jornadas: 2, jornadas_hechas: 2 });
      expect(pasos.map(p => p.situacion)).toEqual(['hecho', 'hecho', 'actual']);
    });
  });

  describe('estadoVisible', () => {
    it('activa se parte en «Sin iniciar» y «En curso»', () => {
      expect(estadoVisible({ estado: 'activa' })).toEqual({ texto: 'Sin iniciar', clase: 'badge-red' });
      expect(estadoVisible({ estado: 'activa', inicio_real_at: '2026-10-12T08:00:00Z' }))
        .toEqual({ texto: 'En curso', clase: 'badge-blue' });
    });

    it('el resto, con su etiqueta y color de siempre', () => {
      expect(estadoVisible({ estado: 'programada' })).toEqual({ texto: 'Programada', clase: 'badge-yellow' });
      expect(estadoVisible({ estado: 'finalizada' })).toEqual({ texto: 'Finalizada', clase: 'badge-green' });
      expect(estadoVisible({ estado: 'cancelada' })).toEqual({ texto: 'Cancelada', clase: 'badge-gray' });
    });

    it('un estado desconocido o sin asignación no rompe', () => {
      expect(estadoVisible({ estado: 'rara' })).toEqual({ texto: 'rara', clase: 'badge-gray' });
      expect(estadoVisible(null)).toEqual({ texto: '', clase: 'badge-gray' });
    });
  });
});

describe('pasosAsignacion — trabajos encadenados (v61)', () => {
  const RAIZ = {
    id: 1, estado: 'activa', inicio_real_at: '2026-10-15T06:00:00Z', fecha_inicio: '2026-10-15T06:00:00Z',
    trabajo_identificador: 'TRB-0001', evento_inicio: '2026-10-15T07:00:00Z', evento_fin: '2026-10-15T09:00:00Z',
    progreso: { inicio: { completo: true } }, jornadas: [],
  };
  const tramo = (id, over = {}) => ({ id, estado: 'activa', identificador: `TRB-000${id}`, fecha_inicio: `2026-10-15T1${id}:00:00Z`, ...over });

  it('un tramo: inicio, fin del evento y cierre con la salida', () => {
    const asig = { id: 2, tramo_de: 1, estado: 'activa', raiz_identificador: 'TRB-0001', llegada_servicio_at: '2026-10-15T10:00:00Z' };
    const p = pasosAsignacion(asig);
    expect(p.map(x => x.situacion)).toEqual(['hecho', 'actual', 'pendiente']);
    expect(p[2].titulo).toBe('Cierre en TRB-0001');
  });

  it('un tramo cerrado marca como no consta lo que no se marcó', () => {
    const p = pasosAsignacion({ id: 2, tramo_de: 1, estado: 'finalizada', raiz: { trabajo_identificador: 'TRB-0009' }, finalizado_at: '2026-10-15T12:00:00Z' });
    expect(p.map(x => x.situacion)).toEqual(['no_consta', 'no_consta', 'hecho']);
    expect(p[2].titulo).toBe('Cierre en TRB-0009');
  });

  it('un tramo sin identificador de raíz usa su id', () => {
    expect(pasosAsignacion({ id: 2, tramo_de: 5, estado: 'activa' })[2].titulo).toBe('Cierre en #5');
  });

  it('una raíz con tramos: un paso por evento hasta tres', () => {
    const p = pasosAsignacion({ ...RAIZ, tramos: [tramo(1), tramo(2)] });
    expect(p.map(x => x.titulo)).toEqual(['Inicio de la asignación', 'Evento 1', 'Evento 2', 'Evento 3', 'Finalizar asignación']);
  });

  it('con más de tres, un solo paso «Eventos n de m»', () => {
    const tramos = [1, 2, 3].map(i => tramo(i, i === 1 ? { llegada_servicio_at: '2026-10-15T10:00:00Z', fin_servicio_at: '2026-10-15T11:00:00Z' } : {}));
    const p = pasosAsignacion({ ...RAIZ, tramos });
    expect(p.map(x => x.titulo)).toEqual(['Inicio de la asignación', 'Eventos', 'Finalizar asignación']);
    expect(p[1].donde).toBe('1 de 4');
    expect(p[1].situacion).toBe('actual');
  });

  it('cerrada: todos los eventos sin marcar quedan como no consta; el cierre, hecho', () => {
    const p = pasosAsignacion({ ...RAIZ, estado: 'finalizada', finalizado_at: '2026-10-15T13:00:00Z', tramos: [tramo(1)] });
    expect(p[p.length - 1].situacion).toBe('hecho');
    expect(p[2].situacion).toBe('no_consta');
  });

  it('al iniciar con tramos avisa de lo que falta', () => {
    const p = pasosAsignacion({ ...RAIZ, progreso: { inicio: { completo: false, faltantes: ['frontal'] } }, tramos: [tramo(1)] });
    expect(p[0].situacion).toBe('actual');
    expect(p[0].aviso).toBeTruthy();
  });
});
