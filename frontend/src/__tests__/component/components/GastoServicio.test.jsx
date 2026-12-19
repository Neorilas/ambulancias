import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

const notify = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
vi.mock('../../../context/NotificationContext.jsx', () => ({ useNotification: () => ({ notify }) }));

const hook = vi.hoisted(() => ({ valor: null }));
vi.mock('../../../hooks/useGastoAsignacion.js', () => ({ default: () => hook.valor }));

vi.mock('../../../services/asignaciones.service.js', () => ({ asignacionesService: { gasto: vi.fn() } }));

import { asignacionesService } from '../../../services/asignaciones.service.js';
import GastoTanda from '../../../components/asignaciones/GastoTanda.jsx';
import TandasGasto from '../../../components/asignaciones/TandasGasto.jsx';
import TarjetaGasto, { avisarEnvio } from '../../../components/asignaciones/TarjetaGasto.jsx';
import PasoMaterialCierre, { gastoCierreListo } from '../../../components/asignaciones/PasoMaterialCierre.jsx';
import {
  GastoAmbulancia, ResumenGastoTrabajo, useGastosTrabajo, conGastoVisible,
} from '../../../components/trabajos/GastoTrabajo.jsx';

const ADRE = { lote_id: 1, medicamento_id: 2, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', caducidad: '2027-03-31', quedan: 2, es_suero: false };
const SUERO = { lote_id: 3, medicamento_id: 4, nombre: 'SUERO FISIOLOGICO', tipo_dosis: 'botes', caducidad: null, quedan: 4, es_suero: true };
const MEDICACION = { lotes: [ADRE, SUERO], motivo: null, sinConexion: false };

const TANDA = {
  id: 10, apuntado_at: '2026-12-19T09:15:00Z', usuario: 'Ana López', momento: 'servicio', material: 'gasas',
  medicacion: [{ id: 50, lote_id: 1, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 1 }],
};
const QUITADA = {
  id: 11, apuntado_at: '2026-12-19T10:00:00Z', usuario: null, momento: 'cierre', material: '',
  medicacion: [{ id: 51, lote_id: 3, nombre: 'SUERO FISIOLOGICO', caducidad: null, cantidad: 1, quitada_at: 'x', quitada_por: 'Luis' }],
};
const PENDIENTE = { cliente_id: 'c1', estado: 'pendiente', apuntado_at: '2026-12-19T11:00:00Z', usuario: 'Ana', material: 'vendas', medicacion: [{ lote_id: 1, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 1 }] };
const RECHAZADA = { cliente_id: 'c2', estado: 'rechazada', motivo: 'De ADRENALINA solo quedan 0', apuntado_at: null, material: '', medicacion: [] };

const btn = (nombre) => screen.getByRole('button', { name: nombre });

function gHook(extra = {}) {
  return {
    gasto: { abierta: true, puede_apuntar: true, tandas: [] }, estado: 'ok', pendientes: [], medicacion: MEDICACION, tandas: [],
    cargar: vi.fn(), cargarMedicacion: vi.fn(), reintentar: vi.fn(), descartar: vi.fn(),
    guardarTanda: vi.fn().mockResolvedValue({ enviadas: 1, pendientes: 0, rechazadas: 0 }),
    corregirTexto: vi.fn().mockResolvedValue(), quitarLinea: vi.fn().mockResolvedValue(),
    ...extra,
  };
}

beforeEach(() => { vi.clearAllMocks(); });

describe('GastoTanda', () => {
  it('solo texto: guarda sin hoja de caducidades', async () => {
    const onGuardar = vi.fn().mockResolvedValue();
    render(<GastoTanda ambulancia="UVI-07" medicacion={MEDICACION} onGuardar={onGuardar} onCancelar={vi.fn()} />);
    expect(btn('Guardar')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: '  4 guantes ' } });
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(onGuardar).toHaveBeenCalledWith({ material: '4 guantes', medicacion: [] }));
    expect(screen.queryByTestId('confirmar-caducidades')).not.toBeInTheDocument();
  });

  it('medicación y sueros en dos desplegables, aviso al marcar y casilla obligatoria', async () => {
    const onGuardar = vi.fn().mockResolvedValue();
    render(<GastoTanda ambulancia="UVI-07" medicacion={MEDICACION} pendientes={[{ estado: 'pendiente', medicacion: [{ lote_id: 3, cantidad: 1 }] }]} onGuardar={onGuardar} />);
    expect(screen.getByText(/Medicación de la UVI-07 \(1\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Sueros de la UVI-07/));
    expect(screen.getByText(/sin fecha · quedan 3/)).toBeInTheDocument(); // descuenta la cola
    fireEvent.click(screen.getByText(/Sueros de la UVI-07/)); // se pliega
    fireEvent.click(screen.getByText(/Medicación de la UVI-07/));
    const mas = btn('Añadir uno de ADRENALINA');
    fireEvent.click(mas);
    fireEvent.click(mas);
    expect(mas).toBeDisabled(); // quedan 2
    expect(screen.getByTestId('aviso-caducidad-1')).toHaveTextContent('es 03/2027');
    expect(screen.getByText(/2 marcado|1 marcado/)).toBeInTheDocument();
    fireEvent.click(btn('Quitar uno de ADRENALINA'));
    fireEvent.click(btn('Guardar'));
    const hoja = screen.getByTestId('confirmar-caducidades');
    const guardarHoja = within(hoja).getByRole('button', { name: 'Guardar' });
    expect(guardarHoja).toBeDisabled();
    within(hoja).getByRole('button', { name: 'Volver' }).click();
    await waitFor(() => expect(screen.queryByTestId('confirmar-caducidades')).not.toBeInTheDocument());
    fireEvent.click(btn('Guardar'));
    fireEvent.click(screen.getByLabelText(/He comprobado que las caducidades coinciden/));
    fireEvent.click(within(screen.getByTestId('confirmar-caducidades')).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(onGuardar).toHaveBeenCalledWith({
      material: '', medicacion: [expect.objectContaining({ lote_id: 1, cantidad: 1, caducidad: '2027-03-31' })],
    }));
  });

  it('cargando, sin conexión con la lista guardada, motivos y lote sin fecha', () => {
    const { rerender } = render(<GastoTanda medicacion={null} onGuardar={vi.fn()} />);
    expect(screen.getByText(/Cargando la medicación/)).toBeInTheDocument();
    rerender(<GastoTanda medicacion={{ lotes: [], motivo: 'no_es_ubicacion' }} onGuardar={vi.fn()} />);
    expect(screen.getByTestId('medicacion-motivo')).toHaveTextContent(/no tiene la medicación cargada/);
    rerender(<GastoTanda medicacion={{ lotes: [SUERO], sinConexion: true, guardado_at: '2026-12-19T09:15:00Z' }} onGuardar={vi.fn()} />);
    expect(screen.getByTestId('medicacion-sin-conexion')).toHaveTextContent('Lista de las 10:15, sin conexión.');
    fireEvent.click(screen.getByText(/Sueros \(1\)/));
    fireEvent.click(btn('Añadir uno de SUERO FISIOLOGICO'));
    expect(screen.getByTestId('aviso-caducidad-3')).toHaveTextContent(/avisa a la oficina/);
    fireEvent.click(btn('Guardar'));
    expect(within(screen.getByTestId('confirmar-caducidades')).getByText('sin fecha')).toBeInTheDocument();
  });

  it('corregir una rechazada arranca con lo que tenía', () => {
    render(<GastoTanda medicacion={MEDICACION} inicial={{ material: 'vendas', medicacion: [{ lote_id: 1, cantidad: 2 }] }} onGuardar={vi.fn()} />);
    expect(screen.getByLabelText('Material gastado')).toHaveValue('vendas');
    fireEvent.click(screen.getByText(/Medicación/));
    expect(screen.getByLabelText('Cantidad de ADRENALINA')).toHaveTextContent('2');
  });
});

