# Retirar los feature flags que ya no deciden nada

> **Nota (implementación):** la v55 la cogió la sesión de roles en BD (`v55_permisos_bd`); esta tarea usa la **v56**. Tanda 1 hecha el 2026-12-06 (v10.1.3).

## PARAR: cambia para alguien

**Con este plan no cambia nada visible en PRO para ningún rol** mientras la app
funcione con normalidad (tabla final). Lo que sí hay que saber antes:

1. **No se borran las pantallas `/asignaciones` ni `/mis-asignaciones`.** Con
   sus flags apagados en PRO, hoy **solo las ve el superadmin** (menú y URL),
   porque `isFeatureEnabled` le dice que sí a todo
   (`frontend/src/context/FeaturesContext.jsx:44-47`). El plan las deja **solo
   para superadmin, por rol**: él sigue igual y el resto también. Borrarlas
   (con `MisAsignaciones.jsx`, `AsignacionList.jsx`, su ruta y su entrada de
   menú) **cambiaría para el superadmin**: perdería el listado de las 82
   sueltas finalizadas, su detalle (`?id=`), el filtro «A revisar» y el enlace
   a la suelta desde el mapa y la ficha del vehículo. Si el usuario quiere
   borrarlas, es otra tarea y la decide él.
2. **Los interruptores retirados dejan de existir en `/admin` →
   Funcionalidades.** Es justo lo que se pide, pero conviene decirlo: el
   superadmin ya no podrá volver a abrir el alta suelta ni «Mis asignaciones»
   al resto, ni cerrar el mapa de flota a los administradores, sin un
   despliegue. Solo queda el interruptor del chat.
3. **Modo de fallo (solo si falla `GET /features/active`).** Hoy, si esa
   petición falla, cualquier pantalla con flag rebota a la portada, que
   enseña «No se pudo cargar la configuración». Después, esas pantallas ya no
   llevan flag y se abren; la portada sigue enseñando el aviso como hoy (no
   se toca) y solo `/chat` rebota. No hace falta decidir nada: es estrictamente
   mejor y no se da con la app funcionando.

## Objetivo

Que el código deje de tener dos ramas por flags que llevan meses fijos en PRO
(10 encendidos, 2 apagados), sin que nadie note nada: mismo menú, misma
portada, mismas rutas abiertas y cerradas para superadmin, administrador,
gestor, técnico y combinaciones. Solo queda `menu_chat` como interruptor real.

## Decisiones

| Flag | PRO | Decisión | Por qué |
|---|---|---|---|
| `menu_dashboard` | on | **retirar** → siempre | Solo menú/guardia; ya filtra `allowedRoles` (admin, gestor, super). Apagarlo no sirve para nada operativo |
| `menu_trabajos` | on | **retirar** → siempre | Era la palanca de la migración al trabajo padre (D9), hecha en oct. El backend no lo mira. Apagarlo hoy rompería el flujo entero |
| `menu_mis_trabajos` | on | **retirar** → siempre | Ídem: es la portada del personal de campo |
| `menu_vehiculos`, `menu_usuarios`, `menu_alertas` | on | **retirar** → siempre | Solo menú; el acceso real es por rol/permiso en back y front |
| `menu_informes`, `menu_facturas`, `menu_almacen` | on | **retirar** → siempre | Solo menú; el backend decide por rol (`ocultarSalvoRoles` / `requireRole`). `FLAGS_OCULTOS` solo existía para no enseñar estos dos flags |
| `menu_reposicion` | on | **retirar** → siempre | Solo menú; backend por rol (`ocultarSalvoRoles`) |
| `menu_flota` | on | **retirar** → acceso por rol (super + administrador), igual que hoy | Hoy amplía el acceso a administradores y lleva así desde 2026-09-20. El acceso queda fijo por rol en `flota.routes.js` (`requireRole(SUPERADMIN, ADMINISTRADOR)`, que ya está). Para cerrarlo a admins habría que desplegar; se acepta (punto 2 de PARAR) |
| `menu_asignaciones` | **off** | **retirar** → «solo superadmin» por rol | Es lo que da hoy el flag apagado (super pasa siempre). Se conserva exacto con `isSuperAdmin()` / `allowedRoles={[SUPERADMIN]}` |
| `menu_mis_asignaciones` | **off** | **retirar** → «solo superadmin» por rol | Ídem |
| `menu_chat` | on | **se queda** como interruptor real | Apagado, el backend corta `/chat` (403, `requireFeature` en `backend/src/routes/chat.routes.js:26`) y el menú deja de sondear `GET /chat/no-leidos`. Es la palanca para parar el chat ante un problema sin desplegar |

Otras decisiones:

- **Dos tandas, como la v54.** Tanda 1 (ahora): todo el código deja de leer los
  flags retirados; la migración v56 queda escrita pero en
  `PENDIENTES_DE_TANDA`, y `FLAGS_OCULTOS` se queda. Tanda 2 (días después):
  se activa la v56 y se quita `FLAGS_OCULTOS`. Por qué: la PWA vieja que siga
  abierta en un móvil sigue leyendo `menu_mis_trabajos` etc.; si las filas
  desaparecen con ella en uso, un técnico ve el menú vacío y aterriza en
  `/perfil`. Con las filas en su sitio, frontend viejo y nuevo conviven.
