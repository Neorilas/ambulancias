/**
 * components/admin/TabAccesos.jsx
 * /admin → «Accesos»: último acceso de cada usuario activo, sesiones abiertas
 * y reusos de sesión de los últimos días (posible sesión robada). Solo
 * lectura. MAPA_CODIGO.md §2.4 «Sesiones robadas».
 */
import React, { useState, useEffect } from 'react';
import { adminService } from '../../services/admin.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { labelRol } from '../../utils/constants.js';
import { formatDateTime } from '../../utils/dateUtils.js';

const FILTROS = [
  { key: 'todos',     label: 'Todos' },
  { key: 'mando',     label: 'Mando' },
  { key: 'inactivos', label: 'Inactivos' },
];

export default function TabAccesos() {
  const { notify } = useNotification();
  const [datos, setDatos] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filtro, setFiltro] = useState('todos');

  useEffect(() => {
    let vivo = true;
    adminService.accesos()
      .then(d => { if (vivo) setDatos(d); })
      .catch(() => { notify.error('Error al cargar los accesos'); })
      .finally(() => { if (vivo) setLoading(false); });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return <PageLoading />;
  const usuarios = datos?.usuarios || [];
  const reusos = datos?.reusos || [];
  const diasInactivo = datos?.dias_inactivo ?? 90;
  const visibles = usuarios.filter(u =>
    filtro === 'mando' ? u.es_mando : filtro === 'inactivos' ? u.inactivo : true);

  return (
    <div className="space-y-4">
      <div className="card">
        <h2 className="text-sm font-semibold text-neutral-900 mb-1">
          Sesiones reutilizadas ({datos?.dias_reusos ?? 30} días)
        </h2>
        <p className="text-xs text-neutral-400 mb-3">
          Alguien presentó una sesión ya renovada más de 2 minutos después: se cerraron todas
          las sesiones de ese usuario. Si la renovada no se llegó a usar, lo más probable es
          mala cobertura y no un robo.
        </p>
        {reusos.length === 0
          ? <p className="text-sm text-neutral-500">Ninguna.</p>
          : (
            <ul className="divide-y divide-neutral-100">
              {reusos.map(r => (
                <li key={r.id} className="py-2 text-sm">
                  <span className="font-medium">{r.user_info}</span>
                  <span className="text-neutral-400"> · {formatDateTime(r.created_at)}</span>
                  <span className="font-mono text-xs text-neutral-500"> · {r.ip_address || 'sin IP'}</span>
                  <div className="text-xs">
                    {r.details?.sucesor_usado
                      ? <span className="text-bad-600">La sesión renovada sí se usó: revisar</span>
                      : <span className="text-neutral-500">La renovada no se usó (probable cobertura)</span>}
                    {r.details && !r.details.avisado && <span className="text-neutral-400"> · sin push (agrupado)</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>

      <div className="tabs">
        {FILTROS.map(f => (
          <button key={f.key} onClick={() => setFiltro(f.key)}
                  className={filtro === f.key ? 'tab-active' : 'tab'}>
            {f.label}
          </button>
        ))}
      </div>

      <p className="text-xs text-neutral-400">
        Último acceso = último inicio de sesión o renovación (no cada pantalla). Inactivo: sin
        acceso en {diasInactivo} días o sin fecha (no se apuntaba antes de esta versión).
      </p>

      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              <th>Usuario</th>
              <th>Roles</th>
              <th>Último acceso</th>
              <th className="text-center">Sesiones abiertas</th>
            </tr>
          </thead>
          <tbody>
            {visibles.map(u => (
              <tr key={u.id}>
                <td>
                  <div>{u.nombre} {u.apellidos}</div>
                  <div className="font-mono text-xs text-neutral-400">{u.username}</div>
                </td>
                <td className="text-xs">{u.roles.map(labelRol).join(', ') || '—'}</td>
                <td>
                  {u.ultimo_acceso_at ? formatDateTime(u.ultimo_acceso_at) : <span className="text-neutral-400">Sin fecha</span>}
                  {u.inactivo && <span className="badge-yellow ml-2">Inactivo</span>}
                </td>
                <td className="text-center font-mono">{u.sesiones_abiertas}</td>
              </tr>
            ))}
            {visibles.length === 0 && (
              <tr><td colSpan={4} className="text-center text-neutral-400">Nadie con este filtro</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
