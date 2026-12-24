/**
 * AdminPanel.jsx
 * Panel exclusivo para superadmin (Findelias).
 * Muestra:
 *   - Estadísticas generales del sistema
 *   - Historial de auditoría (quién hizo qué y cuándo)
 *   - Errores: 5xx del servidor y lo que reporta la app (red, timeout, 502, JS)
 */
import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { adminService } from '../services/admin.service.js';
import { featuresService } from '../services/features.service.js';
import { useNotification } from '../context/NotificationContext.jsx';
import { useFeatures } from '../context/FeaturesContext.jsx';
import { PageLoading } from '../components/common/LoadingSpinner.jsx';
import Modal from '../components/common/Modal.jsx';
import TabRolesPermisos from '../components/admin/TabRolesPermisos.jsx';
import TabAccesos from '../components/admin/TabAccesos.jsx';
import TabAnonimizacion from '../components/admin/TabAnonimizacion.jsx';
import { formatDateTime } from '../utils/dateUtils.js';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Color del punto que precede a cada acción en el registro.
 * Sustituye a los iconos: sirve para barrer la lista con la vista,
 * no para identificar la acción (eso lo hace el texto).
 */
const ACTION_TONE = {
  access_denied:       'bg-bad-500',
  refresh_reutilizado: 'bg-bad-500',
  delete_trabajo:      'bg-bad-500',
  delete_asignacion:   'bg-bad-500',
  delete_vehicle:      'bg-bad-500',
  delete_user:         'bg-bad-500',
  anonimizar_usuario:  'bg-bad-500',
  conservar_datos_usuario: 'bg-warn-500',
  delete_factura:      'bg-bad-500',
  reset_password:     'bg-warn-500',
  toggle_feature:      'bg-warn-500',
  impersonate_start:   'bg-warn-500',
  impersonate_end:     'bg-warn-500',
  // Se lleva la BD entera: que destaque en el registro.
  download_backup:     'bg-warn-500',
  create_incidencia:   'bg-warn-500',
  update_incidencia:   'bg-warn-500',
  finalize_trabajo:    'bg-ok-500',
  close_trabajo:       'bg-ok-500',
  finalize_asignacion: 'bg-ok-500',
  login:               'bg-idle-500',
  logout:              'bg-idle-500',
  // Borrado, pero automático y esperado: gris de sistema, no rojo de alarma.
  purga_retencion:     'bg-idle-500',
  purga_registros:     'bg-idle-500',
  ver_recorrido:       'bg-idle-500',
  ver_informe_tecnico: 'bg-idle-500',
};

