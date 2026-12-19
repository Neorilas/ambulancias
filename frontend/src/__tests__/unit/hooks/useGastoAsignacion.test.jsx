import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: {
    gasto: vi.fn(), medicacionDisponible: vi.fn(), corregirTandaGasto: vi.fn(), quitarMedicacionGasto: vi.fn(),
  },
}));
vi.mock('../../../services/api.js', () => ({ default: { post: vi.fn() } }));

import api from '../../../services/api.js';
import { asignacionesService as S } from '../../../services/asignaciones.service.js';
import { setItem } from '../../../utils/sessionStorage.js';
import { encolar, pendientesDe, guardarMedicacion, enviarPendientes, _reiniciar } from '../../../utils/colaGasto.js';
import useGastoAsignacion, { MSG_SIN_CONEXION } from '../../../hooks/useGastoAsignacion.js';

const GASTO = { tandas: [{ id: 1 }], abierta: true, puede_apuntar: true };
const MED = { lotes: [{ lote_id: 3 }], motivo: null };
const sinRed = () => Object.assign(new Error('Network'), {});
const conStatus = (status) => Object.assign(new Error('x'), { response: { status, data: { message: 'No' } } });

describe('useGastoAsignacion', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    _reiniciar();
    setItem('user', JSON.stringify({ id: 9, nombre: 'Ana', apellidos: 'López' }));
    S.gasto.mockResolvedValue(GASTO);
    S.medicacionDisponible.mockResolvedValue(MED);
  });

  it('al abrir manda lo pendiente de la asignación y luego carga', async () => {
    encolar(9, { asignacion_id: 5, material: 'a' });
    api.post.mockResolvedValue({ data: {} });
    const { result } = renderHook(() => useGastoAsignacion(5, { conMedicacion: true }));
    await waitFor(() => expect(result.current.estado).toBe('ok'));
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(result.current.tandas).toEqual([{ id: 1 }]);
    await waitFor(() => expect(result.current.medicacion).toEqual({ ...MED, sinConexion: false }));
    expect(result.current.pendientes).toEqual([]);
  });

  it('inactivo no pide nada; error de carga', async () => {
    const { result, rerender } = renderHook(({ activo }) => useGastoAsignacion(5, { activo }), { initialProps: { activo: false } });
    expect(S.gasto).not.toHaveBeenCalled();
    expect(result.current.tandas).toEqual([]);
    S.gasto.mockRejectedValueOnce(sinRed());
    rerender({ activo: true });
    await waitFor(() => expect(result.current.estado).toBe('error'));
  });

  it('medicación sin red: la copia guardada, o sin_conexion; con error del servidor, error', async () => {
    guardarMedicacion(5, MED);
    S.medicacionDisponible.mockRejectedValueOnce(sinRed());
    const a = renderHook(() => useGastoAsignacion(5, { conMedicacion: true }));
    await waitFor(() => expect(a.result.current.medicacion?.sinConexion).toBe(true));
    expect(a.result.current.medicacion.lotes).toEqual(MED.lotes);

    S.medicacionDisponible.mockRejectedValueOnce(sinRed());
    const b = renderHook(() => useGastoAsignacion(6, { conMedicacion: true }));
    await waitFor(() => expect(b.result.current.medicacion).toEqual({ lotes: [], motivo: 'sin_conexion', sinConexion: true }));

    S.medicacionDisponible.mockRejectedValueOnce(conStatus(500));
    const c = renderHook(() => useGastoAsignacion(7, { conMedicacion: true }));
    await waitFor(() => expect(c.result.current.medicacion).toEqual({ lotes: [], motivo: 'error', sinConexion: false }));
  });

  it('guardar: con red recarga; sin red se queda en la cola con el nombre de quien la apuntó', async () => {
    const { result } = renderHook(() => useGastoAsignacion(5, { conMedicacion: true }));
    await waitFor(() => expect(result.current.estado).toBe('ok'));
    api.post.mockResolvedValueOnce({ data: {} });
    let r;
    await act(async () => { r = await result.current.guardarTanda({ material: 'gasas' }); });
    expect(r.enviadas).toBe(1);
    expect(S.gasto.mock.calls.length).toBeGreaterThanOrEqual(2);

    api.post.mockRejectedValueOnce(sinRed());
    await act(async () => { r = await result.current.guardarTanda({ material: 'vendas', momento: 'cierre' }); });
    expect(r.pendientes).toBe(1);
    expect(result.current.pendientes).toHaveLength(1);
    expect(pendientesDe(9, 5)[0]).toEqual(expect.objectContaining({ usuario: 'Ana López', momento: 'cierre' }));

    api.post.mockResolvedValueOnce({ data: {} });
    await act(async () => { r = await result.current.reintentar(); });
    expect(r.enviadas).toBe(1);
    expect(result.current.pendientes).toHaveLength(0);

    const e = encolar(9, { asignacion_id: 5, material: 'x' });
    act(() => result.current.descartar(e.cliente_id));
    expect(result.current.pendientes).toHaveLength(0);
  });

  it('si la cola se vacía sola en segundo plano, recarga lo del servidor', async () => {
    encolar(9, { asignacion_id: 5, material: 'a' });
    api.post.mockRejectedValueOnce(sinRed());
    const { result } = renderHook(() => useGastoAsignacion(5));
    await waitFor(() => expect(result.current.estado).toBe('ok'));
    expect(result.current.pendientes).toHaveLength(1);
    const antes = S.gasto.mock.calls.length;
    api.post.mockResolvedValueOnce({ data: {} });
    await act(async () => { await enviarPendientes(9); });
    expect(result.current.pendientes).toHaveLength(0);
    await waitFor(() => expect(S.gasto.mock.calls.length).toBe(antes + 1));
  });

  it('corregir y quitar necesitan red', async () => {
    const { result } = renderHook(() => useGastoAsignacion(5, { conMedicacion: true }));
    await waitFor(() => expect(result.current.estado).toBe('ok'));
    S.corregirTandaGasto.mockResolvedValueOnce({ tandas: [{ id: 2 }] });
    await act(() => result.current.corregirTexto(1, 'otro'));
    expect(result.current.tandas).toEqual([{ id: 2 }]);
    S.quitarMedicacionGasto.mockResolvedValueOnce({ tandas: [{ id: 3 }] });
    await act(() => result.current.quitarLinea(50));
    expect(result.current.tandas).toEqual([{ id: 3 }]);

    S.corregirTandaGasto.mockRejectedValueOnce(sinRed());
    await expect(result.current.corregirTexto(1, 'x')).rejects.toThrow(MSG_SIN_CONEXION);
    S.quitarMedicacionGasto.mockRejectedValueOnce(conStatus(409));
    await expect(result.current.quitarLinea(50)).rejects.toMatchObject({ response: { status: 409 } });
  });

  it('usuario guardado roto: sin usuario', async () => {
    setItem('user', '{roto');
    const { result } = renderHook(() => useGastoAsignacion(5));
    await waitFor(() => expect(result.current.estado).toBe('ok'));
    expect(result.current.pendientes).toEqual([]);
  });
});
