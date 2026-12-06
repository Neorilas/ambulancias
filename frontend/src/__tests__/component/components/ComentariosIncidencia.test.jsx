import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../services/vehicles.service.js', () => ({
  vehiclesService: { addIncidenciaComentario: vi.fn() },
}));

import { vehiclesService } from '../../../services/vehicles.service.js';
import { NotificationProvider } from '../../../context/NotificationContext.jsx';
import { Avisos } from '../../helpers/montar.jsx';
import ComentariosIncidencia from '../../../components/common/ComentariosIncidencia.jsx';

function montar(props) {
  return render(
    <NotificationProvider>
      <ComentariosIncidencia inc={{ id: 5, comentarios: [] }} vehicleId={2} puedeComentar onSaved={vi.fn()} {...props} />
      <Avisos />
    </NotificationProvider>
  );
}

describe('ComentariosIncidencia', () => {
  beforeEach(() => { vehiclesService.addIncidenciaComentario.mockReset(); });

  it('sin comentarios y sin permiso para comentar, no pinta nada', () => {
    const { container } = montar({ puedeComentar: false });
    expect(container.firstChild).toBeNull();
  });

  it('lista los comentarios con su autor; sin autor, «Usuario eliminado»', () => {
    montar({
      puedeComentar: false,
      inc: { id: 5, comentarios: [
        { id: 1, comentario: 'Primero', autor: { nombre: 'Ana', apellidos: 'Pérez' }, created_at: '2026-09-15T10:00:00Z' },
        { id: 2, comentario: 'Segundo', autor: { nombre: 'Luis' }, created_at: '2026-09-15T11:00:00Z' },
        { id: 3, comentario: 'Tercero', autor: null, created_at: '2026-09-15T12:00:00Z' },
      ] },
    });
    expect(screen.getByText('Comentarios (3)')).toBeInTheDocument();
    expect(screen.getByText(/^Ana Pérez/)).toBeInTheDocument();
    expect(screen.getByText(/^Luis ·/)).toBeInTheDocument();
    expect(screen.getByText(/^Usuario eliminado/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Añadir comentario' })).not.toBeInTheDocument();
  });

  it('un texto en blanco no se envía (el botón está desactivado)', async () => {
    const user = userEvent.setup();
    montar();
    await user.click(screen.getByRole('button', { name: 'Añadir comentario' }));
    await user.type(screen.getByPlaceholderText(/Añade información/), '   ');
    expect(screen.getByRole('button', { name: 'Guardar comentario' })).toBeDisabled();
    expect(vehiclesService.addIncidenciaComentario).not.toHaveBeenCalled();
  });

  it('enviar guarda el texto recortado, avisa, cierra el formulario y recarga', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    vehiclesService.addIncidenciaComentario.mockResolvedValue({});
    montar({ onSaved });
    await user.click(screen.getByRole('button', { name: 'Añadir comentario' }));
    await user.type(screen.getByPlaceholderText(/Añade información/), '  más datos  ');
    await user.click(screen.getByRole('button', { name: 'Guardar comentario' }));
    expect(vehiclesService.addIncidenciaComentario).toHaveBeenCalledWith(2, 5, 'más datos');
    expect(await screen.findByText('Comentario añadido')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Añadir comentario' })).toBeInTheDocument();
  });

  it('un error de red avisa y conserva el texto', async () => {
    const user = userEvent.setup();
    vehiclesService.addIncidenciaComentario.mockImplementation(async () => { throw new Error('red'); });
    montar();
    await user.click(screen.getByRole('button', { name: 'Añadir comentario' }));
    await user.type(screen.getByPlaceholderText(/Añade información/), 'mi texto');
    await user.click(screen.getByRole('button', { name: 'Guardar comentario' }));
    expect(await screen.findByText('Error al añadir el comentario')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Añade información/)).toHaveValue('mi texto');
  });

  it('un error con message del servidor lo enseña', async () => {
    const user = userEvent.setup();
    vehiclesService.addIncidenciaComentario.mockImplementation(async () => { throw { response: { data: { message: 'No puedes comentar' } } }; });
    montar();
    await user.click(screen.getByRole('button', { name: 'Añadir comentario' }));
    await user.type(screen.getByPlaceholderText(/Añade información/), 'x');
    await user.click(screen.getByRole('button', { name: 'Guardar comentario' }));
    expect(await screen.findByText('No puedes comentar')).toBeInTheDocument();
  });

  it('cancelar cierra el formulario y borra el texto; funciona sin onSaved', async () => {
    const user = userEvent.setup();
    montar({ onSaved: undefined });
    await user.click(screen.getByRole('button', { name: 'Añadir comentario' }));
    await user.type(screen.getByPlaceholderText(/Añade información/), 'algo');
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await user.click(screen.getByRole('button', { name: 'Añadir comentario' }));
    expect(screen.getByPlaceholderText(/Añade información/)).toHaveValue('');
  });
});
