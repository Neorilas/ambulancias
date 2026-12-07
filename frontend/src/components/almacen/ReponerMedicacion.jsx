/**
 * components/almacen/ReponerMedicacion.jsx
 * Vista «Reponer» de Almacén: una tarjeta por (ubicación, medicamento) con lo
 * descartado sin reponer y/o lo que está por debajo del mínimo de UVI
 * (MAPA_CODIGO.md §2.13). Aquí se repone con un lote nuevo (la caducidad es
 * obligatoria) o se cierra un descarte sin reponer. También se lanza desde
 * aquí la carga de la lista mínima en las ubicaciones vacías.
 *
 * No es `/reposicion`: esa pantalla la ve también el gestor y esto es solo de
 * administración.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { almacenService } from '../../services/almacen.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { useEstadoEnUrl } from '../../hooks/useNavegacion.js';
import { formatFechaSola } from '../../utils/dateUtils.js';
import { ordenarUbicaciones } from '../../utils/medicacion.js';
import { ReponerForm, CerrarDescarteForm, CargarListaMinimaForm } from './FormulariosMedicacion.jsx';

export default function ReponerMedicacion({ ubicaciones, hoy, version, onCambio }) {
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ ubicacion: '' });
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [popup, setPopup] = useState(null); // { tipo, tarjeta, descarte }

  const cargar = useCallback(() => {
    setFallo('');
    return almacenService.medicacionPendientes({ ubicacion_id: url.ubicacion })
      .then(setDatos)
      .catch(err => setFallo(err.message));
  }, [url.ubicacion]);

  useEffect(() => { cargar(); }, [cargar, version]);

  const hecho = (mensaje) => (r) => {
    setPopup(null);
    notify.success(typeof mensaje === 'function' ? mensaje(r) : mensaje);
    cargar();
    onCambio?.();
  };

  const sinCargar = ubicaciones.filter(u => u.usa_minimo && !u.tiene_lotes);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {sinCargar.length > 0 && (
          <button className="btn-primary py-1.5 text-sm" onClick={() => setPopup({ tipo: 'sembrar' })}>
            Cargar la lista mínima en las vacías ({sinCargar.length})
          </button>
        )}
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
      ) : !datos ? <PageLoading /> : datos.tarjetas.length === 0 ? (
        <div className="empty">
          <p className="empty-title">No hay nada que reponer</p>
          <p className="empty-hint">Los descartes sin reponer y lo que quede bajo el mínimo de una UVI saldrán aquí.</p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {datos.tarjetas.map(t => (
            <article key={`${t.ubicacion_id}-${t.medicamento_id}`} className="card space-y-2" aria-label={`${t.ubicacion} ${t.medicamento}`}>
              <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                  <h3 className="text-base font-semibold text-neutral-900">{t.ubicacion}</h3>
                  <p className="text-sm text-neutral-700">{t.medicamento}</p>
                </div>
                <button className="btn-primary py-1.5 text-sm" onClick={() => setPopup({ tipo: 'reponer', tarjeta: t })}>Reponer</button>
              </div>
              <ul className="text-sm space-y-1">
                {t.descartes.map(d => (
                  <li key={d.id} className="flex flex-wrap items-center gap-x-2">
                    <span className="text-neutral-700">
                      {d.descartado} descartados{d.tipo === 'descarte_caducidad' ? ' por caducidad' : ''} el {formatFechaSola(d.fecha)}
                      {d.user ? ` por ${d.user}` : ''} · <span className="font-semibold text-bad-600">faltan {d.pendiente}</span>
                    </span>
                    <button className="text-neutral-500 hover:underline text-xs sm:ml-auto"
                      onClick={() => setPopup({ tipo: 'cerrar', tarjeta: t, descarte: d })}>Cerrar sin reponer</button>
                  </li>
                ))}
                {t.bajo_minimo && (
                  <li className="text-bad-600 font-semibold">Bajo mínimo: {t.bajo_minimo.stock_valido} de {t.bajo_minimo.minimo}</li>
                )}
              </ul>
            </article>
          ))}
        </div>
      )}

      <ReponerForm isOpen={popup?.tipo === 'reponer'} tarjeta={popup?.tarjeta} hoy={hoy}
        onClose={() => setPopup(null)} onHecho={hecho('Reposición apuntada')} />
      <CerrarDescarteForm isOpen={popup?.tipo === 'cerrar'} tarjeta={popup?.tarjeta} descarte={popup?.descarte}
        onClose={() => setPopup(null)} onHecho={hecho('Descarte cerrado sin reponer')} />
      <CargarListaMinimaForm isOpen={popup?.tipo === 'sembrar'} ubicaciones={sinCargar} todas
        onClose={() => setPopup(null)} onHecho={hecho(r => r?.message || 'Lista mínima cargada')} />
    </div>
  );
}
