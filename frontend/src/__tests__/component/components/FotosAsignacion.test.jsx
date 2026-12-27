import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import CasillasFoto, { CasillaFoto } from '../../../components/asignaciones/CasillasFoto.jsx';
import FotosIncidencia from '../../../components/asignaciones/FotosIncidencia.jsx';
import CuadriculaEvidencias from '../../../components/asignaciones/CuadriculaEvidencias.jsx';

const TIPOS = [
  { key: 'frontal', label: 'Frontal', instruccion: 'Ponte delante' },
  { key: 'trasera', label: 'Trasera', instruccion: 'Ponte detrás' },
];

describe('CasillasFoto', () => {
  it('la hecha enseña la foto y la marca; la que falta, su instrucción', () => {
    render(
      <CasillasFoto
        tipos={TIPOS}
        estaHecha={k => k === 'frontal'}
        previewDe={k => (k === 'frontal' ? 'blob:frontal' : undefined)}
        onAbrir={() => {}}
      />
    );
    expect(screen.getByAltText('Frontal')).toHaveAttribute('src', 'blob:frontal');
    expect(screen.queryByText('Ponte delante')).not.toBeInTheDocument();
    expect(screen.getByText('Ponte detrás')).toBeInTheDocument();
    expect(screen.queryByAltText('Trasera')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('foto-hecha')).toHaveLength(1);
  });

  it('tocar una casilla abre la cámara por esa foto, esté hecha o no', () => {
    const onAbrir = vi.fn();
    render(
      <CasillasFoto
        tipos={TIPOS}
        estaHecha={k => k === 'frontal'}
        previewDe={k => (k === 'frontal' ? 'blob:frontal' : undefined)}
        onAbrir={onAbrir}
      />
    );
    fireEvent.click(screen.getByText('Ponte detrás'));
    fireEvent.click(screen.getByAltText('Frontal'));
    expect(onAbrir.mock.calls).toEqual([[1], [0]]);
  });

  it('sin marca (cuentakilómetros del cierre) queda el borde verde y no el ✓', () => {
    const { container } = render(<CasillaFoto tipo={TIPOS[0]} hecha preview="blob:km" conMarca={false} />);
    expect(container.firstChild).toHaveClass('border-ok-500');
    expect(screen.queryByTestId('foto-hecha')).not.toBeInTheDocument();
  });
});

describe('FotosIncidencia', () => {
  it('sin fotos lo dice, y «Añadir foto» pide la de daños con su instrucción', () => {
    const onAbrirCamara = vi.fn();
    render(<FotosIncidencia previews={[]} instruccion="Fotografía el golpe" onAbrirCamara={onAbrirCamara} onQuitar={() => {}} />);
    expect(screen.getByText(/Aún no has añadido fotos/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Añadir foto' }));
    expect(onAbrirCamara).toHaveBeenCalledWith([
      { key: 'danos', label: 'Daños / Incidencias', instruccion: 'Fotografía el golpe', landscape: false, multiple: true },
    ]);
  });

  it('con fotos, cada ✕ quita la suya', () => {
    const onQuitar = vi.fn();
    render(<FotosIncidencia previews={['blob:1', 'blob:2']} instruccion="x" onAbrirCamara={() => {}} onQuitar={onQuitar} />);
    expect(screen.queryByText(/Aún no has añadido fotos/)).not.toBeInTheDocument();
    const segunda = screen.getByAltText('Incidencia 2').parentElement;
    fireEvent.click(within(segunda).getByRole('button', { name: '✕' }));
    expect(onQuitar).toHaveBeenCalledWith(1);
  });
});

describe('CuadriculaEvidencias', () => {
  const evidencias = {
    frontal: { image_url: 'https://x.test/f.jpg', uploaded_at: '2026-12-20T10:00:00Z', tardia: true, retraso_min: 45 },
  };

  it('la foto abre la ampliada con el momento en el título; la que falta deja el hueco', () => {
    const onAbrir = vi.fn();
    render(<CuadriculaEvidencias tipos={TIPOS} evidencias={evidencias} momento="Fin" onAbrir={onAbrir} />);
    expect(screen.getByText('11:00')).toBeInTheDocument();
    expect(screen.getByText('Trasera')).toBeInTheDocument();
    expect(screen.queryByAltText('Trasera')).not.toBeInTheDocument();
    fireEvent.click(screen.getByAltText('Frontal'));
    expect(onAbrir).toHaveBeenCalledWith({
      url: 'https://x.test/f.jpg', titulo: 'Fin · Frontal', fecha: '2026-12-20T10:00:00Z',
    });
  });

  it('la etiqueta de subida tarde solo sale si se pide', () => {
    const props = { tipos: TIPOS, evidencias, momento: 'Inicio', onAbrir: () => {} };
    const { rerender } = render(<CuadriculaEvidencias {...props} />);
    expect(screen.queryByTitle(/después del inicio/)).not.toBeInTheDocument();
    rerender(<CuadriculaEvidencias {...props} marcarTardias />);
    expect(screen.getByTitle(/después del inicio/)).toHaveTextContent('+45 min');
  });
});
