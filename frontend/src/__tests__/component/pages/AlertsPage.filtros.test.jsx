import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { listAlertas: vi.fn() },
}));

import { vehiclesService } from '../../../services/vehicles.service.js';
import AlertsPage          from '../../../pages/AlertsPage.jsx';
import { montar, esperarCarga } from '../../helpers/montar.jsx';
import { isDismissed } from '../../../utils/vehicleAlerts.js';

const A = (id, tipo, dias, extra = {}) => ({
  vehicle_id: id, alias: `Amb ${id}`, matricula: `${id}${id}${id}${id}ZZZ`, tipo,
  fecha_caducidad: '2026-10-01', dias_restantes: dias, ...extra });
const ALERTAS = [
  A(1, 'itv', -5), A(2, 'its', 10), A(3, 'tarjeta_transporte', 25), A(4, 'itv', 40),
  A(5, 'its', 55), A(6, 'itv', 200),
  A(7, 'mantenimiento', null, { km_objetivo: 60000, km_actuales: 59000, km_restantes: 1000, fecha_caducidad: null }),
];

async function abrir(ruta = '/') {
  const user = userEvent.setup();
  montar(<AlertsPage />, { ruta, auth: false });
  await esperarCarga(vehiclesService.listAlertas);
  return user;
}
const PRIMERA = { vehicle_id: 1, tipo: 'itv', threshold: 'vencida' };
const filas = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const kpi = (re) => screen.getByRole('button', { name: re });

beforeEach(() => {
  vi.clearAllMocks();
  vehiclesService.listAlertas.mockReset().mockResolvedValue(ALERTAS);
});

describe('AlertsPage · KPIs por umbral', () => {
  it.each([
    [/Vencidas/, 'umbral=vencida', 1],
    [/≤ 15 días/, 'umbral=15', 1],
    [/≤ 30 días/, 'umbral=30', 1],
    [/≤ 45 días/, 'umbral=45', 1],
    [/≤ 60 días/, 'umbral=60', 1],
  ])('el KPI %s filtra, y al repetir quita el filtro', async (nombre, url, n) => {
    const user = await abrir();
    await user.click(kpi(nombre));
    expect(screen.getByTestId('donde')).toHaveTextContent(url);
    expect(filas()).toHaveLength(n);
    await user.click(kpi(nombre));
    expect(screen.getByTestId('donde')).not.toHaveTextContent('umbral=');
    expect(filas().length).toBeGreaterThan(n);
  });

  it('con horizonte largo aparece «> 60 días», que filtra y se quita al repetir', async () => {
    const user = await abrir();
    await user.selectOptions(screen.getByDisplayValue('60 días'), '365');
    await esperarCarga(vehiclesService.listAlertas);
    await user.click(kpi(/> 60 días/));
    expect(filas()).toHaveLength(1);
    await user.click(kpi(/> 60 días/));
    expect(screen.getByTestId('donde')).not.toHaveTextContent('umbral=');
  });

  it('el KPI de mantenimiento filtra y se quita al repetir', async () => {
    const user = await abrir();
    await user.click(kpi(/Mantenimiento ≤ 2.000 km/));
    expect(filas()).toHaveLength(1);
    await user.click(kpi(/Mantenimiento ≤ 2.000 km/));
    expect(screen.getByTestId('donde')).not.toHaveTextContent('umbral=');
  });
});

