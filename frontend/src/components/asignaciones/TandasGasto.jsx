import React, { useState } from 'react';
import { horaTanda, fechaCaducidad } from '../../utils/gastoServicio.js';

function LineaMedicacion({ l, onQuitar, ocupado }) {
  const cad = l.caducidad ? `cad. ${fechaCaducidad(l.caducidad)}` : 'sin fecha';
  return (
    <li className={`flex items-center justify-between gap-2 text-sm ${l.quitada_at ? 'text-neutral-400' : 'text-neutral-800'}`}
      data-testid={`linea-med-${l.id ?? l.lote_id}`}>
      <span className={l.quitada_at ? 'line-through' : ''}>
        {l.nombre} · <span className="data">{cad}</span>
      </span>
      <span className="flex items-center gap-3">
        <span className="data font-medium">{l.cantidad}</span>
        {l.quitada_at
          ? <span className="text-xs">Quitada{l.quitada_por ? ` por ${l.quitada_por}` : ''}</span>
          : onQuitar && (
            <button type="button" className="text-xs text-bad-600 underline" disabled={ocupado}
              onClick={() => onQuitar(l.id)}>Quitar</button>
          )}
      </span>
    </li>
  );
}

function TextoEditable({ tanda, onEditar, ocupado }) {
  const [editando, setEditando] = useState(false);
  const [valor, setValor] = useState(tanda.material || '');
  if (!editando) {
    return (
      <div className="flex items-start justify-between gap-2">
        {tanda.material
          ? <p className="text-sm text-neutral-800 whitespace-pre-line">{tanda.material}</p>
          : <p className="text-sm text-neutral-400 italic">Sin texto</p>}
        {onEditar && (
          <button type="button" className="text-xs text-primary-700 underline shrink-0" disabled={ocupado}
            onClick={() => { setValor(tanda.material || ''); setEditando(true); }}>Editar</button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <textarea className="input resize-none" rows={3} maxLength={2000} value={valor}
        aria-label="Corregir el material gastado" onChange={e => setValor(e.target.value)} />
      <div className="flex gap-2">
        <button type="button" className="btn-secondary btn-sm" onClick={() => setEditando(false)} disabled={ocupado}>Cancelar</button>
        <button type="button" className="btn-primary btn-sm" disabled={ocupado}
          onClick={async () => { if (await onEditar(tanda.id, valor.trim())) setEditando(false); }}>Guardar</button>
      </div>
    </div>
  );
}

/**
 * Las tandas de material gastado de una asignación (v67, §2.10): hora, quién,
 * el texto y la medicación. Debajo, lo que espera en la cola del móvil
 * («Pendiente de enviar», ámbar) o fue rechazado (rojo, con «Corregir» y
 * «Descartar»). Con `onEditar`/`onQuitar` (cierre y asignación en curso) se
 * puede corregir; sin ellos, solo lectura. Una tanda de botiquín (v68) lleva
 * el rótulo «De botiquín X» y sus líneas con `onQuitarBotiquin`.
 */
export default function TandasGasto({ tandas = [], pendientes = [], onEditar, onQuitar, onQuitarBotiquin, onCorregir, onDescartar, ocupado = false }) {
  if (!tandas.length && !pendientes.length) return null;
  return (
    <ul className="space-y-3" data-testid="tandas-gasto">
      {tandas.map(t => (
        <li key={t.id} className="border-l-2 border-neutral-200 pl-3 space-y-1" data-testid={`tanda-${t.id}`}>
          <p className="text-xs text-neutral-500">
            <span className="data">{horaTanda(t.apuntado_at)}</span>{t.usuario ? ` · ${t.usuario}` : ''}
            {t.momento === 'cierre' ? ' · al cerrar' : ''}
          </p>
          {t.botiquin_nombre && (
            <p className="text-xs font-semibold text-primary-700" data-testid={`origen-tanda-${t.id}`}>De botiquín {t.botiquin_nombre}</p>
          )}
          <TextoEditable tanda={t} onEditar={onEditar} ocupado={ocupado} />
          {t.medicacion?.length > 0 && (
            <ul className="space-y-1">
              {t.medicacion.map(l => <LineaMedicacion key={l.id} l={l} onQuitar={onQuitar} ocupado={ocupado} />)}
            </ul>
          )}
          {t.botiquin?.length > 0 && (
            <ul className="space-y-1">
              {t.botiquin.map(l => <LineaMedicacion key={l.id} l={l} onQuitar={onQuitarBotiquin} ocupado={ocupado} />)}
            </ul>
          )}
        </li>
      ))}
      {pendientes.map(p => {
        const rechazada = p.estado === 'rechazada';
        return (
          <li key={p.cliente_id} data-testid={`pendiente-${p.cliente_id}`}
            className={`border-l-2 pl-3 space-y-1 ${rechazada ? 'border-bad-500' : 'border-warn-500'}`}>
            <p className="text-xs text-neutral-500">
              <span className="data">{horaTanda(p.apuntado_at)}</span>{p.usuario ? ` · ${p.usuario}` : ''}
              {' · '}
              <span className={`font-semibold ${rechazada ? 'text-bad-600' : 'text-warn-700'}`}>
                {rechazada ? 'No se ha podido apuntar' : 'Pendiente de enviar'}
              </span>
            </p>
            {p.botiquin_nombre && <p className="text-xs font-semibold text-primary-700">De botiquín {p.botiquin_nombre}</p>}
            {p.material && <p className="text-sm text-neutral-800 whitespace-pre-line">{p.material}</p>}
            {p.medicacion?.length > 0 && (
              <ul className="space-y-1">{p.medicacion.map(l => <LineaMedicacion key={l.lote_id} l={l} />)}</ul>
            )}
            {p.botiquin?.length > 0 && (
              // Clave botiquín + lote: el mismo lote del almacén puede estar en varios
              <ul className="space-y-1">{p.botiquin.map(l => <LineaMedicacion key={`${p.botiquin_id}:${l.lote_id}`} l={l} />)}</ul>
            )}
            {rechazada ? (
              <div className="space-y-2">
                <p className="text-sm text-bad-600">{p.motivo}</p>
                <div className="flex gap-2">
                  {onCorregir && <button type="button" className="btn-secondary btn-sm" onClick={() => onCorregir(p)}>Corregir</button>}
                  {onDescartar && <button type="button" className="btn-ghost btn-sm text-bad-600" onClick={() => onDescartar(p.cliente_id)}>Descartar</button>}
                </div>
              </div>
            ) : (
              <p className="text-xs text-warn-700">Sin cobertura: se enviará sola al volver la red.</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