- **`ProtectedRoute.jsx` no se toca.** Sigue aceptando `requiredFeature` (lo usa
  `/chat`). Todo el cambio de rutas va en `App.jsx`. Así no se pisa con la
  sesión de roles, que sí toca `ProtectedRoute`.
- **`utils/enlaceAsignacion.js` no se toca.** Su parámetro `trabajosVisibles`
  deja de venir de un flag y los llamantes pasan `true`. No se cambia el
  valor por defecto: `MapaFlota.jsx:125` llama `tituloAsignacion(a)` sin él y
  hoy pinta «Asignación #N»; cambiar el defecto lo cambiaría.
- **`FeaturesContext` no se toca** (sigue sirviendo `menu_chat` y `errorCarga`).
- **`PortadaInicio` (App.jsx) conserva su espera y su aviso de error** tal cual;
  solo cambia `rutaPortada`, que deja de mirar flags.
- **`features.middleware.js` se queda** (lo usa el chat). Solo se reescribe su
  comentario de cabecera.

## Ficheros

### Tanda 1

| Fichero | Acción | Qué |
|---|---|---|
| `frontend/src/utils/portada.js` | modificar | `rutaPortada({ hasRole })`: administrador o superadmin → `/trabajos`; el resto → `/mis-trabajos`. Fuera `isFeatureEnabled`, `features` y el `/perfil` de reserva. Reescribir el comentario |
| `frontend/src/App.jsx` | modificar | `PortadaInicio` llama `rutaPortada({ hasRole })` (sigue usando `loading`/`errorCarga`/`reload` de `useFeatures`). Quitar `requiredFeature` de todas las rutas salvo `/chat`. `/asignaciones` y `/mis-asignaciones` → `allowedRoles={[ROLES.SUPERADMIN]}`. `/flota` → solo `allowedRoles={[ROLES.SUPERADMIN, ROLES.ADMINISTRADOR]}`. Actualizar los comentarios de `/flota`, `/trabajos/:id`, la portada |
| `frontend/src/components/Layout/Sidebar.jsx` | modificar | Solo las expresiones `show:` y `veReposicion` (detalle en Paso 2). Se queda `useFeatures` solo para `veChat` |
| `frontend/src/components/common/EnlaceAsignacion.jsx` | modificar | Sin `useFeatures`; `trabajosVisibles = true`. Comentario |
| `frontend/src/components/common/AlarmaSinIniciar.jsx` | modificar | Sin `useFeatures`; `rutaAsignacion(a, true)` |
| `frontend/src/pages/asignaciones/AsignacionList.jsx` | modificar | Sin `useFeatures`. Fuera `altaSuelta` y el botón «+ Nueva asignación» (líneas 133-137); el formulario se queda para **editar**. Columna «Trabajo» siempre (quitar los `trabajosVisibles &&` y el `colSpan` condicional → 8) |
| `frontend/src/pages/asignaciones/MisAsignaciones.jsx` | modificar | Sin `useFeatures`; quitar `puedeVerTrabajo` y dejar la rama «sí» del ternario de la línea ~96 |
| `frontend/src/pages/asignaciones/AsignacionDetalle.jsx` | modificar | Sin `useFeatures`. Fuera `puedeVerTrabajo` (línea 794 queda `!desdeTrabajo && (`). `puedeVerMapa = isSuperAdmin() \|\| isAdmin()` |
| `frontend/src/pages/flota/MapaFlota.jsx` | modificar | Sin `useFeatures`; añadir `useAuth` (`isSuperAdmin`). `puedeVerAsignaciones = isSuperAdmin()`. Líneas 467/469: `rutaAsignacion(asig, true)` y `trabajosVisibles` (true). Comentarios de cabecera (línea ~31) y de la 226 |
| `frontend/src/pages/vehicles/VehicleHistory.jsx` | modificar | Sin `useFeatures`. Línea 1593: `puedeVerMapa = isSuperAdmin() \|\| isAdmin()`. Línea 1609: `enlazar={isSuperAdmin()}`. Línea 1726: `enlaceFacturas={isAdmin() \|\| isSuperAdmin()}` (hoy el gestor no recibe `menu_facturas` por `FLAGS_OCULTOS`) |
| `frontend/src/pages/almacen/Almacen.jsx`, `pages/facturas/Facturas.jsx`, `components/chat/Conversacion.jsx` | modificar (solo comentario) | Quitar la mención al flag de menú en Almacén y Facturas; Conversacion se queda (menu_chat sigue) |
| `backend/src/routes/flota.routes.js` | modificar | Quitar `require` de `requireFeature` y `router.use(requireFeature('menu_flota'))`. Reescribir el comentario: super + administrador por rol |
| `backend/src/controllers/flota.controller.js` | modificar (comentario, línea ~12) | Acceso por rol, sin flag |
| `backend/src/middleware/features.middleware.js` | modificar (comentario) | La cabecera habla de flota; pasa a hablar de `menu_chat`, el único usuario |
| `backend/src/routes/almacen.routes.js`, `facturas.routes.js`, `informes.routes.js` | modificar (comentario) | Quitar «el flag solo pone el menú» |
| `backend/src/controllers/asignaciones.controller.js:277`, `backend/src/routes/asignaciones.routes.js:60` | modificar (comentario) | Ya no hay `menu_trabajos`: el alta suelta no la ofrece ninguna pantalla; exigir `trabajo_id` sigue siendo una decisión aparte (no se hace aquí) |
| `backend/src/config/migrations.js` | modificar | Añadir `v56_retirar_flags_decididos` al final de `TODAS_LAS_MIGRACIONES` y a `PENDIENTES_DE_TANDA`. Actualizar el comentario de `PENDIENTES_DE_TANDA` |
| `database/migration_v56.sql` | crear | Copia legible del `DELETE` (patrón `database/migration_v54.sql`) |
| `backend/src/__tests__/unit/config/migrations.test.js` | modificar | Test de v56 y ajuste de la aserción de `PENDIENTES_DE_TANDA` y de los dos tests de v54 que corren `TODAS_LAS_MIGRACIONES` |
| `backend/src/__tests__/integration/autorizacion-rutas.test.js` | modificar | Solo el `it` de flota apagada (línea ~402) y el comentario de las líneas 187-188 |
| `frontend/src/__tests__/unit/utils/portada.test.js` | reescribir | Por rol, sin flags |
| `frontend/src/__tests__/component/pages/Portada.test.jsx` | modificar | Casos por rol sin combinaciones de flags; rutas de entrada ampliadas |
| `frontend/src/__tests__/component/components/Sidebar.test.jsx` | modificar | Mock por roles + tabla de menú por rol |
| `frontend/src/__tests__/component/pages/{AsignacionList,AsignacionDetalle,MapaFlota,VehicleHistory}.test.jsx` | modificar | Quitar los casos «flag apagado» que PRO no tiene; mapear lo que dependía de `menu_asignaciones` a superadmin |
| `docs/MAPA_CODIGO.md` | modificar | §7 reescrita + líneas sueltas en §2.2, §2.3, §2.6, §3.2, §5, §8 (Paso 8) |
| `frontend/package.json` + `package-lock.json` | modificar | `npm version patch --no-git-tag-version` → 10.1.3 (o el parche siguiente al que haya en develop al commitear) |

