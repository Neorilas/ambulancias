import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { NotificationProvider } from './context/NotificationContext.jsx';
import { FeaturesProvider, useFeatures } from './context/FeaturesContext.jsx';
import ProtectedRoute           from './components/common/ProtectedRoute.jsx';
import Layout                   from './components/Layout/Layout.jsx';
import Login                    from './pages/Login.jsx';
import Dashboard                from './pages/Dashboard.jsx';
import UserList                 from './pages/users/UserList.jsx';
import VehicleList              from './pages/vehicles/VehicleList.jsx';
import VehicleHistory           from './pages/vehicles/VehicleHistory.jsx';
import TrabajoList              from './pages/trabajos/TrabajoList.jsx';
import TrabajoDetail            from './pages/trabajos/TrabajoDetail.jsx';
import MisTrabajos              from './pages/MisTrabajos.jsx';
import AdminPanel               from './pages/AdminPanel.jsx';
import AlertsPage               from './pages/AlertsPage.jsx';
import AsignacionList           from './pages/asignaciones/AsignacionList.jsx';
import MapaFlota                from './pages/flota/MapaFlota.jsx';
import Informes                 from './pages/informes/Informes.jsx';
import MisAsignaciones          from './pages/asignaciones/MisAsignaciones.jsx';
import Perfil                   from './pages/Perfil.jsx';
import Chat                     from './pages/chat/Chat.jsx';
import { PERMISSIONS }          from './utils/constants.js';
import { rutaPortada }          from './utils/portada.js';
import SWUpdater                from './components/common/SWUpdater.jsx';
import AvisoAppDesactualizada   from './components/common/AvisoAppDesactualizada.jsx';
import FalloPantalla            from './components/common/FalloPantalla.jsx';
import { PageLoading }          from './components/common/LoadingSpinner.jsx';

// Facturas va en su propio fichero y fuera del precache de la PWA
// (vite.config.js, globIgnores): su código solo lo descarga quien la abre, que
// solo puede ser administración. El resto ni la tiene en el móvil.
const Facturas = lazy(() => import('./pages/facturas/Facturas.jsx'));
// Postulantes (los CV de rrhh@): solo administración, también fuera del precache.
const Postulantes = lazy(() => import('./pages/postulantes/Postulantes.jsx'));
// El almacén, igual: solo administración, su propio fichero y fuera del precache.
const Almacen = lazy(() => import('./pages/almacen/Almacen.jsx'));
// Reposición de material: solo gestión, también fuera del precache
const Reposicion = lazy(() => import('./pages/reposicion/Reposicion.jsx'));
// Presupuestos: solo administración, su propio fichero y fuera del precache
// (globIgnores de vite.config.js: `Presupuesto*-*.js` y `pdfPresupuesto-*.js`)
const Presupuestos = lazy(() => import('./pages/presupuestos/Presupuestos.jsx'));
const PresupuestoEditor = lazy(() => import('./pages/presupuestos/PresupuestoEditor.jsx'));
const Botiquines = lazy(() => import('./pages/botiquines/Botiquines.jsx'));
const BotiquinDetalle = lazy(() => import('./pages/botiquines/BotiquinDetalle.jsx'));

/**
 * La portada: «Trabajos» para administración y «Mis trabajos» para los demás,
 * por rol. La regla, en utils/portada.js.
 *
 * Si no se pudieron cargar los flags, lo dice aquí en vez de mandar a otra
 * pantalla: a esta portada llegan también los rebotes de `/chat`, el único
 * que sigue con flag.
 */
function PortadaInicio() {
  const { hasPermission } = useAuth();
  const { loading, errorCarga, reload } = useFeatures();
  if (loading) return <PageLoading />;
  if (errorCarga) {
    return (
      <div className="empty" role="alert">
        <p className="empty-title">No se pudo cargar la configuración</p>
        <p className="empty-hint">Comprueba la conexión y vuelve a intentarlo</p>
        <button onClick={reload} className="btn-secondary mt-3">Reintentar</button>
      </div>
    );
  }
  return <Navigate to={rutaPortada({ hasPermission })} replace />;
}

