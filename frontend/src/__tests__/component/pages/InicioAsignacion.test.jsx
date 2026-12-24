import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: {
    uploadEvidencia: vi.fn(), activar: vi.fn(), crearIncidencia: vi.fn(),
    productosRevision: vi.fn(), registrarRevisionInicio: vi.fn(), omitirFotosInicio: vi.fn(),
  },
}));

// La cámara real usa getUserMedia; aquí un botón completa de golpe los tipos pedidos
vi.mock('../../../components/camera/CameraCapture.jsx', () => ({
  default: ({ tipos, onComplete }) => (
    <button onClick={() => onComplete(tipos.map(t => ({ tipo: t.key, file: new File(['x'], `${t.key}.jpg`) })))}>
      completar cámara
    </button>
  ),
}));

import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import InicioAsignacion        from '../../../pages/asignaciones/InicioAsignacion.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';

const MECANICA = ['nivel_aceite', 'nivel_liquidos_general', 'cuentakilometros'];
const EXTERIOR = ['frontal', 'lateral_izquierdo', 'trasera', 'lateral_derecho'];

// Iniciada (botón ya pulsado), sin fotos
const INICIADA = {
  id: 9, estado: 'activa', inicio_real_at: '2026-11-27T07:00:00.000Z',
  fecha_inicio: '2026-11-27T07:00:00.000Z', fecha_fin: '2026-11-27T15:00:00.000Z',
  vehiculo_alias: 'Ambulancia 3', matricula: '1234ABC', evidencias: [],
};

function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

function montar(asignacion, { onDone = () => {} } = {}) {
  return render(
    <NotificationProvider>
      <InicioAsignacion asignacion={asignacion} onDone={onDone} onCancel={() => {}} />
      <Avisos />
    </NotificationProvider>
  );
}

const tiposSubidos = () => asignacionesService.uploadEvidencia.mock.calls.map(([, fd]) => fd.get('tipo_imagen'));

beforeEach(() => {
  asignacionesService.uploadEvidencia.mockReset();
  asignacionesService.uploadEvidencia.mockResolvedValue({});
});

