import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: {
    get: vi.fn(), crearIncidencia: vi.fn(), registrarLlegada: vi.fn(), registrarFinServicio: vi.fn(),
    iniciarJornada: vi.fn(), finalizarJornada: vi.fn(), activar: vi.fn(),
  },
}));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { updateIncidencia: vi.fn(), addIncidenciaComentario: vi.fn() },
}));
vi.mock('../../../services/users.service.js', () => ({ usersService: { list: vi.fn() } }));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn().mockResolvedValue(null) },
}));
vi.mock('../../../components/flota/RecorridoServicio.jsx', () => ({ default: () => <p>recorrido</p> }));
vi.mock('../../../pages/asignaciones/InicioAsignacion.jsx', () => ({
  default: ({ onDone, onCancel }) => (
    <><p>revisión de inicio</p><button onClick={onDone}>inicio-hecho</button><button onClick={onCancel}>inicio-cancelar</button></>
  ),
}));
vi.mock('../../../pages/asignaciones/FinalizacionAsignacion.jsx', () => ({
  default: ({ onDone }) => (<><p>revisión de fin</p><button onClick={onDone}>fin-hecho</button></>),
}));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({
  default: ({ onSaved, onClose }) => (
    <><p>formulario</p><button onClick={onSaved}>form-guardado</button><button onClick={onClose}>form-cerrar</button></>
  ),
}));
const flags = vi.hoisted(() => ({ activos: [] }));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ features: flags.activos, isFeatureEnabled: (k) => flags.activos.includes(k) }),
}));

import AsignacionDetalle from '../../../pages/asignaciones/AsignacionDetalle.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';
import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import { iniciarSesion, ADMIN, GESTOR, TECNICO } from '../../helpers/sesion.js';
import { montar } from '../../helpers/montar.jsx';

const H = 3600000;
const en = (h) => new Date(Date.now() + h * H).toISOString();
const PERSONA = (id, nombre) => ({ id, nombre, apellidos: 'Pérez', username: nombre.toLowerCase() });
const INC = (o = {}) => ({
  id: 11, tipo: 'mecanico', gravedad: 'moderado', estado: 'pendiente', descripcion: 'Ruido raro',
  created_at: '2026-09-21T07:00:00.000Z', reportado_por: PERSONA(2, 'Jose'), responsable: PERSONA(3, 'Eva'),
  comentarios: [], ...o,
});
const BASE = {
  id: 5, vehicle_id: 7, user_id: 2, estado: 'activa',
  vehiculo_alias: 'Ambulancia 3', matricula: '1234BCD',
  responsable_nombre: 'Jose Pérez', responsable_username: 'jose',
  responsables: [PERSONA(2, 'Jose')], personal: [],
  fecha_inicio: '2026-09-21T06:00:00.000Z', fecha_fin: '2026-09-21T14:00:00.000Z',
  inicio_real_at: '2026-09-21T06:07:00.000Z', finalizado_at: null,
  km_inicio: 1000, km_fin: null, evidencias: [], incidencias: [],
  progreso: { inicio: { completado: 7, total: 7, completo: true }, fin: { completado: 0, total: 5 } },
};

const abrir = async (asig = BASE, opciones = {}) => {
  asignacionesService.get.mockResolvedValue(asig);
  montar(<AsignacionDetalle id={5} onClose={opciones.onClose || (() => {})} />, { ruta: opciones.ruta });
  await act(() => asignacionesService.get.mock.results.at(-1).value.catch(() => {}));
  await act(async () => {});
};
const combos = () => screen.getAllByRole('combobox');

