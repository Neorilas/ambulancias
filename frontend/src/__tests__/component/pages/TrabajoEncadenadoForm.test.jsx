import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const notify = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));
vi.mock('../../../services/trabajos.service.js', () => ({ trabajosService: { create: vi.fn() } }));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn().mockResolvedValue({ data: [
    { id: 7, alias: 'UVI-1', matricula: '7777AAA' }, { id: 8, alias: 'SVB-2', matricula: '8888BBB' },
  ] }) },
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn().mockResolvedValue({ data: [
    { id: 20, nombre: 'Ana', apellidos: 'Ruiz' }, { id: 40, nombre: 'Dani', apellidos: 'Sanz' }, { id: 60, nombre: 'Rosa', apellidos: 'Gil' }, { id: 30, nombre: 'Eva', apellidos: 'Gil' }, { id: 50, nombre: 'Carla', apellidos: 'Ruiz' },
  ] }) },
}));

import { trabajosService }      from '../../../services/trabajos.service.js';
import TrabajoEncadenadoForm    from '../../../components/trabajos/TrabajoEncadenadoForm.jsx';
import { toInputDatetime }      from '../../../utils/dateUtils.js';
import { MSG_ENCADENADO_ATRASADO } from '../../../utils/encadenados.js';

const AMBULANCIA = {
  id: 201, vehicle_id: 7, vehiculo_alias: 'UVI-1', matricula: '7777AAA', estado: 'activa',
  fecha_inicio: '2026-10-15T06:00:00Z', fecha_fin: '2026-10-15T14:00:00Z',
  responsables: [{ id: 20, nombre: 'Ana', apellidos: 'Ruiz' }], personal: [{ id: 30, nombre: 'Eva', apellidos: 'Gil' }],
};
const AMBULANCIA_2 = {
  id: 202, vehicle_id: 8, vehiculo_alias: 'SVB-2', matricula: '8888BBB', estado: 'programada',
  fecha_inicio: '2026-10-15T06:00:00Z', fecha_fin: '2026-10-15T15:00:00Z',
  responsables: [{ id: 40, nombre: 'Dani', apellidos: 'Sanz' }], personal: [],
};
const PADRE = {
  id: 10, identificador: 'TRB-0001', nombre: 'Cobertura', tipo: 'cobertura_evento',
  evento_inicio: '2026-10-15T07:00:00Z', evento_fin: '2026-10-15T10:00:00Z',
  coordinadores: [{ id: 50, nombre: 'Carla', apellidos: 'Ruiz' }],
  usuarios: [{ user_id: 30 }, { user_id: 20 }, { user_id: 40 }, { user_id: 60 }],
  asignaciones: [AMBULANCIA],
};
const PADRE_DOS = { ...PADRE, asignaciones: [AMBULANCIA, AMBULANCIA_2] };

const alta = (over = {}) => ({ id: 20, identificador: 'TRB-0002', avisos_alta: [], ...over });

function montar(props = {}) {
  const onSaved = vi.fn(); const onClose = vi.fn();
  render(
    <>
      <TrabajoEncadenadoForm trabajo={PADRE} onSaved={onSaved} onClose={onClose} {...props} />
    </>
  );
  return { onSaved, onClose };
}

const poner = (etiqueta, valor) => fireEvent.change(screen.getByLabelText(etiqueta, { exact: false }), { target: { value: valor } });

async function rellenar({ inicio = '2026-10-15T13:30', fin = '2026-10-15T14:30' } = {}) {
  await screen.findByTestId('form-encadenado');
  fireEvent.change(screen.getByPlaceholderText('Ej.: Traslado al hospital'), { target: { value: 'Traslado' } });
  const [ini, finEl] = document.querySelectorAll('input[type="datetime-local"]');
  fireEvent.change(ini, { target: { value: inicio } });
  fireEvent.change(finEl, { target: { value: fin } });
}