// Texto legible en español para cada acción registrada
const ACTION_LABEL = {
  login:               'Inició sesión',
  refresh_reutilizado: 'Sesión reutilizada (se cerraron todas)',
  logout:              'Cerró sesión',
  access_denied:       'Acceso denegado',
  toggle_feature:      'Cambió una funcionalidad',
  create_trabajo:      'Creó un trabajo',
  update_trabajo:      'Editó un trabajo',
  delete_trabajo:      'Eliminó un trabajo',
  finalize_trabajo:    'Finalizó un trabajo',
  close_trabajo:       'Cerró un trabajo',
  reprogramar_trabajo: 'Devolvió un trabajo a programado',
  chat_difusion:       'Mensaje a todos',
  activate_trabajo:    'Activó un trabajo',
  create_asignacion:   'Creó una asignación',
  update_asignacion:   'Editó una asignación',
  activate_asignacion: 'Activó una asignación',
  arrive_asignacion:   'Registró el inicio del evento/servicio',
  revision_material_inicio: 'Revisión de material (inicio)',
  omitir_fotos_inicio: 'Continuó sin las fotos de inicio',
  gasto_apuntado: 'Material gastado apuntado (tanda)',
  gasto_texto_corregido: 'Material gastado corregido',
  gasto_linea_quitada: 'Medicación quitada del gasto',
  gasto_linea_botiquin_quitada: 'Material de un botiquín quitado del gasto',
  // Botiquines (v68, mapa §2.15)
  create_botiquin:       'Creó un botiquín',
  update_botiquin:       'Cambió un botiquín',
  botiquin_carga:        'Añadió material del almacén a un botiquín',
  botiquin_devolucion:   'Devolvió material de un botiquín al almacén',
  botiquin_descarte:     'Descartó material de un botiquín',
  botiquin_recuento:     'Corrigió con un recuento el material de un botiquín',
  asignar_botiquin:      'Asignó un botiquín a una ambulancia',
  quitar_botiquin:       'Quitó un botiquín de una ambulancia',
  botiquin_repuesto:     'Marcó como repuesto el material gastado de un botiquín',
  botiquin_descartado_reposicion: 'Descartó el aviso de material gastado de un botiquín',
  botiquin_repuesto_deshecho:     'Devolvió a pendiente el material gastado de un botiquín',
  end_service_asignacion: 'Registró el fin del evento/servicio',
  start_jornada: 'Inició una jornada',
  end_jornada: 'Terminó una jornada',
  finalize_asignacion: 'Finalizó una asignación',
  delete_asignacion:   'Eliminó una asignación',
  create_vehicle:      'Creó un vehículo',
  update_vehicle:      'Editó un vehículo',
  delete_vehicle:      'Eliminó un vehículo',
  create_incidencia:   'Registró una incidencia',
  update_incidencia:   'Actualizó una incidencia',
  create_revision:     'Registró una revisión',
  update_revision:     'Editó una revisión',
  delete_revision:     'Eliminó una revisión',
  create_user:         'Creó un usuario',
  update_user:         'Editó un usuario',
  delete_user:         'Eliminó un usuario',
  // La hace el sistema a los 90 días de la baja (mapa §6.5); entity_id = el usuario.
  anonimizar_usuario:  'Anonimizó a un empleado de baja',
  conservar_datos_usuario: 'Aplazó la anonimización de un empleado',
  reset_password:      'Reseteó una contraseña',
  // Lo hecho DURANTE la impersonación sale a nombre del usuario impersonado
  // con «(vía superadmin)» en el usuario y `impersonado_por` en los detalles.
  impersonate_start:   'Entró como otro usuario',
  impersonate_end:     'Volvió a su sesión',
  // La hace el sistema (user_info «sistema (retención)»); details.ids dice cuáles.
  purga_retencion:     'Purgó asignaciones antiguas',
  // Retención de registros (mapa §6.5): auditoría a 24 meses, impersonaciones a 12
  purga_registros:     'Purgó registros antiguos',
  // Accesos a datos sensibles, como mucho uno por hora y persona (mapa §6.5)
  ver_recorrido:       'Vio el recorrido GPS de un servicio',
  ver_informe_tecnico: 'Vio el informe de un técnico',
  download_backup:     'Descargó un backup de la BD',
  create_factura:      'Subió una factura',
  delete_factura:      'Eliminó una factura',
  // Presupuestos y clientes (v69)
  create_presupuesto:           'Crear presupuesto',
  update_presupuesto:           'Editar presupuesto',
  estado_presupuesto:           'Cambiar estado de presupuesto',
  duplicar_presupuesto:         'Duplicar presupuesto',
  delete_presupuesto:           'Borrar presupuesto',
  update_ajustes_presupuestos:  'Cambiar ajustes de presupuestos',
  contador_presupuestos:        'Cambiar numeración de presupuestos',
  update_cliente:               'Editar cliente',
  vincular_trabajo_presupuesto:    'Vincular trabajo a presupuesto',
  desvincular_trabajo_presupuesto: 'Desvincular trabajo de presupuesto',
  // Almacén de material (v44)
  create_material_producto: 'Añadió un producto al almacén',
  update_material_producto: 'Cambió un producto del almacén',
  update_material_lote:     'Corrigió la caducidad de un lote',
  material_movimiento:      'Apuntó un movimiento del almacén',
  recuento_material:        'Apuntó un recuento del almacén',
  recuento_material_producto: 'Apuntó el recuento de un producto del almacén',
  material_repuesto:          'Marcó como repuesto el material gastado en un servicio',
  material_repuesto_deshecho: 'Devolvió a pendiente el material gastado en un servicio',
  falta_material_repuesta:    'Marcó como repuesto el material que faltaba en una revisión',
  falta_material_repuesta_deshecha: 'Devolvió a pendiente el material que faltaba en una revisión',
  material_descartado:        'Descartó el aviso de material gastado en un servicio',
  falta_material_descartada:  'Descartó el aviso de material que faltaba en una revisión',
  // Medicación de ambulancias y Enfermería (v60, mapa §2.13)
  create_medicamento:         'Añadió un medicamento al catálogo',
  update_medicamento:         'Cambió un medicamento del catálogo',
  medicacion_ubicacion_alta:  'Añadió una ubicación de medicación',
  medicacion_ubicacion_baja:  'Quitó una ubicación de medicación',
  medicacion_ubicacion_minimo: 'Cambió si una ubicación usa la lista mínima',
  medicacion_fecha:           'Cambió la caducidad de un lote de medicación',
  medicacion_descarte:        'Descartó medicación',
  medicacion_descarte_cerrado: 'Cerró un descarte de medicación sin reponer',
  medicacion_descarte_reabierto: 'Deshizo el cierre de un descarte de medicación',
  medicacion_sembrar:         'Cargó la lista mínima de medicación',
  // Ropa del almacén (v66, mapa §2.14)
  create_prenda_ropa:         'Añadió una prenda de ropa al almacén',
  update_prenda_ropa:         'Cambió o retiró una prenda de ropa',
  recuento_ropa:              'Apuntó un recuento de ropa',
  // La hace el buzón de facturas@ (user_info «sistema (buzón de facturas)»).
  import_factura:      'Llegó una factura por correo',
  // Postulantes (v71, mapa §2.16). Las dos primeras las hace el buzón de RRHH
  // y la retención (user_info «sistema …»).
  import_postulante:       'Llegaron CV por correo (buzón de RRHH)',
  anonimizar_postulantes:  'Anonimizó postulantes pasados 9 meses',
  update_postulante:       'Cambió un postulante (estado, notas o contacto)',
  ver_postulante:          'Abrió la ficha de un postulante',
  ver_cv:                  'Vio la vista previa de un CV',
  corregir_postulante:     'Apuntó un dato mal sacado de un postulante',
  reextraer_postulante:    'Volvió a sacar los datos (contacto, perfil y carnet) de los CV de un postulante',
  reextraer_postulantes:   'Volvió a sacar los datos de todos los postulantes (script)',
  descargar_cv:            'Descargó un CV',
  anonimizar_postulante:   'Anonimizó un postulante a mano',
};

