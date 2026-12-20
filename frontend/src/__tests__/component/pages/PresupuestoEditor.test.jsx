import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { Routes, Route } from 'react-router-dom';

vi.mock('../../../services/presupuestos.service.js', () => ({
  presupuestosService: {
    ajustes: vi.fn(), contadores: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), estado: vi.fn(), duplicar: vi.fn(),
    remove: vi.fn(), cliente: vi.fn(), clientes: vi.fn(), clientePorDocumento: vi.fn(), guardarAjustes: vi.fn(), fijarContador: vi.fn(),
  },
}));
vi.mock('../../../utils/pdfPresupuesto.js', () => ({ descargarPdfPresupuesto: vi.fn() }));

import { presupuestosService as s } from '../../../services/presupuestos.service.js';
import { descargarPdfPresupuesto } from '../../../utils/pdfPresupuesto.js';
import PresupuestoEditor from '../../../pages/presupuestos/PresupuestoEditor.jsx';
import { montar } from '../../helpers/montar.jsx';

const ANIO = new Date().getFullYear();
const AJUSTES = {
  empresa_nombre: 'VAP SL', empresa_cif: 'B12345674', empresa_direccion: 'Calle 1', empresa_email: 'a@b.es', empresa_telefono: '1', empresa_web: 'x.net',
  pago_medio: 'Transferencia', pago_banco: 'BBVA', pago_iban: 'ES6801822256390201577900', pago_titular: 'VAP', pago_cuando: 'Por adelantado',
  validez_dias: 7, condiciones_defecto: [{ titulo: 'Validez', texto: '{validez_dias} días.' }, { titulo: 'Pago', texto: 'Adelantado.' }],
};
const NUM_OK = [{ anio: ANIO, ultimo: 310, max_usado: 310, configurado: true, siguiente: 311 }, { anio: ANIO + 1, ultimo: null, max_usado: 0, configurado: false, siguiente: 1 }];
const GUARDADO = (o = {}) => ({
  id: 9, numero: 311, anio: ANIO, estado: 'borrador', estado_efectivo: 'borrador', fecha: `${ANIO}-12-18`, valido_hasta: `${ANIO}-12-25`, validez_dias: 7,
  cliente_id: 4, cliente_tipo_documento: 'cif', cliente_documento: 'B12345674', cliente_documento_extranjero: 0, cliente_nombre: 'Corotana Ltd',
  servicio: 'Preventivo', iva_porcentaje: null, descripcion: '', emisor: { nombre: 'VAP SL', cif: 'B12345674' },
  lineas: [{ concepto: 'Ambulancia', detalle: null, unidades: '1.00', horas: '5.00', importe: '400.00' }],
  condiciones: [{ titulo: 'Validez', texto: 'x' }], pago_cuando: 'Por adelantado', ...o,
});

const verEditor = (ruta) => montar(
  <Routes>
    <Route path="/presupuestos/nuevo" element={<PresupuestoEditor />} />
    <Route path="/presupuestos/:id" element={<PresupuestoEditor />} />
    <Route path="/presupuestos" element={<p>lista</p>} />
  </Routes>, { ruta, auth: false });

async function rellenarNuevo() {
  fireEvent.change(await screen.findByLabelText('CIF'), { target: { value: 'B12345674' } });
  fireEvent.change(screen.getByLabelText('Razón social'), { target: { value: 'Corotana Ltd' } });
  fireEvent.change(screen.getByLabelText('Concepto'), { target: { value: 'Ambulancia' } });
  fireEvent.change(screen.getByLabelText('Importe (€)'), { target: { value: '400' } });
}

