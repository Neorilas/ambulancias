import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/almacen.service.js', () => ({
  almacenService: {
    crearProducto: vi.fn(), guardarProducto: vi.fn(), movimiento: vi.fn(),
    recuento: vi.fn(), recuentoProducto: vi.fn(), corregirCaducidad: vi.fn(),
  },
}));

import { almacenService } from '../../../services/almacen.service.js';
import {
  ProductoForm, EntradaForm, SalidaForm, RecuentoForm, RecuentoProductoForm, CaducidadForm,
} from '../../../components/almacen/FormulariosAlmacen.jsx';

const lento = { timeout: 30000 };
const boton = (nombre) => screen.getByRole('button', { name: nombre });
const PROD = { id: 5, nombre: 'Guantes', presentacion: 'Caja', tipo: 'producto', stock_minimo: 3, activo: true };

beforeEach(() => { vi.resetAllMocks(); });

describe('ProductoForm', () => {
  it('alta: valida nombre y stock mínimo y manda los datos', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.crearProducto.mockResolvedValue({ id: 9 });
    render(<ProductoForm isOpen onClose={vi.fn()} onHecho={onHecho} />);

    await user.click(boton('Añadir'));
    expect(await screen.findByText('Pon el nombre del producto')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Nombre/), 'Gasas');
    await user.clear(screen.getByLabelText('Stock mínimo'));
    await user.type(screen.getByLabelText('Stock mínimo'), 'x');
    await user.click(boton('Añadir'));
    expect(await screen.findByText(/stock mínimo tiene que ser un número entero/)).toBeInTheDocument();

    await user.clear(screen.getByLabelText('Stock mínimo'));
    await user.type(screen.getByLabelText('Stock mínimo'), '4');
    await user.clear(screen.getByLabelText('Presentación'));
    await user.type(screen.getByLabelText('Presentación'), 'Paquete');
    const tipo = screen.getByLabelText('Tipo');
    await user.selectOptions(tipo, tipo.querySelectorAll('option')[1].value);
    await user.click(boton('Añadir'));

    await waitFor(() => expect(onHecho).toHaveBeenCalledWith({ id: 9 }));
    expect(almacenService.crearProducto.mock.calls[0][0]).toMatchObject({
      nombre: 'Gasas', presentacion: 'Paquete', stock_minimo: 4,
    });
    expect(almacenService.crearProducto.mock.calls[0][0]).not.toHaveProperty('activo');
  });

  it('edición: carga los datos, permite retirarlo y enseña el error del servidor', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.guardarProducto.mockRejectedValueOnce(new Error('Nombre repetido')).mockResolvedValueOnce({});
    const onHecho = vi.fn();
    render(<ProductoForm isOpen onClose={vi.fn()} producto={PROD} onHecho={onHecho} />);
    expect(screen.getByDisplayValue('Guantes')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox'));
    await user.click(boton('Guardar'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nombre repetido');
    expect(onHecho).not.toHaveBeenCalled();
    await user.click(boton('Guardar'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.guardarProducto).toHaveBeenLastCalledWith(5, expect.objectContaining({ activo: false }));
  });
});

describe('EntradaForm', () => {
  it('valida cantidad y caducidad; «No caduca» deja pasar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.movimiento.mockResolvedValue({ ok: true });
    render(<EntradaForm isOpen onClose={vi.fn()} producto={PROD} onHecho={onHecho} />);

    await user.click(boton('Apuntar entrada'));
    expect(await screen.findByText('Pon cuántas unidades entran')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '10');
    await user.click(boton('Apuntar entrada'));
    expect(await screen.findByText(/Pon la caducidad/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Caducidad/), { target: { value: '2027-01-01' } });
    await user.type(screen.getByLabelText('Notas'), 'Albarán 1');
    await user.click(boton('Apuntar entrada'));
    await waitFor(() => expect(onHecho).toHaveBeenCalledTimes(1));
    expect(almacenService.movimiento).toHaveBeenLastCalledWith({
      tipo: 'entrada', producto_id: 5, caducidad: '2027-01-01', cantidad: 10, notas: 'Albarán 1',
    });

    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByLabelText(/Caducidad/)).toBeDisabled();
    await user.click(boton('Apuntar entrada'));
    await waitFor(() => expect(almacenService.movimiento).toHaveBeenLastCalledWith(expect.objectContaining({ caducidad: '' })));
  });

  it('si lo que hay no caduca, «No caduca» viene marcado', lento, async () => {
    render(<EntradaForm isOpen onClose={vi.fn()} producto={{ ...PROD, lotes_con_stock: 1, proxima_caducidad: null }} onHecho={vi.fn()} />);
    expect(screen.getByRole('checkbox')).toBeChecked();
  });
});

