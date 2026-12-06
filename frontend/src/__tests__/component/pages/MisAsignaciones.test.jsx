import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { list: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { me: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({
  default: ({ id, onClose }) => (
    <div>
      <p>detalle {id}</p>
      <button onClick={onClose}>cerrar-detalle</button>
    </div>
  ),
}));
const flags = vi.hoisted(() => ({ activos: [] }));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ features: flags.activos, isFeatureEnabled: (k) => flags.activos.includes(k) }),
}));

import MisAsignaciones from '../../../pages/asignaciones/MisAsignaciones.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';
import { iniciarSesion, TECNICO, GESTOR } from '../../helpers/sesion.js';
import { montar } from '../../helpers/montar.jsx';

const AHORA = '2026-09-15T10:00:00Z';
const fila = (o = {}) => ({
  id: 1, estado: 'activa', vehiculo_alias: 'Ambulancia Uno', matricula: '1111AAA',
  fecha_inicio: '2026-09-15T08:00:00Z', fecha_fin: '2026-09-15T20:00:00Z',
  inicio_real_at: null, mi_rol: 'responsable', ...o,
});

const abrir = async (ruta = '/mis-asignaciones') => {
  montar(<MisAsignaciones />, { ruta });
  // Si la consulta rechaza, la promesa se absorbe aquí y la página ya ha avisado
  await act(() => asignacionesService.list.mock.results.at(-1).value.catch(() => {}));
};