describe('PresupuestoEditor: alta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.ajustes.mockResolvedValue(AJUSTES);
    s.contadores.mockResolvedValue(NUM_OK);
    s.clientePorDocumento.mockResolvedValue(null);
  });

  it('crea el presupuesto, pasa a su ruta y enseña el número', async () => {
    s.create.mockResolvedValue(GUARDADO());
    s.get.mockResolvedValue(GUARDADO());
    verEditor('/presupuestos/nuevo');
    await rellenarNuevo();
    fireEvent.click(screen.getByRole('button', { name: 'Crear presupuesto' }));
    await waitFor(() => expect(s.create).toHaveBeenCalledWith(expect.objectContaining({ cliente_documento: 'B12345674', cliente_nombre: 'Corotana Ltd' })));
    await waitFor(() => expect(screen.getByTestId('donde').textContent).toBe('/presupuestos/9'));
  });

  it('la vista previa dice que el número se asigna al guardar', async () => {
    verEditor('/presupuestos/nuevo');
    expect((await screen.findAllByText('PR (se asigna al guardar)', { exact: false })).length).toBeGreaterThan(0);
  });

  it('con errores no llama al backend y los marca', async () => {
    verEditor('/presupuestos/nuevo');
    fireEvent.click(await screen.findByRole('button', { name: 'Crear presupuesto' }));
    expect(await screen.findByText('Revisa los campos marcados en rojo')).toBeInTheDocument();
    expect(await screen.findByText('Falta el concepto')).toBeInTheDocument();
    expect(s.create).not.toHaveBeenCalled();
  });

  it('primer alta del año sin numeración: pide confirmar; «Crear igual» crea', async () => {
    s.contadores.mockResolvedValue([{ anio: ANIO, ultimo: null, max_usado: 0, configurado: false, siguiente: 1 }]);
    s.create.mockResolvedValue(GUARDADO());
    s.get.mockResolvedValue(GUARDADO());
    verEditor('/presupuestos/nuevo');
    await rellenarNuevo();
    fireEvent.click(screen.getByRole('button', { name: 'Crear presupuesto' }));
    expect(await screen.findByText(new RegExp(`Será el PR 1/${ANIO}`))).toBeInTheDocument();
    expect(s.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Crear igual' }));
    await waitFor(() => expect(s.create).toHaveBeenCalled());
  });

  it('«Ir a Numeración» abre los ajustes en ese apartado', async () => {
    s.contadores.mockResolvedValue([{ anio: ANIO, ultimo: null, max_usado: 0, configurado: false, siguiente: 1 }]);
    verEditor('/presupuestos/nuevo');
    await rellenarNuevo();
    fireEvent.click(screen.getByRole('button', { name: 'Crear presupuesto' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ir a Numeración' }));
    expect(await screen.findByText('Ajustes de presupuestos')).toBeInTheDocument();
    expect(screen.getByTestId('donde').textContent).toContain('ajustes=numeracion');
  });

  it('un fallo del backend se avisa y no navega', async () => {
    s.create.mockRejectedValue(new Error('Contador agotado'));
    verEditor('/presupuestos/nuevo');
    await rellenarNuevo();
    fireEvent.click(screen.getByRole('button', { name: 'Crear presupuesto' }));
    expect(await screen.findByText('Contador agotado')).toBeInTheDocument();
    expect(screen.getByTestId('donde').textContent).toBe('/presupuestos/nuevo');
  });

  it('con ?cliente=<id> parte de la ficha; sin CIF/dirección de la empresa avisa', async () => {
    s.ajustes.mockResolvedValue({ ...AJUSTES, empresa_cif: '', empresa_direccion: '' });
    s.cliente.mockResolvedValue({ id: 4, tipo_documento: 'cif', documento: 'B12345674', documento_extranjero: 0, razon_social: 'Corotana Ltd' });
    verEditor('/presupuestos/nuevo?cliente=4');
    await waitFor(() => expect(screen.getByLabelText('Razón social')).toHaveValue('Corotana Ltd'));
    expect(screen.getByText(/Faltan el CIF y la dirección de la empresa/)).toBeInTheDocument();
  });

  it('añadir, subir, bajar y quitar conceptos; restaurar condiciones; IVA', async () => {
    verEditor('/presupuestos/nuevo');
    await screen.findByLabelText('Concepto');
    fireEvent.click(screen.getByRole('button', { name: '+ Añadir concepto' }));
    expect(screen.getAllByLabelText('Concepto')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Subir el concepto 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bajar el concepto 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitar el concepto 2' }));
    expect(screen.getAllByLabelText('Concepto')).toHaveLength(1);
    fireEvent.click(screen.getByLabelText('Exento'));
    fireEvent.change(screen.getByLabelText('IVA, %'), { target: { value: '21' } });
    fireEvent.click(screen.getByRole('button', { name: 'Quitar la condición 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar las condiciones por defecto' }));
    expect(screen.getAllByLabelText(/^Título de la condición/)).toHaveLength(2);
  });

  it('en móvil, las pestañas Editar / Vista previa van por la URL', async () => {
    verEditor('/presupuestos/nuevo');
    fireEvent.click(await screen.findByRole('button', { name: 'Vista previa' }));
    expect(screen.getByTestId('donde').textContent).toContain('vista=previa');
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    expect(screen.getByTestId('donde').textContent).not.toContain('vista=previa');
  });
});

describe('PresupuestoEditor: presupuesto guardado', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    s.ajustes.mockResolvedValue(AJUSTES);
    s.contadores.mockResolvedValue(NUM_OK);
    s.get.mockResolvedValue(GUARDADO());
  });

  it('carga, no deja guardar sin cambios y guarda al editar', async () => {
    s.update.mockResolvedValue(GUARDADO({ servicio: 'Otro' }));
    verEditor('/presupuestos/9');
    expect(await screen.findByRole('button', { name: 'Guardar cambios' })).toBeDisabled();
    expect(screen.getAllByText('PR 311/' + ANIO).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Servicio'), { target: { value: 'Otro' } });
    expect(screen.getByText('Hay cambios sin guardar.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(s.update).toHaveBeenCalledWith('9', expect.objectContaining({ servicio: 'Otro' })));
    expect(await screen.findByText('Presupuesto guardado')).toBeInTheDocument();
  });

  it('«Descargar PDF» sin cambios no guarda; con cambios guarda antes', async () => {
    s.update.mockResolvedValue(GUARDADO({ servicio: 'Otro' }));
    verEditor('/presupuestos/9');
    fireEvent.click(await screen.findByRole('button', { name: 'Descargar PDF' }));
    await waitFor(() => expect(descargarPdfPresupuesto).toHaveBeenCalledTimes(1));
    expect(s.update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Servicio'), { target: { value: 'Otro' } });
    fireEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
    await waitFor(() => expect(descargarPdfPresupuesto).toHaveBeenCalledTimes(2));
    expect(s.update).toHaveBeenCalled();
  });

  it('un fallo del PDF se avisa', async () => {
    descargarPdfPresupuesto.mockRejectedValueOnce(new Error('sin memoria'));
    verEditor('/presupuestos/9');
    fireEvent.click(await screen.findByRole('button', { name: 'Descargar PDF' }));
    expect(await screen.findByText('No se pudo generar el PDF: sin memoria')).toBeInTheDocument();
  });

  it('cambia de estado: enviado directo; aceptado pide confirmación', async () => {
    s.estado.mockResolvedValueOnce(GUARDADO({ estado: 'enviado', estado_efectivo: 'enviado' })).mockResolvedValueOnce(GUARDADO({ estado: 'aceptado', estado_efectivo: 'aceptado' }));
    verEditor('/presupuestos/9');
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar enviado' }));
    await waitFor(() => expect(s.estado).toHaveBeenCalledWith(9, 'enviado'));
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptado' }));
    expect(await screen.findByText('¿Marcar como aceptado?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Marcar aceptado' }));
    await waitFor(() => expect(s.estado).toHaveBeenCalledWith(9, 'aceptado'));
    expect(await screen.findByText(/no se edita: para cambiarlo, duplícalo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Borrar' })).toBeNull();
  });

  it('rechazado pide confirmación y un fallo de estado se avisa', async () => {
    s.estado.mockRejectedValue(new Error('No permitido'));
    verEditor('/presupuestos/9');
    fireEvent.click(await screen.findByRole('button', { name: 'Rechazado' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar rechazado' }));
    expect(await screen.findByText('No permitido')).toBeInTheDocument();
  });

  it('duplica y va al nuevo', async () => {
    s.duplicar.mockResolvedValue(GUARDADO({ id: 10, numero: 312 }));
    s.get.mockImplementation(async (id) => GUARDADO({ id: Number(id), numero: Number(id) === 10 ? 312 : 311 }));
    verEditor('/presupuestos/9');
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicar' }));
    await waitFor(() => expect(screen.getByTestId('donde').textContent).toBe('/presupuestos/10'));
    s.duplicar.mockRejectedValueOnce(new Error('no'));
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicar' }));
    expect(await screen.findByText('no')).toBeInTheDocument();
  });

  it('borra un borrador tras confirmar (el número no se reutiliza)', async () => {
    s.remove.mockResolvedValue({});
    verEditor('/presupuestos/9');
    fireEvent.click(await screen.findByRole('button', { name: 'Borrar' }));
    expect(await screen.findByText(`El número PR 311/${ANIO} no se volverá a usar.`)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Borrar' }).pop());
    await waitFor(() => expect(s.remove).toHaveBeenCalledWith('9'));
    expect(await screen.findByText('lista')).toBeInTheDocument();
  });

  it('un fallo al cargar enseña el error', async () => {
    s.get.mockRejectedValue(new Error('No existe'));
    verEditor('/presupuestos/9');
    expect(await screen.findByRole('alert')).toHaveTextContent('No existe');
  });

  it('los cambios sin guardar activan el aviso del navegador', async () => {
    verEditor('/presupuestos/9');
    await screen.findByLabelText('Servicio');
    fireEvent.change(screen.getByLabelText('Servicio'), { target: { value: 'Otro' } });
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });
});
