/**
 * components/postulantes/ListaCorrecciones.jsx
 * Los avisos de «dato mal sacado» de todos los postulantes (MAPA_CODIGO.md
 * §2.16), con filtro pendientes / revisadas y «Marcar revisada». Es el
 * registro que se mira (a mano o en una sesión con Claude) para ajustar
 * `postulantes.utils.js`.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { postulantesService } from '../../services/postulantes.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { CAMPO_CORRECCION_LABELS } from '../../utils/postulantes.js';
import { formatDateTime } from '../../utils/dateUtils.js';

export default function ListaCorrecciones({ onAbrir, onPendientes }) {
  const { notify } = useNotification();
  const [revisada, setRevisada] = useState('0');
  const [pagina, setPagina] = useState(1);
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState(false);

  const cargar = useCallback(async () => {
    setFallo(false);
    try {
      const d = await postulantesService.listarCorrecciones({ revisada, page: pagina });
      setDatos(d);
      onPendientes?.(d.pendientes);
    } catch {
      setDatos(null);
      setFallo(true);
    }
  }, [revisada, pagina, onPendientes]);

  useEffect(() => { cargar(); }, [cargar]);

  const marcar = async (c) => {
    try {
      await postulantesService.marcarCorreccion(c.id, !c.revisada);
      await cargar();
    } catch (err) {
      notify.error(err.message);
    }
  };

  return (
    <section className="space-y-3" aria-label="Datos mal sacados">
      <div className="flex items-center gap-2">
        <select className="input w-auto" aria-label="Filtrar avisos" value={revisada}
          onChange={e => { setRevisada(e.target.value); setPagina(1); }}>
          <option value="0">Pendientes</option>
          <option value="1">Revisadas</option>
        </select>
        <p className="text-sm text-neutral-500">Lo que se ha apuntado como mal sacado, para ajustar las reglas de extracción.</p>
      </div>
      {fallo ? (
        <div className="card p-4 text-sm space-y-2">
          <p className="text-bad-600">No se pudieron cargar los avisos.</p>
          <button className="btn-secondary" onClick={cargar}>Reintentar</button>
        </div>
      ) : !datos ? <PageLoading /> : datos.items.length === 0 ? (
        <div className="card p-6 text-center text-sm text-neutral-500">
          {revisada === '0' ? 'No hay avisos pendientes' : 'No hay avisos revisados'}
        </div>
      ) : (
        <>
          <ul className="space-y-2">
            {datos.items.map(c => (
              <li key={c.id} className="card p-3 text-sm space-y-1">
                <p className="text-neutral-900">
                  <span className="font-medium">{c.postulante_nombre}</span>
                  <span className="text-neutral-500"> · {CAMPO_CORRECCION_LABELS[c.campo] || c.campo} · {formatDateTime(c.created_at)}{c.creada_por ? ` · ${c.creada_por}` : ''}</span>
                </p>
                {c.campo !== 'otro' && (
                  <p className="text-neutral-600">
                    Sacó <span className="font-mono break-all">{c.valor_extraido || '(vacío)'}</span>
                    {c.valor_correcto && <> y debía ser <span className="font-mono break-all">{c.valor_correcto}</span></>}
                  </p>
                )}
                <p className="whitespace-pre-wrap break-words">{c.motivo}</p>
                <div className="flex gap-2 pt-1">
                  <button className="btn-secondary py-1 text-sm" onClick={() => onAbrir(c.postulante_id)}>Abrir ficha</button>
                  <button className="btn-secondary py-1 text-sm" onClick={() => marcar(c)}>
                    {c.revisada ? 'Volver a pendiente' : 'Marcar revisada'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {datos.pages > 1 && (
            <div className="flex items-center justify-center gap-3 text-sm">
              <button className="btn-secondary py-1.5" disabled={pagina <= 1} onClick={() => setPagina(p => p - 1)}>Anterior</button>
              <span className="text-neutral-600">Página {datos.page} de {datos.pages}</span>
              <button className="btn-secondary py-1.5" disabled={pagina >= datos.pages} onClick={() => setPagina(p => p + 1)}>Siguiente</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
