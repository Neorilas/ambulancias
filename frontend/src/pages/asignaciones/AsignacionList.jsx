import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { asignacionesService } from '../../services/asignaciones.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { useFeatures } from '../../context/FeaturesContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import ConfirmDialog from '../../components/common/ConfirmDialog.jsx';
import {
  formatDateTime, formatDateTimeShort, inicioServicioPermitidoDesde, esProntoParaIniciar,
} from '../../utils/dateUtils.js';
import useAhora from '../../hooks/useAhora.js';
import { ASIGNACION_ESTADO_LABELS } from '../../utils/constants.js';
import { estadoVisible } from '../../utils/pasosAsignacion.js';
import AsignacionForm from './AsignacionForm.jsx';
import AsignacionDetalle from './AsignacionDetalle.jsx';
import { resumenNombres } from '../../utils/miembrosAsignacion.js';
import { useEstadoEnUrl, paginaDeUrl, usePanelEnUrl } from '../../hooks/useNavegacion.js';

const ESTADOS = ['', 'programada', 'activa', 'finalizada', 'cancelada'];

// La marca «A revisar» del listado. 'jornada_sola' es de las jornadas por día
// (v39): una se quedó sin «Fin de jornada» y se cerró sola.
const TEXTO_REVISAR = {
  sin_fin:      'A revisar: sin fin evento',
  pegado:       'A revisar: fin evento',
  jornada_sola: 'A revisar: jornada sin cerrar',
};
const TITULO_REVISAR = {
  sin_fin:      'Finalizada sin pulsar «Fin evento/servicio»',
  pegado:       'Fin del evento/servicio (o de la última jornada) pulsado justo antes de finalizar la asignación: probablemente ya en base',
  jornada_sola: 'Una jornada se quedó sin «Fin de jornada» y se cerró sola a su hora prevista',
};