describe('TandasGasto', () => {
  it('nada que enseñar', () => {
    const { container } = render(<TandasGasto />);
    expect(container).toBeEmptyDOMElement();
  });

  it('tandas, quitadas, pendientes y rechazadas, con sus acciones', async () => {
    const onEditar = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onQuitar = vi.fn();
    const onCorregir = vi.fn();
    const onDescartar = vi.fn();
    render(<TandasGasto tandas={[TANDA, QUITADA]} pendientes={[PENDIENTE, RECHAZADA]}
      onEditar={onEditar} onQuitar={onQuitar} onCorregir={onCorregir} onDescartar={onDescartar} />);
    expect(screen.getByTestId('tanda-10')).toHaveTextContent('10:15 · Ana López');
    expect(screen.getByTestId('tanda-11')).toHaveTextContent('al cerrar');
    expect(screen.getByText('Sin texto')).toBeInTheDocument();
    expect(screen.getByText('Quitada por Luis')).toBeInTheDocument();
    expect(screen.getByText('Pendiente de enviar')).toBeInTheDocument();
    expect(screen.getByText(/se enviará sola al volver la red/)).toBeInTheDocument();
    expect(screen.getByText('De ADRENALINA solo quedan 0')).toBeInTheDocument();

    fireEvent.click(btn('Quitar'));
    expect(onQuitar).toHaveBeenCalledWith(50);
    fireEvent.click(btn('Corregir'));
    expect(onCorregir).toHaveBeenCalledWith(RECHAZADA);
    fireEvent.click(btn('Descartar'));
    expect(onDescartar).toHaveBeenCalledWith('c2');

    fireEvent.click(screen.getAllByRole('button', { name: 'Editar' })[0]);
    fireEvent.click(btn('Cancelar'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Editar' })[0]);
    fireEvent.change(screen.getByLabelText('Corregir el material gastado'), { target: { value: ' gasas y vendas ' } });
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(onEditar).toHaveBeenCalledWith(10, 'gasas y vendas'));
    expect(screen.getByLabelText('Corregir el material gastado')).toBeInTheDocument(); // falló: sigue editando
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(screen.queryByLabelText('Corregir el material gastado')).not.toBeInTheDocument());
  });

  it('solo lectura: ni Editar ni Quitar', () => {
    render(<TandasGasto tandas={[TANDA]} pendientes={[RECHAZADA]} />);
    expect(screen.queryByRole('button', { name: 'Editar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quitar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Corregir' })).not.toBeInTheDocument();
  });
});

