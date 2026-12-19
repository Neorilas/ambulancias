import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    medicacionAlta: vi.fn(), medicacionUso: vi.fn(), medicacionDescarte: vi.fn(), medicacionFecha: vi.fn(),
    medicacionTraslado: vi.fn(), medicacionRecuento: vi.fn(), reponerMedicacion: vi.fn(), cerrarDescarte: vi.fn(),
    medicamentos: vi.fn(), crearMedicamento: vi.fn(), guardarMedicamento: vi.fn(), sembrarMedicacion: vi.fn(),
    anadirUbicacion: vi.fn(), quitarUbicacion: vi.fn(),
  },
}));

import { almacenService } from '../../../services/almacen.service.js';
import {
  AnadirMedicacionForm, UsoForm, DescarteForm, FechaLoteForm, TrasladoForm, RecuentoMedicacionForm,
  ReponerForm, CerrarDescarteForm, CatalogoMedicamentos, CargarListaMinimaForm, AnadirUbicacionForm, QuitarUbicacionForm,
} from '../../../components/almacen/FormulariosMedicacion.jsx';

const lento = { timeout: 30000 };
const boton = (nombre) => screen.getByRole('button', { name: nombre });
const fecha = (etiqueta, valor) => fireEvent.change(screen.getByLabelText(etiqueta), { target: { value: valor } });
const HOY = '2026-12-07';
const MED = { nombre: 'ADRENALINA' };
const LOTE_CADUCADO = { id: 4, caducidad: '2026-12-01', stock: 5 };
const LOTE_VIGENTE = { id: 5, caducidad: '2027-06-01', stock: 3 };
const LOTE_SIN_FECHA = { id: 6, caducidad: null, stock: 4 };

beforeEach(() => { vi.resetAllMocks(); });

describe('AnadirMedicacionForm', () => {
  const CATALOGO = [
    { id: 1, nombre: 'ADRENALINA', tipo_dosis: 'inyectable', activo: true },
    { id: 2, nombre: 'VIEJO', tipo_dosis: 'blister', activo: false },
  ];

  it('valida y manda el alta con caducidad', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.medicacionAlta.mockResolvedValue({ lote_id: 9 });
    render(<AnadirMedicacionForm isOpen onClose={vi.fn()} ubicacion={{ id: 3, nombre: 'UVI-1' }} medicamentos={CATALOGO} onHecho={onHecho} />);

    expect(screen.queryByRole('option', { name: /VIEJO/ })).not.toBeInTheDocument();
    await user.click(boton('Añadir'));
    expect(await screen.findByText('Elige el medicamento')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/Medicamento/), '1');
    await user.click(boton('Añadir'));
    expect(await screen.findByText('Pon cuántas unidades entran')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '4');
    await user.click(boton('Añadir'));
    expect(await screen.findByText(/Pon la caducidad, o marca «Sin fecha»/)).toBeInTheDocument();
    fecha(/Caducidad/, '2027-06-01');
    await user.click(boton('Añadir'));

    await waitFor(() => expect(onHecho).toHaveBeenCalledWith({ lote_id: 9 }));
    expect(almacenService.medicacionAlta).toHaveBeenCalledWith(3, { medicamento_id: 1, cantidad: 4, caducidad: '2027-06-01', notas: '' });
  });

  it('«Sin fecha» manda null', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionAlta.mockResolvedValue({});
    render(<AnadirMedicacionForm isOpen onClose={vi.fn()} ubicacion={{ id: 3, nombre: 'UVI-1' }} medicamentos={CATALOGO} onHecho={vi.fn()} />);
    await user.selectOptions(screen.getByLabelText(/Medicamento/), '1');
    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.click(screen.getByLabelText('Sin fecha'));
    await user.click(boton('Añadir'));
    await waitFor(() => expect(almacenService.medicacionAlta).toHaveBeenCalled());
    expect(almacenService.medicacionAlta.mock.calls[0][1].caducidad).toBeNull();
  });
});

