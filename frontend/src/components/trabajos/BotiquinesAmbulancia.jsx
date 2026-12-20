import React, { useState } from 'react';
import Modal from '../common/Modal.jsx';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { botiquinesService } from '../../services/botiquines.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';

/**
 * Los botiquines de una ambulancia del trabajo (v68, MAPA_CODIGO.md §2.15):
 * chips con sus nombres y, a quien gestiona, «+ Botiquín» y «×» para quitarlos
 * SIN editar el trabajo. Cada asignación lleva de 0 a N.
 *
 * Va en el bundle del trabajo: solo usa `services/botiquines.service.js`, no
 * importa nada de `pages/botiquines/*`, `utils/botiquines.js` ni del almacén.
 *
 * Props:
 *   asignacion      la ambulancia (con `botiquines: [{id, nombre}]`)
 *   puedeGestionar  `hasPermission(gestionar_botiquines)`
 *   cerrado         el trabajo está cerrado
 *   onCambio        () => void, tras añadir o quitar (recarga el trabajo)
 */
export default function BotiquinesAmbulancia({ asignacion, puedeGestionar, cerrado, onCambio }) {
  const { notify } = useNotification();
  const botiquines = asignacion.botiquines || [];
  const [eligiendo, setEligiendo] = useState(false);
  const [opciones, setOpciones] = useState(null);
  const [errorOpciones, setErrorOpciones] = useState('');
  const [quitando, setQuitando] = useState(null);
  const [ocupado, setOcupado] = useState(false);

  // Un tramo encadenado no lleva botiquines propios: van en la salida (la raíz)
  const abierta = !['finalizada', 'cancelada'].includes(asignacion.estado) && !asignacion.tramo_de && !cerrado;
  const puede = puedeGestionar && abierta;
  if (!botiquines.length && !puede) return null;

  const abrirSelector = async () => {
    setEligiendo(true);
    setOpciones(null);
    setErrorOpciones('');
    try {
      setOpciones(await botiquinesService.paraAsignacion(asignacion.id));
    } catch (err) {
      setErrorOpciones(err.message);
    }
  };

  const conAviso = async (fn, mensaje) => {
    setOcupado(true);
    try {
      await fn();
      notify.success(mensaje);
      onCambio?.();
      return true;
    } catch (err) {
      notify.error(err.message);
      return false;
    } finally {
      setOcupado(false);
    }
  };

  const anadir = async (b) => {
    if (await conAviso(() => botiquinesService.asignar(asignacion.id, b.id), `${b.nombre} añadido`)) setEligiendo(false);
  };
  const quitar = async () => {
    const b = quitando;
    await conAviso(() => botiquinesService.quitar(asignacion.id, b.id), `${b.nombre} quitado`);
    setQuitando(null);
  };

  const disponibles = (opciones || []).filter(o => !o.ya_lleva);

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-1" data-testid="botiquines-ambulancia">
      <span className="text-xs text-neutral-500">Botiquines:</span>
      {botiquines.length === 0 && <span className="text-xs text-neutral-400">ninguno</span>}
      {botiquines.map(b => (
        <span key={b.id} className="inline-flex items-center gap-1 text-xs bg-primary-50 text-primary-700 border border-primary-100 rounded-full pl-2.5 pr-1 py-0.5">
          {b.nombre}
          {puede && (
            <button type="button" aria-label={`Quitar ${b.nombre}`} disabled={ocupado}
              className="w-5 h-5 rounded-full hover:bg-primary-100 leading-none" onClick={() => setQuitando(b)}>×</button>
          )}
        </span>
      ))}
      {puede && (
        <button type="button" className="text-xs text-primary-700 underline min-h-[32px] px-1" onClick={abrirSelector}>
          + Botiquín
        </button>
      )}

      <Modal isOpen={eligiendo} onClose={() => setEligiendo(false)} title="Añadir un botiquín" size="sm">
        {errorOpciones ? (
          <p role="alert" className="text-sm text-bad-600">{errorOpciones}</p>
        ) : opciones === null ? (
          <p className="text-sm text-neutral-500">Cargando los botiquines…</p>
        ) : disponibles.length === 0 ? (
          <p className="text-sm text-neutral-500">No hay más botiquines que añadir. Se crean en «Botiquines», en el menú.</p>
        ) : (
          <ul className="space-y-2" data-testid="selector-botiquines">
            {disponibles.map(o => (
              <li key={o.id}>
                <button type="button" disabled={!!o.ocupado || ocupado} onClick={() => anadir(o)}
                  className="w-full text-left min-h-[48px] px-3 py-2 rounded-lg border border-neutral-200 enabled:hover:bg-neutral-50 disabled:opacity-60">
                  <span className="block text-sm font-medium text-neutral-900">{o.nombre}</span>
                  {o.ocupado && <span className="block text-xs text-warn-700">{o.ocupado}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      <ConfirmDialog isOpen={!!quitando} onClose={() => setQuitando(null)} onConfirm={quitar} loading={ocupado}
        title="Quitar el botiquín" message={`¿Quitar «${quitando?.nombre}» de esta ambulancia?`} confirmText="Quitar" danger />
    </div>
  );
}
