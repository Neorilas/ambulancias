import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { asignacionesService } from '../../services/asignaciones.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useFeatures } from '../../context/FeaturesContext.jsx';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import {
  formatDateTime, formatDateTimeShort, inicioServicioPermitidoDesde, esProntoParaIniciar,
} from '../../utils/dateUtils.js';
import useAhora from '../../hooks/useAhora.js';
import { estadoVisible } from '../../utils/pasosAsignacion.js';
import AsignacionDetalle from './AsignacionDetalle.jsx';
import { resumenNombres, etiquetaQuienLleva } from '../../utils/miembrosAsignacion.js';
import { usePanelEnUrl } from '../../hooks/useNavegacion.js';

export default function MisAsignaciones() {
  const { notify } = useNotification();
  const { canManageTrabajos } = useAuth();
  const { isFeatureEnabled } = useFeatures();
  // El trabajo se enlaza solo si su pantalla está abierta para quien mira
  const puedeVerTrabajo = isFeatureEnabled('menu_trabajos') || isFeatureEnabled('menu_mis_trabajos');

  const [asignaciones, setAsignaciones] = useState([]);
  const [loading,      setLoading]      = useState(true);
  // Asignación abierta en el panel de detalle: `?ver=<id>`, puesto con push
  // para que el «atrás» del móvil cierre el panel y no saque de la pantalla.
  // Al cerrarlo, se cierre como se cierre, recargar: si se finalizó, desaparece
  const [verUrl, abrirDetalle, cerrarDetalle] = usePanelEnUrl('ver', { alCerrar: () => load() });
  const detalleId = Number(verUrl) || null;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // El backend filtra para operacionales: las que llevan como responsable
      // y aquellas en las que van como personal (`mi_rol` dice cuál)
      const resp = await asignacionesService.list({ limit: 50 });
      const activas = (resp.data || []).filter(a => a.estado !== 'finalizada' && a.estado !== 'cancelada');
      setAsignaciones(activas);
    } catch {
      notify.error('Error al cargar las asignaciones');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const ahora = useAhora();

  return (
    <div className="space-y-4 animate-fade-in">
      <div>
        <h1 className="text-[19px] font-semibold text-neutral-900">Mis asignaciones</h1>
        <p className="text-neutral-500 text-[13px] mt-0.5">Ambulancias y servicios de personal en los que vas</p>
      </div>

      {loading ? <PageLoading /> : asignaciones.length === 0 ? (
        <div className="empty">
          <p className="empty-title">No tienes asignaciones activas</p>
          <p className="empty-hint">Aquí aparecerán las ambulancias y los servicios que te asignen</p>
        </div>
      ) : (
        <div className="space-y-3">
          {asignaciones.map(a => {
            const isActiva     = a.estado === 'activa';
            // El equipo ve la asignación, pero no la inicia ni la finaliza
            const esPersonal   = a.mi_rol === 'personal' && !canManageTrabajos();
            // Sin iniciar todavía y antes de la media hora previa (lo corta el backend)
            const esPronto     = !a.inicio_real_at && esProntoParaIniciar(a.fecha_inicio, ahora);
            // Un solo botón, que abre la ficha: allí están los pasos y la acción
            // del momento. Hasta 2026-10-12 había además un «Activar» que
            // marcaba el inicio desde aquí, saltándose el asistente de las
            // fotos, y el abrir se llamaba «Abrir jornada»: otros dos nombres
            // para lo mismo.
            const textoBoton   = esPersonal || esPronto ? 'Ver'
              : a.inicio_real_at ? 'Continuar' : 'Inicio de la asignación';

            return (
              <div key={a.id} className="card pl-5">
                <span className={isActiva ? 'stripe-activa' : 'stripe-programada'} />
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 sm:gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      {/* Solo personal (v43): sin ambulancia ni matrícula */}
                      <span className="veh-name truncate">{a.solo_personal ? 'Solo personal' : a.vehiculo_alias}</span>
                      {!a.solo_personal && <span className="data text-[13px] text-neutral-500 break-all">{a.matricula}</span>}
                      <span className={estadoVisible(a).clase}>{estadoVisible(a).texto}</span>
                      {esPersonal && <span className="badge-gray">Equipo</span>}
                    </div>

                    {/* Su trabajo (v33): título y enlace a la ficha */}
                    {a.trabajo_nombre && (
                      <p className="text-[12.5px] text-neutral-500 mt-1.5">
                        Trabajo:{' '}
                        {puedeVerTrabajo ? (
                          <Link to={`/trabajos/${a.trabajo_id}?asignacion=${a.id}`}
                            className="font-medium text-primary-600 hover:underline">
                            {a.trabajo_nombre}
                          </Link>
                        ) : (
                          <span className="text-neutral-700">{a.trabajo_nombre}</span>
                        )}
                      </p>
                    )}

                    {(a.responsables_nombres || a.personal_nombres) && (
                      <p className="text-[12.5px] text-neutral-500 mt-1.5">
                        {resumenNombres(a.responsables_nombres) && (
                          <>{etiquetaQuienLleva(a, a.responsables_nombres.includes(',') ? 2 : 1)}: <span className="text-neutral-700">{a.responsables_nombres}</span></>
                        )}
                        {a.personal_nombres && (
                          <> · Equipo: <span className="text-neutral-700">{a.personal_nombres}</span></>
                        )}
                      </p>
                    )}

                    <div className="kv-row">
                      <span>
                        {/* Solo personal (v43): sin ambulancia no hay base */}
                        <span className="kv-k">{a.solo_personal
                          ? (a.inicio_real_at ? 'Inicio' : 'Inicio previsto')
                          : (a.inicio_real_at ? 'Inicio en base' : 'Inicio previsto en base')}</span>
                        <span className="kv-v data whitespace-nowrap">
                          {formatDateTime(a.inicio_real_at || a.fecha_inicio)}
                        </span>
                      </span>
                      {a.llegada_servicio_at && (
                        <span>
                          <span className="kv-k">Inicio evento/servicio</span>
                          <span className="kv-v data whitespace-nowrap">{formatDateTime(a.llegada_servicio_at)}</span>
                        </span>
                      )}
                      {a.fin_servicio_at && (
                        <span>
                          <span className="kv-k">Fin evento/servicio</span>
                          <span className="kv-v data whitespace-nowrap">{formatDateTime(a.fin_servicio_at)}</span>
                        </span>
                      )}
                      <span>
                        <span className="kv-k">{a.solo_personal ? 'Fin previsto' : 'Fin previsto en base'}</span>
                        <span className="kv-v data whitespace-nowrap">{formatDateTime(a.fecha_fin)}</span>
                      </span>
                      {a.km_inicio != null && (
                        <span>
                          <span className="kv-k">Km inicio</span>
                          <span className="kv-v data">{a.km_inicio.toLocaleString()}</span>
                        </span>
                      )}
                    </div>

                    {a.notas && (
                      <p className="text-[12.5px] text-neutral-500 mt-3.5 border-t border-neutral-100 pt-2.5">
                        {a.notas}
                      </p>
                    )}
                  </div>

                  {/* Acción: a todo el ancho en móvil, columna lateral en sm+ */}
                  <div className="flex flex-col gap-1.5 sm:shrink-0">
                    <button
                      onClick={() => abrirDetalle(a.id)}
                      className="btn-primary w-full"
                    >
                      {textoBoton}
                    </button>
                    {esPronto && !esPersonal && (
                      <p className="text-[12px] text-neutral-500 text-center sm:max-w-[10rem]">
                        Se puede iniciar desde {formatDateTimeShort(inicioServicioPermitidoDesde(a.fecha_inicio))}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Panel de detalle: gestiona fotos de inicio + finalización */}
      {detalleId && (
        <AsignacionDetalle id={detalleId} onClose={cerrarDetalle} />
      )}
    </div>
  );
}
