import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/reposicion.service.js', () => ({
  reposicionService: {
    list: vi.fn(), pendientes: vi.fn(), marcarRepuesto: vi.fn(), deshacer: vi.fn(),
    faltas: vi.fn(), marcarFaltaRepuesta: vi.fn(), deshacerFalta: vi.fn(),
    descartar: vi.fn(), descartarFalta: vi.fn(),
    botiquines: vi.fn(), marcarBotiquinRepuesto: vi.fn(), descartarBotiquin: vi.fn(), deshacerBotiquin: vi.fn(),
  },
  EVENTO_REPOSICION: 'reposicion:pendientes',
}));

const auth = vi.hoisted(() => ({ gestionaBotiquines: true }));
vi.mock('../../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ hasPermission: () => auth.gestionaBotiquines }),
}));

import { reposicionService }    from '../../../services/reposicion.service.js';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import Reposicion               from '../../../pages/reposicion/Reposicion.jsx';

const PENDIENTES = [
  { id: 501, material_usado: '1 × Paracetamol 1g (Pastillas)', productos: [], finalizado_at: '2026-11-19T17:41:01Z',
    cerrado_por: 'Ana Pérez', equipo: [{ nombre: 'Ana Pérez', rol: 'responsable' }, { nombre: 'Luis Gil', rol: 'personal' }],
    vehiculo: { id: 3, matricula: '1234ABC', alias: 'UVI 5' }, solo_personal: false,
    trabajo: { id: 12, identificador: 'TRB-2026-0012', nombre: 'Partido' }, repuesto_at: null, repuesto_por: null },
  { id: 502, material_usado: 'Funda camilla desechable', productos: [], finalizado_at: '2026-11-28T13:16:47Z',
    cerrado_por: 'Luis Gil', equipo: [],
    vehiculo: { id: 7, matricula: '5678DEF', alias: null }, solo_personal: false,
    trabajo: null, repuesto_at: null, repuesto_por: null },
];

const FALTAS = [
  { id: 77, asignacion_id: 601, momento: 'fin', faltan: 2, nota: 'Se rompió el tensiómetro', created_at: '2026-12-05T10:00:00Z',
    revisado_por: 'Ana Pérez', vehiculo: { id: 9, matricula: '9999ZZZ', alias: 'UVI 9' },
    trabajo: { id: 40, identificador: 'TRB-2026-0040', nombre: 'Concierto' },
    faltaban: ['Pulsi', 'DESA'], repuesto_at: null, repuesto_por: null },
  { id: 78, asignacion_id: 602, momento: 'inicio', faltan: 1, nota: null, created_at: '2026-12-04T10:00:00Z',
    revisado_por: null, vehiculo: { id: 3, matricula: '1234ABC', alias: 'UVI 5' },
    trabajo: null, faltaban: ['Fonendo'], repuesto_at: null, repuesto_por: null },
];

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

function montar(url = '/reposicion') {
  return render(
    <NotificationProvider>
      <MemoryRouter initialEntries={[url]}><Reposicion /></MemoryRouter>
      <Avisos />
    </NotificationProvider>
  );
}

