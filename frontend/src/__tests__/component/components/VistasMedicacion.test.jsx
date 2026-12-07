import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    medicacionCaducidades: vi.fn(), medicacionPendientes: vi.fn(), medicacionMovimientos: vi.fn(),
    medicacionDescarte: vi.fn(), medicacionFecha: vi.fn(), reponerMedicacion: vi.fn(), cerrarDescarte: vi.fn(),
    sembrarMedicacion: vi.fn(), reabrirDescarte: vi.fn(),
  },
}));

import { almacenService } from '../../../services/almacen.service.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import CaducidadesMedicacion from '../../../components/almacen/CaducidadesMedicacion.jsx';
import ReponerMedicacion from '../../../components/almacen/ReponerMedicacion.jsx';
import HistorialMedicacion from '../../../components/almacen/HistorialMedicacion.jsx';

const lento = { timeout: 30000 };
const UBICACIONES = [
  { id: 1, tipo: 'ambulancia', nombre: 'UVI-1', usa_minimo: true, tiene_lotes: true },
  { id: 2, tipo: 'ambulancia', nombre: 'UVI-2', usa_minimo: true, tiene_lotes: false },
  { id: 9, tipo: 'enfermeria', nombre: 'Enfermería', usa_minimo: false, tiene_lotes: false },
];

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}
function Ruta() {
  const l = useLocation();
  return <output data-testid="ruta">{l.search}</output>;
}
function montar(elemento, url = '/almacen') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}>{elemento}<Ruta /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}
const boton = (nombre) => screen.getByRole('button', { name: nombre });

beforeEach(() => { vi.resetAllMocks(); });

// ── Caducidades ───────────────────────────────────────────────────────────────