### Tanda 2 (otro commit, días después)

| Fichero | Acción | Qué |
|---|---|---|
| `backend/src/config/migrations.js` | modificar | Quitar `'v56_retirar_flags_decididos'` de `PENDIENTES_DE_TANDA` |
| `backend/src/controllers/features.controller.js` | modificar | Quitar `FLAGS_OCULTOS`, `veFlagsOcultos` y el import de `ROLES` si queda sin uso; `getActiveFeatures` devuelve las claves activas sin filtrar |
| `backend/src/__tests__/unit/controllers/features.controller.test.js` | modificar | Quitar el test «menu_facturas solo se le enseña a administración» (línea ~78) |
| `backend/src/__tests__/unit/config/migrations.test.js` | modificar | Añadir `'v56_retirar_flags_decididos'` al final de cada `expect(aplicadas).toEqual([... 'v53_chat'])` (líneas ~943-1302) y quitar v56 de la aserción de `PENDIENTES_DE_TANDA` |
| `docs/MAPA_CODIGO.md` | modificar | §7 y §5: v56 aplicada; fuera las menciones a `FLAGS_OCULTOS` (§2.8 líneas ~720-732, §2.10 ~962, §2.11 ~1142, §8 ~3750-3751) |

## Pasos

### Tanda 1

1. **Portada sin flags** — `frontend/src/utils/portada.js`:
   ```js
   export function rutaPortada({ hasRole }) {
     const esAdministracion = hasRole(ROLES.ADMINISTRADOR) || hasRole(ROLES.SUPERADMIN);
     return esAdministracion ? '/trabajos' : '/mis-trabajos';
   }
   ```
   En `frontend/src/App.jsx:47-61`, `PortadaInicio` sigue igual salvo la
   llamada: `rutaPortada({ hasRole })` (quitar `features` e `isFeatureEnabled`
   del destructuring; `loading`, `errorCarga` y `reload` se quedan).
   Hecho cuando: `portada.test.js` reescrito pasa (Paso 6).