describe('SalidaForm', () => {
  const LOTES = [
    { id: 1, caducidad: '2027-01-01', stock: 5 },
    { id: 2, caducidad: null, stock: 3 },
    { id: 3, caducidad: '2026-01-01', stock: 0 },
  ];
  const AMB = [{ id: 7, alias: 'UVI-1', matricula: '1111AAA' }, { id: 8, alias: null, matricula: '2222BBB' }];
  const abrir = (extra = {}) => {
    const onHecho = vi.fn();
    render(<SalidaForm isOpen onClose={vi.fn()} producto={PROD} lotes={LOTES} ambulancias={AMB}
      hoy="2026-12-06" onHecho={onHecho} {...extra} />);
    return onHecho;
  };

  it('sin existencias lo dice y no ofrece guardar', () => {
    render(<SalidaForm isOpen onClose={vi.fn()} producto={PROD} lotes={[]} onHecho={vi.fn()} />);
    expect(screen.getByText(/no queda nada en el almacén/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apuntar salida' })).not.toBeInTheDocument();
  });

  it('valida cantidad, stock, ambulancia y destino', lento, async () => {
    const user = userEvent.setup({ delay: null });
    abrir();
    expect(screen.queryByText(/2026-01-01|01\/01\/2026/)).not.toBeInTheDocument();
    await user.click(boton('Apuntar salida'));
    expect(await screen.findByText('Pon cuántas unidades salen')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Cantidad/), '9');
    await user.click(boton('Apuntar salida'));
    expect(await screen.findByText('De ese lote solo quedan 5')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Cantidad/));
    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.click(boton('Apuntar salida'));
    expect(await screen.findByText('Elige la ambulancia')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'A otro sitio' }));
    await user.click(boton('Apuntar salida'));
    expect(await screen.findByText('Di adónde va')).toBeInTheDocument();
  });

  it('sale a una ambulancia, a otro sitio y por descarte, eligiendo lote', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.movimiento.mockResolvedValue({});
    const onHecho = abrir();

    await user.type(screen.getByLabelText(/Cantidad/), '2');
    await user.selectOptions(screen.getByLabelText(/Ambulancia/), '7');
    await user.type(screen.getByLabelText('Notas'), 'urgente');
    await user.click(boton('Apuntar salida'));
    await waitFor(() => expect(onHecho).toHaveBeenCalledTimes(1));
    expect(almacenService.movimiento).toHaveBeenLastCalledWith({
      tipo: 'salida_ambulancia', lote_id: 1, cantidad: 2, notas: 'urgente', vehicle_id: 7,
    });

    await user.selectOptions(screen.getByLabelText('Lote'), '2');
    await user.click(screen.getByRole('radio', { name: 'A otro sitio' }));
    await user.type(screen.getByLabelText(/Destino/), 'Botiquín');
    await user.click(boton('Apuntar salida'));
    await waitFor(() => expect(almacenService.movimiento).toHaveBeenLastCalledWith(
      expect.objectContaining({ tipo: 'salida_otros', lote_id: 2, destino: 'Botiquín' })));

    await user.click(screen.getByRole('radio', { name: /Descarte/ }));
    await user.click(boton('Apuntar salida'));
    await waitFor(() => expect(almacenService.movimiento).toHaveBeenLastCalledWith(
      expect.objectContaining({ tipo: 'descarte', lote_id: 2 })));
  });

  it('con el lote inicial elegido de entrada y el error del servidor dentro del popup', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.movimiento.mockRejectedValue(new Error('De ese lote solo quedan 2'));
    abrir({ loteInicial: 2 });
    expect(screen.getByLabelText('Lote')).toHaveValue('2');
    await user.type(screen.getByLabelText(/Cantidad/), '1');
    await user.selectOptions(screen.getByLabelText(/Ambulancia/), '8');
    await user.click(boton('Apuntar salida'));
    expect(await screen.findByRole('alert')).toHaveTextContent('De ese lote solo quedan 2');
  });
});

