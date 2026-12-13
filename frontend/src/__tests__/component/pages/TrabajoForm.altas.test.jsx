import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { create: vi.fn(), update: vi.fn() },
}));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn() },
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn() },
}));

import { trabajosService } from '../../../services/trabajos.service.js';
import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import TrabajoForm from '../../../pages/trabajos/TrabajoForm.jsx';
import { montar } from '../../helpers/montar.jsx';

const lento = { timeout: 30000 };

const USERS = [
  { id: 50, nombre: 'Carla', apellidos: 'Ruiz', username: 'carla', activo: 1 },
  { id: 51, nombre: 'Pablo', apellidos: 'Gil', username: 'pablo', activo: 1 },
  { id: 52, nombre: 'Rosa', apellidos: 'Mora', username: 'rosa', activo: 1 },
];
const VEHICULOS = [
  { id: 1, alias: 'UVI-1', matricula: '1111AAA' },
  { id: 2, alias: 'SVB-2', matricula: '2222BBB' },
];

const abrir = async (trabajo, { onSaved = vi.fn(), onClose = vi.fn() } = {}) => {
  const r = montar(<TrabajoForm trabajo={trabajo} onSaved={onSaved} onClose={onClose} />, { auth: false });
  await waitFor(() => expect(usersService.list).toHaveBeenCalled());
  await screen.findByText(trabajo ? 'Editar trabajo' : 'Nuevo trabajo');
  await screen.findAllByRole('option', { name: /UVI-1/ }).catch(() => {});
  return { ...r, onSaved, onClose };
};

/** Elige a `nombre` en el buscador número `n` de miembros (mouseDown, como el resto de tests). */
async function elegir(user, n, texto, nombre) {
  const campo = screen.getAllByPlaceholderText('Buscar por nombre o usuario…')[n];
  await user.click(campo);
  await user.type(campo, texto);
  fireEvent.mouseDown(await screen.findByText(nombre));
}

/** Como `elegir`, pero dentro de un bloque (equipo o ambulancia). */
async function elegirEn(user, bloque, texto, nombre) {
  const campo = within(bloque).getAllByPlaceholderText('Buscar por nombre o usuario…').at(-1);
  await user.click(campo);
  await user.type(campo, texto);
  fireEvent.mouseDown(await screen.findByText(nombre));
}
const bloqueEquipo = () => screen.getByText('Equipo del trabajo', { selector: 'label' }).parentElement;
const bloqueAmb = (n) => screen.getByText(`Ambulancia ${n}`).closest('div.space-y-3');
const km = (container) => container.querySelector('input[inputmode="numeric"]');

const fechas = (container) => container.querySelectorAll('input[type="datetime-local"]');

