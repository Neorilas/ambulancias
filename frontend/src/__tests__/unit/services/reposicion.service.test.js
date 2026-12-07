import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { reposicionService, EVENTO_REPOSICION } from '../../../services/reposicion.service';
import api from '../../../services/api';

vi.mock('../../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

describe('reposicion.service', () => {
  let eventos;
  const escuchar = (e) => eventos.push(e.detail.pendientes);

  beforeEach(() => {
    vi.resetAllMocks();
    eventos = [];
    window.addEventListener(EVENTO_REPOSICION, escuchar);
  });
  afterEach(() => window.removeEventListener(EVENTO_REPOSICION, escuchar));

  it('list y faltas piden «pendiente» por defecto', async () => {
    api.get.mockResolvedValue({ data: { data: [{ id: 1 }] } });
    expect(await reposicionService.list()).toEqual([{ id: 1 }]);
    expect(api.get).toHaveBeenLastCalledWith('/reposicion', { params: { estado: 'pendiente' } });
    await reposicionService.list('repuesto');
    expect(api.get).toHaveBeenLastCalledWith('/reposicion', { params: { estado: 'repuesto' } });
    await reposicionService.faltas();
    expect(api.get).toHaveBeenLastCalledWith('/reposicion/faltas', { params: { estado: 'pendiente' } });
    await reposicionService.faltas('repuesto');
    expect(api.get).toHaveBeenLastCalledWith('/reposicion/faltas', { params: { estado: 'repuesto' } });
  });

  it('pendientes devuelve el número', async () => {
    api.get.mockResolvedValue({ data: { data: { pendientes: 3 } } });
    expect(await reposicionService.pendientes()).toBe(3);
    expect(api.get).toHaveBeenCalledWith('/reposicion/pendientes');
  });

  it.each([
    ['marcarRepuesto', 'post', '/reposicion/7/repuesto'],
    ['marcarFaltaRepuesta', 'post', '/reposicion/faltas/7/repuesto'],
    ['deshacerFalta', 'delete', '/reposicion/faltas/7/repuesto'],
    ['deshacer', 'delete', '/reposicion/7/repuesto'],
    ['descartar', 'post', '/reposicion/7/descartado'],
    ['descartarFalta', 'post', '/reposicion/faltas/7/descartado'],
  ])('%s llama a su URL y avisa al menú con los pendientes', async (fn, metodo, url) => {
    api[metodo].mockResolvedValue({ data: { data: { pendientes: 5 } } });
    expect(await reposicionService[fn](7)).toEqual({ pendientes: 5 });
    expect(api[metodo]).toHaveBeenCalledWith(url);
    expect(eventos).toEqual([5]);
  });

  it('si la respuesta no trae pendientes numéricos, no avisa', async () => {
    api.post.mockResolvedValue({ data: { data: {} } });
    await reposicionService.marcarRepuesto(1);
    expect(eventos).toEqual([]);
  });
});
