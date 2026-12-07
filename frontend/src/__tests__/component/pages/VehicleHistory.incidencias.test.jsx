import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: {
    getHistory: vi.fn(), get: vi.fn(), update: vi.fn(),
    listIncidencias: vi.fn(), listRevisiones: vi.fn(),
    createIncidencia: vi.fn(), updateIncidencia: vi.fn(),
    addIncidenciaComentario: vi.fn(),
  },
}));
vi.mock('../../../services/users.service.js', () => ({ usersService: { list: vi.fn() } }));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../services/features.service.js', () => ({
  featuresService: { getActive: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../../../services/facturas.service.js', () => ({
  facturasService: { list: vi.fn().mockResolvedValue([]), descargar: vi.fn() },
}));

import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import { facturasService } from '../../../services/facturas.service.js';
import { featuresService } from '../../../services/features.service.js';
import { iniciarSesion, ADMIN } from '../../helpers/sesion.js';
import { VEHICULO, montarFicha } from '../../helpers/fichaVehiculo.jsx';

const INC_PEND = {
  id: 1, tipo: 'mecanico', gravedad: 'grave', estado: 'pendiente',
  descripcion: 'Ruido en el motor', created_at: '2026-09-10T10:00:00Z',
  asignacion_id: 44, responsable: { id: 5, nombre: 'Ana', apellidos: 'Ruiz' },
  reportado_por: { nombre: 'Luis', apellidos: 'Gil' }, comentarios: [],
};
const INC_REV = {
  id: 2, tipo: 'fluido', gravedad: 'moderado', estado: 'en_revision',
  descripcion: 'Pierde aceite', created_at: '2026-09-11T10:00:00Z',
  responsable: null, reportado_por: { nombre: 'Luis', apellidos: 'Gil' }, comentarios: [],
};
const INC_RES = {
  id: 3, tipo: 'otro', gravedad: 'leve', estado: 'resuelto',
  descripcion: 'Rayón en puerta', created_at: '2026-09-12T10:00:00Z',
  responsable: null, reportado_por: { nombre: 'Luis', apellidos: 'Gil' },
  resuelto_por: { nombre: 'Eva', apellidos: 'Sanz' }, resuelto_at: '2026-09-13T10:00:00Z',
  comentarios: [],
};

const lento = { timeout: 30000 };

async function abrir(incidencias) {
  vehiclesService.listIncidencias.mockResolvedValue(incidencias);
  montarFicha(['/vehiculos/7?tab=incidencias']);
  await screen.findByRole('heading', { name: 'Ambulancia 3' });
  await waitFor(() => expect(usersService.list).toHaveBeenCalled());
}

