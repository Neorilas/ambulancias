import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';

// El botón «Chat» depende del flag `menu_chat` (apagado por defecto aquí)
const flags = vi.hoisted(() => ({ chat: false }));
vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ isFeatureEnabled: (f) => f === 'menu_chat' && flags.chat }),
}));
vi.mock('../../../services/chat.service.js', () => ({
  chatService: { abrirTrabajo: vi.fn() },
}));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: {
    get: vi.fn(), cerrar: vi.fn(), volverAProgramado: vi.fn(),
    // Modelo v25 (TrabajoV25)
    activarVehiculo: vi.fn(), activar: vi.fn(), finalize: vi.fn(),
  },
}));
// Las fotos y el cierre de un vehículo v25 son las pantallas de antes de la
// fase 4, recuperadas tal cual: aquí solo importa que se abren.
vi.mock('../../../pages/trabajos/InicioTrabajo.jsx', () => ({
  default: ({ vehicleIdFilter }) => <p>fotos de inicio del vehículo {vehicleIdFilter}</p>,
}));
vi.mock('../../../pages/trabajos/Finalizacion.jsx', () => ({
  default: ({ vehicleId }) => <p>cierre del vehículo {vehicleId}</p>,
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
// La operación de cada ambulancia tiene sus propios tests: aquí solo importa
// cuál se abre.
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({
  default: ({ id, desdeTrabajo, onClose }) => (
    <>
      <p>detalle {id}{desdeTrabajo ? ' desde trabajo' : ''}</p>
      <button onClick={onClose}>cerrar el detalle</button>
    </>
  ),
}));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({
  default: ({ trabajo }) => <p>alta de ambulancia en {trabajo.nombre}</p>,
}));
// El formulario tiene sus propios tests: aquí solo importa que el alta que se
// abre desde la ficha («Añadir otro trabajo») lleva al trabajo nuevo.
vi.mock('../../../pages/trabajos/TrabajoForm.jsx', () => ({
  default: ({ trabajo, onSaved }) => (trabajo ? null : (
    <button onClick={() => onSaved({ id: 2 })}>guardar el alta</button>
  )),
}));

import { trabajosService }      from '../../../services/trabajos.service.js';
import { chatService }          from '../../../services/chat.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { AuthProvider }         from '../../../context/AuthContext.jsx';
import { PREFIJO }              from '../../../utils/sessionStorage.js';
import TrabajoDetail            from '../../../pages/trabajos/TrabajoDetail.jsx';

const T0 = Date.now();
const iso = (ms) => new Date(T0 + ms).toISOString();

// Lo que manda el backend a quien lleva la ambulancia A: la suya entera; de B,
// solo cuál es y quién va (vistaParaUsuario).
const MIA = {
  id: 201, vehicle_id: 7, estado: 'activa', mi_rol: 'responsable', detalle: true,
  vehiculo_alias: 'UVI-1', matricula: '7777AAA', fecha_inicio: iso(-3600e3), fecha_fin: iso(3600e3),
  inicio_real_at: iso(-3000e3), llegada_servicio_at: null, fin_servicio_at: null,
  progreso_fotos: { inicio: { completado: 7, total: 7, completo: true }, fin: { completado: 0, total: 5, completo: false } },
  responsables: [{ id: 20, nombre: 'Ana', apellidos: 'Ruiz' }], personal: [{ id: 30, nombre: 'Eva', apellidos: 'Gil' }],
};
const AJENA = {
  id: 202, vehicle_id: 8, vehiculo_alias: 'SVB-2', matricula: '8888BBB', mi_rol: null, detalle: false,
  responsables: [{ id: 21, nombre: 'Luis', apellidos: 'Gil' }], personal: [],
};
const TRABAJO = {
  id: 1, identificador: 'TRB-2026-0002', nombre: 'Maratón', estado: 'activo', tipo: 'cobertura_evento',
  descripcion: 'Cobertura de la carrera', ubicacion: 'Retiro',
  fecha_inicio: iso(-3600e3), fecha_fin: iso(3600e3),
  coordinador_user_id: 50, coordinador: { id: 50, nombre: 'Carla', apellidos: 'Ruiz' },
  mi_rol: 'responsable', puede_cerrar: false,
  asignaciones: [MIA, AJENA], vehiculos: [], usuarios: [], evidencias: [],
};

function comoUsuario(u) {
  localStorage.clear();
  localStorage.setItem(PREFIJO + 'accessToken', 'tok');
  localStorage.setItem(PREFIJO + 'user', JSON.stringify(u));
}
const TECNICO = { id: 20, username: 'ana', roles: ['tecnico'], permissions: [] };
const GESTOR  = { id: 2, username: 'gestor', roles: ['gestor'], permissions: ['manage_trabajos', 'view_all_trabajos'] };

// Dónde se está y el «atrás» del móvil o del navegador
function Donde() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="donde">{pathname}{search}</p>
      <button onClick={() => navigate(-1)}>atrás del móvil</button>
    </>
  );
}

