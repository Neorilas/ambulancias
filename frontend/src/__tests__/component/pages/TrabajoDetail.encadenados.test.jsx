import { permisosDe } from '../../helpers/permisosPorRol.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../context/FeaturesContext.jsx', () => ({
  useFeatures: () => ({ isFeatureEnabled: () => false }),
}));
vi.mock('../../../services/chat.service.js', () => ({ chatService: { abrirTrabajo: vi.fn() } }));
vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { get: vi.fn(), cerrar: vi.fn(), volverAProgramado: vi.fn() },
}));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../pages/asignaciones/AsignacionDetalle.jsx', () => ({ default: () => null }));
vi.mock('../../../pages/asignaciones/AsignacionForm.jsx', () => ({ default: () => null }));
vi.mock('../../../pages/trabajos/TrabajoForm.jsx', () => ({ default: () => null }));
// El formulario del encadenado tiene sus propios tests: aquí solo importa cuándo y con qué se abre
vi.mock('../../../components/trabajos/TrabajoEncadenadoForm.jsx', () => ({
  default: ({ trabajo, ambulancia, onSaved, onClose }) => (
    <>
      <p>encadenado tras {trabajo.identificador} desde {ambulancia.id}</p>
      <button onClick={() => onSaved({ id: 9 })}>guardar encadenado</button>
      <button onClick={onClose}>cerrar encadenado</button>
    </>
  ),
}));

import { trabajosService }      from '../../../services/trabajos.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { AuthProvider }         from '../../../context/AuthContext.jsx';
import { PREFIJO }              from '../../../utils/sessionStorage.js';
import TrabajoDetail            from '../../../pages/trabajos/TrabajoDetail.jsx';

const T0 = Date.now();
const iso = (ms) => new Date(T0 + ms).toISOString();

const AMB = (over = {}) => ({
  id: 201, vehicle_id: 7, estado: 'activa', mi_rol: null, detalle: true, jornadas: [],
  vehiculo_alias: 'UVI-1', matricula: '7777AAA', fecha_inicio: iso(-3600e3), fecha_fin: iso(3600e3),
  inicio_real_at: iso(-3000e3), responsables: [{ id: 20, nombre: 'Ana', apellidos: 'Ruiz' }], personal: [],
  progreso_fotos: { inicio: { completo: true }, fin: { completo: false } }, ...over,
});
const TRABAJO = (over = {}) => ({
  id: 1, identificador: 'TRB-0001', nombre: 'Cobertura', estado: 'activo', tipo: 'cobertura_evento',
  fecha_inicio: iso(-3600e3), fecha_fin: iso(3600e3), coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }],
  mi_rol: null, puede_cerrar: false, asignaciones: [AMB()], usuarios: [],
  trabajo_padre: null, encadenados: [], ...over,
});

function comoUsuario(u) {
  localStorage.clear();
  localStorage.setItem(PREFIJO + 'accessToken', 'tok');
  localStorage.setItem(PREFIJO + 'user', JSON.stringify(u));
}
const TECNICO = { id: 20, username: 'ana', roles: ['tecnico'], permissions: permisosDe(['tecnico']) };
const GESTOR  = { id: 2, username: 'gestor', roles: ['gestor'], permissions: permisosDe(['gestor']) };

function montar() {
  return render(
    <NotificationProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={['/trabajos/1']}>
          <Routes>
            <Route path="/trabajos/:id" element={<TrabajoDetail />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </NotificationProvider>
  );
}

describe('TrabajoDetail — trabajos encadenados (v61)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('gestión ve «+ Trabajo encadenado» en una ambulancia abierta y abre el formulario con ella; al guardar recarga', async () => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO());
    montar();
    fireEvent.click(await screen.findByTestId('encadenar-201'));
    expect(screen.getByText('encadenado tras TRB-0001 desde 201')).toBeInTheDocument();
    fireEvent.click(screen.getByText('guardar encadenado'));
    await waitFor(() => expect(trabajosService.get).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/encadenado tras/)).not.toBeInTheDocument();
  });

  it('cerrar el formulario no recarga', async () => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO());
    montar();
    fireEvent.click(await screen.findByTestId('encadenar-201'));
    fireEvent.click(screen.getByText('cerrar encadenado'));
    expect(screen.queryByText(/encadenado tras/)).not.toBeInTheDocument();
    expect(trabajosService.get).toHaveBeenCalledTimes(1);
  });

  it('no se ofrece a quien no es de gestión', async () => {
    comoUsuario(TECNICO);
    trabajosService.get.mockResolvedValue(TRABAJO({ mi_rol: 'responsable', asignaciones: [AMB({ mi_rol: 'responsable' })] }));
    montar();
    await screen.findByText('Cobertura');
    expect(screen.queryByTestId('encadenar-201')).not.toBeInTheDocument();
  });

  it.each([
    ['finalizada', AMB({ estado: 'finalizada' })],
    ['con jornadas', AMB({ jornadas: [{ id: 1 }] })],
    ['solo personal', AMB({ solo_personal: true, vehicle_id: null })],
  ])('tampoco en una ambulancia %s', async (_n, amb) => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO({ asignaciones: [amb] }));
    montar();
    await screen.findByText('Cobertura');
    expect(screen.queryByTestId('encadenar-201')).not.toBeInTheDocument();
  });

  it('con el trabajo cerrado no se ofrece', async () => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO({ estado: 'finalizado' }));
    montar();
    await screen.findByText('Cobertura');
    expect(screen.queryByTestId('encadenar-201')).not.toBeInTheDocument();
  });

  it('un trabajo encadenado dice tras cuál va y qué ambulancia va dentro de otra salida', async () => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO({
      trabajo_padre: { id: 7, identificador: 'TRB-0007', nombre: 'Anterior' },
      asignaciones: [AMB({ tramo_de: 150, raiz_identificador: 'TRB-0007' })],
    }));
    montar();
    expect(await screen.findByTestId('encadenado-tras')).toHaveTextContent('Encadenado tras TRB-0007');
    expect(screen.getByRole('link', { name: 'TRB-0007' })).toHaveAttribute('href', '/trabajos/7');
    expect(screen.getByTestId('va-dentro-de-la-salida')).toHaveTextContent('Va dentro de la salida de TRB-0007');
  });

  it('lista los trabajos encadenados, con su misma salida u otra', async () => {
    comoUsuario(GESTOR);
    trabajosService.get.mockResolvedValue(TRABAJO({ encadenados: [
      { id: 2, identificador: 'TRB-0002', nombre: 'Traslado', estado: 'programado', fecha_inicio: iso(7200e3), es_tramo: true, vehiculo_alias: 'UVI-1' },
      { id: 3, identificador: 'TRB-0003', nombre: 'Otro', estado: 'programado', fecha_inicio: iso(7200e3), evento_inicio: iso(7300e3), es_tramo: false },
    ] }));
    montar();
    const bloque = await screen.findByTestId('trabajos-encadenados');
    expect(bloque).toHaveTextContent('TRB-0002');
    expect(bloque).toHaveTextContent('Misma salida (UVI-1)');
    expect(bloque).toHaveTextContent('Otra salida');
  });
});
