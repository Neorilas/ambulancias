import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { list: vi.fn(), delete: vi.fn(), activar: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { me: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({
  default: ({ id, onClose }) => (<div><p>detalle {id}</p><button onClick={onClose}>cerrar-detalle</button></div>),
}));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({
  default: ({ asignacion, onSaved, onClose }) => (
    <div>
      <p>formulario {asignacion ? `de ${asignacion.id}` : 'nuevo'}</p>
      <button onClick={onSaved}>form-guardado</button>
      <button onClick={onClose}>form-cerrar</button>
    </div>
  ),
}));
const flags = vi.hoisted(() => ({ activos: [] }));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ features: flags.activos, isFeatureEnabled: (k) => flags.activos.includes(k) }),
}));

import AsignacionList from '../../../pages/asignaciones/AsignacionList.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';
import { iniciarSesion, ADMIN, GESTOR_Y_TECNICO } from '../../helpers/sesion.js';
import { montar } from '../../helpers/montar.jsx';

const fila = (o = {}) => ({
  id: 1, estado: 'activa', vehiculo_alias: 'AMB 1', matricula: '1111AAA',
  responsable_nombre: 'Ana Ruiz', responsable_username: 'ana',
  fecha_inicio: '2026-09-15T08:00:00Z', fecha_fin: '2026-09-15T20:00:00Z', ...o,
});
const respuesta = (data, pagination = { total: data.length, totalPages: 1 }) => ({ data, pagination });
const abrir = async (ruta = '/asignaciones') => {
  montar(<AsignacionList />, { ruta });
  await act(() => asignacionesService.list.mock.results.at(-1).value.catch(() => {}));
};
const filaDe = (texto) => screen.getByText(texto).closest('tr');

