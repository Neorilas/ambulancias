import React, { useLayoutEffect, useRef, useState } from 'react';
import { CHAT_TEXTO_MAX } from '../../utils/constants.js';

// A partir de aquí se enseña cuánto queda
const AVISAR_DESDE = 1800;

/**
 * Caja de escritura del chat. `onEnviar(texto)` devuelve una promesa: si
 * falla, el texto se queda para reintentar; mientras envía, todo deshabilitado.
 * En escritorio Enter envía (Mayús+Enter salta de línea); en pantallas táctiles
 * Enter es salto de línea y se envía con el botón.
 */
export default function CajaMensaje({ onEnviar }) {
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const area = useRef(null);

  // El área crece con el texto, hasta un máximo
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight || 0, 160)}px`;
  }, [texto]);

  const vacio = texto.trim().length === 0;

  const enviar = async () => {
    if (vacio || enviando) return;
    setEnviando(true);
    try {
      await onEnviar(texto.trim());
      setTexto('');
    } catch {
      // el aviso lo da quien llama; el texto se queda
    } finally {
      setEnviando(false);
    }
  };

  const alTeclear = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent?.isComposing) return;
    const tactil = window.matchMedia?.('(pointer: coarse)')?.matches;
    if (tactil) return;
    e.preventDefault();
    enviar();
  };

  return (
    <div className="border-t border-neutral-200 bg-superficie px-3 pt-2 pb-[max(0.5rem,var(--safe-bottom))]">
      <div className="flex items-end gap-2">
        <textarea
          ref={area}
          rows={1}
          className="input flex-1 resize-none"
          placeholder="Escribe un mensaje"
          aria-label="Mensaje"
          value={texto}
          maxLength={CHAT_TEXTO_MAX}
          disabled={enviando}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={alTeclear}
        />
        <button type="button" className="btn-primary" onClick={enviar} disabled={vacio || enviando}>
          {enviando ? 'Enviando…' : 'Enviar'}
        </button>
      </div>
      <div className="flex items-center justify-between mt-1 text-[11px] text-neutral-400">
        <span>No escribas datos de pacientes</span>
        {texto.length >= AVISAR_DESDE && (
          <span className={`font-mono ${texto.length >= CHAT_TEXTO_MAX ? 'text-bad-600' : ''}`}>
            {texto.length}/{CHAT_TEXTO_MAX}
          </span>
        )}
      </div>
    </div>
  );
}
