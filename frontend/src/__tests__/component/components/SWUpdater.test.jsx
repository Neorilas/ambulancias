import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';

const useRegisterSW = vi.fn();
vi.mock('virtual:pwa-register/react', () => ({ useRegisterSW: (...a) => useRegisterSW(...a) }));

import SWUpdater from '../../../components/common/SWUpdater.jsx';

describe('SWUpdater', () => {
  let opciones, updateServiceWorker, needRefresh;

  beforeEach(() => {
    vi.useFakeTimers();
    updateServiceWorker = vi.fn();
    needRefresh = false;
    useRegisterSW.mockReset().mockImplementation((o) => {
      opciones = o;
      return { needRefresh: [needRefresh], updateServiceWorker };
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('no pinta nada y no recarga si no hay versión nueva', () => {
    const { container } = render(<SWUpdater />);
    expect(container).toBeEmptyDOMElement();
    expect(updateServiceWorker).not.toHaveBeenCalled();
  });

  it('con una versión nueva esperando, activa el SW y recarga', () => {
    needRefresh = true;
    render(<SWUpdater />);
    expect(updateServiceWorker).toHaveBeenCalledWith(true);
  });

  it('cada 60 s pide al SW que busque una versión nueva', () => {
    render(<SWUpdater />);
    const registration = { update: vi.fn().mockResolvedValue() };
    opciones.onRegisteredSW('/sw.js', registration);
    vi.advanceTimersByTime(59_000);
    expect(registration.update).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('sin conexión no lo pide', () => {
    render(<SWUpdater />);
    const registration = { update: vi.fn() };
    opciones.onRegisteredSW('/sw.js', registration);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    vi.advanceTimersByTime(60_000);
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('un update que rechaza no rompe nada', async () => {
    render(<SWUpdater />);
    const registration = { update: vi.fn().mockRejectedValue(new Error('sin red')) };
    opciones.onRegisteredSW('/sw.js', registration);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(registration.update).toHaveBeenCalled();
  });

  it('sin registration no programa nada', () => {
    render(<SWUpdater />);
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    opciones.onRegisteredSW('/sw.js', undefined);
    expect(setIntervalSpy).not.toHaveBeenCalled();
  });

  it('registrar otra vez limpia el intervalo anterior; desmontar limpia el último', () => {
    const { unmount } = render(<SWUpdater />);
    const primera = { update: vi.fn().mockResolvedValue() };
    const segunda = { update: vi.fn().mockResolvedValue() };
    opciones.onRegisteredSW('/sw.js', primera);
    opciones.onRegisteredSW('/sw.js', segunda);
    vi.advanceTimersByTime(60_000);
    expect(primera.update).not.toHaveBeenCalled();
    expect(segunda.update).toHaveBeenCalledTimes(1);
    unmount();
    vi.advanceTimersByTime(120_000);
    expect(segunda.update).toHaveBeenCalledTimes(1);
  });

  it('onOfflineReady solo escribe en la consola', () => {
    render(<SWUpdater />);
    opciones.onOfflineReady();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('offline'));
  });
});
