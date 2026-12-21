import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { create: vi.fn(), update: vi.fn() },
}));

import { vehiclesService } from '../../../services/vehicles.service.js';
import VehicleForm         from '../../../pages/vehicles/VehicleForm.jsx';
import { montar }          from '../../helpers/montar.jsx';

const campo = (re) => screen.getByText(re, { selector: 'label' }).parentElement.querySelector('input');
const guardar = (n = 'Crear vehículo') => screen.getByRole('button', { name: n });

function abrir({ vehicle, onSaved = vi.fn(), onClose = vi.fn() } = {}) {
  const u = userEvent.setup();
  montar(<VehicleForm vehicle={vehicle} onSaved={onSaved} onClose={onClose} />, { auth: false });
  return { u, onSaved, onClose };
}
// Las fechas se escriben con fireEvent: un input date no admite type() de userEvent en jsdom
const fecha = (re, v) => fireEvent.change(campo(re), { target: { value: v } });

const EXISTENTE = { id: 9, alias: 'Amb 9', matricula: '1234BCD', kilometros_actuales: 50000,
  fecha_matriculacion: '2020-01-01', fecha_itv: '2026-01-10', fecha_its: null,
  fecha_tarjeta_transporte: '2026-09-20', km_proximo_mantenimiento: 60000 };

