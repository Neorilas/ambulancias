import React from 'react';
import Modal from '../common/Modal.jsx';
import { MSG_ENCADENADO_ATRASADO, textoFechaFormulario } from '../../utils/encadenados.js';

/**
 * Antes de guardar un trabajo encadenado (alta o «Editar») que acaba después de
 * la vuelta a base de su salida o del fin del trabajo padre: dice qué se va a
 * retrasar y deja volver al formulario o guardar igual (mapa §6.1, «Trabajos
 * encadenados»). `atraso` sale de `atrasoEncadenado`.
 */
export default function AvisoEncadenadoAtrasado({ atraso, padre, onVolver, onGuardar, guardando = false }) {
  if (!atraso) return null;
  return (
    <Modal
      isOpen
      onClose={onVolver}
      title="Se retrasa el fin de la salida"
      size="sm"
      footer={
        <>
          <button className="btn-secondary w-full sm:w-auto" onClick={onVolver} disabled={guardando}>
            Volver
          </button>
          <button className="btn-primary w-full sm:w-auto" onClick={onGuardar} disabled={guardando}>
            {guardando ? 'Guardando...' : 'Guardar igual'}
          </button>
        </>
      }
    >
      <div className="space-y-3" data-testid="aviso-encadenado-atrasado">
        <p className="text-sm text-neutral-700">{MSG_ENCADENADO_ATRASADO}</p>
        <ul className="rounded-lg border border-warn-200 bg-warn-50 px-3 py-2 space-y-2 text-sm">
          {atraso.vueltas.map((v, i) => (
            <li key={`v${i}`}>
              <span className="text-neutral-600">Vuelta a base{v.nombre ? ` de ${v.nombre}` : ''}: </span>
              <span className="block font-mono text-neutral-900">{textoFechaFormulario(v.antes)} → {textoFechaFormulario(v.despues)}</span>
            </li>
          ))}
          {atraso.padre && (
            <li>
              <span className="text-neutral-600">Fin del trabajo padre{padre ? ` ${padre}` : ''}: </span>
              <span className="block font-mono text-neutral-900">{textoFechaFormulario(atraso.padre.antes)} → {textoFechaFormulario(atraso.padre.despues)}</span>
            </li>
          )}
        </ul>
      </div>
    </Modal>
  );
}