describe('UsoForm', () => {
  it('valida la cantidad contra lo que queda y manda el uso', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.medicacionUso.mockResolvedValue({ stock: 1 });
    render(<UsoForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} onHecho={onHecho} />);
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.click(boton('Apuntar uso'));
    expect(await screen.findByText('Pon cuántas unidades se han usado')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '9');
    await user.click(boton('Apuntar uso'));
    expect(await screen.findByText('De ese lote solo quedan 3')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.click(boton('Apuntar uso'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.medicacionUso).toHaveBeenCalledWith(5, { cantidad: 2, notas: '' });
  });

  it('el error del backend se queda dentro del popup', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionUso.mockRejectedValue(new Error('De ese lote solo quedan 1'));
    const onHecho = vi.fn();
    render(<UsoForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} onHecho={onHecho} />);
    await user.click(boton('Apuntar uso'));
    expect(await screen.findByText('De ese lote solo quedan 1')).toBeInTheDocument();
    expect(onHecho).not.toHaveBeenCalled();
  });
});

describe('DescarteForm', () => {
  it('lote caducado: descarta todo el lote por caducidad sin pedir confirmación', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.medicacionDescarte.mockResolvedValue({});
    render(<DescarteForm isOpen onClose={vi.fn()} lote={LOTE_CADUCADO} medicamento={MED} hoy={HOY} dias={30} onHecho={onHecho} />);
    expect(screen.getByText('caducó hace 6 días')).toBeInTheDocument();
    expect(screen.getByLabelText(/Cantidad/)).toHaveValue('5');
    await user.click(boton('Descartar'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.medicacionDescarte).toHaveBeenCalledWith(4, { motivo: 'caducidad', cantidad: 5, notas: '' });
  });

  it('un lote que aún no ha caducado pide confirmar antes de descartar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionDescarte.mockResolvedValue({});
    render(<DescarteForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} hoy={HOY} dias={30} onHecho={vi.fn()} />);
    await user.click(boton('Descartar'));
    expect(await screen.findByText(/aún no ha caducado/)).toBeInTheDocument();
    expect(almacenService.medicacionDescarte).not.toHaveBeenCalled();
    await user.click(boton('Descartar igualmente'));
    await waitFor(() => expect(almacenService.medicacionDescarte).toHaveBeenCalled());
  });

  it('cambiar el motivo quita la confirmación pendiente', lento, async () => {
    const user = userEvent.setup({ delay: null });
    render(<DescarteForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} hoy={HOY} dias={30} onHecho={vi.fn()} />);
    await user.click(boton('Descartar'));
    await screen.findByText(/aún no ha caducado/);
    await user.selectOptions(screen.getByLabelText('Motivo'), 'otro');
    expect(screen.queryByText(/aún no ha caducado/)).not.toBeInTheDocument();
    expect(boton('Descartar')).toBeInTheDocument();
  });

  it('«Otro» exige nota; un lote sin fecha arranca en «Otro» y no deja caducidad', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicacionDescarte.mockResolvedValue({});
    render(<DescarteForm isOpen onClose={vi.fn()} lote={LOTE_SIN_FECHA} medicamento={MED} hoy={HOY} dias={30} onHecho={vi.fn()} />);
    expect(screen.getByLabelText('Motivo')).toHaveValue('otro');
    await user.click(boton('Descartar'));
    expect(await screen.findByText('Explica en las notas por qué se descarta')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Motivo'), 'caducidad');
    await user.click(boton('Descartar'));
    expect(await screen.findByText(/Un lote sin fecha no se descarta por caducidad/)).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Motivo'), 'otro');
    await user.type(screen.getByLabelText(/Notas/), 'Ampolla rota');
    await user.click(boton('Descartar'));
    await waitFor(() => expect(almacenService.medicacionDescarte).toHaveBeenCalledWith(6, { motivo: 'otro', cantidad: 4, notas: 'Ampolla rota' }));
  });

  it('valida la cantidad', lento, async () => {
    const user = userEvent.setup({ delay: null });
    render(<DescarteForm isOpen onClose={vi.fn()} lote={LOTE_CADUCADO} medicamento={MED} hoy={HOY} dias={30} onHecho={vi.fn()} />);
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.click(boton('Descartar'));
    expect(await screen.findByText('Pon cuántas unidades se descartan')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '9');
    await user.click(boton('Descartar'));
    expect(await screen.findByText('De ese lote solo quedan 5')).toBeInTheDocument();
  });
});

