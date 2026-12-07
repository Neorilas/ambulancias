import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Leaflet entero simulado: jsdom no tiene tamaño y fitBounds daría NaN.
const h = vi.hoisted(() => {
  const crear = () => {
    const estado = { mapas: [], marcadores: [], polylines: [], capas: [] };
    const L = {
      map: vi.fn(() => {
        const m = {
          stop: vi.fn(), remove: vi.fn(), fitBounds: vi.fn(), setView: vi.fn(),
          getZoom: vi.fn(() => 6), once: vi.fn(), off: vi.fn(),
        };
        estado.mapas.push(m);
        return m;
      }),
      tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
      layerGroup: vi.fn(() => {
        const c = { addTo: vi.fn(() => c), clearLayers: vi.fn() };
        estado.capas.push(c);
        return c;
      }),
      divIcon: vi.fn(o => o),
      marker: vi.fn((ll, op) => {
        const m = {
          ll, op, handlers: {},
          addTo: vi.fn(() => m), bindPopup: vi.fn(c => { m.popup = c; return m; }),
          setLatLng: vi.fn(), setIcon: vi.fn(), setPopupContent: vi.fn(c => { m.popup = c; }),
          on: vi.fn((ev, fn) => { m.handlers[ev] = fn; }),
          getLatLng: vi.fn(() => ll), remove: vi.fn(), openPopup: vi.fn(),
        };
        estado.marcadores.push(m);
        return m;
      }),
      polyline: vi.fn(() => { const p = { addTo: vi.fn() }; estado.polylines.push(p); return p; }),
      latLngBounds: vi.fn(() => ({ extend: vi.fn() })),
    };
    return { L, estado };
  };
  return { crear, actual: crear() };
});
vi.mock('leaflet', () => ({ default: h.actual.L }));
vi.mock('leaflet/dist/leaflet.css', () => ({}));

import MapaLeaflet from '../../../components/flota/MapaLeaflet.jsx';

const L = h.actual.L;
const est = h.actual.estado;

const entrada = (o = {}) => ({
  clave: 'v1', alias: 'Amb 1', matricula: '1234ABC', estado: 'movimiento',
  gps: { lat: 40, lng: -3, rumbo: 90 }, ...o,
});

beforeEach(() => {
  vi.clearAllMocks();
  est.mapas.length = 0; est.marcadores.length = 0; est.polylines.length = 0; est.capas.length = 0;
});

