import React from 'react';
import { render, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { NotificationProvider, useNotification } from '../../context/NotificationContext.jsx';
import { AuthProvider } from '../../context/AuthContext.jsx';

/** El provider guarda los avisos pero no los pinta (eso lo hace el Layout). */
export function Avisos() {
  const { toasts } = useNotification();
  return toasts.map(t => <p key={t.id}>{t.message}</p>);
}

/** Dónde se está (pathname+search) y un «atrás» del navegador. */
export function Donde() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <>
      <p data-testid="donde">{pathname}{search}</p>
      <button onClick={() => navigate(-1)}>atrás</button>
    </>
  );
}

/**
 * Monta `ui` con avisos, router en memoria y, si `auth`, el AuthProvider real.
 * `rutas` es un objeto { '/ruta': elemento } con otras rutas del router.
 */
export function montar(ui, { ruta = '/', rutas = {}, auth = true } = {}) {
  const contenido = (
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="*" element={ui} />
        {Object.entries(rutas).map(([path, el]) => <Route key={path} path={path} element={el} />)}
      </Routes>
      <Donde />
    </MemoryRouter>
  );
  return render(
    <NotificationProvider>
      {auth ? <AuthProvider>{contenido}</AuthProvider> : contenido}
      <Avisos />
    </NotificationProvider>
  );
}

/** Espera a la promesa de un servicio dentro de act (no usar findBy* tras montar). */
export const esperarCarga = (mockFn, i = -1) => act(() => mockFn.mock.results.at(i).value);
