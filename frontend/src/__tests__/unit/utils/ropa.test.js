import { describe, it, expect } from 'vitest';
import {
  filtrarPrendas, tallasConStock, filtroHistorialRopa, paramsHistorialRopa, payloadRecuento,
  validarEntrega, validarDevolucion, destinoRopa, etiquetaEmpleado, textoEntregado, devueltoTotal,
  TALLAS_ROPA, TIPO_MOV_ROPA_LABELS,
} from '../../../utils/ropa.js';

const stock = (o = {}) => ({ XS: 0, S: 0, M: 0, L: 0, XL: 0, XXL: 0, '3XL': 0, '4XL': 0, ...o });
const PRENDA = { id: 3, nombre: 'Polo', activo: true, stock: stock({ M: 4, XL: 1 }), total: 5 };

describe('utils/ropa', () => {
  it('reexporta las tallas y los textos', () => {
    expect(TALLAS_ROPA).toHaveLength(8);
    expect(TIPO_MOV_ROPA_LABELS.ajuste).toBe('Recuento');
  });

  it('filtrarPrendas: las retiradas con stock salen siempre, sin stock solo si se piden', () => {
    const prendas = [
      PRENDA,
      { id: 4, activo: false, total: 2 },
      { id: 5, activo: false, total: 0 },
    ];
    expect(filtrarPrendas(prendas).map(p => p.id)).toEqual([3, 4]);
    expect(filtrarPrendas(prendas, { retiradas: true }).map(p => p.id)).toEqual([3, 4, 5]);
  });

  it('tallasConStock sigue el orden de las tallas', () => {
    expect(tallasConStock(PRENDA)).toEqual([{ talla: 'M', stock: 4 }, { talla: 'XL', stock: 1 }]);
    expect(tallasConStock(undefined)).toEqual([]);
  });

  it('filtroHistorialRopa descarta tipos inventados y empleado sin entrega ni devolución', () => {
    expect(filtroHistorialRopa({ tipo: 'x', empleado: '3' })).toMatchObject({ tipo: '', empleado: '' });
    expect(filtroHistorialRopa({ tipo: 'entrada', empleado: '3' }).empleado).toBe('');
    expect(filtroHistorialRopa({ tipo: 'entrega', empleado: '3' })).toMatchObject({ tipo: 'entrega', empleado: '3' });
    expect(filtroHistorialRopa({ tipo: 'devolucion', empleado: 'otros' }).empleado).toBe('otros');
    expect(filtroHistorialRopa({ tipo: 'entrega', empleado: 'abc' }).empleado).toBe('');
    expect(filtroHistorialRopa()).toMatchObject({ tipo: '', empleado: '' });
  });

  it('paramsHistorialRopa quita los vacíos', () => {
    expect(paramsHistorialRopa({ tipo: '', empleado: '' }, 1, 50)).toEqual({ page: 1, limit: 50 });
    expect(paramsHistorialRopa({ tipo: 'entrega', empleado: '3' }, 2, 50)).toEqual({ tipo: 'entrega', empleado: '3', page: 2, limit: 50 });
  });

  it('payloadRecuento: casilla en blanco = no contada, y los errores', () => {
    expect(payloadRecuento({ XS: '', M: '3', XL: '0' })).toEqual({ tallas: { M: 3, XL: 0 } });
    expect(payloadRecuento({ M: '', L: ' ' }).error).toBe('No has contado ninguna talla');
    expect(payloadRecuento(undefined).error).toBe('No has contado ninguna talla');
    expect(payloadRecuento({ M: '-1' }).error).toBe('En la talla M pon un número entero, 0 o más');
    expect(payloadRecuento({ L: '2,5' }).error).toBe('En la talla L pon un número entero, 0 o más');
  });

  describe('validarEntrega', () => {
    const base = { prenda: 3, talla: 'M', cantidad: '2', modo: 'empleado', empleadoId: '7', destino: 'sobra' };
    it('empleado: manda solo empleado_id', () => {
      expect(validarEntrega(base, PRENDA).datos).toMatchObject({ tipo: 'entrega', prenda_id: 3, talla: 'M', cantidad: 2, empleado_id: 7 });
      expect(validarEntrega(base, PRENDA).datos).not.toHaveProperty('destino');
    });
    it('otro: manda solo destino, sin el empleado que hubiera elegido', () => {
      const r = validarEntrega({ ...base, modo: 'otro', destino: ' Evento X ' }, PRENDA);
      expect(r.datos.destino).toBe('Evento X');
      expect(r.datos).not.toHaveProperty('empleado_id');
    });
    it('el modo por defecto es empleado', () => {
      expect(validarEntrega({ prenda: 3, talla: 'M', cantidad: 1, empleadoId: 7 }, PRENDA).datos.empleado_id).toBe(7);
    });
    it('errores', () => {
      expect(validarEntrega({ ...base, talla: '' }, PRENDA).error).toBe('Elige la talla');
      expect(validarEntrega({ ...base, cantidad: '0' }, PRENDA).error).toMatch(/cuántas/);
      expect(validarEntrega({ ...base, cantidad: '9' }, PRENDA).error).toBe('De esa talla solo quedan 4');
      expect(validarEntrega({ ...base, talla: 'S', cantidad: '1' }, PRENDA).error).toBe('De esa talla no queda nada');
      expect(validarEntrega({ ...base, empleadoId: '' }, PRENDA).error).toBe('Elige un empleado');
      expect(validarEntrega({ ...base, modo: 'otro', destino: ' ' }, PRENDA).error).toBe('Di adónde va');
      expect(validarEntrega({ ...base, modo: 'otro', destino: 'x'.repeat(151) }, PRENDA).error).toMatch(/150/);
    });
  });

  describe('validarDevolucion', () => {
    it('no mira el stock y manda tipo devolucion', () => {
      const r = validarDevolucion({ prenda: 3, talla: 'S', cantidad: '50', modo: 'empleado', empleadoId: '7' });
      expect(r.datos).toMatchObject({ tipo: 'devolucion', talla: 'S', cantidad: 50, empleado_id: 7 });
    });
    it('con texto libre y sus errores', () => {
      expect(validarDevolucion({ prenda: 3, talla: 'M', cantidad: 1, modo: 'otro', destino: 'Evento X' }).datos.destino).toBe('Evento X');
      expect(validarDevolucion({ prenda: 3, talla: 'M', cantidad: 1, modo: 'otro', destino: '' }).error).toBe('Di quién lo devuelve');
      expect(validarDevolucion({ prenda: 3, talla: '', cantidad: 1 }).error).toBe('Elige la talla');
      expect(validarDevolucion({ prenda: 3, talla: 'M', cantidad: 'x' }).error).toMatch(/cuántas/);
    });
  });

  it('destinoRopa y etiquetaEmpleado', () => {
    expect(destinoRopa({ tipo: 'entrada' })).toBe('—');
    expect(destinoRopa({ tipo: 'entrega', empleado_id: 3, empleado: 'Ana' })).toBe('Ana');
    expect(destinoRopa({ tipo: 'entrega', empleado_id: 3, empleado: null })).toBe('Empleado #3');
    expect(destinoRopa({ tipo: 'devolucion', destino: 'Evento X' })).toBe('Evento X');
    expect(destinoRopa({ tipo: 'entrega' })).toBe('—');
    expect(etiquetaEmpleado({ nombre: 'Ana', activo: true })).toBe('Ana');
    expect(etiquetaEmpleado({ nombre: 'Luis', activo: false })).toBe('Luis (baja)');
  });

  it('textoEntregado agrupa por prenda con el neto y quita lo devuelto del todo', () => {
    const filas = [
      { prenda_id: 3, prenda: 'Polo', talla: 'M', entregado: 5, devuelto: 3, neto: 2 },
      { prenda_id: 3, prenda: 'Polo', talla: 'XL', entregado: 1, devuelto: 0, neto: 1 },
      { prenda_id: 4, prenda: 'Gorra', talla: 'L', entregado: 1, devuelto: 1, neto: 0 },
    ];
    expect(textoEntregado(filas)).toEqual([{ prenda: 'Polo', detalle: 'M × 2 · XL × 1', total: 3 }]);
    expect(devueltoTotal(filas)).toBe(4);
    expect(devueltoTotal([])).toBe(0);
  });
});
