import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const useAuth = vi.fn();
vi.mock('../../../context/AuthContext.jsx', () => ({ useAuth: () => useAuth() }));
const isFeatureEnabled = vi.fn();
vi.mock('../../../context/FeaturesContext.jsx', () => ({ useFeatures: () => ({ isFeatureEnabled }) }));
vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { alarmas: vi.fn() },
}));

import AlarmaSinIniciar from '../../../components/common/AlarmaSinIniciar.jsx';
import { asignacionesService } from '../../../services/asignaciones.service.js';
import { CLAVE_ATENDIDAS, marcarAtendidas } from '../../../utils/alarmaSinIniciar.js';
import { getItem } from '../../../utils/sessionStorage.js';

const AHORA = Date.parse('2026-09-15T10:00:00Z');
const alarma = (o = {}) => ({
  id: 7, vehiculo_alias: 'Ambulancia Uno', responsables_nombres: 'Ana Pérez',
  fecha_inicio: '2026-09-15T09:00:00Z', aviso_sin_iniciar_at: '2026-09-15T09:30:00Z', ...o,
});

let contextos;
let estadoAudio;
let resume;
const osciladores = { n: 0 };

class FakeAudioContext {
  constructor() {
    contextos.push(this);
    this.currentTime = 0;
    this.destination = {};
    this.close = vi.fn().mockResolvedValue();
  }
  get state() { return estadoAudio; }
  resume() { return resume(); }
  createOscillator() {
    osciladores.n += 1;
    const o = { frequency: {}, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
    o.connect.mockReturnValue({ connect: vi.fn() });
    return o;
  }
  createGain() {
    return {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    };
  }
}

const montar = () => render(<MemoryRouter><AlarmaSinIniciar /></MemoryRouter>);
// Deja correr la consulta (promesa ya resuelta) y los efectos que dispara
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('AlarmaSinIniciar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(AHORA);
    contextos = [];
    estadoAudio = 'running';
    resume = vi.fn().mockResolvedValue();
    osciladores.n = 0;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    navigator.vibrate = vi.fn();
    useAuth.mockReturnValue({ isAuthenticated: true, hasPermission: () => true });
    isFeatureEnabled.mockReturnValue(true);
    asignacionesService.alarmas.mockReset();
    asignacionesService.alarmas.mockResolvedValue([]);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete navigator.vibrate;
    delete navigator.serviceWorker;
  });

  it('sin sesión o sin permiso no consulta ni pinta', async () => {
    useAuth.mockReturnValue({ isAuthenticated: false, hasPermission: () => true });
    const { container, unmount } = montar();
    await flush();
    expect(asignacionesService.alarmas).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
    unmount();

    useAuth.mockReturnValue({ isAuthenticated: true, hasPermission: () => false });
    const otro = montar();
    await flush();
    expect(asignacionesService.alarmas).not.toHaveBeenCalled();
    expect(otro.container).toBeEmptyDOMElement();
  });

  it('con permiso consulta y, sin alarmas, no pinta nada', async () => {
    const { container } = montar();
    await flush();
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(1);
    expect(container).toBeEmptyDOMElement();
  });

  it('con una alarma enseña el diálogo con la hora, el retraso y el enlace al trabajo', async () => {
    asignacionesService.alarmas.mockResolvedValue([alarma({ trabajo_id: 3 })]);
    montar();
    await flush();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Servicio sin iniciar')).toBeInTheDocument();
    expect(screen.getByText('Ambulancia Uno')).toBeInTheDocument();
    expect(screen.getByText('Ana Pérez')).toBeInTheDocument();
    expect(screen.getByText(/60 min de retraso/)).toBeInTheDocument();
    expect(screen.queryByText(/Inicio de jornada/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver' })).toHaveAttribute('href', '/trabajos/3?asignacion=7');
  });

  it('con el flag de trabajos apagado el enlace va al listado de asignaciones', async () => {
    isFeatureEnabled.mockReturnValue(false);
    asignacionesService.alarmas.mockResolvedValue([alarma({ trabajo_id: 3 })]);
    montar();
    await flush();
    expect(screen.getByRole('link', { name: 'Ver' })).toHaveAttribute('href', '/asignaciones?id=7');
  });

  it('varias alarmas y una jornada: título en plural y aviso de «Inicio de jornada»', async () => {
    asignacionesService.alarmas.mockResolvedValue([
      alarma(), alarma({ id: 8, jornada_id: 2, vehiculo_alias: null, matricula: '1234ABC', solo_personal: 0 }),
    ]);
    montar();
    await flush();
    expect(screen.getByText('2 servicios sin iniciar')).toBeInTheDocument();
    expect(screen.getByText(/Inicio de jornada/)).toBeInTheDocument();
    expect(screen.getByText('1234ABC')).toBeInTheDocument();
    expect(screen.getByText(/Jornada · /)).toBeInTheDocument();
  });

  it('suena una campanada al aparecer, cada 2 s, y se calla a las tres', async () => {
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    expect(osciladores.n).toBe(2);           // dos notas = una campanada
    expect(navigator.vibrate).toHaveBeenCalledWith(200);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(osciladores.n).toBe(4);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(osciladores.n).toBe(6);
    act(() => { vi.advanceTimersByTime(10000); });
    expect(osciladores.n).toBe(6);           // ya en silencio, pero el diálogo sigue
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('una alarma nueva vuelve a sonar; la misma en la consulta siguiente no', async () => {
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    act(() => { vi.advanceTimersByTime(8000); });
    expect(osciladores.n).toBe(6);
    // Mismo conjunto en el siguiente ciclo de 30 s: no se reabre la ventana
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(2);
    expect(osciladores.n).toBe(6);
    // Una distinta sí
    asignacionesService.alarmas.mockResolvedValue([alarma(), alarma({ id: 9 })]);
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(osciladores.n).toBe(8);
  });

  it('con el audio bloqueado pinta «Activar sonido»; pulsarlo lo desbloquea y suena', async () => {
    estadoAudio = 'suspended';
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    expect(osciladores.n).toBe(0);
    const boton = screen.getByRole('button', { name: 'Activar sonido' });
    estadoAudio = 'running';
    await act(async () => { fireEvent.click(boton); });
    expect(screen.queryByRole('button', { name: 'Activar sonido' })).not.toBeInTheDocument();
    // La ventana de sonido seguía abierta: la siguiente campanada ya suena
    act(() => { vi.advanceTimersByTime(2000); });
    expect(osciladores.n).toBeGreaterThan(0);
  });

  it('«Activar sonido» con un resume que falla no rompe', async () => {
    estadoAudio = 'suspended';
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    resume = vi.fn().mockRejectedValue(new Error('no'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Activar sonido' })); });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('un gesto del usuario (pointerdown, keydown) crea y reanuda el contexto de audio', async () => {
    montar();
    await flush();
    await act(async () => { fireEvent.pointerDown(document.body); });
    expect(contextos).toHaveLength(1);
    expect(resume).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.keyDown(document.body, { key: 'a' }); });
    expect(contextos).toHaveLength(1);       // se reutiliza
    expect(resume).toHaveBeenCalledTimes(2);
  });

  it('sin AudioContext no rompe: solo vibra', async () => {
    vi.stubGlobal('AudioContext', undefined);
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(navigator.vibrate).toHaveBeenCalledWith(200);
    await act(async () => { fireEvent.pointerDown(document.body); });
  });

  it('si vibrate lanza, se ignora', async () => {
    navigator.vibrate = vi.fn(() => { throw new Error('no'); });
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    const { unmount } = montar();
    await flush();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    unmount();
  });

  it('«Enterado» guarda la alarma como atendida, cierra el diálogo y la notificación', async () => {
    const cerrar = vi.fn();
    const otra = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({
          getNotifications: vi.fn().mockResolvedValue([
            { tag: 'asig-7-sin-iniciar', close: cerrar },
            { tag: 'otra', close: otra },
          ]),
        }),
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
      },
    });
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enterado' })); });
    await flush();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(JSON.parse(getItem(CLAVE_ATENDIDAS))).toEqual(['7@2026-09-15T09:30:00Z']);
    expect(cerrar).toHaveBeenCalled();
    expect(otra).not.toHaveBeenCalled();
  });

  it('«Enterado» sin service worker no rompe', async () => {
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enterado' })); });
    await flush();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('una alarma ya atendida en este dispositivo no suena en la consulta siguiente', async () => {
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Enterado' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('el evento storage de otra ventana cierra la alarma atendida allí', async () => {
    asignacionesService.alarmas.mockResolvedValue([alarma()]);
    montar();
    await flush();
    // La otra ventana guarda «Enterado» (misma clave) y avisa
    marcarAtendidas([alarma()], [alarma()]);
    await act(async () => {
      // un evento sin clave (clear) se ignora; el de la clave de alarmas cierra
      window.dispatchEvent(new StorageEvent('storage', { key: null }));
      window.dispatchEvent(new StorageEvent('storage', { key: `x${CLAVE_ATENDIDAS}` }));
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('un error de red al consultar se calla y la alarma que sonaba se queda', async () => {
    asignacionesService.alarmas.mockResolvedValueOnce([alarma()]);
    montar();
    await flush();
    asignacionesService.alarmas.mockRejectedValue(new Error('sin red'));
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('al volver a la app (visible) y con un push del SW recarga sin esperar al ciclo', async () => {
    let alMensaje;
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        addEventListener: vi.fn((tipo, fn) => { alMensaje = fn; }),
        removeEventListener: vi.fn(),
      },
    });
    montar();
    await flush();
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(1);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(2);
    await act(async () => { alMensaje({ data: { type: 'AVISO_PUSH' } }); });
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(3);
    await act(async () => { alMensaje({ data: { type: 'OTRO' } }); });
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(3);
    await act(async () => { alMensaje({}); });
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(3);
  });

  it('con la app oculta, visibilitychange no consulta', async () => {
    montar();
    await flush();
    const original = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    delete document.visibilityState;
    expect(original).toBeDefined();
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(1);
  });

  it('el desmontaje limpia el intervalo, los listeners y cierra el contexto de audio', async () => {
    const quitar = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true, value: { addEventListener: vi.fn(), removeEventListener: quitar },
    });
    const { unmount } = montar();
    await flush();
    await act(async () => { fireEvent.pointerDown(document.body); });
    unmount();
    expect(quitar).toHaveBeenCalledWith('message', expect.any(Function));
    expect(contextos[0].close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60000);
    expect(asignacionesService.alarmas).toHaveBeenCalledTimes(1);
  });
});
