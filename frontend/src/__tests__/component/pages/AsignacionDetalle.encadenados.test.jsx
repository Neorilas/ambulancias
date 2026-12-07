import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { get: vi.fn(), registrarLlegada: vi.fn(), registrarFinServicio: vi.fn(), activar: vi.fn() },
}));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../pages/asignaciones/FinalizacionAsignacion.jsx', () => ({
  default: ({ onCancel }) => (
    <><p>revisión de fin</p><button onClick={onCancel}>cancelar la revisión</button></>
  ),
}));

import { asignacionesService }  from '../../../services/asignaciones.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { AuthProvider }         from '../../../context/AuthContext.jsx';
import { PREFIJO }              from '../../../utils/sessionStorage.js';
import AsignacionDetalle        from '../../../pages/asignaciones/AsignacionDetalle.jsx';

/** Trabajos encadenados (v61): la ficha de la raíz con tramos y la de un tramo. */
const RESP = [{ id: 2, nombre: 'Jose', apellidos: 'Lopez', username: 'jlopez' }];
const PROGRESO = { inicio: { completado: 7, total: 7, completo: true }, fin: { completado: 0, total: 7 } };

const TRAMO = (over = {}) => ({
  id: 6, trabajo_id: 11, estado: 'programada', identificador: 'TRB-2', nombre: 'Traslado', tipo: 'traslado',
  ubicacion: 'Hospital', fecha_inicio: '2026-09-21T11:30:00.000Z', fecha_fin: '2026-09-21T12:30:00.000Z',
  evento_inicio: null, evento_fin: null, llegada_servicio_at: null, fin_servicio_at: null, ...over,
});

const RAIZ = (over = {}) => ({
  id: 5, trabajo_id: 10, vehicle_id: 7, user_id: 2, estado: 'activa', tramo_de: null,
  vehiculo_alias: 'Ambulancia 3', matricula: '1234BCD',
  fecha_inicio: '2026-09-21T06:00:00.000Z', fecha_fin: '2026-09-21T14:00:00.000Z',
  inicio_real_at: '2026-09-21T06:07:00.000Z', finalizado_at: null,
  llegada_servicio_at: '2026-09-21T07:00:00.000Z', fin_servicio_at: '2026-09-21T10:00:00.000Z',
  km_inicio: 1000, evidencias: [], incidencias: [], responsables: RESP, personal: [], jornadas: [],
  trabajo: { id: 10, identificador: 'TRB-1', nombre: 'Cobertura', tipo: 'cobertura_evento',
             evento_inicio: '2026-09-21T07:00:00.000Z', evento_fin: '2026-09-21T10:00:00.000Z' },
  progreso: PROGRESO, tramos: [TRAMO()], ...over,
});

const FICHA_TRAMO = (over = {}) => ({
  ...TRAMO(), trabajo_id: 11, vehicle_id: 7, user_id: 2, tramo_de: 5,
  vehiculo_alias: 'Ambulancia 3', matricula: '1234BCD', inicio_real_at: null, finalizado_at: null,
  evidencias: [], incidencias: [], responsables: RESP, personal: [], jornadas: [],
  trabajo: { id: 11, identificador: 'TRB-2', nombre: 'Traslado', tipo: 'traslado' },
  progreso: PROGRESO,
  raiz: { id: 5, trabajo_id: 10, trabajo_identificador: 'TRB-1', trabajo_nombre: 'Cobertura', estado: 'activa',
          inicio_real_at: '2026-09-21T06:07:00.000Z', llegada_servicio_at: '2026-09-21T07:00:00.000Z',
          fin_servicio_at: '2026-09-21T10:00:00.000Z', fecha_inicio: '2026-09-21T06:00:00.000Z',
          fecha_fin: '2026-09-21T14:00:00.000Z', evento_inicio: '2026-09-21T07:00:00.000Z',
          evento_fin: '2026-09-21T10:00:00.000Z', progreso: PROGRESO, revision_material: { inicio_pendiente: false } },
  tramos: [TRAMO()],
  ...over,
});

function comoTecnico() {
  localStorage.clear();
  localStorage.setItem(PREFIJO + 'accessToken', 'tok');
  localStorage.setItem(PREFIJO + 'user', JSON.stringify({ id: 2, username: 'jlopez', roles: ['tecnico'], permissions: [] }));
}

function montar(id = 5) {
  return render(
    <MemoryRouter initialEntries={['/trabajos/1?ver=5']}>
      <NotificationProvider>
        <AuthProvider>
          <AsignacionDetalle id={id} onClose={() => {}} desdeTrabajo />
        </AuthProvider>
      </NotificationProvider>
    </MemoryRouter>
  );
}