describe('FechaLoteForm', () => {
  it('valida y manda la fecha con la cantidad (partir el lote)', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.medicacionFecha.mockResolvedValue({});
    render(<FechaLoteForm isOpen onClose={vi.fn()} lote={LOTE_SIN_FECHA} medicamento={MED} onHecho={onHecho} />);
    expect(screen.getByRole('heading', { name: 'Poner fecha' })).toBeInTheDocument();
    await user.click(boton('Guardar fecha'));
    expect(await screen.findByText('Pon la fecha de caducidad')).toBeInTheDocument();
    fecha(/Caducidad/, '2027-03-01');
    await user.clear(screen.getByLabelText(/Unidades con esa fecha/));
    await user.type(screen.getByLabelText(/Unidades con esa fecha/), '9');
    await user.click(boton('Guardar fecha'));
    expect(await screen.findByText('De ese lote solo quedan 4')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Unidades con esa fecha/));
    await user.click(boton('Guardar fecha'));
    expect(await screen.findByText(/a cuántas unidades/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Unidades con esa fecha/), '3');
    await user.click(boton('Guardar fecha'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.medicacionFecha).toHaveBeenCalledWith(6, { caducidad: '2027-03-01', cantidad: 3 });
  });

  it('con fecha ya puesta se llama «Cambiar la fecha» y no admite la misma', lento, async () => {
    const user = userEvent.setup({ delay: null });
    render(<FechaLoteForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} onHecho={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Cambiar la fecha' })).toBeInTheDocument();
    await user.click(boton('Guardar fecha'));
    expect(await screen.findByText('El lote ya tiene esa fecha')).toBeInTheDocument();
  });
});

describe('TrasladoForm', () => {
  const UBICS = [{ id: 1, nombre: 'UVI-1' }, { id: 2, nombre: 'UVI-2' }, { id: 9, nombre: 'Enfermería' }];

  it('no ofrece la ubicación de origen, valida y manda el traslado', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.medicacionTraslado.mockResolvedValue({});
    render(<TrasladoForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} ubicaciones={UBICS} ubicacionActual={UBICS[0]} onHecho={onHecho} />);
    expect(screen.queryByRole('option', { name: 'UVI-1' })).not.toBeInTheDocument();
    await user.click(boton('Trasladar'));
    expect(await screen.findByText('Elige a dónde se traslada')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/Destino/), '9');
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.click(boton('Trasladar'));
    expect(await screen.findByText('Pon cuántas unidades se trasladan')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '8');
    await user.click(boton('Trasladar'));
    expect(await screen.findByText('De ese lote solo quedan 3')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.type(screen.getByLabelText(/Cantidad/), '1');
    await user.click(boton('Trasladar'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.medicacionTraslado).toHaveBeenCalledWith(5, { ubicacion_id: 9, cantidad: 1 });
  });
});

describe('RecuentoMedicacionForm', () => {
  it('valida el número y manda lo contado (0 vale)', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.medicacionRecuento.mockResolvedValue({});
    render(<RecuentoMedicacionForm isOpen onClose={vi.fn()} lote={LOTE_VIGENTE} medicamento={MED} onHecho={onHecho} />);
    expect(screen.getByLabelText(/Contado ahora/)).toHaveValue('3');
    await user.clear(screen.getByLabelText(/Contado ahora/));
    await user.type(screen.getByLabelText(/Contado ahora/), 'x');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/número entero, 0 o más/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Contado ahora/));
    await user.type(screen.getByLabelText(/Contado ahora/), '0');
    await user.click(boton('Apuntar recuento'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.medicacionRecuento).toHaveBeenCalledWith(5, 0, '');
  });
});