// El resto de acciones (crear/editar/activar) son rutina: azul de marca.
function ActionDot({ action }) {
  return (
    <span
      className={`inline-block w-[6px] h-[6px] rounded-full flex-shrink-0 ${
        ACTION_TONE[action] || 'bg-primary-600'
      }`}
      aria-hidden="true"
    />
  );
}

function actionLabel(action) {
  return ACTION_LABEL[action] || action;
}

// ── StatCard ──────────────────────────────────────────────────────────────────
function StatCard({ label, value, sub, color = 'text-neutral-900', onClick }) {
  // <span className="block">, no <p>: un <p> dentro de <button> no es HTML válido.
  const contenido = (
    <>
      <span className="micro block">{label}</span>
      <span className={`data block text-[25px] font-semibold leading-tight mt-0.5 ${color}`}>{value ?? '–'}</span>
      {sub && <span className="block text-xs text-neutral-400 mt-1">{sub}</span>}
    </>
  );
  if (!onClick) return <div className="card">{contenido}</div>;
  // flex + justify-start: un <button> centra en vertical y, en móvil, con la
  // fila estirada por una etiqueta de dos líneas, se descuadraba de su vecina.
  return (
    <button type="button" onClick={onClick} className="card flex flex-col justify-start text-left w-full hover:bg-neutral-50 transition-colors">
      {contenido}
    </button>
  );
}

// ── Filtros de fecha ──────────────────────────────────────────────────────────
function DateFilter({ desde, hasta, onDesde, onHasta, onReset }) {
  return (
    <div className="flex flex-wrap gap-2 items-center">
      <label className="text-xs text-neutral-500">Desde</label>
      <input type="date" className="input text-sm py-1" value={desde} onChange={e => onDesde(e.target.value)} />
      <label className="text-xs text-neutral-500">Hasta</label>
      <input type="date" className="input text-sm py-1" value={hasta} onChange={e => onHasta(e.target.value)} />
      {(desde || hasta) && (
        <button onClick={onReset} className="btn-secondary text-xs py-1">Limpiar filtros</button>
      )}
    </div>
  );
}