describe('AsignacionDetalle — trabajos encadenados (v61)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    comoTecnico();
  });

  describe('la raíz con tramos', () => {
    it('el evento que toca es el del tramo: el botón actúa sobre su id y se recarga la ficha de la raíz', async () => {
      asignacionesService.get.mockResolvedValue(RAIZ());
      asignacionesService.registrarLlegada.mockResolvedValue(FICHA_TRAMO());
      montar();

      expect(await screen.findByTestId('siguiente-evento')).toHaveTextContent('Traslado · TRB-2');
      expect(screen.getByText(/¿Has llegado al evento\/servicio\? · TRB-2 «Traslado»/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Inicio evento/servicio' }));
      await waitFor(() => expect(asignacionesService.registrarLlegada).toHaveBeenCalledWith(6));
      await waitFor(() => expect(asignacionesService.get).toHaveBeenCalledTimes(2));
      // «Finalizar asignación» queda en secundario mientras haya eventos por marcar
      expect(screen.getByRole('button', { name: 'Finalizar asignación' })).toHaveClass('btn-secondary');
    });

    it('con el evento de la raíz abierto, «Fin evento/servicio» va con el id de la raíz', async () => {
      asignacionesService.get.mockResolvedValue(RAIZ({ fin_servicio_at: null }));
      asignacionesService.registrarFinServicio.mockResolvedValue(RAIZ());
      montar();

      fireEvent.click(await screen.findByRole('button', { name: 'Fin evento/servicio' }));
      await waitFor(() => expect(asignacionesService.registrarFinServicio).toHaveBeenCalledWith(5, null));
    });

    it('lista los eventos de la salida: previsto, real y pendiente', async () => {
      asignacionesService.get.mockResolvedValue(RAIZ());
      montar();
      const lista = await screen.findByTestId('lista-eventos');
      expect(lista).toHaveTextContent('TRB-1 «Cobertura»');
      expect(lista).toHaveTextContent('TRB-2 «Traslado»');
      expect(lista).toHaveTextContent('Pendiente');
    });

    it('finalizar con eventos sin marcar avisa: «Volver y marcarlo» no cierra y «Cerrar igual» sigue al cierre', async () => {
      asignacionesService.get.mockResolvedValue(RAIZ());
      montar();

      fireEvent.click(await screen.findByRole('button', { name: 'Finalizar asignación' }));
      expect(await screen.findByTestId('eventos-sin-marcar')).toHaveTextContent('Falta «Inicio evento/servicio» de TRB-2 «Traslado»');
      expect(screen.getByText('Si cierras así, se avisará a la oficina.')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('volver-y-marcarlo'));
      await waitFor(() => expect(screen.queryByTestId('eventos-sin-marcar')).not.toBeInTheDocument());
      expect(screen.queryByText('revisión de fin')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Finalizar asignación' }));
      fireEvent.click(await screen.findByTestId('cerrar-igual'));
      expect(await screen.findByText('revisión de fin')).toBeInTheDocument();
    });

    it('con todos los eventos marcados no avisa y va derecho al cierre', async () => {
      asignacionesService.get.mockResolvedValue(RAIZ({
        tramos: [TRAMO({ estado: 'activa', llegada_servicio_at: '2026-09-21T11:30:00.000Z', fin_servicio_at: '2026-09-21T12:30:00.000Z' })],
      }));
      montar();
      const boton = await screen.findByRole('button', { name: 'Finalizar asignación' });
      expect(boton).toHaveClass('btn-primary');
      fireEvent.click(boton);
      expect(await screen.findByText('revisión de fin')).toBeInTheDocument();
      expect(screen.queryByTestId('eventos-sin-marcar')).not.toBeInTheDocument();
    });
  });

  describe('la ficha de un tramo', () => {
    it('sin inicio ni finalizar propios: avisa y enlaza con la raíz', async () => {
      asignacionesService.get.mockResolvedValue(FICHA_TRAMO());
      montar(6);
      const aviso = await screen.findByTestId('aviso-tramo');
      expect(aviso).toHaveTextContent('La salida, las fotos y el cierre van en la asignación de la ambulancia (TRB-1)');
      expect(screen.getByRole('link', { name: /Ir a la salida/ })).toHaveAttribute('href', '/trabajos/10?asignacion=5');
      expect(screen.queryByRole('button', { name: 'Finalizar asignación' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Empezar' })).not.toBeInTheDocument();
      expect(screen.queryByText('Inicio en base')).not.toBeInTheDocument();
    });

    it('«Inicio evento/servicio» pulsa sobre su propio id', async () => {
      asignacionesService.get.mockResolvedValue(FICHA_TRAMO());
      asignacionesService.registrarLlegada.mockResolvedValue(FICHA_TRAMO({ estado: 'activa', llegada_servicio_at: '2026-09-21T11:30:00.000Z' }));
      montar(6);
      fireEvent.click(await screen.findByRole('button', { name: 'Inicio evento/servicio' }));
      await waitFor(() => expect(asignacionesService.registrarLlegada).toHaveBeenCalledWith(6));
    });

    it('con la raíz sin empezar, el botón va apagado y dice por qué', async () => {
      const f = FICHA_TRAMO();
      asignacionesService.get.mockResolvedValue({ ...f, raiz: { ...f.raiz, inicio_real_at: null, estado: 'programada' } });
      montar(6);
      expect(await screen.findByTestId('tramo-bloqueado')).toHaveTextContent('Primero hay que iniciar la asignación de la ambulancia en TRB-1');
      expect(screen.getByRole('button', { name: 'Inicio evento/servicio' })).toBeDisabled();
    });

    it('con otro evento abierto, apagado: «Primero finaliza el evento anterior»', async () => {
      const f = FICHA_TRAMO();
      asignacionesService.get.mockResolvedValue({ ...f, raiz: { ...f.raiz, fin_servicio_at: null } });
      montar(6);
      expect(await screen.findByTestId('tramo-bloqueado')).toHaveTextContent('Primero finaliza el evento anterior (TRB-1)');
      expect(screen.getByRole('button', { name: 'Inicio evento/servicio' })).toBeDisabled();
    });

    it('tras el inicio, «Fin evento/servicio» sobre su id', async () => {
      asignacionesService.get.mockResolvedValue(FICHA_TRAMO({ estado: 'activa', llegada_servicio_at: '2026-09-21T11:30:00.000Z', inicio_real_at: '2026-09-21T11:30:00.000Z' }));
      asignacionesService.registrarFinServicio.mockResolvedValue(FICHA_TRAMO());
      montar(6);
      fireEvent.click(await screen.findByRole('button', { name: 'Fin evento/servicio' }));
      await waitFor(() => expect(asignacionesService.registrarFinServicio).toHaveBeenCalledWith(6, null));
    });
  });
});
