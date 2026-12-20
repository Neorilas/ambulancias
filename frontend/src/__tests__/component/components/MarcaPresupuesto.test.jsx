import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const permisos = vi.hoisted(() => ({ gestiona: true }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ hasPermission: (p) => p === 'gestionar_presupuestos' && permisos.gestiona }),
}));

import MarcaPresupuesto from '../../../components/presupuestos/MarcaPresupuesto.jsx';

const ver = (presupuesto) => render(<MemoryRouter><MarcaPresupuesto presupuesto={presupuesto} /></MemoryRouter>);

describe('MarcaPresupuesto', () => {
  it('con el permiso y el dato, enseña el número y enlaza al presupuesto', () => {
    permisos.gestiona = true;
    ver({ id: 9, numero: 'PR 312/2026', estado_efectivo: 'aceptado' });
    const marca = screen.getByTestId('marca-presupuesto');
    expect(marca).toHaveTextContent('PR 312/2026');
    expect(marca).toHaveAttribute('href', '/presupuestos/9');
    expect(screen.queryByTestId('marca-presupuesto-estado')).toBeNull();
  });

  it.each([['rechazado', 'Rechazado'], ['borrador', 'Borrador'], ['caducado', 'Caducado']])(
    'si el presupuesto está %s, lo dice en ámbar', (estado, texto) => {
      permisos.gestiona = true;
      ver({ id: 9, numero: 'PR 312/2026', estado_efectivo: estado });
      expect(screen.getByTestId('marca-presupuesto-estado')).toHaveTextContent(`· ${texto}`);
    });

  it('sin el dato no pinta nada', () => {
    permisos.gestiona = true;
    ver(undefined);
    ver(null);
    expect(screen.queryByTestId('marca-presupuesto')).toBeNull();
  });

  it('sin el permiso no pinta nada, aunque el dato llegue', () => {
    permisos.gestiona = false;
    ver({ id: 9, numero: 'PR 312/2026', estado_efectivo: 'aceptado' });
    expect(screen.queryByTestId('marca-presupuesto')).toBeNull();
  });
});
