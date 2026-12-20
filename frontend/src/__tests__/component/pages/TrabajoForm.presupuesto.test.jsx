import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { create: vi.fn(), update: vi.fn() },
}));
vi.mock('../../../services/vehicles.service.js', () => ({ vehiclesService: { list: vi.fn() } }));
vi.mock('../../../services/users.service.js', () => ({ usersService: { list: vi.fn() } }));

import { trabajosService } from '../../../services/trabajos.service.js';
import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import TrabajoForm from '../../../pages/trabajos/TrabajoForm.jsx';
import { trabajoDesdePresupuesto } from '../../../utils/presupuestos.js';
import { montar } from '../../helpers/montar.jsx';

const lento = { timeout: 30000 };

// Un presupuesto aceptado, como lo devuelve el backend
const PRESUPUESTO = {
  id: 9, numero: 312, anio: 2026, cliente_nombre: 'Corotana Commercial Ltd', cliente_email: 'secreto@cliente.com',
  servicio: 'Preventivo Oasiz', lugar: 'Oasiz Madrid', servicio_fecha: '2027-02-13', servicio_fecha_fin: null,
  servicio_horario: '16:30 – 21:30', descripcion: 'Cobertura del festival',
  lineas: [{ concepto: 'Ambulancia UVI móvil como SVB', detalle: 'Dotación: 2 TES', unidades: '1.00', importe: '400.00' }],
};

const abrir = async (extra = {}, { onSaved = vi.fn() } = {}) => {
  const { inicial, referencia } = trabajoDesdePresupuesto({ ...PRESUPUESTO, ...extra });
  const r = montar(
    <TrabajoForm onSaved={onSaved} onClose={vi.fn()} inicial={inicial} presupuesto={{ id: 9, referencia }} />, { auth: false });
  await waitFor(() => expect(usersService.list).toHaveBeenCalled());
  await screen.findByText('Nuevo trabajo');
  return { ...r, onSaved };
};
const fechas = (container) => container.querySelectorAll('input[type="datetime-local"]');

describe('TrabajoForm · desde un presupuesto (v70)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vehiclesService.list.mockResolvedValue({ data: [] });
    usersService.list.mockResolvedValue({ data: [] });
  });

  it('el `inicial` se aplica: título, ubicación, descripción, previsto, tipo y horas del evento', async () => {
    const { container } = await abrir();
    expect(screen.getByPlaceholderText('Ej.: Cobertura maratón de Madrid')).toHaveValue('Preventivo Oasiz');
    expect(screen.getByPlaceholderText('Nombre del sitio o dirección')).toHaveValue('Oasiz Madrid');
    const desc = screen.getByPlaceholderText(/Qué hay que hacer/);
    expect(desc.value).toContain('Cobertura del festival');
    expect(desc.value).toContain('Presupuesto PR 312/2026 · Corotana Commercial Ltd');
    expect(desc.value).toContain('- 1 × Ambulancia UVI móvil como SVB — Dotación: 2 TES');
    expect(desc.value).not.toContain('secreto@cliente.com');
    expect(screen.getByTestId('marcar-previsto').querySelector('input')).toBeChecked();
    expect(screen.getAllByRole('combobox').some(c => c.value === 'cobertura_evento')).toBe(true);
    expect(document.getElementById('evento-desde')).toHaveValue('16:30');
    expect(document.getElementById('evento-hasta')).toHaveValue('21:30');
    // La salida y la vuelta a base, vacías
    expect([...fechas(container)].map(i => i.value)).toEqual(['', '']);
  });

  it('el recuadro «Del presupuesto» enseña número, fecha, horario y lo contratado', async () => {
    await abrir();
    const caja = screen.getByTestId('recuadro-presupuesto');
    expect(caja).toHaveTextContent('Del presupuesto PR 312/2026');
    expect(caja).toHaveTextContent('Servicio: 13/02/2027 · 16:30 – 21:30');
    expect(caja).toHaveTextContent('1 × Ambulancia UVI móvil como SVB — Dotación: 2 TES');
    expect(screen.queryByTestId('aviso-varios-dias')).toBeNull();
  });

  it('con la salida y la vuelta vacías no guarda y las marca', async () => {
    const user = userEvent.setup({ delay: null });
    await abrir();
    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    expect(await screen.findByText('Fecha inicio requerida')).toBeInTheDocument();
    expect(screen.getByText('Fecha fin requerida')).toBeInTheDocument();
    expect(trabajosService.create).not.toHaveBeenCalled();
  });

  it('el payload lleva el presupuesto_id (y las horas del evento) y avisa a quien abrió', lento, async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.create.mockResolvedValue({ id: 77 });
    const { container, onSaved } = await abrir();
    fireEvent.change(fechas(container)[0], { target: { value: '2099-02-13T15:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-02-13T23:00' } });
    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalledTimes(1));
    const payload = trabajosService.create.mock.calls[0][0];
    expect(payload).toMatchObject({ presupuesto_id: 9, nombre: 'Preventivo Oasiz', tipo: 'cobertura_evento', previsto: true, asignaciones: [] });
    expect(payload.evento_inicio).toBeTruthy();
    expect(payload.evento_fin).toBeTruthy();
    expect(payload.descripcion).not.toContain('secreto@cliente.com');
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: 77 }));
  });

  it('si es de varios días, avisa; al poner salida y vuelta sale el horario por días y «Rellenar» trae las horas del presupuesto', async () => {
    const { container } = await abrir({ servicio_fecha_fin: '2027-02-15' });
    expect(screen.getByTestId('aviso-varios-dias')).toHaveTextContent('Es de varios días: pon la salida del primer día y la vuelta del último');
    expect(screen.getByTestId('recuadro-presupuesto')).toHaveTextContent('13/02 – 15/02/2027');
    fireEvent.change(fechas(container)[0], { target: { value: '2099-02-13T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-02-15T23:00' } });
    expect(await screen.findByLabelText('Hora de inicio de cada día')).toHaveValue('16:30');
    expect(screen.getByLabelText('Hora de fin de cada día')).toHaveValue('21:30');
    fireEvent.click(screen.getByRole('button', { name: /Rellenar los 3 días/ }));
    const inicios = await screen.findAllByLabelText(/Inicio del tramo 1 del/);
    expect(inicios).toHaveLength(3);
    inicios.forEach(i => expect(i).toHaveValue('16:30'));
  });

  it('sin presupuesto (alta normal) no hay recuadro ni presupuesto_id', async () => {
    const user = userEvent.setup({ delay: null });
    trabajosService.create.mockResolvedValue({ id: 5 });
    const { container } = montar(<TrabajoForm onSaved={vi.fn()} onClose={vi.fn()} />, { auth: false });
    await screen.findByText('Nuevo trabajo');
    expect(screen.queryByTestId('recuadro-presupuesto')).toBeNull();
    await user.type(screen.getByPlaceholderText('Ej.: Cobertura maratón de Madrid'), 'Feria');
    fireEvent.change(fechas(container)[0], { target: { value: '2099-05-01T08:00' } });
    fireEvent.change(fechas(container)[1], { target: { value: '2099-05-01T20:00' } });
    await user.click(screen.getByTestId('marcar-previsto').querySelector('input'));
    await user.click(screen.getByRole('button', { name: 'Crear trabajo' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    expect(trabajosService.create.mock.calls[0][0]).not.toHaveProperty('presupuesto_id');
  });
});
