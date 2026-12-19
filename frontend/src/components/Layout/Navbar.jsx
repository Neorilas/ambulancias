import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useNotification } from '../../context/NotificationContext.jsx';
import { leerTema, cambiarTema } from '../../utils/tema.js';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { contarPendientes, borrarCola } from '../../utils/colaGasto.js';

const ES_PRE = import.meta.env.VITE_APP_ENV === 'pre';

export default function Navbar({ onMenuToggle }) {
  const { user, logout } = useAuth();
  const { notify } = useNotification();
  const navigate   = useNavigate();
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [tema, setTema] = useState(leerTema);
  const oscuro = tema === 'oscuro';

  // Tandas de material gastado sin enviar (v67): se avisa antes de salir,
  // porque al cerrar sesión se pierden (la cola es de este usuario).
  const [avisoPendientes, setAvisoPendientes] = useState(0);
  const salir = async () => {
    const id = user?.id;
    setAvisoPendientes(0);
    await logout();
    borrarCola(id);
    notify.success('Sesión cerrada');
    navigate('/login');
  };
  const handleLogout = () => {
    const n = contarPendientes(user?.id);
    if (n > 0) setAvisoPendientes(n);
    else salir();
  };

  const initials = user
    ? `${user.nombre?.[0] || ''}${user.apellidos?.[0] || ''}`.toUpperCase()
    : '?';

  return (
    <>
    <header className="bg-primary-600 text-white shadow-lg sticky top-0 z-30 safe-top safe-x">
      <div className="flex items-center h-12 px-4 gap-3">
        {/* Hamburger (móvil) */}
        <button
          onClick={onMenuToggle}
          className="p-2 rounded-lg hover:bg-white/10 transition-colors lg:hidden"
          aria-label="Abrir menú"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        </button>

        {/* Logo */}
        <Link to="/dashboard" className="flex items-center gap-2 font-bold text-lg tracking-tight">
          <img
            src={`${import.meta.env.BASE_URL}logo-vapss-compact.svg`}
            alt="V.A.P. Servicios Sanitarios"
            className="h-6 object-contain brightness-0 invert"
          />
        </Link>

        {/* PRE y produccion se sirven del mismo dominio y con el mismo diseño.
            Sin una marca visible es cuestión de tiempo que alguien dé por buena
            una prueba hecha contra el entorno equivocado — o al revés. */}
        {ES_PRE && (
          <span
            className="px-2 py-0.5 rounded bg-amber-400 text-amber-950 text-[11px] font-bold tracking-widest uppercase"
            title="Entorno de pruebas — los datos no son los del cliente"
          >
            Pre
          </span>
        )}

        <div className="flex-1" />

        {/* Tema: aquí y no en el menú lateral porque en el móvil el menú
            está plegado y habría que abrirlo para cambiarlo */}
        <button
          type="button"
          onClick={() => setTema(cambiarTema(oscuro ? 'claro' : 'oscuro'))}
          className="p-2 rounded-lg hover:bg-white/10 transition-colors"
          aria-pressed={oscuro}
          aria-label="Tema oscuro"
          title={oscuro ? 'Pasar a tema claro' : 'Pasar a tema oscuro'}
        >
          {oscuro ? (
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <circle cx="12" cy="12" r="4" strokeWidth={2} />
              <path strokeLinecap="round" strokeWidth={2} d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </svg>
          ) : (
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          )}
        </button>

        {/* Avatar + menú usuario */}
        <div className="relative">
          <button
            onClick={() => setShowUserMenu(v => !v)}
            className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-white/10 transition-colors"
          >
            <div className="w-[26px] h-[26px] rounded-full bg-white/20 flex items-center justify-center text-[11px] font-semibold tracking-wide">
              {initials}
            </div>
            <span className="hidden sm:block text-[13px] font-medium max-w-24 truncate">
              {user?.nombre}
            </span>
          </button>

          {showUserMenu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowUserMenu(false)} />
              <div className="absolute right-0 top-full mt-2 w-56 bg-superficie rounded-lg shadow-lg border border-neutral-200 z-20 py-1 animate-slide-up">
                <div className="px-4 py-3 border-b border-neutral-100">
                  <p className="font-medium text-neutral-900 text-sm">{user?.nombre} {user?.apellidos}</p>
                  <p className="text-xs text-neutral-500 mt-0.5 font-mono">@{user?.username}</p>
                  <div className="flex flex-wrap gap-1 mt-2">
                    {user?.roles?.map(r => (
                      <span key={r} className="badge-gray">{r}</span>
                    ))}
                  </div>
                </div>
                <Link
                  to="/perfil"
                  onClick={() => setShowUserMenu(false)}
                  className="block w-full px-4 py-2.5 text-left text-sm text-neutral-700 hover:bg-neutral-50"
                >
                  Mi perfil
                </Link>
                <button
                  onClick={() => { setShowUserMenu(false); handleLogout(); }}
                  className="w-full px-4 py-2.5 text-left text-sm text-bad-600 hover:bg-bad-50 border-t border-neutral-100"
                >
                  Cerrar sesión
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
    <ConfirmDialog
        isOpen={avisoPendientes > 0}
        onClose={() => setAvisoPendientes(0)}
        onConfirm={salir}
        title="Hay material sin enviar"
        message={`Tienes ${avisoPendientes === 1 ? 'una tanda' : `${avisoPendientes} tandas`} de material gastado guardada${avisoPendientes === 1 ? '' : 's'} en el móvil sin enviar. Si cierras sesión, se perderán. Espera a tener conexión para que se envíen.`}
        confirmText="Cerrar sesión igual"
        cancelText="Esperar"
        danger
      />
    </>
  );
}
