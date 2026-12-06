# Control de acceso por permisos de la BD, no por nombres de rol

Punto 7 de la auditoría de arquitectura. Plan para el agente `programador`:
todo lo necesario está aquí; no hace falta volver a investigar. Las líneas
son las del commit `0c73565` (pueden moverse unas pocas).

## Objetivo

Que **quién puede hacer qué** salga de la BD (`roles`, `permissions`,
`role_permissions`, `user_roles`) y no de listas de nombres de rol escritas en
el código. El código pregunta por permisos (`requirePermission`,
`hasPermission`, `ocultarSinPermiso`); la única excepción es el
**superadmin**, que se sigue saltando todo por código (`isSuperAdmin`).
**Nadie gana ni pierde acceso** (ver la única excepción, el «superadmin
puro», en Preguntas abiertas). Al terminar, el superadmin ve en `/admin` →
«Roles y permisos» qué permisos tiene cada rol (solo lectura).

## Decisiones

- **Los 5 permisos viejos se CONSERVAN con su nombre** (`manage_vehicles`,
  `manage_users`, `manage_trabajos`, `view_all_trabajos`,
  `manage_incidencias`). Renombrarlos rompería la regla de §5 del mapa
  («migración aditiva»): la v55 corre antes de cambiar el contenedor y el
  backend viejo, y las PWA sin actualizar, preguntan por esos nombres. Los
  nuevos van en español.
- **Fuente del reparto nuevo: los nombres de rol que hoy usa el código**, y
  solo para esos roles. Un rol creado desde la app sigue sin permisos (no gana
  nada). El reparto vive en una constante `REPARTO_V55` exportada por
  `migrations.js` para que la use el test.
- **El «rol de campo» pasa a ser el permiso `trabajo_de_campo`** (tecnico,
  enfermero, medico, tes_conductor). Así un rol creado desde la app puede
  llegar a servir para salir con la ambulancia sin tocar código. Trampa
  resuelta: ese permiso **no cuenta como «mando»** (`PERMISOS_SIN_MANDO`), o el
  gestor dejaría de poder repartir `tecnico` (hoy «por debajo» = sin
  permisos).
- **«Mando» = superadmin o algún permiso fuera de `PERMISOS_SIN_MANDO`.**
  Sustituye a la lista `ROLES_DE_MANDO` (back y front) en `isOperacional`,
  en `motivoGestor` y en `listRoles`. Hoy administrador y gestor tienen
  permisos de gestión, así que da lo mismo que la lista.
- **Sin caché de permisos**: se queda la consulta por petición
  (`auth.middleware` ya hace 2 consultas pequeñas e indexadas; la plantilla
  son decenas de usuarios). A cambio, quitar un permiso o un rol surte efecto
  en la petición siguiente, también para la impersonación. Una caché en
  memoria obligaría a invalidar entre contenedores (en el deploy conviven
  dos) para ganar ~1 ms.
- **Consulta de permisos en un solo sitio**: `services/permisos.service.js`
  (`permisosDeUsuario`), que usan `auth.middleware`, `auth.controller` y
  `admin.controller.impersonar` (hoy hay 3 copias del mismo SQL). El SQL se
  copia **literal** del de `auth.middleware.js:63-69` (el test
  `autorizacion-rutas` lo reconoce por `FROM role_permissions rp`).
- **Destinatarios de push y «quién es Administración» en SQL** (datos, no
  acceso) también por permiso, con un fragmento compartido
  `sqlTienePermiso(columnaUserId, permiso)` que incluye al superadmin por
  nombre. Así el que puede leer los chats de Administración es el mismo que
  queda fuera de una difusión, y quien ve las alertas es quien recibe su push.
- **Datos de OTROS usuarios en el frontend** (`UserList`: «recibe avisos»,
  «a su nivel»; chat: destinatarios de la difusión): el frontend no conoce los
  permisos de los demás, así que `GET /users` devuelve tres booleanos
  calculados en SQL (`recibe_avisos`, `de_mando`, `administracion_chat`) y
  `GET /users/roles` uno por rol (`de_mando`). Se acaban las listas de roles
  en el frontend.
- **La portada de administración** (admin y superadmin entran por
  `/trabajos`; el gestor no) se vuelve el permiso `inicio_en_trabajos`. Es una
  preferencia, no un acceso, pero con nombre de rol en el código y la ruta por
  permiso podía volver el bucle de §3.2; así los dos salen de la BD.
- **Botón de borrar trabajos (frontend) sigue siendo solo de administrador**
  (`borrar_registros`) aunque el backend deja borrar al gestor
  (`manage_trabajos`). Es la asimetría de hoy; no se corrige aquí (cambiaría
  lo que ve el gestor).
- **Salvaguarda del último superadmin**: `PUT /users/:id` (quitar el rol o
  desactivar) y `DELETE /users/:id` devuelven 409 si dejan la app sin ningún
  superadmin activo.
- **La UI para editar permisos no entra**: solo la vista de lectura en
  `/admin`. Cambiar el reparto, por ahora, es una migración o SQL a mano.

## Catálogo de permisos y reparto (v55)

`S` = lo tiene por código (bypass) y además la fila en `role_permissions`.
Campo = tecnico, enfermero, medico, tes_conductor. Sin rol / rol creado desde
la app: ninguno.

| Permiso | Qué abre | Superadmin | Administrador | Gestor | Campo |
|---|---|---|---|---|---|
| `manage_vehicles` (v4) | Alta/edición de vehículos, ficha, historial, tarjeta de transporte, subir fotos a cualquier vehículo, ver flota | S | sí | sí | — |
| `manage_users` (v4) | Usuarios: listar, ver, alta, edición, `GET /users/roles` | S | sí | sí | — |
| `manage_trabajos` (v4) | Trabajos y asignaciones: alta/edición/borrado, alarmas, volver a programado, recibir los push de gestión | S | sí | sí | — |
| `view_all_trabajos` (v4) | Ver todos los trabajos (sin cambio) | S | sí | sí | — |
| `manage_incidencias` (v4) | Incidencias y revisiones de vehículos (listar, abrir, cambiar, crear revisión), columna de incidencias del listado | S | sí | sí | — |
| `administrar_usuarios` | Crear roles, resetear contraseñas, activar/desactivar, borrar usuarios, ver borrados, repartir y tocar cualquier rol salvo superadmin (sin esto, `manage_users` es «solo por debajo») | S | sí | — | — |
| `borrar_registros` | Borrar vehículos y revisiones; botón de borrar trabajos en la lista | S | sí | — | — |
| `ver_alertas` | `/alertas`, `GET /vehicles/alertas`, aviso de caducidades y push de mantenimiento | S | sí | — | — |
| `ver_informes` | `/informes` | S | sí | — | — |
| `ver_facturas` | `/facturas` (oculta), facturas en la ficha, flag `menu_facturas` | S | sí | — | — |
| `gestionar_almacen` | `/almacen` (oculto), flag `menu_almacen` | S | sí | — | — |
| `ver_mapa_flota` | `/flota` y recorrido (además del flag `menu_flota`) | S | sí | — | — |
| `inicio_en_trabajos` | La portada es «Trabajos» (preferencia, solo frontend) | S | sí | — | — |
| `ver_panel_gestion` | Menú de gestión, `/dashboard`, `/trabajos` (solo frontend) | S | sí | sí | — |
| `reponer_material` | `/reposicion` (oculta) | S | sí | sí | — |
| `chat_administracion` | Ser «Administración» en el chat: ver todos, abrir chat con un empleado, difundir; queda fuera de las difusiones y recibe los push del chat individual | S | sí | sí | — |
| `revisar_fin_evento` | Ver la marca «A revisar» del fin del evento | S | sí | sí | — |
| `trabajo_de_campo` | Personal que sale con la ambulancia: subir fotos al vehículo que lleva; con él y sin mando, la vista recortada | — (no se le da) | — | — | sí |

`REPARTO_V55` (en `backend/src/config/migrations.js`, exportado):

```js
const REPARTO_V55 = {
  administrar_usuarios: ['administrador'],
  borrar_registros:     ['administrador'],
  ver_alertas:          ['administrador'],
  ver_informes:         ['administrador'],
  ver_facturas:         ['administrador'],
  gestionar_almacen:    ['administrador'],
  ver_mapa_flota:       ['administrador'],
  inicio_en_trabajos:   ['administrador'],
  ver_panel_gestion:    ['administrador', 'gestor'],
  reponer_material:     ['administrador', 'gestor'],
  chat_administracion:  ['administrador', 'gestor'],
  revisar_fin_evento:   ['administrador', 'gestor'],
  trabajo_de_campo:     ['tecnico', 'enfermero', 'medico', 'tes_conductor'],
};
```

Descripciones (columna `descripcion`, se ven en `/admin`): una frase por
permiso, la de la columna «Qué abre» de la tabla de arriba.

## Antes / después por rol × capacidad

Hoy = lo que decide el código del commit `0c73565`. Después = lo que dan los
permisos de la v55. Deben coincidir en todas las filas salvo la marcada.

