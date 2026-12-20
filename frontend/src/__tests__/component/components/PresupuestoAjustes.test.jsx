import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/presupuestos.service.js', () => ({
  presupuestosService: { ajustes: vi.fn(), contadores: vi.fn(), guardarAjustes: vi.fn(), fijarContador: vi.fn() },
}));

import { presupuestosService as s } from '../../../services/presupuestos.service.js';
import PresupuestoAjustes from '../../../components/presupuestos/PresupuestoAjustes.jsx';
import { montar } from '../../helpers/montar.jsx';

const AJUSTES = { empresa_nombre: 'VAP', empresa_cif: '', empresa_direccion: 'Calle 1', empresa_email: '', empresa_telefono: '', empresa_web: '',
  pago_medio: 'Transferencia', pago_banco: '', pago_iban: 'ES6801822256390201577900', pago_titular: '', pago_cuando: '',
  validez_dias: 7, condiciones_defecto: [{ titulo: 'Validez', texto: 'a' }] };
const CONTADORES = [
  { anio: 2026, ultimo: 310, max_usado: 305, configurado: true, siguiente: 311, updated_by_nombre: 'Ana', updated_at: '2026-12-01T10:00:00.000Z' },
  { anio: 2027, ultimo: null, max_usado: 0, configurado: false, siguiente: 1 },
];

function abrir(props = {}) {
  const onCambio = vi.fn();
  montar(<PresupuestoAjustes isOpen onClose={() => {}} onCambio={onCambio} {...props} />, { auth: false });
  return onCambio;
}

describe('PresupuestoAjustes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.ajustes.mockResolvedValue(AJUSTES);
    s.contadores.mockResolvedValue(CONTADORES);
  });

  it('numeración: enseña el siguiente número, el mínimo, quién lo cambió y guarda', async () => {
    s.fijarContador.mockResolvedValue({ anio: 2026, ultimo: 320, max_usado: 320, configurado: true, siguiente: 321 });
    const onCambio = abrir();
    const campo = await screen.findByLabelText('Último presupuesto de 2026');
    expect(campo).toHaveAttribute('min', '305');
    expect(screen.getByText(/La app ya ha dado hasta el PR 305\/2026: no puede ser menor/)).toBeInTheDocument();
    expect(screen.getByText(/Ana, el/)).toBeInTheDocument();
    fireEvent.change(campo, { target: { value: '320' } });
    expect(screen.getByText('PR 321/2026')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[0]);
    await waitFor(() => expect(s.fijarContador).toHaveBeenCalledWith(2026, 320));
    await waitFor(() => expect(onCambio).toHaveBeenCalled());
  });

  it('no deja guardar por debajo del mínimo ni vacío', async () => {
    abrir();
    const campo = await screen.findByLabelText('Último presupuesto de 2026');
    fireEvent.change(campo, { target: { value: '100' } });
    expect(screen.getAllByRole('button', { name: 'Guardar' })[0]).toBeDisabled();
    fireEvent.change(campo, { target: { value: '' } });
    expect(screen.getAllByRole('button', { name: 'Guardar' })[0]).toBeDisabled();
  });

  it('un salto de más de 50 pide confirmación; un 409 se enseña', async () => {
    s.fijarContador.mockRejectedValue(new Error('Hay presupuestos con números mayores'));
    abrir();
    const campo = await screen.findByLabelText('Último presupuesto de 2027');
    fireEvent.change(campo, { target: { value: '200' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[1]);
    expect(await screen.findByText('¿Cambiar tanto la numeración?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sí, guardar' }));
    expect(await screen.findByText('Hay presupuestos con números mayores')).toBeInTheDocument();
  });

  it('empresa: avisa de lo que falta y guarda solo sus claves', async () => {
    s.guardarAjustes.mockResolvedValue({ ...AJUSTES, empresa_cif: 'B12345674' });
    abrir();
    expect(await screen.findByText(/Faltan el CIF de la empresa/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('CIF de la empresa'), { target: { value: 'B12345674' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[2]);
    await waitFor(() => expect(s.guardarAjustes).toHaveBeenCalledWith(expect.objectContaining({ empresa_cif: 'B12345674' })));
    expect(Object.keys(s.guardarAjustes.mock.calls[0][0])).not.toContain('pago_medio');
    expect(await screen.findByText('Guardado')).toBeInTheDocument();
  });

  it('pago y condiciones: guardan lo suyo; un error se enseña', async () => {
    s.guardarAjustes.mockResolvedValueOnce(AJUSTES).mockRejectedValueOnce(new Error('IBAN no válido'));
    abrir();
    fireEvent.change(await screen.findByLabelText('Banco'), { target: { value: 'BBVA' } });
    expect(screen.getByLabelText('IBAN')).toHaveValue('ES68 0182 2256 3902 0157 7900');
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[3]);
    await waitFor(() => expect(s.guardarAjustes).toHaveBeenCalledWith(expect.objectContaining({ pago_banco: 'BBVA' })));
    fireEvent.change(screen.getByLabelText('Validez, en días'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Añadir condición' }));
    fireEvent.change(screen.getByLabelText('Título de la condición 2'), { target: { value: 'Nueva' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bajar la condición 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Subir la condición 2' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Guardar' })[4]);
    await waitFor(() => expect(s.guardarAjustes).toHaveBeenLastCalledWith({ validez_dias: 10, condiciones_defecto: expect.any(Array) }));
    expect(await screen.findByText('IBAN no válido')).toBeInTheDocument();
  });

  it('error al cargar', async () => {
    s.ajustes.mockRejectedValue(new Error('Sin permiso'));
    abrir();
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin permiso');
  });

  it('cerrado no pide nada', () => {
    montar(<PresupuestoAjustes isOpen={false} onClose={() => {}} />, { auth: false });
    expect(s.ajustes).not.toHaveBeenCalled();
  });
});