2. **Rutas y menú** —
   - `App.jsx`: quitar `requiredFeature="…"` de `/dashboard`, `/mis-trabajos`,
     `/trabajos`, `/trabajos/:id` (la de la lista), `/vehiculos`,
     `/vehiculos/:id`, `/vehiculos/:id/historial`, `/usuarios`, `/alertas`,
     `/informes`, `/facturas`, `/almacen`, `/reposicion`, `/flota`. En
     `/mis-trabajos` y `/trabajos/:id` queda un `<ProtectedRoute>` pelado
     (como `/perfil`, `App.jsx:192`). `/asignaciones`:
     `allowedRoles={[ROLES.SUPERADMIN]}`. `/mis-asignaciones`:
     `<ProtectedRoute allowedRoles={[ROLES.SUPERADMIN]}>`. `/chat` sin cambios.
     Comentarios: el de `/flota` (líneas 257-268) pasa a «superadmin y
     administradores, por rol; el backend repite el rol»; el de
     `/trabajos/:id` (114-116) sin flags; el de la portada (39-46).
   - `Sidebar.jsx` (líneas 116 y 129-180), **solo** estas expresiones:
     - `veReposicion = privileged` (sin flag)
     - Dashboard `show: true`
     - Mis trabajos (las dos ramas) `show: true`
     - Mis asignaciones, rama de gestión: `show: isSuperAdmin()`
     - Mis asignaciones, rama del personal: **quitar la entrada** (en esa
       rama nunca hay superadmin, `privileged` lo incluye) y su comentario
       (177-179)
     - Vehículos `canManageVehicles()`; Asignaciones
       `isSuperAdmin() && canManageTrabajos()`; Trabajos `true`; Mapa de
       flota `isSuperAdmin() || isAdmin()` (comentario 149-152: «por rol»)
     - Usuarios `canManageUsers()`; Alertas, Informes, Facturas, Almacén
       `isAdmin() || isSuperAdmin()`
     - Comentario de las líneas 135-137 («Mis asignaciones se queda…»): «solo
       superadmin, para consultar las sueltas antiguas».
     No tocar nada más del fichero (otra sesión lo está cambiando).
   Hecho cuando: `npx vitest run src/__tests__/component/components/Sidebar.test.jsx src/__tests__/component/pages/Portada.test.jsx` en verde tras el Paso 6.

3. **Pantallas que leían flags** — los ficheros de la tabla, con estas
   equivalencias exactas (valor de PRO; el superadmin daba `true` a todo):
   - `isFeatureEnabled('menu_trabajos')`, `('menu_mis_trabajos')` y su `||` → `true`
   - `features.includes('menu_trabajos')` → `true` (así que `altaSuelta` = `false`)
   - `isFeatureEnabled('menu_asignaciones')` / `('menu_mis_asignaciones')` → `isSuperAdmin()`
   - `isFeatureEnabled('menu_flota') && (isSuperAdmin() || isAdmin())` → `isSuperAdmin() || isAdmin()`
   - `isFeatureEnabled('menu_facturas')` → `isAdmin() || isSuperAdmin()`
   - `isFeatureEnabled('menu_chat')` → **no se toca** (`TrabajoDetail.jsx:213`, `Sidebar.jsx:118`)
   Quitar el `import { useFeatures }` donde quede sin uso (`EnlaceAsignacion`,
   `AlarmaSinIniciar`, `AsignacionList`, `MisAsignaciones`,
   `AsignacionDetalle`, `MapaFlota`, `VehicleHistory`). `MapaFlota` necesita
   `import { useAuth } from '../../context/AuthContext.jsx'`.
   Hecho cuando: `grep -rn "isFeatureEnabled\|features.includes" frontend/src --include=*.jsx --include=*.js | grep -v __tests__`
   solo muestra `FeaturesContext.jsx`, `ProtectedRoute.jsx`, `Sidebar.jsx:118`
   (chat) y `TrabajoDetail.jsx:213` (chat).

4. **Backend: flota por rol** — `backend/src/routes/flota.routes.js`: borrar
   la línea 25 (`require` de `requireFeature`) y la 37; el
   `requireRole(ROLES.SUPERADMIN, ROLES.ADMINISTRADOR)` de la línea 36 ya da
   exactamente el acceso de hoy (super pasa siempre por `requireRole`; admin
   pasaba porque el flag está encendido). Reescribir cabecera (1-17) y el
   comentario 33-35. Comentarios de `flota.controller.js:12`,
   `features.middleware.js:1-16` (ahora: el único flag que es control de
   acceso es `menu_chat`), `almacen/facturas/informes.routes.js`,
   `asignaciones.controller.js:277`, `asignaciones.routes.js:60`.
   Hecho cuando: `grep -rn "menu_" backend/src --include=*.js | grep -v __tests__ | grep -v config/migrations.js`
   solo da `chat.routes.js` y `features.controller.js` (`FLAGS_OCULTOS`, tanda 2).

