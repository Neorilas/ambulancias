import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';

vi.mock('../../../services/asignaciones.service.js', () => ({
  asignacionesService: { productosRevision: vi.fn() },
}));

import { asignacionesService } from '../../../services/asignaciones.service.js';
import RevisionMaterial, { ResumenRevisionMaterial } from '../../../components/asignaciones/RevisionMaterial.jsx';
import { revisionVacia } from '../../../utils/revisionMaterial.js';

const PRODUCTOS = [{ id: 1, nombre: 'Pulsi' }, { id: 2, nombre: 'DESA' }, { id: 3, nombre: 'Fonendo' }];

function Envoltorio({ mostrarError = false, onProductos = () => {} }) {
  const [valor, setValor] = useState(revisionVacia());
  return <RevisionMaterial valor={valor} onChange={setValor} onProductos={onProductos} mostrarError={mostrarError} />;
}

describe('RevisionMaterial', () => {
  beforeEach(() => {
    asignacionesService.productosRevision.mockReset();
    asignacionesService.productosRevision.mockResolvedValue(PRODUCTOS);
  });

  it('pinta una casilla por producto, el contador y NO hay «Marcar todos»', async () => {
    const onProductos = vi.fn();
    render(<Envoltorio onProductos={onProductos} />);
    expect(await screen.findByRole('checkbox', { name: 'Pulsi' })).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.getByTestId('contador-material')).toHaveTextContent('0 de 3 marcados');
    expect(screen.queryByText(/marcar todos/i)).not.toBeInTheDocument();
    expect(onProductos).toHaveBeenCalledWith(PRODUCTOS);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Pulsi' }));
    expect(screen.getByTestId('contador-material')).toHaveTextContent('1 de 3 marcados');
  });

  it('con algo sin marcar enseña qué falta y pide la nota; con todo marcado, observaciones opcionales', async () => {
    render(<Envoltorio />);
    await screen.findByRole('checkbox', { name: 'Pulsi' });
    expect(screen.getByTestId('aviso-faltan')).toHaveTextContent('No has marcado: Pulsi, DESA, Fonendo');
    expect(screen.getByLabelText(/¿Qué ha pasado con el material que falta\?/)).toBeInTheDocument();

    for (const p of PRODUCTOS) fireEvent.click(screen.getByRole('checkbox', { name: p.nombre }));
    expect(screen.queryByTestId('aviso-faltan')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Observaciones (opcional)')).toBeInTheDocument();
  });

  it('el error de la nota solo sale tras intentar seguir', async () => {
    const { rerender } = render(<Envoltorio />);
    await screen.findByRole('checkbox', { name: 'Pulsi' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerender(<Envoltorio mostrarError />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Explica qué ha pasado/);
  });

  it('si la lista no carga, lo dice y deja reintentar (no pinta una lista vacía)', async () => {
    asignacionesService.productosRevision.mockRejectedValueOnce(new Error('red'));
    render(<Envoltorio />);
    expect(await screen.findByText(/No se ha podido cargar la lista de material/)).toBeInTheDocument();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('checkbox', { name: 'Pulsi' })).toBeInTheDocument();
  });
});

describe('ResumenRevisionMaterial', () => {
  it('todo presente en verde; con faltas, la lista y la nota', () => {
    const { rerender } = render(<ResumenRevisionMaterial titulo="Inicio" revision={{
      faltan: 0, nota: null, created_at: '2026-12-06T08:00:00.000Z', user: { nombre: 'Ana', apellidos: 'Ruiz' },
      items: [{ nombre: 'Pulsi', presente: true }],
    }} />);
    expect(screen.getByText('Todo presente')).toBeInTheDocument();
    expect(screen.getByText(/Ana Ruiz/)).toBeInTheDocument();

    rerender(<ResumenRevisionMaterial titulo="Fin" revision={{
      faltan: 1, nota: 'Se quedó en la base', created_at: '2026-12-06T08:00:00.000Z', user: null,
      items: [{ nombre: 'Pulsi', presente: true }, { nombre: 'DESA', presente: false }],
    }} />);
    expect(screen.getByText('Faltaba: DESA')).toBeInTheDocument();
    expect(screen.getByText('«Se quedó en la base»')).toBeInTheDocument();
  });

  it('con faltas dice si está pendiente de reponer o quién la repuso y cuándo (v51)', () => {
    const base = {
      faltan: 1, nota: 'Se quedó en la base', created_at: '2026-12-06T08:00:00.000Z', user: null,
      items: [{ nombre: 'DESA', presente: false }],
    };
    const { rerender } = render(<ResumenRevisionMaterial revision={base} />);
    expect(screen.getByText('Pendiente de reponer')).toBeInTheDocument();

    rerender(<ResumenRevisionMaterial revision={{
      ...base, repuesto_at: '2026-12-07T09:00:00.000Z', repuesto_por: { id: 7, nombre: 'Marta', apellidos: 'Gil' },
    }} />);
    expect(screen.queryByText('Pendiente de reponer')).not.toBeInTheDocument();
    expect(screen.getByText(/Repuesto por Marta Gil el /)).toBeInTheDocument();

    // v59: descartada desde Reposición
    rerender(<ResumenRevisionMaterial revision={{
      ...base, repuesto_at: '2026-12-07T09:00:00.000Z', repuesto_por: { id: 7, nombre: 'Marta', apellidos: 'Gil' }, descartado: true,
    }} />);
    expect(screen.getByText(/Descartado por Marta Gil el /)).toBeInTheDocument();
    expect(screen.queryByText(/Repuesto por/)).not.toBeInTheDocument();
  });

  it('todo presente no habla de reponer', () => {
    render(<ResumenRevisionMaterial revision={{
      faltan: 0, nota: null, created_at: '2026-12-06T08:00:00.000Z', user: null, items: [{ nombre: 'Pulsi', presente: true }],
    }} />);
    expect(screen.queryByText(/reponer|Repuesto/)).not.toBeInTheDocument();
  });

  it('sin revisión no pinta nada', () => {
    const { container } = render(<ResumenRevisionMaterial revision={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
