import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: {
    getHistory: vi.fn(), get: vi.fn(), update: vi.fn(),
    listIncidencias: vi.fn(), listRevisiones: vi.fn(),
    createRevision: vi.fn(), updateRevision: vi.fn(), deleteRevision: vi.fn(),
  },
}));
vi.mock('../../../services/users.service.js', () => ({ usersService: { list: vi.fn() } }));
vi.mock('../../../services/auth.service.js', () => ({
  authService: { login: vi.fn(), logout: vi.fn(), me: vi.fn() },
}));
vi.mock('../../../services/features.service.js', () => ({
  featuresService: { getActive: vi.fn() },
}));
vi.mock('../../../services/facturas.service.js', () => ({
  facturasService: { list: vi.fn(), descargar: vi.fn() },
}));
// El popup de subida tiene su propio test: aquí solo importa cómo lo abre la ficha
vi.mock('../../../components/facturas/SubirFactura.jsx', () => ({
  default: ({ revisionInicial, proveedores, onClose, onSubida }) => (
    <div>
      <p>popup factura · {revisionInicial === null ? 'suelta' : `revisión ${revisionInicial.id}`}</p>
      <p>proveedores: {proveedores.join('|')}</p>
      <button onClick={onClose}>cerrar popup</button>
      <button onClick={onSubida}>subida hecha</button>
    </div>
  ),
}));

import { vehiclesService } from '../../../services/vehicles.service.js';
import { usersService } from '../../../services/users.service.js';
import { facturasService } from '../../../services/facturas.service.js';
import { featuresService } from '../../../services/features.service.js';
import { iniciarSesion, ADMIN } from '../../helpers/sesion.js';
import { VEHICULO, montarFicha } from '../../helpers/fichaVehiculo.jsx';

const lento = { timeout: 30000 };

const dias = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const REV = {
  id: 9, tipo: 'mantenimiento', fecha_revision: '2026-09-12', fecha_proxima: dias(10),
  resultado: 'realizado', km: 100000, km_proximo: 115000, coste: 120,
  realizado_por: 'Taller Pepe', descripcion: 'Cambio de aceite',
  creado_por_nombre: 'Admin', created_at: '2026-09-12T10:00:00Z',
};
const REV_VENCIDA = {
  id: 10, tipo: 'itv', fecha_revision: '2025-01-01', fecha_proxima: dias(-5),
  resultado: 'aprobado', creado_por_nombre: 'Admin', created_at: '2025-01-01T10:00:00Z',
};
const REV_LEJOS = {
  id: 11, tipo: 'its', fecha_revision: '2026-01-01', fecha_proxima: dias(200),
  resultado: 'condicionado', creado_por_nombre: 'Admin', created_at: '2026-01-01T10:00:00Z',
};
const FACTURA_SUELTA = {
  id: 40, proveedor: 'Otro Taller', numero: 'OT-1', importe: 50, revision_id: null,
  nombre_fichero: 'ot1.pdf', tamano: 2048,
};

async function abrir(revisiones, { facturas = [], ruta = '/vehiculos/7?tab=revisiones' } = {}) {
  vehiclesService.listRevisiones.mockResolvedValue(revisiones);
  facturasService.list.mockResolvedValue(facturas);
  montarFicha([ruta]);
  await screen.findByRole('heading', { name: 'Ambulancia 3' });
  await waitFor(() => expect(vehiclesService.listRevisiones).toHaveBeenCalled());
}