| Capacidad | SA+admin | SA puro | Admin | Gestor | Campo | Sin rol / rol nuevo |
|---|---|---|---|---|---|---|
| Vehículos: alta/edición, historial, tarjeta, incidencias, revisiones | sí / sí | **NO / sí** | sí / sí | sí / sí | no / no | no / no |
| Borrar vehículo / revisión | sí / sí | **NO / sí** | sí / sí | no / no | no / no | no / no |
| Trabajos: alta/edición/borrado (API) | sí / sí | **NO / sí** | sí / sí | sí / sí | no / no | no / no |
| Asignaciones gestión, alarmas, volver a programado | sí / sí | sí / sí | sí / sí | sí / sí | no / no | no / no |
| Usuarios: listar/ver/alta/edición | sí / sí | sí / sí | sí / sí | sí, por debajo / igual | no / no | no / no |
| Usuarios: crear rol, reset, borrar, activar | sí / sí | sí / sí | sí / sí | no / no | no / no | no / no |
| Ver usuarios borrados (`?deleted=true`) | sí / sí | **NO / sí** | sí / sí | no / no | no / no | no / no |
| Alertas, informes, facturas, almacén, mapa de flota | sí / sí | sí / sí | sí / sí | no / no | no / no | no / no |
| Reposición, chat de Administración, «A revisar» | sí / sí | sí / sí | sí / sí | sí / sí | no / no | no / no |
| Panel `/admin`, flags, backups, «Ver como» | sí / sí | sí / sí | no / no | no / no | no / no | no / no |
| Subir fotos al vehículo que lleva (sin `manage_vehicles`) | — | — | — | — | sí / sí | no / no |
| Vista recortada (`isOperacional`) | no / no | no / no | no / no | no / no | sí / sí | no / no |

«SA puro» = superadmin sin el rol administrador. Hoy `requireAdminOrGestor`,
`requireAdmin` y `isAdmin` no le dejan pasar; con el bypass por código pasa.
Es la consecuencia directa de «el superadmin se salta todo por código»; en
PRO no debería haber ninguno: se
comprueba con la consulta 2 de «Antes de subir».

## Inventario de comprobaciones por nombre de rol

Acceso = decide si alguien entra o ve algo. Datos = decide un destinatario o
cómo se clasifica a otro usuario.

### Backend

| Fichero:línea | Hoy (roles) | Tipo | Pasa a |
|---|---|---|---|
| `middleware/roles.middleware.js:13-15` `hasRole` | — | helper | Se queda interno (no se exporta); solo lo usa `isSuperAdmin` |
| `roles.middleware.js:28-35` `requireRole` | — | acceso | **Se borra** |
| `roles.middleware.js:75-96` `ocultarSalvoRoles` | — | acceso | **Se sustituye** por `ocultarSinPermiso(perm)` (mismo 404 y misma auditoría; `motivo: oculta sin permiso: <perm>`) |
| `roles.middleware.js:100` `requireSuperAdmin` | superadmin | acceso | Se queda por rol (excepción). Reescribir sin `requireRole`: `isSuperAdmin(req.user) ? next() : forbidden(res, 'Acceso denegado. Requiere rol: superadmin')` (mismo texto) |
| `roles.middleware.js:101-102` `requireAdmin`, `requireAdminOrGestor` | admin / admin+gestor (¡sin superadmin!) | acceso | **Se borran** |
| `roles.middleware.js:104-109` `requireAnyRole` | cualquiera con rol | acceso | **Se borra** (no lo usa ninguna ruta) |
| `roles.middleware.js:114-115` `isAdmin`, `isGestor` | — | — | **Se borran** |
| `roles.middleware.js:128-130` `tieneRolDeCampo` | tecnico/enfermero/medico/tes_conductor | datos | `(user?.permissions \|\| []).includes(PERMISSIONS.TRABAJO_DE_CAMPO)` — **sin** `hasPermission` (no dar bypass al superadmin) |
| `roles.middleware.js:148-149` `isOperacional` | campo y no super/admin/gestor | datos | `tieneRolDeCampo(u) && !tieneMando(u)`; `tieneMando(u) = isSuperAdmin(u) \|\| permisos.some(p => !PERMISOS_SIN_MANDO.includes(p))` (exportar `tieneMando`) |
| `routes/vehicles.routes.js:34` tarjeta-transporte | admin+gestor | acceso | `requirePermission(MANAGE_VEHICLES)` |
| `vehicles.routes.js:41` alertas | admin+super | acceso | `requirePermission(VER_ALERTAS)` |
| `vehicles.routes.js:62` historial | admin+gestor | acceso | `MANAGE_VEHICLES` |
| `vehicles.routes.js:70,93` POST/PUT vehículo | admin+gestor | acceso | `MANAGE_VEHICLES` |
| `vehicles.routes.js:117` DELETE vehículo | admin | acceso | `BORRAR_REGISTROS` |
| `vehicles.routes.js:147,155,169` incidencias GET/POST/PATCH | admin+gestor | acceso | `MANAGE_INCIDENCIAS` |
| `vehicles.routes.js:202,210,234` revisiones GET/POST/PUT | admin+gestor | acceso | `MANAGE_INCIDENCIAS` |
| `vehicles.routes.js:256` DELETE revisión | admin | acceso | `BORRAR_REGISTROS` |
| `routes/trabajos.routes.js:118,140,159` POST/PUT/DELETE | admin+gestor | acceso | `requirePermission(MANAGE_TRABAJOS)` |
| `routes/users.routes.js:21` `soloAdmin` (POST roles l.33, reset l.94, DELETE l.106) | admin+super | acceso | `requirePermission(ADMINISTRAR_USUARIOS)` |
| `users.routes.js:22` `adminOGestor` (l.29,45,51,60,80) | admin+super+gestor | acceso | `requirePermission(MANAGE_USERS)` |
| `routes/informes.routes.js:22` | admin+super | acceso | `requirePermission(VER_INFORMES)` |
| `routes/flota.routes.js:36` | admin+super | acceso | `requirePermission(VER_MAPA_FLOTA)`; `requireFeature('menu_flota')` (l.37) **no se toca** |
| `routes/facturas.routes.js:27` | admin+super, 404 | acceso | `ocultarSinPermiso(VER_FACTURAS)` |
| `routes/almacen.routes.js:23` | admin+super, 404 | acceso | `ocultarSinPermiso(GESTIONAR_ALMACEN)` |
| `routes/reposicion.routes.js:21` | admin+super+gestor, 404 | acceso | `ocultarSinPermiso(REPONER_MATERIAL)` |
| `routes/chat.routes.js:39,49` | `ROLES_ADMINISTRACION_CHAT` | acceso | `requirePermission(CHAT_ADMINISTRACION)` |
| `routes/admin.routes.js:22`, `features.routes.js:12-13` | superadmin | acceso | Sin cambio (excepción) |
| `controllers/users.controller.js:26-48` `motivoRolProhibido` | caller gestor; target/nuevos `administrador` | acceso+datos | Se queda **solo** la parte de superadmin (l.30-37). La de gestor (l.40-47) se borra: la cubre `motivoGestor` (administrador tiene permisos de mando) |
| `users.controller.js:63` `ROLES_DE_MANDO` | — | datos | **Se borra** |
| `users.controller.js:79-80` `esSoloGestor` | gestor y no admin/super | acceso | `!hasPermission(u, ADMINISTRAR_USUARIOS)` (a ese controlador solo llega quien tiene `manage_users`) |
| `users.controller.js:83-93` `rolesConPermisos` | — | datos | Renombrar `rolesDeMando(nombres)`: roles de esa lista que son `superadmin` o tienen algún permiso fuera de `PERMISOS_SIN_MANDO` (SQL abajo) |
| `users.controller.js:103-126` `motivoGestor` | `ROLES_DE_MANDO` + con permisos | datos | `aSuNivel = (await rolesDeMando(targetRoles)).length > 0`; `prohibidos = await rolesDeMando(nuevos)`; mismos mensajes |
| `users.controller.js:169` `showDeleted` | admin | acceso | `hasPermission(req.user, ADMINISTRAR_USUARIOS)` |
| `users.controller.js:363` `puedeCamposSensibles` | admin+super | acceso | `hasPermission(caller, ADMINISTRAR_USUARIOS)` |
| `users.controller.js:468, 536` target superadmin | superadmin | datos (superadmin) | Sin cambio |
| `users.controller.js:580-588` `listRoles` | `ROLES_DE_MANDO` + `con_permisos` | datos | Columna `de_mando` (fragmento SQL de rol); al «solo gestor» se le filtran los `de_mando`; **se devuelve** `de_mando` (boolean) en cada rol |
| `users.controller.js` `listUsers` (SELECT l.~195) | — | datos | Añadir 3 columnas calculadas: `recibe_avisos`, `de_mando`, `administracion_chat` (abajo) |
| `controllers/features.controller.js:46-47` `FLAGS_OCULTOS` | admin+super | acceso | `FLAG_PERMISO = { menu_facturas: VER_FACTURAS, menu_almacen: GESTIONAR_ALMACEN }`; se quita del listado cada flag cuyo permiso no tenga (`hasPermission`) |
| `controllers/admin.controller.js:185` impersonar a superadmin | superadmin | datos | Sin cambio. L.189-196 (permisos) → `permisosDeUsuario(target.id)` |
| `controllers/auth.controller.js:26-40` `getUserPermissions` | — | — | Cuerpo → `return await permisosDeUsuario(userId)` dentro del mismo `try/catch` (si la tabla no existe, `[]`) |
| `middleware/auth.middleware.js:63-70` | — | — | `const permisos = await permisosDeUsuario(user.id)` |
| `middleware/auth.middleware.js:86` `r.nombre = 'superadmin'` | superadmin | — | Sin cambio (excepción) |
| `middleware/features.middleware.js:49` | superadmin | — | **Sin cambio** (excepción; además lo toca otra sesión) |
| `middleware/ownership.middleware.js:59` | campo | datos | Sin cambio de código: `tieneRolDeCampo` ya mira el permiso |
| `services/vehiculos.service.js:43-45` `veIncidencias` | admin+gestor+super | acceso | `hasPermission(user, MANAGE_INCIDENCIAS)` (lo mismo que exige `GET /:id/incidencias`) |
| `services/revisionFinEvento.service.js:62-63` | admin+gestor+super | acceso | `esDeRevision = (u) => hasPermission(u, REVISAR_FIN_EVENTO)`; borrar `ROLES_REVISION_FIN_EVENTO` (y del `module.exports` l.120) y el import de `hasRole`/`ROLES` |
| `services/chat.service.js:44-45` `esAdministracion` | `ROLES_ADMINISTRACION_CHAT` | acceso | `hasPermission(user, CHAT_ADMINISTRACION)` |
| `chat.service.js:183-188` (el empleado no es Administración) | roles | datos | `SELECT 1 FROM users u WHERE u.id = ? AND ${sqlTienePermiso('u.id', CHAT_ADMINISTRACION)} LIMIT 1`, params `[empleadoId]` |
| `chat.service.js:575-577` `SQL_NO_ADMIN` | roles | datos | `NOT ${sqlTienePermiso('u.id', CHAT_ADMINISTRACION)}`; quitar `...roles` de los params en l.~601 y l.~607 y la `const roles` de l.590 |
| `services/avisosChat.service.js:32-42` `idsAdministracion` | roles | datos | `return permisos.idsConPermiso(CHAT_ADMINISTRACION)` |
| `services/push.service.js:85-100` `suscripcionesDeAdmins` | `manage_trabajos` o admin/super | datos | Quitar `administrador` del `IN`: `AND (p.nombre = ? OR r.nombre = ?)`, params `[MANAGE_TRABAJOS, ROLES.SUPERADMIN, excluir, excluir]` |
| `push.service.js:480-482` `notificarAdministracion` | admin+super | datos | Nueva `notificarConPermiso(permiso, aviso)` (como `notificarRoles` pero con `permisos.idsConPermiso`) → `notificarConPermiso(VER_ALERTAS, aviso)` |
| `push.service.js:472-474` `notificarSuperadmins` | superadmin | datos | Sin cambio (excepción) |
| `config/constants.js:181` `ROLES_ADMINISTRACION_CHAT` | — | — | **Se borra** |
| `config/constants.js:193-199` `PERMISSIONS` | 5 | — | Añadir los 13 nuevos (claves en MAYÚSCULAS: `ADMINISTRAR_USUARIOS: 'administrar_usuarios'`, …) + `PERMISOS_SIN_MANDO: ['trabajo_de_campo']` |
| `config/constants.js:11-19` `ROLES` | — | — | Se queda (etiquetas, seed, migraciones, superadmin) |

