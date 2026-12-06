import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ListaMiembros from '../../../components/common/ListaMiembros.jsx';

const USERS = [{ id: 1, nombre: 'Ana', apellidos: 'Ruiz', username: 'ana' }];
const montar = (props) => render(
  <ListaMiembros users={USERS} lista={[1]} ocupados={[1]} onChange={() => {}}
    minimo={1} textoAnadir="Añadir otro" {...props} />);

describe('ListaMiembros con maximo', () => {
  it('sin maximo, enseña «Añadir»', () => {
    montar({});
    expect(screen.getByText('+ Añadir otro')).toBeInTheDocument();
  });
  it('con maximo={1} y una persona, no hay «Añadir» ni «Quitar» (el conductor)', () => {
    montar({ maximo: 1 });
    expect(screen.queryByText('+ Añadir otro')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Quitar')).not.toBeInTheDocument();
  });
});