describe('MisAsignaciones', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(AHORA));
    asignacionesService.list.mockReset().mockResolvedValue({ data: [] });
    flags.activos = [];
    iniciarSesion(TECNICO);
  });
  afterEach(() => vi.useRealTimers());

  it('sin asignaciones activas dice que no hay', async () => {
    await abrir();
    expect(screen.getByText('No tienes asignaciones activas')).toBeInTheDocument();
    expect(asignacionesService.list).toHaveBeenCalledWith({ limit: 50 });
  });

  it('un error de red avisa en pantalla y deja la lista vacía', async () => {
    asignacionesService.list.mockRejectedValue(new Error('sin red'));
    await abrir();
    expect(screen.getByText('Error al cargar las asignaciones')).toBeInTheDocument();
    expect(screen.getByText('No tienes asignaciones activas')).toBeInTheDocument();
  });

  it('solo enseña las activas y programadas; con «Sin iniciar» y «En curso» según el inicio real', async () => {
    asignacionesService.list.mockResolvedValue({ data: [
      fila({ id: 1 }),
      fila({ id: 2, vehiculo_alias: 'Ambulancia Dos', inicio_real_at: '2026-09-15T08:05:00Z',
             llegada_servicio_at: '2026-09-15T08:30:00Z', fin_servicio_at: '2026-09-15T09:30:00Z', km_inicio: 12345 }),
      fila({ id: 3, estado: 'finalizada', vehiculo_alias: 'Ambulancia Tres' }),
      fila({ id: 4, estado: 'cancelada', vehiculo_alias: 'Ambulancia Cuatro' }),
    ] });
    await abrir();
    expect(screen.getByText('Ambulancia Uno')).toBeInTheDocument();
    expect(screen.getByText('Ambulancia Dos')).toBeInTheDocument();
    expect(screen.queryByText('Ambulancia Tres')).not.toBeInTheDocument();
    expect(screen.queryByText('Ambulancia Cuatro')).not.toBeInTheDocument();
    expect(screen.getByText('Sin iniciar')).toBeInTheDocument();
    expect(screen.getByText('En curso')).toBeInTheDocument();
    expect(screen.getByText('Inicio en base')).toBeInTheDocument();
    expect(screen.getByText('Inicio previsto en base')).toBeInTheDocument();
    expect(screen.getByText('Inicio evento/servicio')).toBeInTheDocument();
    expect(screen.getByText('Fin evento/servicio')).toBeInTheDocument();
    expect(screen.getByText('Km inicio')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continuar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inicio de la asignación' })).toBeInTheDocument();
  });

  it('antes de la media hora previa: «Ver» y cuándo se podrá iniciar', async () => {
    asignacionesService.list.mockResolvedValue({ data: [
      fila({ estado: 'programada', fecha_inicio: '2026-09-15T14:00:00Z' }),
    ] });
    await abrir();
    expect(screen.getByRole('button', { name: 'Ver' })).toBeInTheDocument();
    expect(screen.getByText(/Se puede iniciar desde/)).toBeInTheDocument();
  });

  it('el equipo (mi_rol personal) ve la asignación pero no la inicia: «Equipo» y «Ver»', async () => {
    asignacionesService.list.mockResolvedValue({ data: [
      fila({ mi_rol: 'personal', responsables_nombres: 'Ana Ruiz, Luis Gil', personal_nombres: 'Eva Paz' }),
    ] });
    await abrir();
    expect(screen.getByText('Equipo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver' })).toBeInTheDocument();
    expect(screen.getByText(/Responsables:/)).toBeInTheDocument();
    expect(screen.getByText('Ana Ruiz, Luis Gil')).toBeInTheDocument();
    expect(screen.getByText('Eva Paz')).toBeInTheDocument();
  });

  it('un gestor que también va como personal sí puede iniciarla', async () => {
    iniciarSesion(GESTOR);
    asignacionesService.list.mockResolvedValue({ data: [
      fila({ mi_rol: 'personal', responsables_nombres: 'Ana Ruiz' }),
    ] });
    await abrir();
    expect(screen.queryByText('Equipo')).not.toBeInTheDocument();
    expect(screen.getByText(/Responsable:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inicio de la asignación' })).toBeInTheDocument();
  });

  it('solo personal: sin matrícula y con textos de «Inicio»', async () => {
    asignacionesService.list.mockResolvedValue({ data: [
      fila({ solo_personal: 1, vehiculo_alias: null, matricula: null }),
    ] });
    await abrir();
    expect(screen.getByText('Solo personal')).toBeInTheDocument();
    expect(screen.getByText('Inicio previsto')).toBeInTheDocument();
    expect(screen.getByText('Fin previsto')).toBeInTheDocument();
  });

  it('el trabajo es un enlace solo si su pantalla está abierta; con las notas', async () => {
    asignacionesService.list.mockResolvedValue({ data: [
      fila({ trabajo_id: 5, trabajo_nombre: 'Maratón', notas: 'Llevar el desfibrilador' }),
    ] });
    await abrir();
    expect(screen.queryByRole('link', { name: 'Maratón' })).not.toBeInTheDocument();
    expect(screen.getByText('Maratón')).toBeInTheDocument();
    expect(screen.getByText('Llevar el desfibrilador')).toBeInTheDocument();
  });

  it.each(['menu_trabajos', 'menu_mis_trabajos'])('con %s el trabajo enlaza a su ficha', async (flag) => {
    flags.activos = [flag];
    asignacionesService.list.mockResolvedValue({ data: [fila({ trabajo_id: 5, trabajo_nombre: 'Maratón' })] });
    await abrir();
    expect(screen.getByRole('link', { name: 'Maratón' })).toHaveAttribute('href', '/trabajos/5?asignacion=1');
  });

  it('el botón abre el detalle en ?ver=; «atrás» lo cierra y al cerrar recarga', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue({ data: [fila({ id: 9 })] });
    await abrir();
    await user.click(screen.getByRole('button', { name: 'Inicio de la asignación' }));
    expect(screen.getByText('detalle 9')).toBeInTheDocument();
    expect(screen.getByTestId('donde')).toHaveTextContent('?ver=9');
    await user.click(screen.getByRole('button', { name: 'atrás' }));
    expect(screen.queryByText('detalle 9')).not.toBeInTheDocument();
    expect(asignacionesService.list).toHaveBeenCalledTimes(2);   // recargó al cerrar
  });

  it('«cerrar» desde el propio detalle también lo cierra', async () => {
    const user = userEvent.setup();
    asignacionesService.list.mockResolvedValue({ data: [fila({ id: 9 })] });
    await abrir('/mis-asignaciones?ver=9');
    await user.click(screen.getByRole('button', { name: 'cerrar-detalle' }));
    expect(screen.queryByText('detalle 9')).not.toBeInTheDocument();
  });
});
