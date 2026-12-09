import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const flags = vi.hoisted(() => ({ chat: true }));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ isFeatureEnabled: (f) => f === 'menu_chat' && flags.chat }),
}));
vi.mock('../../../services/chat.service.js', () => ({ chatService: { abrirTrabajo: vi.fn() } }));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { get: vi.fn(), cerrar: vi.fn(), volverAProgramado: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({
  default: ({ id, onClose }) => (<><p>detalle {id}</p><button onClick={onClose}>cerrar el detalle</button></>),
}));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({
  default: ({ onSaved, onClose }) => (
    <>
      <button onClick={onSaved}>guardar la ambulancia</button>
      <button onClick={onClose}>cerrar el alta de ambulancia</button>
    </>
  ),
}));
vi.mock('../../../pages/trabajos/TrabajoForm.jsx', () => ({
  default: ({ trabajo, onSaved, onClose }) => (trabajo ? (
    <>
      <button onClick={() => onSaved({ id: 1 })}>guardar la edición</button>
      <button onClick={onClose}>cerrar la edición</button>
    </>
  ) : (
    <>
      <button onClick={() => onSaved({})}>guardar alta sin id</button>
      <button onClick={onClose}>cerrar el alta</button>
    </>
  )),
}));

import { trabajosService } from '../../../services/trabajos.service.js';
import { chatService } from '../../../services/chat.service.js';
import TrabajoDetail from '../../../pages/trabajos/TrabajoDetail.jsx';
import { iniciarSesion, GESTOR, TECNICO, ADMIN } from '../../helpers/sesion.js';
import { montar } from '../../helpers/montar.jsx';

const lento = { timeout: 30000 };
const T0 = Date.UTC(2026, 9, 15, 8, 0);
const iso = (ms) => new Date(T0 + ms).toISOString();

const SOLO = {
  id: 301, estado: 'programada', solo_personal: true, mi_rol: 'responsable', detalle: true,
  fecha_inicio: iso(0), fecha_fin: iso(3600e3), horario_propio: true,
  responsables: [{ id: 20, nombre: 'Ana', apellidos: 'Ruiz' }], personal: [],
};
const FINALIZADA = {
  id: 302, estado: 'finalizada', vehiculo_alias: 'UVI-3', matricula: '3333CCC', mi_rol: null, detalle: true,
  fecha_inicio: iso(0), fecha_fin: iso(3600e3), inicio_real_at: iso(60e3), fin_servicio_at: iso(3000e3),
  progreso_fotos: { inicio: { completado: 7, total: 7 }, fin: { completado: 3, total: 5 } },
  responsables: [{ id: 21, nombre: 'Luis', apellidos: 'Gil' }], personal: [{ id: 31, nombre: 'Eva', apellidos: 'Gil' }],
};
const TRABAJO = {
  id: 1, identificador: 'TRB-2026-0002', nombre: 'Maratón', estado: 'activo', tipo: 'cobertura_evento',
  fecha_inicio: iso(0), fecha_fin: iso(2 * 86400e3), mi_rol: 'coordinador', puede_cerrar: false,
  coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }, { id: 51, nombre: 'Pablo', apellidos: 'Gil' }],
  evento_inicio: iso(3600e3), evento_fin: iso(7200e3),
  horario: [{ dia: '2026-10-15', tramos: [{ desde: '08:00', hasta: '14:00' }] }],
  asignaciones: [SOLO, FINALIZADA], usuarios: [{ id: 30, nombre: 'Eva', apellidos: 'Gil' }], evidencias: [],
};

const abrir = (url = '/trabajos/1') =>
  montar(<TrabajoDetail />, { ruta: url, auth: true });

