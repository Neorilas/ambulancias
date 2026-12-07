/**
 * components/admin/TabRolesPermisos.jsx
 * /admin → «Roles y permisos»: qué permisos tiene cada rol, solo lectura
 * (MAPA_CODIGO.md §6.4). Cambiar el reparto, por ahora, es una migración.
 */
import React, { useState, useEffect } from 'react';
import { adminService } from '../../services/admin.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { ROLES, PERMISSIONS, labelRol } from '../../utils/constants.js';

export default function TabRolesPermisos() {
  const { notify } = useNotification();
  const [datos, setDatos] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let vivo = true;
    adminService.rolesPermisos()
      .then(d => { if (vivo) setDatos(d); })
      .catch(() => { notify.error('Error al cargar los roles'); })
      .finally(() => { if (vivo) setLoading(false); });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return <PageLoading />;
  const permisos = datos?.permisos || [];
  const roles = datos?.roles || [];

  // El superadmin tiene todo por código, tenga o no la fila, salvo
  // `trabajo_de_campo`: ese no se salta (no le pone vehículo ni le recorta la
  // flota), así que se pinta lo que diga la fila.
  const tiene = (rol, permiso) => rol.permisos.includes(permiso)
    || (rol.nombre === ROLES.SUPERADMIN && permiso !== PERMISSIONS.TRABAJO_DE_CAMPO);

  return (
    <div className="space-y-4">
      <div className="card bg-warn-50 border-warn-200 py-3 px-4">
        <p className="text-sm text-warn-700">
          Solo lectura. El superadministrador tiene todos los permisos por código, tenga o no la fila, salvo «trabajo_de_campo».
          Cambiar el reparto, por ahora, es una migración.
        </p>
      </div>

      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              <th>Permiso</th>
              {roles.map(r => (
                <th key={r.id} className="text-center">
                  <div>{labelRol(r.nombre)}</div>
                  <div className="text-[10.5px] font-normal text-neutral-400">
                    {r.usuarios} {r.usuarios === 1 ? 'usuario' : 'usuarios'}
                  </div>
                  {r.nombre !== ROLES.SUPERADMIN && r.permisos.length === 0 && (
                    <div className="text-[10.5px] font-normal text-neutral-400">sin permisos</div>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {permisos.map(p => (
              <tr key={p.nombre}>
                <td>
                  <div className="font-mono text-xs">{p.nombre}</div>
                  {p.descripcion && <div className="text-xs text-neutral-400">{p.descripcion}</div>}
                </td>
                {roles.map(r => (
                  <td key={r.id} className="text-center">
                    {tiene(r, p.nombre)
                      ? <span className="badge-green">Sí</span>
                      : <span className="text-neutral-300">&mdash;</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