export default function AsignacionList() {
  const { notify } = useNotification();
  const { features, isFeatureEnabled } = useFeatures();
  const { canManageTrabajos } = useAuth();
  // D9: con Trabajos encendido, una ambulancia se da de alta desde su trabajo
  // y este listado queda como vista operativa, sin botón de alta. Se mira la
  // lista REAL de flags y no isFeatureEnabled, que al superadmin le dice que
  // sí a todo: con el flag apagado (hasta la fase 7) el alta suelta es la
  // única que tiene gestión y no puede desaparecer.
  const altaSuelta      = !features.includes('menu_trabajos');
  const trabajosVisibles = isFeatureEnabled('menu_trabajos');

  const [asignaciones, setAsignaciones] = useState([]);
  const [pagination,   setPagination]   = useState(null);
  const [loading,      setLoading]      = useState(false);
  const [showForm,     setShowForm]     = useState(false);
  const [editItem,     setEditItem]     = useState(null);
  const [deleteId,     setDeleteId]     = useState(null);
  const [deleting,     setDeleting]     = useState(false);

  // `?id=<n>` es el detalle abierto: así enlazan a una asignación la ficha del
  // vehículo, el mapa de flota y la alarma (`rutaAsignacion`), y así lo abre
  // pinchar una fila (con push: el «atrás» del móvil lo cierra y deja en el
  // listado). Sale de la URL y no de un estado, para que funcione también si
  // ya se estaba en el listado (la alarma se ve desde cualquier pantalla).
  // Al cerrarlo se quita: si no, recargar volvería a abrirlo y volver a pulsar
  // el mismo enlace no cambiaría el parámetro y no haría nada.
  const [idUrl, abrirDetalle, cerrarDetalle] = usePanelEnUrl('id', { alCerrar: () => load() });
  const detalleId = Number(idUrl) || null;
  // La página y el estado también van en la URL: al volver del trabajo de una
  // asignación (su enlace) se sigue en la misma página y con el mismo filtro.
  const [url, cambiarUrl] = useEstadoEnUrl({ page: '1', estado: '', trabajo_id: '', revisar: '' });
  const page    = paginaDeUrl(url.page);
  const estado  = url.estado;
  const setPage = (fn) => cambiarUrl({ page: fn(page) });
  // `?trabajo_id=N` (o `sin`): las ambulancias de un trabajo, o las del
  // modelo antiguo que no tienen.
  const trabajoFiltro = url.trabajo_id;
  const quitarFiltroTrabajo = () => cambiarUrl({ trabajo_id: '', page: 1 });
  // `?revisar=fin_evento`: las marcadas para revisión porque el fin del evento
  // se pulsó pegado al cierre o no se pulsó (backend, `revisar_fin_evento`).
  // Es para administradores, gestores y superadmin, los mismos que abren esta
  // pantalla (`requiredPermission` en App.jsx); el backend vuelve a mirar el permiso.
  const revisarFinEvento = url.revisar === 'fin_evento';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = { page, limit: 20 };
      if (estado) params.estado = estado;
      if (trabajoFiltro) params.trabajo_id = trabajoFiltro;
      if (revisarFinEvento) params.revisar = 'fin_evento';
      const resp = await asignacionesService.list(params);
      setAsignaciones(resp.data || []);
      setPagination(resp.pagination);
    } catch {
      notify.error('Error al cargar asignaciones');
    } finally {
      setLoading(false);
    }
  }, [page, estado, trabajoFiltro, revisarFinEvento]);

  useEffect(() => { load(); }, [load]);

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await asignacionesService.delete(deleteId);
      notify.success('Asignación eliminada');
      setDeleteId(null);
      load();
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al eliminar');
    } finally {
      setDeleting(false);
    }
  };

  const ahora = useAhora();

  const handleActivar = async (id) => {
    try {
      await asignacionesService.activar(id);
      notify.success('Asignación activada');
      load();
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al activar');
    }
  };

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex-1">
          <h1 className="text-[19px] font-semibold text-neutral-900">Asignaciones de vehículos</h1>
          <p className="text-neutral-500 text-sm">{pagination?.total ?? 0} asignaciones</p>
        </div>
        {altaSuelta && (
          <button onClick={() => { setEditItem(null); setShowForm(true); }} className="btn-primary">
            + Nueva asignación
          </button>
        )}
      </div>

      {trabajoFiltro && (
        <div className="flex items-center gap-2 text-sm">
          <span className="badge-blue">
            {trabajoFiltro === 'sin' ? 'Sin trabajo' : `Trabajo #${trabajoFiltro}`}
          </span>
          <button onClick={quitarFiltroTrabajo} className="btn-ghost btn-sm">Quitar filtro</button>
        </div>
      )}

      {/* Filtro estado */}
      <div className="flex gap-2 flex-wrap">
        {ESTADOS.map(e => (
          <button
            key={e}
            onClick={() => cambiarUrl({ estado: e, page: 1 })}
            aria-pressed={estado === e}
            className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors
              ${estado === e
                ? 'bg-primary-600 text-white border-primary-600'
                : 'bg-white text-neutral-600 border-neutral-300 hover:border-primary-400'
              }`}
          >
            {e ? ASIGNACION_ESTADO_LABELS[e] : 'Todas'}
          </button>
        ))}
        {/* Se suma al filtro de estado, no lo sustituye */}
        <button
          onClick={() => cambiarUrl({ revisar: revisarFinEvento ? '' : 'fin_evento', page: 1 })}
          aria-pressed={revisarFinEvento}
          title="Fin del evento/servicio sin pulsar, o pulsado justo antes de finalizar la asignación (probablemente ya en base)"
          className={`px-3 py-1.5 rounded-full text-sm font-medium border transition-colors
            ${revisarFinEvento
              ? 'bg-bad-600 text-white border-bad-600'
              : 'bg-white text-neutral-600 border-neutral-300 hover:border-bad-500'
            }`}
        >
          A revisar
        </button>
      </div>

      {/* Tabla */}
      {loading ? <PageLoading /> : (
        <>
          <div className="card p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Vehículo</th>
                    {trabajosVisibles && <th>Trabajo</th>}
                    <th>Responsable</th>
                    <th>Inicio</th>
                    <th>Fin</th>
                    <th>Nº</th>
                    <th>Estado</th>
                    <th className="text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {asignaciones.length === 0 ? (
                    <tr><td colSpan={trabajosVisibles ? 8 : 7} className="text-center py-8 text-neutral-400">Sin asignaciones</td></tr>
                  ) : asignaciones.map(a => (
                    <tr key={a.id} className="cursor-pointer" onClick={() => abrirDetalle(a.id)}>
                      <td>
                        <p className="font-medium text-neutral-900">{a.solo_personal ? 'Solo personal' : a.vehiculo_alias}</p>
                        {!a.solo_personal && <p className="text-xs text-neutral-500 data">{a.matricula}</p>}
                      </td>
                      {trabajosVisibles && (
                        <td onClick={e => a.trabajo_id && e.stopPropagation()}>
                          {a.trabajo_id ? (
                            <Link to={`/trabajos/${a.trabajo_id}?asignacion=${a.id}`}
                              className="text-sm font-medium text-primary-600 hover:underline">
                              {a.trabajo_nombre}
                            </Link>
                          ) : (
                            // Modelo antiguo: hasta que la retención se las lleve
                            <span className="badge-gray whitespace-nowrap">Sin trabajo</span>
                          )}
                        </td>
                      )}
                      <td>
                        <p className="text-sm text-neutral-700" title={a.responsables_nombres || undefined}>
                          {resumenNombres(a.responsables_nombres) || a.responsable_nombre}
                        </p>
                        {a.personal_nombres ? (
                          <p className="text-xs text-neutral-400" title={a.personal_nombres}>
                            + equipo: {resumenNombres(a.personal_nombres)}
                          </p>
                        ) : (
                          <p className="text-xs text-neutral-400">@{a.responsable_username}</p>
                        )}
                      </td>
                      <td className="text-sm text-neutral-600 whitespace-nowrap">{formatDateTime(a.fecha_inicio)}</td>
                      <td className="text-sm text-neutral-600 whitespace-nowrap">{formatDateTime(a.fecha_fin)}</td>
                      <td className="text-sm text-neutral-600 data whitespace-nowrap">#{a.id}</td>
                      <td>
                        {/* «Sin iniciar» / «En curso» en vez de «Activa», que no
                            distinguía lo que más importa aquí (pasosAsignacion.js) */}
                        <span className={estadoVisible(a).clase}>{estadoVisible(a).texto}</span>
                        {/* Fotos de inicio subidas más de N min tarde (backend,
                            `fotos_inicio_tarde`). El detalle dice cuáles y cuánto. */}
                        {a.fotos_inicio_tarde > 0 && (
                          <div className="mt-1">
                            <span className="badge-yellow whitespace-nowrap"
                                  title="Fotos de inicio subidas tarde respecto al inicio de la asignación. En el detalle, cuáles y cuánto">
                              Fotos inicio tarde
                            </span>
                          </div>
                        )}
                        {/* Fin del evento pegado al cierre o sin pulsar
                            (backend, `revisar_fin_evento`: 'pegado', 'sin_fin'
                            o null). Solo llega a la oficina que no va en ella
                            ni coordina su trabajo. */}
                        {/* Falta material en la revisión de inicio o de fin
                            (v50, `material_faltas` = suma de lo que faltaba). Solo gestión. */}
                        {canManageTrabajos() && Number(a.material_faltas) > 0 && (
                          <div className="mt-1">
                            <span className="badge-red whitespace-nowrap" data-testid="falta-material"
                                  title="En la revisión de material faltaba algo. En el detalle, qué y por qué">
                              Falta material
                            </span>
                          </div>
                        )}
                        {a.revisar_fin_evento && (
                          <div className="mt-1">
                            <span className="badge-red whitespace-nowrap"
                                  title={TITULO_REVISAR[a.revisar_fin_evento] || TITULO_REVISAR.pegado}>
                              {TEXTO_REVISAR[a.revisar_fin_evento] || TEXTO_REVISAR.pegado}
                            </span>
                          </div>
                        )}
                      </td>
                      <td onClick={e => e.stopPropagation()}>
                        <div className="flex justify-end gap-1">
                          {a.estado === 'programada' && (
                            esProntoParaIniciar(a.fecha_inicio, ahora) ? (
                              // Media hora antes de la hora prevista, no antes (backend)
                              <span className="text-xs px-2 py-1 text-neutral-400 whitespace-nowrap"
                                    title="Se puede iniciar media hora antes de la hora prevista">
                                Desde {formatDateTimeShort(inicioServicioPermitidoDesde(a.fecha_inicio))}
                              </span>
                            ) : (
                              <button
                                onClick={() => handleActivar(a.id)}
                                className="btn-ghost text-xs px-2 py-1 text-blue-600 hover:bg-blue-50"
                              >
                                Activar
                              </button>
                            )
                          )}
                          {(a.estado === 'programada' || a.estado === 'activa') && (
                            <button
                              onClick={() => { setEditItem(a); setShowForm(true); }}
                              className="btn-ghost text-xs px-2 py-1"
                            >
                              Editar
                            </button>
                          )}
                          <button
                            onClick={() => setDeleteId(a.id)}
                            className="btn-ghost text-xs px-2 py-1 text-bad-600 hover:bg-bad-50"
                          >
                            Eliminar
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Paginación */}
          {pagination && pagination.totalPages > 1 && (
            <div className="flex items-center justify-center gap-2">
              <button className="btn-secondary text-sm" onClick={() => setPage(p => p - 1)} disabled={!pagination.hasPrev}>‹ Anterior</button>
              <span className="text-sm text-neutral-600">{page} / {pagination.totalPages}</span>
              <button className="btn-secondary text-sm" onClick={() => setPage(p => p + 1)} disabled={!pagination.hasNext}>Siguiente ›</button>
            </div>
          )}
        </>
      )}

      {/* Modal formulario */}
      {showForm && (
        <AsignacionForm
          asignacion={editItem}
          onSaved={() => { setShowForm(false); setEditItem(null); load(); }}
          onClose={() => { setShowForm(false); setEditItem(null); }}
        />
      )}

      {/* Panel detalle */}
      {detalleId && (
        <AsignacionDetalle
          id={detalleId}
          onClose={cerrarDetalle}
        />
      )}

      {/* Confirmar borrado */}
      <ConfirmDialog
        isOpen={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={handleDelete}
        title="Eliminar asignación"
        message="¿Seguro que deseas eliminar esta asignación?"
        confirmText="Eliminar"
        danger
        loading={deleting}
      />
    </div>
  );
}
