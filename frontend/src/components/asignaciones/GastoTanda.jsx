import React, { useState, useMemo } from 'react';
import Modal from '../common/Modal.jsx';
import {
  MAX_TEXTO, MAX_CANTIDAD, separarLotes, quedanConCola, avisoCaducidad, lineasElegidas, tandaValida,
  fechaCaducidad, horaTanda,
} from '../../utils/gastoServicio.js';

const MOTIVOS = {
  no_es_ubicacion: 'Esta ambulancia no tiene la medicación cargada en la app: apunta lo que hayáis usado en el texto.',
  sin_cargar: 'No queda medicación con existencias en esta ambulancia.',
  sin_conexion: 'Sin conexión: no se puede cargar la medicación de la ambulancia. Apunta el resto y vuelve a intentarlo con red.',
  error: 'No se pudo cargar la medicación de la ambulancia.',
};

/** Un desplegable («Medicación» o «Sueros») con una fila por lote y −/+. */
function Desplegable({ titulo, lotes, seleccion, onCambiar, abierto, onAbrir, testid }) {
  if (!lotes.length) return null;
  const marcados = lotes.filter(l => (seleccion[l.lote_id] || 0) > 0).length;
  return (
    <div className="border border-neutral-200 rounded-lg bg-white" data-testid={testid}>
      <button type="button" onClick={onAbrir} aria-expanded={abierto}
        className="w-full flex items-center justify-between px-3 min-h-[48px] text-left font-medium text-neutral-900">
        <span>{titulo} ({lotes.length}){marcados > 0 && <span className="text-primary-700"> · {marcados} marcado{marcados > 1 ? 's' : ''}</span>}</span>
        <span aria-hidden="true">{abierto ? '▾' : '▸'}</span>
      </button>
      {abierto && (
        <ul className="divide-y divide-neutral-100 border-t border-neutral-100">
          {lotes.map(l => {
            const n = seleccion[l.lote_id] || 0;
            return (
              <li key={l.lote_id} className={`px-3 py-2 ${n > 0 ? 'bg-warn-50' : ''}`} data-testid={`lote-${l.lote_id}`}>
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-neutral-900">{l.nombre}</p>
                    <p className="data text-xs text-neutral-500">
                      {l.caducidad ? `cad. ${fechaCaducidad(l.caducidad)}` : 'sin fecha'} · quedan {l.quedan}
                    </p>
                  </div>
                  <button type="button" className="btn-secondary w-11 h-11 p-0" aria-label={`Quitar uno de ${l.nombre}`}
                    disabled={n === 0} onClick={() => onCambiar(l.lote_id, n - 1)}>−</button>
                  <span className="data w-6 text-center" aria-label={`Cantidad de ${l.nombre}`}>{n}</span>
                  <button type="button" className="btn-secondary w-11 h-11 p-0" aria-label={`Añadir uno de ${l.nombre}`}
                    disabled={n >= Math.min(l.quedan, MAX_CANTIDAD)} onClick={() => onCambiar(l.lote_id, n + 1)}>+</button>
                </div>
                {n > 0 && (
                  <p className="text-sm text-warn-700 mt-1" role="note" data-testid={`aviso-caducidad-${l.lote_id}`}>
                    ⚠ {avisoCaducidad(l)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * Formulario de una tanda de material gastado (v67, MAPA_CODIGO.md §2.10):
 * el material en texto libre y, debajo, la medicación y los sueros cargados
 * en la ambulancia (sin caducados), con −/+. Al marcar uno, aviso de
 * comprobar la caducidad; al guardar con medicación, una hoja con la lista y
 * la casilla obligatoria de que las caducidades coinciden.
 *
 * Props:
 *   ambulancia   nombre para los títulos («UVI-07»)
 *   medicacion   { lotes, motivo, sinConexion, guardado_at } | null (cargando)
 *   pendientes   entradas de la cola de esta asignación («quedan» las descuenta)
 *   inicial      { material, medicacion:[{lote_id,cantidad}] } para «Corregir»
 *   onGuardar    async ({ material, medicacion }) => void
 *   onCancelar   () => void (sin él, no hay botón de volver)
 */
export default function GastoTanda({ ambulancia, medicacion, pendientes = [], inicial, onGuardar, onCancelar, textoGuardar = 'Guardar' }) {
  const [material, setMaterial] = useState(inicial?.material || '');
  const [seleccion, setSeleccion] = useState(() =>
    Object.fromEntries((inicial?.medicacion || []).map(l => [l.lote_id, l.cantidad])));
  const [abierto, setAbierto] = useState({ medicacion: false, sueros: false });
  const [confirmando, setConfirmando] = useState(false);
  const [revisadas, setRevisadas] = useState(false);
  const [guardando, setGuardando] = useState(false);

  const lotes = useMemo(() => quedanConCola(medicacion?.lotes || [], pendientes), [medicacion, pendientes]);
  const { medicacion: meds, sueros } = separarLotes(lotes);
  const lineas = lineasElegidas(seleccion, lotes);
  const valida = tandaValida(material, lineas);
  const sufijo = ambulancia ? ` de la ${ambulancia}` : '';

  const cambiar = (loteId, n) => setSeleccion(s => ({ ...s, [loteId]: Math.max(0, n) }));
  const enviar = async () => {
    setGuardando(true);
    try {
      await onGuardar({ material: material.trim(), medicacion: lineas });
    } finally {
      setGuardando(false);
    }
  };
  const alGuardar = () => {
    if (!valida) return;
    if (lineas.length) { setRevisadas(false); setConfirmando(true); } else enviar();
  };

  return (
    <div className="space-y-4" data-testid="gasto-tanda">
      <div>
        <label className="label" htmlFor="gasto-material">Material gastado</label>
        <textarea id="gasto-material" className="input resize-none" rows={3} maxLength={MAX_TEXTO}
          value={material} onChange={e => setMaterial(e.target.value)}
          placeholder="Ej.: 4 pares de guantes M, 6 gasas estériles" />
        <p className="text-xs text-neutral-500 mt-1">Escribe lo que habéis usado. La medicación y los sueros, abajo.</p>
      </div>

      {medicacion === null ? (
        <p className="text-sm text-neutral-500">Cargando la medicación de la ambulancia…</p>
      ) : (
        <div className="space-y-2">
          {medicacion.sinConexion && medicacion.guardado_at && (
            <p className="text-xs text-warn-700" data-testid="medicacion-sin-conexion">
              Lista de las {horaTanda(medicacion.guardado_at)}, sin conexión.
            </p>
          )}
          {MOTIVOS[medicacion.motivo] && !lotes.length && (
            <p className="text-sm text-neutral-500" data-testid="medicacion-motivo">{MOTIVOS[medicacion.motivo]}</p>
          )}
          <Desplegable titulo={`Medicación${sufijo}`} lotes={meds} seleccion={seleccion} onCambiar={cambiar}
            abierto={abierto.medicacion} onAbrir={() => setAbierto(a => ({ ...a, medicacion: !a.medicacion }))}
            testid="desplegable-medicacion" />
          <Desplegable titulo={`Sueros${sufijo}`} lotes={sueros} seleccion={seleccion} onCambiar={cambiar}
            abierto={abierto.sueros} onAbrir={() => setAbierto(a => ({ ...a, sueros: !a.sueros }))}
            testid="desplegable-sueros" />
        </div>
      )}

      <div className="flex gap-3">
        {onCancelar && <button type="button" className="btn-secondary flex-1" onClick={onCancelar} disabled={guardando}>Volver</button>}
        <button type="button" className="btn-primary flex-1 min-h-[44px]" onClick={alGuardar} disabled={!valida || guardando}>
          {guardando ? 'Guardando…' : textoGuardar}
        </button>
      </div>

      <Modal isOpen={confirmando} onClose={() => setConfirmando(false)} title="Revisa las caducidades" size="sm">
        <div className="space-y-4" data-testid="confirmar-caducidades">
          <p className="text-sm text-neutral-700">Vas a descontar{sufijo}:</p>
          <ul className="border border-neutral-200 rounded-lg divide-y divide-neutral-100">
            {lineas.map(l => (
              <li key={l.lote_id} className="flex items-center justify-between px-3 py-2 text-sm">
                <span>{l.nombre} · <span className="data">{l.caducidad ? `cad. ${fechaCaducidad(l.caducidad)}` : 'sin fecha'}</span></span>
                <span className="data font-medium">{l.cantidad}</span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-neutral-600">
            Mira el envase que has usado: la fecha tiene que ser la misma. Si no lo es, vuelve y marca el lote correcto.
          </p>
          <label className="flex items-start gap-3 min-h-[48px] cursor-pointer">
            <input type="checkbox" className="w-5 h-5 shrink-0 mt-0.5" checked={revisadas} onChange={e => setRevisadas(e.target.checked)} />
            <span className="text-sm font-medium text-neutral-900">He comprobado que las caducidades coinciden con lo administrado</span>
          </label>
          <div className="flex gap-3">
            <button type="button" className="btn-secondary flex-1" onClick={() => setConfirmando(false)} disabled={guardando}>Volver</button>
            <button type="button" className="btn-primary flex-1" disabled={!revisadas || guardando}
              onClick={async () => { await enviar(); setConfirmando(false); }}>
              {guardando ? 'Guardando…' : textoGuardar}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
