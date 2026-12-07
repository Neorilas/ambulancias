/**
 * components/almacen/HistorialMedicacion.jsx
 * Vista «Historial medicación» de Almacén (MAPA_CODIGO.md §2.13): todos los
 * movimientos de medicación, con filtros en la URL. En los descartes, una
 * columna «Reposición» dice si se repuso (cuánto, cuándo, quién y con qué
 * caducidad), si está pendiente o si se cerró sin reponer (con «Deshacer»).
 */

import React, { useEffect, useState } from 'react';
import { almacenService } from '../../services/almacen.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { useBuscadorEnUrl, useEstadoEnUrl, paginaDeUrl } from '../../hooks/useNavegacion.js';
import { formatDateTime, formatFechaSola } from '../../utils/dateUtils.js';
import { cantidadConSigno } from '../../utils/almacen.js';
import { TIPO_DOSIS_LABELS, TIPO_MOV_MEDICACION_LABELS } from '../../utils/constants.js';
import {
  FILTROS_TIPO_HISTORIAL, TIPOS_DESCARTE, ordenarUbicaciones, paramsHistorial, textoReposicion,
} from '../../utils/medicacion.js';

const POR_PAGINA = 50;

export default function HistorialMedicacion({ ubicaciones, version, onCambio }) {
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ ubicacion: '', tipo: '', buscar: '', desde: '', hasta: '', pagina: '1' });
  const pagina = paginaDeUrl(url.pagina);
  const params = paramsHistorial(url);
  const [texto, setTexto] = useBuscadorEnUrl(url.buscar, (buscar) => cambiar({ buscar, pagina: '1' }));
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [recarga, setRecarga] = useState(0);

  useEffect(() => {
    let vivo = true;
    setFallo('');
    almacenService.medicacionMovimientos({ ...params, page: pagina, limit: POR_PAGINA })
      .then(d => vivo && setDatos(d))
      .catch(err => vivo && setFallo(err.message));
    return () => { vivo = false; };
  }, [params.ubicacion_id, params.tipo, params.medicamento, params.desde, params.hasta, pagina, version, recarga]); // eslint-disable-line react-hooks/exhaustive-deps

  const deshacer = async (m) => {
    try {
      await almacenService.reabrirDescarte(m.id);
      notify.success('Cierre deshecho');
      setRecarga(r => r + 1);
      onCambio?.();
    } catch (err) {
      notify.error(err.message);
    }
  };

  // Cambiar un filtro vuelve a la página 1, en una sola llamada
  const elegirTipo = (tipo) => cambiar({ tipo, pagina: '1' });
  const p = datos?.pagination;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 text-sm">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tipo de movimiento">
          {FILTROS_TIPO_HISTORIAL.map(t => (
            <button key={t.key || 'todos'} type="button" aria-pressed={params.tipo === t.key} onClick={() => elegirTipo(t.key)}
              className={`px-3 py-1 rounded-full border ${params.tipo === t.key ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input py-1.5 text-sm w-auto" value={url.ubicacion} aria-label="Ubicación"
            onChange={e => cambiar({ ubicacion: e.target.value, pagina: '1' })}>
            <option value="">Todas las ubicaciones</option>
            {ordenarUbicaciones(ubicaciones).map(u => <option key={u.id} value={u.id}>{u.nombre}</option>)}
          </select>
          <input type="search" className="input py-1.5 text-sm w-full sm:w-56" maxLength={150} placeholder="Buscar medicamento…"
            value={texto} onChange={e => setTexto(e.target.value)} aria-label="Buscar medicamento" />
          <label className="flex items-center gap-1 text-neutral-600">Desde
            <input type="date" className="input py-1.5 text-sm w-auto" value={url.desde} aria-label="Desde"
              onChange={e => cambiar({ desde: e.target.value, pagina: '1' })} />
          </label>
          <label className="flex items-center gap-1 text-neutral-600">Hasta
            <input type="date" className="input py-1.5 text-sm w-auto" value={url.hasta} aria-label="Hasta"
              onChange={e => cambiar({ hasta: e.target.value, pagina: '1' })} />
          </label>
        </div>
        {p && <span className="text-neutral-500">{p.total} {p.total === 1 ? 'movimiento' : 'movimientos'}</span>}
      </div>

      {fallo ? (
        <div className="card text-sm text-bad-600">{fallo}</div>
      ) : !datos ? <PageLoading /> : datos.data.length === 0 ? (
        <div className="card text-sm text-neutral-500">No hay movimientos</div>
      ) : (
        <>
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-neutral-50 text-neutral-600 text-xs uppercase">
                  <tr>
                    <th className="px-3 py-2.5 text-left whitespace-nowrap">Fecha</th>
                    <th className="px-3 py-2.5 text-left">Ubicación</th>
                    <th className="px-3 py-2.5 text-left">Medicamento</th>
                    <th className="px-3 py-2.5 text-left whitespace-nowrap">Lote</th>
                    <th className="px-3 py-2.5 text-left whitespace-nowrap">Tipo</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Cantidad</th>
                    <th className="px-3 py-2.5 text-left">Reposición</th>
                    <th className="px-3 py-2.5 text-left">Quién</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {datos.data.map(m => {
                    const esDescarte = TIPOS_DESCARTE.includes(m.tipo);
                    return (
                      <tr key={m.id}>
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap">{formatDateTime(m.fecha)}</td>
                        <td className="px-3 py-2.5 font-semibold text-neutral-900 whitespace-nowrap">{m.ubicacion}</td>
                        <td className="px-3 py-2.5">
                          {m.medicamento}
                          <div className="text-xs text-neutral-500">{TIPO_DOSIS_LABELS[m.tipo_dosis] || m.tipo_dosis}</div>
                        </td>
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap">{m.caducidad ? formatFechaSola(m.caducidad) : 'Sin fecha'}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={esDescarte ? 'badge-red' : 'badge-gray'}>{TIPO_MOV_MEDICACION_LABELS[m.tipo] || m.tipo}</span>
                        </td>
                        <td className={`px-3 py-2.5 text-right font-mono whitespace-nowrap ${m.cantidad < 0 ? 'text-neutral-700' : 'text-ok-600'}`}>
                          {cantidadConSigno(m.cantidad)}
                        </td>
                        <td className="px-3 py-2.5">
                          {esDescarte ? (
                            <>
                              <span className={m.cierre ? 'text-neutral-600' : m.pendiente > 0 ? 'text-bad-600 font-semibold' : 'text-ok-600'}>
                                {textoReposicion(m)}
                              </span>
                              {m.cierre && (
                                <div className="text-xs text-neutral-500">
                                  {m.cierre.user ? `${m.cierre.user} · ` : ''}{formatDateTime(m.cierre.fecha)}
                                  <button className="ml-2 text-primary-700 hover:underline" onClick={() => deshacer(m)}>Deshacer</button>
                                </div>
                              )}
                            </>
                          ) : <span className="text-neutral-300">—</span>}
                          {m.notas && <div className="text-xs text-neutral-500">{m.notas}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-xs text-neutral-600 break-all">{m.usuario || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          {p.totalPages > 1 && (
            <div className="flex items-center justify-center gap-3 text-sm">
              <button className="btn-secondary py-1.5" disabled={!p.hasPrev} onClick={() => cambiar({ pagina: String(pagina - 1) })}>Anterior</button>
              <span className="text-neutral-600">Página {p.page} de {p.totalPages}</span>
              <button className="btn-secondary py-1.5" disabled={!p.hasNext} onClick={() => cambiar({ pagina: String(pagina + 1) })}>Siguiente</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
