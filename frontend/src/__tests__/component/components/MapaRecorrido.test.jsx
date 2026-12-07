import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  const estado = { mapa: null, capa: null, marcadores: [] };
  const L = {
    map: vi.fn(() => (estado.mapa = { stop: vi.fn(), remove: vi.fn(), fitBounds: vi.fn() })),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    layerGroup: vi.fn(() => (estado.capa = { addTo: vi.fn(() => estado.capa), clearLayers: vi.fn() })),
    divIcon: vi.fn(o => o),
    marker: vi.fn((ll, op) => { const m = { ll, op, addTo: vi.fn() }; estado.marcadores.push(m); return m; }),
    polyline: vi.fn(() => ({ addTo: vi.fn() })),
    latLngBounds: vi.fn(() => ({})),
  };
  return { L, estado };
});
vi.mock('leaflet', () => ({ default: h.L }));
vi.mock('leaflet/dist/leaflet.css', () => ({}));

import MapaRecorrido from '../../../components/flota/MapaRecorrido.jsx';

const rec = {
  tramos: [[[1, 1], [2, 2]], [[3, 3], [4, 4]]],
  inicio: { lat: 1, lng: 1 }, fin: { lat: 4, lng: 4 },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.estado.marcadores.length = 0;
});

describe('MapaRecorrido', () => {
  it('pinta un polyline por tramo, salida y final, y encuadra', () => {
    render(<MapaRecorrido recorrido={rec} enCurso={false} />);
    expect(h.L.polyline).toHaveBeenCalledTimes(2);
    expect(h.estado.marcadores.map(m => m.op.title)).toEqual(['Salida', 'Final']);
    expect(h.estado.mapa.fitBounds).toHaveBeenCalledTimes(1);
  });

  it('en curso la marca final es «Última posición»', () => {
    render(<MapaRecorrido recorrido={rec} enCurso />);
    expect(h.estado.marcadores[1].op.title).toBe('Última posición');
  });

  it('sin inicio ni fin no hay marcas', () => {
    render(<MapaRecorrido recorrido={{ tramos: rec.tramos }} enCurso={false} />);
    expect(h.L.marker).not.toHaveBeenCalled();
  });

  it('recorrido vacío o nulo no pinta ni encuadra', () => {
    const { rerender } = render(<MapaRecorrido recorrido={{ tramos: [] }} />);
    rerender(<MapaRecorrido recorrido={null} />);
    expect(h.L.polyline).not.toHaveBeenCalled();
    expect(h.estado.mapa.fitBounds).not.toHaveBeenCalled();
  });

  it('al refrescar limpia la capa y no reencuadra; al desmontar destruye el mapa', () => {
    const { rerender, unmount } = render(<MapaRecorrido recorrido={rec} enCurso />);
    const m = h.estado.mapa;
    rerender(<MapaRecorrido recorrido={{ ...rec }} enCurso />);
    expect(h.estado.capa.clearLayers).toHaveBeenCalledTimes(2);
    expect(m.fitBounds).toHaveBeenCalledTimes(1);
    unmount();
    expect(m.stop).toHaveBeenCalled();
    expect(m.remove).toHaveBeenCalled();
    expect(h.L.map).toHaveBeenCalledTimes(1);
  });
});
