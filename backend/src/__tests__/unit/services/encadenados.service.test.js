'use strict';

jest.mock('../../../config/database', () => ({ query: jest.fn() }));
const { query } = require('../../../config/database');
const enc = require('../../../services/encadenados.service');

describe('encadenados.service', () => {
  beforeEach(() => query.mockReset());

  it('raizDe: la propia si no es un tramo, y la raíz si lo es', () => {
    expect(enc.raizDe({ id: 5, tramo_de: null })).toBe(5);
    expect(enc.raizDe({ id: 9, tramo_de: 5 })).toBe(5);
    expect(enc.esTramo({ id: 9, tramo_de: 5 })).toBe(true);
    expect(enc.esTramo({ id: 5 })).toBe(false);
  });

  it('SQL_NO_TRAMO filtra las filas que no son tramo', () => {
    expect(enc.SQL_NO_TRAMO).toBe('al.tramo_de IS NULL');
  });

  describe('motivoNoEncadena', () => {
    it('null con una raíz programada o activa de una ambulancia', () => {
      expect(enc.motivoNoEncadena({ estado: 'programada', jornadas: [] })).toBeNull();
      expect(enc.motivoNoEncadena({ estado: 'activa' })).toBeNull();
    });
    it('rechaza solo personal, jornadas, finalizada, cancelada y raíz inexistente', () => {
      expect(enc.motivoNoEncadena({ estado: 'activa', solo_personal: true })).toMatch(/solo personal/);
      expect(enc.motivoNoEncadena({ estado: 'activa', jornadas: [{}] })).toMatch(/horario por días/);
      expect(enc.motivoNoEncadena({ estado: 'finalizada' })).toMatch(/ya ha vuelto/);
      expect(enc.motivoNoEncadena({ estado: 'cancelada' })).toMatch(/cancelada/);
      expect(enc.motivoNoEncadena(null)).toMatch(/no existe/);
    });
  });

  describe('eventoAbiertoEnCadena', () => {
    const raiz = { id: 1, llegada_servicio_at: 'x', fin_servicio_at: 'y' };
    it('null si todo está cerrado o sin empezar', () => {
      expect(enc.eventoAbiertoEnCadena(raiz, [{ id: 2 }, { id: 3, llegada_servicio_at: 'a', fin_servicio_at: 'b' }])).toBeNull();
      expect(enc.eventoAbiertoEnCadena(raiz)).toBeNull();
    });
    it('devuelve la fila con llegada y sin fin, y deja fuera la excluida', () => {
      const tramo = { id: 2, llegada_servicio_at: 'a', fin_servicio_at: null };
      expect(enc.eventoAbiertoEnCadena(raiz, [tramo])).toBe(tramo);
      expect(enc.eventoAbiertoEnCadena(raiz, [tramo], 2)).toBeNull();
      const raizAbierta = { id: 1, llegada_servicio_at: 'x', fin_servicio_at: null };
      expect(enc.eventoAbiertoEnCadena(raizAbierta, [])).toBe(raizAbierta);
    });
  });

  describe('eventosIncompletos', () => {
    it('lista qué falta en cada fila y se salta canceladas y completas', () => {
      const r = enc.eventosIncompletos([
        { identificador: 'TRB-1', nombre: 'A', llegada_servicio_at: 'a', fin_servicio_at: 'b' },
        { identificador: 'TRB-2', nombre: 'B', llegada_servicio_at: null },
        { trabajo_identificador: 'TRB-3', trabajo_nombre: 'C', llegada_servicio_at: 'a', fin_servicio_at: null },
        { identificador: 'TRB-4', estado: 'cancelada' },
      ]);
      expect(r).toEqual([
        { trabajo: 'TRB-2', nombre: 'B', falta: 'inicio' },
        { trabajo: 'TRB-3', nombre: 'C', falta: 'fin' },
      ]);
      expect(enc.eventosIncompletos(null)).toEqual([]);
    });
  });

  it('nombreTrabajo compone «TRB «nombre»» con lo que haya', () => {
    expect(enc.nombreTrabajo({ identificador: 'TRB-1', nombre: 'X' })).toBe('TRB-1 «X»');
    expect(enc.nombreTrabajo({ trabajo_identificador: 'TRB-1' })).toBe('TRB-1');
    expect(enc.nombreTrabajo({ id: 7 })).toBe('asignación #7');
  });

  it('tramosDe consulta los tramos vivos por hora prevista', async () => {
    query.mockResolvedValueOnce([[{ id: 2 }]]);
    expect(await enc.tramosDe(1)).toEqual([{ id: 2 }]);
    expect(query.mock.calls[0][0]).toMatch(/tramo_de = \?[\s\S]*estado <> 'cancelada'[\s\S]*ORDER BY al.fecha_inicio, al.id/);
    expect(query.mock.calls[0][1]).toEqual([1]);
    const ejecutar = jest.fn().mockResolvedValue([null]);
    expect(await enc.tramosDe(1, ejecutar)).toEqual([]);
  });
});