describe('RecuentoForm', () => {
  const LOTE = { id: 4, caducidad: '2027-03-01', stock: 6 };
  it('valida, enseña la diferencia y manda el recuento', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.recuento.mockResolvedValue({});
    render(<RecuentoForm isOpen onClose={vi.fn()} producto={PROD} lote={LOTE} onHecho={onHecho} />);

    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/Pon cuántas hay de verdad/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Contadas/), '8');
    expect(screen.getByText('+2')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Contadas/));
    await user.type(screen.getByLabelText(/Contadas/), '4');
    expect(screen.getByText('-2')).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/Contadas/));
    await user.type(screen.getByLabelText(/Contadas/), '6');
    expect(screen.getByText(/Cuadra: no se apuntará nada/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Notas'), 'a ojo');
    await user.click(boton('Apuntar recuento'));
    await waitFor(() => expect(almacenService.recuento).toHaveBeenCalledWith(4, 6, 'a ojo'));
    expect(onHecho).toHaveBeenCalled();
  });

  it('un lote sin caducidad lo dice', () => {
    render(<RecuentoForm isOpen onClose={vi.fn()} producto={PROD} lote={{ id: 5, caducidad: null, stock: 1 }} onHecho={vi.fn()} />);
    expect(screen.getByText(/no caduca/)).toBeInTheDocument();
  });
});

describe('RecuentoProductoForm', () => {
  const PRODUCTO = {
    ...PROD,
    lotes: [
      { id: 1, caducidad: '2027-01-01', stock: 5 },
      { id: 2, caducidad: null, stock: -1 },
      { id: 3, caducidad: '2026-06-01', stock: 0 },
    ],
  };
  const abrir = () => {
    const onHecho = vi.fn();
    render(<RecuentoProductoForm isOpen onClose={vi.fn()} producto={PRODUCTO} onHecho={onHecho} />);
    return onHecho;
  };
  const lote = (re) => screen.getByLabelText(re);

  it('sin contar nada avisa; cuenta lotes con su diferencia y manda el recuento', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.recuentoProducto.mockResolvedValue({});
    const onHecho = abrir();
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText('Pon lo contado de al menos un lote')).toBeInTheDocument();

    await user.type(lote(/Contadas del lote No caduca/), '0');
    expect(screen.getByText('+1')).toBeInTheDocument();
    await user.type(lote(/Contadas del lote 01\/01\/2027|Contadas del lote .*2027/), '5');
    expect(screen.getByText('cuadra')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Notas'), 'tras inventario');
    await user.click(boton('Apuntar recuento'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.recuentoProducto).toHaveBeenCalledWith(5, {
      lotes: [{ lote_id: 1, stock_real: 5 }, { lote_id: 2, stock_real: 0 }], nuevos: [], notas: 'tras inventario',
    });
  });

  it('un número mal escrito avisa con el nombre del lote', lento, async () => {
    const user = userEvent.setup({ delay: null });
    abrir();
    await user.type(lote(/Contadas del lote No caduca/), 'x');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/Lo contado del lote sin caducidad tiene que ser un número/)).toBeInTheDocument();
  });

  it('los lotes vacíos se muestran y ocultan; una fila nueva se rellena, valida y quita', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = abrir();
    expect(screen.queryByLabelText(/Contadas del lote 01\/06\/2026/)).not.toBeInTheDocument();
    await user.click(boton('Ver también los vacíos (1)'));
    expect(screen.getByLabelText(/Contadas del lote 01\/06\/2026/)).toBeInTheDocument();
    await user.click(boton('Ocultar los vacíos'));
    expect(screen.queryByLabelText(/Contadas del lote 01\/06\/2026/)).not.toBeInTheDocument();

    await user.click(boton('+ Otra caducidad que no está en la lista'));
    // fila sin rellenar: se ignora
    await user.type(lote(/Contadas del lote No caduca/), '3');
    // con cantidad pero sin caducidad
    await user.type(screen.getByLabelText('Contadas de la fila nueva'), '4');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/Pon la caducidad de la fila nueva/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Caducidad de la fila nueva'), { target: { value: '2028-02-02' } });
    await user.click(boton('Apuntar recuento'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.recuentoProducto.mock.calls[0][1].nuevos).toEqual([{ caducidad: '2028-02-02', stock_real: 4 }]);
  });

  it('las filas nuevas repetidas, o que chocan con un lote, se rechazan; un lote vacío se reutiliza', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = abrir();
    await user.click(boton('+ Otra caducidad que no está en la lista'));
    await user.click(boton('+ Otra caducidad que no está en la lista'));
    const fechas = () => screen.getAllByLabelText('Caducidad de la fila nueva');
    const cants = () => screen.getAllByLabelText('Contadas de la fila nueva');
    fireEvent.change(fechas()[0], { target: { value: '2028-02-02' } });
    fireEvent.change(fechas()[1], { target: { value: '2028-02-02' } });
    await user.type(cants()[0], '1');
    await user.type(cants()[1], '2');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText('Hay dos filas nuevas con la misma caducidad')).toBeInTheDocument();

    // una fila a 0 unidades
    await user.clear(cants()[1]);
    await user.type(cants()[1], '0');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/tiene que tener 1 unidad o más/)).toBeInTheDocument();

    // choca con un lote que ya tiene stock
    fireEvent.change(fechas()[0], { target: { value: '2027-01-01' } });
    fireEvent.change(fechas()[1], { target: { value: '2027-01-01' } });
    await user.clear(cants()[1]);
    await user.type(cants()[1], '1');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/Ya hay un lote que caduca el/)).toBeInTheDocument();

    // la sin caducidad también choca (stock -1 != 0)
    await user.click(screen.getAllByRole('checkbox')[0]);
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByText(/Ya hay un lote sin caducidad/)).toBeInTheDocument();

    // un lote vacío (2026-06-01) se reutiliza: se cuenta en él, no se crea otro
    await user.click(screen.getAllByRole('checkbox')[0]);
    fireEvent.change(fechas()[0], { target: { value: '2026-06-01' } });
    await user.click(screen.getAllByRole('button', { name: 'Quitar' })[1]);
    await user.click(boton('Apuntar recuento'));
    await waitFor(() => expect(onHecho).toHaveBeenCalled());
    expect(almacenService.recuentoProducto.mock.calls[0][1]).toMatchObject({
      lotes: [{ lote_id: 3, stock_real: 1 }], nuevos: [],
    });
  });

  it('una fila nueva «No caduca» se manda sin caducidad; el error del servidor se queda', lento, async () => {
    const user = userEvent.setup({ delay: null });
    almacenService.recuentoProducto.mockRejectedValue(new Error('No se pudo'));
    render(<RecuentoProductoForm isOpen onClose={vi.fn()} producto={{ ...PROD, lotes: [] }} onHecho={vi.fn()} />);
    await user.click(boton('+ Otra caducidad que no está en la lista'));
    await user.click(screen.getByRole('checkbox'));
    await user.type(screen.getByLabelText('Contadas de la fila nueva'), '2');
    await user.click(boton('Apuntar recuento'));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo');
    expect(almacenService.recuentoProducto.mock.calls[0][1].nuevos).toEqual([{ caducidad: '', stock_real: 2 }]);
  });
});