5. **Migración v56 (escrita, sin aplicar)** — al final del array
   `TODAS_LAS_MIGRACIONES` de `backend/src/config/migrations.js` (tras
   `v54_retirar_v25`, línea ~1976), con un comentario que explique por qué y
   la tanda:
   ```js
   {
     name: 'v56_retirar_flags_decididos',
     description: 'Fuera de app_features los flags que ya no deciden nada (queda menu_chat)',
     async run() {
       await query(`DELETE FROM app_features WHERE feature_key IN (${FLAGS_RETIRADOS.map(() => '?').join(', ')})`,
         FLAGS_RETIRADOS);
     },
   },
   ```
   con `const FLAGS_RETIRADOS = ['menu_dashboard', 'menu_trabajos', 'menu_mis_trabajos', 'menu_asignaciones', 'menu_mis_asignaciones', 'menu_vehiculos', 'menu_usuarios', 'menu_alertas', 'menu_informes', 'menu_facturas', 'menu_almacen', 'menu_reposicion', 'menu_flota'];`
   junto a `REPOSICION_PENDIENTE_DESDE` (o dentro del bloque). Idempotente: un
   segundo `DELETE` no borra nada. **No** toca `menu_chat`: una BD nueva ya lo
   crea encendido (v53, `INSERT IGNORE … enabled 1`), igual que PRO, y
   forzarlo con un `UPDATE` pisaría el valor de PRO si alguien lo apaga.
   `PENDIENTES_DE_TANDA = new Set(['v54_retirar_v25', 'v56_retirar_flags_decididos'])`
   y una frase en su comentario: «v56: no se borran las filas hasta que no
   quede ninguna PWA anterior a 10.1.3 en uso; la vieja lee esos flags y, sin
   ellos, el personal se queda sin menú».
   `database/migration_v56.sql`: cabecera como `migration_v54.sql:1-8` +
   `SELECT feature_key, enabled FROM app_features;` + el `DELETE … IN (…)`.
   **Antes de commitear**, comprobar que v56 sigue libre:
   `git fetch && git show origin/develop:backend/src/config/migrations.js | grep -n "v55_\|v56_"`
   y `grep -ln "v55_" C:/proyectos/ambulancia/.claude/worktrees/*/backend/src/config/migrations.js`.
   Hoy (2026-12-06) está libre en develop, en `database/` y en los 15
   worktrees. Si alguien la ha cogido, usar la siguiente libre y renombrar
   en todo el plan.
   Hecho cuando: el test de v56 del Paso 6 pasa.

6. **Tests**
   - `backend/src/__tests__/unit/config/migrations.test.js`:
     - Línea 1427: `expect([...PENDIENTES_DE_TANDA]).toEqual(['v54_retirar_v25'])`
       → `expect(PENDIENTES_DE_TANDA.has('v54_retirar_v25')).toBe(true)`
       (así no choca con la sesión de la v54).
     - Líneas 1436 y 1503 (tests de v54 que corren `TODAS_LAS_MIGRACIONES`):
       `aplicadas: [...hasta('v53_chat'), 'v56_retirar_flags_decididos']`,
       para que el resultado siga siendo solo `['v54_retirar_v25']`.
     - Nuevo `describe('v56_retirar_flags_decididos')`: (a) está en
       `TODAS_LAS_MIGRACIONES` y no en `MIGRATIONS`; (b) con
       `mockDb({ aplicadas: [...hasta('v53_chat'), 'v54_retirar_v25'] })` y
       `runMigrations(TODAS_LAS_MIGRACIONES)` → `aplicadas` = `['v56_retirar_flags_decididos']`,
       se ejecuta un `DELETE FROM app_features` cuyos parámetros son los 13
       flags y **no** incluyen `menu_chat`.
   - `backend/src/__tests__/integration/autorizacion-rutas.test.js`: cambiar
     el `it('GET /flota/ubicaciones con menu_flota apagado → 403')` (~402) por
     `it('GET /flota/ubicaciones: el administrador entra por rol, sin flag')`
     con `flotaEncendida = false` y `entra(await llamar('GET /flota/ubicaciones'))`.
     Comentarios 187-188: quitar «y con menu_flota encendido». La variable
     `flotaEncendida` y el mock de la línea 246 se quedan: el chat sigue
     consultando `app_features`. Nada más en este fichero.
   - `frontend/src/__tests__/unit/utils/portada.test.js`: reescribir con
     `rutaPortada({ hasRole })`: administrador, administrador+técnico,
     superadmin → `/trabajos`; gestor, gestor+técnico, técnico, sin rol →
     `/mis-trabajos`.
   - `frontend/src/__tests__/component/pages/Portada.test.jsx`: el mock de
     `FeaturesContext` se queda (lo usa `/chat` y la portada). Sustituir
     `PRO/DE_SERIE/SOLO_TRABAJOS/NINGUNO` por una sola lista de flags
     `['menu_chat']`. `RUTAS = ['/', '/trabajos', '/mis-trabajos', '/mis-asignaciones', '/asignaciones', '/flota', '/dashboard']`
     y añadir a `PANTALLA` `'/asignaciones': 'pantalla:AsignacionList'`,
     `'/flota': 'pantalla:MapaFlota'`, `'/dashboard': 'pantalla:Dashboard'`.
     `CASOS` (destino por cada ruta, en ese orden):
     - administrador y administrador+técnico: `/trabajos, /trabajos, /mis-trabajos, /trabajos, /trabajos, /flota, /dashboard`
     - superadmin: `/trabajos, /trabajos, /mis-trabajos, /mis-asignaciones, /asignaciones, /flota, /dashboard`
     - gestor: `/mis-trabajos, /trabajos, /mis-trabajos, /mis-trabajos, /mis-trabajos, /mis-trabajos, /dashboard`
     - técnico: `/mis-trabajos` en todas
     Mantener el test de URL inexistente. En «Si no se pudieron cargar los
     flags»: el primero (portada con aviso y Reintentar) se queda; el de
     «quien abre una pantalla con flag» pasa a entrar por `/chat`; el de
     administración entrando por `/trabajos` pasa a esperar `pantalla:TrabajoList`
     (ya no lleva flag).
   - `frontend/src/__tests__/component/components/Sidebar.test.jsx`: cambiar
     el mock a `estado = { roles: [], features: ['menu_chat'] }` con
     `isSuperAdmin = roles.includes('superadmin')`, `isAdmin = roles.includes('administrador')`,
     `canAccessGestion = super || admin || gestor` y `canManage* = canAccessGestion`
     (admin y gestor llevan los cinco permisos, mapa §6). Sustituir el primer
     `describe` por una tabla «menú por rol como en PRO» que compare la lista
     exacta de nombres de enlace:
     - superadmin: Dashboard, Mis trabajos, Chat, Mis asignaciones, Vehículos, Asignaciones, Trabajos, Mapa de flota, Usuarios, Alertas, Informes, Facturas, Almacén, Reposición, Superadmin
     - administrador (y +técnico): Dashboard, Mis trabajos, Chat, Vehículos, Trabajos, Mapa de flota, Usuarios, Alertas, Informes, Facturas, Almacén, Reposición
     - gestor: Dashboard, Mis trabajos, Chat, Vehículos, Trabajos, Usuarios, Reposición
     - técnico / sin rol: Mis trabajos, Chat
     En «Reposición»: `estado.roles = ['gestor']` en vez de `gestion = true`;
     borrar «con el flag apagado tampoco». «Chat» se queda igual (su flag
     existe), adaptando `gestion` a roles.
   - `AsignacionList.test.jsx`: borrar «con Trabajos apagado: alta suelta…»
     (~175); el de «encendido» pasa a «sin alta y cada fila con su trabajo»
     sin tocar flags; quitar el mock de `FeaturesContext` y `flags`.
   - `AsignacionDetalle.test.jsx`, `MapaFlota.test.jsx`,
     `VehicleHistory.test.jsx`: regla — un caso que probaba un flag
     **apagado que en PRO está encendido** se borra; uno que dependía de
     `menu_asignaciones` pasa a depender del rol: con superadmin enlaza, con
     administrador no. `MapaFlota.test.jsx` necesita un mock de `AuthContext`
     con `isSuperAdmin` por test (`describe('MapaFlota · asignación activa')`:
     superadmin; «sin menu_asignaciones…» → «un administrador la nombra pero
     no la enlaza»). `VehicleHistory.test.jsx:351-367`: el que enlaza usa
     sesión `roles: ['superadmin']` y sin `getActive`; el que no enlaza, el
     administrador de `sesionConPermiso`. Actualizar el comentario 24-26.
   - `enlaceAsignacion.test.js`, `FeaturesContext.test.jsx`,
     `features.middleware.test.js`, `features.controller.test.js`: sin cambios
     en tanda 1.
   Hecho cuando: los dos comandos de «Cómo probarlo» en verde con umbrales.

