/**
 * components/almacen/HistorialRopa.jsx
 * Historial de la ropa (MAPA_CODIGO.md §2.14): movimientos paginados con filtro
 * por tipo y por empleado, y, con un empleado elegido, lo que tiene ahora
 * (entregado − devuelto). Filtros en la URL con claves `ropa_*`: `tipo` y
 * `pagina` los usan ya otras vistas del almacén.
 */

import React, { useEffect, useState } from 'react';
import { almacenService } from '../../services/almacen.service.js';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { useEstadoEnUrl, paginaDeUrl } from '../../hooks/useNavegacion.js';
import { formatDateTime } from '../../utils/dateUtils.js';
import { cantidadConSigno } from '../../utils/almacen.js';
import {
  FILTROS_TIPO_ROPA, TIPO_MOV_ROPA, filtroHistorialRopa, paramsHistorialRopa, destinoRopa,
  etiquetaEmpleado, textoEntregado, devueltoTotal,
} from '../../utils/ropa.js';

const POR_PAGINA = 50;

function Chips({ opciones, valor, onCambiar, etiqueta }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={etiqueta}>
      {opciones.map(o => {
        const activo = valor === o.key;
        return (
          <button key={o.key || 'todos'} type="button" onClick={() => onCambiar(o.key)} aria-pressed={activo}
            className={`px-3 py-1 rounded-full border ${activo ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export default function HistorialRopa({ empleados = [], version = 0 }) {
  const [url, cambiar] = useEstadoEnUrl({ ropa_tipo: '', ropa_empleado: '', ropa_pagina: '1' });
  const pagina = paginaDeUrl(url.ropa_pagina);
  const f = filtroHistorialRopa({ tipo: url.ropa_tipo, empleado: url.ropa_empleado });
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [entregado, setEntregado] = useState(null);
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vivo = true;
    setFallo('');
    almacenService.ropaMovimientos(paramsHistorialRopa(f, pagina, POR_PAGINA))
      .then(d => vivo && setDatos(d))
      .catch(err => vivo && setFallo(err.message));
    return () => { vivo = false; };
  }, [f.tipo, f.empleado, pagina, version, intento]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let vivo = true;
    setEntregado(null);
    if (f.empleado) {
      almacenService.ropaEntregado(f.empleado)
        .then(d => vivo && setEntregado(d))
        .catch(() => vivo && setEntregado(null));
    }
    return () => { vivo = false; };
  }, [f.empleado, version]);

  // Cambiar el tipo borra el empleado y vuelve a la página 1, en una sola llamada
  const elegirTipo = (tipo) => cambiar({ ropa_tipo: tipo, ropa_empleado: '', ropa_pagina: '1' });

  const p = datos?.pagination;
  const elegido = empleados.find(e => String(e.id) === f.empleado);
  const nombreElegido = f.empleado === 'otros' ? 'Otros (texto libre)' : (elegido ? elegido.nombre : `Empleado #${f.empleado}`);
  const tiene = entregado ? textoEntregado(entregado) : [];
  const devuelto = entregado ? devueltoTotal(entregado) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 text-sm">
        <Chips etiqueta="Tipo de movimiento" opciones={FILTROS_TIPO_ROPA} valor={f.tipo} onCambiar={elegirTipo} />
        {(f.tipo === 'entrega' || f.tipo === 'devolucion') && (
          <div className="flex flex-wrap items-center gap-2 pl-3 border-l-2 border-primary-200">
            <select className="input py-1.5 text-sm w-full sm:w-auto" aria-label="Empleado" value={f.empleado}
              onChange={e => cambiar({ ropa_empleado: e.target.value, ropa_pagina: '1' })}>
              <option value="">Todos los empleados</option>
              <option value="otros">Otros (texto libre)</option>
              {empleados.map(e => <option key={e.id} value={e.id}>{etiquetaEmpleado(e)}</option>)}
            </select>
          </div>
        )}
        {p && <span className="text-neutral-500">{p.total} {p.total === 1 ? 'movimiento' : 'movimientos'}</span>}
      </div>

      {f.empleado && entregado && (
        <div className="card text-sm">
          <p className="font-semibold text-neutral-900">Tiene ahora {nombreElegido}</p>
          {tiene.length === 0 ? (
            <p className="text-neutral-600">No tiene nada ahora</p>
          ) : (
            <ul className="mt-1 text-neutral-700">
              {tiene.map(t => <li key={t.prenda}>{t.prenda}: <span className="font-mono">{t.detalle}</span></li>)}
            </ul>
          )}
          {devuelto > 0 && <p className="mt-1 text-neutral-500">Ha devuelto {devuelto}</p>}
        </div>
      )}

      {fallo ? (
        <div className="card text-sm">
          <p className="text-bad-600">{fallo}</p>
          <button className="btn-secondary mt-3 py-1.5 text-sm" onClick={() => setIntento(n => n + 1)}>Reintentar</button>
        </div>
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
                    <th className="px-3 py-2.5 text-left whitespace-nowrap">Tipo</th>
                    <th className="px-3 py-2.5 text-left">Prenda</th>
                    <th className="px-3 py-2.5 text-left">Talla</th>
                    <th className="px-3 py-2.5 text-right whitespace-nowrap">Cantidad</th>
                    <th className="px-3 py-2.5 text-left">Para</th>
                    <th className="px-3 py-2.5 text-left">Quién</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {datos.data.map(m => {
                    const t = TIPO_MOV_ROPA[m.tipo] || { label: m.tipo, clase: 'badge-gray' };
                    return (
                      <tr key={m.id}>
                        <td className="px-3 py-2.5 font-mono whitespace-nowrap">{formatDateTime(m.fecha)}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap"><span className={t.clase}>{t.label}</span></td>
                        <td className="px-3 py-2.5 text-neutral-900">{m.prenda}</td>
                        <td className="px-3 py-2.5 font-mono">{m.talla}</td>
                        <td className={`px-3 py-2.5 text-right font-mono whitespace-nowrap ${m.cantidad < 0 ? 'text-neutral-700' : 'text-ok-600'}`}>
                          {cantidadConSigno(m.cantidad)}
                        </td>
                        <td className="px-3 py-2.5">
                          {destinoRopa(m)}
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
              <button className="btn-secondary py-1.5" disabled={!p.hasPrev} onClick={() => cambiar({ ropa_pagina: String(pagina - 1) })}>Anterior</button>
              <span className="text-neutral-600">Página {p.page} de {p.totalPages}</span>
              <button className="btn-secondary py-1.5" disabled={!p.hasNext} onClick={() => cambiar({ ropa_pagina: String(pagina + 1) })}>Siguiente</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
