import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { trabajosService } from '../services/trabajos.service.js';
import { vehiclesService } from '../services/vehicles.service.js';
import { usersService } from '../services/users.service.js';
import { EstadoBadge } from '../components/common/StatusBadge.jsx';
import { formatDateTime, diaEnEspana, formatDiaCalendario }
  from '../utils/dateUtils.js';
import { PageLoading } from '../components/common/LoadingSpinner.jsx';
import { reportarFalloDeCarga } from '../utils/reporteErrores.js';
// ── Componentes comunes ───────────────────────────────────────────────────────

// `value` null = no se pudo cargar: guion y el motivo, nunca un 0 que parece
// un dato
function StatCard({ label, value, to, tone = 'text-neutral-900' }) {
  const inner = (
    <div className="card hover:border-neutral-300 transition-colors h-full">
      <p className="micro">{label}</p>
      <p className={`data text-[25px] font-semibold leading-tight mt-0.5 ${tone}`}>
        {value ?? '–'}
      </p>
      {value == null && <p className="text-[12px] text-bad-600">No se pudo cargar</p>}
    </div>
  );
  return to ? <Link to={to} className="block h-full">{inner}</Link> : inner;
}

// ── Vista Admin / Gestor ───────────────────────────────────────────────────────
function DashboardAdmin({ user }) {
  const [stats,   setStats]   = useState(null);
  const [recent,  setRecent]  = useState([]);
  const [recentError, setRecentError] = useState(false);
  const [loading, setLoading] = useState(true);

  // Cada contador por su cuenta: con `Promise.all` un fallo dejaba sin
  // ninguno, «Sin trabajos» en el panel y una promesa sin capturar en consola
  // (2026-10-11). Un contador que falla queda en null (StatCard lo dice).
  useEffect(() => {
    const total = (r, que) => {
      if (r.status === 'fulfilled') return r.value.pagination?.total || 0;
      reportarFalloDeCarga(r.reason, `Inicio (${que})`);
      return null;
    };
    Promise.allSettled([
      usersService.list({ limit: 1 }),
      vehiclesService.list({ limit: 1 }),
      trabajosService.list({ limit: 1, estado: 'activo' }),
      trabajosService.list({ limit: 6 }),
    ])
      .then(([usersResp, vehResp, activosResp, recentsResp]) => {
        setStats({
          usuarios:  total(usersResp,   'usuarios'),
          vehiculos: total(vehResp,     'vehículos'),
          activos:   total(activosResp, 'trabajos activos'),
        });
        if (recentsResp.status === 'fulfilled') setRecent(recentsResp.value.data || []);
        else {
          setRecentError(true);
          reportarFalloDeCarga(recentsResp.reason, 'Inicio (próximos trabajos)');
        }
      })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <PageLoading />;

  const hora   = new Date().getHours();
  const saludo = hora < 12 ? 'Buenos días' : hora < 19 ? 'Buenas tardes' : 'Buenas noches';

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Saludo */}
      <div>
        <h1 className="text-[19px] font-semibold text-neutral-900">
          {saludo}, {user?.nombre}
        </h1>
        <p className="text-neutral-500 text-sm mt-1">
          {formatDiaCalendario(diaEnEspana(new Date()), "EEEE, d 'de' MMMM 'de' yyyy")}
        </p>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {/* Trabajos activos — indicador pulsante si hay alguno */}
          <Link to="/trabajos?estado=activo" className="block h-full">
            <div className="card hover:border-neutral-300 transition-colors h-full">
              <p className="micro flex items-center gap-1.5">
                Trabajo{stats.activos !== 1 ? 's' : ''} activo{stats.activos !== 1 ? 's' : ''}
                {stats.activos > 0 && (
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-ok-500 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-ok-600" />
                  </span>
                )}
              </p>
              <p className={`data text-[25px] font-semibold leading-tight mt-0.5 ${
                stats.activos > 0 ? 'text-ok-600' : 'text-neutral-900'
              }`}>
                {stats.activos ?? '–'}
              </p>
              {stats.activos == null && <p className="text-[12px] text-bad-600">No se pudo cargar</p>}
            </div>
          </Link>
          <StatCard label="Vehículos" value={stats.vehiculos} to="/vehiculos" />
          <StatCard label="Usuarios"  value={stats.usuarios}  to="/usuarios" />
        </div>
      )}

      {/* Accesos rápidos */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { to: '/trabajos',     label: 'Trabajos' },
          { to: '/vehiculos',    label: 'Vehículos' },
          { to: '/usuarios',     label: 'Usuarios' },
          { to: '/mis-trabajos', label: 'Mis trabajos' },
        ].map(({ to, label }) => (
          <Link
            key={to}
            to={to}
            className="card flex items-center justify-between gap-2 py-3.5 hover:border-neutral-300 transition-colors"
          >
            <span className="text-[13.5px] font-medium text-neutral-700">{label}</span>
            <span className="text-neutral-300">›</span>
          </Link>
        ))}
      </div>

      {/* Próximos trabajos: los 6 primeros del listado, que desde 2026-10-10
          va en curso → más próximo → cerrados al final (ORDEN_LISTADO_TRABAJOS).
          Hasta entonces era fecha_inicio DESC y el panel se llamaba «Últimos» */}
      <div className="card">
        <div className="card-header">
          <h2 className="font-semibold text-neutral-900">Próximos trabajos</h2>
          <Link to="/trabajos" className="text-primary-600 text-sm font-medium hover:underline">Ver todos</Link>
        </div>
        {recentError ? (
          <p role="alert" className="text-bad-600 text-sm py-4 text-center">No se pudieron cargar los trabajos</p>
        ) : recent.length === 0 ? (
          <p className="text-neutral-400 text-sm py-4 text-center">Sin trabajos</p>
        ) : (
          <div className="space-y-2">
            {recent.map(t => (
              <Link
                key={t.id}
                to={`/trabajos/${t.id}`}
                className="flex items-center justify-between p-3 rounded-lg hover:bg-neutral-50 transition-colors border border-neutral-100"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-sm truncate">{t.nombre}</p>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    {t.identificador} · {formatDateTime(t.fecha_inicio)}
                  </p>
                </div>
                <EstadoBadge estado={t.estado} />
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Entrada ───────────────────────────────────────────────────────────────────
export default function Dashboard() {
  const { user } = useAuth();

  if (!user) return <PageLoading />;

  // /dashboard solo lo abren roles de mando (App.jsx). La vista de técnico
  // que había aquí era inalcanzable y se quitó: el técnico entra por
  // Mis asignaciones / Mis trabajos.
  return <DashboardAdmin user={user} />;
}