describe('ReponerForm', () => {
  const TARJETA = {
    ubicacion_id: 1, ubicacion: 'UVI-1', medicamento_id: 7, medicamento: 'ADRENALINA', sugerido: 5,
    descartes: [{ id: 10, fecha: '2026-12-01T10:00:00Z', descartado: 5, pendiente: 5 }],
    bajo_minimo: { stock_valido: 2, minimo: 7 },
  };

  it('arranca con lo sugerido, exige caducidad nueva y no vale caducada', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.reponerMedicacion.mockResolvedValue({});
    render(<ReponerForm isOpen onClose={vi.fn()} tarjeta={TARJETA} hoy={HOY} onHecho={onHecho} />);
    expect(screen.getByLabelText(/Cantidad/)).toHaveValue('5');
    expect(screen.getByText(/Cubre 5 de los 5 descartados/)).toBeInTheDocument();
    expect(screen.getByText('Bajo mínimo: 2 de 7')).toBeInTheDocument();
    await user.click(boton('Apuntar reposición'));
    expect(await screen.findByText('Pon la caducidad del lote nuevo')).toBeInTheDocument();
    fecha(/Caducidad del lote nuevo/, '2026-12-01');
    await user.click(boton('Apuntar reposición'));
    expect(await screen.findByText(/no puede venir ya caducado/)).toBeInTheDocument();
    fecha(/Caducidad del lote nuevo/, '2027-06-01');
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.click(boton('Apuntar reposición'));
    expect(await screen.findByText('Pon cuántas unidades se reponen')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '3');
    await user.click(boton('Apuntar reposición'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.reponerMedicacion).toHaveBeenCalledWith({
      ubicacion_id: 1, medicamento_id: 7, cantidad: 3, caducidad: '2027-06-01', notas: '' });
  });

  it('sin descartes ni mínimo y sin sugerido, arranca en 1', () => {
    render(<ReponerForm isOpen onClose={vi.fn()} tarjeta={{ ...TARJETA, sugerido: 0, descartes: [], bajo_minimo: null }} onHecho={vi.fn()} />);
    expect(screen.getByLabelText(/Cantidad/)).toHaveValue('1');
    expect(screen.queryByText(/Cubre/)).not.toBeInTheDocument();
  });
});

describe('CerrarDescarteForm', () => {
  it('exige el motivo', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.cerrarDescarte.mockResolvedValue({});
    render(<CerrarDescarteForm isOpen onClose={vi.fn()} tarjeta={{ ubicacion: 'UVI-1', medicamento: 'ADRENALINA' }}
      descarte={{ id: 10, pendiente: 2 }} onHecho={onHecho} />);
    expect(screen.getByText(/faltan 2/)).toBeInTheDocument();
    await user.click(boton('Cerrar sin reponer'));
    expect(await screen.findByText('Explica por qué no se repone')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Motivo/), 'Ya no se lleva');
    await user.click(boton('Cerrar sin reponer'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.cerrarDescarte).toHaveBeenCalledWith(10, 'Ya no se lleva');
  });
});

