import React, { useEffect, useMemo, useState } from 'react';
import { usersService } from '../../services/users.service.js';
import { candidatosChat, claveConversacion, contadorChat, vistaPrevia } from '../../utils/chat.js';
import { formatDate, formatDateTimeShort } from '../../utils/dateUtils.js';

function Fila({ c, activa, vista, onElegir }) {
  const titulo = c.titulo || (c.tipo === 'administracion' ? 'Administración' : 'Chat');
  const badge = contadorChat(c.no_leidos);
  const um = c.ultimo_mensaje;
  return (
    <li>
      <button
        type="button"
        onClick={() => onElegir(c)}
        aria-current={activa ? 'true' : undefined}
        className={`w-full text-left px-4 py-3 border-b border-neutral-100 flex items-start gap-3
          ${activa ? 'bg-primary-50' : 'hover:bg-neutral-50'}`}
      >
        <div className="flex-1 min-w-0">
          <p className={`text-[15px] leading-tight truncate ${c.no_leidos > 0 ? 'font-bold' : 'font-semibold'} text-neutral-900`}>
            {titulo}
            {c.tipo === 'administracion' && c.empleado_activo === false && (
              <span className="ml-1.5 text-xs font-normal text-neutral-500">(baja)</span>
            )}
          </p>
          {c.tipo === 'trabajo' && c.fecha_inicio && (
            <p className="text-xs font-mono text-neutral-500 mt-0.5">
              {formatDateTimeShort(c.fecha_inicio)}{c.fecha_fin ? ` → ${formatDateTimeShort(c.fecha_fin)}` : ''}
            </p>
          )}
          <p className="text-sm text-neutral-600 truncate mt-0.5">
            {um ? <>{um.autor ? `${um.autor}: ` : ''}{vistaPrevia(um.texto)}</> : <span className="text-neutral-400">Sin mensajes</span>}
          </p>
          {vista === 'archivados' && c.se_borra_at && (
            <p className="text-xs text-neutral-500 mt-0.5">
              Solo lectura · se borra el <span className="font-mono">{formatDate(c.se_borra_at)}</span>
            </p>
          )}
        </div>
        <div className="shrink-0 flex flex-col items-end gap-1">
          {um?.created_at && <span className="text-[11px] font-mono text-neutral-400">{formatDateTimeShort(um.created_at)}</span>}
          {badge && (
            <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-bad-600 text-white text-[11px] font-semibold leading-5 text-center font-mono"
              aria-label={`${badge} sin leer`}>
              {badge}
            </span>
          )}
        </div>
      </button>
    </li>
  );
}

/**
 * Buscador para abrir el chat individual de cualquier usuario activo
 * (Administración), también el de otro administrador; uno mismo no sale:
 * su chat va fijo arriba de la lista.
 */
function NuevoChat({ onEmpleado, yoId }) {
  const [usuarios, setUsuarios] = useState(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    if (!q || usuarios) return;
    usersService.list({ limit: 300 })
      .then(r => setUsuarios(candidatosChat(r.data, yoId)))
      .catch(() => setUsuarios([]));
  }, [q, usuarios, yoId]);

  const coincidencias = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t || !usuarios) return [];
    return usuarios
      .filter(u => `${u.nombre} ${u.apellidos || ''}`.toLowerCase().includes(t))
      .slice(0, 8);
  }, [q, usuarios]);

  return (
    <div className="px-3 py-2 border-b border-neutral-100">
      <input
        type="search"
        className="input"
        placeholder="Escribir a un empleado…"
        aria-label="Buscar empleado para iniciar un chat"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {q.trim() && usuarios && (
        <ul className="mt-1 border border-neutral-200 rounded-md overflow-hidden bg-superficie">
          {coincidencias.length === 0 && <li className="px-3 py-2 text-sm text-neutral-500">Ningún empleado coincide</li>}
          {coincidencias.map(u => (
            <li key={u.id}>
              <button type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-neutral-50"
                onClick={() => { setQ(''); onEmpleado(u); }}>
                {u.nombre} {u.apellidos}
                {u.administracion && <span className="ml-1.5 text-xs text-neutral-500">· Administración</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Lista de conversaciones. `vista` solo la usa Administración
 * ('administracion' | 'trabajos' | 'archivados'). `onElegir(fila)` abre la
 * conversación (creándola si todavía no existe); `onEmpleado(usuario)` abre
 * el chat individual con un empleado.
 */
export default function ListaConversaciones({ conversaciones, activaId, vista, esAdmin, yoId, onElegir, onEmpleado }) {
  const vacio = vista === 'archivados' ? 'No hay chats archivados'
    : vista === 'trabajos' ? 'No hay chats de trabajos'
    : 'No hay conversaciones';
  return (
    <div className="flex flex-col min-h-0">
      {esAdmin && vista === 'administracion' && <NuevoChat onEmpleado={onEmpleado} yoId={yoId} />}
      {conversaciones.length === 0 ? (
        <div className="empty"><p className="empty-title">{vacio}</p></div>
      ) : (
        <ul>
          {conversaciones.map(c => (
            <Fila
              key={claveConversacion(c)}
              c={c}
              vista={vista}
              activa={!!c.conversacion_id && c.conversacion_id === activaId}
              onElegir={onElegir}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