beforeEach(() => {
  vi.clearAllMocks();
  vehiclesService.create.mockReset().mockResolvedValue({});
  vehiclesService.update.mockReset().mockResolvedValue({});
  // Solo Date: userEvent y las promesas siguen con reloj real
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-15T10:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('VehicleForm · validación', () => {
  it('alias y matrícula son obligatorios', async () => {
    const { u } = abrir();
    await u.click(guardar());
    expect(screen.getByText('Nombre requerido')).toBeInTheDocument();
    expect(screen.getByText('Matrícula requerida')).toBeInTheDocument();
    expect(vehiclesService.create).not.toHaveBeenCalled();
  });

  it('una matrícula mal formada da el mensaje de formato y se borra al teclear', async () => {
    const { u } = abrir();
    await u.type(campo(/^Nombre/), 'Amb');
    await u.type(campo(/^Matrícula/), 'ABC');
    await u.click(guardar());
    expect(screen.getByText(/Formato no válido/)).toBeInTheDocument();
    await u.type(campo(/^Matrícula/), '1');
    expect(screen.queryByText(/Formato no válido/)).not.toBeInTheDocument();
    expect(screen.queryByText('Nombre requerido')).not.toBeInTheDocument();
  });

  it('km de mantenimiento mal escritos («4.5») dan error', async () => {
    const { u } = abrir();
    await u.type(campo(/^Nombre/), 'Amb');
    await u.type(campo(/^Matrícula/), '1234BCD');
    await u.type(campo(/^Próximo mantenimiento/), '4.5');
    await u.click(guardar());
    expect(screen.getByText('Km no válidos')).toBeInTheDocument();
    expect(vehiclesService.create).not.toHaveBeenCalled();
  });

  it('enseña el intervalo de mantenimiento como ayuda', () => {
    abrir();
    expect(screen.getByText(/Cada 15\.000 km/)).toBeInTheDocument();
  });
});

describe('VehicleForm · alta', () => {
  it('crea normalizando la matrícula y con «45.000» como 45000', async () => {
    const { u, onSaved } = abrir();
    await u.type(campo(/^Nombre/), '  Amb nueva ');
    await u.type(campo(/^Matrícula/), '1234 bcd');
    await u.type(campo(/^Kilómetros/), '1200');
    await u.type(campo(/^Próximo mantenimiento/), '45.000');
    fecha(/^Última revisión general/, '2026-05-01');
    fecha(/^Último servicio/, '2026-06-01');
    await u.click(guardar());
    await act(async () => {});
    expect(vehiclesService.create).toHaveBeenCalledWith({
      alias: 'Amb nueva', matricula: '1234BCD', revision_material: true,
      fecha_matriculacion: null, fecha_itv: null, fecha_its: null, fecha_tarjeta_transporte: null,
      fecha_ultima_revision: '2026-05-01', fecha_ultimo_servicio: '2026-06-01',
      km_proximo_mantenimiento: 45000, kilometros_actuales: 1200,
    });
    expect(screen.getByText('Vehículo creado')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('con km en blanco no manda kilometros_actuales y el mantenimiento va a null', async () => {
    const { u } = abrir();
    await u.type(campo(/^Nombre/), 'Amb');
    await u.type(campo(/^Matrícula/), '1234BCD');
    await u.click(guardar());
    await act(async () => {});
    const payload = vehiclesService.create.mock.calls[0][0];
    expect(payload).not.toHaveProperty('kilometros_actuales');
    expect(payload.km_proximo_mantenimiento).toBeNull();
  });

  it('un error del servidor avisa con su mensaje o uno genérico, y no cierra', async () => {
    vehiclesService.create
      .mockRejectedValueOnce({ response: { data: { message: 'Matrícula duplicada' } } })
      .mockRejectedValueOnce(new Error('x'));
    const { u, onSaved } = abrir();
    await u.type(campo(/^Nombre/), 'Amb');
    await u.type(campo(/^Matrícula/), '1234BCD');
    await u.click(guardar());
    await act(async () => {});
    expect(screen.getByText('Matrícula duplicada')).toBeInTheDocument();
    await u.click(guardar());
    await act(async () => {});
    expect(screen.getByText('Error al guardar')).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('Cancelar llama a onClose', async () => {
    const { u, onClose } = abrir();
    await u.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('VehicleForm · fechas de revisión', () => {
  it('ITV anual con vehículo de menos de 5 años y semestral con 5 o más', () => {
    abrir({ vehicle: { ...EXISTENTE, fecha_matriculacion: '2024-01-01', fecha_itv: '2026-01-10' } });
    expect(screen.getByText('Anual (vehículo <5 años)')).toBeInTheDocument();
    expect(screen.getByText(/Próxima ITV:/).parentElement).toHaveTextContent('2027-01-10'.split('-').reverse().join('/'));
  });

  it('semestral para un vehículo de 5 años o más', () => {
    abrir({ vehicle: EXISTENTE });
    expect(screen.getByText('Semestral (vehículo ≥5 años)')).toBeInTheDocument();
    expect(screen.getByText(/Próxima ITV:/).parentElement).toHaveTextContent('Vencida hace 67 días');
  });

  it('próxima ITV vencida en rojo, próxima en ámbar y lejana en verde', () => {
    abrir({ vehicle: { ...EXISTENTE, fecha_its: '2026-01-10' } });
    // ITV semestral: vence 10/07/2026, ya pasó. ITS anual: 10/01/2027, lejos
    expect(screen.getByText(/Próxima ITV:/).parentElement).toHaveTextContent(/Vencida hace 67 días/);
    expect(screen.getByText(/Próxima ITV:/).parentElement).toHaveClass('text-bad-600');
    expect(screen.getByText(/Próxima ITS:/).parentElement).toHaveClass('text-ok-600');
  });

  it('la tarjeta de transporte avisa en ámbar con 60 días de umbral', () => {
    abrir({ vehicle: EXISTENTE });
    // vence el 20/09/2026, a 5 días
    const tarjeta = screen.getByText(/Tarjeta transporte:/).parentElement;
    expect(tarjeta).toHaveTextContent('Vence en 5 días');
    expect(tarjeta).toHaveClass('text-warn-600');
  });

  it('al teclear las fechas se recalculan las próximas', () => {
    abrir();
    expect(screen.queryByText(/Próxima ITV:/)).not.toBeInTheDocument();
    fecha(/^Fecha de matriculación/, '2024-01-01');
    fecha(/^Última ITV/, '2026-06-01');
    fecha(/^Última ITS/, '2026-06-01');
    fecha(/^Fecha de caducidad/, '2026-12-31');
    expect(screen.getByText(/Próxima ITV:/)).toBeInTheDocument();
    expect(screen.getByText(/Próxima ITS:/)).toBeInTheDocument();
    expect(screen.getByText(/Tarjeta transporte:/)).toBeInTheDocument();
  });

  it('sin fecha de matriculación la ITV es anual', () => {
    abrir();
    fecha(/^Última ITV/, '2026-06-01');
    expect(screen.getByText(/Próxima ITV:/).parentElement).toHaveTextContent('01/06/2027');
  });
});

describe('VehicleForm · edición', () => {
  it('casilla «Lleva revisión de material»: marcada por defecto; con 0 llega desmarcada y se manda false', async () => {
    const { u } = abrir({ vehicle: { ...EXISTENTE, revision_material: 0 } });
    const casilla = screen.getByTestId('marcar-revision-material').querySelector('input');
    expect(casilla).not.toBeChecked();
    await u.click(casilla);
    expect(casilla).toBeChecked();
    await u.click(casilla);
    await u.click(guardar('Actualizar'));
    await act(async () => {});
    expect(vehiclesService.update).toHaveBeenCalledWith(9, expect.objectContaining({ revision_material: false }));
  });

  it('precarga y actualiza con update(id, payload)', async () => {
    const { u, onSaved } = abrir({ vehicle: EXISTENTE });
    expect(screen.getByText('Editar: Amb 9')).toBeInTheDocument();
    expect(campo(/^Nombre/)).toHaveValue('Amb 9');
    await u.click(guardar('Actualizar'));
    await act(async () => {});
    expect(vehiclesService.update).toHaveBeenCalledWith(9, expect.objectContaining({
      alias: 'Amb 9', matricula: '1234BCD', kilometros_actuales: 50000, km_proximo_mantenimiento: 60000 }));
    expect(screen.getByText('Vehículo actualizado')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
  });

  it('subir los km no pide confirmación', async () => {
    const { u } = abrir({ vehicle: EXISTENTE });
    await u.clear(campo(/^Kilómetros/));
    await u.type(campo(/^Kilómetros/), '51000');
    await u.click(guardar('Actualizar'));
    await act(async () => {});
    expect(screen.queryByText('Bajar el kilometraje')).not.toBeInTheDocument();
    expect(vehiclesService.update).toHaveBeenCalled();
  });

  it('bajar los km pide confirmación: «Cancelar» no guarda', async () => {
    const { u } = abrir({ vehicle: EXISTENTE });
    await u.clear(campo(/^Kilómetros/));
    await u.type(campo(/^Kilómetros/), '40000');
    await u.click(guardar('Actualizar'));
    expect(screen.getByText('Bajar el kilometraje')).toBeInTheDocument();
    expect(screen.getByText(/por debajo de los 50[.,]000 km/)).toBeInTheDocument();
    expect(vehiclesService.update).not.toHaveBeenCalled();
    const dialogo = screen.getByText('Bajar el kilometraje').closest('div.fixed');
    await u.click(dialogo.querySelector('button.btn-secondary'));
    expect(screen.queryByText('Bajar el kilometraje')).not.toBeInTheDocument();
    expect(vehiclesService.update).not.toHaveBeenCalled();
  });

  it('bajar los km y confirmar guarda con el payload pendiente', async () => {
    const { u, onSaved } = abrir({ vehicle: EXISTENTE });
    await u.clear(campo(/^Kilómetros/));
    await u.type(campo(/^Kilómetros/), '40000');
    await u.click(guardar('Actualizar'));
    await u.click(screen.getByRole('button', { name: 'Sí, bajar el kilometraje' }));
    await act(async () => {});
    expect(vehiclesService.update).toHaveBeenCalledWith(9, expect.objectContaining({ kilometros_actuales: 40000 }));
    expect(onSaved).toHaveBeenCalled();
  });
});