Ya iban por permiso y no cambian: `asignaciones.routes.js:30,52,87,116`,
`trabajos.routes.js:179`, `asignaciones.controller.js:102,221,1447,1556`,
`trabajos.controller.js:45,54`, `vehicles.controller.js:685`,
`services/asignaciones.service.js:538`, `vehiculos.service.js:33-36`
(`veFlota`), `ownership.middleware.js:55,78`.

### Frontend

| Fichero:línea | Hoy (roles) | Pasa a |
|---|---|---|
| `context/AuthContext.jsx:113-116` `hasRole`, `isAdmin`, `isGestor` | — | `hasRole` queda interno (no en `value`); **borrar** `isAdmin`, `isGestor` |
| `AuthContext.jsx:120` `isOperacional` | `esOperacional(user?.roles)` | `esOperacional(user)` |
| `AuthContext.jsx:134` `canDeleteAny` | admin+super | **Borrar** (cada sitio usa su permiso) |
| `AuthContext.jsx:139` `canAccessGestion` | admin+super+gestor | **Borrar** |
| `AuthContext.jsx:124-128` `hasPermission` | — | Sin cambio (bypass del superadmin) |
| `components/common/ProtectedRoute.jsx:7-8,27-32` `allowedRoles` | — | Props nuevas `requiredPermission` (string) y `soloSuperadmin` (bool); quitar `allowedRoles`. Mismo `<Navigate to="/" replace />` |
| `App.jsx:87` `/dashboard` | admin+super+gestor | `requiredPermission={PERMISSIONS.VER_PANEL_GESTION}` |
| `App.jsx:106` `/trabajos` | admin+super+gestor | `VER_PANEL_GESTION` |
| `App.jsx:126,135,143` `/vehiculos*` | admin+super+gestor | `MANAGE_VEHICLES` |
| `App.jsx:152` `/usuarios` | admin+super+gestor | `MANAGE_USERS` |
| `App.jsx:161` `/asignaciones` | admin+super+gestor | `MANAGE_TRABAJOS` |
| `App.jsx:201` `/alertas` | admin+super | `VER_ALERTAS` |
| `App.jsx:213` `/informes` | admin+super | `VER_INFORMES` |
| `App.jsx:227` `/facturas` | admin+super | `VER_FACTURAS` |
| `App.jsx:239` `/almacen` | admin+super | `GESTIONAR_ALMACEN` |
| `App.jsx:251` `/reposicion` | admin+gestor+super | `REPONER_MATERIAL` |
| `App.jsx:273` `/flota` | super+admin | `VER_MAPA_FLOTA` (+ el `requiredFeature` que ya tiene) |
| `App.jsx:285` `/admin` | super | `soloSuperadmin` |
| `App.jsx:24` import `ROLES` | — | quitar si deja de usarse |
| `App.jsx:48,60` `PortadaInicio` | `hasRole` | pasa `hasPermission` a `rutaPortada` |
| `utils/portada.js:24-26` | admin+super | `rutaPortada({ hasPermission, isFeatureEnabled, features })`; `/trabajos` si `hasPermission(INICIO_EN_TRABAJOS) && hasPermission(VER_PANEL_GESTION) && isFeatureEnabled('menu_trabajos')` (lo segundo es la guardia de `/trabajos`: sin bucle) |
| `components/Layout/Sidebar.jsx:105` | — | `const { hasPermission, isSuperAdmin, canManageUsers, canManageVehicles, canManageTrabajos } = useAuth()` |
| `Sidebar.jsx:114` `privileged` | `canAccessGestion` | `hasPermission(PERMISSIONS.VER_PANEL_GESTION)` |
| `Sidebar.jsx:116` `veReposicion` | privileged | `hasPermission(REPONER_MATERIAL) && isFeatureEnabled('menu_reposicion')` |
| `Sidebar.jsx:154` flota | super/admin | `isFeatureEnabled('menu_flota') && hasPermission(VER_MAPA_FLOTA)` |
| `Sidebar.jsx:161-164` alertas/informes/facturas/almacén | admin/super | `VER_ALERTAS` / `VER_INFORMES` / `VER_FACTURAS` / `GESTIONAR_ALMACEN` |
| `Sidebar.jsx:167` `/admin` | `isSuperAdmin()` | sin cambio |
| `components/Layout/Navbar.jsx:10` | destructura `isAdmin, isGestor, canManageUsers, canManageVehicles` sin usarlos | dejar `const { user, logout } = useAuth();` (comprobar con grep que no se usan) |
| `components/common/AvisosPush.jsx:146,152-153` | `administra` = admin/super | `administra = hasPermission(VER_ALERTAS)`; `gestiona = administra \|\| hasPermission(MANAGE_TRABAJOS)` |
| `components/common/VehicleExpirationAlerts.jsx:66-67` | admin/super | `isAuthenticated && hasPermission(VER_ALERTAS)` |
| `pages/asignaciones/AsignacionDetalle.jsx:257,264` `puedeVerMapa` | super/admin | `isFeatureEnabled('menu_flota') && hasPermission(VER_MAPA_FLOTA)` |
| `pages/vehicles/VehicleHistory.jsx:1486,1511` `veFacturas` | admin/super | `hasPermission(VER_FACTURAS)` |
| `VehicleHistory.jsx:1593` `puedeVerMapa` | super/admin | como AsignacionDetalle |
| `VehicleHistory.jsx:1724` `puedeBorrar` | admin/super | `hasPermission(BORRAR_REGISTROS)` |
| `pages/vehicles/VehicleList.jsx:214,282,284` | `canAccessGestion`, `canDeleteAny` | `verIncidencias = hasPermission(MANAGE_INCIDENCIAS)`; `canDelete = hasPermission(BORRAR_REGISTROS)` |
| `pages/trabajos/TrabajoList.jsx:20,306` | `canDeleteAny` | `hasPermission(BORRAR_REGISTROS)` |
| `pages/users/UserList.jsx:24-25` `RECIBE_AVISOS` | lista de roles | `const recibeAvisos = (u) => Boolean(Number(u.recibe_avisos))` (viene del backend) |
| `UserList.jsx:44,47` `canResetPassword` | admin/super | `hasPermission(ADMINISTRAR_USUARIOS)` |
| `UserList.jsx:51` `soloGestor` | gestor y no admin/super | `!hasPermission(ADMINISTRAR_USUARIOS)` |
| `UserList.jsx:52` `puedeCrear` | admin/super/gestor | `hasPermission(MANAGE_USERS)` |
| `UserList.jsx:53-55` `puedeEditar` | `ROLES_MANDO` | `!soloGestor \|\| u.id === yo?.id \|\| !Number(u.de_mando)` |
| `UserList.jsx:247` `canDeleteAny` | admin/super | `hasPermission(ADMINISTRAR_USUARIOS)` (es lo que exige `DELETE /users/:id`) |
| `UserList.jsx:74-75` `puedeVerComo` | super / target super | sin cambio (excepción) |
| `pages/users/UserForm.jsx:10,44` `soloGestor` | gestor y no admin/super | `!hasPermission(ADMINISTRAR_USUARIOS)` |
| `UserForm.jsx:47-52` `rolBloqueado(roleName)` | nombres | Recibe el objeto rol de `/users/roles`: `superadmin` → `!isSuperAdmin()`; `soloGestor && r.de_mando` → bloqueado; `soloGestor && esMiFicha` → bloqueado. Ajustar la llamada (l.~211) |
| `UserForm.jsx:98,234` `isAdmin()` (activo) | admin (¡sin superadmin!) | `hasPermission(ADMINISTRAR_USUARIOS)` |
| `pages/Dashboard.jsx:535,540` | `isOperacional` | sin cambio de código (cambia la función) |
| `pages/chat/Chat.jsx:26,38` | `esAdministracion(user.roles)` | `hasPermission(PERMISSIONS.CHAT_ADMINISTRACION)` |
| `pages/trabajos/TrabajoDetail.jsx:7,214,220` | ídem | ídem |
| `utils/chat.js:4,14-16` `esAdministracion` | `ROLES_ADMINISTRACION_CHAT` | **Borrar** |
| `utils/chat.js:70-72` `destinatariosDifusion` | `esAdministracion(u.roles)` | `u.activo && !Number(u.administracion_chat)` |
| `utils/constants.js:31-34` `ROLES_DE_CAMPO`, `ROLES_DE_MANDO` | — | **Borrar**; añadir `PERMISOS_SIN_MANDO = ['trabajo_de_campo']` |
| `utils/constants.js:40-43` `esOperacional(roles)` | roles | `esOperacional(user)`: mismo cuerpo que `isOperacional` del backend (permisos + superadmin por rol) |
| `utils/constants.js:47` `ROLES_ADMINISTRACION_CHAT` | — | **Borrar** |
| `utils/constants.js:56-62` `PERMISSIONS` | 5 | los 13 nuevos, igual que el backend |
| `context/FeaturesContext.jsx:8,45` | `isSuperAdmin` | **Sin cambio** (excepción; lo toca otra sesión) |