describe('InicioAsignacion — fotos en dos tandas', () => {
  it('iniciada, se abre por la mecánica y «Guardar» sube solo esas tres', async () => {
    montar(INICIADA);
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();

    const guardar = screen.getByRole('button', { name: 'Guardar' });
    expect(guardar).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByTestId('pausa-carroceria');
    expect(tiposSubidos()).toEqual(MECANICA);
    expect(asignacionesService.uploadEvidencia.mock.calls.every(([, fd]) => fd.get('momento') === 'inicio')).toBe(true);
  });

  it('desde la pausa se sigue a la carrocería y el final no repite la mecánica', async () => {
    const onDone = vi.fn();
    montar(INICIADA, { onDone });

    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    fireEvent.click(await screen.findByRole('button', { name: /Fotos de la carrocería/ }));

    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar revisión' }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(tiposSubidos()).toEqual([...MECANICA, ...EXTERIOR]);
  });

  it('«Más tarde» cierra el asistente con la mecánica ya subida', async () => {
    const onDone = vi.fn();
    montar(INICIADA, { onDone });

    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Más tarde' }));

    expect(onDone).toHaveBeenCalled();
    expect(tiposSubidos()).toEqual(MECANICA);
  });

  it('con la mecánica ya en el servidor, se reabre por la carrocería y solo sube esas', async () => {
    const onDone = vi.fn();
    montar({
      ...INICIADA,
      evidencias: MECANICA.map((t, i) => ({ id: i + 1, momento: 'inicio', tipo_imagen: t, image_url: `/uploads/${t}.jpg` })),
    }, { onDone });

    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();

    // Atrás: la mecánica sale hecha y el botón solo avanza, sin subir nada
    fireEvent.click(screen.getByRole('button', { name: /Atrás/ }));
    expect(screen.getByText('3/3 fotos')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    expect(asignacionesService.uploadEvidencia).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: /Siguiente/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Finalizar revisión' }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(tiposSubidos()).toEqual(EXTERIOR);
  });

  it('si «Guardar» falla por cobertura, se queda en la mecánica y lo dice', async () => {
    asignacionesService.uploadEvidencia.mockReset();
    asignacionesService.uploadEvidencia.mockRejectedValue(Object.assign(new Error('Network Error'), { request: {}, code: 'ERR_NETWORK' }));
    montar(INICIADA);

    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByText(/falta de cobertura \(0 de 3 subidas\).*«Guardar»/);
    expect(screen.queryByTestId('pausa-carroceria')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
  });
});

// Revisión de material (v50): paso entre la mecánica y la carrocería
describe('InicioAsignacion — revisión de material', () => {
  const PRODUCTOS = [{ id: 1, nombre: 'Pulsi' }, { id: 2, nombre: 'DESA' }];
  const enServidor = (tipos) => tipos.map((t, i) => ({ id: i + 1, momento: 'inicio', tipo_imagen: t, image_url: `/uploads/${t}.jpg` }));
  // Con la mecánica ya subida: lo siguiente es la revisión
  const CON_REVISION = {
    ...INICIADA, evidencias: enServidor(MECANICA),
    revision_material: { exigida: true, exenta: false, inicio: null, fin: null, inicio_pendiente: true },
  };
  beforeEach(() => {
    asignacionesService.productosRevision.mockReset();
    asignacionesService.productosRevision.mockResolvedValue(PRODUCTOS);
    asignacionesService.registrarRevisionInicio.mockReset();
    asignacionesService.registrarRevisionInicio.mockResolvedValue({ revision_material: { inicio: { items: [], faltan: 0 } } });
  });

  it('con la mecánica subida y sin revisión, se abre por «Revisión de material»', async () => {
    montar(CON_REVISION);
    expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: 'Pulsi' })).toBeInTheDocument();
  });

  it('tras «Inicio de la asignación» va la mecánica y, al guardarla, la revisión (sin pausa)', async () => {
    asignacionesService.activar.mockResolvedValue({});
    montar({ ...CON_REVISION, evidencias: [], estado: 'programada', inicio_real_at: null,
      fecha_inicio: new Date().toISOString() });
    fireEvent.click(screen.getByRole('button', { name: /Inicio de la asignación/ }));
    // Header se redefine en cada render (se remonta): se vuelve a consultar
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument());
    expect(tiposSubidos()).toEqual(MECANICA);
    expect(screen.queryByTestId('pausa-carroceria')).not.toBeInTheDocument();
  });

  it('«Guardar» manda la revisión y, tras la pausa, la carrocería', async () => {
    montar(CON_REVISION);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'DESA' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByTestId('pausa-carroceria');
    expect(screen.getByText('Revisión mecánica y de material guardadas')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Fotos de la carrocería/ }));
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    expect(asignacionesService.registrarRevisionInicio).toHaveBeenCalledWith(9, {
      items: [{ producto_id: 1, presente: true }, { producto_id: 2, presente: true }], nota: '',
    });
  });

  it('con algo sin marcar y sin nota no guarda y avisa de la nota', async () => {
    montar(CON_REVISION);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Explica qué ha pasado/);
    expect(asignacionesService.registrarRevisionInicio).not.toHaveBeenCalled();
  });

  it('sin cobertura: avisa, lo marcado sigue y no avanza', async () => {
    asignacionesService.registrarRevisionInicio.mockRejectedValue(
      Object.assign(new Error('Network Error'), { request: {}, code: 'ERR_NETWORK' }));
    montar(CON_REVISION);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'DESA' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    await screen.findByText(/Sin conexión: no se ha guardado la revisión/);
    expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Pulsi' })).toBeChecked();
  });

  it('con las siete fotos ya subidas, guardar la revisión sigue sin la pausa', async () => {
    montar({ ...CON_REVISION, evidencias: enServidor([...MECANICA, ...EXTERIOR]) });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'DESA' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
  });

  // Quien hizo la revisión con el orden de antes (2026-12-12) y dejó las fotos
  it('con la revisión ya en el servidor y sin fotos, se abre en la mecánica y de ahí a la carrocería', async () => {
    montar({ ...CON_REVISION, evidencias: [], revision_material: { ...CON_REVISION.revision_material, inicio: { faltan: 0, items: [] }, inicio_pendiente: false } });
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cámara guiada' }));
    fireEvent.click(screen.getByRole('button', { name: 'completar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    fireEvent.click(await screen.findByRole('button', { name: /Fotos de la carrocería/ }));
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
  });

  it('sin «exigida» (solo personal, Logística nave) o exenta, no hay paso', () => {
    montar({ ...INICIADA, revision_material: { exigida: false, exenta: false, inicio: null, inicio_pendiente: false } });
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
    expect(screen.getByText(/Paso 2 de 4/)).toBeInTheDocument();
  });
});

describe('InicioAsignacion — continuar sin fotos (v77)', () => {
  const pintar = (asignacion, puedeOmitirFotos = true) => render(
    <NotificationProvider>
      <InicioAsignacion asignacion={asignacion} puedeOmitirFotos={puedeOmitirFotos}
        onDone={() => {}} onCancel={() => {}} />
      <Avisos />
    </NotificationProvider>
  );
  const abrirAviso = () => fireEvent.click(screen.getByRole('button', { name: 'Continuar sin fotos' }));
  const confirmar = () => fireEvent.click(screen.getByRole('button', { name: 'Sí, continuar sin fotos' }));

  beforeEach(() => {
    asignacionesService.omitirFotosInicio.mockReset();
    asignacionesService.omitirFotosInicio.mockResolvedValue({});
  });

  it('sin permiso no hay botón', () => {
    pintar(INICIADA, false);
    expect(screen.queryByRole('button', { name: 'Continuar sin fotos' })).not.toBeInTheDocument();
  });

  it('«Volver» en el aviso no llama a la API', () => {
    pintar(INICIADA);
    abrirAviso();
    fireEvent.click(screen.getByRole('button', { name: 'Volver' }));
    expect(asignacionesService.omitirFotosInicio).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
  });

  it('confirmar salta a incidencias, sin pausa ni fotos, y «Atrás» tampoco las pide', async () => {
    pintar(INICIADA);
    abrirAviso();
    confirmar();
    expect(await screen.findByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
    expect(asignacionesService.omitirFotosInicio).toHaveBeenCalledWith(9);
    fireEvent.click(screen.getByRole('button', { name: /Atrás/ }));
    expect(screen.getByRole('heading', { name: 'Inicio de la asignación' })).toBeInTheDocument();
  });

  it('con revisión de material, va a ella y al guardarla sigue a incidencias', async () => {
    asignacionesService.productosRevision.mockResolvedValue([{ id: 1, nombre: 'Pulsi' }]);
    asignacionesService.registrarRevisionInicio.mockResolvedValue({ revision_material: { inicio: { items: [], faltan: 0 } } });
    pintar({ ...INICIADA, revision_material: { exigida: true, exenta: false, inicio: null } });
    abrirAviso();
    confirmar();
    // La cabecera se vuelve a montar en cada render: se espera por la casilla
    fireEvent.click(await screen.findByRole('checkbox', { name: /Pulsi/ }));
    expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
    expect(screen.queryByTestId('pausa-carroceria')).not.toBeInTheDocument();
  });

  it('si falla, lo dice y no avanza', async () => {
    asignacionesService.omitirFotosInicio.mockRejectedValue({ response: { data: { message: 'No puedes' } } });
    pintar(INICIADA);
    abrirAviso();
    confirmar();
    expect(await screen.findByText('No puedes')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
  });

  it('reabierto con las fotos omitidas no las pide', () => {
    pintar({ ...INICIADA, progreso: { inicio: { completo: true, omitidas: true } } });
    expect(screen.getByRole('heading', { name: 'Incidencias' })).toBeInTheDocument();
  });
});
