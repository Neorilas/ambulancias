/**
 * pages/chat/Chat.jsx
 *
 * Chat de los trabajos y con Administración (§2.12). Personal: «Administración»
 * fija arriba y sus trabajos abiertos. Administración (administrador, gestor,
 * superadmin): pestañas Individuales · Trabajos · Archivados y «Mensaje a todos».
 * Un administrador también es empleado (10.2.0): su propio chat con
 * Administración va fijo arriba de «Individuales» y recibe las difusiones.
 *
 * Escritorio: dos columnas. Móvil: la lista, y la conversación a pantalla
 * completa en `?c=<id>` (`usePanelEnUrl`): el «atrás» del móvil vuelve a la lista.
 * La pestaña va en la URL (`?vista=`).
 *
 * La lista NO se sondea cada minuto (el único sondeo de fondo es el contador
 * del menú): se recarga al montar, al cambiar de pestaña, al volver a la
 * pestaña del navegador, con un aviso push y cuando el total de no leídos
 * cambia (`EVENTO_CHAT`).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { useNotification } from '../../context/NotificationContext.jsx';
import { chatService, EVENTO_CHAT } from '../../services/chat.service.js';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import ListaConversaciones from '../../components/chat/ListaConversaciones.jsx';
import Conversacion from '../../components/chat/Conversacion.jsx';
import DifusionForm from '../../components/chat/DifusionForm.jsx';
import { useEstadoEnUrl, usePanelEnUrl } from '../../hooks/useNavegacion.js';
import { PERMISSIONS } from '../../utils/constants.js';

const PESTANAS = [
  { id: 'administracion', label: 'Individuales' },
  { id: 'trabajos',       label: 'Trabajos' },
  { id: 'archivados',     label: 'Archivados' },
];
const VISTAS = PESTANAS.map(p => p.id);

export default function Chat() {
  const { user, hasPermission } = useAuth();
  const { notify } = useNotification();
  const esAdmin = hasPermission(PERMISSIONS.CHAT_ADMINISTRACION);

  const [url, cambiarUrl] = useEstadoEnUrl({ vista: 'administracion' });
  const vista = esAdmin ? (VISTAS.includes(url.vista) ? url.vista : 'administracion') : undefined;

  const [conversaciones, setConversaciones] = useState(null);
  const [error, setError] = useState(false);
  const [difusion, setDifusion] = useState(false);

  // Solo vale la respuesta de la última petición: si se cambia de pestaña con
  // una lista en camino, la lenta pisaría a la nueva.
  const peticion = useRef(0);
  const cargar = useCallback(async () => {
    const n = ++peticion.current;
    try {
      const lista = await chatService.listar(vista);
      if (n !== peticion.current) return;
      setConversaciones(lista);
      setError(false);
    } catch {
      if (n === peticion.current) setError(true);
    }
  }, [vista]);

  const [abierta, abrirPanel, cerrarPanel] = usePanelEnUrl('c', { alCerrar: () => cargar() });
  const abiertaId = Number(abierta) || null;

  // Al montar y al cambiar de pestaña
  useEffect(() => { setConversaciones(null); cargar(); }, [cargar]);

  // Volver a la pestaña, aviso push y cambio del total de no leídos
  const ultimoTotal = useRef(null);
  useEffect(() => {
    const alVolver = () => { if (document.visibilityState === 'visible') cargar(); };
    document.addEventListener('visibilitychange', alVolver);
    const alMensaje = (e) => { if (e.data?.type === 'AVISO_PUSH') cargar(); };
    navigator.serviceWorker?.addEventListener?.('message', alMensaje);
    const alTotal = (e) => {
      const total = e.detail?.total;
      // Sin total conocido (primer evento) se recarga: no se sabe si cambió
      if (total !== ultimoTotal.current) cargar();
      ultimoTotal.current = total;
    };
    window.addEventListener(EVENTO_CHAT, alTotal);
    return () => {
      document.removeEventListener('visibilitychange', alVolver);
      navigator.serviceWorker?.removeEventListener?.('message', alMensaje);
      window.removeEventListener(EVENTO_CHAT, alTotal);
    };
  }, [cargar]);

  const abrirConId = (promesa) => promesa
    .then(id => abrirPanel(id))
    .catch((err) => {
      notify.error(err.response?.status === 404
        ? 'No tienes acceso a este chat'
        : (err.response?.data?.message || 'No se pudo abrir el chat'));
    });

  const elegir = (c) => {
    if (c.conversacion_id) { abrirPanel(c.conversacion_id); return; }
    // Aún sin conversación: se crea al abrirla
    abrirConId(c.tipo === 'trabajo'
      ? chatService.abrirTrabajo(c.trabajo_id)
      : chatService.abrirAdministracion(esAdmin ? c.empleado_id : undefined));
  };

  const elegirEmpleado = (u) => abrirConId(chatService.abrirAdministracion(u.id));

  return (
    <div className="animate-fade-in space-y-3">
      <div className="flex items-center gap-3">
        <h1 className="text-[19px] font-semibold text-neutral-900 flex-1">Chat</h1>
        {esAdmin && (
          <button type="button" className="btn-secondary text-sm" onClick={() => setDifusion(true)}>
            Mensaje a todos
          </button>
        )}
      </div>

      {esAdmin && (
        <div role="tablist" aria-label="Tipo de chat" className="flex gap-2">
          {PESTANAS.map(p => (
            <button key={p.id} type="button" role="tab" aria-selected={vista === p.id}
              onClick={() => cambiarUrl({ vista: p.id, c: '' })}
              className={`px-3 py-1 rounded-full border text-sm ${vista === p.id ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
              {p.label}
            </button>
          ))}
        </div>
      )}

      <div className="card p-0 overflow-hidden lg:grid lg:grid-cols-[22rem_1fr] h-[calc(100dvh-11rem)] min-h-[24rem]">
        <section aria-label="Conversaciones"
          className={`${abiertaId ? 'hidden lg:block' : 'block'} h-full overflow-y-auto lg:border-r border-neutral-200`}>
          {error && (
            <div className="empty" role="alert">
              <p className="empty-title">No se pudieron cargar los chats</p>
              <button type="button" className="btn-secondary mt-3" onClick={cargar}>Reintentar</button>
            </div>
          )}
          {!error && conversaciones === null && <PageLoading />}
          {!error && conversaciones !== null && (
            <ListaConversaciones
              conversaciones={conversaciones}
              activaId={abiertaId}
              vista={vista}
              esAdmin={esAdmin}
              yoId={user?.id}
              onElegir={elegir}
              onEmpleado={elegirEmpleado}
            />
          )}
        </section>

        <section aria-label="Conversación" className={`${abiertaId ? 'block' : 'hidden lg:flex'} h-full min-h-0 lg:flex-col`}>
          {abiertaId ? (
            <Conversacion key={abiertaId} id={abiertaId} onVolver={cerrarPanel} onNovedades={cargar} />
          ) : (
            <div className="empty m-auto"><p className="empty-title">Elige una conversación</p></div>
          )}
        </section>
      </div>

      {esAdmin && (
        <DifusionForm
          isOpen={difusion}
          onClose={() => setDifusion(false)}
          onEnviado={cargar}
        />
      )}
    </div>
  );
}
