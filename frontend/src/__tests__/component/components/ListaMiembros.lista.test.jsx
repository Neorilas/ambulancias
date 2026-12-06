import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ListaMiembros, { UserCombobox } from '../../../components/common/ListaMiembros.jsx';

const USERS = [
  { id: 1, nombre: 'Ana',  apellidos: 'Ruiz', username: 'ana' },
  { id: 2, nombre: 'Luis', apellidos: 'Gil',  username: 'luis' },
  { id: 3, nombre: 'Eva',  apellidos: 'Paz',  username: 'eva', activo: 0 },
];

// Lista controlada, como la usan los formularios
function Controlada({ inicial, minimo = 1, onCambio = () => {}, ...resto }) {
  const [lista, setLista] = useState(inicial);
  return (
    <ListaMiembros
      users={USERS} lista={lista} ocupados={[lista]} minimo={minimo} textoAnadir="Añadir persona"
      onChange={l => { setLista(l); onCambio(l); }} {...resto}
    />
  );
}
const cajas = () => screen.getAllByPlaceholderText(/Buscar por nombre/);

describe('ListaMiembros', () => {
  it('«Añadir» solo si las filas que hay están rellenas', async () => {
    const user = userEvent.setup();
    const onCambio = vi.fn();
    render(<Controlada inicial={['']} onCambio={onCambio} />);
    expect(screen.getByRole('button', { name: '+ Añadir persona' })).toBeDisabled();
    fireEvent.focus(cajas()[0]);
    fireEvent.mouseDown(screen.getByText('Ana Ruiz'));
    expect(onCambio).toHaveBeenLastCalledWith([1]);
    await user.click(screen.getByRole('button', { name: '+ Añadir persona' }));
    expect(cajas()).toHaveLength(2);
    expect(onCambio).toHaveBeenLastCalledWith([1, '']);
  });

  it('no ofrece a quien ya está en otra fila ni a los inactivos; «Quitar» respeta el mínimo', async () => {
    const user = userEvent.setup();
    render(<Controlada inicial={[1, '']} />);
    fireEvent.focus(cajas()[1]);
    expect(screen.queryByText('Ana Ruiz', { selector: 'span' })).toBeNull();
    expect(screen.getByText('Luis Gil')).toBeInTheDocument();
    expect(screen.queryByText('Eva Paz')).toBeNull();
    await user.click(screen.getAllByRole('button', { name: 'Quitar' })[0]);
    expect(cajas()).toHaveLength(1);
    // En el mínimo ya no se puede quitar
    expect(screen.queryByRole('button', { name: 'Quitar' })).toBeNull();
  });

  it('marca el error solo en las filas vacías', () => {
    render(<Controlada inicial={[1, '']} error />);
    const envolturas = cajas().map(c => c.parentElement);
    expect(envolturas[0]).not.toHaveClass('input-error');
    expect(envolturas[1]).toHaveClass('input-error');
  });
});

describe('UserCombobox — interacción', () => {
  it('escribir abre la lista; borrar el texto limpia la selección', async () => {
    const onChange = vi.fn();
    render(<UserCombobox users={USERS} value={1} onChange={onChange} />);
    const caja = screen.getByPlaceholderText(/Buscar por nombre/);
    expect(caja).toHaveValue('Ana Ruiz');
    fireEvent.change(caja, { target: { value: 'lu' } });
    expect(screen.getByText('Luis Gil')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(caja, { target: { value: '  ' } });
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('«✕» limpia la elección y cierra', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<UserCombobox users={USERS} value={2} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: '✕' }));
    expect(onChange).toHaveBeenCalledWith('');
    expect(screen.getByPlaceholderText(/Buscar por nombre/)).toHaveValue('');
  });

  it('una búsqueda sin coincidencias dice «Sin resultados»', () => {
    render(<UserCombobox users={USERS} value="" onChange={() => {}} />);
    const caja = screen.getByPlaceholderText(/Buscar por nombre/);
    fireEvent.change(caja, { target: { value: 'zzz' } });
    expect(screen.getByText('Sin resultados')).toBeInTheDocument();
  });

  it('clic fuera cierra y restaura el nombre del elegido (o vacía si no hay)', () => {
    render(<UserCombobox users={USERS} value={1} onChange={() => {}} />);
    const caja = screen.getByPlaceholderText(/Buscar por nombre/);
    fireEvent.change(caja, { target: { value: 'lu' } });
    fireEvent.mouseDown(document.body);
    expect(caja).toHaveValue('Ana Ruiz');
    expect(screen.queryByText('Luis Gil')).toBeNull();
  });

  it('sin elegido, el clic fuera deja el texto vacío', () => {
    render(<UserCombobox users={USERS} value="" onChange={() => {}} />);
    const caja = screen.getByPlaceholderText(/Buscar por nombre/);
    fireEvent.change(caja, { target: { value: 'lu' } });
    fireEvent.mouseDown(document.body);
    expect(caja).toHaveValue('');
  });

  it('con más de 50 personas, avisa del tope', () => {
    const muchos = Array.from({ length: 60 }, (_, i) => ({ id: 100 + i, nombre: `N${i}`, apellidos: 'X', username: `u${i}` }));
    render(<UserCombobox users={muchos} value="" onChange={() => {}} />);
    fireEvent.focus(screen.getByPlaceholderText(/Buscar por nombre/));
    expect(screen.getByText(/Mostrando 50 de 60/)).toBeInTheDocument();
  });
});
