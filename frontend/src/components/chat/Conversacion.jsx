import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chatService } from '../../services/chat.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import CajaMensaje from './CajaMensaje.jsx';
import { useParticipantes, BotonParticipantes, ListaParticipantes } from './Participantes.jsx';
import { CHAT_SONDEO_MS } from '../../utils/constants.js';
import { agruparPorDia, unirMensajes, ultimoId } from '../../utils/chat.js';
import { formatDate, formatHora } from '../../utils/dateUtils.js';

/**
 * Una conversación abierta (§2.12). Pide mensajes nuevos cada 10 s con
 * `despues=<último id>` solo con la pestaña visible, y en el acto con un push
 * (`AVISO_PUSH` del service worker) o al volver a la pestaña. Para de sondear
 * con 404 (ya no tiene acceso) y con 409. Marca leído al abrir y cuando llegan
 * mensajes con la conversación a la vista.
 */
export default function Conversacion({ id, onVolver, onNovedades }) {
  // La lista de la izquierda no se sondea: se avisa a la página cuando hay
  // mensajes nuevos (enviados o recibidos) para que refresque la vista previa.
  const avisarNovedades = useRef(onNovedades);
  avisarNovedades.current = onNovedades;
  const { notify } = useNotification();
  const [mensajes, setMensajes] = useState([]);
  const [info, setInfo] = useState(null);
  const [hayMas, setHayMas] = useState(false);
  const [estado, setEstado] = useState('cargando'); // cargando | ok | sin-acceso | error
  const [cargandoMas, setCargandoMas] = useState(false);

  const ref = useRef({ mensajes: [], parado: false, leidoHasta: 0, pidiendo: false });
  // Desplazamiento (ver el efecto de abajo). `scroll` es la caja que desplaza;
  // `pegado` dice si el usuario está abajo del todo; `siguiente` es qué hacer
  // con el scroll en el próximo pintado de mensajes: 'inicio' (abrir: al
  // fondo), 'propio' (he enviado: al fondo), 'nuevos' (llegan por el sondeo:
  // al fondo solo si ya estaba abajo) o 'anteriores' (conservar la posición).
  const scroll = useRef(null);
  const pegado = useRef(true);
  const siguiente = useRef('inicio');
  const antesDeCargar = useRef(null);
  const [hayNuevos, setHayNuevos] = useState(false);

  const marcarLeido = useCallback((lista) => {
    const hasta = ultimoId(lista);
    if (!hasta || hasta <= ref.current.leidoHasta || document.visibilityState === 'hidden') return;
    ref.current.leidoHasta = hasta;
    chatService.leido(id, hasta).catch(() => { ref.current.leidoHasta = 0; });
  }, [id]);

  const sinAcceso = useCallback(() => {
    ref.current.parado = true;
    setEstado('sin-acceso');
  }, []);

  // Carga inicial (y al cambiar de conversación)
  useEffect(() => {
    ref.current = { mensajes: [], parado: false, leidoHasta: 0, pidiendo: false };
    siguiente.current = 'inicio';
    pegado.current = true;
    setHayNuevos(false);
    setMensajes([]); setInfo(null); setHayMas(false); setEstado('cargando');
    let vivo = true;
    chatService.mensajes(id)
      .then((d) => {
        if (!vivo) return;
        ref.current.mensajes = d.mensajes || [];
        setMensajes(ref.current.mensajes);
        setInfo(d.conversacion || null);
        setHayMas(!!d.hay_mas);
        setEstado('ok');
        marcarLeido(ref.current.mensajes);
      })
      .catch((err) => {
        if (!vivo) return;
        if (err.response?.status === 404) sinAcceso();
        else setEstado('error');
      });
    return () => { vivo = false; };
  }, [id, marcarLeido, sinAcceso]);

  // Sondeo de mensajes nuevos
  const pedirNuevos = useCallback(async () => {
    const r = ref.current;
    if (r.parado || r.pidiendo || document.visibilityState === 'hidden') return;
    r.pidiendo = true;
    try {
      const d = await chatService.mensajes(id, { despues: ultimoId(r.mensajes) });
      if (d.mensajes?.length) {
        if (siguiente.current !== 'inicio') siguiente.current = 'nuevos';
        r.mensajes = unirMensajes(r.mensajes, d.mensajes);
        setMensajes(r.mensajes);
        marcarLeido(r.mensajes);
        avisarNovedades.current?.();
      }
    } catch (err) {
      const s = err.response?.status;
      if (s === 404) sinAcceso();
      // 409 cerrado; 401/403 sin sesión o con el flag menu_chat apagado (cada
      // 403 se audita: reintentar llenaría audit_logs cada 10 s)
      else if (s === 409 || s === 401 || s === 403) r.parado = true;
      // lo demás (sin red, 5xx): el siguiente ciclo lo reintenta
    } finally {
      r.pidiendo = false;
    }
  }, [id, marcarLeido, sinAcceso]);

  useEffect(() => {
    if (estado !== 'ok') return undefined;
    const t = setInterval(pedirNuevos, CHAT_SONDEO_MS);
    const alVolver = () => { if (document.visibilityState === 'visible') { pedirNuevos(); marcarLeido(ref.current.mensajes); } };
    document.addEventListener('visibilitychange', alVolver);
    const alMensaje = (e) => { if (e.data?.type === 'AVISO_PUSH') pedirNuevos(); };
    navigator.serviceWorker?.addEventListener?.('message', alMensaje);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', alVolver);
      navigator.serviceWorker?.removeEventListener?.('message', alMensaje);
    };
  }, [estado, pedirNuevos, marcarLeido]);

  const alFondo = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    pegado.current = true;
    setHayNuevos(false);
  }, []);

  // Coloca el scroll ANTES de pintar (useLayoutEffect: sin salto visible).
  // Trampa: este efecto corre también con la lista vacía del montaje, cuando
  // aún no hay caja de scroll; la orden 'inicio' no se gasta hasta que la caja
  // existe. Así se perdía antes y el chat se abría arriba del todo.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || estado !== 'ok') return;
    const orden = siguiente.current;
    siguiente.current = null;
    if (orden === 'inicio' || orden === 'propio') alFondo();
    else if (orden === 'anteriores' && antesDeCargar.current) {
      const { alto, top } = antesDeCargar.current;
      el.scrollTop = el.scrollHeight - alto + top;
      antesDeCargar.current = null;
    } else if (orden === 'nuevos') {
      if (pegado.current) alFondo();
      else setHayNuevos(true);
    }
  }, [mensajes, estado, alFondo]);

  // Si la caja encoge estando abajo (se abre el teclado en Android, crece el
  // texto que se escribe, se abre la lista de participantes) o el teclado del
  // iPhone cambia el viewport visual, se sigue abajo: si no, el último mensaje
  // queda tapado.
  useEffect(() => {
    const el = scroll.current;
    if (!el || estado !== 'ok') return undefined;
    const seguir = () => { if (pegado.current) el.scrollTop = el.scrollHeight; };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(seguir) : null;
    ro?.observe(el);
    window.visualViewport?.addEventListener('resize', seguir);
    return () => {
      ro?.disconnect();
      window.visualViewport?.removeEventListener('resize', seguir);
    };
  }, [estado]);

  const alDesplazar = () => {
    const el = scroll.current;
    if (!el) return;
    pegado.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (pegado.current) setHayNuevos(false);
  };

  const cargarAnteriores = async () => {
    const primero = ref.current.mensajes[0]?.id;
    if (!primero) return;
    setCargandoMas(true);
    try {
      const d = await chatService.mensajes(id, { antes: primero });
      const el = scroll.current;
      if (el) antesDeCargar.current = { alto: el.scrollHeight, top: el.scrollTop };
      siguiente.current = 'anteriores';
      ref.current.mensajes = unirMensajes(ref.current.mensajes, d.mensajes);
      setMensajes(ref.current.mensajes);
      setHayMas(!!d.hay_mas);
    } catch (err) {
      if (err.response?.status === 404) sinAcceso();
      else notify.error('No se pudieron cargar los mensajes anteriores');
    } finally {
      setCargandoMas(false);
    }
  };

  const enviar = async (texto) => {
    try {
      const m = await chatService.enviar(id, texto);
      siguiente.current = 'propio';
      ref.current.mensajes = unirMensajes(ref.current.mensajes, [m]);
      setMensajes(ref.current.mensajes);
      ref.current.leidoHasta = Math.max(ref.current.leidoHasta, m.id);
      avisarNovedades.current?.();
    } catch (err) {
      const s = err.response?.status;
      if (s === 404) sinAcceso();
      else if (s === 409) {
        ref.current.parado = true;
        setInfo((i) => ({ ...(i || {}), puede_escribir: false, solo_lectura: true }));
        notify.error(err.response?.data?.message || 'El trabajo está cerrado: el chat es de solo lectura');
      } else {
        notify.error(err.response?.data?.message || 'No se pudo enviar el mensaje. Inténtalo de nuevo.');
      }
      throw err;
    }
  };

  const participantes = useParticipantes(id, estado === 'ok');

  const grupos = useMemo(() => agruparPorDia(mensajes), [mensajes]);

  return (
    <div className="flex flex-col h-full min-h-0 bg-superficie" data-testid="conversacion">
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-neutral-200">
        <button type="button" onClick={onVolver} className="btn-ghost btn-icon lg:hidden" aria-label="Volver a la lista">‹</button>
        <h2 className="flex-1 min-w-0 truncate text-[15px] font-semibold text-neutral-900">
          {info?.titulo || 'Chat'}
        </h2>
        <BotonParticipantes lista={participantes.lista} abierto={participantes.abierto} onClick={participantes.alternar} />
      </div>
      <ListaParticipantes lista={participantes.lista} abierto={participantes.abierto} />

      {estado === 'cargando' && <PageLoading />}

      {estado === 'sin-acceso' && (
        <div className="empty" role="alert">
          <p className="empty-title">Ya no tienes acceso a este chat</p>
          <button type="button" className="btn-secondary mt-3" onClick={onVolver}>Volver a la lista</button>
        </div>
      )}

      {estado === 'error' && (
        <div className="empty" role="alert">
          <p className="empty-title">No se pudo cargar el chat</p>
          <p className="empty-hint">Comprueba la conexión y vuelve a intentarlo</p>
        </div>
      )}

      {estado === 'ok' && (
        <>
          <div className="relative flex-1 min-h-0 flex flex-col">
          <div ref={scroll} onScroll={alDesplazar} data-testid="mensajes"
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 py-3 space-y-3">
            {hayMas && (
              <div className="text-center">
                <button type="button" className="btn-secondary text-xs" onClick={cargarAnteriores} disabled={cargandoMas}>
                  {cargandoMas ? 'Cargando…' : 'Cargar anteriores'}
                </button>
              </div>
            )}
            {mensajes.length === 0 && (
              <p className="text-center text-sm text-neutral-500 py-8">Todavía no hay mensajes</p>
            )}
            {grupos.map(g => (
              <div key={g.dia} className="space-y-1.5">
                <p className="micro text-center">{g.etiqueta}</p>
                {g.mensajes.map(m => (
                  <div key={m.id} className={`flex ${m.propio ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] rounded-lg px-3 py-1.5 text-sm
                      ${m.propio ? 'bg-primary-50 text-neutral-900' : 'bg-neutral-100 text-neutral-900'}`}>
                      {!m.propio && m.autor && <p className="text-xs font-semibold text-primary-700">{m.autor}</p>}
                      {m.difusion && <p className="text-[11px] uppercase tracking-wide text-neutral-500">Mensaje a todos</p>}
                      <p className="whitespace-pre-wrap break-words">{m.texto}</p>
                      <p className="text-[11px] font-mono text-neutral-400 text-right mt-0.5">{formatHora(m.created_at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
          {hayNuevos && (
            <button type="button" onClick={alFondo}
              className="absolute bottom-3 left-1/2 -translate-x-1/2 btn-primary text-xs rounded-full shadow-md">
              Mensajes nuevos ↓
            </button>
          )}
          </div>

          {info?.puede_escribir === false || info?.solo_lectura ? (
            <div className="px-4 py-2.5 bg-neutral-100 border-t border-neutral-200 text-sm text-neutral-600" role="status">
              {info.solo_lectura && info.tipo === 'trabajo'
                ? <>Trabajo cerrado: solo lectura{info.se_borra_at && <> · se borra el <span className="font-mono">{formatDate(info.se_borra_at)}</span></>}</>
                : (info.motivo_solo_lectura || 'No se puede escribir en este chat')}
            </div>
          ) : (
            <CajaMensaje onEnviar={enviar} />
          )}
        </>
      )}
    </div>
  );
}