7. **Versión** — `cd frontend && npm version patch --no-git-tag-version`
   (no cambia nada visible: parche). `package.json` y `package-lock.json` al commit.

8. **Mapa** — `docs/MAPA_CODIGO.md`, en un bloque claro (otra sesión lo está
   reorganizando; no mover secciones):
   - **§7 reescrita entera**: queda un solo flag, `menu_chat` (interruptor
     real, backend + sondeo). Tabla «Retirados (2026-12-06, v56)» con cada
     clave, su valor en PRO y en qué se convirtió (siempre / por rol / solo
     superadmin). Porqués: dos ramas sin uso; el superadmin era el único que
     veía `/asignaciones` y `/mis-asignaciones` y por eso siguen «solo
     superadmin»; la v56 va en dos tandas por las PWA viejas; una BD nueva no
     necesita nada (menu_chat nace encendido). Regla nueva: **un flag nuevo
     solo si apagarlo tiene un uso operativo, y con fecha para retirarlo**.
     Fuera los párrafos de «Donde los flags de Trabajos estén apagados»,
     «no exigir trabajo_id mientras menu_trabajos…», «Encender Trabajos» y
     «menu_flota es la excepción».
   - §3.2: columna «Feature flag» → «—» salvo `/chat`; filas de `/`,
     `/asignaciones` y `/mis-asignaciones` (roles: «solo super»), `/flota`
     («admin, super»). Párrafo de la guardia (líneas ~1547-1564): sin «dos
     ramas con su flag»; el menú tiene dos ramas **por rol**.
   - §2.2 fila `/flota` (línea 147): «superadmin y administrador, por rol».
     §2.3 fila `features.middleware.js` (196): solo lo usa el chat.
   - §2.6 fila «Quién lo ve» (313) y párrafos 317-343 y 411: acceso por rol;
     dejar una línea con la historia (flag retirado el 2026-12-06).
   - §2.5 fila «Asignación de un trabajo (v33)» (247): quitar la trampa de los
     flags de Trabajos apagados.
   - §5: «v56 escrita, en `PENDIENTES_DE_TANDA` con la v54».
   - §8 filas 3730, 3773 y 3774: sin `menu_flota`; la 3774 («Un feature flag
     que decida ACCESO») se queda apuntando a `menu_chat` como ejemplo.
   - §6 línea 2234 («El usuario normal queda acotado a Mis Asignaciones»): a
     «Mis trabajos».