describe('CaducidadesMedicacion', () => {
  const DATOS = {
    dias_aviso: 30, hoy: '2026-12-07', recuentos: { caducado: 2, pronto: 1, sin_fecha: 4 },
    lotes: [
      { lote_id: 1, caducidad: '2026-12-01', stock: 5, estado: 'caducado', ubicacion_id: 1, ubicacion: 'UVI-1', medicamento: 'ADRENALINA' },
      { lote_id: 2, caducidad: '2026-12-20', stock: 2, estado: 'pronto', ubicacion_id: 2, ubicacion: 'UVI-2', medicamento: 'ATROPINA' },
      { lote_id: 3, caducidad: null, stock: 4, estado: 'sin_fecha', ubicacion_id: 2, ubicacion: 'UVI-2', medicamento: 'ADIRO' },
    ],
  };

  it('arranca en «Caducados», con los contadores y el umbral que dice la API', async () => {
    almacenService.medicacionCaducidades.mockResolvedValue(DATOS);
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('ADRENALINA')).toBeInTheDocument();
    expect(almacenService.medicacionCaducidades).toHaveBeenCalledWith({ estado: 'caducado', ubicacion_id: '' });
    expect(boton('Caducados · 2')).toHaveAttribute('aria-pressed', 'true');
    expect(boton('Por caducar (30 d) · 1')).toBeInTheDocument();
    expect(boton('Sin fecha · 4')).toBeInTheDocument();
    expect(screen.getByText('caducó hace 6 días')).toBeInTheDocument();
    // la ubicación, en grande
    expect(screen.getAllByText('UVI-1').some(e => e.tagName === 'P')).toBe(true);
  });

  it('cambiar de chip o de ubicación pone el filtro en la URL y vuelve a pedir', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionCaducidades.mockResolvedValue(DATOS);
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />);
    await screen.findByText('ADRENALINA');
    await user.click(boton('Sin fecha · 4'));
    await waitFor(() => expect(almacenService.medicacionCaducidades).toHaveBeenLastCalledWith({ estado: 'sin_fecha', ubicacion_id: '' }));
    expect(screen.getByTestId('ruta').textContent).toContain('estado=sin_fecha');
    await user.selectOptions(screen.getByLabelText('Ubicación'), '2');
    await waitFor(() => expect(almacenService.medicacionCaducidades).toHaveBeenLastCalledWith({ estado: 'sin_fecha', ubicacion_id: '2' }));
    expect(screen.getByTestId('ruta').textContent).toContain('ubicacion=2');
  });

  it('un estado de otra vista en la URL se ignora', async () => {
    almacenService.medicacionCaducidades.mockResolvedValue({ ...DATOS, lotes: [] });
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />, '/almacen?estado=minimo');
    expect(await screen.findByText('No hay nada caducado')).toBeInTheDocument();
    expect(almacenService.medicacionCaducidades).toHaveBeenCalledWith({ estado: 'caducado', ubicacion_id: '' });
  });

  it('los textos de «vacío» según el chip', async () => {
    almacenService.medicacionCaducidades.mockResolvedValue({ ...DATOS, lotes: [] });
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />, '/almacen?estado=pronto');
    expect(await screen.findByText('Nada caduca en los próximos 30 días')).toBeInTheDocument();
  });

  it('«Sin fecha» vacío: todo tiene fecha', async () => {
    almacenService.medicacionCaducidades.mockResolvedValue({ ...DATOS, lotes: [] });
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />, '/almacen?estado=sin_fecha');
    expect(await screen.findByText('Todo tiene fecha')).toBeInTheDocument();
  });

  it('Descartar un caducado apunta el descarte y avisa a la página', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onCambio = vi.fn();
    almacenService.medicacionCaducidades.mockResolvedValue(DATOS);
    almacenService.medicacionDescarte.mockResolvedValue({});
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} onCambio={onCambio} />);
    await screen.findByText('ADRENALINA');
    await user.click(screen.getAllByRole('button', { name: 'Descartar' })[0]);
    const popup = screen.getByRole('heading', { name: 'Descartar medicación' });
    expect(popup).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Descartar' }).at(-1));
    await waitFor(() => expect(almacenService.medicacionDescarte).toHaveBeenCalledWith(1, { motivo: 'caducidad', cantidad: 5, notas: '' }));
    expect(await screen.findByText('Descarte apuntado')).toBeInTheDocument();
    expect(onCambio).toHaveBeenCalled();
    expect(almacenService.medicacionCaducidades).toHaveBeenCalledTimes(2);
  });

  it('«Poner fecha» en los lotes sin fecha', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionCaducidades.mockResolvedValue({ ...DATOS, lotes: [DATOS.lotes[2]] });
    almacenService.medicacionFecha.mockResolvedValue({});
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />, '/almacen?estado=sin_fecha');
    await user.click(await screen.findByRole('button', { name: 'Poner fecha' }));
    fireEvent.change(screen.getByLabelText(/Caducidad/), { target: { value: '2027-03-01' } });
    await user.click(screen.getByRole('button', { name: 'Guardar fecha' }));
    await waitFor(() => expect(almacenService.medicacionFecha).toHaveBeenCalledWith(3, { caducidad: '2027-03-01', cantidad: 4 }));
    expect(await screen.findByText('Fecha puesta')).toBeInTheDocument();
  });

  it('si no carga, lo dice y deja reintentar', async () => {
    almacenService.medicacionCaducidades.mockRejectedValueOnce(new Error('No se pudieron cargar las caducidades'));
    almacenService.medicacionCaducidades.mockResolvedValue(DATOS);
    montar(<CaducidadesMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('No se pudieron cargar las caducidades')).toBeInTheDocument();
    fireEvent.click(boton('Reintentar'));
    expect(await screen.findByText('ADRENALINA')).toBeInTheDocument();
  });
});

// ── Reponer ───────────────────────────────────────────────────────────────────