`ROL_LABELS`/`labelRol`/`RolBadge` (pintar nombres) y `ROLES.SUPERADMIN` en
`UserList`/`UserForm` se quedan: no son control de acceso o son la excepción.

## Ficheros

| Fichero | Acción | Qué |
|---|---|---|
| `backend/src/services/permisos.service.js` | crear | `permisosDeUsuario`, `sqlTienePermiso`, `sqlDeMando`, `sqlRolDeMando`, `idsConPermiso`, `otrosSuperadminsActivos`, `rolesYPermisos` |
| `backend/src/config/constants.js` | modificar | `PERMISSIONS` +13, `PERMISOS_SIN_MANDO`; fuera `ROLES_ADMINISTRACION_CHAT` |
| `backend/src/config/migrations.js` | modificar | `v55_permisos_bd` al final de `TODAS_LAS_MIGRACIONES` (tras la v54); exportar `REPARTO_V55`, `PERMISOS_V55` |
| `backend/src/middleware/roles.middleware.js` | modificar | API nueva (abajo) |
| `backend/src/middleware/auth.middleware.js` | modificar | `permisosDeUsuario` |
| `backend/src/routes/{vehicles,trabajos,users,informes,flota,facturas,almacen,reposicion,chat}.routes.js` | modificar | según inventario |
| `backend/src/routes/admin.routes.js` | modificar | `GET /roles-permisos` |
| `backend/src/controllers/admin.controller.js` | modificar | `listRolesPermisos`; impersonar con `permisosDeUsuario` |
| `backend/src/controllers/auth.controller.js` | modificar | `getUserPermissions` delega |
| `backend/src/controllers/users.controller.js` | modificar | inventario + salvaguarda + columnas |
| `backend/src/controllers/features.controller.js` | modificar | `FLAG_PERMISO` |
| `backend/src/services/{vehiculos,revisionFinEvento,chat,avisosChat,push}.service.js` | modificar | inventario |
| `backend/src/__tests__/helpers/permisosPorRol.js` | crear | reparto esperado escrito a mano |
| `backend/src/__tests__/integration/autorizacion-rutas.test.js` | modificar | matriz rol × ruta |
| `backend/src/__tests__/unit/sinRolesEnCodigo.test.js` | crear | vigila que no vuelvan los nombres de rol |
| `backend/src/__tests__/unit/services/permisos.service.test.js` | crear | |
| tests unitarios existentes que se rompan | modificar | fixtures con `permissions` |
| `scripts/espejos.test.mjs` | modificar | permisos, `PERMISOS_SIN_MANDO`, `esOperacional` |
| `frontend/src/utils/constants.js` | modificar | inventario |
| `frontend/src/context/AuthContext.jsx` | modificar | inventario |
| `frontend/src/components/common/ProtectedRoute.jsx` | modificar | `requiredPermission`, `soloSuperadmin` |
| `frontend/src/App.jsx` | modificar | rutas |
| `frontend/src/utils/portada.js`, `utils/chat.js` | modificar | inventario |
| `frontend/src/components/Layout/Sidebar.jsx`, `Navbar.jsx` | modificar | inventario (mínimo) |
| `frontend/src/components/common/{AvisosPush,VehicleExpirationAlerts}.jsx` | modificar | inventario |
| `frontend/src/pages/{users/UserList,users/UserForm,vehicles/VehicleList,vehicles/VehicleHistory,asignaciones/AsignacionDetalle,trabajos/TrabajoList,trabajos/TrabajoDetail,chat/Chat}.jsx` | modificar | inventario |
| `frontend/src/components/admin/TabRolesPermisos.jsx` | crear | vista de solo lectura |
| `frontend/src/pages/AdminPanel.jsx` | modificar | pestaña nueva (2 líneas + import) |
| `frontend/src/services/admin.service.js` | modificar | `rolesPermisos()` |
| `frontend/src/__tests__/helpers/permisosPorRol.js` | crear | mismo reparto que el backend, para los mocks |
| `frontend/src/__tests__/component/pages/RutasPorPermiso.test.jsx` | crear | matriz rol × ruta del frontend |
| `frontend/src/__tests__/unit/sinRolesEnCodigo.test.js` | crear | vigila los nombres de rol |
| `frontend/src/__tests__/component/components/TabRolesPermisos.test.jsx` | crear | |
| `frontend/package.json` + `package-lock.json` | modificar | versión menor (10.1.2 → 10.2.0) |
| `docs/MAPA_CODIGO.md` | modificar | §6 (bloque nuevo) + menciones mínimas |

## Código de las piezas nuevas

### `backend/src/services/permisos.service.js`