/** `url`: dónde se abre; `antes`: lo que hay detrás en el historial. */
function montar(url = '/trabajos/1', antes = []) {
  const entradas = [...antes, url];
  return render(
    <NotificationProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={entradas} initialIndex={entradas.length - 1}>
          <Routes>
            <Route path="/trabajos/:id" element={<TrabajoDetail />} />
            <Route path="/mis-trabajos" element={<p>mis trabajos</p>} />
            <Route path="/" element={<p>portada</p>} />
          </Routes>
          <Donde />
        </MemoryRouter>
      </AuthProvider>
    </NotificationProvider>
  );
}

describe('TrabajoDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flags.chat = false;
    comoUsuario(TECNICO);
    trabajosService.get.mockResolvedValue(TRABAJO);
  });

  describe('botón «Chat»', () => {
    it('con el flag apagado no está', async () => {
      montar();
      await screen.findByText('Cobertura de la carrera');
      expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument();
    });

    it('con el flag y el trabajo abierto, abre su conversación en /chat?c=', async () => {
      flags.chat = true;
      chatService.abrirTrabajo.mockResolvedValue(77);
      const user = userEvent.setup();
      montar();
      await user.click(await screen.findByRole('button', { name: 'Chat' }));
      expect(chatService.abrirTrabajo).toHaveBeenCalledWith(1);
      await waitFor(() => expect(screen.getByTestId('donde')).toHaveTextContent(/^\/chat\?(vista=trabajos&)?c=77$/));
    });

    it('previsto: sin chat; cerrado: solo para Administración', async () => {
      flags.chat = true;
      trabajosService.get.mockResolvedValue({ ...TRABAJO, estado: 'previsto' });
      const { unmount } = montar();
      await screen.findByText('Cobertura de la carrera');
      expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument();
      unmount();

      trabajosService.get.mockResolvedValue({ ...TRABAJO, estado: 'finalizado', cerrado_at: iso(0) });
      const otro = montar();
      await screen.findByText('Cobertura de la carrera');
      expect(screen.queryByRole('button', { name: 'Chat' })).not.toBeInTheDocument();
      otro.unmount();

      comoUsuario(GESTOR);
      montar();
      expect(await screen.findByRole('button', { name: 'Chat' })).toBeInTheDocument();
    });
  });

  it('la ficha del trabajo: descripción, ubicación y quién coordina', async () => {
    montar();
    expect(await screen.findByText('Cobertura de la carrera')).toBeInTheDocument();
    expect(screen.getByText('Retiro')).toBeInTheDocument();
    expect(screen.getByText('Carla Ruiz')).toBeInTheDocument();
  });

  it('la ubicación lleva a Google Maps: buscando el texto si no hay enlace, al enlace si lo hay', async () => {
    montar();
    const buscar = await screen.findByRole('link', { name: 'Buscar en Google Maps' });
    expect(buscar).toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=Retiro');
    expect(buscar).toHaveAttribute('target', '_blank');
    expect(buscar).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('con el enlace pegado al crear el trabajo, «Abrir en Google Maps» va a ese enlace', async () => {
    trabajosService.get.mockResolvedValue({ ...TRABAJO, ubicacion_url: 'https://maps.app.goo.gl/abc123' });
    montar();
    expect(await screen.findByRole('link', { name: 'Abrir en Google Maps' }))
      .toHaveAttribute('href', 'https://maps.app.goo.gl/abc123');
    expect(screen.queryByRole('link', { name: 'Buscar en Google Maps' })).not.toBeInTheDocument();
  });

  it('«Tu ambulancia» con el siguiente paso, que abre la operación de siempre (D7)', async () => {
    const user = userEvent.setup();
    montar();
    const tuya = await screen.findByTestId('tu-ambulancia');
    expect(tuya).toHaveTextContent('UVI-1');
    expect(tuya).toHaveTextContent('En camino');
    await user.click(within(tuya).getByRole('button', { name: 'Inicio evento/servicio' }));
    expect(await screen.findByText('detalle 201 desde trabajo')).toBeInTheDocument();
  });

  // §8 del mapa, «La navegación hacia atrás»: el detalle de la ambulancia se
  // abre encima, y el «atrás» del móvil lo cierra en vez de sacar del trabajo
  it('el «atrás» del móvil cierra el detalle de la ambulancia y deja en el trabajo', async () => {
    const user = userEvent.setup();
    montar('/trabajos/1', ['/mis-trabajos']);
    const tuya = await screen.findByTestId('tu-ambulancia');
    await user.click(within(tuya).getByRole('button', { name: 'Inicio evento/servicio' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/trabajos/1?ver=201');
    expect(screen.getByText('detalle 201 desde trabajo')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'atrás del móvil' }));
    expect(screen.getByTestId('donde')).toHaveTextContent(/^\/trabajos\/1$/);
    expect(screen.queryByText(/^detalle 201/)).not.toBeInTheDocument();
    // Se recarga al cerrar, como con su botón: lo hecho dentro se ve fuera
    await waitFor(() => expect(trabajosService.get).toHaveBeenCalledTimes(2));
  });

  it('cerrar el detalle con su botón no deja un «atrás» de más', async () => {
    const user = userEvent.setup();
    montar('/trabajos/1', ['/mis-trabajos']);
    const tuya = await screen.findByTestId('tu-ambulancia');
    await user.click(within(tuya).getByRole('button', { name: 'Inicio evento/servicio' }));
    await user.click(screen.getByRole('button', { name: 'cerrar el detalle' }));
    expect(screen.getByTestId('donde')).toHaveTextContent(/^\/trabajos\/1$/);
    await user.click(screen.getByRole('button', { name: 'atrás del móvil' }));
    expect(screen.getByText('mis trabajos')).toBeInTheDocument();
  });

  it('abierta sin pantalla anterior (un aviso push), «‹» va a la portada', async () => {
    const user = userEvent.setup();
    montar('/trabajos/1');
    await screen.findByTestId('tu-ambulancia');
    await user.click(screen.getByRole('button', { name: 'Volver' }));
    expect(screen.getByText('portada')).toBeInTheDocument();
  });

  it('al equipo: «Lo lleva …» y sin botón de acción', async () => {
    comoUsuario({ id: 30, username: 'eva', roles: ['enfermero'], permissions: [] });
    trabajosService.get.mockResolvedValue({
      ...TRABAJO, mi_rol: 'equipo', asignaciones: [{ ...MIA, mi_rol: 'equipo' }, AJENA],
    });
    montar();
    const tuya = await screen.findByTestId('tu-ambulancia');
    expect(tuya).toHaveTextContent('Vas en el equipo. Lo lleva Ana Ruiz.');
    expect(within(tuya).getByRole('button')).toHaveTextContent('Ver detalle');
  });

  it('una ambulancia ajena enseña quién va, pero no se abre', async () => {
    montar();
    await screen.findByTestId('tu-ambulancia');
    expect(screen.getByText(/Luis Gil/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /SVB-2/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /UVI-1/ })).toBeInTheDocument();
  });

  it('?asignacion= señala esa ambulancia (los avisos y la alarma llevan aquí, D10)', async () => {
    montar('/trabajos/1?asignacion=201');
    const boton = await screen.findByRole('button', { name: /UVI-1/ });
    expect(boton.className).toContain('border-primary-400');
  });

  it('pendiente de cierre: el coordinador lo cierra tras confirmar (D3)', async () => {
    const user = userEvent.setup();
    comoUsuario({ id: 50, username: 'carla', roles: [], permissions: [] });
    trabajosService.get.mockResolvedValue({
      ...TRABAJO, estado: 'pendiente_cierre', mi_rol: 'coordinador', puede_cerrar: true,
      asignaciones: [{ ...MIA, mi_rol: null, estado: 'finalizada' }, { ...AJENA, detalle: true, estado: 'finalizada' }],
    });
    trabajosService.cerrar.mockResolvedValue({ ...TRABAJO, estado: 'finalizado', cerrado_at: iso(0), asignaciones: [] });
    montar();

    await user.click(await screen.findByRole('button', { name: 'Cerrar trabajo' }));
    // El de confirmar es el del diálogo, el último en pintarse
    expect(await screen.findByText(/Al cerrarlo desaparece de la portada/)).toBeInTheDocument();
    const botones = screen.getAllByRole('button', { name: 'Cerrar trabajo' });
    await user.click(botones[botones.length - 1]);
    expect(trabajosService.cerrar).toHaveBeenCalledWith(1);
    expect(await screen.findByText(/cerrado el/)).toBeInTheDocument();
  });

  it('pendiente de cierre visto por quien no lo cierra: dice quién falta', async () => {
    trabajosService.get.mockResolvedValue({ ...TRABAJO, estado: 'pendiente_cierre', puede_cerrar: false });
    montar();
    expect(await screen.findByText('Falta que lo cierre Carla Ruiz.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cerrar trabajo' })).not.toBeInTheDocument();
  });

  it('con varios coordinadores (v35): cualquiera puede cerrarlo, y se nombra a todos', async () => {
    trabajosService.get.mockResolvedValue({ ...TRABAJO, estado: 'pendiente_cierre', puede_cerrar: false,
      coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }, { id: 51, nombre: 'Pablo', apellidos: 'Gil' }] });
    montar();
    expect(await screen.findByText('Falta que lo cierre uno de sus coordinadores (Carla Ruiz, Pablo Gil).'))
      .toBeInTheDocument();
    expect(screen.getByText('Coordinan')).toBeInTheDocument();
    expect(screen.getByText('Carla Ruiz, Pablo Gil')).toBeInTheDocument();
  });

  // 2026-10-16, TRB-2026-0040: activado por error, sin que nadie empezara
  describe('«Volver a programado»', () => {
    const SIN_EMPEZAR = { ...MIA, mi_rol: null, inicio_real_at: null, fecha_inicio: iso(20 * 3600e3) };

    it('gestión lo devuelve tras confirmar', async () => {
      const user = userEvent.setup();
      comoUsuario(GESTOR);
      trabajosService.get.mockResolvedValue({ ...TRABAJO, mi_rol: 'gestion', asignaciones: [SIN_EMPEZAR],
        volver_a_programado: { motivo: null } });
      trabajosService.volverAProgramado.mockResolvedValue({ ...TRABAJO, mi_rol: 'gestion', estado: 'programado',
        asignaciones: [{ ...SIN_EMPEZAR, estado: 'programada' }], volver_a_programado: null });
      montar();

      await user.click(await screen.findByTestId('volver-a-programado'));
      expect(await screen.findByText(/se activarán solas a su hora de inicio/)).toBeInTheDocument();
      const botones = screen.getAllByRole('button', { name: 'Volver a programado' });
      await user.click(botones[botones.length - 1]);
      expect(trabajosService.volverAProgramado).toHaveBeenCalledWith(1);
      // La ficha se queda con lo que devuelve el backend: ya sin el botón
      await waitFor(() => expect(screen.queryByTestId('volver-a-programado')).not.toBeInTheDocument());
    });

    it('con la hora de inicio pasada explica qué hay que arreglar y no ofrece seguir', async () => {
      const user = userEvent.setup();
      comoUsuario(GESTOR);
      const motivo = 'La hora de inicio de UVI-04 (7740MZB), el 16/10 12:55, ya ha pasado: ...';
      trabajosService.get.mockResolvedValue({ ...TRABAJO, mi_rol: 'gestion', asignaciones: [SIN_EMPEZAR],
        volver_a_programado: { motivo } });
      montar();

      await user.click(await screen.findByTestId('volver-a-programado'));
      expect(await screen.findByTestId('motivo-volver')).toHaveTextContent('UVI-04 (7740MZB), el 16/10 12:55');
      expect(screen.getByText('Antes hay que cambiar la hora')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Entendido' }));
      expect(trabajosService.volverAProgramado).not.toHaveBeenCalled();
    });

    it('sin el campo del backend no sale (técnicos, coordinadores, trabajos en marcha)', async () => {
      montar();
      expect(await screen.findByText('Cobertura de la carrera')).toBeInTheDocument();
      expect(screen.queryByTestId('volver-a-programado')).not.toBeInTheDocument();
    });
  });

  it('gestión añade ambulancias desde aquí (D9)', async () => {
    const user = userEvent.setup();
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue({ ...TRABAJO, mi_rol: 'gestion' });
    montar();
    await user.click(await screen.findByRole('button', { name: '+ Añadir ambulancia o personal' }));
    expect(screen.getByText('alta de ambulancia en Maratón')).toBeInTheDocument();
  });

  // 2026-10-10: tras crear un trabajo se llega a su ficha con `recienCreado`
  describe('recién creado: «Añadir otro trabajo»', () => {
    const RECIEN = { pathname: '/trabajos/1', state: { recienCreado: true } };

    it('abre otra alta y lleva a la ficha del nuevo, que también permite seguir', async () => {
      const user = userEvent.setup();
      comoUsuario(GESTOR);
      trabajosService.get.mockImplementation(async (id) => ({
        ...TRABAJO, id: Number(id), mi_rol: 'gestion', nombre: id === '2' ? 'Traslado Getafe' : 'Maratón',
      }));
      montar(RECIEN);
      const aviso = await screen.findByTestId('trabajo-creado');
      await user.click(within(aviso).getByRole('button', { name: 'Añadir otro trabajo' }));
      await user.click(screen.getByRole('button', { name: 'guardar el alta' }));
      expect(await screen.findByRole('heading', { name: 'Traslado Getafe' })).toBeInTheDocument();
      expect(trabajosService.get).toHaveBeenLastCalledWith('2');
      expect(screen.getByTestId('trabajo-creado')).toBeInTheDocument();
    });

    it('sin venir del alta no sale', async () => {
      comoUsuario(GESTOR);
      trabajosService.get.mockResolvedValue({ ...TRABAJO, mi_rol: 'gestion' });
      montar();
      await screen.findByRole('button', { name: '+ Añadir ambulancia o personal' });
      expect(screen.queryByTestId('trabajo-creado')).not.toBeInTheDocument();
    });

    it('quien no gestiona no lo ve aunque llegue con el estado', async () => {
      montar(RECIEN);
      await screen.findByTestId('tu-ambulancia');
      expect(screen.queryByRole('button', { name: 'Añadir otro trabajo' })).not.toBeInTheDocument();
    });
  });

  it('el técnico no ve «Añadir ambulancia» ni «Editar»', async () => {
    montar();
    await screen.findByTestId('tu-ambulancia');
    expect(screen.queryByRole('button', { name: '+ Añadir ambulancia o personal' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
  });

  // 2026-10-10: un trabajo puede no llevar ambulancias, y tiene su equipo
  describe('sin ambulancias y con equipo del trabajo', () => {
    const SIN_AMB = {
      ...TRABAJO, estado: 'programado', asignaciones: [],
      usuarios: [{ user_id: 30, nombre: 'Eva', apellidos: 'Gil' }, { user_id: 31, nombre: 'Leo', apellidos: 'Paz' }],
    };

    it('enseña el equipo del trabajo y que aún no lleva ambulancias; gestión puede añadirlas', async () => {
      comoUsuario(GESTOR);
      trabajosService.get.mockResolvedValue({ ...SIN_AMB, mi_rol: 'gestion' });
      montar();
      expect(await screen.findByText('Equipo del trabajo')).toBeInTheDocument();
      expect(screen.getByText('Eva Gil, Leo Paz')).toBeInTheDocument();
      expect(screen.getByText(/Aún no lleva ninguna ambulancia/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '+ Añadir ambulancia o personal' })).toBeInTheDocument();
    });

    it('quien está en el equipo sin ambulancia lo ve explicado, sin «Tu ambulancia»', async () => {
      comoUsuario({ id: 30, username: 'eva', roles: ['enfermero'], permissions: [] });
      trabajosService.get.mockResolvedValue({ ...SIN_AMB, mi_rol: 'equipo' });
      montar();
      expect(await screen.findByTestId('solo-equipo')).toBeInTheDocument();
      expect(screen.queryByTestId('tu-ambulancia')).not.toBeInTheDocument();
    });

    it('el coordinador lo puede cerrar sin ambulancias cuando el backend lo permite', async () => {
      comoUsuario({ id: 50, username: 'carla', roles: [], permissions: [] });
      trabajosService.get.mockResolvedValue({ ...SIN_AMB, mi_rol: 'coordinador', puede_cerrar: true });
      montar();
      expect(await screen.findByText(/no lleva ninguna ambulancia en marcha/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Cerrar trabajo' })).toBeInTheDocument();
    });
  });

  // Previsto (v41): qué le falta para pasar a programado, que pasa solo
  describe('trabajo previsto', () => {
    const PREVISTO = {
      ...TRABAJO, estado: 'previsto', asignaciones: [], coordinador_user_id: null, coordinador: null,
      coordinadores: [], mi_rol: 'gestion',
    };

    it('a gestión le dice que le falta coordinador y ambulancia, y dónde se ponen', async () => {
      comoUsuario(GESTOR);
      trabajosService.get.mockResolvedValue(PREVISTO);
      montar();
      const aviso = await screen.findByTestId('trabajo-previsto');
      expect(aviso).toHaveTextContent('Le falta el coordinador y al menos una ambulancia');
      expect(aviso).toHaveTextContent('en cuanto los tenga: el coordinador se pone con «Editar» y las ambulancias se añaden abajo');
    });

    it('con coordinador ya puesto, solo le falta la ambulancia', async () => {
      comoUsuario(GESTOR);
      trabajosService.get.mockResolvedValue({ ...PREVISTO, coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }] });
      montar();
      const aviso = await screen.findByTestId('trabajo-previsto');
      expect(aviso).toHaveTextContent('Le falta al menos una ambulancia. Pasa a programado solo, en cuanto lo tenga: las ambulancias se añaden abajo.');
    });

    it('un programado no lo lleva', async () => {
      montar();
      await screen.findByText('Cobertura de la carrera');
      expect(screen.queryByTestId('trabajo-previsto')).not.toBeInTheDocument();
    });
  });

  // 2026-10-10: los trabajos del modelo anterior a medias se tienen que poder
  // terminar. Conviven con el trabajo padre hasta la fase 6 (TrabajoV25).
  describe('trabajo del modelo anterior (v25)', () => {
    const fotos = (completo) => ({
      inicio: { completado: completo ? 7 : 2, total: 7, completo },
      fin:    { completado: 0, total: 5, completo: false },
    });
    const VEH_MIO = {
      vehicle_id: 7, vehiculo_alias: 'UVI-1', matricula: '7777AAA', estado: 'programado',
      inicio_real_at: null, kilometros_inicio: 1000, soy_responsable: true, detalle: true,
      progreso_fotos: fotos(false), responsables: [{ id: 20, nombre: 'Ana', apellidos: 'Ruiz' }],
    };
    const VEH_AJENO = {
      vehicle_id: 8, vehiculo_alias: 'SVB-2', matricula: '8888BBB', estado: 'activo',
      soy_responsable: false, detalle: false, responsables: [{ id: 21, nombre: 'Luis', apellidos: 'Gil' }],
    };
    const V25 = {
      id: 1, identificador: 'TRB-2026-0001', nombre: 'Feria antigua', estado: 'activo', tipo: 'cobertura_evento',
      fecha_inicio: iso(-3600e3), fecha_fin: iso(3600e3), coordinador_user_id: null, coordinador: null,
      v25: true, mi_rol: 'responsable', puede_cerrar: false,
      vehiculos: [VEH_MIO, VEH_AJENO], asignaciones: [], usuarios: [], evidencias: [],
    };

    it('el responsable inicia su vehículo desde la ficha', async () => {
      const user = userEvent.setup();
      trabajosService.get.mockResolvedValue(V25);
      trabajosService.activarVehiculo.mockResolvedValue({});
      montar();
      expect(await screen.findByText(/Trabajo del modelo anterior/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Inicio de servicio' }));
      expect(trabajosService.activarVehiculo).toHaveBeenCalledWith(1, 7);
      // Recarga para ver el vehículo ya iniciado
      expect(trabajosService.get).toHaveBeenCalledTimes(2);
    });

    it('sube las fotos de inicio y, con ellas, cierra el vehículo', async () => {
      const user = userEvent.setup();
      trabajosService.get.mockResolvedValue(V25);
      const { unmount } = montar();
      await user.click(await screen.findByRole('button', { name: 'Fotos de inicio' }));
      expect(screen.getByText('fotos de inicio del vehículo 7')).toBeInTheDocument();
      unmount();

      trabajosService.get.mockResolvedValue({ ...V25, vehiculos: [
        { ...VEH_MIO, estado: 'activo', inicio_real_at: iso(-1800e3), progreso_fotos: fotos(true) }, VEH_AJENO,
      ] });
      montar();
      await user.click(await screen.findByRole('button', { name: 'Cerrar vehículo' }));
      expect(screen.getByText('cierre del vehículo 7')).toBeInTheDocument();
    });

    it('el vehículo de otro no se opera, y no aparece nada del trabajo nuevo', async () => {
      trabajosService.get.mockResolvedValue(V25);
      montar();
      const [, ajeno] = await screen.findAllByTestId('vehiculo-v25');
      expect(within(ajeno).queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByText('Ambulancias')).not.toBeInTheDocument();
      expect(screen.queryByTestId('tu-ambulancia')).not.toBeInTheDocument();
    });

    it('sin vehículos: gestión lo activa a mano, y no se le ofrece «Editar» (convertiría el trabajo)', async () => {
      const user = userEvent.setup();
      comoUsuario(GESTOR);
      trabajosService.get.mockResolvedValue({ ...V25, estado: 'programado', vehiculos: [], mi_rol: 'gestion' });
      trabajosService.activar.mockResolvedValue({});
      montar();
      await user.click(await screen.findByRole('button', { name: 'Activar trabajo' }));
      expect(trabajosService.activar).toHaveBeenCalledWith(1);
      expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '+ Añadir ambulancia o personal' })).not.toBeInTheDocument();
    });
  });
});