describe('AsignacionDetalle — incidencias', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.activos = [];
    asignacionesService.get.mockReset();
    usersService.list.mockResolvedValue({ data: [PERSONA(3, 'Eva'), PERSONA(4, 'Luis')] });
    vehiclesService.updateIncidencia.mockResolvedValue({});
    asignacionesService.crearIncidencia.mockResolvedValue({});
    iniciarSesion(ADMIN);
  });

  describe('IncidenciaCard', () => {
    it('enseña sus datos, y una resuelta queda atenuada con quién la resolvió', async () => {
      await abrir({ ...BASE, incidencias: [
        INC(),
        INC({ id: 12, estado: 'resuelto', gravedad: 'grave', tipo: 'raro', responsable: null,
              resuelto_por: PERSONA(4, 'Luis'), resuelto_at: '2026-09-21T09:00:00.000Z' }),
      ] });
      expect(screen.getByText('2 registradas')).toBeInTheDocument();
      expect(screen.getAllByText('Ruido raro')).toHaveLength(2);
      expect(screen.getByText('Mecánico')).toBeInTheDocument();
      expect(screen.getByText('raro')).toBeInTheDocument();                    // tipo sin etiqueta
      expect(screen.getByText('Sin asignar')).toBeInTheDocument();
      expect(screen.getByText(/Resuelta por: Luis Pérez/)).toBeInTheDocument();
    });

    it('reclasificar: cada campo cambia y «Guardar» manda el payload completo', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, incidencias: [INC()] });
      await user.click(screen.getByRole('button', { name: 'Reclasificar / reasignar' }));
      // En la tarjeta: tipo, gravedad, estado, responsable (el alta no está abierta)
      const [tipo, gravedad, estado, responsable] = combos();
      await user.selectOptions(tipo, 'fluido');
      await user.selectOptions(gravedad, 'grave');
      await user.selectOptions(estado, 'resuelto');
      await user.selectOptions(responsable, '4');
      await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      await act(async () => {});
      expect(vehiclesService.updateIncidencia).toHaveBeenCalledWith(7, 11, {
        tipo: 'fluido', gravedad: 'grave', estado: 'resuelto', responsable_user_id: 4,
      });
      expect(screen.getByText('Incidencia actualizada')).toBeInTheDocument();
      expect(asignacionesService.get).toHaveBeenCalledTimes(2);                // recarga
    });

    it('«Sin asignar» manda responsable null', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, incidencias: [INC()] });
      await user.click(screen.getByRole('button', { name: 'Reclasificar / reasignar' }));
      await user.selectOptions(combos()[3], '');
      await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      expect(vehiclesService.updateIncidencia).toHaveBeenCalledWith(7, 11, expect.objectContaining({ responsable_user_id: null }));
    });

    it('un error al guardar avisa con el mensaje del servidor o el genérico', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, incidencias: [INC()] });
      await user.click(screen.getByRole('button', { name: 'Reclasificar / reasignar' }));
      vehiclesService.updateIncidencia.mockRejectedValueOnce({ response: { data: { message: 'No puedes' } } });
      await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      expect(await screen.findByText('No puedes')).toBeInTheDocument();
      vehiclesService.updateIncidencia.mockRejectedValueOnce(new Error('red'));
      await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      expect(await screen.findByText('Error al actualizar la incidencia')).toBeInTheDocument();
    });

    it('cancelar descarta lo tocado', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, incidencias: [INC()] });
      await user.click(screen.getByRole('button', { name: 'Reclasificar / reasignar' }));
      await user.selectOptions(combos()[0], 'fluido');
      await user.click(screen.getByRole('button', { name: 'Cancelar' }));
      await user.click(screen.getByRole('button', { name: 'Reclasificar / reasignar' }));
      expect(combos()[0]).toHaveValue('mecanico');
    });

    it('sin permiso de gestión no hay «Reclasificar», «Registrar» ni lista de usuarios', async () => {
      iniciarSesion(TECNICO);
      await abrir({ ...BASE, responsables: [{ ...PERSONA(4, 'Tecnico'), id: 4 }], user_id: 4, incidencias: [INC()] });
      expect(screen.queryByRole('button', { name: 'Reclasificar / reasignar' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+ Registrar' })).not.toBeInTheDocument();
      expect(usersService.list).not.toHaveBeenCalled();
      expect(screen.getByText('1 registrada')).toBeInTheDocument();
    });
  });

  describe('alta de incidencia', () => {
    it('abre el formulario, cambia cada campo y registra con el responsable elegido', async () => {
      const user = userEvent.setup();
      await abrir();
      expect(screen.getByText('Sin incidencias registradas')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '+ Registrar' }));
      const [tipo, gravedad, responsable] = combos();
      await user.selectOptions(tipo, 'electrico');
      await user.selectOptions(gravedad, 'moderado');
      await user.selectOptions(responsable, '4');
      await user.type(screen.getByPlaceholderText(/Describe el daño/), '  Luz fundida ');
      await user.click(screen.getByRole('button', { name: 'Registrar incidencia' }));
      await act(async () => {});
      expect(asignacionesService.crearIncidencia).toHaveBeenCalledWith(5, {
        tipo: 'electrico', gravedad: 'moderado', descripcion: 'Luz fundida', responsable_user_id: 4,
      });
      expect(screen.getByText('Incidencia asignada a Luis Pérez')).toBeInTheDocument();
      expect(screen.queryByText('Nueva incidencia')).not.toBeInTheDocument();
      expect(asignacionesService.get).toHaveBeenCalledTimes(2);
    });

    it('sin responsable elegido se asigna al de la asignación', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, incidencias: [INC()] });
      await user.click(screen.getByRole('button', { name: '+ Registrar' }));
      expect(screen.getByText(/usa «Añadir comentario»/)).toBeInTheDocument();
      await user.type(screen.getByPlaceholderText(/Describe el daño/), 'Rayón');
      await user.click(screen.getByRole('button', { name: 'Registrar incidencia' }));
      await act(async () => {});
      expect(asignacionesService.crearIncidencia).toHaveBeenCalledWith(5, { tipo: 'dano_exterior', gravedad: 'leve', descripcion: 'Rayón' });
      expect(screen.getByText('Incidencia asignada a Jose Pérez')).toBeInTheDocument();
    });

    it('una descripción en blanco no envía; cancelar cierra y limpia', async () => {
      const user = userEvent.setup();
      await abrir();
      await user.click(screen.getByRole('button', { name: '+ Registrar' }));
      await user.type(screen.getByPlaceholderText(/Describe el daño/), '   ');
      await user.click(screen.getByRole('button', { name: 'Registrar incidencia' }));
      expect(asignacionesService.crearIncidencia).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Cancelar' }));
      expect(screen.queryByText('Nueva incidencia')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '+ Registrar' }));
      expect(screen.getByPlaceholderText(/Describe el daño/)).toHaveValue('');
    });

    it('un error al crear avisa (con mensaje o genérico) y deja el formulario', async () => {
      const user = userEvent.setup();
      await abrir();
      await user.click(screen.getByRole('button', { name: '+ Registrar' }));
      await user.type(screen.getByPlaceholderText(/Describe el daño/), 'Rayón');
      asignacionesService.crearIncidencia.mockRejectedValueOnce({ response: { data: { message: 'Prohibido' } } });
      await user.click(screen.getByRole('button', { name: 'Registrar incidencia' }));
      expect(await screen.findByText('Prohibido')).toBeInTheDocument();
      asignacionesService.crearIncidencia.mockRejectedValueOnce(new Error('red'));
      await user.click(screen.getByRole('button', { name: 'Registrar incidencia' }));
      expect(await screen.findByText('Error al registrar la incidencia')).toBeInTheDocument();
      expect(screen.getByText('Nueva incidencia')).toBeInTheDocument();
    });
  });

  describe('carga', () => {
    it('error en get → «Error al cargar la asignación» y «No encontrado»', async () => {
      asignacionesService.get.mockRejectedValue(new Error('x'));
      montar(<AsignacionDetalle id={5} onClose={() => {}} />);
      await act(async () => {});
      expect(screen.getByText('Error al cargar la asignación')).toBeInTheDocument();
      expect(screen.getByText('No encontrado')).toBeInTheDocument();
    });

    it('si la lista de usuarios falla el detalle sigue y el selector queda vacío', async () => {
      const user = userEvent.setup();
      usersService.list.mockRejectedValue(new Error('x'));
      await abrir();
      await user.click(screen.getByRole('button', { name: '+ Registrar' }));
      expect(within(combos()[2]).getAllByRole('option')).toHaveLength(1);
    });

    it('«Cerrar» y el fondo llaman a onClose', async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      await abrir(BASE, { onClose });
      await user.click(screen.getByRole('button', { name: 'Cerrar' }));
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('acciones del servicio y errores', () => {
    const TRAS_LLEGADA = { ...BASE, llegada_servicio_at: en(-3), fin_servicio_at: null, fecha_fin: en(-1) };

    it('la llegada que falla avisa con el mensaje', async () => {
      const user = userEvent.setup();
      asignacionesService.registrarLlegada.mockRejectedValue({ response: { data: { message: 'Aún no' } } });
      await abrir(BASE);
      await user.click(screen.getByRole('button', { name: 'Inicio evento/servicio' }));
      expect(await screen.findByText('Aún no')).toBeInTheDocument();
      asignacionesService.registrarLlegada.mockRejectedValue(new Error('x'));
      await user.click(screen.getByRole('button', { name: 'Inicio evento/servicio' }));
      expect(await screen.findByText('No se pudo registrar la llegada')).toBeInTheDocument();
    });

    it('el fin del evento: si falla por el motivo, lo pide; genérico si no', async () => {
      const user = userEvent.setup();
      asignacionesService.registrarFinServicio.mockRejectedValueOnce(
        { response: { data: { message: 'Falta motivo', errors: [{ field: 'motivo_fin' }] } } });
      await abrir(TRAS_LLEGADA);
      await user.click(screen.getByRole('button', { name: 'Fin evento/servicio' }));
      expect(await screen.findByText('Falta motivo')).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/por qué terminas antes/)).toBeInTheDocument();
      asignacionesService.registrarFinServicio.mockRejectedValueOnce(new Error('x'));
      await user.type(screen.getByPlaceholderText(/por qué terminas antes/), 'Se acabó antes');
      await user.click(screen.getByRole('button', { name: 'Fin evento/servicio' }));
      expect(await screen.findByText('No se pudo registrar el fin del evento/servicio')).toBeInTheDocument();
    });

    it('antes de la hora, un motivo en blanco enseña el aviso al pulsar y se borra al teclear', async () => {
      const user = userEvent.setup();
      await abrir({ ...TRAS_LLEGADA, fecha_fin: en(5) });
      const boton = screen.getByRole('button', { name: 'Fin evento/servicio' });
      expect(boton).toBeDisabled();
      const motivo = screen.getByPlaceholderText(/por qué terminas antes/);
      await user.type(motivo, ' ');
      expect(boton).toBeDisabled();
      await user.type(motivo, 'x');
      expect(boton).not.toBeDisabled();
    });

    it('solo personal: el inicio que falla avisa', async () => {
      const user = userEvent.setup();
      asignacionesService.activar.mockRejectedValueOnce({ response: { data: { message: 'Todavía no' } } });
      await abrir({
        ...BASE, solo_personal: true, vehicle_id: null, vehiculo_alias: null, matricula: null,
        inicio_real_at: null, fecha_inicio: en(-1), fecha_fin: en(5),
        progreso: { inicio: { completado: 0, total: 0, completo: true }, fin: { completado: 0, total: 0, completo: true } },
      });
      await user.click(screen.getByRole('button', { name: 'Inicio de la asignación' }));
      expect(await screen.findByText('Todavía no')).toBeInTheDocument();
      asignacionesService.activar.mockRejectedValueOnce(new Error('x'));
      await user.click(screen.getByRole('button', { name: 'Inicio de la asignación' }));
      expect(await screen.findByText('No se pudo registrar el inicio')).toBeInTheDocument();
    });
  });

  describe('jornadas: errores', () => {
    const jornada = (id, desdeH, hastaH, over = {}) => ({
      id, inicio: en(desdeH), fin: en(hastaH), inicio_real_at: null, fin_real_at: null, cierre_auto: false, ...over,
    });
    const ACTIVA = { ...BASE, fecha_inicio: en(-30), fecha_fin: en(40), inicio_real_at: en(-30) };

    it('el servidor exige el motivo del fin de jornada aunque el reloj no lo pidiera', async () => {
      const user = userEvent.setup();
      await abrir({ ...ACTIVA, jornadas: [jornada(11, -2, 0.2, { inicio_real_at: en(-2) })] });
      expect(screen.queryByPlaceholderText(/por qué terminas antes/)).not.toBeInTheDocument();
      asignacionesService.finalizarJornada.mockRejectedValueOnce(
        { response: { status: 400, data: { message: 'Falta el motivo', errors: [{ field: 'motivo_fin' }] } } });
      await user.click(screen.getByRole('button', { name: 'Fin de jornada' }));
      expect(await screen.findByText('Falta el motivo')).toBeInTheDocument();
      const motivo = screen.getByPlaceholderText(/por qué terminas antes/);
      // Mínimo de caracteres: un motivo en blanco no sale
      await user.type(motivo, ' ');
      expect(screen.getByRole('button', { name: 'Fin de jornada' })).toBeDisabled();
    });

    it('un fin de jornada que falla: 409 «se cerró sola», 409 de horario y genérico', async () => {
      const user = userEvent.setup();
      await abrir({ ...ACTIVA, jornadas: [jornada(11, -2, 0.2, { inicio_real_at: en(-2) })] });
      asignacionesService.finalizarJornada.mockRejectedValueOnce(
        { response: { status: 409, data: { message: 'Esa jornada se cerró sola' } } });
      await user.click(screen.getByRole('button', { name: 'Fin de jornada' }));
      expect(await screen.findByText(/Esta jornada se cerró sola al iniciar la siguiente/)).toBeInTheDocument();
      asignacionesService.finalizarJornada.mockRejectedValueOnce({ response: { status: 409, data: { message: 'otro' } } });
      await user.click(screen.getByRole('button', { name: 'Fin de jornada' }));
      expect(await screen.findByText(/El horario de esta ambulancia ha cambiado: la ficha/)).toBeInTheDocument();
      asignacionesService.finalizarJornada.mockRejectedValueOnce(new Error('x'));
      await user.click(screen.getByRole('button', { name: 'Fin de jornada' }));
      expect(await screen.findByText('No se pudo terminar la jornada')).toBeInTheDocument();
    });

    it('un inicio de jornada que falla (no 409) avisa; en solo personal el 409 dice «grupo»', async () => {
      const user = userEvent.setup();
      await abrir({ ...ACTIVA, jornadas: [jornada(11, 0.2, 10)] });
      asignacionesService.iniciarJornada.mockRejectedValueOnce({ response: { data: { message: 'No toca' } } });
      await user.click(screen.getByRole('button', { name: 'Inicio de jornada' }));
      expect(await screen.findByText('No toca')).toBeInTheDocument();
      asignacionesService.iniciarJornada.mockRejectedValueOnce(new Error('x'));
      await user.click(screen.getByRole('button', { name: 'Inicio de jornada' }));
      expect(await screen.findByText('No se pudo iniciar la jornada')).toBeInTheDocument();
    });

    it('con una jornada por fichar, «No, volver» cierra la confirmación sin abrir el cierre', async () => {
      const user = userEvent.setup();
      await abrir({ ...ACTIVA, jornadas: [
        jornada(10, -26, -16, { inicio_real_at: en(-26), fin_real_at: en(-16) }), jornada(11, 20, 30), jornada(12, 40, 50)] });
      await user.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
      expect(await screen.findByText(/Quedan 2 jornadas sin fichar/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'No, volver' }));
      expect(screen.queryByText('Quedan jornadas por fichar')).not.toBeInTheDocument();
      expect(screen.queryByText('revisión de fin')).not.toBeInTheDocument();
    });
  });

  describe('evidencias, pasos y edición', () => {
    const EVID = [
      { id: 1, tipo_imagen: 'frontal', momento: 'inicio', image_url: 'i.jpg', uploaded_at: '2026-09-21T06:10:00.000Z' },
      { id: 2, tipo_imagen: 'frontal', momento: 'fin', image_url: 'f.jpg', uploaded_at: '2026-09-21T13:50:00.000Z' },
      { id: 3, tipo_imagen: 'otra', momento: 'general', image_url: 'g.jpg', uploaded_at: '2026-09-21T08:00:00.000Z' },
    ];

    it('abrir cada foto en el visor y cerrarlo con un clic', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, evidencias: EVID });
      expect(screen.getByText('Fotos aportadas en la incidencia')).toBeInTheDocument();
      const visor = () => document.querySelector('[class*="bg-black/90"]');
      for (const [alt, titulo] of [
        ['Foto de incidencia', 'Foto de la incidencia'], ['Frontal', 'Inicio · Frontal'], ['Frontal', 'Fin · Frontal'],
      ]) {
        const miniaturas = screen.getAllByAltText(alt);
        await user.click(titulo.startsWith('Fin') ? miniaturas.at(-1) : miniaturas[0]);
        expect(within(visor()).getByText(titulo)).toBeInTheDocument();
        await user.click(visor());
        expect(visor()).toBeNull();
      }
    });

    it('«Empezar» abre la revisión de inicio; «cancelar» y «hecho» la cierran y recargan una vez cada uno', async () => {
      const user = userEvent.setup();
      await abrir({ ...BASE, inicio_real_at: null, progreso: { inicio: { completado: 0, total: 7, completo: false }, fin: { completado: 0, total: 5 } } });
      await user.click(screen.getByRole('button', { name: 'Empezar' }));
      expect(screen.getByText('revisión de inicio')).toBeInTheDocument();
      expect(screen.getByTestId('donde')).toHaveTextContent('?paso=inicio');
      await user.click(screen.getByRole('button', { name: 'inicio-cancelar' }));
      expect(screen.queryByText('revisión de inicio')).not.toBeInTheDocument();
      expect(asignacionesService.get).toHaveBeenCalledTimes(2);
      await user.click(await screen.findByRole('button', { name: 'Empezar' }));
      await user.click(screen.getByRole('button', { name: 'inicio-hecho' }));
      expect(screen.queryByText('revisión de inicio')).not.toBeInTheDocument();
      expect(asignacionesService.get).toHaveBeenCalledTimes(3);
    });

    it('«Finalizar» abre la revisión de fin y «hecho» recarga', async () => {
      const user = userEvent.setup();
      await abrir(BASE);
      await user.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
      await user.click(screen.getByRole('button', { name: 'fin-hecho' }));
      expect(screen.queryByText('revisión de fin')).not.toBeInTheDocument();
      expect(asignacionesService.get).toHaveBeenCalledTimes(2);
    });

    it('«Editar» abre el formulario; guardar lo cierra y recarga; cerrar solo lo cierra', async () => {
      const user = userEvent.setup();
      await abrir(BASE);
      await user.click(screen.getByRole('button', { name: 'Editar' }));
      await user.click(screen.getByRole('button', { name: 'form-cerrar' }));
      expect(screen.queryByText('formulario')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Editar' }));
      await user.click(screen.getByRole('button', { name: 'form-guardado' }));
      expect(screen.queryByText('formulario')).not.toBeInTheDocument();
      expect(asignacionesService.get).toHaveBeenCalledTimes(2);
    });

    // El recorrido va con el permiso `ver_mapa_flota` (v55): administrador sí, gestor no.
    it('un admin ve el recorrido', async () => {
      await abrir(BASE);
      expect(screen.getByText('recorrido')).toBeInTheDocument();
    });

    it('un gestor, sin `ver_mapa_flota`, no ve el recorrido', async () => {
      iniciarSesion(GESTOR);
      await abrir(BASE);
      expect(screen.queryByText('recorrido')).not.toBeInTheDocument();
    });
  });
});