describe('TarjetaGasto', () => {
  const asignacion = { id: 5 };

  it('avisos tras guardar', () => {
    avisarEnvio(notify, { rechazadas: 1 });
    avisarEnvio(notify, { pendientes: 1 });
    avisarEnvio(notify, { enviadas: 1 });
    expect(notify.error).toHaveBeenCalled();
    expect(notify.warning).toHaveBeenCalled();
    expect(notify.success).toHaveBeenCalledWith('Material gastado guardado');
  });

  it('no sale mientras carga sin nada, ni cerrada sin tandas', () => {
    hook.valor = gHook({ estado: 'cargando', gasto: null });
    const { container, rerender } = render(<TarjetaGasto asignacion={asignacion} />);
    expect(container).toBeEmptyDOMElement();
    hook.valor = gHook({ gasto: { abierta: false, tandas: [] } });
    rerender(<TarjetaGasto asignacion={asignacion} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('en curso: apuntar abre el formulario y guarda una tanda', async () => {
    hook.valor = gHook();
    render(<TarjetaGasto asignacion={asignacion} ambulancia="UVI-07" />);
    fireEvent.click(screen.getByTestId('apuntar-gasto'));
    expect(screen.getByTestId('apuntar-gasto')).toHaveTextContent('Apuntar material gastado');
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: 'gasas' } });
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(hook.valor.guardarTanda).toHaveBeenCalledWith({ material: 'gasas', medicacion: [] }));
    await waitFor(() => expect(screen.queryByTestId('gasto-tanda')).not.toBeInTheDocument());
    expect(notify.success).toHaveBeenCalled();
  });

  it('con tandas: editar, quitar (con error) y corregir una rechazada', async () => {
    hook.valor = gHook({
      tandas: [TANDA], pendientes: [RECHAZADA],
      quitarLinea: vi.fn().mockRejectedValue(new Error('Necesitas conexión para esto')),
    });
    render(<TarjetaGasto asignacion={asignacion} ambulancia="UVI-07" />);
    expect(screen.getByText('2 tandas')).toBeInTheDocument();
    expect(screen.getByTestId('apuntar-gasto')).toHaveTextContent('+ Añadir más material gastado');
    fireEvent.click(btn('Quitar'));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Necesitas conexión para esto'));
    fireEvent.click(btn('Editar'));
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(hook.valor.corregirTexto).toHaveBeenCalledWith(10, 'gasas'));
    fireEvent.click(btn('Corregir'));
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: 'vendas' } });
    fireEvent.click(within(screen.getByTestId('gasto-tanda')).getByRole('button', { name: 'Guardar' }));
    // sin medicación se guarda directa, descartando la rechazada
    await waitFor(() => expect(hook.valor.descartar).toHaveBeenCalledWith('c2'));
  });

  it('error al cargar y cerrada con quién la revisó', () => {
    hook.valor = gHook({ estado: 'error', tandas: [TANDA] });
    const { rerender } = render(<TarjetaGasto asignacion={asignacion} />);
    fireEvent.click(btn('Reintentar'));
    expect(hook.valor.reintentar).toHaveBeenCalled();
    hook.valor = gHook({
      tandas: [TANDA],
      gasto: { abierta: false, puede_apuntar: false, finalizado_por: 'Luis', finalizado_at: '2026-12-19T17:22:00Z' },
    });
    rerender(<TarjetaGasto asignacion={asignacion} />);
    expect(screen.getByText('Revisado')).toBeInTheDocument();
    expect(screen.getByTestId('gasto-cerrado')).toHaveTextContent('Revisado y cerrado por Luis el 19/12 a las 18:22');
    expect(screen.queryByTestId('apuntar-gasto')).not.toBeInTheDocument();
  });
});