describe('AlertsPage · tipo, estado y horizonte', () => {
  it('filtra por tipo de documento', async () => {
    const user = await abrir();
    await user.selectOptions(screen.getByDisplayValue('Todos'), 'its');
    expect(screen.getByTestId('donde')).toHaveTextContent('tipo=its');
    expect(filas()).toHaveLength(2);
  });

  it('cada horizonte pide su número de días y «Actualizar» recarga', async () => {
    const user = await abrir();
    for (const [valor, dias] of [['90', 90], ['180', 180]]) {
      await user.selectOptions(screen.getAllByRole('combobox')[0], valor);
      await esperarCarga(vehiclesService.listAlertas);
      expect(vehiclesService.listAlertas).toHaveBeenLastCalledWith(dias);
    }
    const llamadas = vehiclesService.listAlertas.mock.calls.length;
    await user.click(screen.getByRole('button', { name: /Actualizar/ }));
    await esperarCarga(vehiclesService.listAlertas);
    expect(vehiclesService.listAlertas.mock.calls.length).toBe(llamadas + 1);
    expect(screen.getByText(/actualizado \d\d:\d\d:\d\d/)).toBeInTheDocument();
  });

  it('un error de carga avisa, y una respuesta que no es lista se toma como vacía', async () => {
    vehiclesService.listAlertas.mockRejectedValueOnce(new Error('x'));
    montar(<AlertsPage />, { auth: false });
    await act(async () => {});
    expect(screen.getByText('Error al cargar alertas')).toBeInTheDocument();
    vehiclesService.listAlertas.mockResolvedValue({ no: 'lista' });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Actualizar/ }));
    await act(async () => {});
    expect(screen.getByText('Sin alertas')).toBeInTheDocument();
    expect(screen.getByText(/· 0 alertas/)).toBeInTheDocument();
  });
});

describe('AlertsPage · descartar y restaurar', () => {
  it('descarta una alerta (queda en localStorage), la lista de descartadas y la restaura', async () => {
    const user = await abrir();
    const antes = filas().length;
    await user.click(within(filas()[0]).getByRole('button', { name: 'Descartar' }));
    expect(filas()).toHaveLength(antes - 1);
    expect(isDismissed(PRIMERA)).toBe(true);
    expect(screen.getByRole('button', { name: /Restaurar 1 descartada$/ })).toBeInTheDocument();

    await user.selectOptions(screen.getByDisplayValue('Activas'), 'descartadas');
    expect(filas()).toHaveLength(1);
    expect(within(filas()[0]).getByText('Descartada')).toBeInTheDocument();
    await user.click(within(filas()[0]).getByRole('button', { name: /Restaurar/ }));
    expect(isDismissed(PRIMERA)).toBe(false);

    await user.selectOptions(screen.getByDisplayValue('Descartadas'), 'todas');
    expect(filas()).toHaveLength(antes);
  });

  it('en móvil (tarjetas) también se descarta y se restaura', async () => {
    const user = await abrir();
    const tarjetas = () => document.querySelectorAll('.sm\\:hidden .card');
    await user.click(within(tarjetas()[0]).getByRole('button', { name: 'Descartar' }));
    await user.selectOptions(screen.getByDisplayValue('Activas'), 'todas');
    expect(tarjetas()[0]).toHaveClass('opacity-60');
    await user.click(within(tarjetas()[0]).getByRole('button', { name: /Restaurar/ }));
    expect(isDismissed(PRIMERA)).toBe(false);
  });

  it('«Restaurar N descartadas» pide confirmar y restaura todas; cancelar no hace nada', async () => {
    const user = await abrir();
    await user.click(within(filas()[0]).getByRole('button', { name: 'Descartar' }));
    await user.click(within(filas()[0]).getByRole('button', { name: 'Descartar' }));
    await user.click(screen.getByRole('button', { name: /Restaurar 2 descartadas/ }));
    expect(screen.getByText(/Se restaurarán 2 alertas descartadas/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByText(/Se restaurarán/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Restaurar 2 descartadas/ }));
    await user.click(screen.getByRole('button', { name: 'Restaurar todas' }));
    expect(screen.getByText('Todas las alertas descartadas han sido restauradas')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /descartadas?$/ })).not.toBeInTheDocument();
    expect(filas()).toHaveLength(ALERTAS.length - 1);   // la «lejana» no entra con 60 días
  });

  it('sin alertas que coincidan dice que no hay', async () => {
    const user = await abrir();
    await user.selectOptions(screen.getByDisplayValue('Activas'), 'descartadas');
    expect(screen.getByText('Sin alertas')).toBeInTheDocument();
  });
});