describe('CaducidadForm', () => {
  it('corrige la caducidad y valida que haya fecha o «No caduca»', lento, async () => {
    const user = userEvent.setup({ delay: null });
    const onHecho = vi.fn();
    almacenService.corregirCaducidad.mockResolvedValue({});
    render(<CaducidadForm isOpen onClose={vi.fn()} producto={PROD} lote={{ id: 4, caducidad: '2027-03-01', stock: 6 }} onHecho={onHecho} />);

    fireEvent.change(screen.getByLabelText('Caducidad'), { target: { value: '' } });
    await user.click(boton('Guardar'));
    expect(await screen.findByText(/Pon la caducidad/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Caducidad'), { target: { value: '2027-04-01' } });
    await user.click(boton('Guardar'));
    await waitFor(() => expect(almacenService.corregirCaducidad).toHaveBeenCalledWith(4, '2027-04-01'));

    await user.click(screen.getByRole('checkbox'));
    await user.click(boton('Guardar'));
    await waitFor(() => expect(almacenService.corregirCaducidad).toHaveBeenLastCalledWith(4, ''));
    expect(onHecho).toHaveBeenCalledTimes(2);
  });

  it('un lote sin caducidad arranca con «No caduca»', () => {
    render(<CaducidadForm isOpen onClose={vi.fn()} producto={PROD} lote={{ id: 5, caducidad: null, stock: 1 }} onHecho={vi.fn()} />);
    expect(screen.getByRole('checkbox')).toBeChecked();
  });
});
