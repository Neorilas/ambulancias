/**
 * components/almacen/CaducidadesMedicacion.jsx
 * Vista «Caducidades» de Almacén: lo caducado, lo que caduca pronto y lo que
 * no tiene fecha, en todas las ubicaciones, por fecha (MAPA_CODIGO.md §2.13).
 * Desde cada fila se descarta lo caducado o se pone fecha a lo que no la tiene.
 *
 * Filtros en la URL: `?estado=caducado|pronto|sin_fecha&ubicacion=`.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { almacenService } from '../../services/almacen.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { useEstadoEnUrl } from '../../hooks/useNavegacion.js';
import { formatFechaSola } from '../../utils/dateUtils.js';
import { claseEstadoLote, ordenarUbicaciones, textoEstadoLote } from '../../utils/medicacion.js';
import { DescarteForm, FechaLoteForm } from './FormulariosMedicacion.jsx';

const ESTADOS = ['caducado', 'pronto', 'sin_fecha'];

export default function CaducidadesMedicacion({ ubicaciones, version, onCambio }) {
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ estado: 'caducado', ubicacion: '' });
  // El `estado` de la URL puede venir de otra vista (los chips de Stock): se ignora si no es de esta
  const estado = ESTADOS.includes(url.estado) ? url.estado : 'caducado';
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [popup, setPopup] = useState(null); // { tipo, fila }

  const cargar = useCallback(() => {
    setFallo('');
    return almacenService.medicacionCaducidades({ estado, ubicacion_id: url.ubicacion })
      .then(setDatos)
      .catch(err => setFallo(err.message));
  }, [estado, url.ubicacion]);

  useEffect(() => { cargar(); }, [cargar, version]);

  const hecho = (mensaje) => () => {
    setPopup(null);
    notify.success(mensaje);
    cargar();
    onCambio?.();
  };

  const rec = datos?.recuentos || { caducado: 0, pronto: 0, sin_fecha: 0 };
  const chips = [
    { key: 'caducado', label: 'Caducados', n: rec.caducado },
    { key: 'pronto', label: `Por caducar (${datos?.dias_aviso ?? 30} d)`, n: rec.pronto },
    { key: 'sin_fecha', label: 'Sin fecha', n: rec.sin_fecha },
  ];
  const lote = popup && { id: popup.fila.lote_id, caducidad: popup.fila.caducidad, stock: popup.fila.stock };
  const medicamento = popup && { nombre: popup.fila.medicamento };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Estado de la caducidad">
          {chips.map(c => (
            <button key={c.key} type="button" aria-pressed={estado === c.key} onClick={() => cambiar({ estado: c.key })}
              className={`px-3 py-1 rounded-full border ${estado === c.key ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
              {c.label} · {c.n}
            </button>
          ))}
        </div>
        <select className="input py-1.5 text-sm w-auto sm:ml-auto" value={url.ubicacion} aria-label="Ubicación"
          onChange={e => cambiar({ ubicacion: e.target.value })}>
          <option value="">Todas las ubicaciones</option>
          {ordenarUbicaciones(ubicaciones).map(u => <option key={u.id} value={u.id}>{u.nombre}</option>)}
        </select>
      </div>

      {fallo ? (
        <div className="card text-sm">
          <p className="text-bad-600">{fallo}</p>
          <button className="btn-secondary mt-3 py-1.5 text-sm" onClick={cargar}>Reintentar</button>
        </div>
      ) : !datos ? <PageLoading /> : datos.lotes.length === 0 ? (
        <div className="card text-sm text-neutral-500">
          {estado === 'caducado' ? 'No hay nada caducado' : estado === 'pronto' ? `Nada caduca en los próximos ${datos.dias_aviso} días` : 'Todo tiene fecha'}
        </div>
      ) : (
        <ul className="card p-0 divide-y divide-neutral-100">
          {datos.lotes.map(f => (
            <li key={f.lote_id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <div className="min-w-[8rem]">
                <p className={`font-mono ${claseEstadoLote(f.estado)}`}>{f.caducidad ? formatFechaSola(f.caducidad) : 'Sin fecha'}</p>
                {f.caducidad && <p className={`text-xs ${claseEstadoLote(f.estado)}`}>{textoEstadoLote(f.caducidad, datos.hoy)}</p>}
              </div>
              <p className="text-base font-semibold text-neutral-900 min-w-[5rem]">{f.ubicacion}</p>
              <p className="flex-1 min-w-[10rem] text-sm text-neutral-700">{f.medicamento}</p>
              <p className="font-mono text-sm">{f.stock} uds.</p>
              {f.estado === 'sin_fecha' ? (
                <button className="btn-secondary py-1.5 text-sm" onClick={() => setPopup({ tipo: 'fecha', fila: f })}>Poner fecha</button>
              ) : (
                <button className={`py-1.5 text-sm ${f.estado === 'caducado' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setPopup({ tipo: 'descarte', fila: f })}>Descartar</button>
              )}
            </li>
          ))}
        </ul>
      )}

      <DescarteForm isOpen={popup?.tipo === 'descarte'} lote={lote} medicamento={medicamento} hoy={datos?.hoy} dias={datos?.dias_aviso}
        onClose={() => setPopup(null)} onHecho={hecho('Descarte apuntado')} />
      <FechaLoteForm isOpen={popup?.tipo === 'fecha'} lote={lote} medicamento={medicamento}
        onClose={() => setPopup(null)} onHecho={hecho('Fecha puesta')} />
    </div>
  );
}
