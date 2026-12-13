import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { get: vi.fn(), create: vi.fn(), update: vi.fn() },
}));
vi.mock('../../../services/vehicles.service.js', () => ({ vehiclesService: { list: vi.fn() } }));
vi.mock('../../../services/users.service.js', () => ({ usersService: { list: vi.fn() } }));
vi.mock('../../../services/trabajos.service.js', () => ({ trabajosService: { get: vi.fn() } }));

import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { Avisos } from '../../helpers/montar.jsx';
import AsignacionForm from '../../../pages/asignaciones/AsignacionForm.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';
import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import { trabajosService } from '../../../services/trabajos.service.js';

const VEHS = [
  { id: 1, alias: 'Ambulancia Uno', matricula: '1111AAA' },
  { id: 2, alias: 'Ambulancia Dos', matricula: '2222BBB' },
  { id: 3, alias: 'Ambulancia Tres', matricula: '3333CCC' },
];
const USERS = [
  { id: 61, nombre: 'Ana', apellidos: 'Ruiz', username: 'ana' },
  { id: 62, nombre: 'Luis', apellidos: 'Gil', username: 'luis' },
  { id: 63, nombre: 'Eva', apellidos: 'Paz', username: 'eva' },
];

const montar = async (props = {}) => {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const r = render(
    <NotificationProvider>
      <AsignacionForm onSaved={onSaved} onClose={onClose} {...props} />
      <Avisos />
    </NotificationProvider>
  );
  await act(async () => {});
  return { ...r, onSaved, onClose };
};
const fechas = (c) => [...c.ownerDocument.querySelectorAll('input[type="datetime-local"]')];
const cajas = () => screen.getAllByPlaceholderText(/Buscar por nombre/);
const elegir = (i, nombre) => {
  fireEvent.focus(cajas()[i]);
  fireEvent.mouseDown(screen.getByText(nombre, { selector: 'li span' }));
};
const guardar = (nombre) => fireEvent.click(screen.getByRole('button', { name: nombre }));
const vehiculo = () => screen.getAllByRole('combobox')[0];

const EN_5_DIAS = new Date(Date.now() + 5 * 86400000);
const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

const rellenarAlta = async (user, c) => {
  await user.selectOptions(vehiculo(), '2');
  elegir(0, 'Ana Ruiz');
  const [ini, fin] = fechas(c);
  fireEvent.change(ini, { target: { value: local(new Date(EN_5_DIAS.getTime())) } });
  fireEvent.change(fin, { target: { value: local(new Date(EN_5_DIAS.getTime() + 8 * 3600000)) } });
};