```js
'use strict';
const { query } = require('../config/database');
const { ROLES, PERMISSIONS, PERMISOS_SIN_MANDO } = require('../config/constants');

const CONOCIDOS = new Set(Object.values(PERMISSIONS));
const comprobado = (p) => { if (!CONOCIDOS.has(p)) throw new Error(`Permiso desconocido: ${p}`); return p; };
const lista = (xs) => xs.map(x => `'${x}'`).join(', ');   // solo constantes del código, nunca entrada

/** Permisos de un usuario. SQL literal de auth.middleware (lo reconoce el test de rutas). */
async function permisosDeUsuario(userId) {
  const [rows] = await query(
    `SELECT DISTINCT p.nombre
       FROM role_permissions rp
       JOIN permissions p ON rp.permission_id = p.id
       JOIN user_roles ur ON rp.role_id = ur.role_id
      WHERE ur.user_id = ?`, [userId]);
  return rows.map(r => r.nombre);
}

/** EXISTS: el usuario de esa columna tiene el permiso (o es superadmin). Sin parámetros. */
function sqlTienePermiso(colUserId, permiso) {
  return `EXISTS (SELECT 1 FROM user_roles ur_p
            JOIN roles r_p ON r_p.id = ur_p.role_id
            LEFT JOIN role_permissions rp_p ON rp_p.role_id = r_p.id
            LEFT JOIN permissions p_p ON p_p.id = rp_p.permission_id
           WHERE ur_p.user_id = ${colUserId}
             AND (r_p.nombre = '${ROLES.SUPERADMIN}' OR p_p.nombre = '${comprobado(permiso)}'))`;
}

/** EXISTS: ese ROL es de mando (superadmin o algún permiso fuera de PERMISOS_SIN_MANDO). */
function sqlRolDeMando(colRoleId, colRoleNombre) {
  return `(${colRoleNombre} = '${ROLES.SUPERADMIN}' OR EXISTS (
            SELECT 1 FROM role_permissions rp_m JOIN permissions p_m ON p_m.id = rp_m.permission_id
             WHERE rp_m.role_id = ${colRoleId} AND p_m.nombre NOT IN (${lista(PERMISOS_SIN_MANDO)})))`;
}

/** EXISTS: el usuario de esa columna tiene algún rol de mando. */
function sqlDeMando(colUserId) {
  return `EXISTS (SELECT 1 FROM user_roles ur_d JOIN roles r_d ON r_d.id = ur_d.role_id
           WHERE ur_d.user_id = ${colUserId} AND ${sqlRolDeMando('r_d.id', 'r_d.nombre')})`;
}

/** Ids de los usuarios activos con ese permiso (superadmin incluido). */
async function idsConPermiso(permiso) {
  const [rows] = await query(
    `SELECT u.id FROM users u
      WHERE u.activo = 1 AND u.deleted_at IS NULL AND ${sqlTienePermiso('u.id', permiso)}`);
  return rows.map(r => r.id);
}

/** Cuántos superadmin activos quedan sin contar a `excluirId`. */
async function otrosSuperadminsActivos(excluirId) {
  const [rows] = await query(
    `SELECT COUNT(DISTINCT u.id) AS n FROM users u
       JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.nombre = ? AND u.activo = 1 AND u.deleted_at IS NULL AND u.id <> ?`,
    [ROLES.SUPERADMIN, excluirId]);
  return Number(rows[0]?.n) || 0;
}

/** Para /admin: { permisos: [{nombre, descripcion}], roles: [{id, nombre, descripcion, usuarios, permisos: []}] } */
async function rolesYPermisos() {
  const [permisos] = await query('SELECT nombre, descripcion FROM permissions ORDER BY nombre');
  const [roles] = await query(
    `SELECT r.id, r.nombre, r.descripcion,
            (SELECT COUNT(*) FROM user_roles ur JOIN users u ON u.id = ur.user_id
              WHERE ur.role_id = r.id AND u.deleted_at IS NULL) AS usuarios
       FROM roles r ORDER BY r.nombre`);
  const [reparto] = await query(
    `SELECT rp.role_id, p.nombre FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id`);
  return {
    permisos,
    roles: roles.map(r => ({ ...r, usuarios: Number(r.usuarios) || 0,
      permisos: reparto.filter(x => x.role_id === r.id).map(x => x.nombre) })),
  };
}

module.exports = { permisosDeUsuario, sqlTienePermiso, sqlRolDeMando, sqlDeMando,
                   idsConPermiso, otrosSuperadminsActivos, rolesYPermisos };
```

### `roles.middleware.js` (API final)

Exporta: `requirePermission` (sin cambio), `ocultarSinPermiso(perm)`,
`requireSuperAdmin`, `hasPermission` (sin cambio), `isSuperAdmin`,
`tieneRolDeCampo`, `tieneMando`, `isOperacional`. Tiene que seguir siendo
**puro** (lo carga `scripts/espejos.test.mjs` sin `npm ci`): solo
`require('../utils/response.utils')` y `require('../config/constants')`; el
`require` de `auditoria.service` sigue dentro de la función. **No** importar
`permisos.service` aquí.

`ocultarSinPermiso(perm)`: copia de `ocultarSalvoRoles` con
`if (req.user && hasPermission(req.user, perm)) return next();` y
`motivo: \`oculta sin permiso: ${perm}\``. El cuerpo del 404 idéntico.

### Migración `v55_permisos_bd`

```js
const PERMISOS_V55 = [
  ['administrar_usuarios', 'Crear roles, resetear contraseñas, activar, desactivar y borrar usuarios; repartir cualquier rol salvo superadmin'],
  ['borrar_registros',     'Borrar vehículos y revisiones; botón de borrar trabajos'],
  ['ver_alertas',          'Alertas de ITV, ITS, tarjeta y mantenimiento (pantalla y avisos)'],
  ['ver_informes',         'Informes para administración'],
  ['ver_facturas',         'Facturas de proveedores y de mantenimiento'],
  ['gestionar_almacen',    'Almacén de material'],
  ['ver_mapa_flota',       'Mapa de flota y recorridos (además del flag menu_flota)'],
  ['inicio_en_trabajos',   'Entrar en la app por la lista de Trabajos'],
  ['ver_panel_gestion',    'Menú de gestión, Dashboard y lista de Trabajos'],
  ['reponer_material',     'Reposición del material gastado'],
  ['chat_administracion',  'Ser Administración en el chat: ver todos, escribir a cualquiera y difundir'],
  ['revisar_fin_evento',   'Ver la marca «A revisar» del fin del evento'],
  ['trabajo_de_campo',     'Personal que sale con la ambulancia (fotos del vehículo que lleva)'],
];

{
  name: 'v55_permisos_bd',
  description: 'Permisos en BD para todo el control de acceso (el código deja de mirar nombres de rol)',
  async run() {
    for (const [nombre, descripcion] of PERMISOS_V55) {
      await query('INSERT IGNORE INTO permissions (nombre, descripcion) VALUES (?, ?)', [nombre, descripcion]);
    }
    // Cada permiso se reparte solo si aún no lo tiene ningún rol: si un día se
    // edita a mano, no se resucita lo revocado (la trampa de v4 y v10).
    for (const [permiso, roles] of Object.entries(REPARTO_V55)) {
      const [ya] = await query(
        `SELECT COUNT(*) AS c FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
          WHERE p.nombre = ?`, [permiso]);
      if (Number(ya[0]?.c) > 0) continue;
      await query(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r JOIN permissions p ON p.nombre = ?
          WHERE r.nombre IN (${roles.map(() => '?').join(',')})`, [permiso, ...roles]);
    }
    // El superadmin pasa por código; la fila es para que /admin lo pinte entero.
    await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                 SELECT r.id, p.id FROM roles r, permissions p
                  WHERE r.nombre = 'superadmin' AND p.nombre <> 'trabajo_de_campo'`);
    // Con la v55 las rutas de gestión piden los permisos de v4 en vez del rol:
    // si administrador o gestor no los tienen, perderían acceso. No se
    // arregla solo (sería dar acceso); se avisa.
    const [faltan] = await query(
      `SELECT r.nombre, COUNT(DISTINCT p.id) AS n FROM roles r
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
              AND p.nombre IN ('manage_vehicles','manage_users','manage_trabajos','view_all_trabajos','manage_incidencias')
        WHERE r.nombre IN ('administrador','gestor') GROUP BY r.id`);
    for (const f of faltan) {
      if (Number(f.n) < 5) logger.warn(`v55: el rol ${f.nombre} no tiene los 5 permisos de gestión de v4 (${f.n}/5): revisar role_permissions`);
    }
  },
},
```

- Va **al final** de `TODAS_LAS_MIGRACIONES` (detrás de la v54). No depende
  de la v54; el runner mira el nombre en `schema_migrations`, no el orden.
  **No tocar** `PENDIENTES_DE_TANDA` ni la v54.
- `module.exports` añade `REPARTO_V55, PERMISOS_V55`.
- Copia opcional en `database/migration_v55.sql`: no hace falta (las últimas
  no la tienen).
- Idempotente: `INSERT IGNORE` + la guarda por permiso; el ledger evita
  además la segunda pasada.

### `GET /admin/roles-permisos`

- `admin.routes.js`: `router.get('/roles-permisos', ctrl.listRolesPermisos);`
  (debajo de `/stats`; el `requireSuperAdmin` de la l.22 ya lo cubre).
- `admin.controller.js`: `async function listRolesPermisos(req, res, next) {
  try { return success(res, await permisos.rolesYPermisos()); } catch (err) { next(err); } }`
  y al `module.exports`.
- En `autorizacion-rutas.test.js`: `'GET /admin/roles-permisos': ['denegada']`
  en `ACCESO` y `'superadmin'` en `NIVEL`.

### `GET /users` y `GET /users/roles`

En el SELECT de `listUsers` (`users.controller.js` l.~195, el que lleva
`GROUP_CONCAT(r.nombre ORDER BY r.nombre …)`), añadir:

```sql
${sqlTienePermiso('u.id', PERMISSIONS.MANAGE_TRABAJOS)}      AS recibe_avisos,
${sqlDeMando('u.id')}                                        AS de_mando,
${sqlTienePermiso('u.id', PERMISSIONS.CHAT_ADMINISTRACION)}  AS administracion_chat
```

(no llevan `?`, así que el orden de `params` no cambia). `recibe_avisos`
es exactamente el criterio de `suscripcionesDeAdmins` tras el cambio.

`listRoles`: `SELECT r.id, r.nombre, r.descripcion, ${sqlRolDeMando('r.id', 'r.nombre')} AS de_mando FROM roles r ORDER BY r.nombre`;
filtro del solo gestor `rows.filter(r => !Number(r.de_mando))`; respuesta
`visibles.map(r => ({ ...r, de_mando: Boolean(Number(r.de_mando)) }))`.

`rolesDeMando(nombres)`:
`SELECT r.nombre FROM roles r WHERE r.nombre IN (…) AND ${sqlRolDeMando('r.id', 'r.nombre')}`.

### Salvaguarda del último superadmin (`users.controller.js`)

- `updateUser`, justo después del `if (rolProhibido) return forbidden(...)`
  (l.~360):
  ```js
  const pierdeSuper = targetRoles.includes(ROLES.SUPERADMIN) && (
    (newRoles !== undefined && !newRoles.includes(ROLES.SUPERADMIN))
    || (activo !== undefined && !activo && puedeCamposSensibles));
  if (pierdeSuper && await permisos.otrosSuperadminsActivos(targetId) === 0) {
    return error(res, 'No se puede dejar la aplicación sin ningún superadministrador activo', 409);
  }
  ```
  (mover la línea de `puedeCamposSensibles` encima).