describe('TrabajoDetail · acciones, errores y piezas', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    flags.chat = true;
    iniciarSesion(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO);
  });

  it('pinta evento, horario por días, coordinadores en plural y las ambulancias', lento, async () => {
    abrir();
    expect(await screen.findByTestId('evento-trabajo')).toBeInTheDocument();
    expect(screen.getByTestId('horario-trabajo')).toHaveTextContent('Horario por días');
    expect(screen.getByText('Coordinan')).toBeInTheDocument();
    expect(screen.getByText('Fotos inicio 7/7')).toBeInTheDocument();
    expect(screen.getByText('Fotos fin 3/5')).toBeInTheDocument();
    expect(screen.getByTestId('horario-propio')).toBeInTheDocument();
    expect(screen.getByText('Eva Gil', { selector: 'p.text-sm' })).toBeInTheDocument();
  });

  it('un tramo encadenado no enseña contador de fotos: las fotos son las de la salida', lento, async () => {
    const TRAMO = {
      ...FINALIZADA, id: 303, estado: 'programada', tramo_de: 302, raiz_identificador: 'TRB-2026-0001',
      progreso_fotos: { inicio: { completado: 0, total: 7 }, fin: { completado: 0, total: 5 } },
    };
    trabajosService.get.mockResolvedValue({ ...TRABAJO, asignaciones: [TRAMO] });
    abrir();
    expect(await screen.findByTestId('va-dentro-de-la-salida')).toHaveTextContent('TRB-2026-0001');
    expect(screen.queryByText(/Fotos inicio/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Fotos fin/)).not.toBeInTheDocument();
  });

  it('un error 403 al cargar avisa con su mensaje y vuelve; otro error, el genérico', lento, async () => {
    trabajosService.get.mockRejectedValue({ response: { status: 403 } });
    const { unmount } = abrir();
    expect(await screen.findByText('No tienes acceso a este trabajo')).toBeInTheDocument();
    unmount();

    trabajosService.get.mockRejectedValue(new Error('x'));
    abrir();
    expect(await screen.findByText('Error al cargar el trabajo')).toBeInTheDocument();
  });

  it('el chat: administración abre su pestaña y los errores se avisan', lento, async () => {
    const user = userEvent.setup({ delay: null });
    iniciarSesion(ADMIN);
    chatService.abrirTrabajo.mockRejectedValueOnce({ response: { status: 404 } })
      .mockRejectedValueOnce({ response: { data: { message: 'Chat caído' } } })
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce(88);
    abrir();
    await user.click(await screen.findByRole('button', { name: 'Chat' }));
    expect(await screen.findByText('No tienes acceso al chat de este trabajo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chat' }));
    expect(await screen.findByText('Chat caído')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chat' }));
    expect(await screen.findByText('No se pudo abrir el chat')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Chat' }));
    await waitFor(() => expect(screen.getByTestId('donde')).toHaveTextContent('/chat?vista=trabajos&c=88'));
  });

  it('cerrar con error: avisa, cierra el diálogo y recarga', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.get.mockResolvedValue({ ...TRABAJO, estado: 'pendiente_cierre', puede_cerrar: true });
    trabajosService.cerrar.mockRejectedValue({ response: { data: { message: 'Quedan abiertas' } } });
    abrir();
    await user.click(await screen.findByRole('button', { name: 'Cerrar trabajo' }));
    const botones = screen.getAllByRole('button', { name: 'Cerrar trabajo' });
    await user.click(botones[botones.length - 1]);
    expect(await screen.findByText('Quedan abiertas')).toBeInTheDocument();
    await waitFor(() => expect(trabajosService.get).toHaveBeenCalledTimes(2));
  });

  it('cerrar con error sin mensaje: texto genérico', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.get.mockResolvedValue({ ...TRABAJO, estado: 'pendiente_cierre', puede_cerrar: true });
    trabajosService.cerrar.mockRejectedValue(new Error('x'));
    abrir();
    await user.click(await screen.findByRole('button', { name: 'Cerrar trabajo' }));
    const botones = screen.getAllByRole('button', { name: 'Cerrar trabajo' });
    await user.click(botones[botones.length - 1]);
    expect(await screen.findByText('No se pudo cerrar el trabajo')).toBeInTheDocument();
  });

  it('«Volver a programado» con error avisa y recarga; cancelar el diálogo no hace nada', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.get.mockResolvedValue({ ...TRABAJO, volver_a_programado: {} });
    trabajosService.volverAProgramado.mockRejectedValueOnce({ response: { data: { message: 'Ya empezó' } } })
      .mockRejectedValueOnce(new Error('x'));
    abrir();
    await user.click(await screen.findByTestId('volver-a-programado'));
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(trabajosService.volverAProgramado).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('volver-a-programado'));
    const botones = screen.getAllByRole('button', { name: 'Volver a programado' });
    await user.click(botones[botones.length - 1]);
    expect(await screen.findByText('Ya empezó')).toBeInTheDocument();
    await user.click(screen.getByTestId('volver-a-programado'));
    const otros = screen.getAllByRole('button', { name: 'Volver a programado' });
    await user.click(otros[otros.length - 1]);
    expect(await screen.findByText('No se pudo volver a programado')).toBeInTheDocument();
  });

  it('el aviso con motivo se cierra con «Entendido»', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.get.mockResolvedValue({ ...TRABAJO, volver_a_programado: { motivo: 'Cambia la hora' } });
    abrir();
    await user.click(await screen.findByTestId('volver-a-programado'));
    expect(screen.getByTestId('motivo-volver')).toHaveTextContent('Cambia la hora');
    await user.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByTestId('motivo-volver')).not.toBeInTheDocument();
  });

  it('editar: guardar recarga y cerrar descarta', lento, async () => {
    const user = userEvent.setup({ delay: null });
    abrir();
    await user.click(await screen.findByRole('button', { name: 'Editar' }));
    await user.click(screen.getByRole('button', { name: 'cerrar la edición' }));
    expect(screen.queryByText('guardar la edición')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Editar' }));
    await user.click(screen.getByRole('button', { name: 'guardar la edición' }));
    await waitFor(() => expect(trabajosService.get).toHaveBeenCalledTimes(2));
  });

  it('añadir ambulancia: cerrar y guardar (recarga)', lento, async () => {
    const user = userEvent.setup({ delay: null });
    abrir();
    await user.click(await screen.findByRole('button', { name: '+ Añadir ambulancia o personal' }));
    await user.click(screen.getByRole('button', { name: 'cerrar el alta de ambulancia' }));
    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia o personal' }));
    await user.click(screen.getByRole('button', { name: 'guardar la ambulancia' }));
    await waitFor(() => expect(trabajosService.get).toHaveBeenCalledTimes(2));
  });

  it('a un técnico que va en una ambulancia de solo personal le sale «Tu servicio» con «Ver detalle»', lento, async () => {
    const user = userEvent.setup({ delay: null });
    iniciarSesion({ ...TECNICO, id: 20 });
    trabajosService.get.mockResolvedValue({
      ...TRABAJO, mi_rol: 'responsable',
      asignaciones: [{ ...SOLO, detalle: true, mi_rol: 'equipo', estado: 'programada', inicio_real_at: null }],
    });
    abrir();
    expect(await screen.findByText('Tu servicio')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ver detalle' }));
    expect(await screen.findByText('detalle 301')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'cerrar el detalle' }));
    await waitFor(() => expect(trabajosService.get).toHaveBeenCalledTimes(2));
  });

  it('abrir una ambulancia de la lista abre su detalle', lento, async () => {
    const user = userEvent.setup({ delay: null });
    abrir();
    await user.click(await screen.findByText('UVI-3'));
    expect(await screen.findByText('detalle 302')).toBeInTheDocument();
  });
});
