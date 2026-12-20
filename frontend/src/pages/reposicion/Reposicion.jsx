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
 * Cada aviso tiene «Repuesto» y «Descartar» (v59: quita el aviso sin decir
 * que se repuso; en «Repuestos» sale como «Descartado por…»). Si una
 * asignación dejó lo mismo sin marcar al iniciar y al finalizar, es una sola
 * tarjeta con las dos revisiones (`agruparFaltas`) y las acciones valen para
 * las dos.
 *
 * Desde la v68, el bloque «Botiquines»: lo gastado de un botiquín sale
 * APARTE del de la ambulancia, una tarjeta por (asignación, botiquín) con el
 * nombre del botiquín en grande (es lo que hay que rellenar). Su marca
 * «Repuesto» no toca stock: reponer de verdad es «Añadir del almacén» en la
 * ficha del botiquín, que la tarjeta enlaza.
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
import { agruparFaltas, nombreAmbulancia, nombreBotiquinReposicion, lineasBotiquin } from '../../utils/reposicion.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { PERMISSIONS } from '../../utils/constants.js';

const PENDIENTE = 'pendiente';
const REPUESTO = 'repuesto';
const TODAS = '';

// Los mismos chips que los filtros del almacén
const chip = (activo) => `px-3 py-1 rounded-full border text-sm ${activo ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`;

// Pie de las dos tarjetas: «Descartar» + «Repuesto», o quién lo cerró + «Deshacer»
function Pie({ r, pendiente, ocupado, onRepuesto, onDescartar, onDeshacer, anterior }) {
  return (
    <div className="px-4 py-2.5 bg-neutral-50 border-t border-neutral-100 flex items-center gap-3">
      {pendiente ? (
        <>
          <button className="btn-secondary ml-auto" onClick={onDescartar} disabled={!!ocupado}>
            {ocupado === 'descartar' ? 'Guardando…' : 'Descartar'}
          </button>
          <button className="btn-primary" onClick={onRepuesto} disabled={!!ocupado}>
            {ocupado === 'repuesto' ? 'Guardando…' : 'Repuesto'}
          </button>
        </>
      ) : (
        <>
          <p className="text-xs text-neutral-500 flex-1 min-w-0">
            {r.repuesto_por || !anterior
              ? <>{r.descartado ? 'Descartado' : 'Repuesto'}{r.repuesto_por ? ` por ${r.repuesto_por}` : ''} · <span className="font-mono">{formatDateTimeShort(r.repuesto_at)}</span></>
              : anterior}
          </p>
          <button className="text-sm text-neutral-500 hover:text-neutral-900 underline underline-offset-2 disabled:opacity-50"
            onClick={onDeshacer} disabled={!!ocupado}>
            Deshacer
          </button>
        </>
      )}
    </div>
  );
}

function Tarjeta({ r, apartado, ocupado, onRepuesto, onDescartar, onDeshacer }) {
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

      <Pie r={r} pendiente={pendiente} ocupado={ocupado}
        onRepuesto={() => onRepuesto(r)} onDescartar={() => onDescartar(r)} onDeshacer={() => onDeshacer(r)}
        anterior="Anterior a esta pantalla: se dio por repuesto" />
    </li>
  );
}