describe('VehicleHistory · pestaña Revisiones', () => {
  // La ficha carga el popup con `lazy()`: el primer clic en «Subir factura»
  // suspende hasta que vitest resuelve el import() dinámico, y eso va por RPC
  // al proceso principal. Aislado tarda un suspiro; con la suite entera puede
  // pasar del segundo y el popup aún no está. Precargarlo aquí deja el módulo
  // en la caché, y el import() de la ficha se resuelve en microtareas.
  beforeAll(() => import('../../../components/facturas/SubirFactura.jsx'));

  beforeEach(() => {
    vi.resetAllMocks();
    iniciarSesion(ADMIN);
    featuresService.getActive.mockResolvedValue([]);
    vehiclesService.getHistory.mockResolvedValue({ vehicle: VEHICULO, trabajos: [] });
    vehiclesService.get.mockResolvedValue(VEHICULO);
    vehiclesService.listIncidencias.mockResolvedValue([]);
    usersService.list.mockResolvedValue({ data: [] });
  });

  it('ordena las próximas por fecha y dice los días que quedan', lento, async () => {
    await abrir([REV_LEJOS, REV, REV_VENCIDA]);
    expect(await screen.findByText(/vencida hace 5 días/)).toBeInTheDocument();
    expect(screen.getByText(/en 10 días/)).toBeInTheDocument();
    expect(screen.getByText(/(vencida 5d)/)).toBeInTheDocument();
    expect(screen.getByText(/(en 10d)/)).toBeInTheDocument();
    // la de 200 días no avisa
    expect(screen.queryByText(/en 200/)).not.toBeInTheDocument();
  });

  it('un día suelto se dice en singular', lento, async () => {
    await abrir([{ ...REV, fecha_proxima: dias(1) }]);
    expect(await screen.findByText(/en 1 día\b/)).toBeInTheDocument();
  });

  it('lista vacía', lento, async () => {
    await abrir([]);
    expect(await screen.findByText('Sin revisiones registradas')).toBeInTheDocument();
  });

  it('crea una revisión de mantenimiento con todos los campos', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.createRevision.mockResolvedValue({ id: 50 });
    const container = document.body;
    await abrir([]);
    await user.click(await screen.findByRole('button', { name: '+ Nueva revisión' }));

    const selects = screen.getAllByRole('combobox');
    await user.selectOptions(selects[1], 'aprobado');
    const fechas = container.querySelectorAll('input[type="date"]');
    fireEvent.change(fechas[0], { target: { value: '2026-10-12' } });
    fireEvent.change(fechas[1], { target: { value: '2027-10-12' } });
    await user.type(screen.getByPlaceholderText('0.00'), '85.5');
    await user.type(screen.getByPlaceholderText('Taller / técnico'), 'Taller Z');
    await user.type(screen.getByPlaceholderText('Observaciones...'), 'Todo bien');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(vehiclesService.createRevision).toHaveBeenCalledTimes(1));
    expect(vehiclesService.createRevision.mock.calls[0][1]).toMatchObject({
      tipo: 'mantenimiento', resultado: 'aprobado', fecha_revision: '2026-10-12',
      fecha_proxima: '2027-10-12', coste: 85.5, realizado_por: 'Taller Z',
      descripcion: 'Todo bien', km: 120000, km_proximo: 135000,
    });
    expect(await screen.findByText('Revisión registrada')).toBeInTheDocument();
  });

  it('rechaza km no válidos y un «dentro de» no válido', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir([]);
    await user.click(await screen.findByRole('button', { name: '+ Nueva revisión' }));
    fireEvent.change(document.querySelector('input[type="date"]'), { target: { value: '2026-10-12' } });

    await user.clear(screen.getByPlaceholderText('Ej: 15.300'));
    await user.type(screen.getByPlaceholderText('Ej: 15.300'), 'abc');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Los km de la revisión no son válidos')).toBeInTheDocument();

    await user.clear(screen.getByPlaceholderText('Ej: 15.300'));
    await user.type(screen.getByPlaceholderText('Ej: 15.300'), '1000');
    const dentro = screen.getByPlaceholderText('15000');
    await user.clear(dentro);
    await user.type(dentro, 'xx');
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText(/Indica dentro de cuántos km/)).toBeInTheDocument();
    expect(vehiclesService.createRevision).not.toHaveBeenCalled();
  });

  it('una revisión que no es mantenimiento no manda km; el error del servidor se avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.createRevision.mockRejectedValue({ response: { data: { message: 'Fecha inválida' } } });
    await abrir([]);
    await user.click(await screen.findByRole('button', { name: '+ Nueva revisión' }));
    await user.selectOptions(screen.getByDisplayValue('Mantenimiento'), 'itv');
    fireEvent.change(document.querySelector('input[type="date"]'), { target: { value: '2026-10-12' } });
    await user.click(screen.getByRole('button', { name: 'Guardar' }));

    expect(await screen.findByText('Fecha inválida')).toBeInTheDocument();
    expect(vehiclesService.createRevision.mock.calls[0][1]).not.toHaveProperty('km');
    // «Cancelar» cierra el formulario
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByText('Nueva revisión', { selector: 'h4' })).not.toBeInTheDocument();
  });

  it('error sin mensaje al guardar: texto genérico', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.createRevision.mockRejectedValue(new Error('x'));
    await abrir([]);
    await user.click(await screen.findByRole('button', { name: '+ Nueva revisión' }));
    await user.selectOptions(screen.getByDisplayValue('Mantenimiento'), 'itv');
    fireEvent.change(document.querySelector('input[type="date"]'), { target: { value: '2026-10-12' } });
    await user.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByText('Error al guardar')).toBeInTheDocument();
  });

  it('edita una revisión: carga sus valores y llama a updateRevision', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.updateRevision.mockResolvedValue({});
    await abrir([REV]);
    await user.click(await screen.findByRole('button', { name: 'Editar' }));

    expect(screen.getByText('Editar revisión')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Taller Pepe')).toBeInTheDocument();
    expect(screen.getByDisplayValue('15000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actualizar' }));

    await waitFor(() => expect(vehiclesService.updateRevision).toHaveBeenCalledTimes(1));
    expect(vehiclesService.updateRevision.mock.calls[0].slice(0, 2)).toEqual(['7', 9]);
    expect(vehiclesService.updateRevision.mock.calls[0][2]).toMatchObject({ km: 100000, km_proximo: 115000 });
    expect(await screen.findByText('Revisión actualizada')).toBeInTheDocument();
  });

  it('editar una revisión sin km deja los campos en blanco', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir([{ ...REV, km: null, km_proximo: null, coste: null, realizado_por: null, descripcion: null, fecha_proxima: null }]);
    await user.click(await screen.findByRole('button', { name: 'Editar' }));
    expect(screen.getByPlaceholderText('Ej: 15.300')).toHaveValue('');
  });

  it('borrar: confirma y avisa; con error muestra el mensaje y cierra el diálogo', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.deleteRevision.mockRejectedValue({ response: { data: { message: 'Tiene datos' } } });
    await abrir([REV]);
    await user.click(await screen.findByRole('button', { name: 'Eliminar' }));
    expect(screen.getByText('Esta acción no se puede deshacer.')).toBeInTheDocument();
    const botones = screen.getAllByRole('button', { name: 'Eliminar' });
    await user.click(botones[botones.length - 1]);
    expect(await screen.findByText('Tiene datos')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('¿Eliminar esta revisión?')).not.toBeInTheDocument());
  });

  it('borrar con error sin mensaje: genérico; y borrar con factura recarga las facturas', lento, async () => {
    const user = userEvent.setup({ delay: null });
    vehiclesService.deleteRevision.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce();
    await abrir([REV], { facturas: [{ ...FACTURA_SUELTA, id: 41, revision_id: 9 }] });
    await user.click(await screen.findByRole('button', { name: 'Eliminar' }));
    let botones = screen.getAllByRole('button', { name: 'Eliminar' });
    await user.click(botones[botones.length - 1]);
    expect(await screen.findByText('Error al eliminar')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Eliminar' }));
    botones = screen.getAllByRole('button', { name: 'Eliminar' });
    await user.click(botones[botones.length - 1]);
    await waitFor(() => expect(facturasService.list).toHaveBeenCalledTimes(2));
  });

  it('el aviso de borrado se puede cerrar con Cancelar', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir([REV]);
    await user.click(await screen.findByRole('button', { name: 'Eliminar' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByText('¿Eliminar esta revisión?')).not.toBeInTheDocument());
    expect(vehiclesService.deleteRevision).not.toHaveBeenCalled();
  });

  it('facturas: las sueltas salen aparte, con el enlace a Facturas si el menú está activo', lento, async () => {
    featuresService.getActive.mockResolvedValue(['menu_facturas']);
    await abrir([REV], { facturas: [FACTURA_SUELTA] });
    expect(await screen.findByText('Otras facturas de mantenimiento')).toBeInTheDocument();
    expect(screen.getByText('OT-1')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Ver las facturas de este vehículo/ }))
      .toHaveAttribute('href', '/facturas?apartado=mantenimiento&vehiculo=7');
  });

  it('descargar una factura: «Descargando…» y el error se avisa', lento, async () => {
    const user = userEvent.setup({ delay: null });
    let falla;
    facturasService.descargar.mockReturnValue(new Promise((_, rej) => { falla = rej; }));
    await abrir([REV], { facturas: [FACTURA_SUELTA] });
    await user.click(await screen.findByRole('button', { name: 'Descargar' }));
    expect(screen.getByRole('button', { name: 'Descargando…' })).toBeDisabled();
    falla(new Error('Sin fichero'));
    expect(await screen.findByText('Sin fichero')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descargar' })).toBeEnabled();
  });

  it('subir factura: la suelta y la de una revisión abren el popup; se cierra y se recarga', lento, async () => {
    const user = userEvent.setup({ delay: null });
    await abrir([REV], { facturas: [FACTURA_SUELTA] });
    await user.click(await screen.findByRole('button', { name: 'Subir factura' }));
    expect(await screen.findByText('popup factura · suelta')).toBeInTheDocument();
    expect(screen.getByText('proveedores: Otro Taller|Taller Pepe')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'cerrar popup' }));
    expect(screen.queryByText(/popup factura/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '+ Subir factura de esta revisión' }));
    expect(screen.getByText('popup factura · revisión 9')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'subida hecha' }));
    await waitFor(() => expect(facturasService.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/popup factura/)).not.toBeInTheDocument();
  });

  it('un error al cargar facturas o revisiones avisa', lento, async () => {
    vehiclesService.listRevisiones.mockRejectedValue(new Error('x'));
    facturasService.list.mockRejectedValue(new Error('x'));
    montarFicha(['/vehiculos/7?tab=revisiones']);
    expect(await screen.findByText('Error al cargar revisiones')).toBeInTheDocument();
    expect(await screen.findByText('Error al cargar las facturas del vehículo')).toBeInTheDocument();
  });
});
