import React, { useState } from 'react';
import Modal from '../common/Modal.jsx';
import { useNotification } from '../../context/NotificationContext.jsx';
import useGastoAsignacion from '../../hooks/useGastoAsignacion.js';
import GastoTanda from './GastoTanda.jsx';
import TandasGasto from './TandasGasto.jsx';
import { diaYHora } from '../../utils/gastoServicio.js';

/**
 * Aviso tras «Guardar»: llegó, se quedó en el móvil o se rechazó. Lo usan la
 * tarjeta y el paso del cierre.
 */
export function avisarEnvio(notify, r) {
  if (r.rechazadas) notify.error('No se ha podido apuntar: revisa la tanda en rojo');
  else if (r.pendientes) notify.warning('Sin cobertura: se ha guardado en el móvil y se enviará al volver la red');
  else notify.success('Material gastado guardado');
}

/**
 * Tarjeta «Material gastado» de la asignación (v67, MAPA_CODIGO.md §2.10).
 * En curso: las tandas de todos los de la ambulancia y «Añadir más material
 * gastado»; cerrada: lo mismo en solo lectura con quién la cerró.
 *
 * Props: asignacion (la completa), ambulancia (nombre para los títulos)
 */
export default function TarjetaGasto({ asignacion, ambulancia }) {
  const { notify } = useNotification();
  const g = useGastoAsignacion(asignacion.id, { conMedicacion: true });
  const [formulario, setFormulario] = useState(null); // null | { inicial?, corrige? }
  const [ocupado, setOcupado] = useState(false);

  const puede = !!g.gasto?.puede_apuntar;
  const hay = g.tandas.length + g.pendientes.length;
  const cerrada = g.gasto && !g.gasto.abierta;
  if (g.estado === 'cargando' && !hay) return null;
  // Cerrada sin nada apuntado por tandas: lo que hubiera va en «Material utilizado»
  if (cerrada && !hay) return null;

  const guardar = async (tanda) => {
    if (formulario?.corrige) g.descartar(formulario.corrige);
    const r = await g.guardarTanda(tanda);
    avisarEnvio(notify, r);
    setFormulario(null);
  };
  const conAviso = async (fn) => {
    setOcupado(true);
    try { await fn(); return true; } catch (err) {
      notify.error(err.response?.data?.message || err.message);
      return false;
    } finally { setOcupado(false); }
  };

  return (
    <div className="card space-y-3" data-testid="tarjeta-gasto">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-neutral-900">Material gastado</h3>
        {cerrada
          ? <span className="badge-green">Revisado</span>
          : hay > 0 && <span className="text-xs text-neutral-500">{hay} tanda{hay > 1 ? 's' : ''}</span>}
      </div>
      {g.gasto?.botiquines?.length > 0 && (
        <p className="text-xs text-neutral-600" data-testid="gasto-botiquines">
          Botiquines: {g.gasto.botiquines.map(b => b.nombre).join(', ')}
        </p>
      )}
      {g.estado === 'error' && (
        <p className="text-sm text-bad-600">
          No se pudo cargar el material apuntado.{' '}
          <button type="button" className="underline" onClick={g.reintentar}>Reintentar</button>
        </p>
      )}
      <TandasGasto
        tandas={g.tandas} pendientes={g.pendientes} ocupado={ocupado}
        onEditar={puede ? (id, material) => conAviso(() => g.corregirTexto(id, material)) : undefined}
        onQuitar={puede ? (lineaId) => conAviso(() => g.quitarLinea(lineaId)) : undefined}
        onQuitarBotiquin={puede ? (lineaId) => conAviso(() => g.quitarLineaBotiquin(lineaId)) : undefined}
        onCorregir={(p) => setFormulario({ inicial: p, corrige: p.cliente_id })}
        onDescartar={g.descartar}
      />
      {puede && (
        <>
          <button type="button" className="btn-secondary w-full min-h-[44px]" onClick={() => setFormulario({})}
            data-testid="apuntar-gasto">
            {hay ? '+ Añadir más material gastado' : 'Apuntar material gastado'}
          </button>
          <p className="text-xs text-neutral-500">Lo ven todos los de la ambulancia y el coordinador.</p>
        </>
      )}
      {cerrada && g.gasto.finalizado_por && (
        <p className="text-xs text-neutral-500" data-testid="gasto-cerrado">
          Revisado y cerrado por {g.gasto.finalizado_por} el {diaYHora(g.gasto.finalizado_at)}. Ya no se puede añadir material.
        </p>
      )}
      <Modal isOpen={!!formulario} onClose={() => setFormulario(null)} title="Añadir material gastado">
        {formulario && (
          <GastoTanda ambulancia={ambulancia} medicacion={g.medicacion} pendientes={g.pendientes}
            inicial={formulario.inicial} onGuardar={guardar} onCancelar={() => setFormulario(null)} />
        )}
      </Modal>
    </div>
  );
}
