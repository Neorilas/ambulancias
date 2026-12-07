import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { permisosDe } from '../../helpers/permisosPorRol.js';

const yo = vi.hoisted(() => ({ roles: ['tecnico'] }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    user: { id: 5, roles: yo.roles, permissions: permisosDe(yo.roles) },
    hasPermission: (p) => yo.roles.includes('superadmin') || permisosDe(yo.roles).includes(p),
  }),
}));
vi.mock('../../../services/chat.service.js', () => ({
  chatService: {
    listar: vi.fn(), noLeidos: vi.fn(), abrirTrabajo: vi.fn(), abrirAdministracion: vi.fn(),
    mensajes: vi.fn(), participantes: vi.fn(), enviar: vi.fn(), leido: vi.fn(), difundir: vi.fn(),
  },
  EVENTO_CHAT: 'chat:no-leidos',
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn() },
}));

import { chatService } from '../../../services/chat.service.js';
import { usersService } from '../../../services/users.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import Chat from '../../../pages/chat/Chat.jsx';

const ADMON = {
  conversacion_id: null, tipo: 'administracion', titulo: 'Administración',
  ultimo_mensaje: null, no_leidos: 0,
};
const TRABAJO = {
  conversacion_id: 11, tipo: 'trabajo', trabajo_id: 3, titulo: 'Maratón',
  fecha_inicio: '2026-12-06T08:00:00Z', fecha_fin: '2026-12-06T15:00:00Z', estado: 'activo',
  ultimo_mensaje: { texto: 'Quedamos a las 7', autor: 'Ana Ruiz', created_at: '2026-12-06T06:00:00Z' },
  no_leidos: 2,
};

function montar(url = '/chat') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}><Chat /></MemoryRouter>
    </NotificationProvider>
  );
}