// Un botiquín con gasto (v68). `r.id` es de `asignacion_botiquines`: su clave
// de «ocupado» lleva prefijo `b` (los ids de las tres listas son de tablas distintas).
function TarjetaBotiquin({ r, apartado, ocupado, puedeReponer, onRepuesto, onDescartar, onDeshacer }) {
  const pendiente = apartado === PENDIENTE;
  const lineas = lineasBotiquin(r);
  return (
    <li className={`card p-0 overflow-hidden ${pendiente ? 'border-l-4 border-l-warn-500' : ''}`}>
      <div className="px-4 py-3 flex items-start gap-3 border-b border-neutral-100">
        <div className="flex-1 min-w-0">
          <p className="text-lg font-semibold text-neutral-900 leading-tight" data-testid="botiquin">
            {nombreBotiquinReposicion(r)}
          </p>
          <p className="text-xs text-neutral-500">
            En {nombreAmbulancia(r)}
            {r.trabajo && <> · <Link to={`/trabajos/${r.trabajo.id}?ver=${r.asignacion_id}`} className="text-primary-700 hover:underline">
              <span className="font-mono">{r.trabajo.identificador}</span>
            </Link></>}
          </p>
        </div>
        <div className="text-right text-xs text-neutral-500 shrink-0">
          <div>Cerrado</div>
          <div className="font-mono text-neutral-700">{formatDateTimeShort(r.finalizado_at)}</div>
        </div>
      </div>

      <div className="px-4 py-3 space-y-3 text-sm">
        {lineas.length > 0 && (
          <div>
            <p className="micro mb-1">Gastado del botiquín</p>
            <ul className="text-neutral-900 bg-neutral-50 rounded-md px-3 py-2 space-y-0.5">
              {lineas.map((t, i) => <li key={i} className="font-mono text-[13px]">{t}</li>)}
            </ul>
          </div>
        )}
        {r.textos.length > 0 && (
          <div>
            <p className="micro mb-1">Lo que escribió el equipo</p>
            <p className="whitespace-pre-line text-neutral-900 bg-neutral-50 rounded-md px-3 py-2">{r.textos.join('\n')}</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {r.cerrado_por && (
            <div className="min-w-0">
              <p className="micro">Cerró</p>
              <p className="text-neutral-700">{r.cerrado_por}</p>
            </div>
          )}
          {puedeReponer && (
            <Link to={`/botiquines/${r.botiquin.id}`} className="text-primary-700 hover:underline">
              Reponer desde el almacén →
            </Link>
          )}
        </div>
      </div>

      <Pie r={r} pendiente={pendiente} ocupado={ocupado}
        onRepuesto={() => onRepuesto(r)} onDescartar={() => onDescartar(r)} onDeshacer={() => onDeshacer(r)} />
    </li>
  );
}

const MOMENTO = { inicio: 'Al iniciar', fin: 'Al finalizar' };

// Un aviso de faltas de la revisión (v51): una revisión, o la de inicio y la de
// fin juntas si faltaba lo mismo. Los ids de `g.revisiones` son de REVISIONES.
function TarjetaFalta({ g, apartado, ocupado, onRepuesto, onDescartar, onDeshacer }) {
  const pendiente = apartado === PENDIENTE;
  const [r, fin] = g.revisiones;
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
          <div>{fin ? 'Al iniciar y al finalizar' : (MOMENTO[r.momento] || 'Revisión')}</div>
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
            <p className="micro mb-1">Lo que escribió quien revisó{fin ? ' al iniciar' : ''}</p>
            <p className="whitespace-pre-line text-neutral-700 italic">«{r.nota}»</p>
          </div>
        )}
        {fin && (
          <div className="border-l-2 border-neutral-200 pl-3 space-y-1" data-testid="falta-repetida">
            <p className="text-neutral-700">
              Al finalizar seguía faltando lo mismo · <span className="font-mono">{formatDateTimeShort(fin.created_at)}</span>
              {fin.revisado_por && fin.revisado_por !== r.revisado_por && <> · revisó {fin.revisado_por}</>}
            </p>
            {fin.nota && <p className="whitespace-pre-line text-neutral-700 italic">«{fin.nota}»</p>}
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

      <Pie r={r} pendiente={pendiente} ocupado={ocupado}
        onRepuesto={() => onRepuesto(g)} onDescartar={() => onDescartar(g)} onDeshacer={() => onDeshacer(g)} />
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
  const { hasPermission } = useAuth();
  const puedeReponerBotiquin = hasPermission(PERMISSIONS.GESTIONAR_BOTIQUINES);
  const [url, cambiar] = useEstadoEnUrl({ apartado: PENDIENTE, ambulancia: TODAS });
  const apartado = url.apartado === REPUESTO ? REPUESTO : PENDIENTE;
  const [lista, setLista] = useState([]);
  const [faltas, setFaltas] = useState([]);
  const [errorLista, setErrorLista] = useState(false);
  const [errorFaltas, setErrorFaltas] = useState(false);
  const [botiquines, setBotiquines] = useState([]);
  const [errorBotiquines, setErrorBotiquines] = useState(false);
  const [loading, setLoading] = useState(true);
  // { clave: 'g12' | 'f34', que: 'repuesto' | 'descartar' | 'deshacer' }
  const [ocupado, setOcupado] = useState(null);

  const cargar = useCallback(async () => {
    setLoading(true);
    const [gasto, falta, botiquin] = await Promise.allSettled([
      reposicionService.list(apartado),
      reposicionService.faltas(apartado),
      reposicionService.botiquines(apartado),
    ]);
    setErrorLista(gasto.status === 'rejected');
    setErrorFaltas(falta.status === 'rejected');
    setErrorBotiquines(botiquin.status === 'rejected');
    setLista(gasto.status === 'fulfilled' ? gasto.value : []);
    setFaltas(falta.status === 'fulfilled' ? falta.value : []);
    setBotiquines(botiquin.status === 'fulfilled' ? botiquin.value : []);
    if (gasto.status === 'rejected') notify.error('No se pudo cargar el material gastado');
    if (falta.status === 'rejected') notify.error('No se pudieron cargar las faltas de la revisión');
    if (botiquin.status === 'rejected') notify.error('No se pudo cargar el gasto de los botiquines');
    setLoading(false);
  }, [apartado, notify]);

  useEffect(() => { cargar(); }, [cargar]);

  // Las ambulancias que salen en el apartado, con cuántas tarjetas tiene cada una
  // (gasto y faltas juntas: el filtro vale para los dos bloques)
  const grupos = useMemo(() => agruparFaltas(faltas), [faltas]);
  const ambulancias = useMemo(() => {
    const porClave = new Map();
    for (const r of [...lista, ...grupos.map(g => g.revisiones[0]), ...botiquines]) {
      const clave = r.vehiculo ? String(r.vehiculo.id) : 'sin';
      const prev = porClave.get(clave);
      porClave.set(clave, { clave, nombre: nombreAmbulancia(r), n: (prev?.n || 0) + 1 });
    }
    return [...porClave.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es', { numeric: true }));
  }, [lista, grupos, botiquines]);
  const deLaAmbulancia = (r) => !url.ambulancia || (r.vehiculo ? String(r.vehiculo.id) : 'sin') === url.ambulancia;
  const visibles = lista.filter(deLaAmbulancia);
  const gruposVisibles = grupos.filter(g => deLaAmbulancia(g.revisiones[0]));
  const botiquinesVisibles = botiquines.filter(deLaAmbulancia);
  const total = lista.length + grupos.length + botiquines.length;

  // `ids`: una tarjeta de gasto es una asignación; una de faltas, una o dos
  // revisiones. `quitar`: de qué lista salen (los ids son de tablas distintas).
  const accion = async ({ clave, ids, que }, fn, mensaje, quitar) => {
    setOcupado({ clave, que });
    const hechas = [];
    try {
      for (const id of ids) { await fn(id); hechas.push(id); }
      notify.success(mensaje);
    } catch (err) {
      notify.error(err.response?.data?.message || 'No se pudo guardar');
    } finally {
      // Lo que sí se guardó sale de la lista aunque la segunda fallara
      if (hechas.length) quitar(l => l.filter(x => !hechas.includes(x.id)));
      setOcupado(null);
    }
  };
  const enUso = (clave) => (ocupado?.clave === clave ? ocupado.que : null);
  const enGasto = (r, que, fn, mensaje) => accion({ clave: `g${r.id}`, ids: [r.id], que }, fn, mensaje, setLista);
  // Clave `b…`: los ids de asignacion_botiquines no son los de las otras listas
  const enBotiquin = (r, que, fn, mensaje) => accion({ clave: `b${r.id}`, ids: [r.id], que }, fn, mensaje, setBotiquines);
  const enFaltas = (g, que, fn, mensaje) => accion(
    { clave: `f${g.clave}`, ids: g.revisiones.map(x => x.id), que }, fn, mensaje, setFaltas);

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

      {loading ? <PageLoading /> : total === 0 && !errorLista && !errorFaltas && !errorBotiquines ? (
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
            ) : gruposVisibles.length === 0 ? (
              <div className="card text-sm text-neutral-500">
                {faltas.length === 0 ? 'No falta nada en las revisiones' : 'No hay nada de esa ambulancia en este bloque'}
              </div>
            ) : (
              <ul className="space-y-3" aria-label={apartado === PENDIENTE ? 'Faltas pendientes de reponer' : 'Faltas repuestas'}>
                {gruposVisibles.map(g => (
                  <TarjetaFalta key={g.clave} g={g} apartado={apartado} ocupado={enUso(`f${g.clave}`)}
                    onRepuesto={(x) => enFaltas(x, 'repuesto', reposicionService.marcarFaltaRepuesta, `${nombreAmbulancia(x.revisiones[0])}: material repuesto`)}
                    onDescartar={(x) => enFaltas(x, 'descartar', reposicionService.descartarFalta, `${nombreAmbulancia(x.revisiones[0])}: aviso descartado`)}
                    onDeshacer={(x) => enFaltas(x, 'deshacer', reposicionService.deshacerFalta, 'Vuelve a estar pendiente')} />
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
                  <Tarjeta key={r.id} r={r} apartado={apartado} ocupado={enUso(`g${r.id}`)}
                    onRepuesto={(x) => enGasto(x, 'repuesto', reposicionService.marcarRepuesto, `${nombreAmbulancia(x)}: material repuesto`)}
                    onDescartar={(x) => enGasto(x, 'descartar', reposicionService.descartar, `${nombreAmbulancia(x)}: aviso descartado`)}
                    onDeshacer={(x) => enGasto(x, 'deshacer', reposicionService.deshacer, 'Vuelve a estar pendiente')} />
                ))}
              </ul>
            )}
          </section>

          <section className="space-y-3" aria-labelledby="bloque-botiquines">
            <h2 id="bloque-botiquines" className="text-sm font-semibold text-neutral-700">Botiquines</h2>
            {errorBotiquines ? (
              <ErrorLista texto="No se pudo cargar el gasto de los botiquines" onReintentar={cargar} />
            ) : botiquinesVisibles.length === 0 ? (
              <div className="card text-sm text-neutral-500">
                {botiquines.length === 0 ? 'No hay gasto de botiquines en este apartado' : 'No hay nada de esa ambulancia en este apartado'}
              </div>
            ) : (
              <ul className="space-y-3" aria-label={apartado === PENDIENTE ? 'Botiquines pendientes de reponer' : 'Botiquines repuestos'}>
                {botiquinesVisibles.map(r => (
                  <TarjetaBotiquin key={r.id} r={r} apartado={apartado} ocupado={enUso(`b${r.id}`)} puedeReponer={puedeReponerBotiquin}
                    onRepuesto={(x) => enBotiquin(x, 'repuesto', reposicionService.marcarBotiquinRepuesto, `${nombreBotiquinReposicion(x)}: marcado como repuesto`)}
                    onDescartar={(x) => enBotiquin(x, 'descartar', reposicionService.descartarBotiquin, `${nombreBotiquinReposicion(x)}: aviso descartado`)}
                    onDeshacer={(x) => enBotiquin(x, 'deshacer', reposicionService.deshacerBotiquin, 'Vuelve a estar pendiente')} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