describe('PasoMaterialCierre', () => {
  function Paso({ g, inicial = { revisado: false, sinGasto: null }, onValor }) {
    const [valor, setValor] = useState(inicial);
    return <PasoMaterialCierre g={g} valor={valor} ambulancia="UVI-07"
      onChange={(v) => { setValor(v); onValor?.(v); }} />;
  }

  it('listo: sin pendientes, y revisado o «No»', () => {
    expect(gastoCierreListo(gHook({ pendientes: [PENDIENTE] }), { sinGasto: 'no' })).toBe(false);
    expect(gastoCierreListo(gHook(), { sinGasto: 'no' })).toBe(true);
    expect(gastoCierreListo(gHook(), { sinGasto: 'si' })).toBe(false);
    expect(gastoCierreListo(gHook({ tandas: [TANDA] }), { revisado: true })).toBe(true);
    expect(gastoCierreListo(gHook({ tandas: [TANDA] }), { revisado: false })).toBe(false);
  });

  it('sin tandas: «No» deja el texto de siempre; «Sí» abre la tanda y se puede volver', async () => {
    const onValor = vi.fn();
    const g = gHook({ estado: 'cargando' });
    render(<Paso g={g} onValor={onValor} />);
    expect(screen.getByText(/Comprobando lo apuntado/)).toBeInTheDocument();
    fireEvent.click(btn('No'));
    expect(screen.getByText(/Se guardará «Sin gasto de material»/)).toBeInTheDocument();
    fireEvent.click(btn('Sí'));
    expect(screen.getByTestId('gasto-tanda')).toBeInTheDocument();
    fireEvent.click(btn('Volver'));
    expect(onValor).toHaveBeenLastCalledWith({ revisado: false, sinGasto: null });
    fireEvent.click(btn('Sí'));
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: 'gasas' } });
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(g.guardarTanda).toHaveBeenCalledWith({ material: 'gasas', medicacion: [], momento: 'cierre' }));
  });

  it('error al cargar: Reintentar', () => {
    const g = gHook({ estado: 'error' });
    render(<Paso g={g} />);
    fireEvent.click(within(screen.getByTestId('gasto-cierre-error')).getByRole('button', { name: 'Reintentar' }));
    expect(g.reintentar).toHaveBeenCalled();
  });

  it('con tandas: revisar, corregir (lo vuelve a pedir) y pendientes que bloquean', async () => {
    const onValor = vi.fn();
    const g = gHook({ tandas: [TANDA], quitarLinea: vi.fn().mockRejectedValue({ response: { data: { message: 'Ya finalizada' } } }) });
    const { unmount } = render(<Paso g={g} onValor={onValor} />);
    const casilla = screen.getByLabelText(/He revisado el material/);
    fireEvent.click(casilla);
    expect(onValor).toHaveBeenLastCalledWith({ revisado: true, sinGasto: null });
    fireEvent.click(btn('Editar'));
    fireEvent.click(btn('Guardar'));
    await waitFor(() => expect(onValor).toHaveBeenLastCalledWith({ revisado: false, sinGasto: null }));
    fireEvent.click(btn('Quitar'));
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Ya finalizada'));
    fireEvent.click(btn('+ Añadir más material gastado'));
    expect(screen.getByTestId('gasto-tanda')).toBeInTheDocument();
    unmount();

    const g2 = gHook({ tandas: [TANDA], pendientes: [RECHAZADA] });
    render(<Paso g={g2} />);
    expect(screen.getByLabelText(/He revisado el material/)).toBeDisabled();
    fireEvent.click(btn('Reintentar el envío'));
    expect(g2.reintentar).toHaveBeenCalled();
    fireEvent.click(btn('Corregir'));
    fireEvent.change(screen.getByLabelText('Material gastado'), { target: { value: 'otra' } });
    fireEvent.click(within(screen.getByTestId('gasto-tanda')).getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(g2.descartar).toHaveBeenCalledWith('c2'));
  });
});