describe('Chat', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    yo.roles = ['tecnico'];
    chatService.listar.mockResolvedValue([ADMON, TRABAJO]);
    chatService.mensajes.mockResolvedValue({ mensajes: [], hay_mas: false });
    chatService.leido.mockResolvedValue();
    chatService.participantes.mockResolvedValue([]);
    usersService.list.mockResolvedValue({ data: [] });
  });

  it('técnico: «Administración» arriba, luego sus trabajos con fechas y no leídos; sin pestañas', async () => {
    montar();
    const filas = await screen.findAllByRole('listitem');
    expect(filas).toHaveLength(2);
    expect(within(filas[0]).getByText('Administración')).toBeInTheDocument();
    expect(within(filas[1]).getByText('Maratón')).toBeInTheDocument();
    expect(within(filas[1]).getByText(/Ana Ruiz: Quedamos a las 7/)).toBeInTheDocument();
    expect(within(filas[1]).getByLabelText('2 sin leer')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mensaje a todos' })).not.toBeInTheDocument();
    expect(chatService.listar).toHaveBeenCalledWith(undefined);
  });

  it('técnico: pinchar «Administración» sin conversación la crea y la abre', async () => {
    chatService.abrirAdministracion.mockResolvedValue(40);
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('button', { name: /Administración/ }));
    expect(chatService.abrirAdministracion).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(chatService.mensajes).toHaveBeenCalledWith(40));
  });

  it('Administración: tres pestañas, «Mensaje a todos», y cada pestaña pide su vista', async () => {
    yo.roles = ['gestor'];
    chatService.listar.mockResolvedValue([]);
    const user = userEvent.setup();
    montar();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map(t => t.textContent)).toEqual(['Individuales', 'Trabajos', 'Archivados']);
    expect(screen.getByRole('button', { name: 'Mensaje a todos' })).toBeInTheDocument();
    await waitFor(() => expect(chatService.listar).toHaveBeenCalledWith('administracion'));
    await user.click(tabs[2]);
    await waitFor(() => expect(chatService.listar).toHaveBeenCalledWith('archivados'));
    expect(await screen.findByText('No hay chats archivados')).toBeInTheDocument();
  });

  it('conversación cerrada: franja de solo lectura y sin caja de texto', async () => {
    yo.roles = ['administrador'];
    chatService.listar.mockResolvedValue([]);
    chatService.mensajes.mockResolvedValue({
      mensajes: [{ id: 1, texto: 'Hasta luego', autor: 'Ana Ruiz', propio: false, created_at: '2026-12-05T10:00:00Z' }],
      hay_mas: false,
      conversacion: { id: 11, tipo: 'trabajo', titulo: 'Maratón', puede_escribir: false, solo_lectura: true, se_borra_at: '2026-12-12T10:00:00Z' },
    });
    montar('/chat?vista=archivados&c=11');
    expect(await screen.findByText('Hasta luego')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Trabajo cerrado: solo lectura · se borra el 12\/12\/2026/);
    expect(screen.queryByLabelText('Mensaje')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar' })).not.toBeInTheDocument();
    // lo leído se marca
    await waitFor(() => expect(chatService.leido).toHaveBeenCalledWith(11, 1));
  });

  it('conversación abierta: se escribe y el mensaje aparece; si falla, el texto se queda', async () => {
    chatService.mensajes.mockResolvedValue({
      mensajes: [], hay_mas: false,
      conversacion: { id: 11, tipo: 'trabajo', titulo: 'Maratón', puede_escribir: true, solo_lectura: false },
    });
    chatService.enviar
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValueOnce({ id: 9, texto: 'Voy para allá', autor: 'Yo', propio: true, created_at: '2026-12-06T07:00:00Z' });
    const user = userEvent.setup();
    montar('/chat?c=11');
    const caja = await screen.findByLabelText('Mensaje');
    await user.type(caja, 'Voy para allá');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(chatService.enviar).toHaveBeenCalledTimes(1));
    expect(caja).toHaveValue('Voy para allá');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('Voy para allá', { selector: 'p' })).toBeInTheDocument();
    await waitFor(() => expect(caja).toHaveValue(''));
  });

  it('cabecera: «N participantes» se despliega con la lista y se pliega', async () => {
    chatService.mensajes.mockResolvedValue({
      mensajes: [], hay_mas: false,
      conversacion: { id: 11, tipo: 'trabajo', titulo: 'Maratón', puede_escribir: true, solo_lectura: false },
    });
    chatService.participantes.mockResolvedValue([
      { id: 5, nombre: 'Ana Ruiz', detalle: 'Coordinador · SVB-1', administracion: false, tu: true },
      { id: 7, nombre: 'Pepe Sol', detalle: 'SVB-1', administracion: false, tu: false },
      { id: null, nombre: 'Administración', detalle: null, administracion: true, tu: false },
    ]);
    const user = userEvent.setup();
    montar('/chat?c=11');
    const boton = await screen.findByRole('button', { name: /3 participantes/ });
    expect(chatService.participantes).toHaveBeenCalledWith(11);
    expect(boton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Participantes' })).not.toBeInTheDocument();
    await user.click(boton);
    const lista = await screen.findByRole('list', { name: 'Participantes' });
    expect(within(lista).getAllByRole('listitem')).toHaveLength(3);
    expect(within(lista).getByText('Coordinador · SVB-1')).toBeInTheDocument();
    expect(within(lista).getByText('(tú)')).toBeInTheDocument();
    expect(within(lista).getByText('Administración')).toBeInTheDocument();
    await user.click(boton);
    expect(screen.queryByRole('list', { name: 'Participantes' })).not.toBeInTheDocument();
  });

  it('sin participantes (error o sin acceso) no hay contador', async () => {
    chatService.mensajes.mockResolvedValue({
      mensajes: [], hay_mas: false,
      conversacion: { id: 11, tipo: 'trabajo', titulo: 'Maratón', puede_escribir: true, solo_lectura: false },
    });
    chatService.participantes.mockRejectedValue({ response: { status: 404 } });
    montar('/chat?c=11');
    await screen.findByLabelText('Mensaje');
    await waitFor(() => expect(chatService.participantes).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /participante/ })).not.toBeInTheDocument();
  });

  it('404 en la conversación: «Ya no tienes acceso a este chat»', async () => {
    chatService.mensajes.mockRejectedValue({ response: { status: 404 } });
    montar('/chat?c=99');
    expect(await screen.findByText('Ya no tienes acceso a este chat')).toBeInTheDocument();
  });

  it('el buscador abre el chat individual de un empleado o de otro administrador, nunca el de uno mismo', async () => {
    yo.roles = ['administrador'];
    chatService.listar.mockResolvedValue([]);
    chatService.abrirAdministracion.mockResolvedValue(40);
    chatService.mensajes.mockResolvedValue({ mensajes: [], hay_mas: false, conversacion: { id: 40, tipo: 'administracion', titulo: 'Gema Paz', puede_escribir: true, solo_lectura: false } });
    chatService.participantes.mockResolvedValue([]);
    usersService.list.mockResolvedValue({ data: [
      { id: 1, nombre: 'Ana', apellidos: 'Ruiz', activo: true, roles: [] },
      { id: 3, nombre: 'Gema', apellidos: 'Paz', activo: true, roles: ['gestor'] },
      { id: 5, nombre: 'Yo', apellidos: 'Mismo', activo: true, roles: ['administrador'] },
    ] });
    const user = userEvent.setup();
    montar();
    const buscador = await screen.findByLabelText('Buscar empleado para iniciar un chat');
    await user.type(buscador, 'mism');
    expect(await screen.findByText('Ningún empleado coincide')).toBeInTheDocument();
    await user.clear(buscador);
    await user.type(buscador, 'gema');
    await user.click(await screen.findByRole('button', { name: /Gema Paz/ }));
    await waitFor(() => expect(chatService.abrirAdministracion).toHaveBeenCalledWith(3));
    await user.type(buscador, 'ana');
    await user.click(await screen.findByRole('button', { name: /Ana Ruiz/ }));
    await waitFor(() => expect(chatService.abrirAdministracion).toHaveBeenCalledWith(1));
  });

  it('«Mensaje a todos» cuenta a todos los activos (admins también) menos a uno mismo y pide confirmación antes de enviar', async () => {
    yo.roles = ['superadmin'];
    chatService.listar.mockResolvedValue([]);
    usersService.list.mockResolvedValue({ data: [
      { id: 1, activo: true, roles: [], administracion_chat: 0 }, { id: 2, activo: true, roles: ['tecnico'], administracion_chat: 0 },
      { id: 3, activo: true, roles: ['gestor'], administracion_chat: 1 }, { id: 4, activo: false, roles: [], administracion_chat: 0 },
      { id: 5, activo: true, roles: ['superadmin'], administracion_chat: 1 },
    ] });
    chatService.difundir.mockResolvedValue(2);
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByRole('button', { name: 'Mensaje a todos' }));
    expect(await screen.findByText('Le llegará a 3 personas')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Mensaje para todos'), 'Reunión mañana');
    await user.click(screen.getByRole('button', { name: 'Enviar a todos' }));
    expect(chatService.difundir).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(chatService.difundir).toHaveBeenCalledWith('Reunión mañana'));
  });
});
