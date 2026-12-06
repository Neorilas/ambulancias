import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

vi.mock('../../../components/Layout/Navbar.jsx', () => ({
  default: ({ onMenuToggle }) => <button onClick={onMenuToggle}>navbar-menu</button>,
}));
vi.mock('../../../components/Layout/Sidebar.jsx', () => ({
  default: ({ isOpen, onClose }) => (
    <div>
      <p>sidebar {isOpen ? 'abierto' : 'cerrado'}</p>
      <button onClick={onClose}>cerrar-sidebar</button>
    </div>
  ),
}));
vi.mock('../../../components/common/Toast.jsx', () => ({ default: () => <p>toasts</p> }));
vi.mock('../../../components/common/InstallPWAButton.jsx', () => ({ default: ({ variant }) => <p>instalar {variant}</p> }));
vi.mock('../../../components/common/VehicleExpirationAlerts.jsx', () => ({ default: () => <p>alertas-caducidad</p> }));
vi.mock('../../../components/common/AlarmaSinIniciar.jsx', () => ({ default: () => <p>alarma</p> }));
vi.mock('../../../components/common/FranjaImpersonacion.jsx', () => ({ default: () => <p>franja</p> }));

import Layout from '../../../components/Layout/Layout.jsx';

function montar() {
  return render(
    <MemoryRouter initialEntries={['/x']}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/x" element={<p>contenido de la ruta</p>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

describe('Layout', () => {
  it('pinta la ruta hija y las piezas fijas', () => {
    montar();
    expect(screen.getByText('contenido de la ruta')).toBeInTheDocument();
    for (const t of ['franja', 'toasts', 'alertas-caducidad', 'alarma', 'instalar float']) {
      expect(screen.getByText(t)).toBeInTheDocument();
    }
  });

  it('el botón del Navbar abre y cierra el menú lateral; el Sidebar lo cierra', async () => {
    const user = userEvent.setup();
    montar();
    expect(screen.getByText('sidebar cerrado')).toBeInTheDocument();
    await user.click(screen.getByText('navbar-menu'));
    expect(screen.getByText('sidebar abierto')).toBeInTheDocument();
    await user.click(screen.getByText('navbar-menu'));
    expect(screen.getByText('sidebar cerrado')).toBeInTheDocument();
    await user.click(screen.getByText('navbar-menu'));
    await user.click(screen.getByText('cerrar-sidebar'));
    expect(screen.getByText('sidebar cerrado')).toBeInTheDocument();
  });
});