describe('ReponerMedicacion', () => {
  const TARJETAS = {
    dias_aviso: 30,
    tarjetas: [
      { ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 7, medicamento: 'ADRENALINA', sugerido: 5,
        descartes: [{ id: 10, fecha: '2026-12-01T10:00:00Z', tipo: 'descarte_caducidad', descartado: 5, pendiente: 5, user: 'Ana' }],
        bajo_minimo: { stock_valido: 2, minimo: 7 } },
      { ubicacion_id: 2, ubicacion: 'UVI-2', medicamento_id: 8, medicamento: 'ADIRO', sugerido: 1,
        descartes: [{ id: 11, fecha: '2026-12-02T10:00:00Z', tipo: 'descarte_otro', descartado: 1, pendiente: 1, user: null }], bajo_minimo: null },
    ],
  };

  it('una tarjeta por ubicación y medicamento, con lo pendiente y el bajo mínimo', async () => {
    almacenService.medicacionPendientes.mockResolvedValue(TARJETAS);
    montar(<ReponerMedicacion ubicaciones={UBICACIONES} hoy="2026-12-07" />);
    const tarjeta = await screen.findByRole('article', { name: 'UVI-1 ADRENALINA' });
    expect(within(tarjeta).getByText(/5 descartados por caducidad el .* por Ana/)).toBeInTheDocument();
    expect(within(tarjeta).getByText('faltan 5')).toBeInTheDocument();
    expect(within(tarjeta).getByText('Bajo mínimo: 2 de 7')).toBeInTheDocument();
    const otra = screen.getByRole('article', { name: 'UVI-2 ADIRO' });
    expect(within(otra).getByText(/1 descartados el/)).toBeInTheDocument();
    expect(almacenService.medicacionPendientes).toHaveBeenCalledWith({ ubicacion_id: '' });
  });

  it('el desplegable de ubicación filtra por la URL', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionPendientes.mockResolvedValue(TARJETAS);
    montar(<ReponerMedicacion ubicaciones={UBICACIONES} />);
    await screen.findByRole('article', { name: 'UVI-1 ADRENALINA' });
    await user.selectOptions(screen.getByLabelText('Ubicación'), '2');
    await waitFor(() => expect(almacenService.medicacionPendientes).toHaveBeenLastCalledWith({ ubicacion_id: '2' }));
    expect(screen.getByTestId('ruta').textContent).toContain('ubicacion=2');
  });

  it('Reponer: pide la caducidad del lote nuevo y apunta la reposición', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onCambio = vi.fn();
    almacenService.medicacionPendientes.mockResolvedValue(TARJETAS);
    almacenService.reponerMedicacion.mockResolvedValue({});
    montar(<ReponerMedicacion ubicaciones={UBICACIONES} hoy="2026-12-07" onCambio={onCambio} />);
    const tarjeta = await screen.findByRole('article', { name: 'UVI-1 ADRENALINA' });
    await user.click(within(tarjeta).getByRole('button', { name: 'Reponer' }));
    fireEvent.change(screen.getByLabelText(/Caducidad del lote nuevo/), { target: { value: '2027-06-01' } });
    await user.click(screen.getByRole('button', { name: 'Apuntar reposición' }));
    await waitFor(() => expect(almacenService.reponerMedicacion).toHaveBeenCalledWith({
      ubicacion_id: 1, medicamento_id: 7, cantidad: 5, caducidad: '2027-06-01', notas: '' }));
    expect(await screen.findByText('Reposición apuntada')).toBeInTheDocument();
    expect(onCambio).toHaveBeenCalled();
    expect(almacenService.medicacionPendientes).toHaveBeenCalledTimes(2);
  });

  it('«Cerrar sin reponer» pide el motivo', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionPendientes.mockResolvedValue(TARJETAS);
    almacenService.cerrarDescarte.mockResolvedValue({});
    montar(<ReponerMedicacion ubicaciones={UBICACIONES} />);
    const tarjeta = await screen.findByRole('article', { name: 'UVI-2 ADIRO' });
    await user.click(within(tarjeta).getByRole('button', { name: 'Cerrar sin reponer' }));
    await user.type(screen.getByLabelText(/Motivo/), 'Desabastecido');
    await user.click(screen.getAllByRole('button', { name: 'Cerrar sin reponer' }).at(-1));
    await waitFor(() => expect(almacenService.cerrarDescarte).toHaveBeenCalledWith(11, 'Desabastecido'));
    expect(await screen.findByText('Descarte cerrado sin reponer')).toBeInTheDocument();
  });

  it('mientras haya ubicaciones con lista mínima sin cargar, el botón carga todas las vacías', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionPendientes.mockResolvedValue({ dias_aviso: 30, tarjetas: [] });
    almacenService.sembrarMedicacion.mockResolvedValue({ message: 'Lista mínima cargada' });
    montar(<ReponerMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('No hay nada que reponer')).toBeInTheDocument();
    // UVI-2 usa lista y no tiene lotes; Enfermería no usa lista: solo 1
    await user.click(boton('Cargar la lista mínima en las vacías (1)'));
    expect(screen.getByText('Se cargará en:')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cargar' }));
    await waitFor(() => expect(almacenService.sembrarMedicacion).toHaveBeenCalledWith({ todas_vacias: true }));
    expect(await screen.findByText('Lista mínima cargada')).toBeInTheDocument();
  });

  it('sin ubicaciones vacías no hay botón de carga', async () => {
    almacenService.medicacionPendientes.mockResolvedValue({ dias_aviso: 30, tarjetas: [] });
    montar(<ReponerMedicacion ubicaciones={[UBICACIONES[0]]} />);
    await screen.findByText('No hay nada que reponer');
    expect(screen.queryByRole('button', { name: /Cargar la lista mínima/ })).not.toBeInTheDocument();
  });

  it('si no carga, lo dice y deja reintentar', async () => {
    almacenService.medicacionPendientes.mockRejectedValueOnce(new Error('No se pudo cargar lo pendiente de reponer'));
    almacenService.medicacionPendientes.mockResolvedValue(TARJETAS);
    montar(<ReponerMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('No se pudo cargar lo pendiente de reponer')).toBeInTheDocument();
    fireEvent.click(boton('Reintentar'));
    expect(await screen.findByRole('article', { name: 'UVI-1 ADRENALINA' })).toBeInTheDocument();
  });
});

