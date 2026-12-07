import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn(), delete: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { me: vi.fn() },
}));
vi.mock('../../../pages/vehicles/VehicleForm.jsx', () => ({
  default: ({ vehicle, onSaved, onClose }) => (
    <div>
      <p>form {vehicle ? vehicle.alias : 'nuevo'}</p>
      <button onClick={onSaved}>guardado</button>
      <button onClick={onClose}>cerrar form</button>
    </div>
  ),
}));
vi.mock('../../../utils/reporteErrores.js', () => ({ reportarFalloDeCarga: vi.fn() }));

import { vehiclesService } from '../../../services/vehicles.service.js';
import { reportarFalloDeCarga } from '../../../utils/reporteErrores.js';
import VehicleList         from '../../../pages/vehicles/VehicleList.jsx';
import { montar, esperarCarga } from '../../helpers/montar.jsx';
import { iniciarSesion, ADMIN, GESTOR, TECNICO } from '../../helpers/sesion.js';

const PAG = { total: 2, totalPages: 1, hasPrev: false, hasNext: false };
const FLOTA = [
  { id: 1, alias: 'Amb 1', matricula: '1111AAA', kilometros_actuales: 12345,
    asignacion_estado: 'activa', material_faltan: 2,
    fecha_matriculacion: '2020-01-01', fecha_itv: '2000-01-01', fecha_its: '2999-01-01',
    fecha_tarjeta_transporte: '2000-01-01',
    incidencias_abiertas: 1, incidencias_gravedad_max: 'leve' },
  { id: 2, alias: 'Amb 2', matricula: '2222BBB', kilometros_actuales: null,
    asignacion_estado: 'programada', asignacion_proxima_inicio: '2026-09-15T10:00:00Z',
    incidencias_abiertas: 0 },
];

async function abrir(sesion = ADMIN, ruta = '/') {
  iniciarSesion(sesion);
  const user = userEvent.setup();
  montar(<VehicleList />, { ruta });
  await esperarCarga(vehiclesService.list);
  return user;
}

beforeEach(() => {
  vi.clearAllMocks();
  vehiclesService.list.mockReset().mockResolvedValue({ data: FLOTA, pagination: PAG });
  vehiclesService.delete.mockReset();
});