describe('GastoTrabajo (vista del coordinador)', () => {
  const abierto = { abierta: true, tandas: [TANDA, { ...QUITADA, medicacion: [], material: 'vendas' }] };
  const cerrado = { abierta: false, finalizado_por: 'Luis', tandas: [TANDA] };

  it('qué ambulancias piden su gasto', () => {
    expect(conGastoVisible({ detalle: true, estado: 'activa' })).toBe(true);
    expect(conGastoVisible({ detalle: true, estado: 'programada' })).toBe(false);
    expect(conGastoVisible({ detalle: true, estado: 'activa', tramo_de: 3 })).toBe(false);
    expect(conGastoVisible({ estado: 'activa' })).toBe(false);
  });

  it('en curso: textos juntos, chips y ver por tandas', () => {
    render(<GastoAmbulancia gasto={abierto} />);
    expect(screen.getByText('En curso')).toBeInTheDocument();
    expect(screen.getByText('gasas · vendas')).toBeInTheDocument();
    expect(screen.getByText(/Última tanda/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ver por tandas \(2\)/ }));
    expect(screen.getByTestId('tandas-gasto')).toBeInTheDocument();
  });

  it('plegado y cerrado, y sin tandas nada', () => {
    const { container, rerender } = render(<GastoAmbulancia gasto={cerrado} plegado />);
    expect(screen.getByText('Revisado')).toBeInTheDocument();
    expect(screen.getByText(/1 medicamento\/sueros · revisado por Luis/)).toBeInTheDocument();
    rerender(<GastoAmbulancia gasto={{ abierta: true, tandas: [{ ...QUITADA, material: '' }] }} plegado />);
    expect(screen.getByText(/0 medicamentos\/sueros/)).toBeInTheDocument();
    rerender(<GastoAmbulancia gasto={{ tandas: [] }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('resumen del trabajo cerrado', () => {
    const { container, rerender } = render(<ResumenGastoTrabajo gastos={{ 1: { tandas: [] } }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ResumenGastoTrabajo gastos={{ 1: cerrado, 2: cerrado }} />);
    expect(screen.getByText(/Descontado ya del stock/)).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    rerender(<ResumenGastoTrabajo gastos={{ 1: { tandas: [{ ...TANDA, medicacion: [] }] } }} />);
    expect(screen.getByText(/No se ha apuntado medicación ni sueros/)).toBeInTheDocument();
  });

  it('useGastosTrabajo: una petición por ambulancia visible; la que falla no sale', async () => {
    asignacionesService.gasto.mockImplementation((id) => (id === '2' ? Promise.reject(new Error('x')) : Promise.resolve({ id })));
    function Vista({ ambulancias }) {
      const gastos = useGastosTrabajo(ambulancias, 1);
      return <p data-testid="ids">{Object.keys(gastos).join(',')}</p>;
    }
    const { rerender } = render(<Vista ambulancias={[
      { id: 1, detalle: true, estado: 'activa' }, { id: 2, detalle: true, estado: 'activa' }, { id: 3, detalle: true, estado: 'programada' },
    ]} />);
    await waitFor(() => expect(screen.getByTestId('ids')).toHaveTextContent('1'));
    expect(asignacionesService.gasto).toHaveBeenCalledTimes(2);
    rerender(<Vista ambulancias={[]} />);
    await waitFor(() => expect(screen.getByTestId('ids')).toHaveTextContent(''));
  });
});
