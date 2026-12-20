import React, { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useFeatures } from '../../context/FeaturesContext.jsx';
import { VERSION_APP } from '../../utils/version.js';
import { reposicionService, EVENTO_REPOSICION } from '../../services/reposicion.service.js';
import { textoContador } from '../../utils/reposicion.js';
import { avisosMedicacionService, EVENTO_MEDICACION } from '../../services/avisosMedicacion.service.js';
import { chatService, EVENTO_CHAT } from '../../services/chat.service.js';
import { contadorChat } from '../../utils/chat.js';
import { CHAT_CONTADOR_MS, PERMISSIONS } from '../../utils/constants.js';

// Cada cuánto se vuelve a preguntar por el material pendiente de reponer,
// además de en cada cambio de pantalla y al marcar «Repuesto».
const REPOSICION_CADA_MS = 2 * 60 * 1000;

/**
 * Cuántos cierres con gasto de material quedan sin reponer (§2.11). Solo
 * pregunta si la entrada se ve; si falla, sin contador (no es un error que
 * deba ver nadie).
 */
function usePendientesReposicion(activo) {
  const { pathname } = useLocation();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!activo) { setN(0); return undefined; }
    let vivo = true;
    const pedir = () => reposicionService.pendientes().then(v => { if (vivo) setN(v); }).catch(() => {});
    pedir();
    const t = setInterval(pedir, REPOSICION_CADA_MS);
    const alCambiar = (e) => setN(e.detail.pendientes);
    window.addEventListener(EVENTO_REPOSICION, alCambiar);
    return () => { vivo = false; clearInterval(t); window.removeEventListener(EVENTO_REPOSICION, alCambiar); };
  }, [activo, pathname]);
  return n;
}

/**
 * Medicación caducada + descartes y mínimos sin reponer (§2.13): el contador
 * rojo de «Almacén». Solo lo que hay que hacer ya; lo que está por caducar
 * solo sale en la pestaña. Mismo patrón que `usePendientesReposicion`: sondeo
 * cada 2 min, en cada cambio de ruta y tras cada escritura (EVENTO_MEDICACION).
 * Solo pregunta con el permiso; si falla, sin contador.
 */
function useAvisosMedicacion(activo) {
  const { pathname } = useLocation();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!activo) { setN(0); return undefined; }
    let vivo = true;
    const pedir = () => avisosMedicacionService.avisos()
      .then(a => { if (vivo) setN((a.caducados || 0) + (a.pendientes_reponer || 0)); })
      .catch(() => {});
    pedir();
    const t = setInterval(pedir, REPOSICION_CADA_MS);
    window.addEventListener(EVENTO_MEDICACION, pedir);
    return () => { vivo = false; clearInterval(t); window.removeEventListener(EVENTO_MEDICACION, pedir); };
  }, [activo, pathname]);
  return n;
}

/**
 * Mensajes de chat sin leer (§2.12). Es el ÚNICO sondeo de fondo del chat: la
 * página /chat no sondea su lista, se pone al día con el evento que
 * lanza `chatService` al leer o escribir, con el aviso push y al volver a la
 * pestaña. Solo pregunta con la entrada visible y la pestaña a la vista.
 */
function useNoLeidosChat(activo) {
  const { pathname } = useLocation();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!activo) { setN(0); return undefined; }
    let vivo = true;
    let t = null;
    const pedir = () => {
      if (!vivo || document.visibilityState === 'hidden') return;
      chatService.noLeidos().then(v => { if (vivo) setN(v); }).catch((err) => {
        // 403 = flag apagado entre medias (se audita): deja de sondear hasta
        // que cambie la ruta o los flags
        if (err?.response?.status === 403) { vivo = false; clearInterval(t); }
      });
    };
    pedir();
    t = setInterval(pedir, CHAT_CONTADOR_MS);
    const alCambiar = (e) => setN(e.detail.total);
    window.addEventListener(EVENTO_CHAT, alCambiar);
    document.addEventListener('visibilitychange', pedir);
    // El service worker avisa cuando llega un push con la app abierta
    const alMensaje = (e) => { if (e.data?.type === 'AVISO_PUSH') pedir(); };
    navigator.serviceWorker?.addEventListener?.('message', alMensaje);
    return () => {
      vivo = false;
      clearInterval(t);
      window.removeEventListener(EVENTO_CHAT, alCambiar);
      document.removeEventListener('visibilitychange', pedir);
      navigator.serviceWorker?.removeEventListener?.('message', alMensaje);
    };
  }, [activo, pathname]);
  return n;
}

function NavItem({ to, label, end = false, onClick, contador, unidad = ['pendiente', 'pendientes'] }) {
  return (
    <NavLink
      to={to}
      end={end}
      onClick={onClick}
      className={({ isActive }) =>
        `block px-[18px] py-[7px] text-[13.5px] font-medium border-l-2 transition-colors
         ${isActive
           ? 'bg-primary-50 text-primary-700 border-primary-600 font-semibold'
           : 'text-neutral-600 border-transparent hover:bg-neutral-100 hover:text-neutral-900'
         }`
      }
    >
      <span className="flex items-center gap-2">
        <span className="flex-1">{label}</span>
        {contador && (
          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-bad-600 text-white text-[11px] font-semibold leading-5 text-center font-mono"
            aria-label={`${contador} ${contador === '1' ? unidad[0] : unidad[1]}`}>
            {contador}
          </span>
        )}
      </span>
    </NavLink>
  );
}

