import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const useAuth = vi.fn();
vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => useAuth() }));

import FranjaImpersonacion from '../../../components/common/FranjaImpersonacion.jsx';

describe('FranjaImpersonacion', () => {
  const terminarImpersonacion = vi.fn();
  const ahora = Date.parse('2026-09-15T10:00:00Z');

  beforeEach(() => { terminarImpersonacion.mockReset().mockResolvedValue(); });
  afterEach(() => vi.useRealTimers());

  const conImpersonacion = (minutos) => useAuth.mockReturnValue({
    impersonando: { nombre: 'Ana', apellidos: 'Pérez', username: 'ana', expira: ahora + minutos * 60000 },
    terminarImpersonacion,
  });

  it('sin impersonación no pinta nada', () => {
    useAuth.mockReturnValue({ impersonando: null, terminarImpersonacion });
    const { container } = render(<FranjaImpersonacion />);
    expect(container).toBeEmptyDOMElement();
  });

  it('dice a quién se ve y cuántos minutos quedan', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(ahora);
    conImpersonacion(30);
    render(<FranjaImpersonacion />);
    expect(screen.getByRole('status')).toHaveTextContent('Ana Pérez');
    expect(screen.getByRole('status')).toHaveTextContent('@ana');
    expect(screen.getByRole('status')).toHaveTextContent('30 min');
  });

  it('la cuenta atrás baja y, al llegar a 0, termina la impersonación sola', () => {
    vi.useFakeTimers();
    vi.setSystemTime(ahora);
    conImpersonacion(1);
    render(<FranjaImpersonacion />);
    act(() => { vi.advanceTimersByTime(30000); });
    expect(screen.getByRole('status')).toHaveTextContent('1 min');
    expect(terminarImpersonacion).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(30000); });
    expect(screen.getByRole('status')).toHaveTextContent('0 min');
    expect(terminarImpersonacion).toHaveBeenCalledTimes(1);
  });

  it('«Volver a mi sesión» termina la impersonación y se deshabilita', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(ahora);
    conImpersonacion(30);
    terminarImpersonacion.mockReturnValue(new Promise(() => {}));
    render(<FranjaImpersonacion />);
    await userEvent.click(screen.getByRole('button', { name: 'Volver a mi sesión' }));
    expect(terminarImpersonacion).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Volviendo…' })).toBeDisabled();
  });
});
