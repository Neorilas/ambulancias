import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../../../services/presupuestos.service.js', () => ({
  presupuestosService: {
    list: vi.fn(), ajustes: vi.fn(), contadores: vi.fn(), guardarAjustes: vi.fn(), fijarContador: vi.fn(),
    clientes: vi.fn(), cliente: vi.fn(), guardarCliente: vi.fn(),
  },
}));

import { presupuestosService as s } from '../../../services/presupuestos.service.js';
import Presupuestos from '../../../pages/presupuestos/Presupuestos.jsx';
import { montar } from '../../helpers/montar.jsx';

const FILA = (o) => ({ id: 1, numero: 311, anio: 2026, fecha: '2026-12-18', valido_hasta: '2026-12-25', cliente_nombre: 'Corotana Ltd',
  servicio: 'Preventivo', total: 1000, estado: 'enviado', estado_efectivo: 'enviado', ...o });
const LISTA = (extra = {}) => ({ data: [FILA(), FILA({ id: 2, numero: 310, cliente_nombre: 'Otra SL', estado_efectivo: 'caducado' })],
  total: 2, page: 1, limit: 20, anios: [2026, 2025], numeracion: [{ anio: 2026, configurado: true }, { anio: 2027, configurado: false }], ...extra });
const AJUSTES = { empresa_cif: 'B12345674', empresa_direccion: 'Calle 1', empresa_nombre: 'VAP', pago_iban: '', condiciones_defecto: [], validez_dias: 7 };
const CONTADORES = [{ anio: 2026, ultimo: 310, max_usado: 310, configurado: true, siguiente: 311, updated_by_nombre: 'Ana', updated_at: '2026-12-01T10:00:00.000Z' },
  { anio: 2027, ultimo: null, max_usado: 0, configurado: false, siguiente: 1 }];

describe('Presupuestos (lista)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.list.mockResolvedValue(LISTA());
    s.ajustes.mockResolvedValue(AJUSTES);
    s.contadores.mockResolvedValue(CONTADORES);
  });

  it('lista los presupuestos con su número, cliente y estado (caducado calculado)', async () => {
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false });
    expect((await screen.findAllByText('PR 311/2026')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Otra SL').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Caducado').length).toBeGreaterThan(0);
    expect(screen.getByText('2 presupuestos')).toBeInTheDocument();
    expect(screen.queryByText(/Faltan/)).toBeNull();
  });

  it('el filtro de estado, el de año y el buscador piden al backend y vuelven a la página 1', async () => {
    montar(<Presupuestos />, { ruta: '/presupuestos?pagina=3', auth: false });
    await screen.findAllByText('PR 311/2026');
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'caducado' } });
    await waitFor(() => expect(s.list).toHaveBeenLastCalledWith(expect.objectContaining({ estado: 'caducado', page: 1 })));
    fireEvent.change(screen.getByLabelText('Año'), { target: { value: '2025' } });
    await waitFor(() => expect(s.list).toHaveBeenLastCalledWith(expect.objectContaining({ anio: '2025' })));
    fireEvent.change(screen.getByLabelText('Buscar presupuesto'), { target: { value: 'coro' } });
    await waitFor(() => expect(s.list).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'coro', page: 1 })));
  });

  it('con el año en curso sin numeración avisa y «Indicar el último número» abre los ajustes', async () => {
    const hoy = new Date().getFullYear();
    s.list.mockResolvedValue(LISTA({ numeracion: [{ anio: hoy, configurado: false }] }));
    s.contadores.mockResolvedValue([{ anio: hoy, ultimo: null, max_usado: 0, configurado: false, siguiente: 1 }]);
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Indicar el último número' }));
    expect(await screen.findByText('Ajustes de presupuestos')).toBeInTheDocument();
    expect(screen.getByTestId('donde').textContent).toContain('ajustes=numeracion');
  });

  it('sin CIF ni dirección: franja gris con «Completar»', async () => {
    s.ajustes.mockResolvedValue({ ...AJUSTES, empresa_cif: '', empresa_direccion: null });
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false });
    expect(await screen.findByText(/Faltan el CIF y la dirección de la empresa/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Completar' }));
    expect(await screen.findByText('Ajustes de presupuestos')).toBeInTheDocument();
  });

  it('sin resultados y con error de carga (reintenta)', async () => {
    s.list.mockResolvedValueOnce(LISTA({ data: [], total: 0 }));
    const m = montar(<Presupuestos />, { ruta: '/presupuestos?q=zzz', auth: false });
    expect(await screen.findByText('Ningún presupuesto con estos filtros')).toBeInTheDocument();
    m.unmount();
    s.list.mockRejectedValueOnce(new Error('Se cayó')).mockResolvedValueOnce(LISTA());
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false });
    expect(await screen.findByText('Se cayó')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect((await screen.findAllByText('PR 311/2026')).length).toBeGreaterThan(0);
  });

  it('paginación', async () => {
    s.list.mockResolvedValue(LISTA({ total: 45 }));
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false });
    expect(await screen.findByText('Página 1 de 3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    await waitFor(() => expect(s.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })));
    fireEvent.click(await screen.findByRole('button', { name: 'Anterior' }));
    await waitFor(() => expect(s.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
  });

  it('«Nuevo presupuesto» lleva al editor', async () => {
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false, rutas: { '/presupuestos/nuevo': <p>editor</p> } });
    await screen.findAllByText('PR 311/2026');
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo presupuesto' }));
    expect(await screen.findByText('editor')).toBeInTheDocument();
  });
});

