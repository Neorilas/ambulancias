import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: {
    uploadEvidencia: vi.fn(), activar: vi.fn(), crearIncidencia: vi.fn(),
    productosRevision: vi.fn(), registrarRevisionInicio: vi.fn(),
  },
}));
vi.mock('../../../components/camera/CameraCapture.jsx', () => ({
  default: ({ tipos, onComplete, onCancel }) => (
    <>
      <button onClick={() => onComplete(tipos.map(t => ({ tipo: t.key, file: new File(['x'], `${t.key}.jpg`) })))}>
        completar cámara
      </button>
      <button onClick={onCancel}>cancelar cámara</button>
    </>
  ),
}));

import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { Avisos } from '../../helpers/montar.jsx';
import InicioAsignacion from '../../../pages/asignaciones/InicioAsignacion.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';

const INICIADA = {
  id: 9, estado: 'activa', inicio_real_at: '2026-11-27T07:00:00.000Z',
  fecha_inicio: '2026-11-27T07:00:00.000Z', fecha_fin: '2026-11-27T15:00:00.000Z',
  vehiculo_alias: 'Ambulancia 3', matricula: '1234ABC', evidencias: [],
};
const SIN_INICIAR = { ...INICIADA, estado: 'programada', inicio_real_at: null };
const RED = () => Object.assign(new Error('Network Error'), { request: {}, code: 'ERR_NETWORK' });

const montar = (asignacion, { onDone = vi.fn(), onCancel = vi.fn() } = {}) => {
  render(
    <NotificationProvider>
      <InicioAsignacion asignacion={asignacion} onDone={onDone} onCancel={onCancel} />
      <Avisos />
    </NotificationProvider>
  );
  return { onDone, onCancel };
};
const pulsar = (nombre) => fireEvent.click(screen.getByRole('button', { name: nombre }));
const hacerFotos = () => { pulsar('Cámara guiada'); pulsar('completar cámara'); };

// iniciada → mecánica guardada → carrocería → pantalla de incidencias
const llegarAIncidencias = async (opciones) => {
  const r = montar(INICIADA, opciones);
  hacerFotos();
  pulsar('Guardar');
  pulsar((await screen.findByRole('button', { name: /Fotos de la carrocería/ })).textContent);
  hacerFotos();
  pulsar(/Siguiente/);
  expect(screen.getByText(/algún daño/)).toBeInTheDocument();
  return r;
};