- `deleteUser`, tras la comprobación de l.536: si el objetivo es superadmin y
  `otrosSuperadminsActivos(targetId) === 0` → mismo 409.
- La consulta solo se hace cuando el objetivo es superadmin: los tests que no
  tocan superadmins no cambian su cola de `query`.

### Frontend: `ProtectedRoute`

```jsx
export default function ProtectedRoute({ children, requiredPermission, soloSuperadmin, requiredFeature }) {
  const { isAuthenticated, loading, hasPermission, isSuperAdmin, salidaVoluntaria } = useAuth();
  …
  if (soloSuperadmin && !isSuperAdmin()) return <Navigate to="/" replace />;
  if (requiredPermission && !hasPermission(requiredPermission)) return <Navigate to="/" replace />;
  …
}
```

Es el único cambio en ese fichero (lo toca otra sesión): sustituir el bloque
de las l.27-32 y la firma. Si al mergear llega una ruta nueva con
`allowedRoles`, convertirla a `requiredPermission`.

### Frontend: `TabRolesPermisos.jsx` (vista de solo lectura)

`frontend/src/components/admin/TabRolesPermisos.jsx`:

- Carga `adminService.rolesPermisos()` (`api.get('/admin/roles-permisos').then(r => r.data.data)`)
  con `PageLoading` mientras carga y `notify.error('Error al cargar los roles')` si falla
  (como `TabFuncionalidades`, `pages/AdminPanel.jsx:566-581`).
- Aviso arriba, como el de `TabFuncionalidades` (`card bg-warn-50 border-warn-200 py-3 px-4`,
  `text-sm text-warn-700`): «Solo lectura. El superadministrador tiene todos los permisos por
  código, tenga o no la fila. Cambiar el reparto, por ahora, es una migración.»
- Tabla `div.table-container > table.table` (clases de `index.css` l.273-310):
  filas = permisos (nombre en `font-mono text-xs` y debajo la descripción en
  `text-xs text-neutral-400`), columnas = roles (cabecera `labelRol(nombre)` de
  `utils/constants.js` y debajo el nº de usuarios, «3 usuarios»).
  Celda: `Sí` en `badge-green` si el rol lo tiene; `—` en `text-neutral-300` si no.
  En la columna de `superadmin`, todas `Sí` (por código). Sin emoji (diseño v2).
- Un rol sin ningún permiso lleva bajo la cabecera «sin permisos» en
  `text-[10.5px] text-neutral-400`.
- `AdminPanel.jsx`: `import TabRolesPermisos from '../components/admin/TabRolesPermisos.jsx';`,
  `{ key: 'roles', label: 'Roles y permisos' }` al final de `TABS` (l.650-656) y
  `{tab === 'roles' && <TabRolesPermisos />}` junto a los demás (l.748-751).

## Pasos

Cada paso deja tests en verde. Comandos: backend `cd backend && TZ=Europe/Madrid npm test`;
frontend `cd frontend && NODE_OPTIONS=--no-experimental-webstorage npx vitest run --coverage`;
espejos `node --test scripts/espejos.test.mjs` desde la raíz.

- [x] 1. **Matriz de hoy, ANTES de tocar nada (backend).**
   - Crear `backend/src/__tests__/helpers/permisosPorRol.js`:
     ```js
     const V4 = ['manage_vehicles','manage_users','manage_trabajos','view_all_trabajos','manage_incidencias'];
     const SOLO_ADMIN = ['administrar_usuarios','borrar_registros','ver_alertas','ver_informes','ver_facturas',
                         'gestionar_almacen','ver_mapa_flota','inicio_en_trabajos'];
     const GESTION = ['ver_panel_gestion','reponer_material','chat_administracion','revisar_fin_evento'];
     const PERMISOS_POR_ROL = {
       superadmin: [...V4, ...SOLO_ADMIN, ...GESTION],
       administrador: [...V4, ...SOLO_ADMIN, ...GESTION],
       gestor: [...V4, ...GESTION],
       tecnico: ['trabajo_de_campo'], enfermero: ['trabajo_de_campo'],
       medico: ['trabajo_de_campo'], tes_conductor: ['trabajo_de_campo'],
     };
     const permisosDe = (roles) => [...new Set(roles.flatMap(r => PERMISOS_POR_ROL[r] || []))];
     module.exports = { PERMISOS_POR_ROL, permisosDe, V4 };
     ```
     (el código viejo ignora los permisos que no conoce: la matriz pasa antes y después).
   - En `autorizacion-rutas.test.js`, nuevo `describe('matriz rol × ruta: nadie gana ni pierde (v55)')`.
     Perfiles: `sin rol` (`''`), `tecnico`, `enfermero`, `medico`, `tes_conductor`,
     `rol_inventado`, `gestor`, `gestor,tecnico`, `administrador`, `administrador,tecnico`,
     `administrador,superadmin`, `superadmin` (puro). `rolesActuales = perfil`,
     `permisosActuales = permisosDe(perfil.split(','))`, `flotaEncendida = true`.
     Para cada ruta `denegada`/`oculta`/`oculta_gestion` y cada perfil, el
     resultado esperado se calcula con una función `esperado(perfil, ruta)`:
     - `oculta`: entra si el perfil incluye administrador o superadmin; si no, 404 de ruta inexistente.
     - `oculta_gestion`: entra con administrador, gestor o superadmin; si no, 404.
     - `denegada` con `NIVEL` `superadmin`: entra solo si incluye superadmin; si no, 403.
     - `administrador`: entra con administrador o superadmin; si no, 403.
     - `gestion`: entra con administrador, gestor o superadmin; si no, 403.
     - **Excepción HOY del superadmin puro**: lista `HOY_SUPERADMIN_PURO_403` con
       las 15 rutas que hoy le dan 403: `GET /vehicles/tarjeta-transporte/proximas`,
       `GET /vehicles/:id/historial`, `POST /vehicles/`, `PUT /vehicles/:id`,
       `DELETE /vehicles/:id`, `GET /vehicles/:id/incidencias`, `POST /vehicles/:id/incidencias`,
       `PATCH /vehicles/:vehicleId/incidencias/:incId`, `GET /vehicles/:id/revisiones`,
       `POST /vehicles/:id/revisiones`, `PUT /vehicles/:vehicleId/revisiones/:revId`,
       `DELETE /vehicles/:vehicleId/revisiones/:revId`, `POST /trabajos/`, `PUT /trabajos/:id`,
       `DELETE /trabajos/:id`. (Comprobar el número contra el código y corregir la lista si sale otra cosa.)
     «Entra» = ni 401/403 ni mensaje `^Ruta no encontrada` (como el `entra` de l.370).
   Hecho cuando: la matriz pasa con el código **sin cambiar**. Commit aparte
   («test: matriz rol × ruta de hoy»), para que quede la foto de antes.

- [x] 2. **Matriz del frontend ANTES de tocar nada.**
   - `frontend/src/__tests__/helpers/permisosPorRol.js`: la misma tabla en ESM
     (`export const PERMISOS_POR_ROL`, `export const permisosDe`).
   - `frontend/src/__tests__/component/pages/RutasPorPermiso.test.jsx`: copia el
     arnés de `Portada.test.jsx` (mock de `AuthContext` y `FeaturesContext`,
     App real) con TODOS los flags encendidos. El mock de `useAuth` devuelve a
     la vez `hasRole`, `isSuperAdmin` y `hasPermission` (bypass superadmin +
     `permisosDe(roles)`), para que valga antes y después. Para cada perfil del
     paso 1 y cada ruta protegida (`/dashboard`, `/trabajos`, `/vehiculos`,
     `/vehiculos/1`, `/vehiculos/1/historial`, `/usuarios`, `/asignaciones`,
     `/alertas`, `/informes`, `/facturas`, `/almacen`, `/reposicion`, `/flota`,
     `/admin`): ¿se queda en la ruta o rebota? Esperado = los `allowedRoles` de
     hoy (`App.jsx` l.87-285; el superadmin puro entra en todas).
   - Añadir a `Sidebar.test.jsx` un `describe` por perfil con las entradas
     visibles esperadas (flags encendidos). Mock con las tres funciones.
   Hecho cuando: pasan con el código sin cambiar.

- [x] 3. **Constantes y espejos.** `backend/src/config/constants.js` y
   `frontend/src/utils/constants.js`: `PERMISSIONS` +13, `PERMISOS_SIN_MANDO`.
   Aún **no** borrar `ROLES_ADMINISTRACION_CHAT` ni `ROLES_DE_*`.
   En `scripts/espejos.test.mjs` añadir
   `test('PERMISOS_SIN_MANDO', …deepEqual…)`.
   Hecho cuando: espejos y los dos test suites en verde.

