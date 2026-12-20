import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { presupuestosService } from '../../services/presupuestos.service.js';
import { trabajosService } from '../../services/trabajos.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { ESTADO_COLORS, ESTADO_LABELS } from '../../utils/constants.js';
import { formatDateTimeShort } from '../../utils/dateUtils.js';

/**
 * Recuadro «Trabajos» del presupuesto (v70, mapa §2.17): los trabajos que
 * nacieron de él (o se le vincularon), con «Desvincular», y un buscador para
 * vincular uno que ya existe y no tiene presupuesto.
 *
 * `trabajos` viene en el propio presupuesto. `aceptado` dice si el presupuesto
 * lo sigue estando: si no, el recuadro avisa en ámbar (los trabajos NO se
 * tocan al deshacer la aceptación; se decide a mano).
 */
export default function PresupuestoTrabajos({ presupuestoId, trabajos, aceptado, onCambio }) {
  const { notify } = useNotification();
  const [busqueda, setBusqueda] = useState('');
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  // El texto de la última búsqueda terminada: «no hay» solo se dice tras buscar
  const [buscado, setBuscado] = useState('');
  const [desvincular, setDesvincular] = useState(null);

  // Buscador con espera: solo trabajos sin presupuesto y que no estén ya aquí
  useEffect(() => {
    const q = busqueda.trim();
    if (q.length < 2) { setResultados([]); setBuscado(''); return undefined; }
    let vivo = true;
    const espera = setTimeout(async () => {
      setBuscando(true);
      try {
        const r = await trabajosService.list({ search: q, limit: 10 });
        if (vivo) setResultados((r?.data || []).filter(t => !t.presupuesto_id));
      } catch {
        if (vivo) setResultados([]);
      } finally {
        if (vivo) { setBuscando(false); setBuscado(q); }
      }
    }, 300);
    return () => { vivo = false; clearTimeout(espera); };
  }, [busqueda]);

  const vincular = async (t) => {
    try {
      const r = await presupuestosService.vincularTrabajo(presupuestoId, t.id);
      onCambio(r.trabajos);
      setBusqueda('');
      notify.success(`${t.identificador} vinculado`);
    } catch (err) {
      notify.error(err.message);
    }
  };

  const quitar = async () => {
    const t = desvincular;
    setDesvincular(null);
    try {
      const r = await presupuestosService.desvincularTrabajo(presupuestoId, t.id);
      onCambio(r.trabajos);
      notify.success(`${t.identificador} desvinculado`);
    } catch (err) {
      notify.error(err.message);
    }
  };

  const lista = trabajos || [];
  return (
    <section className="card space-y-3" data-testid="presupuesto-trabajos">
      <h2 className="text-sm font-semibold text-neutral-800">Trabajos</h2>
      {lista.length > 0 && !aceptado && (
        <p role="status" className="rounded-md border border-warn-200 bg-warn-50 text-warn-700 px-3 py-2 text-sm">
          El presupuesto ya no está aceptado.
        </p>
      )}
      {lista.length === 0 ? (
        <p className="text-sm text-neutral-500">Aún no tiene trabajo.</p>
      ) : (
        <ul className="divide-y divide-neutral-100">
          {lista.map(t => (
            <li key={t.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link to={`/trabajos/${t.id}`} className="font-mono text-sm text-primary-600 hover:text-primary-700">
                {t.identificador}
              </Link>
              <span className="text-sm text-neutral-800 min-w-0 flex-1 truncate">{t.nombre}</span>
              <span className={ESTADO_COLORS[t.estado] || 'badge-gray'}>{ESTADO_LABELS[t.estado] || t.estado}</span>
              <span className="text-xs text-neutral-500">{formatDateTimeShort(t.fecha_inicio)}</span>
              <button type="button" className="text-xs text-bad-600 hover:text-bad-700"
                onClick={() => setDesvincular(t)}>Desvincular</button>
            </li>
          ))}
        </ul>
      )}

      <div className="border-t border-neutral-100 pt-3 space-y-2">
        <label className="label" htmlFor="pre-vincular">Vincular un trabajo existente</label>
        <input id="pre-vincular" className="input" placeholder="Busca por nombre o identificador"
          value={busqueda} onChange={e => setBusqueda(e.target.value)} />
        {buscando && <p className="text-xs text-neutral-500">Buscando…</p>}
        {!buscando && buscado === busqueda.trim() && buscado.length >= 2 && resultados.length === 0 && (
          <p className="text-xs text-neutral-500">No hay trabajos sin presupuesto con ese texto.</p>
        )}
        {resultados.length > 0 && (
          <ul className="divide-y divide-neutral-100 rounded-md border border-neutral-200">
            {resultados.map(t => (
              <li key={t.id} className="px-3 py-2 flex items-center gap-3">
                <span className="font-mono text-xs text-neutral-600">{t.identificador}</span>
                <span className="text-sm flex-1 min-w-0 truncate">{t.nombre}</span>
                <button type="button" className="btn-secondary py-1 text-xs" onClick={() => vincular(t)}>Vincular</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ConfirmDialog isOpen={!!desvincular} onClose={() => setDesvincular(null)} onConfirm={quitar}
        title="¿Desvincular el trabajo?"
        message={`${desvincular?.identificador || ''} sigue existiendo, pero deja de estar enlazado a este presupuesto.`}
        confirmText="Desvincular" />
    </section>
  );
}