describe('VehicleHistory · pestaña Incidencias', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    iniciarSesion(ADMIN);
    facturasService.list.mockResolvedValue([]);
    featuresService.getActive.mockResolvedValue([]);
    vehiclesService.getHistory.mockResolvedValue({ vehicle: VEHICULO, trabajos: [] });
    vehiclesService.get.mockResolvedValue(VEHICULO);
    vehiclesService.listRevisiones.mockResolvedValue([]);
    usersService.list.mockResolvedValue({ data: [
      { id: 5, nombre: 'Ana', apellidos: 'Ruiz', username: 'aruiz' },
      { id: 6, nombre: 'Pepe', apellidos: 'Lara', username: 'plara' },
    ] });
  });

  it('lista vacía: lo dice', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir([]);
    expect(await screen.findByText('Sin incidencias registradas')).toBeInTheDocument();
    expect(screen.getByText('0 pendientes')).toBeInTheDocument();
  });

  it('pinta pendientes, en revisión y resueltas (con opacidad)', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir([INC_PEND, INC_REV, INC_RES]);

    expect(await screen.findByText('Ruido en el motor')).toBeInTheDocument();
    expect(screen.getByText('2 pendientes')).toBeInTheDocument();
    expect(screen.getByText('1 resuelta')).toBeInTheDocument();
    expect(screen.getByText('Detectada en la asignación #44')).toBeInTheDocument();
    expect(screen.getByText(/Resuelto por: Eva Sanz/)).toBeInTheDocument();
    expect(screen.getByText('Rayón en puerta').closest('div.card')).toHaveClass('opacity-70');
    expect(screen.getByText('Pierde aceite').closest('div.card')).not.toHaveClass('opacity-70');
  });

  it('crea una incidencia con tipo, gravedad y descripción', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.createIncidencia.mockResolvedValue({ id: 9 });
    await abrir([INC_PEND]);

    await user.click(await screen.findByRole('button', { name: '+ Nueva incidencia' }));
    expect(screen.getByText(/usa «Añadir comentario»/)).toBeInTheDocument();
    const [tipo, gravedad] = screen.getAllByRole('combobox');
    await user.selectOptions(tipo, 'electrico');
    await user.selectOptions(gravedad, 'moderado');
    await user.type(screen.getByPlaceholderText(/Describe el daño/), 'Luz fundida');
    await user.click(screen.getByRole('button', { name: 'Guardar incidencia' }));

    await waitFor(() => expect(vehiclesService.createIncidencia).toHaveBeenCalledWith('7', {
      tipo: 'electrico', gravedad: 'moderado', descripcion: 'Luz fundida',
    }));
    expect(await screen.findByText('Incidencia registrada')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Describe el daño/)).not.toBeInTheDocument();
    // recarga la lista
    await waitFor(() => expect(vehiclesService.listIncidencias).toHaveBeenCalledTimes(2));
  });

  it('error al crear: avisa y deja el formulario abierto', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.createIncidencia.mockRejectedValue({ response: { data: { message: 'Descripción corta' } } });
    await abrir([]);

    await user.click(await screen.findByRole('button', { name: '+ Nueva incidencia' }));
    await user.type(screen.getByPlaceholderText(/Describe el daño/), 'x');
    await user.click(screen.getByRole('button', { name: 'Guardar incidencia' }));

    expect(await screen.findByText('Descripción corta')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Describe el daño/)).toBeInTheDocument();
    // «Cancelar» cierra el formulario
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByPlaceholderText(/Describe el daño/)).not.toBeInTheDocument();
  });

  it('error sin mensaje al crear: texto genérico', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.createIncidencia.mockRejectedValue(new Error('red'));
    await abrir([]);
    await user.click(await screen.findByRole('button', { name: '+ Nueva incidencia' }));
    await user.type(screen.getByPlaceholderText(/Describe el daño/), 'x');
    await user.click(screen.getByRole('button', { name: 'Guardar incidencia' }));
    expect(await screen.findByText('Error al guardar')).toBeInTheDocument();
  });

  it('pasa a en revisión y a resuelta', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.updateIncidencia.mockResolvedValue({});
    await abrir([INC_PEND]);

    await user.click(await screen.findByRole('button', { name: 'Marcar en revisión' }));
    await waitFor(() => expect(vehiclesService.updateIncidencia).toHaveBeenCalledWith('7', 1, { estado: 'en_revision' }));
    expect(await screen.findByText('Estado actualizado')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Marcar resuelta' }));
    await waitFor(() => expect(vehiclesService.updateIncidencia).toHaveBeenCalledWith('7', 1, { estado: 'resuelto' }));
  });

  it('error al cambiar el estado', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.updateIncidencia.mockRejectedValue(new Error('x'));
    await abrir([INC_REV]);
    await user.click(await screen.findByRole('button', { name: 'Marcar resuelta' }));
    expect(await screen.findByText('Error al actualizar')).toBeInTheDocument();
  });

  it('reasigna el responsable: cancelar y guardar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.updateIncidencia.mockResolvedValue({});
    await abrir([INC_PEND, INC_REV]);

    const botones = await screen.findAllByRole('button', { name: 'Reasignar responsable' });
    await user.click(botones[0]);
    // el responsable actual viene preseleccionado
    const selector = screen.getAllByRole('combobox').find(s => s.value === '5');
    expect(selector).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByText('Responsable', { selector: 'label' })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Reasignar responsable' })[0]);
    await user.selectOptions(screen.getAllByRole('combobox').find(s => s.value === '5'), '6');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(vehiclesService.updateIncidencia)
      .toHaveBeenCalledWith('7', 1, { responsable_user_id: 6 }));
    expect(await screen.findByText('Responsable actualizado')).toBeInTheDocument();

    // sin responsable → null
    await user.click(screen.getAllByRole('button', { name: 'Reasignar responsable' })[1]);
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(vehiclesService.updateIncidencia)
      .toHaveBeenCalledWith('7', 2, { responsable_user_id: null }));
  });

  it('error al reasignar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.updateIncidencia.mockRejectedValue({ response: { data: { message: 'No permitido' } } });
    await abrir([INC_PEND]);
    await user.click(await screen.findByRole('button', { name: 'Reasignar responsable' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('No permitido')).toBeInTheDocument();
  });

  it('error sin mensaje al reasignar: texto genérico', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.updateIncidencia.mockRejectedValue(new Error('x'));
    await abrir([INC_PEND]);
    await user.click(await screen.findByRole('button', { name: 'Reasignar responsable' }));
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Error al reasignar')).toBeInTheDocument();
  });

  it('el resumen cuenta las incidencias abiertas y enseña las últimas', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.listIncidencias.mockResolvedValue([INC_PEND, INC_REV, INC_RES]);
    montarFicha(['/vehiculos/7']);
    expect(await screen.findByText('2 incidencias sin resolver.')).toBeInTheDocument();
    expect(screen.getByText('Ruido en el motor')).toBeInTheDocument();
    expect(screen.getByText(/Responsable: Ana Ruiz/)).toBeInTheDocument();
    expect(screen.getAllByText(/Sin asignar/).length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: 'Ver todas las incidencias (3)' }));
    expect(screen.getByTestId('donde')).toHaveTextContent('/vehiculos/7?tab=incidencias');
  });

  it('un error al cargar las incidencias avisa pero la ficha sigue', lento, async () => {
    vehiclesService.listIncidencias.mockRejectedValue(new Error('x'));
    montarFicha(['/vehiculos/7']);
    expect(await screen.findByText('Error al cargar incidencias')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ambulancia 3' })).toBeInTheDocument();
  });

  it('si falla la carga de usuarios se vuelve a pedir al reabrir la pestaña', lento, async () => {
    const user = userEvent.setup({ delay: null });
    usersService.list.mockRejectedValueOnce(new Error('x'));
    vehiclesService.listIncidencias.mockResolvedValue([]);
    montarFicha(['/vehiculos/7?tab=incidencias']);
    await waitFor(() => expect(usersService.list).toHaveBeenCalledTimes(1));
    await screen.findByText('Sin incidencias registradas');
    await user.click(screen.getByRole('button', { name: 'Resumen' }));
    await user.click(screen.getByRole('button', { name: 'Incidencias' }));
    await waitFor(() => expect(usersService.list).toHaveBeenCalledTimes(2));
  });
});
