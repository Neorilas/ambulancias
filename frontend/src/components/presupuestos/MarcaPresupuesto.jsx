import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { PERMISSIONS, PRESUPUESTO_ESTADO_LABELS } from '../../utils/constants.js';

/**
 * «PR 312/2026» junto a un trabajo (v70, mapa §2.17): enlaza con su presupuesto.
 *
 * Solo se pinta si el backend manda `presupuesto` (solo lo manda a quien tiene
 * `gestionar_presupuestos`) y, además, se guarda con el permiso: así nunca se
 * ofrece un enlace que luego daría 404. Si el presupuesto ya no está aceptado,
 * lo dice en ámbar: el trabajo sigue, pero conviene mirar qué pasó.
 */
export default function MarcaPresupuesto({ presupuesto, className = '' }) {
  const { hasPermission } = useAuth();
  if (!presupuesto?.numero || !hasPermission(PERMISSIONS.GESTIONAR_PRESUPUESTOS)) return null;
  const estado = presupuesto.estado_efectivo;
  const noAceptado = estado && estado !== 'aceptado';
  return (
    <Link to={`/presupuestos/${presupuesto.id}`} data-testid="marca-presupuesto"
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex items-center gap-1 font-mono text-xs text-primary-600 hover:text-primary-700 ${className}`}>
      {presupuesto.numero}
      {noAceptado && (
        <span className="font-sans text-warn-600" data-testid="marca-presupuesto-estado">
          {` · ${PRESUPUESTO_ESTADO_LABELS[estado] || estado}`}
        </span>
      )}
    </Link>
  );
}