describe('TrabajoForm · alta con ambulancias y personal', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vehiclesService.list.mockResolvedValue({ data: VEHICULOS });
    usersService.list.mockResolvedValue({ data: USERS });
  });

  it('rellena un trabajo con una ambulancia y un grupo de solo personal y lo crea', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.create.mockResolvedValue({ id: 99 });
    const { container, onSaved } = await abrir(null);

    await user.type(screen.getByPlaceholderText('Ej.: Cobertura maratón de Madrid'), 'Maratón');
    await user.type(screen.getByPlaceholderText(/Qué hay que hacer/), 'Punto de encuentro: meta');
    await user.selectOptions(screen.getAllByRole('combobox')[0], screen.getAllByRole('combobox')[0].querySelectorAll('option')[1].value);
    await user.type(screen.getByPlaceholderText('Nombre del sitio o dirección'), 'Retiro');
    fireEvent.change(fechas(container)[0], { target: { value: '2099-05-01T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-05-01T20:00' } });
    // horas del evento
    fireEvent.change(document.getElementById('evento-desde'), { target: { value: '09:00' } });
    fireEvent.change(document.getElementById('evento-hasta'), { target: { value: '19:00' } });

    await elegir(user, 0, 'Carla', 'Carla Ruiz');       // coordinador
    await user.click(screen.getByRole('button', { name: '+ Añadir al equipo del trabajo' }));
    await elegirEn(user, bloqueEquipo(), 'Pablo', 'Pablo Gil');   // equipo del trabajo

    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia' }));
    expect(screen.getByText('Ambulancia 1')).toBeInTheDocument();
    const selectVehiculo = screen.getByRole('option', { name: /UVI-1/ }).closest('select');
    await user.selectOptions(selectVehiculo, '1');
    await elegirEn(user, bloqueAmb(1), 'Rosa', 'Rosa Mora');       // conductor
    await user.type(km(container), '1000');
    const notas = screen.getAllByPlaceholderText('Opcional').find(i => i.maxLength === 1000);
    await user.type(notas, 'Llevar suero');
    // fechas propias de la ambulancia
    fireEvent.change(fechas(container)[2], { target: { value: '2099-05-01T08:30' } });
    fireEvent.change(fechas(container)[3], { target: { value: '2099-05-01T19:30' } });

    await user.click(screen.getByTestId('anadir-solo-personal'));
    expect(screen.getByText('Solo personal (sin ambulancia) · 2')).toBeInTheDocument();
    expect(screen.getByText('Notas para este grupo')).toBeInTheDocument();
    await elegirEn(user, screen.getByText('Solo personal (sin ambulancia) · 2').closest('div.space-y-3'), 'Pablo', 'Pablo Gil');      // responsable del grupo

    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalledTimes(1));
    const enviado = trabajosService.create.mock.calls[0][0];
    expect(enviado).toMatchObject({ nombre: 'Maratón', ubicacion: 'Retiro' });
    expect(enviado.asignaciones).toHaveLength(2);
    expect(enviado.asignaciones[0]).toMatchObject({ vehicle_id: 1, notas: 'Llevar suero' });
    expect(onSaved).toHaveBeenCalledWith({ id: 99 });
    expect(await screen.findByText('Trabajo creado')).toBeInTheDocument();
  });

  it('una ambulancia sin vehículo o repetida no se guarda; Quitar la elimina', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = await abrir(null);
    await user.type(screen.getByPlaceholderText('Ej.: Cobertura maratón de Madrid'), 'Feria');
    fireEvent.change(fechas(container)[0], { target: { value: '2099-05-01T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-05-01T20:00' } });
    await elegir(user, 0, 'Carla', 'Carla Ruiz');

    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia' }));
    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    expect(await screen.findByText('Cada ambulancia necesita el vehículo y al menos un conductor')).toBeInTheDocument();
    expect(trabajosService.create).not.toHaveBeenCalled();

    // escribir en la ambulancia limpia el error
    await user.type(km(container), '5');
    expect(screen.queryByText('Cada ambulancia necesita el vehículo y al menos un conductor')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Quitar' }));
    expect(screen.queryByText('Ambulancia 1')).not.toBeInTheDocument();
  });

  it('un vehículo ya elegido no se ofrece en la otra fila', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir(null);
    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia' }));
    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia' }));
    const selects = screen.getAllByRole('option', { name: /UVI-1/ }).map(o => o.closest('select'));
    await user.selectOptions(selects[0], '1');
    const segundo = screen.getAllByRole('option', { name: /SVB-2/ })[1].closest('select');
    expect(within(segundo).queryByRole('option', { name: /UVI-1/ })).not.toBeInTheDocument();
    expect(within(selects[0]).getByRole('option', { name: /UVI-1/ })).toBeInTheDocument();
  });

  it('el error del servidor al guardar se avisa, con mensaje o genérico', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.create
      .mockRejectedValueOnce({ response: { data: { message: 'Fechas imposibles' } } })
      .mockRejectedValueOnce(new Error('x'));
    const { container } = await abrir(null);
    await user.type(screen.getByPlaceholderText('Ej.: Cobertura maratón de Madrid'), 'Feria');
    fireEvent.change(fechas(container)[0], { target: { value: '2099-05-01T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-05-01T20:00' } });
    await elegir(user, 0, 'Carla', 'Carla Ruiz');

    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    expect(await screen.findByText('Fechas imposibles')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    expect(await screen.findByText('Error al guardar')).toBeInTheDocument();
  });

  it('los avisos del servidor al crear se cuentan sin impedir guardar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.create.mockResolvedValue({
      id: 9,
      avisos_alta: [
        { solapes: [{ nombre: 'Ana Ruiz' }], vehiculo_ocupado: [{ origen: 'trabajo', nombre: 'Otro', fecha_inicio: '2099-05-01T08:00:00Z', fecha_fin: '2099-05-01T10:00:00Z' }], fuera_del_trabajo: true },
      ],
    });
    const { container, onSaved } = await abrir(null);
    await user.type(screen.getByPlaceholderText('Ej.: Cobertura maratón de Madrid'), 'Feria');
    fireEvent.change(fechas(container)[0], { target: { value: '2099-05-01T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-05-01T20:00' } });
    await elegir(user, 0, 'Carla', 'Carla Ruiz');
    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));

    expect(await screen.findByText(/Ana Ruiz ya tiene otra asignación/)).toBeInTheDocument();
    expect(screen.getByText(/el trabajo «Otro»/)).toBeInTheDocument();
    expect(screen.getByText(/las horas de una ambulancia se salen/)).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('un trabajo de varios días ofrece horario por días y, por ambulancia, el propio', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = await abrir(null);
    fireEvent.change(fechas(container)[0], { target: { value: '2099-05-01T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-05-03T20:00' } });
    expect(screen.queryByTestId('evento-trabajo')).not.toBeInTheDocument();
    expect(screen.getByText('Horario por días')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia' }));
    const bloque = screen.getByTestId('horario-ambulancia-0');
    expect(bloque).toHaveTextContent('El trabajo no tiene horario por días');

    await user.click(screen.getByRole('button', { name: /Rellenar los 3 días/ }));
    expect(screen.getByTestId('horario-ambulancia-0')).toHaveTextContent(/: /);
    // «Horario propio» copia lo heredado
    await user.click(within(screen.getByTestId('horario-ambulancia-0')).getAllByRole('radio')[1]);
    expect(within(screen.getByTestId('horario-ambulancia-0')).getByTestId('horario-jornadas')).toBeInTheDocument();
    // y se vuelve a «Igual que el trabajo»
    await user.click(within(screen.getByTestId('horario-ambulancia-0')).getAllByRole('radio')[0]);
    expect(within(screen.getByTestId('horario-ambulancia-0')).queryByTestId('horario-jornadas')).not.toBeInTheDocument();
  });

  it('cambiar de tipo y activar «previsto» quita la exigencia de coordinador', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir(null);
    const tipo = screen.getAllByRole('combobox')[0];
    const otro = tipo.querySelectorAll('option')[2].value;
    await user.selectOptions(tipo, otro);
    expect(tipo).toHaveValue(otro);
    await user.click(screen.getByRole('checkbox', { name: /Trabajo previsto/ }));
    expect(screen.getByText('(cuando se sepa)')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Trabajo previsto/ }));
    expect(screen.queryByText('(cuando se sepa)')).not.toBeInTheDocument();
  });

  it('las dos listas de carga que fallan no rompen el formulario', lento, async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vehiclesService.list.mockRejectedValue(new Error('x'));
    usersService.list.mockRejectedValue(new Error('y'));
    montar(<TrabajoForm onSaved={vi.fn()} onClose={vi.fn()} />, { auth: false });
    await waitFor(() => expect(log).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Nuevo trabajo')).toBeInTheDocument();
    log.mockRestore();
  });

  it('Cancelar cierra', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const { onClose } = await abrir(null);
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('TrabajoForm · edición', () => {
  const TRABAJO = {
    id: 34, nombre: 'Congreso', estado: 'activo', usuarios: [],
    fecha_inicio: '2026-10-20T06:00:00Z', fecha_fin: '2026-10-22T20:00:00Z',
    coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }],
    asignaciones: [
      { id: 167, estado: 'activa', vehiculo_alias: 'UVI-1', fecha_fin: '2026-10-22T20:00:00Z',
        responsables: [{ id: 51, nombre: 'Pablo', apellidos: 'Gil' }] },
      { id: 168, estado: 'programada', solo_personal: true, fecha_fin: '2026-10-22T20:00:00Z' },
    ],
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vehiclesService.list.mockResolvedValue({ data: VEHICULOS });
    usersService.list.mockResolvedValue({ data: USERS });
  });

  it('muestra los conductores que entran solos y no las ambulancias del alta', lento, async () => {
    await abrir(TRABAJO);
    expect(screen.getByTestId('conductores-equipo')).toHaveTextContent('Pablo Gil');
    expect(screen.queryByRole('button', { name: '+ Añadir ambulancia' })).not.toBeInTheDocument();
  });

  it('con varias ambulancias que acababan con él, lo dice en plural y avisa si no se pueden alargar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.update.mockResolvedValue({
      id: 34, ambulancias_no_alargadas: [{ nombre: 'UVI-1' }, { nombre: 'SVB-2' }], ambulancias_alargadas: 2,
    });
    const { container } = await abrir(TRABAJO);
    fireEvent.change(fechas(container)[1], { target: { value: '2026-10-21T10:00' } });
    const casilla = screen.getByTestId('mover-fin-ambulancias');
    expect(casilla).toHaveTextContent('sus 2 ambulancias');
    expect(casilla).toHaveTextContent('UVI-1, Solo personal acababan con el trabajo');
    expect(casilla).toHaveTextContent('(aunque esté en curso)');
    expect(casilla).toHaveTextContent('La que empiece después del fin nuevo');

    await user.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText(/No se ha cambiado el fin de UVI-1, SVB-2: empiezan después/)).toBeInTheDocument();
    expect(screen.getByText('Sus 2 ambulancias terminan ahora con el trabajo')).toBeInTheDocument();
    expect(screen.getByText('Trabajo actualizado')).toBeInTheDocument();
  });

  it('una sola no alargada y una alargada, en singular', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.update.mockResolvedValue({ id: 34, ambulancias_no_alargadas: [{ nombre: 'UVI-1' }], ambulancias_alargadas: 1 });
    await abrir(TRABAJO);
    await user.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText(/empieza después del fin nuevo o ya tiene jornadas fichadas más tarde. Revísala a mano/)).toBeInTheDocument();
    expect(screen.getByText('Su ambulancia termina ahora con el trabajo')).toBeInTheDocument();
  });

  it('el horario por días y el del evento se pueden editar en un trabajo de un solo día', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.update.mockResolvedValue({ id: 5 });
    const { container } = await abrir({
      id: 5, nombre: 'Partido', usuarios: [], fecha_inicio: '2026-10-15T08:00:00Z', fecha_fin: '2026-10-15T20:00:00Z',
      coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }],
    });
    expect(screen.getByTestId('evento-trabajo')).toBeInTheDocument();
    fireEvent.change(document.getElementById('evento-desde'), { target: { value: '18:00' } });
    fireEvent.change(document.getElementById('evento-hasta'), { target: { value: '17:00' } });
    await user.click(screen.getByRole('button', { name: 'Actualizar' }));
    expect(await screen.findByText(/evento/i, { selector: 'p.field-error' })).toBeInTheDocument();
    expect(trabajosService.update).not.toHaveBeenCalled();
    // añadir a alguien al equipo del trabajo
    await user.click(screen.getByRole('button', { name: '+ Añadir al equipo del trabajo' }));
    await elegirEn(user, bloqueEquipo(), 'Rosa', 'Rosa Mora');
    expect(container).toBeTruthy();
  });
});