export default function App() {
  return (
    <NotificationProvider>
      <AuthProvider>
        <FeaturesProvider>
        <SWUpdater />
        <AvisoAppDesactualizada />
        <FalloPantalla>
        <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Routes>
            {/* Pública */}
            <Route path="/login" element={<Login />} />

            {/* Protegidas - con layout */}
            <Route
              element={
                <ProtectedRoute>
                  <Layout />
                </ProtectedRoute>
              }
            >
              <Route index element={<PortadaInicio />} />
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.VER_PANEL_GESTION}>
                    <Dashboard />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/mis-trabajos"
                element={
                  // Cualquiera: responsables y equipo de un trabajo son
                  // personal de campo. Qué trabajos ve cada uno lo filtra el
                  // backend (§6.2 del mapa).
                  <ProtectedRoute>
                    <MisTrabajos />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/trabajos"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.VER_PANEL_GESTION}>
                    <TrabajoList />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/trabajos/:id"
                element={
                  // Se llega desde el listado de gestión o desde «Mis
                  // trabajos». El backend da 403 a quien no va en el trabajo
                  // y recorta lo que no le toca.
                  <ProtectedRoute>
                    <TrabajoDetail />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/vehiculos"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.MANAGE_VEHICLES}>
                    <VehicleList />
                  </ProtectedRoute>
                }
              />
              {/* Ficha del vehículo: mismo componente, la pestaña inicial es el resumen */}
              <Route
                path="/vehiculos/:id"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.MANAGE_VEHICLES}>
                    <VehicleHistory />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/vehiculos/:id/historial"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.MANAGE_VEHICLES}>
                    <VehicleHistory />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/usuarios"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.MANAGE_USERS}>
                    <UserList />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/asignaciones"
                element={
                  <ProtectedRoute soloSuperadmin>
                    <AsignacionList />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/mis-asignaciones"
                element={
                  <ProtectedRoute soloSuperadmin>
                    <MisAsignaciones />
                  </ProtectedRoute>
                }
              />

              {/* Chat de los trabajos y con Administración (§2.12). Cualquier
                  rol: qué chats ve cada uno lo decide el backend. */}
              <Route
                path="/chat"
                element={
                  <ProtectedRoute requiredFeature="menu_chat">
                    <Chat />
                  </ProtectedRoute>
                }
              />

              {/* Perfil propio: cualquiera autenticado, sin feature flag. Es
                  donde se activan los avisos push del dispositivo. */}
              <Route
                path="/perfil"
                element={
                  <ProtectedRoute>
                    <Perfil />
                  </ProtectedRoute>
                }
              />

              <Route
                path="/alertas"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.VER_ALERTAS}>
                    <AlertsPage />
                  </ProtectedRoute>
                }
              />

              {/* Informes para administración. Solo admin y superadmin: lleva
                  el desglose nominal por técnico. Quien manda es el backend
                  (routes/informes.routes.js). */}
              <Route
                path="/informes"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.VER_INFORMES}>
                    <Informes />
                  </ProtectedRoute>
                }
              />

              {/* Facturas de proveedores. Solo admin y superadmin, y OCULTA para
                  el resto: a quien no lo es, ProtectedRoute lo manda a la
                  portada, igual que el `*` de abajo con una ruta que no
                  existe; el backend le contesta 404 (ocultarSalvoRoles). */}
              <Route
                path="/facturas"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.VER_FACTURAS}>
                    <Suspense fallback={<PageLoading />}><Facturas /></Suspense>
                  </ProtectedRoute>
                }
              />

              {/* Presupuestos y clientes (v69). Solo admin y superadmin, y OCULTOS
                  para el resto, gestor incluido; el backend da 404
                  (presupuestos.routes.js). `nuevo` va antes de `:id`. */}
              <Route
                path="/presupuestos"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.GESTIONAR_PRESUPUESTOS}>
                    <Suspense fallback={<PageLoading />}><Presupuestos /></Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/presupuestos/nuevo"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.GESTIONAR_PRESUPUESTOS}>
                    <Suspense fallback={<PageLoading />}><PresupuestoEditor /></Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/presupuestos/:id"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.GESTIONAR_PRESUPUESTOS}>
                    <Suspense fallback={<PageLoading />}><PresupuestoEditor /></Suspense>
                  </ProtectedRoute>
                }
              />

              {/* Postulantes (CV del buzón de RRHH). Solo `ver_postulantes`
                  (administrador; superadmin por código) y OCULTA para el
                  resto: ProtectedRoute lo manda a la portada y el backend
                  da 404 (postulantes.routes.js). */}
              <Route
                path="/postulantes"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.VER_POSTULANTES}>
                    <Suspense fallback={<PageLoading />}><Postulantes /></Suspense>
                  </ProtectedRoute>
                }
              />

              {/* Almacén de material. Como Facturas: solo admin y superadmin, y
                  OCULTO para el resto, gestor incluido (decisión del usuario,
                  2026-11-18). El backend da 404 (almacen.routes.js). */}
              <Route
                path="/almacen"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.GESTIONAR_ALMACEN}>
                    <Suspense fallback={<PageLoading />}><Almacen /></Suspense>
                  </ProtectedRoute>
                }
              />

              {/* Botiquines (v68): administradores y gestores (permiso
                  `gestionar_botiquines`); el backend da 404 al resto. */}
              <Route
                path="/botiquines"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.GESTIONAR_BOTIQUINES}>
                    <Suspense fallback={<PageLoading />}><Botiquines /></Suspense>
                  </ProtectedRoute>
                }
              />
              <Route
                path="/botiquines/:id"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.GESTIONAR_BOTIQUINES}>
                    <Suspense fallback={<PageLoading />}><BotiquinDetalle /></Suspense>
                  </ProtectedRoute>
                }
              />

              {/* Reposición del material gastado en las ambulancias (v48).
                  Administradores y gestores (usuario, 2026-11-30); el backend
                  da 404 al resto (reposicion.routes.js). */}
              <Route
                path="/reposicion"
                element={
                  <ProtectedRoute requiredPermission={PERMISSIONS.REPONER_MATERIAL}>
                    <Suspense fallback={<PageLoading />}><Reposicion /></Suspense>
                  </ProtectedRoute>
                }
              />

              {/* Mapa de flota (Cartrack). Superadmin y administradores, por
                  rol (el flag `menu_flota` se retiró el 2026-12-06).

                  Gestores no, aunque sí vean /vehiculos: esto enseña dónde
                  está cada vehículo en tiempo casi real y, con él, la persona
                  que lo conduce. Quien manda es el backend
                  (routes/flota.routes.js, que repite el permiso); la
                  guardia de aquí es comodidad, no seguridad. */}
              <Route
                path="/flota"
                element={
                  <ProtectedRoute
                    requiredPermission={PERMISSIONS.VER_MAPA_FLOTA}
                  >
                    <MapaFlota />
                  </ProtectedRoute>
                }
              />

              {/* Panel superadmin */}
              <Route
                path="/admin"
                element={
                  <ProtectedRoute soloSuperadmin>
                    <AdminPanel />
                  </ProtectedRoute>
                }
              />
            </Route>

            {/* Catch-all: a `/`, que es donde vive la portada, dentro de la
                guardia y del Layout. Decidir aquí, fuera de la guardia, sin
                sesión mandaba al login recordando una pantalla que no se
                había pedido. */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
        </FalloPantalla>
        </FeaturesProvider>
      </AuthProvider>
    </NotificationProvider>
  );
}
