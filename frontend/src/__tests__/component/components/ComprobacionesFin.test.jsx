import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ResumenComprobacionesFin } from '../../../components/asignaciones/ComprobacionesFin.jsx';
import {
  comprobacionesListas, cuerpoComprobaciones, lineasComprobaciones, COMPROBACIONES_VACIAS,
} from '../../../utils/comprobacionesFin.js';

const TODO = { basura: true, luces: true, climatizacion: true };

describe('comprobacionesFin (utils)', () => {
  it('lista solo con sitio y todas sus casillas', () => {
    expect(comprobacionesListas(COMPROBACIONES_VACIAS)).toBe(false);
    expect(comprobacionesListas({ aparcada: null, marcadas: { ...TODO, enchufada: true } })).toBe(false);
    expect(comprobacionesListas({ aparcada: 'nave', marcadas: { ...TODO, cortacorrientes: true } })).toBe(false);
    expect(comprobacionesListas({ aparcada: 'nave', marcadas: { ...TODO, enchufada: true } })).toBe(true);
    expect(comprobacionesListas({ aparcada: 'calle', marcadas: { ...TODO, cortacorrientes: true } })).toBe(true);
  });

  it('el cuerpo deja fuera la casilla del otro sitio', () => {
    expect(cuerpoComprobaciones({ aparcada: 'nave', marcadas: { ...TODO, enchufada: true, cortacorrientes: true } }))
      .toEqual({ aparcada: 'nave', ...TODO, enchufada: true });
  });

  it('sin nada guardado no hay líneas', () => {
    expect(lineasComprobaciones(null)).toBeNull();
  });
});

describe('ResumenComprobacionesFin', () => {
  it('dice dónde quedó y lo comprobado', () => {
    render(<ResumenComprobacionesFin comprobaciones={{ aparcada: 'calle', ...TODO, cortacorrientes: true }} />);
    expect(screen.getByText(/Aparcada:/)).toHaveTextContent('Aparcada: en la calle');
    expect(screen.getByText(/Cortacorrientes quitado/)).toBeInTheDocument();
    expect(screen.queryByText(/Enchufada/)).not.toBeInTheDocument();
  });

  it('sin dato no pinta nada', () => {
    const { container } = render(<ResumenComprobacionesFin comprobaciones={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
