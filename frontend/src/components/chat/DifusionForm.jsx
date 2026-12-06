import React, { useEffect, useState } from 'react';
import Modal from '../common/Modal.jsx';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { usersService } from '../../services/users.service.js';
import { chatService } from '../../services/chat.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { CHAT_TEXTO_MAX } from '../../utils/constants.js';
import { destinatariosDifusion, textoDestinatarios } from '../../utils/chat.js';

/**
 * «Mensaje a todos» (solo Administración): un texto que llega al chat
 * individual con Administración de cada usuario activo menos uno mismo,
 * administradores incluidos (10.2.0); sus respuestas caen ahí. Pide
 * confirmación con el número de destinatarios: los usuarios activos menos uno
 * mismo (el backend aplica el mismo criterio).
 */
export default function DifusionForm({ isOpen, onClose, onEnviado }) {
  const { notify } = useNotification();
  const { user } = useAuth();
  const yoId = user?.id;
  const [texto, setTexto] = useState('');
  const [destinatarios, setDestinatarios] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    let vivo = true;
    setDestinatarios(null);
    usersService.list({ limit: 300 })
      .then(r => { if (vivo) setDestinatarios(destinatariosDifusion(r.data, yoId).length); })
      .catch(() => {});
    return () => { vivo = false; };
  }, [isOpen, yoId]);

  const cerrar = () => { if (!enviando) { setConfirmando(false); onClose(); } };

  const enviar = async () => {
    setEnviando(true);
    try {
      const n = await chatService.difundir(texto.trim());
      notify.success(`Mensaje enviado a ${n} ${n === 1 ? 'persona' : 'personas'}`);
      setTexto('');
      setConfirmando(false);
      onEnviado?.();
      onClose();
    } catch (err) {
      setConfirmando(false);
      notify.error(err.response?.data?.message || 'No se pudo enviar el mensaje a todos');
    } finally {
      setEnviando(false);
    }
  };

  const aviso = textoDestinatarios(destinatarios);

  return (
    <>
      <Modal
        isOpen={isOpen && !confirmando}
        onClose={cerrar}
        title="Mensaje a todos"
        footer={
          <>
            <button type="button" className="btn-secondary w-full sm:w-auto" onClick={cerrar}>Cancelar</button>
            <button type="button" className="btn-primary w-full sm:w-auto"
              onClick={() => setConfirmando(true)} disabled={!texto.trim()}>
              Enviar a todos
            </button>
          </>
        }
      >
        <p className="text-sm text-neutral-600 mb-2">
          Lo recibe cada usuario activo, también los administradores, en su chat con Administración; sus respuestas llegan ahí.
        </p>
        <textarea
          className="input w-full"
          rows={5}
          maxLength={CHAT_TEXTO_MAX}
          placeholder="Escribe el mensaje"
          aria-label="Mensaje para todos"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <div className="flex items-center justify-between mt-1 text-xs text-neutral-500">
          <span data-testid="difusion-destinatarios">{aviso}</span>
          <span className="font-mono">{texto.length}/{CHAT_TEXTO_MAX}</span>
        </div>
        <p className="text-[11px] text-neutral-400 mt-2">No escribas datos de pacientes</p>
      </Modal>

      <ConfirmDialog
        isOpen={isOpen && confirmando}
        onClose={() => setConfirmando(false)}
        onConfirm={enviar}
        loading={enviando}
        title="¿Enviar a todos?"
        message={`${aviso ? `${aviso}. ` : ''}No se puede deshacer.`}
        confirmText="Enviar"
      />
    </>
  );
}