describe('CatalogoMedicamentos', () => {
  const LISTA = [
    { id: 1, nombre: 'NOLOTIL', tipo_dosis: 'blister', minimo_ambulancia: 1, activo: true },
    { id: 2, nombre: 'VIEJO', tipo_dosis: 'cajas', minimo_ambulancia: 0, activo: false },
  ];

  it('lista el catálogo y da de alta uno nuevo', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onCambio = vi.fn();
    almacenService.medicamentos.mockResolvedValue(LISTA);
    almacenService.crearMedicamento.mockResolvedValue({});
    render(<CatalogoMedicamentos isOpen onClose={vi.fn()} onCambio={onCambio} />);
    expect(await screen.findByText('2 medicamentos')).toBeInTheDocument();
    expect(screen.getByText(/Desactivado/)).toBeInTheDocument();

    await user.click(boton('Nuevo medicamento'));
    await user.click(boton('Guardar'));
    expect(await screen.findByText('Pon el nombre del medicamento')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Nombre/), 'Adiro');
    await user.clear(screen.getByLabelText(/Mínimo en una UVI/));
    await user.type(screen.getByLabelText(/Mínimo en una UVI/), 'x');
    await user.click(boton('Guardar'));
    expect(await screen.findByText(/mínimo tiene que ser un número entero/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Mínimo en una UVI/));
    await user.type(screen.getByLabelText(/Mínimo en una UVI/), '2');
    await user.selectOptions(screen.getByLabelText('Tipo'), 'pastillas');
    await user.click(boton('Guardar'));
    await waitFor(() => expect(onCambio).toHaveBeenCalled());
    expect(almacenService.crearMedicamento).toHaveBeenCalledWith({ nombre: 'Adiro', tipo_dosis: 'pastillas', minimo_ambulancia: 2, es_suero: false });
    expect(almacenService.medicamentos).toHaveBeenCalledTimes(2);
  });

  it('edita uno existente y puede desactivarlo; el error del backend se enseña', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicamentos.mockResolvedValue(LISTA);
    almacenService.guardarMedicamento.mockRejectedValueOnce(new Error('Ya hay un medicamento con ese nombre y tipo'));
    almacenService.guardarMedicamento.mockResolvedValue({});
    render(<CatalogoMedicamentos isOpen onClose={vi.fn()} />);
    await screen.findByText('2 medicamentos');
    await user.click(screen.getByRole('button', { name: 'Editar NOLOTIL Blíster' }));
    expect(screen.getByLabelText(/Nombre/)).toHaveValue('NOLOTIL');
    await user.click(screen.getByLabelText(/Desactivado/));
    await user.click(boton('Guardar'));
    expect(await screen.findByText('Ya hay un medicamento con ese nombre y tipo')).toBeInTheDocument();
    await user.click(boton('Guardar'));
    await waitFor(() => expect(almacenService.guardarMedicamento).toHaveBeenCalledTimes(2));
    expect(almacenService.guardarMedicamento).toHaveBeenLastCalledWith(1, {
      nombre: 'NOLOTIL', tipo_dosis: 'blister', minimo_ambulancia: 1, activo: false, es_suero: false });
  });

  it('suero (v67): un nombre con «suero» sale marcado; la casilla manda', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicamentos.mockResolvedValue(LISTA);
    almacenService.crearMedicamento.mockResolvedValue({});
    render(<CatalogoMedicamentos isOpen onClose={vi.fn()} />);
    await screen.findByText('2 medicamentos');
    await user.click(boton('Nuevo medicamento'));
    await user.type(screen.getByLabelText(/Nombre/), 'Suero fisiológico');
    const casilla = screen.getByLabelText(/Suero \(sale en/);
    expect(casilla).toBeChecked();
    await user.click(casilla);
    expect(casilla).not.toBeChecked();
    await user.click(boton('Guardar'));
    await waitFor(() => expect(almacenService.crearMedicamento).toHaveBeenCalledWith(expect.objectContaining({ es_suero: false })));
  });

  it('«Volver» deja la edición sin guardar; si el catálogo no carga, lo dice', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.medicamentos.mockResolvedValue(LISTA);
    render(<CatalogoMedicamentos isOpen onClose={vi.fn()} />);
    await screen.findByText('2 medicamentos');
    await user.click(boton('Nuevo medicamento'));
    await user.click(boton('Volver'));
    expect(screen.getByText('2 medicamentos')).toBeInTheDocument();
    expect(almacenService.crearMedicamento).not.toHaveBeenCalled();
  });

  it('si no carga, enseña el error', async () => {
    almacenService.medicamentos.mockRejectedValue(new Error('No se pudo cargar el catálogo'));
    render(<CatalogoMedicamentos isOpen onClose={vi.fn()} />);
    expect(await screen.findByText('No se pudo cargar el catálogo')).toBeInTheDocument();
  });
});

