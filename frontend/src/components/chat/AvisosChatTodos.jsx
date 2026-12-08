/**
 * components/chat/AvisosChatTodos.jsx
 * Tarjeta del perfil «Avisos del chat» (§2.12, v63): solo Administración.
 *
 * Encendida, al administrador le llega el push de TODOS los chats: los de
 * trabajos de los que no es miembro y las respuestas de otros administradores
 * en los chats individuales. Apagada, solo los suyos (los de sus trabajos y
 * los mensajes de los empleados a Administración, que llegan siempre).
 *
 * Es del usuario, no del dispositivo: vale para todos sus teléfonos, siempre
 * que tengan los avisos push activados. Si el backend contesta 403/404 (chat
 * apagado) o `disponible: false`, la tarjeta no se pinta.
 */

import React, { useEffect, useState } from 'react';
import { chatService } from '../../services/chat.service.js';

export default function AvisosChatTodos() {
  const [estado, setEstado] = useState('cargando'); // cargando | ok | oculto
  const [activo, setActivo] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let vivo = true;
    chatService.preferencias()
      .then((p) => {
        if (!vivo) return;
        if (!p?.disponible) { setEstado('oculto'); return; }
        setActivo(!!p.avisos_todos);
        setEstado('ok');
      })
      .catch(() => { if (vivo) setEstado('oculto'); });
    return () => { vivo = false; };
  }, []);

  if (estado !== 'ok') return null;

  const cambiar = async (e) => {
    const nuevo = e.target.checked;
    setGuardando(true);
    setError('');
    try {
      const p = await chatService.guardarPreferencias(nuevo);
      setActivo(!!p.avisos_todos);
    } catch (err) {
      setError(err?.response?.data?.message || 'No se ha podido guardar. Inténtalo de nuevo.');
    } finally {
      setGuardando(false);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <h2 className="text-[15px] font-semibold text-neutral-900">Avisos del chat</h2>
      </div>
      <label className="flex items-start gap-3 min-h-[48px] cursor-pointer">
        <input
          type="checkbox" className="w-5 h-5 shrink-0 mt-0.5"
          checked={activo} disabled={guardando} onChange={cambiar}
        />
        <span>
          <span className="block text-neutral-900">Recibir los avisos de todos los chats</span>
          <span className="hint block mt-0.5">
            También los de trabajos en los que no estás y las respuestas de otros
            administradores. Sin marcar, solo te llegan los tuyos. Vale para todos
            tus dispositivos con los avisos activados.
          </span>
        </span>
      </label>
      {error && <p className="text-sm text-bad-600 mt-2" role="alert">{error}</p>}
    </section>
  );
}