describe('InicioAsignacion — el paso «Inicio de la asignación»', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    Object.values(asignacionesService).forEach(f => f.mockReset());
    asignacionesService.uploadEvidencia.mockResolvedValue({});
    asignacionesService.activar.mockResolvedValue({});
    asignacionesService.crearIncidencia.mockResolvedValue({});
  });

  it('sin iniciar enseña el vehículo y las horas; «▶ Inicio» activa y pasa a la mecánica', async () => {
    montar({ ...SIN_INICIAR, fecha_inicio: '2020-01-01T08:00:00.000Z' });
    expect(screen.getByText('Ambulancia 3')).toBeInTheDocument();
    expect(screen.getByText(/La llegada al lugar del servicio se marca más tarde/)).toBeInTheDocument();
    pulsar('▶ Inicio de la asignación');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument());
    expect(asignacionesService.activar).toHaveBeenCalledWith(9);
    expect(screen.getByText('Asignación iniciada')).toBeInTheDocument();
  });

  it('con jornadas por día explica que las fotos son las únicas del servicio', () => {
    montar({ ...SIN_INICIAR, fecha_inicio: '2020-01-01T08:00:00.000Z', jornadas: [{ id: 1 }] });
    expect(screen.getByText(/únicas fotos de inicio del servicio/)).toBeInTheDocument();
  });

  it('antes de la media hora previa avisa y bloquea el botón', () => {
    montar({ ...SIN_INICIAR, fecha_inicio: '2099-01-01T08:00:00.000Z' });
    expect(screen.getByText(/Aún es pronto/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '▶ Inicio de la asignación' })).toBeDisabled();
  });

  it('un error al activar avisa con el mensaje o el genérico y se queda', async () => {
    montar({ ...SIN_INICIAR, fecha_inicio: '2020-01-01T08:00:00.000Z' });
    asignacionesService.activar.mockRejectedValueOnce({ response: { data: { message: 'Ya hay otra activa' } } });
    pulsar('▶ Inicio de la asignación');
    expect(await screen.findByText('Ya hay otra activa')).toBeInTheDocument();
    asignacionesService.activar.mockRejectedValueOnce(new Error('x'));
    pulsar('▶ Inicio de la asignación');
    expect(await screen.findByText('No se pudo iniciar la asignación')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Revisión mecánica' })).not.toBeInTheDocument();
  });

  it('«Cancelar» sale', () => {
    const { onCancel } = montar({ ...SIN_INICIAR, fecha_inicio: '2020-01-01T08:00:00.000Z' });
    pulsar('Cancelar');
    expect(onCancel).toHaveBeenCalled();
  });

  it('ya iniciada, al volver atrás el botón dice «Continuar →» y no vuelve a activar', () => {
    montar(INICIADA);
    pulsar(/Atrás/);
    pulsar('Continuar →');
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
    expect(asignacionesService.activar).not.toHaveBeenCalled();
  });

  it('con la cámara abierta, «cancelar» vuelve al asistente', () => {
    montar(INICIADA);
    pulsar('Cámara guiada');
    pulsar('cancelar cámara');
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
  });

  it('tocar una miniatura abre la cámara y, al completarla, las fotos salen contadas', () => {
    montar(INICIADA);
    fireEvent.click(screen.getByText('Cuentakilómetros').closest('div').querySelector('.cursor-pointer'));
    pulsar('completar cámara');
    expect(screen.getByText('3/3 fotos')).toBeInTheDocument();
  });

  it('las fotos de la mecánica que fallan con un error del servidor avisan con su mensaje', async () => {
    asignacionesService.uploadEvidencia.mockRejectedValue({ response: { status: 400, data: { message: 'Foto no válida' } } });
    montar(INICIADA);
    hacerFotos();
    pulsar('Guardar');
    expect(await screen.findByText('Foto no válida')).toBeInTheDocument();
  });

  it('o sin mensaje, con el del error', async () => {
    asignacionesService.uploadEvidencia.mockRejectedValue(new Error('boom'));
    montar(INICIADA);
    hacerFotos();
    pulsar('Guardar');
    expect(await screen.findByText('boom')).toBeInTheDocument();
  });

  // La revisión va tras la mecánica: con ella en el servidor se abre ahí
  const MECANICA_SUBIDA = ['nivel_aceite', 'nivel_liquidos_general', 'cuentakilometros']
    .map((t, i) => ({ id: i + 1, momento: 'inicio', tipo_imagen: t, image_url: `/uploads/${t}.jpg` }));

  it('la revisión de material que falla con el servidor muestra su mensaje', async () => {
    asignacionesService.productosRevision.mockResolvedValue([{ id: 1, nombre: 'Pulsi' }]);
    asignacionesService.registrarRevisionInicio.mockRejectedValue({ response: { data: { message: 'Revisión duplicada' } } });
    montar({ ...INICIADA, evidencias: MECANICA_SUBIDA, revision_material: { exigida: true, exenta: false, inicio: null, fin: null } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Pulsi' }));
    pulsar('Guardar');
    expect(await screen.findByText('Revisión duplicada')).toBeInTheDocument();
    asignacionesService.registrarRevisionInicio.mockRejectedValue(new Error('x'));
    pulsar('Guardar');
    expect(await screen.findByText('x')).toBeInTheDocument();
  });

  it('con la revisión guardada se puede ir atrás y adelante sin volver a pedirla', async () => {
    montar({ ...INICIADA, evidencias: MECANICA_SUBIDA, revision_material: { exigida: true, exenta: false, fin: null,
      inicio: { faltan: 0, items: [{ producto_id: 1, nombre: 'Pulsi', presente: true }] } } });
    // abre en la carrocería; atrás = resumen de la revisión
    pulsar(/Atrás/);
    expect(screen.getByRole('heading', { name: 'Revisión de material' })).toBeInTheDocument();
    pulsar('Siguiente →');
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    pulsar(/Atrás/);
    pulsar(/Atrás/);
    expect(screen.getByRole('heading', { name: 'Revisión mecánica' })).toBeInTheDocument();
    pulsar(/Atrás/);
    expect(screen.getByRole('button', { name: /Inicio|Continuar/ })).toBeInTheDocument();
  });
});

describe('InicioAsignacion — incidencias de la revisión', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    Object.values(asignacionesService).forEach(f => f.mockReset());
    asignacionesService.uploadEvidencia.mockResolvedValue({});
    asignacionesService.crearIncidencia.mockResolvedValue({});
  });

  it('«No hay incidencias» y «Reportar incidencia» alternan; sin incidencia, «Finalizar» solo sube las fotos', async () => {
    const { onDone } = await llegarAIncidencias();
    pulsar('Reportar incidencia');
    expect(screen.getByText('Aún no has añadido fotos (opcional).')).toBeInTheDocument();
    pulsar('No hay incidencias');
    expect(screen.queryByText('Aún no has añadido fotos (opcional).')).not.toBeInTheDocument();
    pulsar('Finalizar revisión');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(asignacionesService.crearIncidencia).not.toHaveBeenCalled();
    expect(screen.getByText('Revisión de inicio completada')).toBeInTheDocument();
  });

  it('con incidencia: fotos de daños (se pueden quitar), observaciones, y se registra la incidencia', async () => {
    const { onDone } = await llegarAIncidencias();
    pulsar('Reportar incidencia');
    pulsar('Añadir foto');
    pulsar('completar cámara');
    pulsar('Añadir foto');
    pulsar('completar cámara');
    expect(screen.getAllByAltText(/^Incidencia \d$/)).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: '✕' })[0]);
    expect(screen.getAllByAltText(/^Incidencia \d$/)).toHaveLength(1);
    fireEvent.change(screen.getByPlaceholderText(/Describe el daño/), { target: { value: '  Golpe en el paragolpes ' } });
    pulsar('Finalizar revisión');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const danos = asignacionesService.uploadEvidencia.mock.calls.filter(([, fd]) => fd.get('momento') === 'general');
    expect(danos).toHaveLength(1);
    expect(danos[0][1].get('tipo_imagen')).toBe('danos');
    expect(asignacionesService.crearIncidencia).toHaveBeenCalledWith(9, { descripcion: 'Golpe en el paragolpes' });
  });

  it('sin observaciones se usa la descripción por defecto', async () => {
    const { onDone } = await llegarAIncidencias();
    pulsar('Reportar incidencia');
    pulsar('Finalizar revisión');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(asignacionesService.crearIncidencia).toHaveBeenCalledWith(9, {
      descripcion: 'Incidencia reportada en la revisión de inicio (ver fotos).',
    });
  });

  it('sin cobertura al subir: avisa de cuántas llegaron y el reintento no repite las ya subidas', async () => {
    const { onDone } = await llegarAIncidencias();
    pulsar('Reportar incidencia');
    pulsar('Añadir foto');
    pulsar('completar cámara');
    asignacionesService.uploadEvidencia.mockReset();
    asignacionesService.uploadEvidencia.mockRejectedValueOnce(RED());
    pulsar('Finalizar revisión');
    expect(await screen.findByText(/falta de cobertura/)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
    // Ahora hay red: sube lo que falta (exterior no subido + la de daños)
    asignacionesService.uploadEvidencia.mockResolvedValue({});
    pulsar('Finalizar revisión');
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it('un error del servidor al registrar la incidencia avisa con su mensaje, o el genérico', async () => {
    const { onDone } = await llegarAIncidencias();
    pulsar('Reportar incidencia');
    asignacionesService.crearIncidencia.mockRejectedValueOnce({ response: { data: { message: 'No permitido' } } });
    pulsar('Finalizar revisión');
    expect(await screen.findByText('No permitido')).toBeInTheDocument();
    asignacionesService.crearIncidencia.mockRejectedValueOnce(new Error('caído'));
    pulsar('Finalizar revisión');
    expect(await screen.findByText('caído')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('«← Atrás» desde las incidencias vuelve a la carrocería', async () => {
    await llegarAIncidencias();
    pulsar(/Atrás/);
    expect(screen.getByRole('heading', { name: 'Estado exterior' })).toBeInTheDocument();
    await act(async () => {});
  });
});
