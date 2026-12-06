import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../utils/direccionAntigua.js', () => ({
  DIRECCION_NUEVA: 'https://app.example.test/',
  darDeBajaServiceWorker: vi.fn(),
}));

import { darDeBajaServiceWorker } from '../../../utils/direccionAntigua.js';
import { EstadoBadge, TipoBadge, RolBadge, ActiveBadge } from '../../../components/common/StatusBadge.jsx';
import ToastContainer from '../../../components/common/Toast.jsx';
import { NotificationProvider, useNotification } from '../../../context/NotificationContext.jsx';
import AvisoNuevaDireccion from '../../../components/common/AvisoNuevaDireccion.jsx';
import LoadingSpinner, { PageLoading } from '../../../components/common/LoadingSpinner.jsx';
import { ESTADO_LABELS, TIPO_LABELS, labelRol } from '../../../utils/constants.js';

describe('StatusBadge', () => {
  it('EstadoBadge: etiqueta conocida y, si no la conoce, el propio valor en gris', () => {
    const [estado] = Object.keys(ESTADO_LABELS);
    const { rerender } = render(<EstadoBadge estado={estado} />);
    expect(screen.getByText(ESTADO_LABELS[estado])).toBeInTheDocument();
    rerender(<EstadoBadge estado="inventado" />);
    expect(screen.getByText('inventado')).toHaveClass('badge-gray');
  });

  it('TipoBadge: etiqueta conocida y desconocida', () => {
    const [tipo] = Object.keys(TIPO_LABELS);
    const { rerender } = render(<TipoBadge tipo={tipo} />);
    expect(screen.getByText(TIPO_LABELS[tipo])).toBeInTheDocument();
    rerender(<TipoBadge tipo="zzz" />);
    expect(screen.getByText('zzz')).toBeInTheDocument();
  });

  it('RolBadge: un rol conocido lleva su color; uno desconocido, gris', () => {
    const { rerender } = render(<RolBadge rol="administrador" />);
    expect(screen.getByText(labelRol('administrador'))).toHaveClass('badge-red');
    rerender(<RolBadge rol="gestor" />);
    expect(screen.getByText(labelRol('gestor'))).toHaveClass('badge-blue');
    rerender(<RolBadge rol="raro" />);
    expect(screen.getByText(labelRol('raro'))).toHaveClass('badge-gray');
  });

  it('ActiveBadge: activo e inactivo', () => {
    const { rerender } = render(<ActiveBadge activo />);
    expect(screen.getByText('Activo')).toHaveClass('badge-green');
    rerender(<ActiveBadge activo={false} />);
    expect(screen.getByText('Inactivo')).toHaveClass('badge-gray');
  });
});

describe('Toast', () => {
  function Lanzador() {
    const { notify } = useNotification();
    return (
      <>
        <button onClick={() => notify.error('algo falló')}>lanzar</button>
        <button onClick={() => notify.success('hecho')}>lanzar-ok</button>
      </>
    );
  }

  it('pinta los avisos y se cierran a mano con la ×', async () => {
    const user = userEvent.setup();
    render(<NotificationProvider><Lanzador /><ToastContainer /></NotificationProvider>);
    await user.click(screen.getByText('lanzar'));
    await user.click(screen.getByText('lanzar-ok'));
    expect(screen.getByText('algo falló')).toBeInTheDocument();
    expect(screen.getByText('hecho')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: '×' })[0]);
    expect(screen.queryByText('algo falló')).not.toBeInTheDocument();
    expect(screen.getByText('hecho')).toBeInTheDocument();
  });
});

describe('AvisoNuevaDireccion', () => {
  beforeEach(() => { darDeBajaServiceWorker.mockClear(); });

  it('da de baja el service worker al abrirse y manda a la dirección nueva', () => {
    render(<AvisoNuevaDireccion />);
    expect(darDeBajaServiceWorker).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('La app ha cambiado de dirección');
    expect(screen.getByRole('link', { name: 'Abrir app.vapss.net' })).toHaveAttribute('href', 'https://app.example.test/');
  });
});

describe('LoadingSpinner', () => {
  it('tamaños y clase extra', () => {
    const { rerender } = render(<LoadingSpinner size="sm" className="extra" />);
    expect(screen.getByRole('status', { name: 'Cargando' })).toHaveClass('w-4', 'extra');
    rerender(<LoadingSpinner size="lg" />);
    expect(screen.getByRole('status')).toHaveClass('w-12');
    rerender(<LoadingSpinner />);
    expect(screen.getByRole('status')).toHaveClass('w-8');
  });

  it('pantalla completa', () => {
    render(<LoadingSpinner fullScreen />);
    expect(screen.getByText('Cargando...')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('PageLoading', () => {
    render(<PageLoading />);
    expect(screen.getByText('Cargando...')).toBeInTheDocument();
  });
});