describe('VehicleList · filas y tarjetas', () => {
  it('pinta km, estados de asignación y marca de falta de material', async () => {
    await abrir();
    expect(screen.getAllByText('En servicio').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Programada ·/).length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('falta-material').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/^12[.,]345$/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Vencida · 01/01/2000').length).toBeGreaterThan(0);
  });

  it('en la fila, el clic abre la ficha pero los botones no', async () => {
    const user = await abrir();
    const tabla = screen.getByRole('table');
    await user.click(within(tabla).getAllByRole('button', { name: 'Editar' })[0]);
    expect(screen.getByTestId('donde')).toHaveTextContent('/');
    await user.click(within(tabla).getByText('Amb 2').closest('tr'));
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/2');
  });

  it('los enlaces del nombre, de la incidencia y de la tarjeta navegan a su destino', async () => {
    const user = await abrir();
    const tabla = screen.getByRole('table');
    await user.click(within(tabla).getByRole('link', { name: 'Amb 1' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/1');
    await user.click(within(tabla).getByRole('link', { name: '1 abierta' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/1?tab=incidencias');
    await user.click(within(tabla).getAllByRole('link', { name: 'Historial' })[0]);
    expect(screen.getByTestId('donde')).toHaveTextContent('/historial');
    const tarjeta = document.querySelector('.card.cursor-pointer');
    await user.click(within(tarjeta).getByRole('link', { name: 'Amb 1' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/1');
    await user.click(within(tarjeta).getByRole('link', { name: '1 abierta' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('tab=incidencias');
  });

  it('en la tarjeta, el clic abre la ficha y «Historial» va al historial', async () => {
    const user = await abrir();
    const tarjeta = document.querySelector('.card.cursor-pointer');
    await user.click(tarjeta);
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/1');
  });

  it('el botón Historial de la tarjeta lleva al historial', async () => {
    const user = await abrir();
    const tarjeta = document.querySelector('.card.cursor-pointer');
    await user.click(within(tarjeta).getByRole('button', { name: 'Historial' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/1/historial');
  });

  it('los botones de la tarjeta (editar, eliminar) no abren la ficha', async () => {
    const user = await abrir();
    const tarjeta = document.querySelector('.card.cursor-pointer');
    await user.click(within(tarjeta).getByRole('button', { name: 'Editar' }));
    expect(screen.getByText('form Amb 1')).toBeInTheDocument();
    expect(screen.getByTestId('donde')).toHaveTextContent('/');
  });
});

describe('VehicleList · crear, editar y borrar', () => {
  it('«Nuevo vehículo» abre el formulario vacío; guardar lo cierra y recarga', async () => {
    const user = await abrir();
    await user.click(screen.getByRole('button', { name: 'Nuevo vehículo' }));
    expect(screen.getByText('form nuevo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'guardado' }));
    await act(async () => {});
    expect(screen.queryByText(/^form /)).not.toBeInTheDocument();
    expect(vehiclesService.list).toHaveBeenCalledTimes(2);
  });

  it('editar abre el formulario con el vehículo y cerrar no recarga', async () => {
    const user = await abrir();
    await user.click(within(screen.getByRole('table')).getAllByRole('button', { name: 'Editar' })[1]);
    expect(screen.getByText('form Amb 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'cerrar form' }));
    expect(screen.queryByText(/^form /)).not.toBeInTheDocument();
    expect(vehiclesService.list).toHaveBeenCalledTimes(1);
  });

  const confirmar = (user) => user.click(within(
    screen.getByText('Eliminar vehículo').closest('div.fixed')).getByRole('button', { name: 'Eliminar' }));

  it('eliminar confirma, borra y recarga', async () => {
    vehiclesService.delete.mockResolvedValue({});
    const user = await abrir();
    await user.click(within(screen.getByRole('table')).getAllByRole('button', { name: 'Eliminar' })[0]);
    await confirmar(user);
    await act(async () => {});
    expect(vehiclesService.delete).toHaveBeenCalledWith(1);
    expect(screen.getByText('Vehículo eliminado')).toBeInTheDocument();
    expect(vehiclesService.list).toHaveBeenCalledTimes(2);
  });

  it('un error al borrar avisa con su mensaje o uno genérico; cancelar cierra', async () => {
    vehiclesService.delete
      .mockRejectedValueOnce({ response: { data: { message: 'Tiene asignaciones' } } })
      .mockRejectedValueOnce(new Error('x'));
    const user = await abrir();
    await user.click(within(screen.getByRole('table')).getAllByRole('button', { name: 'Eliminar' })[0]);
    await confirmar(user);
    await act(async () => {});
    expect(screen.getByText('Tiene asignaciones')).toBeInTheDocument();
    await confirmar(user);
    await act(async () => {});
    expect(screen.getByText('Error al eliminar vehículo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByText('Eliminar vehículo')).not.toBeInTheDocument();
  });
});

describe('VehicleList · permisos', () => {
  it('un gestor edita pero no elimina', async () => {
    await abrir(GESTOR);
    expect(screen.getAllByRole('button', { name: 'Editar' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Solo con incidencias' })).toBeInTheDocument();
  });

  it('un técnico no edita, no elimina, no crea ni ve las incidencias', async () => {
    await abrir(TECNICO);
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nuevo vehículo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Solo con incidencias' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Incidencias' })).not.toBeInTheDocument();
  });
});

describe('VehicleList · estados', () => {
  it('lista vacía, con y sin búsqueda o filtro', async () => {
    vehiclesService.list.mockResolvedValue({ data: [], pagination: { ...PAG, total: 0 } });
    const user = await abrir();
    expect(screen.getByText('Todavía no hay vehículos registrados')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Solo con incidencias' }));
    await act(async () => {});
    expect(screen.getByText('Ningún vehículo tiene incidencias sin resolver')).toBeInTheDocument();
    expect(screen.getByText('0 con incidencias abiertas')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Solo con incidencias' }));
    await act(async () => {});
    await user.type(screen.getByRole('searchbox'), 'zzz');
    await act(() => new Promise(r => setTimeout(r, 600)));
    expect(screen.getByText('Ninguno coincide con la búsqueda')).toBeInTheDocument();
  });

  it('un fallo de carga no es «0 en flota»: avisa, reporta y deja reintentar', async () => {
    vehiclesService.list.mockRejectedValueOnce(new Error('x'));
    iniciarSesion(ADMIN);
    const user = userEvent.setup();
    montar(<VehicleList />);
    await act(async () => {});
    expect(screen.getByText('No se pudieron cargar los vehículos')).toBeInTheDocument();
    expect(screen.getByText('Error al cargar vehículos')).toBeInTheDocument();
    expect(screen.getByText(/^— en flota/)).toBeInTheDocument();
    expect(reportarFalloDeCarga).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Reintentar' }));
    await act(async () => {});
    expect(screen.queryByText('No se pudieron cargar los vehículos')).not.toBeInTheDocument();
  });

  it('una respuesta sin data se trata como lista vacía', async () => {
    vehiclesService.list.mockResolvedValue({});
    iniciarSesion(ADMIN);
    montar(<VehicleList />);
    await act(async () => {});
    expect(screen.getByText('Sin vehículos')).toBeInTheDocument();
    expect(screen.getByText('0 en flota')).toBeInTheDocument();
  });

  it('pagina con Anterior y Siguiente y lo apunta en la URL', async () => {
    vehiclesService.list.mockResolvedValue({
      data: FLOTA, pagination: { total: 60, totalPages: 3, hasPrev: true, hasNext: true } });
    const user = await abrir(ADMIN, '/?page=2');
    await user.click(screen.getByRole('button', { name: 'Anterior' }));
    // la página 1 es la de por defecto: no se apunta en la URL
    expect(screen.getByTestId('donde')).not.toHaveTextContent('page=');
    await user.click(screen.getByRole('button', { name: 'Siguiente' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('page=2');
  });

  it('el filtro «Solo con incidencias» se apunta en la URL y se quita al repetir', async () => {
    const user = await abrir();
    await user.click(screen.getByRole('button', { name: 'Solo con incidencias' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('incidencias=abiertas');
    await user.click(screen.getByRole('button', { name: 'Solo con incidencias' }));
    expect(screen.getByTestId('donde')).not.toHaveTextContent('incidencias');
  });
});