describe('MapaLeaflet', () => {
  it('crea el mapa una sola vez aunque cambien las props y lo destruye al desmontar', () => {
    const { rerender, unmount } = render(<MapaLeaflet entradas={[]} />);
    rerender(<MapaLeaflet entradas={[entrada()]} trabajosVisibles />);
    expect(L.map).toHaveBeenCalledTimes(1);
    unmount();
    expect(est.mapas[0].stop).toHaveBeenCalled();
    expect(est.mapas[0].remove).toHaveBeenCalled();
  });

  it('sin puntos no encuadra; una entrada sin lat/lng no pinta marcador', () => {
    render(<MapaLeaflet entradas={[entrada({ gps: { lat: null, lng: null } }), entrada({ clave: 'x', gps: undefined })]} />);
    expect(L.marker).not.toHaveBeenCalled();
    expect(est.mapas[0].fitBounds).not.toHaveBeenCalled();
  });

  it('reutiliza marcadores por clave, quita los que desaparecen y encuadra solo una vez', () => {
    const { rerender } = render(<MapaLeaflet entradas={[entrada(), entrada({ clave: 'v2', estado: 'parado' })]} />);
    expect(L.marker).toHaveBeenCalledTimes(2);
    expect(est.mapas[0].fitBounds).toHaveBeenCalledTimes(1);
    rerender(<MapaLeaflet entradas={[entrada({ gps: { lat: 41, lng: -4 } })]} />);
    expect(L.marker).toHaveBeenCalledTimes(2);
    expect(est.marcadores[0].setLatLng).toHaveBeenCalledWith([41, -4]);
    expect(est.marcadores[1].remove).toHaveBeenCalled();
    expect(est.mapas[0].fitBounds).toHaveBeenCalledTimes(1);
  });

  it('el icono lleva flecha solo si se mueve y tiene rumbo', () => {
    render(<MapaLeaflet entradas={[
      entrada(),
      entrada({ clave: 'p', estado: 'parado' }),
      entrada({ clave: 'n', gps: { lat: 1, lng: 1, rumbo: null } }),
    ]} />);
    const htmls = L.divIcon.mock.calls.map(c => c[0].html);
    expect(htmls[0]).toContain('rotate(90deg)');
    expect(htmls[1]).not.toContain('rotate');
    expect(htmls[2]).not.toContain('rotate');
  });

  it('pulsar un marcador avisa con su clave', () => {
    const onSeleccionar = vi.fn();
    render(<MapaLeaflet entradas={[entrada()]} onSeleccionar={onSeleccionar} />);
    est.marcadores[0].handlers.click();
    expect(onSeleccionar).toHaveBeenCalledWith('v1');
  });

  it('el popup nombra alias y matrícula, y el botón de la asignación abre la asignación', () => {
    const asignacion = { id: 7, responsable: 'Ana' };
    const onAbrir = vi.fn();
    render(<MapaLeaflet entradas={[entrada({ asignacion })]} onAbrirAsignacion={onAbrir} />);
    const nodo = est.marcadores[0].popup;
    expect(nodo.textContent).toContain('Amb 1');
    expect(nodo.textContent).toContain('1234ABC');
    expect(nodo.textContent).toContain('Ana');
    nodo.querySelector('button').click();
    expect(onAbrir).toHaveBeenCalledWith(asignacion);
  });

  it('el popup sin alias ni matrícula dice «Sin identificar» y sin asignación no hay botón', () => {
    render(<MapaLeaflet entradas={[entrada({ alias: null, matricula: null })]} />);
    const nodo = est.marcadores[0].popup;
    expect(nodo.textContent).toBe('Sin identificar');
    expect(nodo.querySelector('button')).toBeNull();
  });

  it('el botón del popup no falla sin onAbrirAsignacion', () => {
    render(<MapaLeaflet entradas={[entrada({ asignacion: { id: 1 } })]} />);
    expect(() => est.marcadores[0].popup.querySelector('button').click()).not.toThrow();
  });

  it('seleccionada centra el mapa y abre el popup al terminar el viaje', () => {
    const { rerender, unmount } = render(<MapaLeaflet entradas={[entrada()]} seleccionada={null} />);
    rerender(<MapaLeaflet entradas={[entrada()]} seleccionada="v1" />);
    const m = est.mapas[0];
    expect(m.stop).toHaveBeenCalled();
    expect(m.setView).toHaveBeenCalledWith([40, -3], 14, { animate: true });
    const abrir = m.once.mock.calls[0][1];
    abrir();
    expect(est.marcadores[0].openPopup).toHaveBeenCalled();
    rerender(<MapaLeaflet entradas={[entrada()]} seleccionada="otra" />);
    expect(m.off).toHaveBeenCalledWith('moveend', abrir);
    unmount();
  });

  it('seleccionada sin marcador no hace nada', () => {
    render(<MapaLeaflet entradas={[entrada()]} seleccionada="no-existe" />);
    expect(est.mapas[0].setView).not.toHaveBeenCalled();
  });

  it('dibuja un polyline por tramo, encuadra una vez por recorrido y limpia sin ruta', () => {
    const r1 = { id: 1, tramos: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]] };
    const { rerender } = render(<MapaLeaflet entradas={[entrada()]} seleccionada="v1" recorrido={r1} />);
    expect(L.polyline).toHaveBeenCalledTimes(2);
    const m = est.mapas[0];
    expect(m.fitBounds).toHaveBeenCalledTimes(2); // marcadores + recorrido
    rerender(<MapaLeaflet entradas={[entrada()]} seleccionada="v1" recorrido={{ ...r1 }} />);
    expect(m.fitBounds).toHaveBeenCalledTimes(2); // mismo id: no reencuadra
    rerender(<MapaLeaflet entradas={[entrada()]} seleccionada="v1" recorrido={{ id: 2, tramos: [[[5, 5]]] }} />);
    expect(m.fitBounds).toHaveBeenCalledTimes(3);
    rerender(<MapaLeaflet entradas={[entrada()]} seleccionada="v1" recorrido={null} />);
    expect(est.capas[0].clearLayers).toHaveBeenCalled();
    rerender(<MapaLeaflet entradas={[entrada()]} seleccionada="v1" recorrido={{ id: 2, tramos: [] }} />);
    expect(m.fitBounds).toHaveBeenCalledTimes(3);
  });
});
