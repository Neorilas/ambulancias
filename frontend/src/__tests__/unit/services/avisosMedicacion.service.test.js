import { describe, it, expect, vi, beforeEach } from 'vitest';
import { avisosMedicacionService, avisarMedicacion, EVENTO_MEDICACION } from '../../../services/avisosMedicacion.service';
import api from '../../../services/api';

vi.mock('../../../services/api', () => ({ default: { get: vi.fn() } }));

describe('avisosMedicacion.service', () => {
  beforeEach(() => vi.resetAllMocks());

  it('avisos pide al backend y devuelve data', async () => {
    api.get.mockResolvedValue({ data: { data: { caducados: 2, pendientes_reponer: 1 } } });
    expect(await avisosMedicacionService.avisos()).toEqual({ caducados: 2, pendientes_reponer: 1 });
    expect(api.get).toHaveBeenCalledWith('/almacen/medicacion/avisos');
  });

  it('avisarMedicacion lanza el evento que escucha el menú', () => {
    const f = vi.fn();
    window.addEventListener(EVENTO_MEDICACION, f);
    avisarMedicacion();
    window.removeEventListener(EVENTO_MEDICACION, f);
    expect(f).toHaveBeenCalledTimes(1);
    expect(EVENTO_MEDICACION).toBe('medicacion:avisos');
  });
});