export default function Sidebar({ isOpen, onClose }) {
  const { hasPermission, isSuperAdmin, canManageUsers, canManageVehicles, canManageTrabajos } = useAuth();
  const { isFeatureEnabled } = useFeatures();

  const closeOnMobile = () => {
    if (window.innerWidth < 1024) onClose?.();
  };

  // Quien no tiene acceso de gestión (permiso `ver_panel_gestion`) solo ve su
  // menú de personal. §6.4 del mapa.
  const privileged = hasPermission(PERMISSIONS.VER_PANEL_GESTION);
  const veReposicion = hasPermission(PERMISSIONS.REPONER_MATERIAL);
  const pendientesReposicion = usePendientesReposicion(veReposicion);
  const veAlmacen = hasPermission(PERMISSIONS.GESTIONAR_ALMACEN);
  const avisosMedicacion = useAvisosMedicacion(veAlmacen);
  const veChat = isFeatureEnabled('menu_chat');
  const noLeidosChat = useNoLeidosChat(veChat);
  const entradaChat = { to: '/chat', label: 'Chat', show: veChat, unidad: ['sin leer', 'sin leer'], contador: contadorChat(noLeidosChat) };

  // Menú declarativo: cada grupo se oculta entero si se queda sin items,
  // así los permisos y los feature flags nunca dejan un título huérfano.
  const groups = privileged
    ? [
        {
          label: null,
          items: [
            { to: '/dashboard', label: 'Dashboard', end: true, show: true },
          ],
        },
        {
          label: 'Operación',
          items: [
            // «Mis trabajos» primero: es la entrada principal (D7). «Mis
            // asignaciones» se queda solo para el superadmin, para consultar
            // las sueltas antiguas.
            { to: '/mis-trabajos',     label: 'Mis trabajos',     show: true },
            entradaChat,
            { to: '/mis-asignaciones', label: 'Mis asignaciones', show: isSuperAdmin() },
          ],
        },
        {
          label: 'Flota',
          items: [
            { to: '/vehiculos',    label: 'Vehículos',    show: canManageVehicles() },
            { to: '/asignaciones', label: 'Asignaciones', show: isSuperAdmin() && canManageTrabajos() },
            { to: '/trabajos',     label: 'Trabajos',     show: true },
            // Por permiso `ver_mapa_flota` (administrador; superadmin por código).
            { to: '/flota',        label: 'Mapa de flota',
              show: hasPermission(PERMISSIONS.VER_MAPA_FLOTA) },
          ],
        },
        {
          label: 'Oficina',
          items: [
            { to: '/presupuestos', label: 'Presupuestos', show: hasPermission(PERMISSIONS.GESTIONAR_PRESUPUESTOS) },
            { to: '/postulantes', label: 'Postulantes', show: hasPermission(PERMISSIONS.VER_POSTULANTES) },
            { to: '/informes', label: 'Informes',   show: hasPermission(PERMISSIONS.VER_INFORMES) },
            { to: '/facturas', label: 'Facturas',   show: hasPermission(PERMISSIONS.VER_FACTURAS) },
          ],
        },
        {
          label: 'Almacén',
          items: [
            { to: '/almacen',  label: 'Almacén',    show: veAlmacen,
              unidad: ['aviso', 'avisos'], contador: textoContador(avisosMedicacion) },
            { to: '/botiquines', label: 'Botiquines', show: hasPermission(PERMISSIONS.GESTIONAR_BOTIQUINES) },
            { to: '/reposicion', label: 'Reposición', show: veReposicion,
              contador: textoContador(pendientesReposicion) },
          ],
        },
        {
          label: 'Administración',
          items: [
            { to: '/usuarios', label: 'Usuarios',   show: canManageUsers() },
            { to: '/alertas',  label: 'Alertas',    show: hasPermission(PERMISSIONS.VER_ALERTAS) },
            { to: '/admin',    label: 'Superadmin', show: isSuperAdmin() },
          ],
        },
      ]
    : [
        {
          label: null,
          items: [
            { to: '/mis-trabajos',     label: 'Mis trabajos',     show: true },
            entradaChat,
          ],
        },
      ];

  const visibleGroups = groups
    .map(g => ({ ...g, items: g.items.filter(i => i.show) }))
    .filter(g => g.items.length > 0);

  return (
    <>
      {/* Overlay para móvil */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-20 lg:hidden backdrop-blur-sm"
          onClick={onClose}
        />
      )}

      {/* Panel lateral */}
      <aside
        className={`fixed top-0 left-0 h-full w-56 bg-menu border-r border-neutral-200 z-30
                    flex flex-col pl-[var(--safe-left)] transition-transform duration-300 ease-out
                    pt-[calc(3rem+var(--safe-top))]
                    ${isOpen ? 'translate-x-0' : '-translate-x-full'}
                    lg:translate-x-0 lg:static lg:z-auto lg:pt-0`}
      >
        <nav className="flex-1 py-3.5 overflow-y-auto">
          {visibleGroups.map((group, gi) => (
            <div key={group.label ?? `g${gi}`}>
              {group.label && (
                <p className="micro px-[18px] pt-3.5 pb-1.5">{group.label}</p>
              )}
              {group.items.map(item => (
                <NavItem
                  key={item.to}
                  to={item.to}
                  label={item.label}
                  end={item.end}
                  contador={item.contador}
                  unidad={item.unidad}
                  onClick={closeOnMobile}
                />
              ))}
            </div>
          ))}
        </nav>

        {/* Footer del sidebar */}
        <div className="px-[18px] py-3.5 pb-[max(0.875rem,var(--safe-bottom))] border-t border-neutral-100">
          <p className="text-[11px] leading-relaxed text-neutral-400">
            V.A.P Servicios Sanitarios<br />
            <span className="font-mono">v{VERSION_APP}</span>
          </p>
        </div>
      </aside>
    </>
  );
}
