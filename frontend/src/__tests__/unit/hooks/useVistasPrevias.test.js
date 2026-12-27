import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import useVistasPrevias from '../../../hooks/useVistasPrevias.js';

const foto = (nombre) => new File(['x'], nombre, { type: 'image/jpeg' });

describe('useVistasPrevias', () => {
  const originales = { crear: URL.createObjectURL, soltar: URL.revokeObjectURL };

  beforeEach(() => {
    URL.createObjectURL = vi.fn(f => `blob:${f.name}`);
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    URL.createObjectURL = originales.crear;
    URL.revokeObjectURL = originales.soltar;
  });

  const soltadas = () => URL.revokeObjectURL.mock.calls.map(([u]) => u);

  it('con un objeto devuelve una URL por clave y salta las vacías', () => {
    const fotos = { frontal: foto('a'), trasera: null };
    const { result } = renderHook(() => useVistasPrevias(fotos));
    expect(result.current).toEqual({ frontal: 'blob:a' });
  });

  it('con una lista devuelve las URL en el mismo orden', () => {
    const fotos = [foto('a'), foto('b')];
    const { result } = renderHook(() => useVistasPrevias(fotos));
    expect(result.current).toEqual(['blob:a', 'blob:b']);
  });

  it('no las rehace mientras las fotos sean las mismas', () => {
    const fotos = [foto('a')];
    const { result, rerender } = renderHook(() => useVistasPrevias(fotos));
    const antes = result.current;
    rerender();
    expect(result.current).toBe(antes);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });

  it('al cambiar las fotos suelta las de antes, y al desmontar las últimas', () => {
    const { rerender, unmount } = renderHook(({ f }) => useVistasPrevias(f), {
      initialProps: { f: { frontal: foto('a') } },
    });
    rerender({ f: { frontal: foto('b') } });
    expect(soltadas()).toEqual(['blob:a']);
    unmount();
    expect(soltadas()).toEqual(['blob:a', 'blob:b']);
  });
});
