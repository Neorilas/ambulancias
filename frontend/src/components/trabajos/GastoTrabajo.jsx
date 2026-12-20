import React, { useState, useEffect } from 'react';
import { asignacionesService } from '../../services/asignaciones.service.js';
import TandasGasto from '../asignaciones/TandasGasto.jsx';
import {
  totalMedicacion, totalBotiquin, totalPorMedicamento, textosJuntos, fechaCaducidad, horaTanda,
} from '../../utils/gastoServicio.js';

/** Las ambulancias del trabajo cuyo gasto se pide: las que se ven enteras y ya han salido. */
export const conGastoVisible = (a) => !!a.detalle && !a.tramo_de && !['programada', 'cancelada'].includes(a.estado);

/**
 * El gasto de cada ambulancia del trabajo (v67), por id. Se vuelve a pedir
 * cada vez que cambia `clave` (el trabajo recién cargado). Un fallo en una
 * no tumba las demás: esa sale sin bloque.
 */
export function useGastosTrabajo(ambulancias, clave) {
  const [gastos, setGastos] = useState({});
  const ids = (ambulancias || []).filter(conGastoVisible).map(a => a.id).join(',');
  useEffect(() => {
    let vivo = true;
    if (!ids) { setGastos({}); return undefined; }
    Promise.all(ids.split(',').map(id => asignacionesService.gasto(id).then(g => [id, g], () => [id, null])))
      .then(pares => { if (vivo) setGastos(Object.fromEntries(pares.filter(([, g]) => g))); });
    return () => { vivo = false; };
  }, [ids, clave]);
  return gastos;
}

function ChipsMedicacion({ lineas }) {
  if (!lineas.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {lineas.map(l => (
        <span key={l.lote_id ?? l.nombre} className="text-xs bg-white border border-neutral-200 rounded px-2 py-0.5">
          {l.nombre}{l.caducidad !== undefined && <> · <span className="data">{fechaCaducidad(l.caducidad)}</span></>}
          {' '}<span className="data font-medium">{l.cantidad}</span>
        </span>
      ))}
    </div>
  );
}

/** Lo gastado de los botiquines (v68): el nombre del botiquín en cada chip. */
function ChipsBotiquin({ lineas }) {
  if (!lineas.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="chips-botiquin">
      {lineas.map(l => (
        // Clave botiquín + lote: el mismo lote puede estar en varios botiquines
        <span key={`${l.botiquin_id}:${l.lote_id}`} className="text-xs bg-white border border-primary-200 rounded px-2 py-0.5">
          <span className="font-medium text-primary-700">{l.botiquin_nombre}</span> · {l.nombre}
          {l.caducidad !== undefined && <> · <span className="data">{fechaCaducidad(l.caducidad)}</span></>}
          {' '}<span className="data font-medium">{l.cantidad}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * Bloque «Material gastado» de una ambulancia en el trabajo, para el
 * coordinador y gestión: los textos de las tandas juntos, la medicación
 * sumada (lo único que se suma) y «Ver por tandas». Con el trabajo cerrado,
 * va plegado bajo el resumen.
 */
export function GastoAmbulancia({ gasto, plegado = false }) {
  const [abierto, setAbierto] = useState(false);
  const tandas = gasto?.tandas || [];
  if (!tandas.length) return null;
  const med = totalMedicacion(tandas);
  const bot = totalBotiquin(tandas);
  const ultima = tandas[tandas.length - 1];
  const textos = textosJuntos(tandas);
  return (
    <div className="px-3 py-2 rounded-lg bg-neutral-50 border border-neutral-100 space-y-1.5" data-testid="gasto-ambulancia">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-neutral-700">Material gastado</p>
        <span className={gasto.abierta ? 'badge-yellow' : 'badge-green'}>{gasto.abierta ? 'En curso' : 'Revisado'}</span>
      </div>
      {!plegado && textos && <p className="text-sm text-neutral-800">{textos}</p>}
      {!plegado && <ChipsMedicacion lineas={med} />}
      {!plegado && <ChipsBotiquin lineas={bot} />}
      {plegado && (
        <p className="text-xs text-neutral-600">
          {textos}{textos && ' · '}{med.length} medicamento{med.length === 1 ? '' : 's'}/sueros
          {gasto.finalizado_por ? ` · revisado por ${gasto.finalizado_por}` : ''}
        </p>
      )}
      <p className="text-xs text-neutral-500">
        {gasto.abierta && <>Última tanda <span className="data">{horaTanda(ultima.apuntado_at)}</span>{ultima.usuario ? ` · ${ultima.usuario}` : ''} · </>}
        <button type="button" className="underline" aria-expanded={abierto} onClick={() => setAbierto(v => !v)}>
          {abierto ? '▾' : '▸'} Ver por tandas ({tandas.length})
        </button>
      </p>
      {abierto && <TandasGasto tandas={tandas} />}
    </div>
  );
}

/** Con el trabajo cerrado: el total de medicación y sueros de todas las ambulancias. */
export function ResumenGastoTrabajo({ gastos }) {
  const lista = Object.values(gastos || {});
  if (!lista.some(g => g.tandas?.length)) return null;
  const total = totalPorMedicamento(lista);
  return (
    <div className="card space-y-2" data-testid="resumen-gasto-trabajo">
      <h2 className="font-semibold text-neutral-900">Material gastado en el trabajo</h2>
      <p className="text-xs font-semibold uppercase text-neutral-500">Medicación y sueros (total)</p>
      {total.length ? (
        <>
          <ChipsMedicacion lineas={total} />
          <p className="text-xs text-neutral-500">Descontado ya del stock de cada ambulancia.</p>
        </>
      ) : (
        <p className="text-sm text-neutral-500">No se ha apuntado medicación ni sueros.</p>
      )}
      <p className="text-xs text-neutral-500">El material en texto va en cada ambulancia, abajo.</p>
    </div>
  );
}
