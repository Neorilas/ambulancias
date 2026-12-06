import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const usePWAInstall = vi.fn();
vi.mock('../../../hooks/usePWAInstall.js', () => ({ usePWAInstall: () => usePWAInstall() }));

import InstallPWAButton from '../../../components/common/InstallPWAButton.jsx';

describe('InstallPWAButton', () => {
  const install = vi.fn();
  beforeEach(() => { install.mockReset(); usePWAInstall.mockReturnValue({ canInstall: true, install, isIOS: false }); });

  it('si no se puede instalar, no pinta nada', () => {
    usePWAInstall.mockReturnValue({ canInstall: false, install, isIOS: false });
    const { container } = render(<InstallPWAButton />);
    expect(container).toBeEmptyDOMElement();
  });

  it('variante normal en Android: instala al pulsar', async () => {
    render(<InstallPWAButton />);
    await userEvent.click(screen.getByRole('button', { name: /Instalar app en este dispositivo/ }));
    expect(install).toHaveBeenCalled();
    expect(screen.getByText('Acceso directo · Sin App Store')).toBeInTheDocument();
  });

  it('variante float en Android: «Instalar app»', async () => {
    render(<InstallPWAButton variant="float" />);
    await userEvent.click(screen.getByRole('button', { name: 'Instalar app' }));
    expect(install).toHaveBeenCalled();
  });

  describe('iOS: abre las instrucciones en vez de instalar', () => {
    beforeEach(() => { usePWAInstall.mockReturnValue({ canInstall: true, install, isIOS: true }); });

    it('el modal se cierra con el fondo y con «Entendido», pero no con un clic dentro', async () => {
      const user = userEvent.setup();
      render(<InstallPWAButton />);
      expect(screen.getByText('Solo desde Safari · Sin App Store')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Cómo instalar en iPhone/ }));
      expect(install).not.toHaveBeenCalled();
      expect(screen.getByText('Instalar VAPSS')).toBeInTheDocument();

      await user.click(screen.getByText('Instalar VAPSS'));          // dentro: no cierra
      expect(screen.getByText('Instalar VAPSS')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Entendido' }));
      expect(screen.queryByText('Instalar VAPSS')).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /Cómo instalar en iPhone/ }));
      await user.click(screen.getByText('Instalar VAPSS').closest('.fixed'));  // el fondo
      expect(screen.queryByText('Instalar VAPSS')).not.toBeInTheDocument();
    });

    it('variante float: «Cómo instalar»', async () => {
      render(<InstallPWAButton variant="float" />);
      await userEvent.click(screen.getByRole('button', { name: 'Cómo instalar' }));
      expect(screen.getByText('Instalar VAPSS')).toBeInTheDocument();
    });
  });
});
