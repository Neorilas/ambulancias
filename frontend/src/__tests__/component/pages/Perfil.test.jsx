import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';

vi.mock('../../../components/common/AvisosPush.jsx', () => ({ default: () => <p>avisos-push</p> }));
vi.mock('../../../components/common/PermisoCamara.jsx', () => ({ default: () => <p>permiso-camara</p> }));

import { PREFIJO } from '../../../utils/sessionStorage.js';
import { iniciarSesion, TECNICO } from '../../helpers/sesion.js';
import { montar } from '../../helpers/montar.jsx';
import Perfil from '../../../pages/Perfil.jsx';

describe('Perfil', () => {
  beforeEach(() => localStorage.clear());

  it('enseña los datos de la cuenta, la cámara y los avisos', async () => {
    iniciarSesion({ ...TECNICO, nombre: 'Ana', apellidos: 'Pérez', email: 'ana@example.test', telefono: '600000000' });
    montar(<Perfil />);
    expect(await screen.findByText('Ana Pérez')).toBeInTheDocument();
    expect(screen.getByText('@tecnico')).toBeInTheDocument();
    expect(screen.getByText('ana@example.test')).toBeInTheDocument();
    expect(screen.getByText('600000000')).toBeInTheDocument();
    expect(screen.getByText('tecnico')).toBeInTheDocument();
    expect(screen.getByText('permiso-camara')).toBeInTheDocument();
    expect(screen.getByText('avisos-push')).toBeInTheDocument();
  });

  it('sin correo, teléfono ni roles: no inventa nada y lo dice', async () => {
    iniciarSesion({ roles: [] });
    montar(<Perfil />);
    expect(await screen.findByText('Sin roles asignados')).toBeInTheDocument();
    expect(screen.queryByText('Correo')).not.toBeInTheDocument();
    expect(screen.queryByText('Teléfono')).not.toBeInTheDocument();
  });

  it('viendo la app como otro usuario no gestiona los avisos push', async () => {
    iniciarSesion(TECNICO);
    localStorage.setItem(PREFIJO + 'impersonacion', JSON.stringify({ id: 4, expira: Date.now() + 60000 }));
    montar(<Perfil />);
    expect(await screen.findByText(/no se gestionan mientras ves la app como otro usuario/)).toBeInTheDocument();
    expect(screen.queryByText('avisos-push')).not.toBeInTheDocument();
    expect(screen.getByText('permiso-camara')).toBeInTheDocument();
  });
});
