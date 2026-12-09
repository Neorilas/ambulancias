import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../../utils/appDesactualizada.js', () => ({ recargarConVersionNueva: vi.fn() }));
import { recargarConVersionNueva } from '../../../utils/appDesactualizada.js';
import FalloPantalla from '../../../components/common/FalloPantalla.jsx';

function Rompe() {
  throw new TypeError('Failed to fetch dynamically imported module: /assets/Almacen-x.js');
}

afterEach(() => vi.restoreAllMocks());

describe('FalloPantalla', () => {
  it('sin error pinta a sus hijos', () => {
    render(<FalloPantalla><p>contenido</p></FalloPantalla>);
    expect(screen.getByText('contenido')).toBeInTheDocument();
  });

  it('un error al pintar enseña el aviso en vez de dejar la app en blanco, y recarga', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<FalloPantalla><Rompe /></FalloPantalla>);
    expect(screen.getByText('No se ha podido cargar esta pantalla')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Recargar' }));
    expect(recargarConVersionNueva).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Recargando…' })).toBeDisabled();
  });
});
