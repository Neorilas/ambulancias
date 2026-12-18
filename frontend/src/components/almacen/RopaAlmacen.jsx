/**
 * components/almacen/RopaAlmacen.jsx
 * La pestaña Ropa del almacén (MAPA_CODIGO.md §2.14): existencias por prenda y
 * talla (tabla en escritorio, tarjetas en móvil) e historial. Estado en la URL
 * con claves `ropa_*`. Solo la importa pages/almacen/Almacen.jsx.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { almacenService } from '../../services/almacen.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { useEstadoEnUrl } from '../../hooks/useNavegacion.js';
import { TALLAS_ROPA, filtrarPrendas } from '../../utils/ropa.js';
import {
  PrendaForm, EntradaRopaForm, EntregaRopaForm, DevolucionRopaForm, RecuentoRopaForm,
} from './FormulariosRopa.jsx';
import HistorialRopa from './HistorialRopa.jsx';

const celda = (n) => (n < 0 ? 'text-bad-600 font-semibold' : n === 0 ? 'text-neutral-300' : 'text-neutral-900');

function Acciones({ prenda, onAccion }) {
  const btn = 'btn-secondary py-1 px-2 text-xs';
  return (
    <div className="flex flex-wrap gap-1.5">
      <button className={btn} onClick={() => onAccion('entrada', prenda)}>Entrada</button>
      {prenda.total > 0 && <button className={btn} onClick={() => onAccion('entrega', prenda)}>Entrega</button>}
      <button className={btn} onClick={() => onAccion('devolucion', prenda)}>Devolución</button>
      <button className={btn} onClick={() => onAccion('recuento', prenda)}>Recuento</button>
    </div>
  );
}

export default function RopaAlmacen() {
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ ropa_ver: '', ropa_retiradas: '' });
  const historial = url.ropa_ver === 'historial';
  const retiradas = url.ropa_retiradas === '1';
  const [prendas, setPrendas] = useState([]);
  const [empleados, setEmpleados] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fallo, setFallo] = useState('');
  const [popup, setPopup] = useState(null);
  const [version, setVersion] = useState(0);

  // Solo pinta la última petición: dos «Reintentar» seguidos no dejan la más lenta.
  const peticion = useRef(0);
  const cargar = useCallback(async () => {
    const mia = ++peticion.current;
    setLoading(true);
    setFallo('');
    try {
      const { prendas: lista } = await almacenService.ropaPrendas();
      if (mia === peticion.current) setPrendas(lista);
    } catch (err) {
      if (mia === peticion.current) setFallo(err.message);
    } finally {
      if (mia === peticion.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    cargar();
    almacenService.ropaEmpleados().then(setEmpleados).catch(() => setEmpleados([]));
  }, [cargar]);

  const cerrar = () => setPopup(null);
  const hecho = (r) => {
    setPopup(null);
    if (r?.prenda || r?.id) {
      const nueva = r.prenda || r;
      setPrendas(lista => (lista.some(p => p.id === nueva.id)
        ? lista.map(p => (p.id === nueva.id ? nueva : p))
        : [...lista, nueva].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))));
    } else {
      cargar();
    }
    setVersion(v => v + 1);
    // Un empleado nuevo en el historial (entrega) puede no estar aún en la lista
    almacenService.ropaEmpleados().then(setEmpleados).catch(() => {});
    if (r?.message) notify.success(r.message);
  };

  const abrir = (tipo, prenda = null) => setPopup({ tipo, prenda });
  const visibles = filtrarPrendas(prendas, { retiradas });
  const chip = (activo) => `px-3 py-1 rounded-full border ${activo ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <div className="flex gap-1.5" role="group" aria-label="Vista de ropa">
          <button type="button" className={chip(!historial)} aria-pressed={!historial} onClick={() => cambiar({ ropa_ver: '' })}>Existencias</button>
          <button type="button" className={chip(historial)} aria-pressed={historial} onClick={() => cambiar({ ropa_ver: 'historial' })}>Historial</button>
        </div>
        <button className="btn-primary ml-auto" onClick={() => abrir('prenda')}>Nueva prenda</button>
      </div>

      {historial ? (
        <HistorialRopa empleados={empleados} version={version} />
      ) : loading ? <PageLoading /> : fallo ? (
        <div className="card text-sm">
          <p className="text-bad-600">{fallo}</p>
          <button className="btn-secondary mt-3 py-1.5 text-sm" onClick={cargar}>Reintentar</button>
        </div>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input type="checkbox" checked={retiradas} onChange={e => cambiar({ ropa_retiradas: e.target.checked ? '1' : '' })} />
            Ver retiradas
          </label>
          {visibles.length === 0 ? (
            <div className="empty">
              <p className="empty-title">Aún no hay prendas</p>
              <p className="empty-hint">Da de alta la primera con «Nueva prenda»</p>
            </div>
          ) : (
            <>
              <div className="hidden sm:block card p-0 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-neutral-50 text-neutral-600 text-xs uppercase">
                      <tr>
                        <th className="px-3 py-2.5 text-left sticky left-0 bg-superficie">Prenda</th>
                        {TALLAS_ROPA.map(t => <th key={t} className="px-2 py-2.5 text-right">{t}</th>)}
                        <th className="px-3 py-2.5 text-right">Total</th>
                        <th className="px-3 py-2.5 text-left">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {visibles.map(p => (
                        <tr key={p.id}>
                          <td className="px-3 py-2.5 sticky left-0 bg-superficie">
                            <button className="text-left font-medium text-neutral-900 hover:underline" onClick={() => abrir('prenda', p)}>
                              {p.nombre}
                            </button>
                            {!p.activo && <span className="ml-2 badge-gray">Retirada</span>}
                          </td>
                          {TALLAS_ROPA.map(t => (
                            <td key={t} className={`px-2 py-2.5 text-right font-mono ${celda(p.stock[t])}`}>{p.stock[t]}</td>
                          ))}
                          <td className="px-3 py-2.5 text-right font-mono font-bold">{p.total}</td>
                          <td className="px-3 py-2.5"><Acciones prenda={p} onAccion={abrir} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="sm:hidden space-y-3">
                {visibles.map(p => (
                  <div key={p.id} className="card space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <button className="text-left font-semibold text-neutral-900" onClick={() => abrir('prenda', p)}>{p.nombre}</button>
                      <span className="font-mono font-bold">{p.total}</span>
                    </div>
                    {!p.activo && <span className="badge-gray">Retirada</span>}
                    <div className="grid grid-cols-4 gap-2 text-center">
                      {TALLAS_ROPA.map(t => (
                        <div key={t}>
                          <div className="text-xs text-neutral-500">{t}</div>
                          <div className={`font-mono ${celda(p.stock[t])}`}>{p.stock[t]}</div>
                        </div>
                      ))}
                    </div>
                    <Acciones prenda={p} onAccion={abrir} />
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      <PrendaForm isOpen={popup?.tipo === 'prenda'} onClose={cerrar} prenda={popup?.prenda} onHecho={hecho} />
      <EntradaRopaForm isOpen={popup?.tipo === 'entrada'} onClose={cerrar} prenda={popup?.prenda} onHecho={hecho} />
      <EntregaRopaForm isOpen={popup?.tipo === 'entrega'} onClose={cerrar} prenda={popup?.prenda} empleados={empleados} onHecho={hecho} />
      <DevolucionRopaForm isOpen={popup?.tipo === 'devolucion'} onClose={cerrar} prenda={popup?.prenda} empleados={empleados} onHecho={hecho} />
      <RecuentoRopaForm isOpen={popup?.tipo === 'recuento'} onClose={cerrar} prenda={popup?.prenda} onHecho={hecho} />
    </div>
  );
}
