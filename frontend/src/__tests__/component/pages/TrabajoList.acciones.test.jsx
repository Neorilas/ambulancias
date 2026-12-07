import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { list: vi.fn(), listCalendario: vi.fn(), delete: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../pages/trabajos/TrabajoForm.jsx', () => ({
  default: ({ onSaved, onClose }) => (
    <>
      <button onClick={() => onSaved({ id: 12 })}>guardar con id</button>
      <button onClick={() => onSaved(null)}>guardar sin id</button>
      <button onClick={onClose}>cerrar el formulario</button>
    </>
  ),
}));

import { trabajosService } from '../../../services/trabajos.service.js';
import TrabajoList from '../../../pages/trabajos/TrabajoList.jsx';
import { iniciarSesion, ADMIN, TECNICO } from '../../helpers/sesion.js';
import { montar } from '../../helpers/montar.jsx';

const lento = { timeout: 30000 };
const T = (id, extra = {}) => ({
  id, nombre: `Trabajo ${id}`, identificador: `TRB-${id}`, estado: 'programado', tipo: 'cobertura_evento',
  fecha_inicio: '2099-05-01T08:00:00Z', fecha_fin: '2099-05-01T20:00:00Z', ...extra,
});
const respuesta = (data, pagination = { total: data.length, totalPages: 1 }) => ({ data, pagination });

describe('TrabajoList · altas, borrado, paginación y filtros', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    iniciarSesion(ADMIN);
    trabajosService.list.mockResolvedValue(respuesta([T(1), T(2, { estado: 'activo' })]));
  });

  it('«Nuevo trabajo» lleva a la ficha del creado; sin id recarga; cerrar descarta', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar(<TrabajoList />, { ruta: '/trabajos' });
    await user.click(await screen.findByRole('button', { name: 'Nuevo trabajo' }));
    await user.click(screen.getByRole('button', { name: 'cerrar el formulario' }));
    expect(screen.queryByText('guardar con id')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Nuevo trabajo' }));
    await user.click(screen.getByRole('button', { name: 'guardar sin id' }));
    await waitFor(() => expect(trabajosService.list).toHaveBeenCalledTimes(2));

    await user.click(screen.getByRole('button', { name: 'Nuevo trabajo' }));
    await user.click(screen.getByRole('button', { name: 'guardar con id' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/trabajos/12');
  });

  it('un técnico no ve «Nuevo trabajo» ni el borrado', lento, async () => {
    iniciarSesion(TECNICO);
    montar(<TrabajoList />, { ruta: '/trabajos' });
    await screen.findAllByText('Trabajo 1');
    expect(screen.queryByRole('button', { name: 'Nuevo trabajo' })).not.toBeInTheDocument();
    expect(screen.queryByText('✕')).not.toBeInTheDocument();
  });

  it('borrar pide confirmación; con error se avisa y se cierra el diálogo', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.delete.mockRejectedValueOnce({ response: { data: { message: 'Ya empezó' } } })
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce();
    montar(<TrabajoList />, { ruta: '/trabajos' });
    await screen.findAllByText('Trabajo 1');

    await user.click(screen.getAllByText('✕')[0]);
    // el clic en ✕ no abre la ficha
    expect(screen.getByTestId('donde')).toHaveTextContent('/trabajos');
    expect(screen.getByText(/Se eliminan también sus ambulancias/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(trabajosService.delete).not.toHaveBeenCalled();

    const confirmar = async () => {
      await user.click(screen.getAllByText('✕')[0]);
      const dialogo = screen.getByText('Eliminar trabajo').closest('div.fixed');
      await user.click(within(dialogo).getByRole('button', { name: 'Eliminar' }));
    };
    await confirmar();
    expect(await screen.findByText('Ya empezó')).toBeInTheDocument();
    await confirmar();
    expect(await screen.findByText('Error al eliminar trabajo')).toBeInTheDocument();
    await confirmar();
    expect(await screen.findByText('Trabajo eliminado')).toBeInTheDocument();
    await waitFor(() => expect(trabajosService.list.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('un error de carga se avisa', lento, async () => {
    trabajosService.list.mockRejectedValue(new Error('x'));
    montar(<TrabajoList />, { ruta: '/trabajos' });
    expect(await screen.findByText('Error al cargar trabajos')).toBeInTheDocument();
    expect(screen.getByText('Sin trabajos')).toBeInTheDocument();
  });

  it('pagina con Anterior y Siguiente', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.list.mockResolvedValue(respuesta([T(1)], { total: 40, totalPages: 3, hasPrev: false, hasNext: true }));
    montar(<TrabajoList />, { ruta: '/trabajos' });
    expect(await screen.findByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '‹ Anterior' })).toBeDisabled();
    trabajosService.list.mockResolvedValue(respuesta([T(1)], { total: 40, totalPages: 3, hasPrev: true, hasNext: true }));
    await user.click(screen.getByRole('button', { name: 'Siguiente ›' }));
    expect(await screen.findByText('2 / 3')).toBeInTheDocument();
    expect(screen.getByTestId('donde')).toHaveTextContent('page=2');
    await user.click(screen.getByRole('button', { name: '‹ Anterior' }));
    await waitFor(() => expect(screen.getByTestId('donde')).not.toHaveTextContent('page='));
  });

  it('filtra por estado y tipo y busca por texto', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar(<TrabajoList />, { ruta: '/trabajos' });
    await screen.findAllByText('Trabajo 1');
    const [estado, tipo] = screen.getAllByRole('combobox');
    await user.selectOptions(estado, 'activo');
    await waitFor(() => expect(trabajosService.list).toHaveBeenLastCalledWith(expect.objectContaining({ estado: 'activo' })));
    await user.selectOptions(tipo, tipo.querySelectorAll('option')[1].value);
    await waitFor(() => expect(trabajosService.list.mock.lastCall[0].tipo).toBeTruthy());
    await user.type(screen.getByPlaceholderText('Buscar...'), 'maraton');
    await waitFor(() => expect(trabajosService.list.mock.lastCall[0].search).toBe('maraton'));
    expect(screen.getByTestId('donde')).toHaveTextContent('search=maraton');
  });

  it('cambia entre lista y calendario', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.listCalendario.mockResolvedValue([]);
    montar(<TrabajoList />, { ruta: '/trabajos' });
    await screen.findAllByText('Trabajo 1');
    await user.click(screen.getByRole('button', { name: 'Calendario' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('vista=calendario');
    await user.click(screen.getByRole('button', { name: 'Lista' }));
    expect(screen.getByTestId('donde')).not.toHaveTextContent('vista=');
  });

  it('abrir un trabajo lleva a su ficha', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montar(<TrabajoList />, { ruta: '/trabajos' });
    await user.click((await screen.findAllByText('Trabajo 2'))[0]);
    expect(screen.getByTestId('donde')).toHaveTextContent('/trabajos/2');
  });
});
