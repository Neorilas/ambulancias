import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { useFeatures } from '../../context/FeaturesContext.jsx';
import { PageLoading } from './LoadingSpinner.jsx';

export default function ProtectedRoute({ children, requiredPermission, soloSuperadmin, requiredFeature }) {
  const { isAuthenticated, loading, hasPermission, isSuperAdmin, salidaVoluntaria, revalidando } = useAuth();
  const { isFeatureEnabled, loading: cargandoFlags } = useFeatures();
  const location = useLocation();

  if (loading) return <PageLoading />;

  // Sin sesión se recuerda adónde iba (un aviso push, un enlace) para volver
  // tras el login. Tras «Cerrar sesión», no: el siguiente que entre en ese
  // móvil aterrizaría en la pantalla del anterior. Y no basta con que Navbar
  // navegue a /login sin state: el router 7 aplica esa navegación en una
  // transición, este render con la pantalla vieja llega antes y su `replace`
  // la pisa (y `history.state` sobrevive a recargar el login).
  if (!isAuthenticated) {
    const state = salidaVoluntaria ? undefined : { from: location };
    return <Navigate to="/login" state={state} replace />;
  }

  // Quien no puede entrar vuelve a la portada (`/`), que decide entre «Mis
  // trabajos» y «Mis asignaciones» según los flags (PortadaInicio en App.jsx).
  // El acceso lo da un permiso de la BD (el superadmin pasa por código); lo de
  // `/admin` es solo del superadmin.
  if (soloSuperadmin && !isSuperAdmin()) return <Navigate to="/" replace />;
  if (requiredPermission && !hasPermission(requiredPermission)) {
    // Permisos guardados de antes de /auth/me: esperar, no rebotar (AuthContext)
    if (revalidando) return <PageLoading />;
    return <Navigate to="/" replace />;
  }

  // Una lista de flags vale con que esté encendido cualquiera de ellos.
  // Hay que esperar a que lleguen: decidir con la lista aún vacía echaba a
  // la portada a quien recargaba (o abría un enlace a) una pantalla con flag,
  // aunque estuviera encendido.
  const flags = [].concat(requiredFeature || []);
  if (flags.length && cargandoFlags) return <PageLoading />;
  if (flags.length && !flags.some(f => isFeatureEnabled(f))) {
    return <Navigate to="/" replace />;
  }

  return children;
}