describe('Reposicion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reposicionService.list.mockImplementation(async (estado) => (estado === 'repuesto' ? [] : PENDIENTES));
    reposicionService.faltas.mockResolvedValue([]);
    reposicionService.botiquines.mockResolvedValue([]);
    auth.gestionaBotiquines = true;
  });

  it('cada pendiente enseña la ambulancia, lo que escribió el equipo y el trabajo', async () => {
    montar();
    const tarjetas = await screen.findAllByRole('listitem');
    expect(tarjetas).toHaveLength(2);
    const primera = within(tarjetas[0]);
    expect(primera.getByTestId('ambulancia')).toHaveTextContent('UVI 5');
    expect(primera.getByText('1234ABC')).toBeInTheDocument();
    expect(primera.getByText('1 × Paracetamol 1g (Pastillas)')).toBeInTheDocument();
    expect(primera.getByRole('link', { name: /TRB-2026-0012/ })).toHaveAttribute('href', '/trabajos/12?ver=501');
    expect(primera.getByText('Ana Pérez, Luis Gil')).toBeInTheDocument();
    // Sin alias, la matrícula es el nombre; sin trabajo, se dice
    const segunda = within(tarjetas[1]);
    expect(segunda.getByTestId('ambulancia')).toHaveTextContent('5678DEF');
    expect(segunda.getByText('Asignación suelta, sin trabajo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pendientes (2)' })).toBeInTheDocument();
  });

  it('«Repuesto» lo quita de la lista y lo dice', async () => {
    reposicionService.marcarRepuesto.mockResolvedValue({ id: 501, repuesto: true, pendientes: 1 });
    montar();
    const tarjetas = await screen.findAllByRole('listitem');
    fireEvent.click(within(tarjetas[0]).getByRole('button', { name: 'Repuesto' }));

    expect(await screen.findByText('UVI 5: material repuesto')).toBeInTheDocument();
    expect(reposicionService.marcarRepuesto).toHaveBeenCalledWith(501);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  });

  it('filtra por ambulancia', async () => {
    montar();
    await screen.findAllByRole('listitem');
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtrar por ambulancia' })).getByRole('button', { name: /5678DEF/ }));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByTestId('ambulancia')).toHaveTextContent('5678DEF');
  });

  it('en «Repuestos» se ve quién lo marcó y se puede deshacer', async () => {
    reposicionService.list.mockImplementation(async (estado) => (estado === 'repuesto' ? [
      { ...PENDIENTES[0], repuesto_at: '2026-11-30T09:00:00Z', repuesto_por: 'Marta Ruiz' },
      { ...PENDIENTES[1], repuesto_at: '2026-11-30T09:00:00Z', repuesto_por: null },
    ] : PENDIENTES));
    reposicionService.deshacer.mockResolvedValue({ id: 501, repuesto: false, pendientes: 3 });
    montar('/reposicion?apartado=repuesto');

    expect(await screen.findByText(/Repuesto por Marta Ruiz/)).toBeInTheDocument();
    expect(screen.getByText('Anterior a esta pantalla: se dio por repuesto')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Repuesto' })).not.toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Deshacer' })[0]);
    expect(await screen.findByText('Vuelve a estar pendiente')).toBeInTheDocument();
    expect(reposicionService.deshacer).toHaveBeenCalledWith(501);
  });

  it('pinta el bloque «Falta en la revisión» con ambulancia, lo que faltaba y el enlace al trabajo', async () => {
    reposicionService.faltas.mockResolvedValue(FALTAS);
    montar();
    expect(await screen.findByRole('heading', { name: 'Falta en la revisión' })).toBeInTheDocument();
    const lista = screen.getByRole('list', { name: 'Faltas pendientes de reponer' });
    const tarjetas = within(lista).getAllByRole('listitem');
    expect(tarjetas).toHaveLength(2);
    const primera = within(tarjetas[0]);
    expect(primera.getByTestId('ambulancia-falta')).toHaveTextContent('UVI 9');
    expect(primera.getByText('Al finalizar')).toBeInTheDocument();
    expect(primera.getByText('Pulsi, DESA')).toBeInTheDocument();
    expect(primera.getByText('«Se rompió el tensiómetro»')).toBeInTheDocument();
    expect(primera.getByRole('link', { name: /TRB-2026-0040/ })).toHaveAttribute('href', '/trabajos/40?ver=601');
    expect(primera.getByText('Ana Pérez')).toBeInTheDocument();
    // Sin trabajo, enlace a la asignación
    expect(within(tarjetas[1]).getByRole('link', { name: /sin trabajo/ })).toHaveAttribute('href', '/asignaciones/602');
    // La pestaña cuenta gasto + faltas
    expect(screen.getByRole('button', { name: 'Pendientes (4)' })).toBeInTheDocument();
  });

  it('«Repuesto» en una falta llama al servicio con el id de la revisión y quita la tarjeta', async () => {
    reposicionService.faltas.mockResolvedValue(FALTAS);
    reposicionService.marcarFaltaRepuesta.mockResolvedValue({ id: 77, repuesto: true, pendientes: 3 });
    montar();
    const lista = await screen.findByRole('list', { name: 'Faltas pendientes de reponer' });
    fireEvent.click(within(within(lista).getAllByRole('listitem')[0]).getByRole('button', { name: 'Repuesto' }));

    expect(await screen.findByText('UVI 9: material repuesto')).toBeInTheDocument();
    expect(reposicionService.marcarFaltaRepuesta).toHaveBeenCalledWith(77);
    expect(reposicionService.marcarRepuesto).not.toHaveBeenCalled();
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Faltas pendientes de reponer' })).getAllByRole('listitem')).toHaveLength(1));
    // El gasto no se toca
    expect(within(screen.getByRole('list', { name: 'Pendientes de reponer' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('en «Repuestos» las faltas dicen quién y cuándo y se pueden deshacer', async () => {
    reposicionService.faltas.mockImplementation(async (estado) => (estado === 'repuesto'
      ? [{ ...FALTAS[0], repuesto_at: '2026-12-06T09:00:00Z', repuesto_por: 'Marta Ruiz' }] : []));
    reposicionService.deshacerFalta.mockResolvedValue({ id: 77, repuesto: false, pendientes: 1 });
    montar('/reposicion?apartado=repuesto');

    expect(await screen.findByText(/Repuesto por Marta Ruiz/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(await screen.findByText('Vuelve a estar pendiente')).toBeInTheDocument();
    expect(reposicionService.deshacerFalta).toHaveBeenCalledWith(77);
  });

  it('el filtro por ambulancia vale también para las faltas', async () => {
    reposicionService.faltas.mockResolvedValue(FALTAS);
    montar();
    await screen.findByRole('list', { name: 'Faltas pendientes de reponer' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Filtrar por ambulancia' })).getByRole('button', { name: /UVI 9/ }));
    expect(within(screen.getByRole('list', { name: 'Faltas pendientes de reponer' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('list', { name: 'Pendientes de reponer' })).not.toBeInTheDocument();
  });

  it('sin faltas pero con gasto: «No falta nada en las revisiones»', async () => {
    montar();
    expect(await screen.findByText('No falta nada en las revisiones')).toBeInTheDocument();
  });

  it('si fallan las faltas, el gasto se ve y hay «Reintentar»', async () => {
    reposicionService.faltas.mockRejectedValueOnce(new Error('x')).mockResolvedValue(FALTAS);
    montar();
    expect(await screen.findByText('No se pudieron cargar las faltas de la revisión', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2); // el gasto sigue ahí
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('list', { name: 'Faltas pendientes de reponer' })).toBeInTheDocument();
  });

  it('«Descartar» en el gasto llama a descartar y quita la tarjeta', async () => {
    reposicionService.descartar.mockResolvedValue({ id: 501, repuesto: true, descartado: true, pendientes: 1 });
    montar();
    const tarjetas = await screen.findAllByRole('listitem');
    fireEvent.click(within(tarjetas[0]).getByRole('button', { name: 'Descartar' }));
    expect(await screen.findByText('UVI 5: aviso descartado')).toBeInTheDocument();
    expect(reposicionService.descartar).toHaveBeenCalledWith(501);
    expect(reposicionService.marcarRepuesto).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
  });

  it('en «Repuestos» lo descartado dice «Descartado por»', async () => {
    reposicionService.list.mockImplementation(async (estado) => (estado === 'repuesto'
      ? [{ ...PENDIENTES[0], repuesto_at: '2026-11-30T09:00:00Z', repuesto_por: 'Marta Ruiz', descartado: true }] : []));
    reposicionService.faltas.mockImplementation(async (estado) => (estado === 'repuesto'
      ? [{ ...FALTAS[0], repuesto_at: '2026-12-06T09:00:00Z', repuesto_por: 'Luis Gil', descartado: true }] : []));
    montar('/reposicion?apartado=repuesto');
    expect(await screen.findByText(/Descartado por Marta Ruiz/)).toBeInTheDocument();
    expect(screen.getByText(/Descartado por Luis Gil/)).toBeInTheDocument();
  });

  describe('faltas iguales al iniciar y al finalizar', () => {
    const INICIO = { ...FALTAS[0], id: 80, momento: 'inicio', nota: 'Sin pulsi desde ayer', created_at: '2026-12-05T08:00:00Z',
      faltaban: ['DESA', 'Pulsi'] };
    const FIN = { ...FALTAS[0], id: 81, momento: 'fin', nota: null, created_at: '2026-12-05T20:00:00Z', revisado_por: 'Luis Gil' };

    it('salen en una sola tarjeta con las dos revisiones', async () => {
      reposicionService.faltas.mockResolvedValue([FIN, INICIO, FALTAS[1]]);
      montar();
      const lista = await screen.findByRole('list', { name: 'Faltas pendientes de reponer' });
      const tarjetas = within(lista).getAllByRole('listitem');
      expect(tarjetas).toHaveLength(2);
      const junta = within(tarjetas[0]);
      expect(junta.getByText('Al iniciar y al finalizar')).toBeInTheDocument();
      expect(junta.getByText('«Sin pulsi desde ayer»')).toBeInTheDocument();
      expect(junta.getByTestId('falta-repetida')).toHaveTextContent(/seguía faltando lo mismo.*revisó Luis Gil/);
      // La pestaña cuenta avisos, no revisiones: 2 de gasto + 2 de faltas
      expect(screen.getByRole('button', { name: 'Pendientes (4)' })).toBeInTheDocument();
    });

    it('«Repuesto» y «Descartar» valen para las dos revisiones', async () => {
      reposicionService.faltas.mockResolvedValue([FIN, INICIO]);
      reposicionService.descartarFalta.mockResolvedValue({ pendientes: 2 });
      montar();
      const lista = await screen.findByRole('list', { name: 'Faltas pendientes de reponer' });
      fireEvent.click(within(lista).getByRole('button', { name: 'Descartar' }));
      expect(await screen.findByText('UVI 9: aviso descartado')).toBeInTheDocument();
      expect(reposicionService.descartarFalta.mock.calls).toEqual([[80], [81]]);
      expect(await screen.findByText('No falta nada en las revisiones')).toBeInTheDocument();
    });

    it('si la segunda falla, la primera sale igual de la lista', async () => {
      reposicionService.faltas.mockResolvedValue([FIN, INICIO]);
      reposicionService.marcarFaltaRepuesta.mockResolvedValueOnce({ pendientes: 3 }).mockRejectedValueOnce(new Error('x'));
      montar();
      const lista = await screen.findByRole('list', { name: 'Faltas pendientes de reponer' });
      fireEvent.click(within(lista).getByRole('button', { name: 'Repuesto' }));
      expect(await screen.findByText('No se pudo guardar')).toBeInTheDocument();
      await waitFor(() => expect(within(screen.getByRole('list', { name: 'Faltas pendientes de reponer' })).getAllByRole('listitem')).toHaveLength(1));
      expect(screen.queryByText('Al iniciar y al finalizar')).not.toBeInTheDocument();
    });
  });

  it('sin pendientes lo dice', async () => {
    reposicionService.list.mockResolvedValue([]);
    montar();
    expect(await screen.findByText('No hay material pendiente de reponer')).toBeInTheDocument();
  });

  describe('botiquines (v68)', () => {
    const BOT = {
      id: 31, botiquin: { id: 5, nombre: 'Kickboxing' }, asignacion_id: 700, finalizado_at: '2026-12-10T20:00:00Z',
      trabajo: { id: 50, identificador: 'TRB-2026-0050', nombre: 'Velada' },
      vehiculo: { id: 3, matricula: '1234ABC', alias: 'UVI 5' }, solo_personal: false,
      cerrado_por: 'Ana Pérez', textos: ['Una venda más'],
      lineas: [{ lote_id: 9, nombre: 'Gasas', cantidad: 3, caducidad: '2028-05-31' }, { lote_id: 10, nombre: 'Venda', cantidad: 1, caducidad: null }],
      repuesto_at: null, repuesto_por: null, descartado: false,
    };

    it('lo gastado de un botiquín sale aparte, con su nombre, líneas y enlace al trabajo', async () => {
      reposicionService.botiquines.mockResolvedValue([BOT]);
      montar();
      const nombre = await screen.findByTestId('botiquin');
      expect(nombre).toHaveTextContent('Kickboxing');
      const tarjeta = nombre.closest('li');
      expect(within(tarjeta).getByText('3 × Gasas · cad. 05/2028')).toBeInTheDocument();
      expect(within(tarjeta).getByText('1 × Venda · sin fecha')).toBeInTheDocument();
      expect(within(tarjeta).getByText('Una venda más')).toBeInTheDocument();
      expect(within(tarjeta).getByRole('link', { name: /TRB-2026-0050/ })).toHaveAttribute('href', '/trabajos/50?ver=700');
      expect(within(tarjeta).getByRole('link', { name: /Reponer desde el almacén/ })).toHaveAttribute('href', '/botiquines/5');
    });

    it('sin permiso de botiquines no hay enlace a reponer', async () => {
      auth.gestionaBotiquines = false;
      reposicionService.botiquines.mockResolvedValue([BOT]);
      montar();
      await screen.findByTestId('botiquin');
      expect(screen.queryByRole('link', { name: /Reponer desde el almacén/ })).not.toBeInTheDocument();
    });

    it('«Repuesto» marca el botiquín y lo saca de la lista', async () => {
      reposicionService.botiquines.mockResolvedValue([BOT]);
      reposicionService.marcarBotiquinRepuesto.mockResolvedValue({ pendientes: 0 });
      montar();
      const tarjeta = (await screen.findByTestId('botiquin')).closest('li');
      fireEvent.click(within(tarjeta).getByRole('button', { name: 'Repuesto' }));
      await waitFor(() => expect(reposicionService.marcarBotiquinRepuesto).toHaveBeenCalledWith(31));
      await waitFor(() => expect(screen.queryByTestId('botiquin')).not.toBeInTheDocument());
    });

    it('«Descartar» llama al descarte del botiquín', async () => {
      reposicionService.botiquines.mockResolvedValue([BOT]);
      reposicionService.descartarBotiquin.mockResolvedValue({ pendientes: 0 });
      montar();
      const tarjeta = (await screen.findByTestId('botiquin')).closest('li');
      fireEvent.click(within(tarjeta).getByRole('button', { name: 'Descartar' }));
      await waitFor(() => expect(reposicionService.descartarBotiquin).toHaveBeenCalledWith(31));
    });

    it('en «Repuestos» se puede deshacer', async () => {
      reposicionService.botiquines.mockResolvedValue([{ ...BOT, repuesto_at: '2026-12-11T10:00:00Z', repuesto_por: 'Luis Gil' }]);
      reposicionService.deshacerBotiquin.mockResolvedValue({ pendientes: 1 });
      montar('/reposicion?apartado=repuesto');
      const tarjeta = (await screen.findByTestId('botiquin')).closest('li');
      expect(within(tarjeta).getByText(/Repuesto por Luis Gil/)).toBeInTheDocument();
      fireEvent.click(within(tarjeta).getByRole('button', { name: 'Deshacer' }));
      await waitFor(() => expect(reposicionService.deshacerBotiquin).toHaveBeenCalledWith(31));
    });

    it('si falla solo el gasto de los botiquines, lo dice y deja el resto', async () => {
      reposicionService.botiquines.mockRejectedValue(new Error('x'));
      montar();
      expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
      expect(screen.getAllByText('No se pudo cargar el gasto de los botiquines').length).toBeGreaterThan(0);
      expect(screen.getAllByRole('listitem').length).toBe(2);
    });
  });
});
