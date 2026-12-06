/**
 * pages/reposicion/Reposicion.jsx
 *
 * Material gastado en las ambulancias pendiente de reponer (v48,
 * MAPA_CODIGO.md §2.11). Cada cierre de asignación que gastó material sale
 * aquí con la ambulancia bien grande (es lo que hay que ir a rellenar), lo
 * que escribió el equipo y el trabajo, hasta que alguien pulsa «Repuesto».
 * En «Repuestos» quedan los últimos, con quién lo marcó y un «Deshacer» por
 * si se pulsó por error.
 *
 * Desde la v51, encima del gasto, el bloque «Falta en la revisión»: una tarjeta
 * por cada revisión de material (al iniciar o al finalizar) que dejó algo sin
 * marcar, con el trabajo de donde viene, hasta que alguien pulsa «Repuesto».
 * Las dos listas se cargan por separado: si una falla, la otra se ve.
 *
 * Administradores, gestores y superadmin. El apartado y la ambulancia van en
 * la URL (`useEstadoEnUrl`): desde aquí se salta al trabajo y «atrás» vuelve
 * igual.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { reposicionService } from '../../services/reposicion.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading }     from '../../components/common/LoadingSpinner.jsx';
import { useEstadoEnUrl }  from '../../hooks/useNavegacion.js';
import { formatDateTimeShort } from '../../utils/dateUtils.js';
import { nombreAmbulancia } from '../../utils/reposicion.js';

const PENDIENTE = 'pendiente';
const REPUESTO = 'repuesto';
const TODAS = '';

// Los mismos chips que los filtros del almacén
const chip = (activo) => `px-3 py-1 rounded-full border text-sm ${activo ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`;

function Tarjeta({ r, apartado, ocupado, onRepuesto, onDeshacer }) {
  const pendiente = apartado === PENDIENTE;
  return (
    <li className={`card p-0 overflow-hidden ${pendiente ? 'border-l-4 border-l-warn-500' : ''}`}>
      <div className="px-4 py-3 flex items-start gap-3 border-b border-neutral-100">
        <div className="flex-1 min-w-0">
          <p className="text-lg font-semibold text-neutral-900 leading-tight" data-testid="ambulancia">
            {nombreAmbulancia(r)}
          </p>
          {r.vehiculo?.alias && r.vehiculo?.matricula && (
            <p className="text-xs font-mono text-neutral-500">{r.vehiculo.matricula}</p>
          )}
        </div>
        <div className="text-right text-xs text-neutral-500 shrink-0">
          <div>Cerrado</div>
          <div className="font-mono text-neutral-700">{formatDateTimeShort(r.finalizado_at)}</div>
        </div>
      </div>

      <div className="px-4 py-3 space-y-3 text-sm">
        <div>
          <p className="micro mb-1">Lo que escribió el equipo</p>
          <p className="whitespace-pre-line text-neutral-900 bg-neutral-50 rounded-md px-3 py-2">{r.material_usado || '—'}</p>
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <div className="min-w-0">
            <p className="micro">Trabajo</p>
            {r.trabajo ? (
              <Link to={`/trabajos/${r.trabajo.id}?ver=${r.id}`} className="text-primary-700 hover:underline">
                <span className="font-mono">{r.trabajo.identificador}</span>
                {r.trabajo.nombre && <span> · {r.trabajo.nombre}</span>}
              </Link>
            ) : <span className="text-neutral-500">Asignación suelta, sin trabajo</span>}
          </div>
          {(r.equipo.length > 0 || r.cerrado_por) && (
            <div className="min-w-0">
              <p className="micro">Equipo</p>
              <p className="text-neutral-700">
                {r.equipo.length ? r.equipo.map(m => m.nombre).join(', ') : r.cerrado_por}
              </p>
            </div>
          )}
        </div>
      </div>

      <div className="px-4 py-2.5 bg-neutral-50 border-t border-neutral-100 flex items-center gap-3">
        {pendiente ? (
          <button className="btn-primary ml-auto" onClick={() => onRepuesto(r)} disabled={ocupado}>
            {ocupado ? 'Guardando…' : 'Repuesto'}
          </button>
        ) : (
          <>
            <p className="text-xs text-neutral-500 flex-1 min-w-0">
              {r.repuesto_por
                ? <>Repuesto por {r.repuesto_por} · <span className="font-mono">{formatDateTimeShort(r.repuesto_at)}</span></>
                : 'Anterior a esta pantalla: se dio por repuesto'}
            </p>
            <button className="text-sm text-neutral-500 hover:text-neutral-900 underline underline-offset-2 disabled:opacity-50"
              onClick={() => onDeshacer(r)} disabled={ocupado}>
              Deshacer
            </button>
          </>
        )}
      </div>
    </li>
  );
}

const MOMENTO = { inicio: 'Al iniciar', fin: 'Al finalizar' };

// Una revisión de material con faltas (v51). r.id es el de la REVISIÓN.
function TarjetaFalta({ r, apartado, ocupado, onRepuesto, onDeshacer }) {
  const pendiente = apartado === PENDIENTE;
  return (
    <li className={`card p-0 overflow-hidden ${pendiente ? 'border-l-4 border-l-warn-500' : ''}`}>
      <div className="px-4 py-3 flex items-start gap-3 border-b border-neutral-100">
        <div className="flex-1 min-w-0">
          <p className="text-lg font-semibold text-neutral-900 leading-tight" data-testid="ambulancia-falta">
            {nombreAmbulancia(r)}
          </p>
          {r.vehiculo?.alias && r.vehiculo?.matricula && (
            <p className="text-xs font-mono text-neutral-500">{r.vehiculo.matricula}</p>
          )}
        </div>
        <div className="text-right text-xs text-neutral-500 shrink-0">
          <div>{MOMENTO[r.momento] || 'Revisión'}</div>
          <div className="font-mono text-neutral-700">{formatDateTimeShort(r.created_at)}</div>
        </div>
      </div>

      <div className="px-4 py-3 space-y-3 text-sm">
        <div>
          <p className="micro mb-1">Faltaba</p>
          <p className="text-neutral-900 bg-neutral-50 rounded-md px-3 py-2">{r.faltaban.length ? r.faltaban.join(', ') : '—'}</p>
        </div>
        {r.nota && (
          <div>
            <p className="micro mb-1">Lo que escribió quien revisó</p>
            <p className="whitespace-pre-line text-neutral-700 italic">«{r.nota}»</p>
          </div>
        )}
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <div className="min-w-0">
            <p className="micro">Trabajo</p>
            {r.trabajo ? (
              <Link to={`/trabajos/${r.trabajo.id}?ver=${r.asignacion_id}`} className="text-primary-700 hover:underline">
                <span className="font-mono">{r.trabajo.identificador}</span>
                {r.trabajo.nombre && <span> · {r.trabajo.nombre}</span>}
              </Link>
            ) : (
              <Link to={`/asignaciones/${r.asignacion_id}`} className="text-primary-700 hover:underline">
                Asignación suelta, sin trabajo
              </Link>
            )}
          </div>
          {r.revisado_por && (
            <div className="min-w-0">
              <p className="micro">Revisó</p>
              <p className="text-neutral-700">{r.revisado_por}</p>
            </div>
          )}
        </div>
      </div>

      <div className="px-4 py-2.5 bg-neutral-50 border-t border-neutral-100 flex items-center gap-3">
        {pendiente ? (
          <button className="btn-primary ml-auto" onClick={() => onRepuesto(r)} disabled={ocupado}>
            {ocupado ? 'Guardando…' : 'Repuesto'}
          </button>
        ) : (
          <>
            <p className="text-xs text-neutral-500 flex-1 min-w-0">
              Repuesto{r.repuesto_por ? ` por ${r.repuesto_por}` : ''} · <span className="font-mono">{formatDateTimeShort(r.repuesto_at)}</span>
            </p>
            <button className="text-sm text-neutral-500 hover:text-neutral-900 underline underline-offset-2 disabled:opacity-50"
              onClick={() => onDeshacer(r)} disabled={ocupado}>
              Deshacer
            </button>
          </>
        )}
      </div>
    </li>
  );
}

// Un fallo de una de las dos listas no vacía la otra
function ErrorLista({ texto, onReintentar }) {
  return (
    <div className="card text-sm text-bad-700 flex items-center gap-3" role="alert">
      <span className="flex-1">{texto}</span>
      <button className="btn-secondary" onClick={onReintentar}>Reintentar</button>
    </div>
  );
}

export default function Reposicion() {
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ apartado: PENDIENTE, ambulancia: TODAS });
  const apartado = url.apartado === REPUESTO ? REPUESTO : PENDIENTE;
  const [lista, setLista] = useState([]);
  const [faltas, setFaltas] = useState([]);
  const [errorLista, setErrorLista] = useState(false);
  const [errorFaltas, setErrorFaltas] = useState(false);
  const [loading, setLoading] = useState(true);
  const [ocupado, setOcupado] = useState(null);

  const cargar = useCallback(async () => {
    setLoading(true);
    const [gasto, falta] = await Promise.allSettled([
      reposicionService.list(apartado),
      reposicionService.faltas(apartado),
    ]);
    setErrorLista(gasto.status === 'rejected');
    setErrorFaltas(falta.status === 'rejected');
    setLista(gasto.status === 'fulfilled' ? gasto.value : []);
    setFaltas(falta.status === 'fulfilled' ? falta.value : []);
    if (gasto.status === 'rejected') notify.error('No se pudo cargar el material gastado');
    if (falta.status === 'rejected') notify.error('No se pudieron cargar las faltas de la revisión');
    setLoading(false);
  }, [apartado, notify]);

  useEffect(() => { cargar(); }, [cargar]);

  // Las ambulancias que salen en el apartado, con cuántas tarjetas tiene cada una
  // (gasto y faltas juntas: el filtro vale para los dos bloques)
  const ambulancias = useMemo(() => {
    const porClave = new Map();
    for (const r of [...lista, ...faltas]) {
      const clave = r.vehiculo ? String(r.vehiculo.id) : 'sin';
      const prev = porClave.get(clave);
      porClave.set(clave, { clave, nombre: nombreAmbulancia(r), n: (prev?.n || 0) + 1 });
    }
    return [...porClave.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
  }, [lista, faltas]);
  const delFiltro = (l) => (url.ambulancia
    ? l.filter(r => (r.vehiculo ? String(r.vehiculo.id) : 'sin') === url.ambulancia)
    : l);
  const visibles = delFiltro(lista);
  const faltasVisibles = delFiltro(faltas);
  const total = lista.length + faltas.length;

  // `quitar`: de qué lista sale la tarjeta (los ids de gasto y de faltas son de tablas distintas)
  const accion = async (r, fn, mensaje, quitar = setLista) => {
    setOcupado(`${quitar === setLista ? 'g' : 'f'}${r.id}`);
    try {
      await fn(r.id);
      quitar(l => l.filter(x => x.id !== r.id));
      notify.success(mensaje);
    } catch (err) {
      notify.error(err.response?.data?.message || 'No se pudo guardar');
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="text-[19px] font-semibold text-neutral-900">Reposición de material</h1>
        <p className="text-neutral-500 text-sm">Material gastado en las ambulancias durante los servicios</p>
      </div>

      <div className="tabs">
        {[[PENDIENTE, 'Pendientes'], [REPUESTO, 'Repuestos']].map(([clave, texto]) => (
          <button key={clave} aria-pressed={apartado === clave}
            className={apartado === clave ? 'tab-active' : 'tab'}
            onClick={() => cambiar({ apartado: clave, ambulancia: TODAS })}>
            {texto}{clave === PENDIENTE && apartado === PENDIENTE && !loading ? ` (${total})` : ''}
          </button>
        ))}
      </div>

      {loading ? <PageLoading /> : total === 0 && !errorLista && !errorFaltas ? (
        <div className="empty">
          <p className="empty-title">{apartado === PENDIENTE ? 'No hay material pendiente de reponer' : 'Todavía no se ha repuesto nada'}</p>
          <p className="empty-hint">
            {apartado === PENDIENTE
              ? 'Cuando un equipo cierre un servicio con gasto de material, aparecerá aquí'
              : 'Lo que se marque como repuesto quedará aquí'}
          </p>
        </div>
      ) : (
        <>
          {ambulancias.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por ambulancia">
              <button className={chip(!url.ambulancia)} aria-pressed={!url.ambulancia}
                onClick={() => cambiar({ ambulancia: TODAS })}>
                Todas
              </button>
              {ambulancias.map(a => (
                <button key={a.clave} aria-pressed={url.ambulancia === a.clave}
                  className={chip(url.ambulancia === a.clave)}
                  onClick={() => cambiar({ ambulancia: a.clave })}>
                  {a.nombre} <span className="font-mono opacity-70">{a.n}</span>
                </button>
              ))}
            </div>
          )}
          <section className="space-y-3" aria-labelledby="bloque-faltas">
            <h2 id="bloque-faltas" className="text-sm font-semibold text-neutral-700">Falta en la revisión</h2>
            {errorFaltas ? (
              <ErrorLista texto="No se pudieron cargar las faltas de la revisión" onReintentar={cargar} />
            ) : faltasVisibles.length === 0 ? (
              <div className="card text-sm text-neutral-500">
                {faltas.length === 0 ? 'No falta nada en las revisiones' : 'No hay nada de esa ambulancia en este bloque'}
              </div>
            ) : (
              <ul className="space-y-3" aria-label={apartado === PENDIENTE ? 'Faltas pendientes de reponer' : 'Faltas repuestas'}>
                {faltasVisibles.map(r => (
                  <TarjetaFalta key={r.id} r={r} apartado={apartado} ocupado={ocupado === `f${r.id}`}
                    onRepuesto={(x) => accion(x, reposicionService.marcarFaltaRepuesta, `${nombreAmbulancia(x)}: material repuesto`, setFaltas)}
                    onDeshacer={(x) => accion(x, reposicionService.deshacerFalta, 'Vuelve a estar pendiente', setFaltas)} />
                ))}
              </ul>
            )}
          </section>

          <section className="space-y-3" aria-labelledby="bloque-gasto">
            <h2 id="bloque-gasto" className="text-sm font-semibold text-neutral-700">Material gastado</h2>
            {errorLista ? (
              <ErrorLista texto="No se pudo cargar el material gastado" onReintentar={cargar} />
            ) : visibles.length === 0 ? (
              <div className="card text-sm text-neutral-500">
                {lista.length === 0 ? 'No hay material gastado en este apartado' : 'No hay nada de esa ambulancia en este apartado'}
              </div>
            ) : (
              <ul className="space-y-3" aria-label={apartado === PENDIENTE ? 'Pendientes de reponer' : 'Repuestos'}>
                {visibles.map(r => (
                  <Tarjeta key={r.id} r={r} apartado={apartado} ocupado={ocupado === `g${r.id}`}
                    onRepuesto={(x) => accion(x, reposicionService.marcarRepuesto, `${nombreAmbulancia(x)}: material repuesto`)}
                    onDeshacer={(x) => accion(x, reposicionService.deshacer, 'Vuelve a estar pendiente')} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
