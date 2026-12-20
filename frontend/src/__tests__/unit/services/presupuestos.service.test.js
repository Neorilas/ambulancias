import { describe, it, expect, vi, beforeEach } from 'vitest';
import { presupuestosService as s } from '../../../services/presupuestos.service.js';
import api from '../../../services/api.js';

vi.mock('../../../services/api.js', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const ok = (data) => ({ data: { data } });
const ko = (status, message) => Object.assign(new Error('x'), { response: { status, data: { message } } });

describe('presupuestos.service', () => {
  beforeEach(() => vi.clearAllMocks());

  it('list manda solo los filtros con valor', async () => {
    api.get.mockResolvedValueOnce(ok({ data: [], total: 0 }));
    await s.list({ q: '', estado: 'borrador', anio: null, page: 2 });
    expect(api.get).toHaveBeenCalledWith('/presupuestos', { params: { estado: 'borrador', page: 2 } });
  });

  it('get, create, update, estado, duplicar y remove', async () => {
    api.get.mockResolvedValueOnce(ok({ id: 1 }));
    expect(await s.get(1)).toEqual({ id: 1 });
    expect(api.get).toHaveBeenCalledWith('/presupuestos/1');
    api.post.mockResolvedValue(ok({ id: 2 }));
    api.put.mockResolvedValue(ok({ id: 1 }));
    api.delete.mockResolvedValue({ data: { success: true } });
    await s.create({ a: 1 });
    expect(api.post).toHaveBeenCalledWith('/presupuestos', { a: 1 });
    await s.update(1, { a: 2 });
    expect(api.put).toHaveBeenCalledWith('/presupuestos/1', { a: 2 });
    await s.estado(1, 'enviado');
    expect(api.post).toHaveBeenCalledWith('/presupuestos/1/estado', { estado: 'enviado' });
    await s.duplicar(1);
    expect(api.post).toHaveBeenCalledWith('/presupuestos/1/duplicar');
    await s.remove(1);
    expect(api.delete).toHaveBeenCalledWith('/presupuestos/1');
  });

  it('ajustes y numeración', async () => {
    api.get.mockResolvedValue(ok([]));
    api.put.mockResolvedValue(ok({}));
    await s.ajustes();
    expect(api.get).toHaveBeenCalledWith('/presupuestos/ajustes');
    await s.guardarAjustes({ empresa_cif: 'B1' });
    expect(api.put).toHaveBeenCalledWith('/presupuestos/ajustes', { empresa_cif: 'B1' });
    await s.contadores();
    expect(api.get).toHaveBeenCalledWith('/presupuestos/contadores');
    await s.fijarContador(2026, 310);
    expect(api.put).toHaveBeenCalledWith('/presupuestos/contadores/2026', { ultimo: 310 });
  });

  it('clientes', async () => {
    api.get.mockResolvedValue(ok({ data: [] }));
    api.put.mockResolvedValue(ok({}));
    await s.clientes({ q: 'x', limit: 10 });
    expect(api.get).toHaveBeenCalledWith('/presupuestos/clientes', { params: { q: 'x', limit: 10 } });
    await s.cliente(3);
    expect(api.get).toHaveBeenCalledWith('/presupuestos/clientes/3');
    await s.guardarCliente(3, { razon_social: 'A' });
    expect(api.put).toHaveBeenCalledWith('/presupuestos/clientes/3', { razon_social: 'A' });
  });

  it('clientePorDocumento: la ficha, null si no hay, error si falla otra cosa', async () => {
    api.get.mockResolvedValueOnce(ok({ id: 4 }));
    expect(await s.clientePorDocumento('B 1/2')).toEqual({ id: 4 });
    expect(api.get).toHaveBeenCalledWith('/presupuestos/clientes/documento/B%201%2F2');
    api.get.mockRejectedValueOnce(ko(404, 'no'));
    expect(await s.clientePorDocumento('B1')).toBeNull();
    api.get.mockRejectedValueOnce(ko(500, 'Roto'));
    await expect(s.clientePorDocumento('B1')).rejects.toMatchObject({ message: 'Roto', status: 500 });
  });

  it('los errores llevan el mensaje del backend o el de por defecto', async () => {
    api.get.mockRejectedValueOnce(ko(409, 'Número ya usado'));
    await expect(s.get(1)).rejects.toMatchObject({ message: 'Número ya usado', status: 409 });
    api.get.mockRejectedValueOnce(new Error('red'));
    await expect(s.get(1)).rejects.toMatchObject({ message: 'No se pudo cargar el presupuesto' });
  });
});
