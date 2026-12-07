/**
 * components/common/VehicleExpirationAlerts.jsx
 *
 * Alertas flotantes de caducidad de documentos de vehículos
 * (ITV, ITS, Tarjeta de transporte) y del mantenimiento por km — SOLO visibles para
 * administradores y superadmin.
 *
 * Posición: bottom-right en desktop, bottom full-width en móvil.
 * Cada alerta descartada persiste por umbral en localStorage
 * (ver utils/vehicleAlerts.js).
 */

import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuth }         from '../../context/AuthContext.jsx';
import { vehiclesService } from '../../services/vehicles.service.js';
import { formatFechaSola } from '../../utils/dateUtils.js';
import { PERMISSIONS } from '../../utils/constants.js';
import {
  tituloAlerta,
  venceAlerta,
  thresholdStyle,
  isDismissed,
  markDismissed,
  pruneDismissals,
  withThresholds,
} from '../../utils/vehicleAlerts.js';

const POLL_MS = 30 * 60 * 1000; // 30 minutos

function AlertCard({ alerta, onDismiss }) {
  const { matricula, alias, threshold } = alerta;
  const style = thresholdStyle(threshold);

  return (
    <div
      className={`relative ${style.bg} border rounded-xl shadow-lg p-3 pr-8 text-sm animate-slide-up`}
      role="alert"
    >
      <button
        onClick={() => onDismiss(alerta)}
        aria-label="Descartar alerta"
        className="absolute top-2 right-2 w-6 h-6 flex items-center justify-center rounded-full text-neutral-500 hover:bg-black/5 transition-colors"
      >
        ✕
      </button>

      <div className={`font-semibold ${style.text} flex items-center gap-1.5`}>
        <span>{tituloAlerta(alerta)}</span>
      </div>

      <div className="mt-1 text-neutral-800">
        <Link to="/alertas" className="font-medium hover:underline">
          {alias}
        </Link>
        <span className="text-neutral-500 font-mono ml-2">{matricula}</span>
      </div>

      <div className="text-xs text-neutral-500 mt-0.5">
        Vence: {venceAlerta(alerta, formatFechaSola)}
      </div>
    </div>
  );
}

export default function VehicleExpirationAlerts() {
  const { hasPermission, isAuthenticated } = useAuth();
  const puedeVer = isAuthenticated && hasPermission(PERMISSIONS.VER_ALERTAS);

  const [alertas,   setAlertas]   = useState([]);
  // Plegadas al montar: tapaban la pantalla en cada arranque (pedido 2026-10-17).
  // Solo se despliegan si el usuario pulsa el botón rojo.
  const [collapsed, setCollapsed] = useState(true);
  const [tick,      setTick]      = useState(0); // fuerza recálculo tras dismiss
  const [cargadas,  setCargadas]  = useState(false); // hasta la primera carga buena no se poda

  const cargar = useCallback(async () => {
    if (!puedeVer) return;
    try {
      const data = await vehiclesService.listAlertas(60);
      setAlertas(Array.isArray(data) ? data : []);
      setCargadas(true);
    } catch {
      // Silencioso: no spamear al usuario con errores de polling
    }
  }, [puedeVer]);

  useEffect(() => {
    if (!puedeVer) return;
    cargar();
    const id = setInterval(cargar, POLL_MS);
    return () => clearInterval(id);
  }, [puedeVer, cargar]);

  const visibles = useMemo(() => {
    const conThreshold = withThresholds(alertas);
    // Solo con la lista de verdad: con la vacía del primer render (o si la
    // carga falla) podar borraba TODOS los descartes en cada arranque
    if (cargadas) pruneDismissals(conThreshold);
    return conThreshold.filter(a => !isDismissed(a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alertas, tick, cargadas]);


  const handleDismiss = useCallback((alerta) => {
    markDismissed(alerta);
    setTick(t => t + 1);
  }, []);

  if (!puedeVer || visibles.length === 0) return null;

  return (
    <div
      className="
        fixed z-40 pointer-events-none
        bottom-[max(1rem,calc(var(--safe-bottom)+0.5rem))] right-[max(1rem,var(--safe-right))]
        left-[max(1rem,var(--safe-left))] sm:left-auto sm:w-80
      "
    >
      <div className="pointer-events-auto space-y-2">
        <div className="flex items-center justify-end gap-2">
          <Link
            to="/alertas"
            className="text-xs px-2 py-1 rounded-full bg-white/95 text-neutral-700 border border-neutral-200 shadow hover:bg-neutral-50 transition-colors"
          >
            Gestionar
          </Link>
          <button
            onClick={() => setCollapsed(v => !v)}
            aria-expanded={!collapsed}
            className="text-xs font-semibold px-2.5 py-1 rounded-full bg-bad-600 text-white shadow hover:bg-bad-700 transition-colors"
          >
            {collapsed ? `Ver ${visibles.length} alerta${visibles.length > 1 ? 's' : ''}` : 'Ocultar'}
          </button>
        </div>

        {!collapsed && (
          <div className="space-y-2 max-h-[70vh] overflow-y-auto pr-1">
            {visibles.map(a => (
              <AlertCard
                key={`${a.vehicle_id}:${a.tipo}:${a.threshold}`}
                alerta={a}
                onDismiss={handleDismiss}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