9. **Commit tanda 1** — stagear por nombre (nunca `git add -A`). Mensaje
   `refactor(flags): fuera los flags que ya no deciden nada (tanda 1, v56 sin aplicar)`.
   Lleva versión parche aunque sea refactor: cambia código que se ejecuta
   (si se prefiere sin versión, decidirlo al commitear; manda CLAUDE.md:
   «si un commit mezcla, manda lo más gordo»).

### Tanda 2 (días después, otro commit)

10. Antes: confirmar que no quedan PWA anteriores a la versión de la tanda 1.
    El backend registra `X-App-Version` en el log de morgan
    (`tokenVersionApp`, mapa §2.3): mirar en los `docker logs` del backend de
    PRO (solo lectura) que en 2-3 días no aparezca ninguna versión menor. Si
    quedan, se puede poner `APP_VERSION_MINIMA` a esa versión (426 → la app
    se actualiza; mapa §9) — decisión del usuario.
11. Quitar v56 de `PENDIENTES_DE_TANDA`, quitar `FLAGS_OCULTOS` de
    `features.controller.js`, ajustar los tests (tabla «Tanda 2») y el mapa.
    Sin versión (no cambia nada visible) o parche, según CLAUDE.md.
12. Tras desplegar: `SELECT feature_key, enabled FROM app_features` en PRO
    (solo lectura) → solo `menu_chat`, encendido.

## Modelo de datos / migraciones

- **v56_retirar_flags_decididos**: `DELETE FROM app_features WHERE feature_key IN (13 claves)`.
  Sin cambios de esquema. Idempotente. Va en `PENDIENTES_DE_TANDA` en la
  tanda 1 y se activa en la tanda 2.
- Lo que queda: `menu_chat` (v53, encendido de serie y en PRO). Una BD nueva
  aplica v9…v53 (crea los 14), y después v56 deja solo `menu_chat`
  encendido: arranca como PRO. No hace falta `INSERT`/`UPDATE` para él.
- No se tocan `database/migration_v9.sql`, `v10.sql`, `v53.sql` ni las
  migraciones v9, v10, v20, v28, v32, v44, v48 de `migrations.js`: son
  historia y el ledger ya las tiene aplicadas.
- `database/schema.sql`, `backend/src/scripts/setup-db.js` y `seed-local` no
  mencionan flags (comprobado): nada que cambiar.
- La v56 no depende de la v54 (el runner mira el nombre en
  `schema_migrations`, no el orden). Pero si un día la v54 sale de
  `PENDIENTES_DE_TANDA` y **falla** (quedan datos), corta la cadena y la v56
  no se aplica en ese arranque: es el comportamiento normal del runner.

## Trampas

- **PWA vieja + filas borradas = personal sin menú.** Por eso la v56 va en
  tanda 2. No adelantarla «porque los tests pasan».
- **Entre tandas, los interruptores retirados siguen en `/admin`** y tocarlos
  solo afecta a las PWA viejas. Avisar al usuario de que no los toque.
- **`FLAGS_OCULTOS` se queda en la tanda 1**: sin él, una PWA vieja de un
  gestor recibiría `menu_facturas` y le saldría el enlace a facturas en la
  ficha del vehículo, que hoy no ve.
- **Superadmin e impersonación.** Los sustitutos usan `isSuperAdmin()` /
  `hasRole` de `AuthContext`, los mismos que usaba `isFeatureEnabled`: con
  «Ver como» un técnico, el superadmin ve lo del técnico, como hoy. No usar
  ningún otro criterio (por ejemplo `impersonado_por`).
- **El administrador NO es superadmin**: `isAdmin()` solo mira
  `administrador` (`AuthContext.jsx:115`). Donde el flag daba paso a los dos
  hay que escribir `isAdmin() || isSuperAdmin()`, no `isAdmin()` solo.
- **`tituloAsignacion` sin segundo argumento** (`MapaFlota.jsx:125`) pinta
  «Asignación #N» a propósito; no cambiar el valor por defecto de
  `utils/enlaceAsignacion.js`.
- **La rama del personal de `Sidebar` no tiene superadmin** (`canAccessGestion`
  lo incluye en `privileged`): la entrada «Mis asignaciones» de esa rama
  desaparece, no se convierte en `isSuperAdmin()`.
- **Coordinación con la sesión de roles a BD** (toca `roles.middleware`,
  `ProtectedRoute`, `Sidebar`, `autorizacion-rutas.test.js`): aquí
  `ProtectedRoute` no se toca, en `Sidebar` solo los `show:`, y en
  `autorizacion-rutas.test.js` solo un `it` y un comentario. Si al mergear hay
  conflicto en `Sidebar`/`App.jsx`, conservar lo suyo de roles y reaplicar
  las equivalencias del Paso 3. Si esa sesión cambia `allowedRoles` por
  permisos, `/asignaciones` y `/mis-asignaciones` deben seguir siendo **solo
  superadmin**.
