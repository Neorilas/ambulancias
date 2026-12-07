import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: {
    getHistory: vi.fn(), get: vi.fn(), update: vi.fn(),
    listIncidencias: vi.fn(), listRevisiones: vi.fn(),
  },
}));
vi.mock('../../../services/users.service.js', () => ({ usersService: { list: vi.fn() } }));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../services/features.service.js', () => ({
  featuresService: { getActive: vi.fn() },
}));
vi.mock('../../../services/facturas.service.js', () => ({
  facturasService: { list: vi.fn(), descargar: vi.fn() },
}));

import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import { facturasService } from '../../../services/facturas.service.js';
import { featuresService } from '../../../services/features.service.js';
import { tabInicial } from '../../../pages/vehicles/VehicleHistory.jsx';
import { iniciarSesion, ADMIN, GESTOR } from '../../helpers/sesion.js';
import { VEHICULO, montarFicha } from '../../helpers/fichaVehiculo.jsx';

const lento = { timeout: 30000 };

const foto = (id, extra = {}) => ({
  id, tipo_imagen: 'frontal', momento: 'inicio', image_url: `/u/${id}.jpg`,
  fecha: '2026-09-18T06:10:00.000Z',
  subido_por: { id: 3, nombre: 'Jose', apellidos: 'Lopez' }, ...extra,
});
const GRUPO = {
  tipo: 'trabajo', trabajo_id: 5, asignacion_id: null, referencia: 'TRB-2026-0005',
  estado: 'finalizado', fecha_inicio: '2026-09-18T05:00:00.000Z', fecha_fin: '2026-09-19T05:00:00.000Z',
  km_inicio: 1000, km_fin: 1240, responsable_nombre: 'Jose Lopez', personal_nombres: 'Ana, Luis',
  material_usado: 'Guantes y gasas',
  fotos: [foto(1), foto(2, { momento: 'general', tipo_imagen: 'danos' }), foto(3, { momento: 'fin', tipo_imagen: 'raro' })],
};

describe('tabInicial', () => {
  it('?tab= manda si es una pestaña que existe', () => {
    expect(tabInicial('/vehiculos/7', '?tab=incidencias')).toBe('incidencias');
    expect(tabInicial('/vehiculos/7', '?tab=revisiones')).toBe('revisiones');
    expect(tabInicial('/vehiculos/7', '?tab=fotos')).toBe('fotos');
  });
  it('una pestaña inventada cae al valor por la ruta', () => {
    expect(tabInicial('/vehiculos/7', '?tab=nada')).toBe('resumen');
    expect(tabInicial('/vehiculos/7/historial', '?tab=nada')).toBe('fotos');
    expect(tabInicial('/vehiculos/7/historial')).toBe('fotos');
    expect(tabInicial('/vehiculos/7')).toBe('resumen');
  });
});