describe('CargarListaMinimaForm', () => {
  it('lista a dónde va a cargar y pide solo esas ubicaciones', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.sembrarMedicacion.mockResolvedValue({ cargadas: [1] });
    render(<CargarListaMinimaForm isOpen onClose={vi.fn()} ubicaciones={[{ id: 1, nombre: 'UVI-1' }, { id: 2, nombre: 'UVI-2' }]} onHecho={onHecho} />);
    expect(screen.getByText('UVI-1')).toBeInTheDocument();
    expect(screen.getByText('UVI-2')).toBeInTheDocument();
    await user.click(boton('Cargar'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.sembrarMedicacion).toHaveBeenCalledWith({ ubicacion_ids: [1, 2] });
  });

  it('«todas las vacías» pide todas_vacias; sin ubicaciones no hay nada que cargar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.sembrarMedicacion.mockResolvedValue({});
    const { rerender } = render(<CargarListaMinimaForm isOpen onClose={vi.fn()} todas ubicaciones={[{ id: 1, nombre: 'UVI-1' }]} onHecho={vi.fn()} />);
    await user.click(boton('Cargar'));
    await waitFor(() => expect(almacenService.sembrarMedicacion).toHaveBeenCalledWith({ todas_vacias: true }));
    rerender(<CargarListaMinimaForm isOpen onClose={vi.fn()} todas ubicaciones={[]} onHecho={vi.fn()} />);
    expect(screen.getByText(/No hay ninguna ubicación vacía/)).toBeInTheDocument();
    await user.click(boton('Cargar'));
    expect(await screen.findByText('No hay ubicaciones que cargar')).toBeInTheDocument();
  });
});

describe('AnadirUbicacionForm', () => {
  it('exige vehículo y la casilla de la lista mínima sale desmarcada', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.anadirUbicacion.mockResolvedValue({ id: 12 });
    render(<AnadirUbicacionForm isOpen onClose={vi.fn()} onHecho={onHecho}
      disponibles={[{ id: 5, alias: 'V.A.L.', matricula: '1234ABC' }, { id: 6, alias: null, matricula: '9999ZZZ' }]} />);
    expect(screen.getByLabelText(/Aplica la lista mínima de UVI/)).not.toBeChecked();
    expect(screen.getByRole('option', { name: 'V.A.L. · 1234ABC' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '9999ZZZ' })).toBeInTheDocument();
    await user.click(boton('Añadir'));
    expect(await screen.findByText('Elige el vehículo')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText(/Vehículo/), '5');
    await user.click(boton('Añadir'));
    await waitFor(() => expect(onHecho).toHaveBeenCalledWith({ id: 12 }));
    expect(almacenService.anadirUbicacion).toHaveBeenCalledWith({ vehicle_id: 5, usa_minimo: false });
  });

  it('se puede marcar la lista mínima; sin vehículos, lo avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.anadirUbicacion.mockResolvedValue({});
    const { rerender } = render(<AnadirUbicacionForm isOpen onClose={vi.fn()} onHecho={vi.fn()} disponibles={[{ id: 5, alias: 'X', matricula: 'M' }]} />);
    await user.selectOptions(screen.getByLabelText(/Vehículo/), '5');
    await user.click(screen.getByLabelText(/Aplica la lista mínima de UVI/));
    await user.click(boton('Añadir'));
    await waitFor(() => expect(almacenService.anadirUbicacion).toHaveBeenCalledWith({ vehicle_id: 5, usa_minimo: true }));
    rerender(<AnadirUbicacionForm isOpen onClose={vi.fn()} onHecho={vi.fn()} disponibles={[]} />);
    expect(screen.getByText('Todos los vehículos ya están en medicación.')).toBeInTheDocument();
  });
});

describe('QuitarUbicacionForm', () => {
  it('quita la ubicación, y si tiene stock deja el aviso del backend', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.quitarUbicacion.mockRejectedValueOnce(new Error('Tiene medicación: trasládala o descártala antes'));
    almacenService.quitarUbicacion.mockResolvedValue({ id: 3 });
    render(<QuitarUbicacionForm isOpen onClose={vi.fn()} ubicacion={{ id: 3, nombre: 'UVI-3' }} onHecho={onHecho} />);
    await user.click(boton('Quitar'));
    expect(await screen.findByText(/Tiene medicación: trasládala o descártala antes/)).toBeInTheDocument();
    expect(onHecho).not.toHaveBeenCalled();
    await user.click(boton('Quitar'));
    await waitFor(() => expect(onHecho).toHaveBeenCalledWith({ id: 3 }));
    expect(almacenService.quitarUbicacion).toHaveBeenCalledWith(3);
  });
});