describe('Presupuestos > Clientes y fichas', () => {
  const CLIENTES = { data: [
    { id: 4, tipo_documento: 'cif', documento: 'B12345674', razon_social: 'Corotana Ltd', contacto: 'Reba', n_presupuestos: 2, ultimo_uso_at: '2026-12-10T10:00:00.000Z' },
    { id: 5, tipo_documento: 'dni', documento: '12345678Z', razon_social: 'Ana Pérez', contacto: null, n_presupuestos: 0, ultimo_uso_at: null },
  ], total: 2, page: 1, limit: 20 };
  const FICHA = { id: 4, tipo_documento: 'cif', documento: 'B12345674', documento_extranjero: 0, razon_social: 'Corotana Ltd', direccion: 'C/ 1',
    contacto: 'Reba', email: 'r@x.com', presupuestos: [{ id: 1, numero: 311, anio: 2026, fecha: '2026-12-18', servicio: 'Preventivo', total: 1000, estado_efectivo: 'enviado' }] };

  beforeEach(() => {
    vi.clearAllMocks();
    s.list.mockResolvedValue(LISTA());
    s.ajustes.mockResolvedValue(AJUSTES);
    s.clientes.mockResolvedValue(CLIENTES);
    s.cliente.mockResolvedValue(FICHA);
  });

  it('lista, busca y abre la ficha con sus presupuestos; guarda y crea presupuesto para el cliente', async () => {
    montar(<Presupuestos />, { ruta: '/presupuestos?vista=clientes', auth: false, rutas: { '/presupuestos/nuevo': <p>editor</p> } });
    expect(await screen.findByText('Corotana Ltd')).toBeInTheDocument();
    expect(screen.getByText(/se borran a los 2 meses sin usar la ficha/)).toBeInTheDocument();
    expect(screen.getByText('sin uso')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Buscar cliente'), { target: { value: 'coro' } });
    await waitFor(() => expect(s.clientes).toHaveBeenLastCalledWith(expect.objectContaining({ q: 'coro' })));

    fireEvent.click(screen.getByText('Corotana Ltd'));
    expect(await screen.findByText('Ficha de cliente')).toBeInTheDocument();
    expect(await screen.findByText('PR 311/2026')).toBeInTheDocument();

    s.guardarCliente.mockResolvedValue({ ...FICHA, razon_social: 'Corotana Commercial' });
    fireEvent.change(await screen.findByLabelText('Razón social'), { target: { value: 'Corotana Commercial' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));
    await waitFor(() => expect(s.guardarCliente).toHaveBeenCalledWith('4', expect.objectContaining({ razon_social: 'Corotana Commercial' })));
    expect(await screen.findByText('Cliente guardado')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Nuevo presupuesto para este cliente' }));
    expect(await screen.findByText('editor')).toBeInTheDocument();
  });

  it('la ficha valida el documento y la razón social antes de guardar, y enseña el error del backend', async () => {
    montar(<Presupuestos />, { ruta: '/presupuestos?vista=clientes&cliente=4', auth: false });
    const doc = await screen.findByLabelText('Documento');
    fireEvent.change(doc, { target: { value: 'B12345678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/CIF no es válido/);
    fireEvent.change(doc, { target: { value: 'B12345674' } });
    fireEvent.change(screen.getByLabelText('Razón social'), { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));
    expect(await screen.findByText('Falta la razón social')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Razón social'), { target: { value: 'X' } });
    s.guardarCliente.mockRejectedValue(new Error('Ya existe otro cliente'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));
    expect(await screen.findByText('Ya existe otro cliente')).toBeInTheDocument();
  });

  it('vacío, error y fallo al abrir una ficha', async () => {
    s.clientes.mockResolvedValueOnce({ data: [], total: 0, page: 1, limit: 20 });
    const m = montar(<Presupuestos />, { ruta: '/presupuestos?vista=clientes', auth: false });
    expect(await screen.findByText('Todavía no hay clientes')).toBeInTheDocument();
    m.unmount();
    s.clientes.mockRejectedValueOnce(new Error('Sin red')).mockResolvedValueOnce(CLIENTES);
    s.cliente.mockRejectedValueOnce(new Error('No existe'));
    montar(<Presupuestos />, { ruta: '/presupuestos?vista=clientes&cliente=9', auth: false });
    expect(await screen.findByText('Sin red')).toBeInTheDocument();
    expect(await screen.findByText('No existe')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Corotana Ltd')).toBeInTheDocument();
  });

  it('cambiar de pestaña', async () => {
    montar(<Presupuestos />, { ruta: '/presupuestos', auth: false });
    await screen.findAllByText('PR 311/2026');
    fireEvent.click(screen.getByRole('button', { name: 'Clientes' }));
    expect(await screen.findByText('Ana Pérez')).toBeInTheDocument();
    expect(within(screen.getByText('Ana Pérez').closest('li')).getByText(/DNI/)).toBeInTheDocument();
  });
});
