/**
 * components/almacen/MedicacionUbicacion.jsx
 * El stock de medicación de UNA ubicación (una ambulancia o Enfermería):
 * MAPA_CODIGO.md §2.13. Cada medicamento se despliega en sus lotes, y cada
 * lote tiene sus acciones: Usar, Descartar, Poner fecha, Trasladar, Recuento.
 * Si un medicamento tiene más de un lote con existencias (p. ej. comprimidos
 * con dos caducidades), sus lotes salen siempre debajo, sin desplegar, con su
 * cantidad y su fecha: el total arriba y cada fecha visible.
 *
 * La API devuelve «hoy» (España) y el umbral de «por caducar» en cada
 * respuesta: aquí no hay constantes de días.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { almacenService } from '../../services/almacen.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { formatFechaSola } from '../../utils/dateUtils.js';
import { TIPO_DOSIS_LABELS } from '../../utils/constants.js';
import {
  FILTROS_MEDICACION, bajoMinimoMed, claseEstadoLote, contarFiltros, estadoLote, filtrarMedicacion,
  proximaCaducidad, textoEstadoLote,
} from '../../utils/medicacion.js';
import {
  AnadirMedicacionForm, UsoForm, DescarteForm, FechaLoteForm, TrasladoForm, RecuentoMedicacionForm,
  CatalogoMedicamentos, CargarListaMinimaForm, QuitarUbicacionForm,
} from './FormulariosMedicacion.jsx';

export default function MedicacionUbicacion({
  id, version, ubicaciones, q, onBuscar, estado, onEstado, onCambio, onQuitada,
}) {
  const { notify } = useNotification();
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [abiertos, setAbiertos] = useState(() => new Set());
  const [popup, setPopup] = useState(null); // { tipo, lote, medicamento }
  const [catalogo, setCatalogo] = useState([]);

  const cargar = useCallback(() => {
    setFallo('');
    return almacenService.medicacionUbicacion(id)
      .then(setDatos)
      .catch(err => setFallo(err.message));
  }, [id]);

  useEffect(() => { setDatos(null); cargar(); }, [cargar, version]);

  const ubicacion = datos?.ubicacion;
  const hoy = datos?.hoy;
  const dias = datos?.dias_aviso;
  const medicamentos = datos?.medicamentos || [];
  const visibles = useMemo(
    () => (datos ? filtrarMedicacion(medicamentos, { q, estado }, hoy, dias) : []),
    [datos, medicamentos, q, estado, hoy, dias]
  );
  const contadores = useMemo(() => (datos ? contarFiltros(medicamentos, hoy, dias) : {}), [datos, medicamentos, hoy, dias]);

  const hecho = (mensaje) => (r) => {
    setPopup(null);
    notify.success(typeof mensaje === 'function' ? mensaje(r) : mensaje);
    cargar();
    onCambio?.();
  };

  const abrirPopup = (tipo, lote = null, medicamento = null) => setPopup({ tipo, lote, medicamento });
  const alternar = (medicamentoId) => setAbiertos((s) => {
    const n = new Set(s);
    if (n.has(medicamentoId)) n.delete(medicamentoId); else n.add(medicamentoId);
    return n;
  });

  const anadir = () => {
    // El catálogo se pide al abrir «Añadir», para que traiga lo último
    almacenService.medicamentos().then(setCatalogo).catch(err => notify.error(err.message));
    abrirPopup('anadir');
  };

  const cambiarMinimo = async (usaMinimo) => {
    try {
      await almacenService.guardarUbicacion(id, { usa_minimo: usaMinimo });
      notify.success(usaMinimo ? 'Ahora cuenta faltas contra la lista mínima' : 'Ya no cuenta faltas contra la lista mínima');
      cargar();
      onCambio?.();
    } catch (err) {
      notify.error(err.message);
    }
  };

  if (fallo) {
    return (
      <div className="card text-sm">
        <p className="text-bad-600">{fallo}</p>
        <button className="btn-secondary mt-3 py-1.5 text-sm" onClick={cargar}>Reintentar</button>
      </div>
    );
  }
  if (!datos) return <PageLoading />;

  // Enfermería y los ampularios: fijos, sin lista mínima ni «Quitar».
  const esFija = ubicacion.tipo !== 'ambulancia';
  const sinCargar = ubicacion.usa_minimo && !ubicacion.tiene_lotes;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button className="btn-primary py-1.5 text-sm" onClick={anadir}>Añadir medicación</button>
        {sinCargar && (
          <button className="btn-secondary py-1.5 text-sm" onClick={() => abrirPopup('sembrar')}>Cargar lista mínima</button>
        )}
        <button className="btn-secondary py-1.5 text-sm" onClick={() => abrirPopup('catalogo')}>Catálogo</button>
        {!esFija && (
          <button className="btn-secondary py-1.5 text-sm" onClick={() => abrirPopup('quitar')}>Quitar de medicación</button>
        )}
        {!esFija && (
          <label className="flex items-center gap-2 text-neutral-600 sm:ml-auto">
            <input type="checkbox" checked={ubicacion.usa_minimo} onChange={e => cambiarMinimo(e.target.checked)} />
            Aplica la lista mínima
          </label>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <input type="search" className="input py-1.5 text-sm w-full max-w-sm" placeholder="Buscar medicamento…"
          value={q} onChange={e => onBuscar(e.target.value)} aria-label="Buscar medicamento" />
        <div className="flex flex-wrap gap-2 text-sm" role="group" aria-label="Filtrar por estado">
          {FILTROS_MEDICACION.map((f) => {
            const n = contadores[f.key];
            if (f.key === 'bajo' && !ubicacion.usa_minimo) return null;
            if (f.key && !n && estado !== f.key) return null;
            const activo = estado === f.key;
            return (
              <button key={f.key || 'todos'} type="button" onClick={() => onEstado(f.key)} aria-pressed={activo}
                className={`px-3 py-1 rounded-full border ${activo ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
                {f.label}{f.key ? ` · ${n}` : ''}
              </button>
            );
          })}
        </div>
      </div>

      {visibles.length === 0 ? (
        <div className="card text-sm text-neutral-500">
          {medicamentos.length === 0 ? `${ubicacion.nombre} no tiene medicación todavía` : 'No hay medicamentos con estos filtros'}
        </div>
      ) : (
        <div className="card p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-neutral-50 text-neutral-600 text-xs uppercase">
                <tr>
                  <th className="px-3 py-2.5 text-left">Medicamento</th>
                  <th className="px-3 py-2.5 text-right whitespace-nowrap">Quedan</th>
                  {ubicacion.usa_minimo && <th className="px-3 py-2.5 text-right whitespace-nowrap">Mínimo</th>}
                  <th className="px-3 py-2.5 text-left whitespace-nowrap">Próxima caducidad</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {visibles.map((m) => {
                  const abierto = abiertos.has(m.medicamento_id);
                  const proxima = proximaCaducidad(m);
                  const bajo = ubicacion.usa_minimo && bajoMinimoMed(m);
                  const lotes = m.lotes.filter(l => l.stock !== 0);
                  const variasFechas = lotes.length > 1;
                  return (
                    <React.Fragment key={m.medicamento_id}>
                      <tr>
                        <td className="px-3 py-2.5">
                          <button className="text-left text-primary-700 hover:underline font-medium" aria-expanded={abierto}
                            onClick={() => alternar(m.medicamento_id)}>
                            {m.nombre}
                          </button>
                          <div className="text-xs text-neutral-500">{TIPO_DOSIS_LABELS[m.tipo_dosis] || m.tipo_dosis}</div>
                        </td>
                        <td className={`px-3 py-2.5 text-right font-mono ${bajo ? 'text-bad-600 font-semibold' : ''}`}>{m.stock}</td>
                        {ubicacion.usa_minimo && <td className="px-3 py-2.5 text-right font-mono text-neutral-500">{m.minimo || '—'}</td>}
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          {variasFechas ? (
                            <span className="text-xs text-neutral-500">{lotes.length} fechas</span>
                          ) : proxima ? (
                            <>
                              <span className={`font-mono ${claseEstadoLote(estadoLote(proxima, hoy, dias))}`}>{formatFechaSola(proxima)}</span>
                              {estadoLote(proxima, hoy, dias) !== 'ok' && (
                                <div className={`text-xs ${claseEstadoLote(estadoLote(proxima, hoy, dias))}`}>{textoEstadoLote(proxima, hoy)}</div>
                              )}
                            </>
                          ) : <span className="text-neutral-400">{m.lotes.some(l => l.stock > 0) ? 'Sin fecha' : '—'}</span>}
                        </td>
                      </tr>
                      {!abierto && variasFechas && lotes.map((l) => {
                        const est = estadoLote(l.caducidad, hoy, dias);
                        return (
                          <tr key={`lote-${l.id}`} className="border-t-0" data-testid="lote-agrupado">
                            <td className="pl-8 pr-3 py-1 text-xs text-neutral-500">{TIPO_DOSIS_LABELS[m.tipo_dosis] || m.tipo_dosis}</td>
                            <td className={`px-3 py-1 text-right font-mono text-neutral-700 ${l.stock < 0 ? 'text-bad-600 font-semibold' : ''}`}>{l.stock}</td>
                            {ubicacion.usa_minimo && <td />}
                            <td className="px-3 py-1 whitespace-nowrap">
                              <span className={`font-mono ${claseEstadoLote(est)}`}>{l.caducidad ? formatFechaSola(l.caducidad) : 'Sin fecha'}</span>
                              {est !== 'ok' && est !== 'sin_fecha' && (
                                <span className={`ml-2 text-xs ${claseEstadoLote(est)}`}>{textoEstadoLote(l.caducidad, hoy)}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {abierto && (
                        <tr className="bg-neutral-50">
                          <td colSpan={ubicacion.usa_minimo ? 4 : 3} className="px-3 py-2">
                            {lotes.length === 0 ? (
                              <p className="text-sm text-neutral-500">No queda nada de este medicamento.</p>
                            ) : (
                              <ul className="divide-y divide-neutral-200">
                                {lotes.map((l) => {
                                  const est = estadoLote(l.caducidad, hoy, dias);
                                  return (
                                    <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                                      <span className={`font-mono ${claseEstadoLote(est)}`}>
                                        {l.caducidad ? formatFechaSola(l.caducidad) : 'Sin fecha'}
                                      </span>
                                      {est !== 'ok' && est !== 'sin_fecha' && (
                                        <span className={`text-xs ${claseEstadoLote(est)}`}>{textoEstadoLote(l.caducidad, hoy)}</span>
                                      )}
                                      <span className={`font-mono ${l.stock < 0 ? 'text-bad-600 font-semibold' : ''}`}>{l.stock} uds.</span>
                                      <span className="flex flex-wrap gap-x-3 sm:ml-auto">
                                        {l.stock > 0 && (
                                          <button className="text-primary-700 hover:underline" onClick={() => abrirPopup('uso', l, m)}>Usar</button>
                                        )}
                                        {l.stock > 0 && (
                                          <button className={`hover:underline font-medium ${est === 'caducado' ? 'text-bad-600' : 'text-primary-700'}`}
                                            onClick={() => abrirPopup('descarte', l, m)}>Descartar</button>
                                        )}
                                        {l.stock > 0 && (
                                          <button className="text-primary-700 hover:underline" onClick={() => abrirPopup('fecha', l, m)}>
                                            {l.caducidad ? 'Cambiar fecha' : 'Poner fecha'}
                                          </button>
                                        )}
                                        {l.stock > 0 && (
                                          <button className="text-primary-700 hover:underline" onClick={() => abrirPopup('traslado', l, m)}>Trasladar</button>
                                        )}
                                        <button className="text-neutral-500 hover:underline" onClick={() => abrirPopup('recuento', l, m)}>Recuento</button>
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <AnadirMedicacionForm isOpen={popup?.tipo === 'anadir'} ubicacion={ubicacion} medicamentos={catalogo}
        onClose={() => setPopup(null)} onHecho={hecho('Medicación añadida')} />
      <UsoForm isOpen={popup?.tipo === 'uso'} lote={popup?.lote} medicamento={popup?.medicamento}
        onClose={() => setPopup(null)} onHecho={hecho('Uso apuntado')} />
      <DescarteForm isOpen={popup?.tipo === 'descarte'} lote={popup?.lote} medicamento={popup?.medicamento} hoy={hoy} dias={dias}
        onClose={() => setPopup(null)} onHecho={hecho('Descarte apuntado')} />
      <FechaLoteForm isOpen={popup?.tipo === 'fecha'} lote={popup?.lote} medicamento={popup?.medicamento}
        onClose={() => setPopup(null)} onHecho={hecho('Fecha puesta')} />
      <TrasladoForm isOpen={popup?.tipo === 'traslado'} lote={popup?.lote} medicamento={popup?.medicamento}
        ubicaciones={ubicaciones} ubicacionActual={ubicacion} onClose={() => setPopup(null)} onHecho={hecho('Traslado apuntado')} />
      <RecuentoMedicacionForm isOpen={popup?.tipo === 'recuento'} lote={popup?.lote} medicamento={popup?.medicamento}
        onClose={() => setPopup(null)} onHecho={hecho(r => r?.message || 'Recuento apuntado')} />
      <CatalogoMedicamentos isOpen={popup?.tipo === 'catalogo'} onClose={() => setPopup(null)}
        onCambio={() => { cargar(); onCambio?.(); }} />
      <CargarListaMinimaForm isOpen={popup?.tipo === 'sembrar'} ubicaciones={[ubicacion]} onClose={() => setPopup(null)}
        onHecho={hecho(r => r?.message || 'Lista mínima cargada')} />
      <QuitarUbicacionForm isOpen={popup?.tipo === 'quitar'} ubicacion={ubicacion} onClose={() => setPopup(null)}
        onHecho={(r) => { setPopup(null); notify.success(r?.message || 'Quitada de medicación'); onQuitada?.(); }} />
    </div>
  );
}
