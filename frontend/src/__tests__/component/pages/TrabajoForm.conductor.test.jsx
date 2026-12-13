import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/trabajos.service.js', () => ({
  trabajosService: { create: vi.fn(), update: vi.fn() },
}));
vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock('../../../services/users.service.js', () => ({
  usersService: { list: vi.fn().mockResolvedValue({ data: [] }) },
}));

import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import TrabajoForm from '../../../pages/trabajos/TrabajoForm.jsx';

const montar = (trabajo) => render(
  <NotificationProvider>
    <TrabajoForm trabajo={trabajo} onSaved={vi.fn()} onClose={vi.fn()} />
  </NotificationProvider>
);

describe('TrabajoForm · conductor de cada ambulancia', () => {
  beforeEach(() => vi.clearAllMocks());

  it('una ambulancia pide «Conductores», uno o varios; solo personal sigue con «Responsables»', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(screen.getByRole('button', { name: '+ Añadir ambulancia' }));
    expect(screen.getByText('Conductores', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getByText('+ Añadir otro conductor')).toBeInTheDocument();
    expect(screen.queryByText('+ Añadir otro responsable')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('anadir-solo-personal'));
    expect(screen.getByText('Responsables', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getByText('+ Añadir otro responsable')).toBeInTheDocument();
  });

  it('al editar, los conductores salen aparte y de solo lectura', () => {
    montar({ nombre: 'M', usuarios: [{ user_id: 21 }], asignaciones: [
      { estado: 'programada', responsables: [{ id: 21, nombre: 'Luis', apellidos: 'Gil' }] }] });
    expect(screen.getByTestId('conductores-equipo')).toHaveTextContent('Luis Gil');
  });
});
