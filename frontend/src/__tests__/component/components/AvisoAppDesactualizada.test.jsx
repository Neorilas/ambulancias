import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const util = vi.hoisted(() => ({
  appDesactualizada: vi.fn(() => false),
  recargarConVersionNueva: vi.fn(),
  EVENTO_APP_DESACTUALIZADA: 'app-desactualizada',
}));
vi.mock('../../../utils/appDesactualizada.js', () => util);

import AvisoAppDesactualizada from '../../../components/common/AvisoAppDesactualizada.jsx';

beforeEach(() => {
  vi.clearAllMocks();
  util.appDesactualizada.mockReturnValue(false);
});

describe('AvisoAppDesactualizada', () => {
  it('no pinta nada mientras no llegue un 426', () => {
    const { container } = render(<AvisoAppDesactualizada />);
    expect(container).toBeEmptyDOMElement();
  });

  it('aparece con el evento y «Recargar» fuerza la versión nueva', () => {
    render(<AvisoAppDesactualizada />);
    act(() => { window.dispatchEvent(new CustomEvent('app-desactualizada')); });

    expect(screen.getByText('Hay una versión nueva de la app')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(util.recargarConVersionNueva).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Recargando…' })).toBeDisabled();
  });

  it('si el 426 llegó antes de montarse, sale ya', () => {
    util.appDesactualizada.mockReturnValue(true);
    render(<AvisoAppDesactualizada />);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});
