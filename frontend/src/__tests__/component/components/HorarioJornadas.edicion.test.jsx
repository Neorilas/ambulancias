import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HorarioJornadas from '../../../components/trabajos/HorarioJornadas.jsx';

function Envoltorio({ inicial = [], alCambiar = () => {}, ...props }) {
  const [h, setH] = useState(inicial);
  return (
    <HorarioJornadas value={h} onChange={(nuevo) => { setH(nuevo); alCambiar(nuevo); }}
      fechaInicio="2026-10-20T08:00" fechaFin="2026-10-22T23:00" {...props} />
  );
}

describe('HorarioJornadas · edición de horas', () => {
  it('cambiar la hora de un tramo y quitar un tramo de un turno partido', () => {
    const alCambiar = vi.fn();
    render(<Envoltorio alCambiar={alCambiar} inicial={[
      { dia: '2026-10-21', tramos: [{ desde: '09:00', hasta: '13:00' }, { desde: '16:00', hasta: '20:00' }] },
    ]} />);
    fireEvent.change(screen.getByLabelText('Inicio del tramo 1 del Mié 21/10'), { target: { value: '08:30' } });
    expect(alCambiar.mock.calls.at(-1)[0][0].tramos[0].desde).toBe('08:30');
    fireEvent.change(screen.getByLabelText('Fin del tramo 2 del Mié 21/10'), { target: { value: '21:00' } });
    expect(alCambiar.mock.calls.at(-1)[0][0].tramos[1].hasta).toBe('21:00');

    fireEvent.click(screen.getAllByRole('button', { name: 'Quitar tramo' })[1]);
    expect(alCambiar.mock.calls.at(-1)[0][0].tramos).toHaveLength(1);
    // con un solo tramo ya no se ofrece quitarlo
    expect(screen.queryByRole('button', { name: 'Quitar tramo' })).not.toBeInTheDocument();
  });

  it('las horas de la barra «Cada día de … a …» cambian lo que se rellena', async () => {
    const alCambiar = vi.fn();
    render(<Envoltorio alCambiar={alCambiar} />);
    fireEvent.change(screen.getByLabelText('Hora de inicio de cada día'), { target: { value: '10:00' } });
    fireEvent.change(screen.getByLabelText('Hora de fin de cada día'), { target: { value: '18:00' } });
    await userEvent.click(screen.getByRole('button', { name: 'Rellenar los 3 días' }));
    expect(alCambiar.mock.calls.at(-1)[0][1].tramos).toEqual([{ desde: '10:00', hasta: '18:00' }]);
  });

  it('«Poner horario este día» sin día anterior propone las horas de la barra', async () => {
    const alCambiar = vi.fn();
    render(<Envoltorio alCambiar={alCambiar} inicial={[{ dia: '2026-10-22', tramos: [{ desde: '09:00', hasta: '12:00' }] }]} />);
    await userEvent.click(screen.getAllByRole('button', { name: '+ Poner horario este día' })[0]);
    const h = alCambiar.mock.calls.at(-1)[0];
    expect(h.map(d => d.dia)).toEqual(['2026-10-20', '2026-10-22']);
    expect(h[0].tramos.length).toBeGreaterThan(0);
  });

  it('el error que llega del formulario se enseña', () => {
    render(<Envoltorio error="Revisa el horario" inicial={[]} />);
    expect(screen.getByTestId('error-horario')).toHaveTextContent('Revisa el horario');
  });

  it('el horario sin fechas ni valor no rompe', () => {
    render(<HorarioJornadas value={undefined} onChange={() => {}} fechaInicio="" fechaFin="" />);
    expect(screen.getByText(/Sin horario por días/)).toBeInTheDocument();
  });
});