- [x] 4. **Migración v55.** `migrations.js` (código de arriba) + exportar
   `REPARTO_V55`/`PERMISOS_V55`. En `migrations.test.js`:
   - añadir `'v55_permisos_bd'` al final de las 18 listas `aplicadas` que acaban en `'v53_chat'`;
   - `mockDb`: la rama `COUNT(*) AS c FROM role_permissions` ya existe y devuelve
     `permisosSembrados`; para la v55 añadir antes una rama
     `if (sql.includes('JOIN permissions p ON p.id = rp.permission_id') && sql.includes('COUNT(*) AS c'))`
     que devuelva `[[{ c: repartidos.includes(params[0]) ? 1 : 0 }]]` (nueva opción `repartidos = []`);
   - tests: «v55 crea los 13 permisos y reparte cada uno a sus roles»
     (comprobar un INSERT por permiso con los roles de `REPARTO_V55`), «v55 no
     reparte un permiso que ya tiene algún rol» (`repartidos: ['ver_informes']`
     → ningún INSERT con `'ver_informes'` en params), «v55 da todo al
     superadmin menos trabajo_de_campo», «v55 avisa si administrador o gestor
     no tienen los 5 de v4»;
   - test de coherencia: `REPARTO_V55` invertido por rol (+ `V4` para
     administrador y gestor) es igual a `PERMISOS_POR_ROL` del helper (salvo
     superadmin, que se compara aparte con todos menos `trabajo_de_campo`).
   Hecho cuando: backend en verde; `/local` arranca y en la BD local
   `SELECT r.nombre, GROUP_CONCAT(p.nombre) … GROUP BY r.id` da la tabla del catálogo.

- [x] 5. **`permisos.service.js` + auth.** Crear el servicio; `auth.middleware`,
   `auth.controller.getUserPermissions` y `admin.controller.impersonar` lo usan.
   Test `unit/services/permisos.service.test.js`: `sqlTienePermiso` lanza con
   un permiso desconocido, incluye `'superadmin'` y el permiso; `sqlDeMando`
   excluye `'trabajo_de_campo'`; `idsConPermiso` filtra activos y no borrados;
   `otrosSuperadminsActivos` pasa `excluirId`; `rolesYPermisos` agrupa bien.
   Hecho cuando: `auth.middleware.test`, `auth.controller.test`,
   `admin.controller.test` y la matriz siguen en verde sin tocarlos (el SQL es el mismo).

- [x] 6. **`roles.middleware.js` y rutas.** API final (arriba). Rutas según el
   inventario. Reescribir `__tests__/unit/middleware/roles.middleware.test.js`:
   fuera `requireRole`/`requireAnyRole`/`ocultarSalvoRoles`; dentro
   `ocultarSinPermiso` (404 idéntico, auditoría con `entityType: 'ruta_oculta'`,
   superadmin pasa, sin usuario → 404), `requireSuperAdmin` (por rol, no por
   permiso: un admin con todos los permisos → 403), `tieneRolDeCampo` (por
   permiso, el superadmin solo NO), `isOperacional` (campo+gestor → false;
   campo+`ver_panel_gestion` → false; campo solo → true; rol inventado con
   `trabajo_de_campo` → true; superadmin+campo → false).
   `espejos.test.mjs` l.91-107: el bucle pasa a combinar conjuntos de
   permisos (`[]`, `['trabajo_de_campo']`, `['trabajo_de_campo','manage_trabajos']`,
   `['trabajo_de_campo','ver_panel_gestion']`, `['manage_users']`) × con/sin
   `superadmin` en roles, comparando `fC.esOperacional({roles, permissions})`
   con `bRol.isOperacional({roles, permissions})`; el test de `ROLES_DE_CAMPO`
   se sustituye por «`tieneRolDeCampo` solo mira `trabajo_de_campo`».
   **Este paso cambia el frontend `esOperacional` a la vez** (espejo) y el
   `AuthContext.isOperacional` que la llama.
   En la matriz del paso 1: **quitar la excepción del superadmin puro**
   (ahora entra en las 15) con un comentario «gana a propósito: el superadmin
   se salta todo por código (decisión 2026-12)». Es el único cambio de
   expectativas permitido.
   Hecho cuando: backend y espejos en verde.

- [x] 7. **Controladores y servicios del backend.** Todo lo de la tabla de backend
   que queda: `users.controller` (incl. salvaguarda y columnas), `features.controller`,
   `vehiculos.service.veIncidencias`, `revisionFinEvento`, `chat.service`,
   `avisosChat.service`, `push.service`. Borrar `ROLES_ADMINISTRACION_CHAT` del
   backend (y su línea en espejos l.82, y en el frontend en el paso 8).
   Tests que hay que ajustar (fallarán por fixtures con solo `roles`): darles
   `permissions: permisosDe([...roles])` del helper. Sitios conocidos:
   `users.controller.test.js` (l.27-583: todos los `user: { roles: [...] }`;
   los casos «gestor modifica/asigna administrador» l.222 y l.235 ahora pasan
   por `motivoGestor`: encolar la respuesta de `rolesDeMando`
   (`[[{ nombre: 'administrador' }]]`) y esperar el mensaje de
   `MSG_POR_DEBAJO`/«No puedes asignar …»; l.492 `it.each` gestor/administrador/superadmin
   igual), `features.controller.test.js`, `push.service.test.js`,
   `chat.service.test.js`, `avisosChat.service.test.js`,
   `ownership.middleware.test.js`, `vehicles.controller.test.js`,
   `asignaciones.controller.test.js` y `trabajos.controller.test.js` (por
   `esDeRevision`). Tests nuevos en `users.controller.test.js`:
   - quitar el rol superadmin al único superadmin → 409, sin `UPDATE`;
   - desactivar al único superadmin → 409; con otro superadmin activo → 200;
   - borrar a un superadmin cuando es el último (caso artificial) → 409;
   - `listRoles` del gestor no trae los `de_mando` y sí `tecnico` (que ahora tiene `trabajo_de_campo`);
   - `listUsers` devuelve `recibe_avisos`, `de_mando`, `administracion_chat`.
   En la matriz, añadir `it('un rol sin permisos no ve nada de gestión')`:
   perfil `rol_inventado` → todas las `denegada` 403, todas las ocultas 404.
   Hecho cuando: backend en verde (incluida la cobertura global ≥ 85/80).

- [x] 8. **Frontend.** Todo lo de la tabla de frontend (AuthContext, ProtectedRoute,
   App, portada, Sidebar, Navbar, AvisosPush, VehicleExpirationAlerts, páginas,
   `utils/chat.js`, borrar `ROLES_ADMINISTRACION_CHAT`/`ROLES_DE_*` de
   `constants.js`). Ajustar los tests que mockean `useAuth` o guardan un
   usuario: `AvisosPush.test.jsx`, `Sidebar.test.jsx`,
   `VehicleExpirationAlerts.test.jsx`, `AuthContext.test.jsx` (los dos),
   `FeaturesContext.test.jsx`, `Login.test.jsx`, `LoginTrasLogout.test.jsx`,
   `Portada.test.jsx` (mock con `hasPermission` del helper; los `CASOS`
   **no cambian**), `TrabajoList.test.jsx`, `AsignacionList.test.jsx`,
   `Chat.test.jsx`, `unit/utils/chat.test.js`, `unit/utils/portada.test.js`, y
   los que guardan sesión con `permissions` (`VehicleList.test.jsx`,
   `TrabajoDetail.test.jsx`, …): añadir los permisos nuevos que correspondan
   al rol con `permisosDe`. Test nuevo en `AuthContext.test.jsx`: impersonando
   (usuario guardado = el impersonado, `roles: ['tecnico']`), `hasPermission`
   da false para `ver_informes` y `isSuperAdmin()` false.
   Hecho cuando: frontend en verde con cobertura; `RutasPorPermiso` y `Portada`
   sin cambiar sus expectativas.

- [x] 9. **Vista `/admin` → Roles y permisos.** Endpoint + servicio + componente
   (arriba). Tests: en `admin.controller.test.js`, `listRolesPermisos`
   devuelve lo de `rolesYPermisos`; `TabRolesPermisos.test.jsx`: pinta una
   fila por permiso, «Sí» donde toca, todas «Sí» en superadmin, «sin permisos»
   en un rol vacío, y el error con `notify.error`.
   Hecho cuando: en local, con `admin` (superadmin) se ve la tabla; con
   `gestor` `/admin` rebota y `GET /api/v1/admin/roles-permisos` da 403.

- [x] 10. **Vigilancia de regresiones.**
    - `backend/src/__tests__/unit/sinRolesEnCodigo.test.js`: recorre
      `backend/src/**/*.js` salvo `__tests__/`, `config/constants.js` y
      `config/migrations.js`, y falla si encuentra
      `/ROLES\.(ADMINISTRADOR|GESTOR|TECNICO|ENFERMERO|MEDICO|TES_CONDUCTOR)\b/`
      o `/['"](administrador|gestor|tecnico|enfermero|medico|tes_conductor)['"]/`.
      Mensaje: «comprueba un permiso, no un nombre de rol (§6.4 del mapa)».
    - `frontend/src/__tests__/unit/sinRolesEnCodigo.test.js` igual sobre
      `frontend/src/**/*.{js,jsx}` salvo `__tests__/` y `utils/constants.js`
      (`ROL_LABELS`). Si `utils/pdfInformeTecnico.js` salta por `'tecnico'`
      (es un nombre de fichero, l.27-30), excluir ese fichero con comentario.
    Hecho cuando: los dos pasan; meter a propósito un `ROLES.GESTOR` en un
    controlador hace fallar el backend (y se quita).