describe('AsignacionForm — alta y guardado', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vehiclesService.list.mockResolvedValue({ data: VEHS });
    usersService.list.mockResolvedValue({ data: USERS });
    trabajosService.get.mockResolvedValue({ horario: [] });
    asignacionesService.create.mockResolvedValue({});
    asignacionesService.update.mockResolvedValue({});
  });

  it('vacío, valida vehículo, responsable y fechas; teclear borra el error de su campo', async () => {
    await montar();
    guardar('Crear asignación');
    expect(await screen.findByText('Selecciona un vehículo')).toBeInTheDocument();
    expect(screen.getByText('Selecciona al menos un responsable')).toBeInTheDocument();
    expect(screen.getByText('Fecha inicio requerida')).toBeInTheDocument();
    expect(screen.getByText('Fecha fin requerida')).toBeInTheDocument();
    expect(asignacionesService.create).not.toHaveBeenCalled();
    await userEvent.setup().selectOptions(vehiculo(), '1');
    expect(screen.queryByText('Selecciona un vehículo')).not.toBeInTheDocument();
    elegir(0, 'Ana Ruiz');
    expect(screen.queryByText('Selecciona al menos un responsable')).not.toBeInTheDocument();
  });

  it('una fecha de fin anterior al inicio no se acepta', async () => {
    const { container } = await montar();
    const [ini, fin] = fechas(container);
    fireEvent.change(ini, { target: { value: '2099-01-02T10:00' } });
    fireEvent.change(fin, { target: { value: '2099-01-01T10:00' } });
    guardar('Crear asignación');
    expect(await screen.findByText('Fecha fin debe ser posterior a fecha inicio')).toBeInTheDocument();
    fireEvent.change(fin, { target: { value: '2099-01-03T10:00' } });
    expect(screen.queryByText('Fecha fin debe ser posterior a fecha inicio')).not.toBeInTheDocument();
  });

  it('crea con vehículo, responsables, equipo, km y notas; avisa y llama a onSaved', async () => {
    const user = userEvent.setup();
    const { container, onSaved } = await montar();
    await rellenarAlta(user, container);
    await user.click(screen.getByRole('button', { name: '+ Añadir al equipo' }));
    elegir(1, 'Luis Gil');
    await user.type(screen.getByPlaceholderText('p. ej. 125000'), '45000');
    await user.type(screen.getByPlaceholderText(/Observaciones/), '  Llevar camilla ');
    guardar('Crear asignación');
    await act(async () => {});
    expect(asignacionesService.create).toHaveBeenCalledTimes(1);
    const payload = asignacionesService.create.mock.calls[0][0];
    expect(payload).toMatchObject({ vehicle_id: 2, km_inicio: 45000, responsables: [61], personal: [62], notas: '  Llevar camilla ' });
    expect(payload).not.toHaveProperty('trabajo_id');
    expect(screen.getByText('Asignación creada')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('sin km manda null y sin notas manda null', async () => {
    const user = userEvent.setup();
    const { container } = await montar();
    await rellenarAlta(user, container);
    guardar('Crear asignación');
    await act(async () => {});
    expect(asignacionesService.create.mock.calls[0][0]).toMatchObject({ km_inicio: null, notas: null });
  });

  it('un servidor que avisa de solapes, ambulancia ocupada y horas fuera del trabajo: tres avisos', async () => {
    const user = userEvent.setup();
    asignacionesService.create.mockResolvedValue({
      solapes: [{ nombre: 'Ana Ruiz' }],
      vehiculo_ocupado: [{ origen: 'trabajo', nombre: 'Maratón', fecha_inicio: '2026-09-15T08:00:00Z', fecha_fin: '2026-09-15T20:00:00Z' }],
      fuera_del_trabajo: true,
    });
    const { container, onSaved } = await montar();
    await rellenarAlta(user, container);
    guardar('Crear asignación');
    await act(async () => {});
    expect(screen.getByText('Aviso: Ana Ruiz ya tiene otra asignación en esas fechas')).toBeInTheDocument();
    expect(screen.getByText(/esa ambulancia ya está en el trabajo «Maratón»/)).toBeInTheDocument();
    expect(screen.getByText('Aviso: las horas de esta ambulancia se salen de las del trabajo')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('un error del servidor avisa con su mensaje o el genérico y no cierra', async () => {
    const user = userEvent.setup();
    const { container, onSaved } = await montar();
    await rellenarAlta(user, container);
    asignacionesService.create.mockRejectedValueOnce({ response: { data: { message: 'Vehículo ocupado' } } });
    guardar('Crear asignación');
    expect(await screen.findByText('Vehículo ocupado')).toBeInTheDocument();
    asignacionesService.create.mockRejectedValueOnce(new Error('x'));
    guardar('Crear asignación');
    expect(await screen.findByText('Error al guardar la asignación')).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('«Cancelar» cierra', async () => {
    const { onClose } = await montar();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('añadir, cambiar y quitar un responsable; el equipo no repite a quien ya es responsable', async () => {
    const user = userEvent.setup();
    await montar();
    elegir(0, 'Ana Ruiz');
    await user.click(screen.getByRole('button', { name: '+ Añadir otro responsable' }));
    expect(cajas()).toHaveLength(2);
    elegir(1, 'Luis Gil');
    await user.click(screen.getAllByRole('button', { name: 'Quitar' })[1]);
    expect(cajas()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: '+ Añadir al equipo' }));
    fireEvent.focus(cajas()[1]);
    expect(screen.queryByText('Ana Ruiz', { selector: 'li span' })).toBeNull();
  });
});

describe('AsignacionForm — alta dentro de un trabajo', () => {
  const TRABAJO = {
    id: 40, nombre: 'Maratón', fecha_inicio: '2099-03-01T08:00:00.000Z', fecha_fin: '2099-03-01T20:00:00.000Z',
    horario: [], asignaciones: [{ vehicle_id: 1, estado: 'activa' }, { vehicle_id: 3, estado: 'cancelada' }],
    coordinadores: [{ id: 63 }],
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vehiclesService.list.mockResolvedValue({ data: VEHS });
    usersService.list.mockResolvedValue({ data: USERS });
    asignacionesService.create.mockResolvedValue({});
  });

  it('no ofrece las ambulancias que ya van (salvo la cancelada), pide al menos un conductor y manda trabajo_id', async () => {
    const user = userEvent.setup();
    await montar({ trabajo: TRABAJO });
    const opciones = [...vehiculo().querySelectorAll('option')].map(o => o.textContent);
    expect(opciones.some(t => t.includes('Ambulancia Uno'))).toBe(false);
    expect(opciones.some(t => t.includes('Ambulancia Tres'))).toBe(true);
    expect(screen.getByText('Conductores')).toBeInTheDocument();
    guardar('Añadir ambulancia');
    expect(await screen.findByText('Selecciona al menos un conductor')).toBeInTheDocument();
    await user.selectOptions(vehiculo(), '2');
    elegir(0, 'Ana Ruiz');
    guardar('Añadir ambulancia');
    await act(async () => {});
    expect(asignacionesService.create.mock.calls[0][0]).toMatchObject({ vehicle_id: 2, trabajo_id: 40, responsables: [61] });
  });

  it('marcar y desmarcar «Solo personal»: vacía vehículo y km y, al volver, deja un solo conductor', async () => {
    const user = userEvent.setup();
    await montar({ trabajo: TRABAJO });
    const casilla = screen.getByRole('checkbox', { name: /Solo personal/ });
    await user.selectOptions(vehiculo(), '2');
    await user.click(casilla);
    expect(screen.getByText('Responsables')).toBeInTheDocument();
    elegir(0, 'Ana Ruiz');
    await user.click(screen.getByRole('button', { name: '+ Añadir otro responsable' }));
    elegir(1, 'Luis Gil');
    await user.click(casilla);
    expect(vehiculo()).toHaveValue('');
    expect(cajas().length).toBeGreaterThanOrEqual(2);     // un conductor y Luis pasa al equipo
  });

  it('solo personal se crea con solo_personal: true y sin vehículo', async () => {
    const user = userEvent.setup();
    await montar({ trabajo: TRABAJO });
    await user.click(screen.getByRole('checkbox', { name: /Solo personal/ }));
    elegir(0, 'Eva Paz');
    guardar('Añadir personal');
    await act(async () => {});
    const payload = asignacionesService.create.mock.calls[0][0];
    expect(payload).toMatchObject({ solo_personal: true, responsables: [63], trabajo_id: 40 });
    expect(payload).not.toHaveProperty('vehicle_id');
  });

  it('entre los desplegables, la gente asociada al trabajo va primero', async () => {
    await montar({ trabajo: TRABAJO });
    fireEvent.focus(cajas()[0]);
    expect(screen.getByText('Asociados al trabajo')).toBeInTheDocument();
  });
});

describe('AsignacionForm — edición', () => {
  const COMPLETA = (o = {}) => ({
    id: 173, vehicle_id: 2, user_id: 61, estado: 'programada',
    fecha_inicio: '2099-03-01T08:00:00.000Z', fecha_fin: '2099-03-01T20:00:00.000Z',
    inicio_real_at: null, llegada_servicio_at: null, km_inicio: 1200, notas: 'nota',
    responsables: [{ id: 61, nombre: 'Ana', apellidos: 'Ruiz', username: 'ana' }], personal: [],
    evidencias: [], incidencias: [], ...o,
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vehiclesService.list.mockResolvedValue({ data: VEHS });
    usersService.list.mockResolvedValue({ data: USERS });
    trabajosService.get.mockResolvedValue({ horario: [] });
    asignacionesService.update.mockResolvedValue({});
  });

  it('cambiar de vehículo vacía los km y volver a la original los recupera', async () => {
    const user = userEvent.setup();
    await montar({ asignacion: COMPLETA() });
    const km = screen.getByPlaceholderText('p. ej. 125000');
    expect(km).toHaveValue(1200);
    await user.selectOptions(vehiculo(), '3');
    expect(km).toHaveValue(null);
    await user.selectOptions(vehiculo(), '2');
    expect(km).toHaveValue(1200);
  });

  it('guarda con update y «Asignación actualizada»; avisa si vuelve a programada', async () => {
    asignacionesService.update.mockResolvedValue({ vuelta_a_programada: true });
    const { onSaved } = await montar({ asignacion: COMPLETA() });
    guardar('Guardar cambios');
    await act(async () => {});
    expect(asignacionesService.update).toHaveBeenCalledWith(173, expect.objectContaining({ vehicle_id: 2, km_inicio: 1200 }));
    expect(screen.getByText('Asignación actualizada')).toBeInTheDocument();
    expect(screen.getByText('La ambulancia vuelve a estar programada')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('desde el listado (la fila sin miembros) pide la ficha completa y rellena el formulario', async () => {
    asignacionesService.get.mockResolvedValue(COMPLETA({ responsables: [{ id: 62, nombre: 'Luis', apellidos: 'Gil', username: 'luis' }],
      personal: [{ id: 63, nombre: 'Eva', apellidos: 'Paz', username: 'eva' }] }));
    await montar({ asignacion: { id: 173, vehicle_id: 2, user_id: 61, estado: 'programada',
      fecha_inicio: '2099-03-01T08:00:00.000Z', fecha_fin: '2099-03-01T20:00:00.000Z' } });
    expect(asignacionesService.get).toHaveBeenCalledWith(173);
    expect(cajas().map(c => c.value)).toEqual(['Luis Gil', 'Eva Paz']);
  });

  it('si la ficha completa falla no rompe', async () => {
    const consola = vi.spyOn(console, 'error').mockImplementation(() => {});
    asignacionesService.get.mockRejectedValue(new Error('x'));
    await montar({ asignacion: { id: 173, vehicle_id: 2, user_id: 61, estado: 'programada',
      fecha_inicio: '2099-03-01T08:00:00.000Z', fecha_fin: '2099-03-01T20:00:00.000Z' } });
    expect(screen.getByText('Comprobando…')).toBeInTheDocument();
    consola.mockRestore();
  });

  it.each([
    [{ evidencias: [{ id: 1 }] }, /evidencia fotográfica/],
    [{ incidencias: [{ id: 1 }] }, /incidencias registradas/],
    [{ revision_material: { inicio: { id: 1 } } }, /revisión de material/],
  ])('con %j el vehículo no se puede cambiar', async (extra, texto) => {
    await montar({ asignacion: COMPLETA(extra) });
    expect(vehiculo()).toBeDisabled();
    expect(screen.getByText(texto)).toBeInTheDocument();
  });

  it('en un trabajo con varios conductores los enseña a todos y deja quitar o añadir', async () => {
    await montar({ asignacion: COMPLETA({
      trabajo_id: 40, trabajo_nombre: 'Maratón',
      responsables: [{ id: 61, nombre: 'Ana', apellidos: 'Ruiz' }, { id: 62, nombre: 'Luis', apellidos: 'Gil' }],
    }) });
    expect(screen.getAllByLabelText('Quitar')).toHaveLength(2);
    expect(screen.getByText('+ Añadir otro conductor')).toBeInTheDocument();
    expect(screen.getByText('Trabajo:').parentElement).toHaveTextContent('Maratón');
  });

  it('el horario propio: «Igual que el trabajo» ↔ propio, con validación del tramo', async () => {
    const user = userEvent.setup();
    trabajosService.get.mockResolvedValue({ horario: [{ inicio: '2099-03-01T08:00:00.000Z', fin: '2099-03-02T20:00:00.000Z' }] });
    asignacionesService.update.mockResolvedValue({});
    await montar({ asignacion: COMPLETA({
      trabajo_id: 40, fecha_fin: '2099-03-02T20:00:00.000Z',
    }) });
    expect(screen.getByTestId('horario-asignacion')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Horario propio de esta ambulancia'));
    expect(screen.getByLabelText(/Inicio del tramo 1/)).toBeInTheDocument();
    // un tramo sin hora completa no se guarda
    fireEvent.change(screen.getAllByLabelText(/Inicio del tramo 1/)[0], { target: { value: '' } });
    guardar('Guardar cambios');
    expect(await screen.findByText(/Completa las horas/)).toBeInTheDocument();
    expect(asignacionesService.update).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('Igual que el trabajo'));
    expect(screen.queryByText(/Completa las horas/)).not.toBeInTheDocument();
    guardar('Guardar cambios');
    await act(async () => {});
    expect(asignacionesService.update).toHaveBeenCalled();
  });

  it('si el trabajo no se puede pedir, el horario hereda de lo que había', async () => {
    trabajosService.get.mockRejectedValue(new Error('x'));
    await montar({ asignacion: COMPLETA({ trabajo_id: 40, fecha_fin: '2099-03-03T20:00:00.000Z' }) });
    expect(screen.getByTestId('horario-asignacion')).toBeInTheDocument();
  });
});