// ── Tab Auditoría ─────────────────────────────────────────────────────────────
function TabAuditoria({ initialUserId = '' }) {
  const { notify } = useNotification();
  const [logs,    setLogs]    = useState([]);
  const [total,   setTotal]   = useState(0);
  const [page,    setPage]    = useState(1);
  const [loading, setLoading] = useState(false);
  const [desde,   setDesde]   = useState('');
  const [hasta,   setHasta]   = useState('');
  const [userId,  setUserId]  = useState(initialUserId ? String(initialUserId) : '');
  const [action,  setAction]  = useState('');
  const [users,   setUsers]   = useState([]);

  // Lista de usuarios con actividad (para el desplegable de filtro)
  useEffect(() => {
    adminService.listAuditUsers().then(setUsers).catch(() => {});
  }, []);

  // Si llegamos con un usuario preseleccionado (clic desde "Resumen")
  useEffect(() => { setUserId(initialUserId ? String(initialUserId) : ''); }, [initialUserId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await adminService.listAudit({
        page, limit: 30,
        user_id: userId || undefined,
        action:  action || undefined,
        desde: desde || undefined,
        hasta: hasta || undefined,
      });
      setLogs(r.data || []);
      setTotal(r.pagination?.total || 0);
    } catch { notify.error('Error al cargar auditoría'); }
    finally { setLoading(false); }
  }, [page, userId, action, desde, hasta]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [userId, action, desde, hasta]);

  const totalPages = Math.ceil(total / 30);
  const selectedUser = users.find(u => String(u.user_id) === userId);
  const hasFilters = userId || action || desde || hasta;

  return (
    <div className="space-y-4">
      {/* Filtros */}
      <div className="card py-3 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs text-neutral-500 block mb-1">Usuario</label>
            <select className="input text-sm py-1.5" value={userId} onChange={e => setUserId(e.target.value)}>
              <option value="">Todos los usuarios</option>
              {users.map(u => (
                <option key={u.user_id} value={u.user_id}>
                  {u.user_info} ({u.total})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-neutral-500 block mb-1">Acción</label>
            <select className="input text-sm py-1.5" value={action} onChange={e => setAction(e.target.value)}>
              <option value="">Todas las acciones</option>
              {Object.entries(ACTION_LABEL).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <DateFilter
            desde={desde} hasta={hasta}
            onDesde={setDesde} onHasta={setHasta}
            onReset={() => { setDesde(''); setHasta(''); }}
          />
          {hasFilters && (
            <button
              onClick={() => { setUserId(''); setAction(''); setDesde(''); setHasta(''); }}
              className="btn-secondary text-xs py-1"
            >
              Quitar todos los filtros
            </button>
          )}
        </div>
      </div>

      {/* Cabecera de resultados */}
      <p className="text-sm text-neutral-500">
        {total} registro{total !== 1 ? 's' : ''}
        {selectedUser && <span className="text-neutral-700 font-medium"> · {selectedUser.user_info}</span>}
      </p>

      {loading ? <PageLoading /> : (
        <>
          {logs.length === 0 ? (
            <div className="empty">
              <p className="empty-title">Sin registros</p>
              <p className="empty-hint">Ninguna acción coincide con los filtros</p>
            </div>
          ) : (
            <div className="space-y-2">
              {logs.map(log => (
                <div key={log.id} className="card py-3 space-y-1">
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <ActionDot action={log.action} />
                      <div>
                        <span className="font-medium text-sm text-neutral-800">{actionLabel(log.action)}</span>
                        {log.entity_type && (
                          <span className="ml-2 text-xs text-neutral-400">
                            → {log.entity_type}
                            {log.entity_id ? ` #${log.entity_id}` : ''}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="text-xs text-neutral-400 flex-shrink-0">{formatDateTime(log.created_at)}</span>
                  </div>
                  <p className="text-xs text-neutral-600 pl-3.5">
                    {log.user_info || '—'}
                    {log.ip_address && <span className="ml-2 text-neutral-400">{log.ip_address}</span>}
                  </p>
                  {log.details && (
                    <pre className="text-[10px] text-neutral-400 ml-3.5 bg-neutral-50 rounded p-1 overflow-x-auto">
                      {typeof log.details === 'string'
                        ? log.details
                        : JSON.stringify(log.details, null, 2)}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2">
              <button className="btn-secondary" onClick={() => setPage(p => p - 1)} disabled={page === 1}>‹</button>
              <span className="text-sm">{page} / {totalPages}</span>
              <button className="btn-secondary" onClick={() => setPage(p => p + 1)} disabled={page >= totalPages}>›</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── Tab Errores ───────────────────────────────────────────────────────────────
function TabErrores() {
  const { notify } = useNotification();
  const [logs,    setLogs]    = useState([]);
  const [total,   setTotal]   = useState(0);
  const [page,    setPage]    = useState(1);
  const [loading, setLoading] = useState(false);
  const [desde,   setDesde]   = useState('');
  const [hasta,   setHasta]   = useState('');
  const [origen,  setOrigen]  = useState('');
  const [expanded, setExpanded] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await adminService.listErrors({
        page, limit: 20,
        desde: desde || undefined,
        hasta: hasta || undefined,
        origen: origen || undefined,
      });
      setLogs(r.data || []);
      setTotal(r.pagination?.total || 0);
    } catch { notify.error('Error al cargar logs de error'); }
    finally { setLoading(false); }
  }, [page, desde, hasta, origen]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [desde, hasta, origen]);

  const totalPages = Math.ceil(total / 20);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <p className="text-sm text-neutral-500">{total} error{total !== 1 ? 'es' : ''} registrado{total !== 1 ? 's' : ''}</p>
        <div className="flex flex-wrap gap-2 items-center">
          <select className="input text-sm py-1" value={origen} onChange={e => setOrigen(e.target.value)}>
            <option value="">Todos los orígenes</option>
            <option value="servidor">Servidor (5xx)</option>
            <option value="cliente">App (red, timeout, JS)</option>
          </select>
          <DateFilter
            desde={desde} hasta={hasta}
            onDesde={setDesde} onHasta={setHasta}
            onReset={() => { setDesde(''); setHasta(''); }}
          />
        </div>
      </div>

      {loading ? <PageLoading /> : (
        <>
          {logs.length === 0 ? (
            <div className="empty">
              <p className="empty-title">Sin errores registrados</p>
              <p className="empty-hint">Ni 5xx del servidor ni errores reportados por la app en este periodo</p>
            </div>
          ) : (
            <div className="space-y-2">
              {logs.map(log => (
                <div key={log.id} className={`card border-l-4 space-y-1 ${log.origen === 'cliente' ? 'border-l-warn-500' : 'border-l-red-400'}`}>
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`badge text-xs ${log.origen === 'cliente' ? 'bg-warn-50 text-warn-600' : 'bg-bad-50 text-bad-600'}`}>
                        {log.origen === 'cliente' ? 'App' : 'Servidor'}
                      </span>
                      {log.status_code && <span className="badge bg-bad-50 text-bad-600 font-mono text-xs">{log.status_code}</span>}
                      <span className="text-xs font-medium text-neutral-600">
                        {log.method} <span className="font-mono text-neutral-800 break-all">{log.url}</span>
                      </span>
                    </div>
                    <span className="text-xs text-neutral-400 flex-shrink-0 text-right">
                      {formatDateTime(log.ocurrido_at || log.created_at)}
                      {/* Sin red, el error llega cuando vuelve: se avisa si fue bastante después. */}
                      {log.ocurrido_at && new Date(log.created_at) - new Date(log.ocurrido_at) > 5 * 60 * 1000 && (
                        <span className="block">recibido {formatDateTime(log.created_at)}</span>
                      )}
                    </span>
                  </div>

                  <p className="text-sm text-bad-600 font-medium">{log.error_message}</p>

                  {log.user_info && (
                    <p className="text-xs text-neutral-500">
                      {log.user_info}
                      {log.ip_address && <span className="ml-2">{log.ip_address}</span>}
                    </p>
                  )}
                  {log.user_agent && (
                    <p className="text-[11px] text-neutral-400 font-mono break-all">{log.user_agent}</p>
                  )}

                  {log.stack_trace && (
                    <button
                      onClick={() => setExpanded(expanded === log.id ? null : log.id)}
                      className="text-xs text-primary-600 hover:underline"
                    >
                      {expanded === log.id ? 'Ocultar detalle' : 'Ver detalle'}
                    </button>
                  )}

                  {expanded === log.id && log.stack_trace && (
                    <pre className="text-[10px] bg-neutral-900 text-ok-500 rounded p-3 overflow-x-auto max-h-48 mt-1">
                      {log.stack_trace}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}

          {totalPages > 1 && (
            <div className="flex items-center justify-center gap-2">
              <button className="btn-secondary" onClick={() => setPage(p => p - 1)} disabled={page === 1}>‹</button>
              <span className="text-sm">{page} / {totalPages}</span>
              <button className="btn-secondary" onClick={() => setPage(p => p + 1)} disabled={page >= totalPages}>›</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── Tab Backups ───────────────────────────────────────────────────────────────
function formatTamano(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// Por qué no hay lista, dicho en claro: casi siempre es que el backup del
// servidor no está instalado todavía (docs/BACKUPS.md §2).
const MOTIVO_SIN_BACKUPS = {
  ENOENT: 'La carpeta de backups no existe en el servidor: el backup diario no está instalado.',
  EACCES: 'El servidor no tiene permiso para leer la carpeta de backups.',
};

function TabBackups() {
  const { notify } = useNotification();
  const [datos,   setDatos]   = useState(null);
  const [loading, setLoading] = useState(true);
  const [bajando, setBajando] = useState(null);
  // Copia elegida, a la espera de la contraseña (el backend la vuelve a pedir)
  const [pidiendo, setPidiendo] = useState(null);
  const [password, setPassword] = useState('');
  const [fallo,    setFallo]    = useState('');

  useEffect(() => {
    adminService.listBackups()
      .then(setDatos)
      .catch(() => notify.error('Error al cargar los backups'))
      .finally(() => setLoading(false));
  }, []);

  const pedirPassword = (nombre) => { setPidiendo(nombre); setPassword(''); setFallo(''); };
  const cerrar = () => { if (!bajando) setPidiendo(null); };

  const descargar = async (e) => {
    e.preventDefault();
    if (!password || bajando) return;   // dos Enter seguidos: un solo POST
    setBajando(pidiendo);
    setFallo('');
    try {
      await adminService.descargarBackup(pidiendo, password);
      setPidiendo(null);
    } catch (err) {
      // Contraseña mal o demasiados intentos: se dice en el propio diálogo
      if (err.status === 403 || err.status === 429) setFallo(err.message);
      else {
        setFallo('No se pudo descargar. Vuelve a intentarlo.');
        notify.error(err.message || 'No se pudo descargar el backup');
      }
    } finally {
      setPassword('');
      setBajando(null);
    }
  };

  if (loading) return <PageLoading />;
  const backups = datos?.backups || [];

  return (
    <div className="space-y-4">
      <div className="card border-l-4 border-l-warn-500 space-y-1">
        <p className="text-sm font-medium text-neutral-800">Copia completa de la base de datos</p>
        <p className="text-xs text-neutral-500">
          Lleva todos los datos, incluidos los personales de la plantilla y las contraseñas cifradas.
          Guárdala en un sitio cifrado y no la reenvíes. Pide tu contraseña, cada descarga queda
          en la auditoría y avisa a todos los superadmin.
          Las fotos no van aquí: están en la copia externa del servidor.
        </p>
      </div>

      {backups.length === 0 ? (
        <div className="empty">
          <p className="empty-title">No hay backups disponibles</p>
          <p className="empty-hint">
            {(datos && !datos.disponible && MOTIVO_SIN_BACKUPS[datos.motivo])
              || 'El backup diario todavía no ha generado ninguna copia.'}
          </p>
        </div>
      ) : (
        <div className="card p-0 divide-y divide-neutral-100">
          {backups.map((b, i) => (
            <div key={b.nombre} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm text-neutral-800">
                  {formatDateTime(b.fecha)}
                  {i === 0 && <span className="badge-green ml-2">Más reciente</span>}
                </p>
                <p className="text-xs text-neutral-400 font-mono truncate">
                  {b.nombre} · {formatTamano(b.tamano)}
                </p>
              </div>
              <button
                className="btn-secondary flex-shrink-0"
                onClick={() => pedirPassword(b.nombre)}
                disabled={bajando !== null}
              >
                {bajando === b.nombre ? 'Descargando…' : 'Descargar'}
              </button>
            </div>
          ))}
        </div>
      )}

      <Modal isOpen={pidiendo !== null} onClose={cerrar} title="Confirma tu contraseña" size="sm">
        <form onSubmit={descargar} className="space-y-3">
          <p className="text-sm text-neutral-600">
            Para descargar <span className="font-mono text-xs break-all">{pidiendo}</span> escribe
            tu contraseña.
          </p>
          <input
            type="password"
            className={`input ${fallo ? 'input-error' : ''}`}
            autoComplete="current-password"
            autoFocus
            aria-label="Contraseña"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={bajando !== null}
          />
          {fallo && <p className="field-error" role="alert">{fallo}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={cerrar} disabled={bajando !== null}>
              Cancelar
            </button>
            <button type="submit" className="btn-primary" disabled={!password || bajando !== null}>
              {bajando ? 'Descargando…' : 'Descargar'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ── Tab Funcionalidades ──────────────────────────────────────────────────────
function TabFuncionalidades() {
  const { notify } = useNotification();
  const { reload: reloadFeatures } = useFeatures();
  const [features, setFeatures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await featuresService.listAll();
      setFeatures(data);
    } catch { notify.error('Error al cargar funcionalidades'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleToggle = async (key, currentEnabled) => {
    setToggling(key);
    try {
      await featuresService.toggle(key, !currentEnabled);
      setFeatures(prev => prev.map(f =>
        f.feature_key === key ? { ...f, enabled: f.enabled ? 0 : 1 } : f
      ));
      reloadFeatures();
      notify.success(`${key} ${!currentEnabled ? 'activado' : 'desactivado'}`);
    } catch { notify.error('Error al cambiar funcionalidad'); }
    finally { setToggling(null); }
  };

  if (loading) return <PageLoading />;

  const categories = [...new Set(features.map(f => f.category))];

  return (
    <div className="space-y-4">
      <div className="card bg-warn-50 border-warn-200 py-3 px-4">
        <p className="text-sm text-warn-700">
          Activa o desactiva secciones de la app. Los cambios son inmediatos para todos los usuarios.
          El panel Superadmin siempre es visible para ti.
        </p>
      </div>

      {categories.map(cat => (
        <div key={cat}>
          <h3 className="text-xs font-semibold text-neutral-400 uppercase tracking-wider mb-2 px-1">
            {cat === 'menu' ? 'Opciones de menú' : cat}
          </h3>
          <div className="space-y-1">
            {features.filter(f => f.category === cat).map(f => (
              <div
                key={f.feature_key}
                className="card py-3 flex items-center justify-between gap-3"
              >
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-neutral-800">{f.label}</p>
                  {f.description && (
                    <p className="text-xs text-neutral-400 truncate">{f.description}</p>
                  )}
                </div>
                <button
                  onClick={() => handleToggle(f.feature_key, f.enabled)}
                  disabled={toggling === f.feature_key}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    f.enabled ? 'bg-primary-600' : 'bg-neutral-300'
                  } ${toggling === f.feature_key ? 'opacity-50' : ''}`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                      f.enabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ── Página principal ───────────────────────────────────────────────────────────
const TABS = [
  { key: 'features',  label: 'Funcionalidades' },
  { key: 'stats',     label: 'Resumen' },
  { key: 'auditoria', label: 'Auditoría' },
  { key: 'errores',   label: 'Errores' },
  { key: 'backups',   label: 'Backups' },
  { key: 'roles',     label: 'Roles y permisos' },
  { key: 'accesos',   label: 'Accesos' },
  { key: 'anonimizacion', label: 'Anonimización' },
];

// El push de sesión robada abre /admin?tab=<clave>; cualquier pestaña vale por URL
const tabInicial = (t) => (TABS.some(x => x.key === t) ? t : 'features');

export default function AdminPanel() {
  const { notify } = useNotification();
  const [searchParams] = useSearchParams();
  const [tab,    setTab]    = useState(() => tabInicial(searchParams.get('tab')));
  const [stats,  setStats]  = useState(null);
  const [loading, setLoading] = useState(false);
  const [auditUserId, setAuditUserId] = useState('');

  // Saltar al historial filtrado por un usuario concreto
  const verUsuario = (userId) => { setAuditUserId(userId); setTab('auditoria'); };

  useEffect(() => {
    if (tab !== 'stats') return;
    setLoading(true);
    adminService.getStats()
      .then(setStats)
      .catch(() => notify.error('Error al cargar estadísticas'))
      .finally(() => setLoading(false));
  }, [tab]);

  return (
    <div className="space-y-5 max-w-4xl mx-auto animate-fade-in">
      {/* Cabecera */}
      <div>
        <h1 className="text-[19px] font-semibold text-neutral-900">Panel Superadmin</h1>
        <p className="text-neutral-400 text-sm">Logs del sistema, auditoría y estadísticas avanzadas</p>
      </div>

      {/* Tabs */}
      <div className="tabs">
        {TABS.map(t => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={tab === t.key ? 'tab-active' : 'tab'}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Stats ── */}
      {tab === 'stats' && (
        loading ? <PageLoading /> : stats ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <StatCard label="Acciones auditadas" value={stats.audit_total?.toLocaleString()} />
              <StatCard label="Errores totales"    value={stats.errors_total?.toLocaleString()} color="text-bad-600" onClick={() => setTab('errores')} />
              <StatCard label="Errores hoy"        value={stats.errors_hoy}   color={stats.errors_hoy > 0 ? 'text-warn-600' : 'text-neutral-900'} onClick={() => setTab('errores')} />
              <StatCard label="Logins fallidos 24h" value={stats.logins_fallidos_24h} color={stats.logins_fallidos_24h > 10 ? 'text-bad-600' : 'text-neutral-900'} />
            </div>

            {stats.top_actions?.length > 0 && (
              <div className="card">
                <h3 className="font-semibold text-neutral-800 mb-3">Acciones más frecuentes</h3>
                <div className="space-y-2">
                  {stats.top_actions.map(a => (
                    <div key={a.action} className="flex items-center gap-3">
                      <ActionDot action={a.action} />
                      <span className="text-sm text-neutral-700 flex-1">{a.action}</span>
                      <span className="font-semibold text-sm text-neutral-900">{a.total}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {stats.top_users?.length > 0 && (
              <div className="card">
                <h3 className="font-semibold text-neutral-800 mb-1">Usuarios más activos</h3>
                <p className="text-xs text-neutral-400 mb-3">Toca un usuario para ver su historial detallado</p>
                <div className="space-y-1">
                  {stats.top_users.map((u, i) => (
                    <button
                      key={i}
                      onClick={() => verUsuario(u.user_id)}
                      className="w-full flex items-center gap-3 text-left px-2 py-1.5 -mx-2 rounded-lg hover:bg-neutral-50 transition-colors"
                    >
                      <span className="text-sm font-mono text-neutral-400 w-5 text-right">{i + 1}.</span>
                      <span className="text-sm text-neutral-700 flex-1">{u.user_info}</span>
                      <span className="font-semibold text-sm text-neutral-900">{u.total} acciones</span>
                      <span className="text-xs text-primary-600 flex-shrink-0">Ver →</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null
      )}

      {tab === 'features'  && <TabFuncionalidades />}
      {tab === 'auditoria' && <TabAuditoria initialUserId={auditUserId} />}
      {tab === 'errores'   && <TabErrores />}
      {tab === 'backups'   && <TabBackups />}
      {tab === 'roles'     && <TabRolesPermisos />}
      {tab === 'accesos'   && <TabAccesos />}
      {tab === 'anonimizacion' && <TabAnonimizacion />}
    </div>
  );
}