describe('VehicleHistory · fotos, edición y carga', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    iniciarSesion(ADMIN);
    featuresService.getActive.mockResolvedValue([]);
    facturasService.list.mockResolvedValue([]);
    vehiclesService.getHistory.mockResolvedValue({ vehicle: VEHICULO, trabajos: [GRUPO] });
    vehiclesService.get.mockResolvedValue(VEHICULO);
    vehiclesService.update.mockResolvedValue(VEHICULO);
    vehiclesService.listIncidencias.mockResolvedValue([]);
    vehiclesService.listRevisiones.mockResolvedValue([]);
    usersService.list.mockResolvedValue({ data: [] });
  });

  it('la tarjeta del trabajo se pliega y se despliega, con sus datos', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montarFicha(['/vehiculos/7/historial']);
    expect(await screen.findByText('TRB-2026-0005')).toBeInTheDocument();
    expect(screen.getByText('+ Ana, Luis')).toBeInTheDocument();
    expect(screen.getByText('Guantes y gasas')).toBeInTheDocument();
    expect(screen.getByText(/240 km/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Ver trabajo/ })).toHaveAttribute('href', '/trabajos/5');

    await user.click(screen.getByText('TRB-2026-0005'));
    expect(screen.queryByText('Guantes y gasas')).not.toBeInTheDocument();
    await user.click(screen.getByText('TRB-2026-0005'));
    expect(screen.getByText('Guantes y gasas')).toBeInTheDocument();
  });

  it('sin fotos y sin referencia: «Sin fotografías» y título genérico', lento, async () => {
    vehiclesService.getHistory.mockResolvedValue({
      vehicle: VEHICULO,
      trabajos: [{ ...GRUPO, referencia: null, trabajo_id: null, fotos: [], km_inicio: null, material_usado: null }],
    });
    montarFicha(['/vehiculos/7/historial']);
    expect(await screen.findByText('Fotos sueltas')).toBeInTheDocument();
    expect(screen.getByText('Sin fotografías', { selector: 'p.text-sm' })).toBeInTheDocument();
  });

  it('sin trabajos: estado vacío de la pestaña', lento, async () => {
    vehiclesService.getHistory.mockResolvedValue({ vehicle: VEHICULO, trabajos: [] });
    montarFicha(['/vehiculos/7/historial']);
    expect(await screen.findByText('Aún no se ha registrado ninguna foto de este vehículo')).toBeInTheDocument();
  });

  it('el visor: flechas, teclas, miniaturas, clic dentro no cierra y Esc / × cierran', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montarFicha(['/vehiculos/7/historial']);
    await screen.findByText('TRB-2026-0005');
    await user.click(screen.getAllByRole('button', { name: /Frontal/ })[0]);

    expect(await screen.findByText('1 / 3')).toBeInTheDocument();
    await user.click(screen.getByText('›'));
    expect(screen.getByText('2 / 3')).toBeInTheDocument();
    await user.click(screen.getByText('‹'));
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    // clic dentro del visor no lo cierra
    await user.click(screen.getByText('1 / 3'));
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    // tipo desconocido: se pinta tal cual, con su momento
    expect(screen.getByText('Fin · raro')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(screen.getByText('1 / 3')).toBeInTheDocument();

    // miniatura del visor
    const miniaturas = screen.getAllByRole('button').filter(b => b.querySelector('img') && b.className.includes('w-14'));
    await user.click(miniaturas[1]);
    expect(screen.getByText('2 / 3')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('2 / 3')).not.toBeInTheDocument());

    await user.click(screen.getAllByRole('button', { name: /Frontal/ })[0]);
    await user.click(await screen.findByText('×'));
    expect(screen.queryByText('1 / 3')).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /Frontal/ })[0]);
    await screen.findByText('1 / 3');
    await user.click(screen.getByText('1 / 3').closest('div.fixed'));
    expect(screen.queryByText('1 / 3')).not.toBeInTheDocument();
  });

  it('error al cargar el historial: mensaje y «← Volver» al listado', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.getHistory.mockRejectedValue({ response: { data: { message: 'No existe' } } });
    montarFicha(['/vehiculos/7']);
    expect(await screen.findByText('No existe')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '← Volver' }));
    expect(screen.getByText('listado de vehículos')).toBeInTheDocument();
  });

  it('error de red sin cuerpo: usa el mensaje del error', lento, async () => {
    vehiclesService.getHistory.mockRejectedValue(new Error('Network Error'));
    montarFicha(['/vehiculos/7']);
    expect(await screen.findByText('Network Error')).toBeInTheDocument();
  });

  it('error al cargar la ficha completa avisa y mantiene la cabecera', lento, async () => {
    vehiclesService.get.mockRejectedValue(new Error('x'));
    montarFicha(['/vehiculos/7']);
    expect(await screen.findByText('Error al cargar la ficha del vehículo')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ambulancia 3' })).toBeInTheDocument();
  });

  it('error del servidor al guardar la edición', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.update.mockRejectedValueOnce({ response: { data: { message: 'Matrícula repetida' } } })
      .mockRejectedValueOnce(new Error('x'));
    montarFicha(['/vehiculos/7']);
    await user.click(await screen.findByRole('button', { name: 'Editar' }));
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('Matrícula repetida')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('Error al guardar')).toBeInTheDocument();
  });

  it('valida la matrícula y los km del próximo mantenimiento', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montarFicha(['/vehiculos/7']);
    await user.click(await screen.findByRole('button', { name: 'Editar' }));

    const matricula = screen.getByDisplayValue('1234BCD');
    await user.clear(matricula);
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('Matrícula requerida')).toBeInTheDocument();
    expect(screen.getByText('Revisa los datos: hay campos sin rellenar o mal escritos')).toBeInTheDocument();

    await user.type(matricula, 'xx');
    await user.type(screen.getByPlaceholderText('Ej: 45.000'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText('Km no válidos')).toBeInTheDocument();
    expect(vehiclesService.update).not.toHaveBeenCalled();
    // escribir en un campo limpia su error
    await user.clear(screen.getByPlaceholderText('Ej: 45.000'));
    expect(screen.queryByText('Km no válidos')).not.toBeInTheDocument();
  });

  it('editando se pueden tocar todas las fechas y los km; «Descartar» sale', lento, async () => {
    const user = userEvent.setup({ delay: null });
    montarFicha(['/vehiculos/7']);
    await user.click(await screen.findByRole('button', { name: 'Editar' }));

    const fechas = document.querySelectorAll('input[type="date"]');
    expect(fechas.length).toBe(6);
    fechas.forEach((f, i) => fireEvent.change(f, { target: { value: `2026-0${i + 1}-15` } }));
    expect(screen.getByText('Tienes cambios sin guardar.')).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue('120000'), { target: { value: '121000' } });
    fireEvent.change(screen.getByPlaceholderText('Ej: 45.000'), { target: { value: '130000' } });
    expect(screen.getByText('(quedan 9.000 km)')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Ej: 45.000'), { target: { value: '120000' } });
    expect(screen.getByText(/pasado 1\.000 km/)).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Ej: 45.000'), { target: { value: '121000' } });
    expect(screen.getByText(/toca ya/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(screen.queryByText('Tienes cambios sin guardar.')).not.toBeInTheDocument();
  });

  it('con cambios sin guardar el navegador pregunta al recargar; sin ellos o al descartar, no', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const alta = vi.spyOn(window, 'addEventListener');
    const baja = vi.spyOn(window, 'removeEventListener');
    montarFicha(['/vehiculos/7']);
    await user.click(await screen.findByRole('button', { name: 'Editar' }));
    expect(alta.mock.calls.some(c => c[0] === 'beforeunload')).toBe(false);

    await user.type(screen.getByDisplayValue('Ambulancia 3'), '!');
    const registro = alta.mock.calls.find(c => c[0] === 'beforeunload');
    expect(registro).toBeTruthy();
    const evento = new Event('beforeunload', { cancelable: true });
    registro[1](evento);
    expect(evento.defaultPrevented).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(baja.mock.calls.some(c => c[0] === 'beforeunload')).toBe(true);
    alta.mockRestore();
    baja.mockRestore();
  });

  it('el resumen sin datos de asignaciones, km ni fechas pone guiones', lento, async () => {
    const pelado = { id: 7, matricula: '1234BCD', alias: 'Ambulancia 3' };
    vehiclesService.getHistory.mockResolvedValue({ vehicle: pelado, trabajos: [] });
    vehiclesService.get.mockResolvedValue(pelado);
    montarFicha(['/vehiculos/7']);
    await screen.findByRole('heading', { name: 'Ambulancia 3' });
    await waitFor(() => expect(vehiclesService.get).toHaveBeenCalled());
    expect((await screen.findAllByText('—')).length).toBeGreaterThan(4);
  });

  it('«Ver todas las revisiones» abre la pestaña; con una revisión la nombra', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.listRevisiones.mockResolvedValue([
      { id: 1, tipo: 'itv', fecha_revision: '2026-02-02', resultado: 'aprobado', creado_por_nombre: 'A', created_at: '2026-02-02T10:00:00Z' },
    ]);
    montarFicha(['/vehiculos/7']);
    await user.click(await screen.findByRole('button', { name: 'Ver todas las revisiones (1)' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('?tab=revisiones');
  });

  // «Ver en el mapa» va con el permiso `ver_mapa_flota` (v55): administrador sí, gestor no.
  it('con `ver_mapa_flota` (admin), la ficha enlaza al mapa', lento, async () => {
    montarFicha(['/vehiculos/7']);
    expect(await screen.findByRole('link', { name: 'Ver en el mapa' })).toHaveAttribute('href', '/flota?vehiculo=7');
  });

  it('un gestor, sin `ver_mapa_flota`, no ve el enlace al mapa', lento, async () => {
    iniciarSesion(GESTOR);
    montarFicha(['/vehiculos/7']);
    await screen.findAllByText('Ambulancia 3');
    expect(screen.queryByRole('link', { name: 'Ver en el mapa' })).not.toBeInTheDocument();
  });
});