describe('TrabajoEncadenadoForm', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('viene precargado del padre: tipo, ambulancia y el texto de la misma salida', async () => {
    montar();
    expect(await screen.findByDisplayValue('Cobertura de evento')).toBeInTheDocument();
    expect(screen.getByTestId('texto-ambulancia-0')).toHaveTextContent('Va en la misma salida: sin fotos entre medias');
    expect(screen.getByText('Trabajo encadenado tras TRB-0001')).toBeInTheDocument();
  });

  it('con la misma ambulancia manda el padre, de dónde sale y la vuelta a base (por defecto fin + 1 h)', async () => {
    trabajosService.create.mockResolvedValue(alta());
    const { onSaved } = montar();
    await rellenar();
    // Vuelta por defecto: el mayor entre la actual (14:00 UTC) y fin + 1 h.
    // El fin se teclea en hora española (14:30 = 12:30 UTC; +1 h = 13:30 UTC),
    // así que gana la actual. Sin depender de la zona de la máquina: la CI va
    // en UTC y un `new Date('…T14:30:00')` local daba otro resultado allí.
    const vuelta = screen.getByLabelText('Vuelta a base prevista');
    expect(vuelta.value).toBe(toInputDatetime('2026-10-15T14:00:00Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    const body = trabajosService.create.mock.calls[0][0];
    expect(body.encadenar_a).toBeUndefined();
    expect(body.asignaciones[0].encadenar_a).toBe(201);
    expect(body).toMatchObject({ trabajo_padre_id: 10, nombre: 'Traslado', tipo: 'cobertura_evento' });
    expect(body.vuelta_base).toBeTruthy();
    expect(body.coordinadores).toEqual([50]);
    expect(body.asignaciones[0]).toMatchObject({ vehicle_id: 7, responsables: [20], personal: [30] });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('con otra ambulancia lo dice y no manda vuelta a base', async () => {
    trabajosService.create.mockResolvedValue(alta());
    montar();
    await rellenar();
    const select = await screen.findByDisplayValue('UVI-1 (7777AAA)');
    fireEvent.change(select, { target: { value: '8' } });
    expect(screen.getByTestId('texto-ambulancia-0')).toHaveTextContent('Salida propia');
    expect(screen.queryByLabelText('Vuelta a base prevista')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    const body = trabajosService.create.mock.calls[0][0];
    expect(body.vuelta_base).toBeUndefined();
    expect(body.asignaciones[0].vehicle_id).toBe(8);
    expect(body.trabajo_padre_id).toBe(10);
    expect(body.asignaciones[0].encadenar_a).toBeUndefined();
  });

  it('avisa si empieza antes del fin del evento anterior y si el padre no tiene evento', async () => {
    const { rerender } = render(
      <>
        <TrabajoEncadenadoForm trabajo={{ ...PADRE, evento_inicio: null, evento_fin: null }}
          onSaved={() => {}} onClose={() => {}} />
      </>
    );
    expect(await screen.findByTestId('aviso-padre-sin-evento')).toBeInTheDocument();
    rerender(
      <>
        <TrabajoEncadenadoForm trabajo={PADRE} onSaved={() => {}} onClose={() => {}} />
      </>
    );
    expect(screen.queryByTestId('aviso-antes-del-evento')).not.toBeInTheDocument();
    const [ini] = document.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(ini, { target: { value: toInputDatetime('2026-10-15T08:00:00Z') } });
    expect(screen.getByTestId('aviso-antes-del-evento')).toBeInTheDocument();
  });

  it('valida lo básico y que la vuelta a base no sea anterior al fin del evento', async () => {
    montar();
    await rellenar();
    fireEvent.change(screen.getByLabelText('Vuelta a base prevista'), { target: { value: '2026-10-15T10:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    expect(await screen.findByText('La vuelta a base no puede ser anterior al fin del evento')).toBeInTheDocument();
    expect(trabajosService.create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Ej.: Traslado al hospital'), { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    expect(await screen.findByText('Nombre requerido')).toBeInTheDocument();
  });

  it('enseña los avisos del alta y, si falla, el error del servidor', async () => {
    trabajosService.create.mockResolvedValueOnce(alta({ avisos_alta: [{ avisos_encadenado: ['Empieza antes de tiempo'], solapes: [], vehiculo_ocupado: [] }] }));
    const { onSaved } = montar();
    await rellenar();
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    await waitFor(() => expect(notify.warning).toHaveBeenCalledWith('Empieza antes de tiempo', 10000));
    expect(onSaved).toHaveBeenCalled();
  });

  it('un error del servidor se enseña y no cierra', async () => {
    trabajosService.create.mockRejectedValueOnce({ response: { data: { message: 'La ambulancia ya ha vuelto' } } });
    const { onSaved } = montar();
    await rellenar();
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('La ambulancia ya ha vuelto'));
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('con dos ambulancias precarga las dos, con el equipo sin la gente de ninguna', async () => {
    trabajosService.create.mockResolvedValue(alta());
    montar({ trabajo: PADRE_DOS });
    await screen.findByTestId('fila-ambulancia-1');
    expect(screen.getByTestId('texto-ambulancia-0')).toHaveTextContent('misma salida');
    expect(screen.getByTestId('texto-ambulancia-1')).toHaveTextContent('misma salida');
    await rellenar();
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    // La vuelta por defecto (la más tardía, 15:00 UTC) retrasa la de UVI-1 (14:00): se avisa antes
    expect(await screen.findByTestId('aviso-encadenado-atrasado')).toHaveTextContent('Vuelta a base de UVI-1');
    fireEvent.click(screen.getByRole('button', { name: 'Guardar igual' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    const body = trabajosService.create.mock.calls[0][0];
    expect(body.usuarios).toEqual([60]);
    expect(body.asignaciones.map(a => [a.vehicle_id, a.encadenar_a])).toEqual([[7, 201], [8, 202]]);
    expect(body.vuelta_base).toBeTruthy();
  });

  it('quitar una ambulancia la saca del payload; la última no se puede quitar', async () => {
    trabajosService.create.mockResolvedValue(alta());
    montar({ trabajo: PADRE_DOS });
    await screen.findByTestId('fila-ambulancia-1');
    const quitar = () => within(screen.getByTestId('fila-ambulancia-0')).getAllByRole('button', { name: /^Quitar$/ });
    fireEvent.click(quitar()[0]);
    expect(screen.queryByTestId('fila-ambulancia-1')).not.toBeInTheDocument();
    expect(quitar()[0]).toBeDisabled();
    await rellenar();
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    const body = trabajosService.create.mock.calls[0][0];
    expect(body.asignaciones.map(a => [a.vehicle_id, a.encadenar_a])).toEqual([[8, 202]]);
  });

  it('con dos, la vuelta por defecto es la más tardía de las que siguen', async () => {
    montar({ trabajo: PADRE_DOS });
    await rellenar();
    expect(screen.getByLabelText('Vuelta a base prevista').value).toBe(toInputDatetime('2026-10-15T15:00:00Z'));
  });

  describe('aviso de la vuelta a base y del fin del padre (2026-12-09)', () => {
    const PADRE_CON_FIN = { ...PADRE, fecha_fin: '2026-10-15T14:00:00Z' };

    it('una vuelta posterior a la actual avisa antes de mandar: «Volver» deja el formulario sin guardar', async () => {
      montar({ trabajo: PADRE_CON_FIN });
      await rellenar();
      poner('Vuelta a base prevista', toInputDatetime('2026-10-15T15:30:00Z'));
      fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
      const aviso = await screen.findByTestId('aviso-encadenado-atrasado');
      expect(aviso).toHaveTextContent(MSG_ENCADENADO_ATRASADO);
      expect(aviso).toHaveTextContent('Vuelta a base de UVI-1: 15/10 16:00 → 15/10 17:30');
      expect(aviso).toHaveTextContent('Fin del trabajo padre TRB-0001: 15/10 16:00 → 15/10 17:30');
      fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
      expect(screen.queryByTestId('aviso-encadenado-atrasado')).not.toBeInTheDocument();
      expect(trabajosService.create).not.toHaveBeenCalled();
      expect(screen.getByTestId('form-encadenado')).toBeInTheDocument();
    });

    it('«Guardar igual» crea y no repite el mismo aviso que devuelve el backend', async () => {
      trabajosService.create.mockResolvedValueOnce(alta({ avisos_alta: [{ solapes: [], vehiculo_ocupado: [],
        avisos_encadenado: [MSG_ENCADENADO_ATRASADO] }] }));
      const { onSaved } = montar({ trabajo: PADRE_CON_FIN });
      await rellenar();
      poner('Vuelta a base prevista', toInputDatetime('2026-10-15T15:30:00Z'));
      fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Guardar igual' }));
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(trabajosService.create.mock.calls[0][0].vuelta_base).toBe('2026-10-15T15:30');
      expect(notify.warning).not.toHaveBeenCalledWith(MSG_ENCADENADO_ATRASADO, 10000);
    });

    it('solo el padre corto (la vuelta no cambia) también avisa', async () => {
      montar({ trabajo: { ...PADRE, fecha_fin: '2026-10-15T13:00:00Z' } });
      await rellenar();
      fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
      const aviso = await screen.findByTestId('aviso-encadenado-atrasado');
      expect(aviso).not.toHaveTextContent('Vuelta a base');
      expect(aviso).toHaveTextContent('Fin del trabajo padre TRB-0001: 15/10 15:00 → 15/10 16:00');
    });

    it('si el aviso no salió antes, el del backend se enseña tras guardar', async () => {
      trabajosService.create.mockResolvedValueOnce(alta({ avisos_alta: [{ solapes: [], vehiculo_ocupado: [],
        avisos_encadenado: [MSG_ENCADENADO_ATRASADO] }] }));
      const { onSaved } = montar();
      await rellenar();
      fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(notify.warning).toHaveBeenCalledWith(MSG_ENCADENADO_ATRASADO, 10000);
    });
  });

  it('Cancelar cierra', async () => {
    const { onClose } = montar();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('TrabajoEncadenadoForm · fotos opcionales (v78)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('en la misma salida la casilla no se enseña y no se guarda marcada', async () => {
    trabajosService.create.mockResolvedValue(alta());
    montar({ trabajo: { ...PADRE, fotos_opcionales: 1 } });
    await rellenar();
    expect(screen.queryByTestId('marcar-fotos-opcionales')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Crear trabajo encadenado' }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    expect(trabajosService.create.mock.calls[0][0].fotos_opcionales).toBe(false);
  });

  it('con una ambulancia de salida propia la casilla sale, con lo heredado', async () => {
    montar({ trabajo: { ...PADRE, fotos_opcionales: 1 } });
    await rellenar();
    fireEvent.change(await screen.findByDisplayValue('UVI-1 (7777AAA)'), { target: { value: '8' } });
    expect(screen.getByRole('checkbox', { name: /Fotos opcionales/ })).toBeChecked();
    trabajosService.create.mockResolvedValue(alta());
    fireEvent.click(screen.getByRole('button', { name: /^Crear trabajo/ }));
    await waitFor(() => expect(trabajosService.create).toHaveBeenCalled());
    expect(trabajosService.create.mock.calls[0][0].fotos_opcionales).toBe(true);
  });
});
