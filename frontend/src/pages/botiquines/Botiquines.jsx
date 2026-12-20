/**
 * pages/botiquines/Botiquines.jsx
 *
 * Lista de botiquines (v68, MAPA_CODIGO.md §2.15): los que se montan para un
 * evento concreto (carreras, kickboxing…). Cada tarjeta dice cuánto material
 * lleva, si algo está caducado y dónde está (en servicio o el próximo
 * trabajo). Alta con «+ Nuevo botiquín»; el material se añade en la ficha.
 *
 * Administradores y gestores. El buscador y «Ver retirados» van en la URL
 * (`useEstadoEnUrl`) para que «atrás» vuelva igual.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { botiquinesService } from '../../services/botiquines.service.js';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import { BotiquinForm } from '../../components/botiquines/FormulariosBotiquin.jsx';
import { useBuscadorEnUrl, useEstadoEnUrl } from '../../hooks/useNavegacion.js';
import { reportarFalloDeCarga } from '../../utils/reporteErrores.js';
import { textoCaducidad, resumenBotiquin, textoDondeEsta } from '../../utils/botiquines.js';
import { useNotification } from '../../context/NotificationContext.jsx';

export default function Botiquines() {
  const navigate = useNavigate();
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ q: '', retirados: '' });
  const [texto, setTexto] = useBuscadorEnUrl(url.q, (q) => cambiar({ q }));
  const verRetirados = url.retirados === '1';
  const [lista, setLista] = useState(null);
  const [error, setError] = useState(false);
  const [alta, setAlta] = useState(false);

  const cargar = useCallback(async () => {
    setError(false);
    try {
      const d = await botiquinesService.list({ retirados: verRetirados });
      setLista(d.botiquines);
    } catch (err) {
      setLista([]);
      setError(true);
      reportarFalloDeCarga(err, 'Botiquines');
    }
  }, [verRetirados]);

  useEffect(() => { setLista(null); cargar(); }, [cargar]);

  const visibles = useMemo(() => {
    const q = url.q.trim().toLowerCase();
    return (lista || []).filter(b => !q || b.nombre.toLowerCase().includes(q));
  }, [lista, url.q]);

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-[19px] font-semibold text-neutral-900">Botiquines</h1>
          <p className="text-neutral-500 text-sm">Material para un evento concreto, que se asigna a las ambulancias de un trabajo</p>
        </div>
        <button className="btn-primary shrink-0" onClick={() => setAlta(true)}>+ Nuevo botiquín</button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input className="input max-w-xs" type="search" placeholder="Buscar botiquín" aria-label="Buscar botiquín"
          value={texto} onChange={e => setTexto(e.target.value)} />
        <label className="flex items-center gap-2 text-sm text-neutral-700 min-h-[44px]">
          <input type="checkbox" checked={verRetirados} onChange={e => cambiar({ retirados: e.target.checked ? '1' : '' })} />
          Ver retirados
        </label>
      </div>

      {lista === null ? <PageLoading /> : error ? (
        <div className="card text-sm text-bad-700 flex items-center gap-3" role="alert">
          <span className="flex-1">No se pudieron cargar los botiquines</span>
          <button className="btn-secondary" onClick={() => { setLista(null); cargar(); }}>Reintentar</button>
        </div>
      ) : visibles.length === 0 ? (
        <div className="empty">
          <p className="empty-title">{lista.length === 0 ? 'Todavía no hay botiquines' : 'Ningún botiquín coincide'}</p>
          {lista.length === 0 && <p className="empty-hint">Crea uno con «+ Nuevo botiquín» y dale un nombre</p>}
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2" aria-label="Botiquines">
          {visibles.map(b => {
            const donde = textoDondeEsta(b);
            return (
              <li key={b.id}>
                <Link to={`/botiquines/${b.id}`} className={`card block hover:border-primary-300 space-y-1.5 ${b.activo ? '' : 'opacity-60'}`}
                  data-testid={`botiquin-${b.id}`}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-lg font-semibold text-neutral-900 leading-tight">{b.nombre}</p>
                    {!b.activo && <span className="badge-gray">Retirado</span>}
                    {b.caducados > 0 && <span className="badge-red">{b.caducados} caducado{b.caducados > 1 ? 's' : ''}</span>}
                  </div>
                  <p className="text-sm text-neutral-700">{resumenBotiquin(b)}</p>
                  {b.proxima_caducidad && (
                    <p className="text-xs text-neutral-500">Próxima caducidad <span className="font-mono">{textoCaducidad(b.proxima_caducidad)}</span></p>
                  )}
                  {donde && <p className={`text-xs ${b.en_servicio ? 'text-primary-700 font-medium' : 'text-neutral-500'}`}>{donde}</p>}
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      <BotiquinForm isOpen={alta} onClose={() => setAlta(false)}
        onHecho={(b) => { setAlta(false); notify.success('Botiquín creado'); navigate(`/botiquines/${b.id}`); }} />
    </div>
  );
}
