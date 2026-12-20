import React, { useState } from 'react';
import { useNotification } from '../../context/NotificationContext.jsx';
import GastoTanda from './GastoTanda.jsx';
import TandasGasto from './TandasGasto.jsx';
import { avisarEnvio } from './TarjetaGasto.jsx';

/**
 * Paso «Material utilizado» del cierre (v67, MAPA_CODIGO.md §2.10). Arriba,
 * lo apuntado durante el servicio por tandas (texto con «Editar»,
 * medicación con «Quitar»); debajo, «Añadir más material gastado» y la
 * casilla «He revisado…». Sin nada apuntado, la pregunta de siempre «¿Has
 * gastado material?»: «No» guarda «Sin gasto de material»; «Sí» abre el
 * mismo formulario de tanda (texto + medicación), que se guarda como una
 * tanda más (`momento = cierre`).
 *
 * No deja seguir con tandas sin enviar o rechazadas: el cierre necesita red
 * de todas formas y el texto del cierre se monta en el servidor con lo que
 * haya llegado.
 *
 * Controlado: `g` (useGastoAsignacion) y `valor` ({ revisado, sinGasto })
 * viven en FinalizacionAsignacion, para no perderlos al ir y volver de paso.
 */
export default function PasoMaterialCierre({ g, valor, onChange, ambulancia }) {
  const { notify } = useNotification();
  const [formulario, setFormulario] = useState(null); // null | { inicial?, corrige? }
  const [ocupado, setOcupado] = useState(false);
  const hayTandas = g.tandas.length > 0;
  const hay = hayTandas || g.pendientes.length > 0;
  const set = (cambios) => onChange({ ...valor, ...cambios });

  const guardar = async (tanda) => {
    if (formulario?.corrige) g.descartar(formulario.corrige);
    const r = await g.guardarTanda({ ...tanda, momento: 'cierre' });
    avisarEnvio(notify, r);
    setFormulario(null);
    // Lo nuevo también hay que revisarlo
    set({ revisado: false, sinGasto: null });
  };
  const conAviso = async (fn) => {
    setOcupado(true);
    try { await fn(); set({ revisado: false }); return true; } catch (err) {
      notify.error(err.response?.data?.message || err.message);
      return false;
    } finally { setOcupado(false); }
  };

  // Mientras carga (o si falla) se enseña la pregunta de siempre: si resulta
  // que había tandas, la vista cambia sola a la revisión; y si se cierra con
  // «No» habiendo tandas, el backend lo rechaza (409) y se vuelve aquí.
  const estadoCarga = g.estado === 'cargando' ? (
    <p className="text-xs text-neutral-500">Comprobando lo apuntado durante el servicio…</p>
  ) : g.estado === 'error' && (
    <div className="text-sm text-bad-600 space-y-2" data-testid="gasto-cierre-error">
      <p>No se pudo cargar el material apuntado durante el servicio. El cierre necesita conexión.</p>
      <button type="button" className="btn-secondary btn-sm" onClick={g.reintentar}>Reintentar</button>
    </div>
  );

  const form = formulario && (
    <div className="border border-neutral-200 rounded-lg p-3">
      <GastoTanda ambulancia={ambulancia} medicacion={g.medicacion} pendientes={g.pendientes}
        inicial={formulario.inicial} onGuardar={guardar}
        onCancelar={() => { setFormulario(null); if (!hay) set({ sinGasto: null }); }} />
    </div>
  );

  if (!hay) {
    const boton = (clave, texto) => (
      <button type="button" aria-pressed={valor.sinGasto === clave}
        onClick={() => { set({ sinGasto: clave }); setFormulario(clave === 'si' ? {} : null); }}
        className={`flex-1 min-h-[48px] rounded-lg border text-base font-medium transition-colors ${
          valor.sinGasto === clave ? 'bg-primary-600 border-primary-600 text-white' : 'bg-white border-neutral-300 text-neutral-700'
        }`}>{texto}</button>
    );
    return (
      <div className="space-y-4" data-testid="gasto-cierre-pregunta">
        {estadoCarga}
        <div>
          <p className="label">¿Has gastado material? <span className="text-bad-500">*</span></p>
          <div className="flex gap-3">{boton('no', 'No')}{boton('si', 'Sí')}</div>
        </div>
        {valor.sinGasto === 'no' && (
          <p className="text-sm text-neutral-600">Se guardará «Sin gasto de material».</p>
        )}
        {form}
      </div>
    );
  }

  const bloquea = g.pendientes.length > 0;
  return (
    <div className="space-y-4" data-testid="gasto-cierre-revision">
      <p className="text-sm text-neutral-600">
        Esto es lo que se ha apuntado durante el servicio. Revisa que esté bien y añade lo que falte.
      </p>
      <TandasGasto
        tandas={g.tandas} pendientes={g.pendientes} ocupado={ocupado}
        onEditar={(id, material) => conAviso(() => g.corregirTexto(id, material))}
        onQuitar={(lineaId) => conAviso(() => g.quitarLinea(lineaId))}
        onQuitarBotiquin={(lineaId) => conAviso(() => g.quitarLineaBotiquin(lineaId))}
        onCorregir={(p) => setFormulario({ inicial: p, corrige: p.cliente_id })}
        onDescartar={g.descartar}
      />
      {bloquea && (
        <div className="text-sm text-warn-700 bg-warn-50 border border-warn-200 rounded-lg px-3 py-2 space-y-2"
          data-testid="gasto-cierre-pendiente">
          <p>Hay material sin enviar o sin apuntar. Hace falta conexión para enviarlo, o corrígelo o descártalo, antes de seguir.</p>
          <button type="button" className="btn-secondary btn-sm" onClick={g.reintentar}>Reintentar el envío</button>
        </div>
      )}
      {form || (
        <button type="button" className="btn-secondary w-full min-h-[44px]" onClick={() => setFormulario({})}>
          + Añadir más material gastado
        </button>
      )}
      {hayTandas && (
        <label className="flex items-start gap-3 min-h-[48px] cursor-pointer">
          <input type="checkbox" className="w-5 h-5 shrink-0 mt-0.5" checked={!!valor.revisado} disabled={bloquea}
            onChange={e => set({ revisado: e.target.checked })} />
          <span className="text-sm font-medium text-neutral-900">He revisado el material y la medicación apuntados y está todo correcto</span>
        </label>
      )}
    </div>
  );
}

/**
 * ¿Se puede pasar del paso? Lo usan el «Siguiente» y el «Finalizar». Sin
 * nada cargado aún vale el «No»: el backend lee las tandas al cerrar y, si
 * las hay, contesta 409 y se vuelve a este paso.
 */
export function gastoCierreListo(g, valor) {
  if (g.pendientes.length) return false;
  return g.tandas.length ? !!valor.revisado : valor.sinGasto === 'no';
}