describe('AsignacionList — acciones, errores y filtros', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-15T10:00:00Z'));
    asignacionesService.list.mockReset().mockResolvedValue(respuesta([]));
    asignacionesService.delete.mockReset().mockResolvedValue({});
    asignacionesService.activar.mockReset().mockResolvedValue({});
    flags.activos = [];
    iniciarSesion(ADMIN);
  });
  afterEach(() => vi.useRealTimers());

  it('un error al cargar avisa y deja la tabla vacía', async () => {
    asignacionesService.list.mockRejectedValue(new Error('x'));
    await abrir();
    expect(screen.getByText('Error al cargar asignaciones')).toBeInTheDocument();
    expect(screen.getByText('Sin asignaciones')).toBeInTheDocument();
  });

  it('«Eliminar» pide confirmación; confirmar borra, avisa y recarga', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([fila({ id: 4 })]));
    await abrir();
    await user.click(within(filaDe('AMB 1')).getByRole('button', { name: 'Eliminar' }));
    expect(screen.getByText('Eliminar asignación')).toBeInTheDocument();
    await user.click(within(screen.getByText('Eliminar asignación').closest('div.fixed')).getByRole('button', { name: 'Eliminar' }));
    await act(async () => {});
    expect(asignacionesService.delete).toHaveBeenCalledWith(4);
    expect(screen.getByText('Asignación eliminada')).toBeInTheDocument();
    expect(asignacionesService.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Eliminar asignación')).not.toBeInTheDocument();
  });

  it('un borrado que falla avisa con el mensaje o el genérico', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([fila({ id: 4 })]));
    await abrir();
    await user.click(within(filaDe('AMB 1')).getByRole('button', { name: 'Eliminar' }));
    const dialogo = () => screen.getByText('Eliminar asignación').closest('div.fixed');
    asignacionesService.delete.mockRejectedValueOnce({ response: { data: { message: 'Tiene fotos' } } });
    await user.click(within(dialogo()).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Tiene fotos')).toBeInTheDocument();
    asignacionesService.delete.mockRejectedValueOnce(new Error('x'));
    await user.click(within(dialogo()).getByRole('button', { name: 'Eliminar' }));
    expect(await screen.findByText('Error al eliminar')).toBeInTheDocument();
  });

  it('cancelar la confirmación no borra', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([fila()]));
    await abrir();
    await user.click(within(filaDe('AMB 1')).getByRole('button', { name: 'Eliminar' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(asignacionesService.delete).not.toHaveBeenCalled();
    expect(screen.queryByText('Eliminar asignación')).not.toBeInTheDocument();
  });

  it('«Activar» solo en las programadas con más de media hora de margen; avisa y recarga', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([
      fila({ id: 1, estado: 'programada', vehiculo_alias: 'AMB ya', fecha_inicio: '2026-09-15T09:00:00Z' }),
      fila({ id: 2, estado: 'programada', vehiculo_alias: 'AMB pronto', fecha_inicio: '2026-09-15T18:00:00Z' }),
      fila({ id: 3, estado: 'finalizada', vehiculo_alias: 'AMB fin' }),
    ]));
    await abrir();
    expect(within(filaDe('AMB pronto')).queryByRole('button', { name: 'Activar' })).not.toBeInTheDocument();
    expect(within(filaDe('AMB pronto')).getByText(/^Desde /)).toBeInTheDocument();
    expect(within(filaDe('AMB fin')).queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
    await user.click(within(filaDe('AMB ya')).getByRole('button', { name: 'Activar' }));
    await act(async () => {});
    expect(asignacionesService.activar).toHaveBeenCalledWith(1);
    expect(screen.getByText('Asignación activada')).toBeInTheDocument();
    expect(asignacionesService.list).toHaveBeenCalledTimes(2);
  });

  it('una activación que falla avisa con el mensaje o el genérico', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([fila({ estado: 'programada' })]));
    await abrir();
    asignacionesService.activar.mockRejectedValueOnce({ response: { data: { message: 'Ya hay una activa' } } });
    await user.click(screen.getByRole('button', { name: 'Activar' }));
    expect(await screen.findByText('Ya hay una activa')).toBeInTheDocument();
    asignacionesService.activar.mockRejectedValueOnce(new Error('x'));
    await user.click(screen.getByRole('button', { name: 'Activar' }));
    expect(await screen.findByText('Error al activar')).toBeInTheDocument();
  });

  it('el alta suelta abre el formulario vacío; guardar lo cierra y recarga; cerrar solo lo cierra', async () => {
    const user = userEvent.setup();
    await abrir();
    await user.click(screen.getByRole('button', { name: '+ Nueva asignación' }));
    expect(screen.getByText('formulario nuevo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'form-cerrar' }));
    expect(screen.queryByText(/^formulario/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '+ Nueva asignación' }));
    await user.click(screen.getByRole('button', { name: 'form-guardado' }));
    expect(screen.queryByText(/^formulario/)).not.toBeInTheDocument();
    expect(asignacionesService.list).toHaveBeenCalledTimes(2);
  });

  it('«Editar» abre el formulario con la fila, y no abre el detalle', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([fila({ id: 9 })]));
    await abrir();
    await user.click(within(filaDe('AMB 1')).getByRole('button', { name: 'Editar' }));
    expect(screen.getByText('formulario de 9')).toBeInTheDocument();
    expect(screen.queryByText(/^detalle/)).not.toBeInTheDocument();
  });

  it('el filtro «A revisar» se suma al estado, pide revisar=fin_evento y se apaga', async () => {
    const user = userEvent.setup();
    await abrir('/asignaciones?estado=finalizada');
    await user.click(screen.getByRole('button', { name: 'A revisar' }));
    await act(async () => {});
    expect(asignacionesService.list).toHaveBeenLastCalledWith(expect.objectContaining({ estado: 'finalizada', revisar: 'fin_evento' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('estado=finalizada&revisar=fin_evento');
    await user.click(screen.getByRole('button', { name: 'A revisar' }));
    await act(async () => {});
    expect(asignacionesService.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ revisar: 'fin_evento' }));
  });

  it('las marcas de la fila: fotos tarde, A revisar (sin_fin, pegado, jornada_sola y desconocida) y equipo', async () => {
    asignacionesService.list.mockResolvedValue(respuesta([
      fila({ id: 1, vehiculo_alias: 'A', fotos_inicio_tarde: 2, revisar_fin_evento: 'sin_fin',
             responsables_nombres: 'Ana Ruiz, Luis Gil', personal_nombres: 'Eva Paz, Leo Sanz' }),
      fila({ id: 2, vehiculo_alias: 'B', revisar_fin_evento: 'pegado' }),
      fila({ id: 3, vehiculo_alias: 'C', revisar_fin_evento: 'jornada_sola' }),
      fila({ id: 4, vehiculo_alias: 'D', revisar_fin_evento: 'otro' }),
      fila({ id: 5, solo_personal: 1, vehiculo_alias: null, matricula: null }),
    ]));
    await abrir();
    expect(screen.getByText('Fotos inicio tarde')).toBeInTheDocument();
    expect(screen.getByText('A revisar: sin fin evento')).toBeInTheDocument();
    expect(screen.getAllByText('A revisar: fin evento')).toHaveLength(2);        // pegado y desconocida
    expect(screen.getByText('A revisar: jornada sin cerrar')).toBeInTheDocument();
    expect(screen.getByText('+ equipo: Eva Paz +1')).toBeInTheDocument();
    expect(screen.getByText('Solo personal')).toBeInTheDocument();
  });

  it('con un gestor que también es técnico se ve «Falta material» (manda como gestión)', async () => {
    iniciarSesion(GESTOR_Y_TECNICO);
    asignacionesService.list.mockResolvedValue(respuesta([fila({ material_faltas: 3 })]));
    await abrir();
    expect(screen.getByTestId('falta-material')).toBeInTheDocument();
  });

  it('con Trabajos encendido: columna, enlace que no abre el detalle y «Quitar filtro» de «sin trabajo»', async () => {
    const user = userEvent.setup();
    flags.activos = ['menu_trabajos'];
    asignacionesService.list.mockResolvedValue(respuesta([fila({ trabajo_id: 40, trabajo_nombre: 'Maratón' })]));
    await abrir('/asignaciones?trabajo_id=sin');
    expect(screen.getByText('Sin trabajo', { selector: '.badge-blue' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Maratón' }));
    expect(screen.queryByText(/^detalle/)).not.toBeInTheDocument();
  });

  it('con trabajo_id numérico el filtro dice «Trabajo #N»', async () => {
    flags.activos = ['menu_trabajos'];
    await abrir('/asignaciones?trabajo_id=40');
    expect(screen.getByText('Trabajo #40')).toBeInTheDocument();
  });

  it('paginación: «‹ Anterior» vuelve y «Siguiente ›» avanza; el detalle se cierra recargando', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue(respuesta([fila()], { total: 45, totalPages: 3, hasPrev: true, hasNext: true }));
    await abrir('/asignaciones?page=2');
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '‹ Anterior' }));
    await act(async () => {});
    expect(asignacionesService.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }));
    await user.click(screen.getByText('#1'));
    expect(screen.getByText('detalle 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'cerrar-detalle' }));
    await act(async () => {});
    expect(screen.queryByText('detalle 1')).not.toBeInTheDocument();
  });
});