- **Coordinación con la v54** (`retirar-v25`): su tanda 2 cambia
  `PENDIENTES_DE_TANDA` y los mismos tests; por eso la aserción pasa a
  `.has(...)` por migración.
- **Número de migración**: lo puede coger otra sesión en paralelo
  (roles a BD es la candidata). Comprobar justo antes del commit (Paso 5).
- **Ya rotos hoy, fuera de alcance (no arreglar aquí):**
  `pages/reposicion/Reposicion.jsx:148` enlaza a `/asignaciones/<id>`, ruta
  que no existe (rebota a la portada); y `pages/Dashboard.jsx:372`
  («Mis asignaciones» en `DashboardOperacional`) solo sirve al superadmin.
  Con las sueltas todas finalizadas no molestan; anotarlos en el mapa si se
  quiere.
- **Las 82 sueltas finalizadas siguen viéndose donde hoy, sin depender de
  esas pantallas**: historial de la ficha del vehículo (`TrabajoCard`,
  `VehicleHistory.jsx:160-174`, sin flag), Informes (`informes.service.js`
  hace `LEFT JOIN trabajos`, incluye las de `trabajo_id NULL`), detalle del
  técnico en Informes y auditoría (`audit_logs`). Nada de eso leía flags.

## Cómo probarlo

- Backend: `cd backend && npm test` (umbrales 85/80 globales).
- Frontend: `cd frontend && NODE_OPTIONS=--no-experimental-webstorage npx vitest run --coverage`.
- Greps de cierre (Pasos 3 y 4).
- Funcional en local (`/local`, usuarios del seed con los 5 roles) con la
  BD local **con las filas aún presentes y con los valores de PRO** (encender
  `menu_trabajos`, `menu_mis_trabajos`, `menu_dashboard`, `menu_flota`;
  apagar `menu_asignaciones`, `menu_mis_asignaciones`) y repetir **después de
  aplicar la v56 a mano** en local (`DELETE` de `database/migration_v56.sql`):
  las dos pasadas tienen que dar la tabla de abajo. Probar también apagar
  `menu_chat` desde `/admin`: desaparece «Chat» del menú, `/chat` rebota y
  `GET /chat/no-leidos` da 403.
- Comprobar con `get_page_text`, no capturas.

### Qué ve cada rol hoy en PRO vs. después (debe ser idéntico)

| Rol | Portada | Menú | `/asignaciones` | `/mis-asignaciones` | `/flota` | `/chat` | `/almacen` | `/dashboard` |
|---|---|---|---|---|---|---|---|---|
| superadmin | `/trabajos` | Dashboard · Mis trabajos · Chat · Mis asignaciones · Vehículos · Asignaciones · Trabajos · Mapa de flota · Usuarios · Alertas · Informes · Facturas · Almacén · Reposición · Superadmin | entra (sin «+ Nueva asignación», con columna Trabajo) | entra | entra | entra | entra | entra |
| administrador | `/trabajos` | Dashboard · Mis trabajos · Chat · Vehículos · Trabajos · Mapa de flota · Usuarios · Alertas · Informes · Facturas · Almacén · Reposición | → `/trabajos` | → `/trabajos` | entra | entra | entra | entra |
| administrador + técnico | igual que administrador | igual | igual | igual | igual | igual | igual | igual |
| gestor (y gestor + técnico) | `/mis-trabajos` | Dashboard · Mis trabajos · Chat · Vehículos · Trabajos · Usuarios · Reposición | → `/mis-trabajos` | → `/mis-trabajos` | → `/mis-trabajos` | entra | → `/mis-trabajos` | entra |
| técnico / enfermero / médico / TES conductor / sin rol | `/mis-trabajos` | Mis trabajos · Chat | → `/mis-trabajos` | → `/mis-trabajos` | → `/mis-trabajos` | entra | → `/mis-trabajos` | → `/mis-trabajos` |

Detalles dentro de pantallas (también idénticos):

| Dónde | superadmin | administrador | gestor |
|---|---|---|---|
| Ficha del vehículo: «Ver en el mapa» | sí | sí | no |
| Ficha del vehículo: enlace a la asignación activa **suelta** (sin trabajo) | enlazada a `/asignaciones?id=` | solo texto | solo texto |
| Ficha del vehículo: activa con trabajo | enlaza al trabajo | enlaza al trabajo | enlaza al trabajo |
| Ficha del vehículo → Revisiones: enlace a Facturas | sí | sí | no |
| Mapa de flota: globo/ficha enlazan la asignación | sí | ficha: solo si va en un trabajo; globo: no | — |
| Detalle de asignación: recorrido en el mapa | sí | sí | no |
| Detalle de asignación: enlace a su trabajo | sí | sí | sí (también técnico) |
| Alarma «sin iniciar»: enlace | al trabajo (o `/asignaciones?id=` si es suelta) | ídem | ídem |

## Preguntas abiertas

Ninguna que bloquee la tanda 1. Para la tanda 2, el usuario decide si fuerza
la actualización con `APP_VERSION_MINIMA` o espera a que las PWA viejas
desaparezcan solas (Paso 10).
