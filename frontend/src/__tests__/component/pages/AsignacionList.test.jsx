import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { list: vi.fn(), delete: vi.fn(), activar: vi.fn() },
}));
// El detalle tiene su propia lógica: aquí solo importa cuál se abre y que cierre.
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({
  default: ({ id, onClose }) => (
    <div>
      <p>detalle {id}</p>
      <button onClick={onClose}>cerrar-detalle</button>
    </div>
  ),
}));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({ default: () => null }));
// El badge «Falta material» es solo de gestión (v50): se fija por test
const auth = vi.hoisted(() => ({ gestiona: true }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ canManageTrabajos: () => auth.gestiona }),
}));
// Los flags se fijan por test: el enlace al trabajo depende de su pantalla.
const flags = vi.hoisted(() => ({ activos: [] }));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ features: flags.activos, isFeatureEnabled: (k) => flags.activos.includes(k) }),
}));

import { asignacionesService }  from '../../../services/asignaciones.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import AsignacionList           from '../../../pages/asignaciones/AsignacionList.jsx';

function Url() {
  const { search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="url">{search}</p>
      <button onClick={() => navigate(-1)}>atrás del móvil</button>
    </>
  );
}

function montar(url) {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/asignaciones" element={<><AsignacionList /><Url /></>} />
        </Routes>
      </MemoryRouter>
    </NotificationProvider>
  );
}

// `?id=` es como enlazan a una asignación la ficha del vehículo, el mapa de
// flota y la alarma de «sin iniciar» (`rutaAsignacion`).
describe('AsignacionList · ?id=', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    asignacionesService.list.mockResolvedValue({ data: [], pagination: { total: 0 } });
  });

  it('abre el detalle de la asignación pedida', async () => {
    montar('/asignaciones?id=44');
    expect(await screen.findByText('detalle 44')).toBeInTheDocument();
  });

  it('al cerrarlo quita el id de la URL', async () => {
    const user = userEvent.setup();
    montar('/asignaciones?id=44');
    await user.click(await screen.findByRole('button', { name: 'cerrar-detalle' }));

    expect(screen.queryByText('detalle 44')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('url')).toBeEmptyDOMElement());
  });

  it('sin parámetro no abre ninguno', async () => {
    montar('/asignaciones');
    await waitFor(() => expect(asignacionesService.list).toHaveBeenCalled());
    expect(screen.queryByText(/^detalle/)).not.toBeInTheDocument();
  });
});

// El número es lo que se dicen por teléfono y lo que sale en el detalle, los
// avisos y la ficha del vehículo («Asignación #N»): sin él no se cruzan.
// Página y estado en la URL: el enlace de cada fila lleva a su trabajo y al
// volver se sigue en la misma página y con el mismo filtro (§8 del mapa)
describe('AsignacionList · lo que se estaba mirando sobrevive a ir al trabajo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.activos = [];
    asignacionesService.list.mockResolvedValue({
      data: [], pagination: { total: 45, totalPages: 3, hasPrev: true, hasNext: true },
    });
  });

  it('la página y el estado de la URL se aplican al volver', async () => {
    montar('/asignaciones?page=2&estado=activa');
    await waitFor(() => expect(asignacionesService.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 2, estado: 'activa' })));
    expect(await screen.findByRole('button', { name: 'Activa', pressed: true })).toBeInTheDocument();
  });

  it('pasar de página la apunta; cambiar de estado vuelve a la 1', async () => {
    const user = userEvent.setup();
    montar('/asignaciones?page=2');
    await user.click(await screen.findByRole('button', { name: 'Siguiente ›' }));
    expect(screen.getByTestId('url')).toHaveTextContent('?page=3');
    await user.click(screen.getByRole('button', { name: 'Programada' }));
    expect(screen.getByTestId('url')).toHaveTextContent(/^\?estado=programada$/);
  });
});

// El detalle se abre encima del listado con `?id=` puesto con push: el «atrás»
// del móvil lo cierra y deja en el listado, en la misma página (§8 del mapa)
describe('AsignacionList · el «atrás» del móvil cierra el detalle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.activos = [];
    asignacionesService.list.mockResolvedValue({
      data: [{ id: 123, estado: 'activa', vehiculo_alias: 'AMB 1', matricula: '1234ABC',
               responsable_nombre: 'Jose Lopez', responsable_username: 'jlopez',
               fecha_inicio: '2026-10-03T08:00:00Z', fecha_fin: null }],
      pagination: { total: 1 },
    });
  });

  it('pinchar una fila abre el detalle; «atrás» lo cierra y sigue en la página', async () => {
    const user = userEvent.setup();
    montar('/asignaciones?page=2');
    await user.click(await screen.findByText('#123'));
    expect(screen.getByText('detalle 123')).toBeInTheDocument();
    expect(screen.getByTestId('url')).toHaveTextContent('?page=2&id=123');

    await user.click(screen.getByRole('button', { name: 'atrás del móvil' }));
    expect(screen.queryByText('detalle 123')).not.toBeInTheDocument();
    expect(screen.getByTestId('url')).toHaveTextContent(/^\?page=2$/);
  });
});