- [~] 11. **Mapa, versión y comprobación final.**
    - `docs/MAPA_CODIGO.md`:
      - §6 (l.~2224-2281): sustituir el primer párrafo («Roles: … Permisos en
        BD …») y el de «Un rol se puede crear desde la app» por un resumen de
        cinco líneas que remita a §6.4; quitar «Administración en el chat»
        (pasa a §6.4).
      - Nuevo **§6.4 «Permisos en BD (v55, 2026-12)»** después de §6.3: el
        catálogo con su reparto, la regla (acceso por permiso, superadmin por
        código, `trabajo_de_campo` no es mando), qué decide cada permiso
        (tabla de este plan, columna «Qué abre»), la vista de `/admin`, sin
        caché y por qué, la salvaguarda del último superadmin, cómo dar un
        permiso a un rol nuevo (SQL/migración; sin UI), y las trampas de abajo.
        **Todo el cambio del mapa va en este bloque** para facilitar el merge
        con la sesión que reorganiza el mapa.
      - Menciones mínimas (una frase cada una, apuntando a §6.4): §2.2 filas
        `/almacen`, `/reposicion`, `/informes`, `/facturas`, `/flota` y `/chat`
        (`ocultarSalvoRoles`/«por rol» → `ocultarSinPermiso(<perm>)`/`requirePermission(<perm>)`),
        y la fila `/admin` (`GET /roles-permisos`); §2.3 fila `roles.middleware.js`
        y fila nueva `services/permisos.service.js` en §2.4; §3.2 columna
        «Roles» → permiso; §5 «Última migración: v55_permisos_bd»; §8 fila
        nueva «Quién puede hacer algo (un permiso)».
    - `cd frontend && npm version minor --no-git-tag-version` (10.1.2 → 10.2.0);
      `package.json` y `package-lock.json` al commit.
    - Correr los tres comandos de test y `/verifica`.
    Hecho cuando: todo en verde y `/verifica` dice «Listo para subir».


> Estado: pasos 1-10 hechos y 11 hecho salvo `/verifica` (lo corre quien revisa). Ver informe del programador.

## Modelo de datos / migraciones

- Sin tablas ni columnas nuevas. `v55_permisos_bd`: 13 filas en
  `permissions` y su reparto en `role_permissions` (tabla del catálogo).
- No toca `PENDIENTES_DE_TANDA` ni la v54 (que sigue sin aplicarse).
- Aditiva: el código anterior ignora los permisos nuevos, así que el deploy y
  la vuelta atrás son normales.

## Trampas

- **El superadmin no pasa por `requireRole`**: `requireAdminOrGestor` y
  `requireAdmin` NO lo incluían. El bypass nuevo le abre 15 rutas al
  superadmin sin rol administrador (Preguntas abiertas). No «arreglarlo» para
  que siga denegado: contradice la decisión del superadmin por código.
- **`trabajo_de_campo` nunca con `hasPermission`**: le daría «de campo» al
  superadmin. `tieneRolDeCampo` mira `user.permissions` a pelo.
- **«Por debajo» del gestor**: un rol con solo `trabajo_de_campo` sigue
  siendo repartible por el gestor. Si alguien escribe `rolesDeMando` sin
  excluir `PERMISOS_SIN_MANDO`, el gestor deja de poder dar `tecnico`. Lo
  cubre el test de `listRoles` del paso 7.
- **`roles.middleware.js` tiene que seguir siendo puro**: lo carga
  `scripts/espejos.test.mjs` sin `npm ci`. Nada de `permisos.service` ni de
  `config/database` arriba del fichero.
- **El SQL de `permisosDeUsuario` es literal** al de `auth.middleware`: el
  mock de `autorizacion-rutas.test.js` l.226/243 lo reconoce por
  `FROM role_permissions rp`, y los tests de auth encolan por orden.
- **Los fragmentos SQL interpolan constantes, nunca entrada**: por eso
  `sqlTienePermiso` valida el permiso contra `PERMISSIONS` y lanza si no lo
  conoce.
- **Orden del deploy**: el frontend nuevo pregunta por permisos que solo
  existen tras la v55. Si el frontend llegara antes que la migración, un
  administrador vería un rato el menú del técnico (se corrige solo al
  recargar, `AuthContext` revalida con `/auth/me`). Subir backend primero o
  a la vez; no frontend solo.
- **Las PWA sin actualizar** siguen funcionando: los 5 permisos viejos
  conservan su nombre y `roles` sigue viajando en `/auth/me`.
- **Impersonación**: los permisos son los del impersonado porque
  `auth.middleware` los lee de BD con el `sub` del token, `impersonar`
  devuelve los del objetivo y `AuthContext` revalida con `/auth/me`. El
  superadmin impersonando a un admin no es superadmin (no ve `/admin`). No hay
  que tocar nada; el test del paso 8 lo fija.
- **Convivencia con otras sesiones** (`FeaturesContext`, `Sidebar`,
  `ProtectedRoute`, `features.middleware`, `menu_flota`, `MAPA_CODIGO.md`):
  `FeaturesContext.jsx` y `features.middleware.js` **no se tocan**; en
  `Sidebar.jsx` solo las líneas del inventario (sin reordenar ni reformatear);
  en `ProtectedRoute.jsx` solo la firma y el bloque l.27-32; `menu_flota`
  sigue igual (`requireFeature` en `flota.routes.js` l.37 y el flag en
  Sidebar/App). Si la otra sesión ha quitado `menu_flota` antes del merge, la
  condición queda en `hasPermission(VER_MAPA_FLOTA)` a secas. El mapa, en el
  bloque §6.4.
- **Tests que encolan `query` por orden**: añadir una consulta en medio de un
  controlador desplaza la cola. Las consultas nuevas son: `rolesDeMando` (ya
  existía como `rolesConPermisos`, pero ahora también para nombres de mando),
  `otrosSuperadminsActivos` (solo con objetivo superadmin) e `idsConPermiso`
  (push/chat). Revisar `jest-clearmocks-once-queue`: usar `query.mockReset()`.
- **Cobertura global del backend** (85/80): `permisos.service.js` nuevo
  necesita su test o baja el global.
- **`users.controller.js` no puede importar controladores** (test de
  arquitectura): importa `services/permisos.service`.

## Cómo probarlo

Tests: los de cada paso. Comprobación manual en local (`/local`, usuarios del
seed `admin` = administrador+superadmin, `gestor`, `tecnico`, `enfermero`,
`tes`), con los flags de serie más `menu_trabajos`, `menu_mis_trabajos` y
`menu_flota` encendidos desde `/admin`:

1. `admin`: menú completo igual que antes (incluidos Alertas, Informes,
   Facturas, Almacén, Mapa de flota, Superadmin); portada `/trabajos`;
   `/admin` → «Roles y permisos» con la tabla del catálogo.
2. `gestor`: Dashboard, Vehículos, Trabajos, Usuarios, Reposición, Chat como
   Administración; sin Alertas/Informes/Facturas/Almacén/Mapa; `/informes` a
   mano rebota; en Usuarios no ve reset ni borrar; el selector de roles solo
   ofrece tecnico/enfermero/medico/tes_conductor.
3. `tecnico`: solo «Mis trabajos»/«Mis asignaciones»/Chat; `GET /api/v1/facturas`
   → 404; puede subir fotos a la ambulancia de su asignación.
4. Crear desde Usuarios un rol `prueba_rol`, darlo a un usuario: no ve nada
   de gestión (menú de técnico, `/dashboard` rebota).
5. Como `admin`, intentar quitarse el rol superadmin siendo el único → aviso
   «No se puede dejar la aplicación sin ningún superadministrador activo».
6. «Ver como» `gestor` desde `admin`: menú del gestor, `/admin` rebota.

Antes de subir a PRO (solo lectura, la hace quien sube; SSH según
`db-prod-acceso-ssh-hetzner`):

```sql
-- 1. Reparto actual: administrador, gestor y superadmin con los 5 de v4; nadie más con permisos
SELECT r.nombre, GROUP_CONCAT(p.nombre ORDER BY p.nombre) AS permisos
  FROM roles r LEFT JOIN role_permissions rp ON rp.role_id = r.id
  LEFT JOIN permissions p ON p.id = rp.permission_id GROUP BY r.id ORDER BY r.nombre;
-- 2. Superadmin sin administrador (los que GANAN acceso): debe salir vacío
SELECT u.username FROM users u
  JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.nombre = 'superadmin'
 WHERE u.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM user_roles x JOIN roles y ON y.id = x.role_id
                    WHERE x.user_id = u.id AND y.nombre = 'administrador');
```

Si la 1 no da exactamente eso (p. ej. un rol propio con permisos, o
administrador/gestor sin alguno de los 5), parar y preguntar: el «nadie gana
ni pierde» deja de estar garantizado. Tras el deploy: `GET /health` con el
commit, la consulta 1 otra vez (ya con los 13 nuevos) y entrar como admin.

## Preguntas abiertas

- **Superadmin sin rol administrador («SA puro»)**: con «el superadmin se
  salta todo por código» gana 15 rutas de vehículos, incidencias, revisiones y
  trabajos (más ver usuarios borrados y el interruptor «activo» en la ficha)
  que hoy le dan 403. El plan lo acepta como consecuencia de esa decisión; en
  PRO no debería afectar a nadie (consulta 2). Si prefieres que siga
  denegado, habría que quitarle el bypass en esas rutas, lo que contradice la
  decisión: confírmalo antes del paso 6.
- Las demás decisiones de este plan (permisos viejos con su nombre, `trabajo_de_campo`,
  portada como permiso `inicio_en_trabajos`, sin caché) no necesitan
  respuesta salvo que quieras otra cosa.