// ── Historial ─────────────────────────────────────────────────────────────────

describe('HistorialMedicacion', () => {
  const MOV = (id, extra = {}) => ({
    id, tipo: 'uso', cantidad: -1, fecha: '2026-12-01T10:00:00Z', ubicacion: 'UVI-1', ubicacion_id: 1,
    medicamento: 'ADRENALINA', tipo_dosis: 'inyectable', caducidad: '2027-03-01', usuario: 'Ana', notas: null, ...extra,
  });
  const DESCARTE = (id, extra) => MOV(id, { tipo: 'descarte_caducidad', cantidad: -5, ...extra });
  const PAG = (total = 3, totalPages = 1) => ({ total, page: 1, totalPages, hasPrev: false, hasNext: totalPages > 1 });

  it('los tres estados de reposición de un descarte: repuesto, pendiente y cerrado', async () => {
    almacenService.medicacionMovimientos.mockResolvedValue({
      pagination: PAG(4),
      data: [
        DESCARTE(1, { repuesto: 5, pendiente: 0, cierre: null,
          reposiciones: [{ fecha: '2026-12-04T09:00:00Z', cantidad: 5, user: 'Luis', caducidad_nueva: '2027-06-01' }] }),
        DESCARTE(2, { repuesto: 3, pendiente: 2, cierre: null, reposiciones: [{ fecha: '2026-12-04T09:00:00Z', cantidad: 3 }] }),
        DESCARTE(3, { repuesto: 0, pendiente: 0, reposiciones: [],
          cierre: { fecha: '2026-12-03T10:00:00Z', user: 'Ana Pérez', motivo: 'Ya no se lleva' } }),
        MOV(4),
      ],
    });
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />, '/almacen?tipo=descartes');
    expect(await screen.findByText('Repuesto 5/5 el 04/12 por Luis · cad. 01/06/2027')).toBeInTheDocument();
    expect(screen.getByText('Repuesto 3/5 · Pendiente: 2')).toBeInTheDocument();
    expect(screen.getByText('Cerrado sin reponer: Ya no se lleva')).toBeInTheDocument();
    expect(screen.getByText('4 movimientos')).toBeInTheDocument();
    expect(boton('Descartes')).toHaveAttribute('aria-pressed', 'true');
    expect(almacenService.medicacionMovimientos).toHaveBeenCalledWith(expect.objectContaining({ tipo: 'descartes', page: 1, limit: 50 }));
  });

  it('deshacer el cierre de un descarte', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onCambio = vi.fn();
    almacenService.medicacionMovimientos.mockResolvedValue({
      pagination: PAG(1),
      data: [DESCARTE(3, { repuesto: 0, pendiente: 0, reposiciones: [], cierre: { fecha: '2026-12-03T10:00:00Z', user: null, motivo: 'x' } })],
    });
    almacenService.reabrirDescarte.mockResolvedValue({});
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} onCambio={onCambio} />);
    await user.click(await screen.findByRole('button', { name: 'Deshacer' }));
    await waitFor(() => expect(almacenService.reabrirDescarte).toHaveBeenCalledWith(3));
    expect(await screen.findByText('Cierre deshecho')).toBeInTheDocument();
    expect(onCambio).toHaveBeenCalled();
    expect(almacenService.medicacionMovimientos).toHaveBeenCalledTimes(2);
  });

  it('si deshacer falla, lo avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionMovimientos.mockResolvedValue({
      pagination: PAG(1),
      data: [DESCARTE(3, { repuesto: 0, pendiente: 0, reposiciones: [], cierre: { fecha: '2026-12-03T10:00:00Z', user: 'Ana', motivo: 'x' } })],
    });
    almacenService.reabrirDescarte.mockRejectedValue(new Error('Ese descarte no está cerrado'));
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />);
    await user.click(await screen.findByRole('button', { name: 'Deshacer' }));
    expect(await screen.findByText('Ese descarte no está cerrado')).toBeInTheDocument();
  });

  it('los demás tipos enseñan la cantidad con signo y no llevan estado de reposición', async () => {
    almacenService.medicacionMovimientos.mockResolvedValue({
      pagination: PAG(2),
      data: [MOV(1, { notas: 'Servicio 12' }), MOV(2, { tipo: 'alta', cantidad: 4, caducidad: null, usuario: null })],
    });
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('Servicio 12')).toBeInTheDocument();
    expect(screen.getByText('−1')).toBeInTheDocument();
    expect(screen.getByText('+4')).toBeInTheDocument();
    expect(screen.getByText('Sin fecha')).toBeInTheDocument();
    expect(screen.queryByText(/Pendiente/)).not.toBeInTheDocument();
  });

  it('los filtros van a la URL y vuelven a la página 1', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionMovimientos.mockResolvedValue({ pagination: PAG(0, 0), data: [] });
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />, '/almacen?pagina=3');
    expect(await screen.findByText('No hay movimientos')).toBeInTheDocument();
    await user.click(boton('Reposiciones'));
    await waitFor(() => expect(almacenService.medicacionMovimientos).toHaveBeenLastCalledWith(expect.objectContaining({ tipo: 'reposiciones', page: 1 })));
    await user.selectOptions(screen.getByLabelText('Ubicación'), '9');
    await waitFor(() => expect(almacenService.medicacionMovimientos).toHaveBeenLastCalledWith(expect.objectContaining({ ubicacion_id: '9' })));
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-31' } });
    await waitFor(() => expect(almacenService.medicacionMovimientos).toHaveBeenLastCalledWith(expect.objectContaining({ desde: '2026-12-01', hasta: '2026-12-31' })));
  });

  it('el buscador de medicamento llega a la API', lento, async () => {
    almacenService.medicacionMovimientos.mockResolvedValue({ pagination: PAG(0, 0), data: [] });
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />, '/almacen?buscar=adre');
    await screen.findByText('No hay movimientos');
    expect(almacenService.medicacionMovimientos).toHaveBeenCalledWith(expect.objectContaining({ medicamento: 'adre' }));
    expect(screen.getByLabelText('Buscar medicamento')).toHaveValue('adre');
  });

  it('pagina con Anterior y Siguiente', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionMovimientos.mockResolvedValue({
      pagination: { total: 120, page: 2, totalPages: 3, hasPrev: true, hasNext: true }, data: [MOV(1)],
    });
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />, '/almacen?pagina=2');
    expect(await screen.findByText('Página 2 de 3')).toBeInTheDocument();
    await user.click(boton('Siguiente'));
    await waitFor(() => expect(almacenService.medicacionMovimientos).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3 })));
    await user.click(boton('Anterior'));
    await waitFor(() => expect(almacenService.medicacionMovimientos).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
  });

  it('un movimiento en singular, y si no carga lo dice', async () => {
    almacenService.medicacionMovimientos.mockResolvedValueOnce({ pagination: PAG(1), data: [MOV(1)] });
    const { unmount } = montar(<HistorialMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('1 movimiento')).toBeInTheDocument();
    unmount();
    almacenService.medicacionMovimientos.mockRejectedValueOnce(new Error('No se pudo cargar el historial de medicación'));
    montar(<HistorialMedicacion ubicaciones={UBICACIONES} />);
    expect(await screen.findByText('No se pudo cargar el historial de medicación')).toBeInTheDocument();
  });
});
