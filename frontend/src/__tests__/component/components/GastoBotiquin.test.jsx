import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const notify = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));
const hook = vi.hoisted(() => ({ valor: null }));
vi.mock('../../../hooks/useGastoAsignacion.js', () => ({ default: () => hook.valor }));
vi.mock('../../../services/asignaciones.service.js', () => ({ asignacionesService: { gasto: vi.fn() } }));

import GastoTanda from '../../../components/asignaciones/GastoTanda.jsx';
import TandasGasto from '../../../components/asignaciones/TandasGasto.jsx';
import TarjetaGasto from '../../../components/asignaciones/TarjetaGasto.jsx';
import PasoMaterialCierre from '../../../components/asignaciones/PasoMaterialCierre.jsx';
import { GastoAmbulancia } from '../../../components/trabajos/GastoTrabajo.jsx';

const ADRE = { lote_id: 1, medicamento_id: 2, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', caducidad: '2027-03-31', quedan: 2, es_suero: false };
const GASAS = { lote_id: 20, producto_id: 5, nombre: 'Gasas', presentacion: 'Sobre', caducidad: '2028-05-31', quedan: 5, es_suero: false };
const KICK = { id: 7, nombre: 'Kickboxing', lotes: [GASAS] };
const MED = { lotes: [ADRE], botiquines: [KICK, { id: 8, nombre: 'Vacío', lotes: [] }], motivo: null, sinConexion: false };

const btn = (n) => screen.getByRole('button', { name: n });

beforeEach(() => vi.clearAllMocks());

describe('GastoTanda con botiquines (v68)', () => {
  it('sin botiquines no sale «¿De dónde lo has sacado?»', () => {
    render(<GastoTanda medicacion={{ lotes: [ADRE] }} onGuardar={vi.fn()} />);
    expect(screen.queryByTestId('origen-gasto')).not.toBeInTheDocument();
  });

  it('ambulancia por defecto; cambiar a un botiquín vacía lo marcado y manda botiquin_id', async () => {
    const onGuardar = vi.fn().mockResolvedValue();
    render(<GastoTanda ambulancia="UVI-07" medicacion={MED} onGuardar={onGuardar} />);
    const origen = screen.getByTestId('origen-gasto');
    expect(within(origen).getByRole('button', { name: 'Ambulancia' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText(/Medicación de la UVI-07/));
    fireEvent.click(btn('Añadir uno de ADRENALINA'));
    fireEvent.click(within(origen).getByRole('button', { name: 'Kickboxing' }));
    expect(screen.getByLabelText('Material gastado')).toHaveAttribute('placeholder', 'Lo que no esté en la lista');
    expect(screen.queryByTestId('desplegable-medicacion')).not.toBeInTheDocument();
    expect(btn('Guardar')).toBeDisabled(); // lo de la ambulancia se vació
    fireEvent.click(screen.getByText(/Material del botiquín Kickboxing/));
    fireEvent.click(btn('Añadir uno de Gasas'));
    fireEvent.click(btn('Guardar'));
    expect(screen.getByText('Vas a descontar del botiquín Kickboxing:')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/He comprobado que las caducidades coinciden/));
    fireEvent.click(within(screen.getByTestId('confirmar-caducidades')).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(onGuardar).toHaveBeenCalledWith({
      material: '', medicacion: [], botiquin_id: 7, botiquin_nombre: 'Kickboxing',
      botiquin: [expect.objectContaining({ lote_id: 20, cantidad: 1, caducidad: '2028-05-31' })],
    }));
  });

  it('un botiquín sin material cargado pide escribirlo en el texto', async () => {
    const onGuardar = vi.fn().mockResolvedValue();
    render(<GastoTanda medicacion={MED} onGuardar={onGuardar} />);
    fireEvent.click(screen.getByRole('button', { name: 'Vacío' }));
    expect(screen.getByTestId('botiquin-sin-material')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: 'una venda' } });
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(onGuardar).toHaveBeenCalledWith({
      material: 'una venda', medicacion: [], botiquin_id: 8, botiquin_nombre: 'Vacío', botiquin: [],
    }));
  });

  it('«Sin botiquín» cuando la asignación no lleva ambulancia', () => {
    render(<GastoTanda medicacion={{ ...MED, motivo: 'sin_ambulancia' }} onGuardar={vi.fn()} />);
    expect(within(screen.getByTestId('origen-gasto')).getByRole('button', { name: 'Sin botiquín' })).toBeInTheDocument();
  });

  it('corregir una tanda de botiquín arranca con su origen y sus líneas', () => {
    render(<GastoTanda medicacion={MED} onGuardar={vi.fn()}
      inicial={{ material: 'x', medicacion: [], botiquin_id: 7, botiquin_nombre: 'Kickboxing', botiquin: [{ lote_id: 20, cantidad: 2 }] }} />);
    expect(screen.getByRole('button', { name: 'Kickboxing' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText(/Material del botiquín Kickboxing/));
    expect(screen.getByLabelText('Cantidad de Gasas')).toHaveTextContent('2');
  });

  it('la cola descuenta solo lo pendiente de ese botiquín', () => {
    const pendientes = [
      { estado: 'pendiente', botiquin_id: 7, botiquin: [{ lote_id: 20, cantidad: 2 }], medicacion: [] },
      { estado: 'pendiente', botiquin_id: 9, botiquin: [{ lote_id: 20, cantidad: 4 }], medicacion: [] },
    ];
    render(<GastoTanda medicacion={MED} pendientes={pendientes} onGuardar={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Kickboxing' }));
    fireEvent.click(screen.getByText(/Material del botiquín Kickboxing/));
    expect(screen.getByText(/quedan 3/)).toBeInTheDocument();
  });
});

const TANDA_BOT = {
  id: 30, apuntado_at: '2026-12-19T09:15:00Z', usuario: 'Ana', momento: 'servicio', material: 'venda',
  botiquin_id: 7, botiquin_nombre: 'Kickboxing', medicacion: [],
  botiquin: [{ id: 90, lote_id: 20, nombre: 'Gasas', caducidad: '2028-05-31', cantidad: 2 }],
};

describe('lo gastado de un botiquín en las tandas, la tarjeta y el trabajo', () => {
  it('TandasGasto rotula el origen y deja quitar la línea del botiquín', () => {
    const onQuitarBotiquin = vi.fn();
    render(<TandasGasto tandas={[TANDA_BOT]} pendientes={[{ cliente_id: 'c1', estado: 'pendiente', botiquin_id: 7, botiquin_nombre: 'Kickboxing',
      material: '', medicacion: [], botiquin: [{ lote_id: 20, nombre: 'Gasas', caducidad: null, cantidad: 1 }] }]}
      onQuitarBotiquin={onQuitarBotiquin} />);
    expect(screen.getByTestId('origen-tanda-30')).toHaveTextContent('De botiquín Kickboxing');
    fireEvent.click(within(screen.getByTestId('tanda-30')).getByRole('button', { name: 'Quitar' }));
    expect(onQuitarBotiquin).toHaveBeenCalledWith(90);
    expect(screen.getByTestId('pendiente-c1')).toHaveTextContent('De botiquín Kickboxing');
  });

  it('TarjetaGasto: dice qué botiquines lleva y quita una línea de botiquín', async () => {
    const quitarLineaBotiquin = vi.fn().mockResolvedValue();
    hook.valor = {
      gasto: { abierta: true, puede_apuntar: true, tandas: [TANDA_BOT], botiquines: [{ id: 7, nombre: 'Kickboxing' }, { id: 8, nombre: 'Vacío' }] },
      estado: 'ok', pendientes: [], medicacion: MED, tandas: [TANDA_BOT],
      cargar: vi.fn(), cargarMedicacion: vi.fn(), reintentar: vi.fn(), descartar: vi.fn(),
      guardarTanda: vi.fn().mockResolvedValue({ enviadas: 1, pendientes: 0, rechazadas: 0 }),
      corregirTexto: vi.fn(), quitarLinea: vi.fn(), quitarLineaBotiquin,
    };
    render(<TarjetaGasto asignacion={{ id: 5 }} ambulancia="UVI-07" />);
    expect(screen.getByTestId('gasto-botiquines')).toHaveTextContent('Botiquines: Kickboxing, Vacío');
    fireEvent.click(within(screen.getByTestId('tanda-30')).getByRole('button', { name: 'Quitar' }));
    await waitFor(() => expect(quitarLineaBotiquin).toHaveBeenCalledWith(90));
  });

  it('PasoMaterialCierre guarda la tanda de botiquín con el momento «cierre»', async () => {
    const guardarTanda = vi.fn().mockResolvedValue({ enviadas: 1, pendientes: 0, rechazadas: 0 });
    const g = {
      gasto: { abierta: true, puede_apuntar: true, tandas: [] }, estado: 'ok', pendientes: [], medicacion: MED, tandas: [],
      cargar: vi.fn(), cargarMedicacion: vi.fn(), reintentar: vi.fn(), descartar: vi.fn(), guardarTanda,
      corregirTexto: vi.fn(), quitarLinea: vi.fn(), quitarLineaBotiquin: vi.fn(),
    };
    render(<PasoMaterialCierre g={g} valor={{ revisado: false, sinGasto: null }} ambulancia="UVI-07" onChange={vi.fn()} />);
    fireEvent.click(btn('Sí'));
    fireEvent.click(screen.getByRole('button', { name: 'Vacío' }));
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: 'venda' } });
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(guardarTanda).toHaveBeenCalledWith(expect.objectContaining({ botiquin_id: 8, momento: 'cierre' })));
  });

  it('GastoAmbulancia enseña chips con el nombre del botiquín', () => {
    render(<GastoAmbulancia gasto={{ abierta: true, tandas: [TANDA_BOT] }} />);
    expect(screen.getByTestId('chips-botiquin')).toHaveTextContent('Kickboxing · Gasas');
  });
});
