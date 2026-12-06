import React, { useEffect, useRef, useState } from 'react';
import { chatService } from '../../services/chat.service.js';

/**
 * «N participantes» en la cabecera de una conversación (§2.12). Ocupa una
 * línea; al pulsarlo despliega la lista debajo de la cabecera, con altura
 * tope para que en el móvil no se coma los mensajes. La lista la da el
 * backend ya recortada (el empleado ve «Administración», nunca nombres de
 * admins). Se pide al abrir la conversación y otra vez al desplegarla, por si
 * ha cambiado el personal del trabajo. Sin acceso o con error, no se pinta.
 */
export function useParticipantes(id, activo) {
  const [lista, setLista] = useState(null);
  const [abierto, setAbierto] = useState(false);
  const idActual = useRef(id);
  idActual.current = id;

  useEffect(() => {
    setLista(null);
    setAbierto(false);
    if (!activo) return undefined;
    let vivo = true;
    chatService.participantes(id)
      .then((l) => { if (vivo) setLista(l); })
      .catch(() => { if (vivo) setLista(null); });
    return () => { vivo = false; };
  }, [id, activo]);

  const alternar = () => {
    if (!abierto) {
      // Si entretanto se cambia de conversación, la respuesta tardía no pisa la lista
      const pedido = id;
      chatService.participantes(pedido)
        .then((l) => { if (idActual.current === pedido) setLista(l); })
        .catch(() => {});
    }
    setAbierto(!abierto);
  };

  return { lista, abierto, alternar };
}

export const textoParticipantes = (n) => `${n} participante${n === 1 ? '' : 's'}`;

export function BotonParticipantes({ lista, abierto, onClick }) {
  if (!lista) return null;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={abierto}
      aria-controls="chat-participantes"
      className="shrink-0 text-xs text-primary-700 hover:underline px-1"
    >
      {textoParticipantes(lista.length)} {abierto ? '▴' : '▾'}
    </button>
  );
}

export function ListaParticipantes({ lista, abierto }) {
  if (!lista || !abierto) return null;
  return (
    <ul
      id="chat-participantes"
      aria-label="Participantes"
      className="max-h-48 overflow-y-auto border-b border-neutral-200 bg-neutral-50 px-3 py-1.5 divide-y divide-neutral-200"
    >
      {lista.map((p, i) => (
        <li key={`${p.id ?? 'adm'}-${i}`} className="py-1.5 text-sm flex items-baseline gap-2 min-w-0">
          <span className={`truncate ${p.administracion ? 'font-semibold text-primary-700' : 'text-neutral-900'}`}>
            {p.nombre}{p.tu && <span className="text-neutral-500"> (tú)</span>}
          </span>
          {p.detalle && <span className="ml-auto shrink-0 text-xs text-neutral-500 truncate max-w-[55%]">{p.detalle}</span>}
        </li>
      ))}
    </ul>
  );
}