describe('AsignacionList · número', () => {
  it('cada fila enseña su número', async () => {
    asignacionesService.list.mockResolvedValue({
      data: [{
        id: 123, estado: 'activa', vehiculo_alias: 'AMB 1', matricula: '1234ABC',
        responsable_nombre: 'Jose Lopez', responsable_username: 'jlopez',
        fecha_inicio: '2026-10-03T08:00:00Z', fecha_fin: null,
      }],
      pagination: { total: 1 },
    });
    montar('/asignaciones');
    expect(await screen.findByText('#123')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Nº' })).toBeInTheDocument();
    expect(screen.queryByText('Km inicio')).not.toBeInTheDocument();
  });
});

// D9: con Trabajos encendido, el alta va por el trabajo y aquí queda la vista
// operativa, con la columna y el filtro de trabajo.
describe('AsignacionList · trabajo (v33)', () => {
  const FILA = {
    id: 7, estado: 'programada', vehiculo_alias: 'UVI 1', matricula: '7777AAA',
    responsable_nombre: 'Ana', responsable_username: 'ana',
    fecha_inicio: '2026-10-20T08:00:00Z', fecha_fin: '2026-10-20T20:00:00Z',
  };
  beforeEach(() => {
    vi.clearAllMocks();
    asignacionesService.list.mockResolvedValue({
      data: [{ ...FILA, trabajo_id: 40, trabajo_nombre: 'Maratón' }, { ...FILA, id: 8 }],
      pagination: { total: 2 },
    });
  });

  it('con Trabajos apagado: alta suelta y sin columna de trabajo', async () => {
    flags.activos = [];
    montar('/asignaciones');
    await screen.findByText('#7');
    expect(screen.getByRole('button', { name: /Nueva asignación/ })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Trabajo' })).not.toBeInTheDocument();
  });

  it('con Trabajos encendido: sin alta, y cada fila con su trabajo o «Sin trabajo»', async () => {
    flags.activos = ['menu_trabajos'];
    montar('/asignaciones');
    await screen.findByText('#7');
    expect(screen.queryByRole('button', { name: /Nueva asignación/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Maratón' })).toHaveAttribute('href', '/trabajos/40?asignacion=7');
    expect(screen.getByText('Sin trabajo')).toBeInTheDocument();
  });

  it('?trabajo_id= filtra y se puede quitar', async () => {
    const user = userEvent.setup();
    flags.activos = ['menu_trabajos'];
    montar('/asignaciones?trabajo_id=40');
    await waitFor(() => expect(asignacionesService.list).toHaveBeenCalledWith(
      expect.objectContaining({ trabajo_id: '40' })));
    await user.click(screen.getByRole('button', { name: 'Quitar filtro' }));
    await waitFor(() => expect(screen.getByTestId('url')).toBeEmptyDOMElement());
  });
});

// Falta material (v50): solo para gestión
describe('AsignacionList · «Falta material»', () => {
  const fila = (id, material_faltas) => ({
    id, estado: 'finalizada', fecha_inicio: '2026-12-01T08:00:00Z', fecha_fin: '2026-12-01T10:00:00Z',
    vehiculo_alias: `AMB-${id}`, matricula: `000${id}AAA`, responsable_nombre: 'Ana Ruiz', material_faltas,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    flags.activos = [];
    asignacionesService.list.mockResolvedValue({
      data: [fila(1, '2'), fila(2, null)], pagination: { total: 2, totalPages: 1 },
    });
  });

  it('a gestión le sale en la que tiene faltas', async () => {
    auth.gestiona = true;
    montar('/asignaciones');
    await screen.findByText('AMB-1');
    expect(screen.getAllByTestId('falta-material')).toHaveLength(1);
  });

  it('a quien no gestiona no le sale aunque el dato llegue', async () => {
    auth.gestiona = false;
    montar('/asignaciones');
    await screen.findByText('AMB-1');
    expect(screen.queryByTestId('falta-material')).not.toBeInTheDocument();
    auth.gestiona = true;
  });
});
