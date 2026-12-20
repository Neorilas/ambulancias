import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

// v70: la marca «PR n/aaaa» y el filtro «Con presupuesto» son solo de quien gestiona presupuestos
const permisos = vi.hoisted(() => ({ gestiona: true }));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { list: vi.fn(), listCalendario: vi.fn(), delete: vi.fn() },
}));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    canManageTrabajos: () => true,
    hasPermission: (p) => p === 'gestionar_presupuestos' && permisos.gestiona,
  }),
}));
vi.mock('../../../pages/trabajos/TrabajoForm.jsx', () => ({ default: () => null }));

import { trabajosService }      from '../../../services/trabajos.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import TrabajoList              from '../../../pages/trabajos/TrabajoList.jsx';

function Donde() {
  const { pathname, search } = useLocation();
  return <p data-testid="donde">{pathname}{search}</p>;
}

const fila = (id, presupuesto) => ({
  id, identificador: `TRB-2026-000${id}`, nombre: `Trabajo ${id}`, estado: 'programado', tipo: 'cobertura_evento',
  fecha_inicio: '2026-10-11T08:00:00Z', fecha_fin: '2026-10-11T10:00:00Z', num_vehiculos: 0, num_usuarios: 0,
  ...(presupuesto !== undefined && { presupuesto_id: presupuesto?.id ?? null, presupuesto }),
});

function montar(ruta = '/trabajos') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[ruta]}>
        <Routes>
          <Route path="/trabajos" element={<TrabajoList />} />
          <Route path="/presupuestos/:id" element={<p>presupuesto</p>} />
        </Routes>
        <Donde />
      </MemoryRouter>
    </NotificationProvider>
  );
}

describe('TrabajoList · presupuesto (v70)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permisos.gestiona = true;
    trabajosService.list.mockResolvedValue({
      data: [
        fila(1, { id: 9, numero: 'PR 312/2026', estado_efectivo: 'aceptado' }),
        fila(2, { id: 8, numero: 'PR 300/2026', estado_efectivo: 'rechazado' }),
        fila(3, null),
      ],
      pagination: { total: 3, totalPages: 1 },
    });
  });

  it('con el permiso, la marca sale junto al identificador, y en ámbar si ya no está aceptado', async () => {
    montar();
    await screen.findByText('Trabajo 1');
    const marcas = screen.getAllByTestId('marca-presupuesto');
    expect(marcas).toHaveLength(2);
    expect(marcas[0]).toHaveTextContent('PR 312/2026');
    expect(marcas[1]).toHaveTextContent('PR 300/2026 · Rechazado');
    expect(screen.getAllByTestId('marca-presupuesto-estado')).toHaveLength(1);
  });

  it('pulsar la marca va al presupuesto, no a la ficha del trabajo', async () => {
    const user = userEvent.setup();
    montar();
    await user.click((await screen.findAllByTestId('marca-presupuesto'))[0]);
    expect(await screen.findByText('presupuesto')).toBeInTheDocument();
    expect(screen.getByTestId('donde')).toHaveTextContent('/presupuestos/9');
  });

  it('sin el dato (el backend no lo manda) no hay marca', async () => {
    trabajosService.list.mockResolvedValue({ data: [fila(1)], pagination: { total: 1, totalPages: 1 } });
    montar();
    await screen.findByText('Trabajo 1');
    expect(screen.queryByTestId('marca-presupuesto')).toBeNull();
  });

  it('el filtro «Con presupuesto» va en la URL y se manda al backend', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByTestId('filtro-con-presupuesto'));
    await waitFor(() => expect(screen.getByTestId('donde')).toHaveTextContent('con_presupuesto=1'));
    await waitFor(() => expect(trabajosService.list).toHaveBeenLastCalledWith(expect.objectContaining({ con_presupuesto: '1' })));
    await user.click(screen.getByTestId('filtro-con-presupuesto'));
    await waitFor(() => expect(screen.getByTestId('donde')).not.toHaveTextContent('con_presupuesto'));
  });

  it('sin el permiso no hay botón, ni marca, y ?con_presupuesto=1 no se manda', async () => {
    permisos.gestiona = false;
    montar('/trabajos?con_presupuesto=1');
    await screen.findByText('Trabajo 1');
    expect(screen.queryByTestId('filtro-con-presupuesto')).toBeNull();
    expect(screen.queryByTestId('marca-presupuesto')).toBeNull();
    expect(trabajosService.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ con_presupuesto: '1' }));
  });
});
