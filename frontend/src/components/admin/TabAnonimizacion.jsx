/**
 * TabAnonimizacion.jsx — pestaña del panel superadmin y bloque de la
 * pantalla Usuarios para administradores (mapa §6.5).
 *
 * Empleados de baja que ya tienen el aviso de anonimización: la tarea
 * `anonimizacion_empleados` les vacía DNI, email, teléfono, dirección,
 * usuario y contraseña en la fecha prevista (se quedan nombre y apellidos).
 * «Conservar» aplaza el plazo; sin respuesta, se anonimiza. Es irreversible.
 *
 * `enUsuarios`: dentro de /usuarios no ocupa sitio si no hay nadie avisado
 * (ni mientras carga, ni si falla la carga: la lista de usuarios manda).
 */
import React, { useState, useEffect } from 'react';
import { adminService } from '../../services/admin.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { formatDate } from '../../utils/dateUtils.js';

export default function TabAnonimizacion({ enUsuarios = false }) {
  const { notify } = useNotification();
  const [datos, setDatos] = useState(null);
  const [loading, setLoading] = useState(true);
  const [guardando, setGuardando] = useState(null);

  const cargar = () => adminService.anonimizacion()
    .then(setDatos)
    .catch(() => { if (!enUsuarios) notify.error('Error al cargar la anonimización'); })
    .finally(() => setLoading(false));

  useEffect(() => { cargar(); }, []);

  const conservar = async (u) => {
    if (guardando) return;
    setGuardando(u.id);
    try {
      await adminService.conservarEmpleado(u.id);
      notify.success(`Se conservan los datos de ${u.nombre} ${u.apellidos}`);
      await cargar();
    } catch (err) {
      notify.error(err.message || 'No se pudo conservar');
    } finally {
      setGuardando(null);
    }
  };

  const usuarios = datos?.usuarios || [];
  if (enUsuarios && (loading || usuarios.length === 0)) return null;
  if (loading) return <PageLoading />;

  return (
    <div className="space-y-4">
      <div className="card border-l-4 border-l-warn-500 space-y-1">
        <p className="text-sm font-medium text-neutral-800">Anonimización de empleados de baja</p>
        <p className="text-xs text-neutral-500">
          A los {datos?.dias_baja ?? 90} días de la baja sin entrar en la app se vacían DNI, email,
          teléfono, dirección, usuario y contraseña. Se quedan nombre y apellidos para que la
          historia de servicios siga legible. Nunca se toca a un empleado activo ni a quien tenga
          un rol de mando. El aviso llega {datos?.dias_aviso ?? 7} días antes; «Conservar»
          aplaza {datos?.dias_conservar ?? 90} días. No se puede deshacer.
        </p>
      </div>

      {usuarios.length === 0 ? (
        <div className="empty">
          <p className="empty-title">Nadie pendiente de anonimizar</p>
          <p className="empty-hint">Aquí salen los empleados de baja con el aviso ya dado.</p>
        </div>
      ) : (
        <div className="card p-0 divide-y divide-neutral-100">
          {usuarios.map(u => (
            <div key={u.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm text-neutral-800">
                  {u.nombre} {u.apellidos}
                  <span className="badge-gray ml-2">{u.borrado ? 'Eliminado' : 'Desactivado'}</span>
                </p>
                <p className="text-xs text-neutral-400">
                  Baja {formatDate(u.baja_at)}
                  {u.ultimo_acceso_at && <> · último acceso {formatDate(u.ultimo_acceso_at)}</>}
                  {' · '}se anonimiza el <span className="font-mono">{formatDate(u.fecha_prevista)}</span>
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm shrink-0"
                disabled={guardando !== null}
                onClick={() => conservar(u)}
              >
                {guardando === u.id ? 'Guardando…' : 'Conservar'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
