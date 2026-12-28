# Mapa del código

> **Este fichero se lee ANTES de tocar nada y se actualiza DESPUÉS.**
> Todo cambio de lógica o de funcionalidad tiene que quedar reflejado aquí
> en el mismo commit que lo introduce. Un mapa desactualizado es peor que no
> tenerlo: manda a buscar al sitio equivocado y se confunde con la verdad.
> La regla, en `docs/README.md` y en `CLAUDE.md`.

Índice de «dónde está cada cosa y cómo se conecta». Se consulta **antes** de
buscar en el repo y se actualiza **con cada cambio** que mueva, cree, borre o
reconecte algo (ver §11). Si algo de aquí no coincide con el código, manda el
código: corrige el mapa.

Aquí va **lo que es hoy**, con sus trampas vigentes. La historia (incidentes
resueltos, decisiones ya tomadas, lo descartado) está en
[`BITACORA.md`](BITACORA.md), ordenada con esta misma numeración; donde una
trampa viene de un incidente, el mapa la dice en una línea y enlaza la entrada
con `→ [Bitácora](…)`.

Última revisión completa: 2026-09-20.

---

## 1. Vista general

```
frontend (React+Vite PWA)  ──axios──>  backend (Express)  ──mysql2──>  MySQL 8
 vapss.net/app/ y app.vapss.net         api.vapss.net                   contenedor Docker
 pages → services → api.js              routes → middleware → controllers → query()
```

| Carpeta | Qué es |
|---|---|
| `backend/` | API Express (CommonJS). Entrada `server.js` |
| `frontend/` | SPA React 18 + Vite + Tailwind + PWA |
| `database/` | `schema.sql` (base), `seed.sql` (roles), `migration_v2..v16.sql` (referencia) |
| `docs/` | Documentación (§10) |
| `.github/workflows/` | CI/CD (§9) |
| `.claude/` | Runbooks de `/local`, `/verifica`, `/a-pro` en `.claude/runbooks/` (desde 2026-10-23: los comandos son comunes a todos los proyectos y viven en `~/.claude/skills/`; cada uno sigue el runbook del proyecto si existe, así que aquí se comportan como antes). **Trampa:** el commit b7ed405 los sacó de git con `git rm` sin `--cached` y los **borró del disco**; del 20 al 23-oct no existieron, y se restauraron desde `git show b7ed405^:.claude/commands/<nombre>.md`. Agentes `probador-local` (prueba en local) y `diagnostico-pro` (investiga un fallo en PRO por SSH, solo lectura: no arregla ni escribe, y si el SSH se deniega devuelve los comandos para que los lance el usuario). **Nada de `.claude/` se versiona**: los agentes desde el 2026-10-04 y los comandos desde el 2026-10-20 (`.gitignore`). Solo existen en la máquina del usuario, no hacen falta en producción y el repo es público. Un clon nuevo no los trae; `/verifica` cuenta con `probador-local`. **Modelo fijado en el frontmatter (2026-10-20), para gastar menos:** `/local` con Haiku (guion mecánico); `/a-pro` y `probador-local` con Sonnet (`/a-pro` no baja a Haiku: tiene que juzgar si hay commits ajenos y si un deploy «en rojo» llegó igualmente); `/verifica` y `diagnostico-pro` siguen con el de la sesión |
| `scripts/deploy.sh`, `docker-compose*.yml` | Despliegue y entorno local |

Dominio: **vehículos** (ambulancias) + **asignaciones libres** (1..N
responsables usan un vehículo entre dos fechas, con 0..N personal que va con
ellos; evidencia fotográfica al inicio y al fin). **Trabajos** (el trabajo padre, v33): un
servicio con título, descripción, ubicación y fechas, 1..N coordinadores, un
equipo de 0..N personas y 0..N ambulancias, que son asignaciones libres
colgadas de él. Desde v54 es el único modelo: el de ciclo por vehículo (v25)
se retiró (§6.2, §7).

---

## 2. Backend

### 2.1 Cadena de una petición

`server.js` → helmet/cors/compress/morgan/json → `/uploads` estático (solo con URL firmada, §8 «fotos») →
`routes/index.js` (aplica `apiLimiter` y `exigirVersionMinima` (§2.3), monta `/auth /users /vehicles /trabajos
/asignaciones /admin /features /push /flota /informes /facturas /postulantes /almacen /reposicion /chat`) → `routes/*.routes.js` (middleware por ruta) →
`controllers/*.controller.js` → `config/database.js` (`query`) → MySQL.
Errores: `middleware/error.middleware.js` (5xx van a `error_logs`, origen
`servidor`). Lo que ve la app y no llega a Express lo manda ella misma a
`POST /errores-cliente` (origen `cliente`, ver §8 «Errores en el panel»).
`/health` en `server.js` devuelve `commit` (`GIT_COMMIT`) y `appEnv`.

**Cabeceras de seguridad de la API, en dos sitios:** helmet (`server.js`) y el
bloque `api.vapss.net` del Caddy **común** del Hetzner, que añade
`X-Frame-Options`, `Referrer-Policy` y `nosniff` sin quitar las de helmet, así
que salen duplicadas. Desde 2026-12-01 helmet lleva los mismos valores que
Caddy (`DENY`, `strict-origin-when-cross-origin`) y `frame-ancestors 'none'`:
con los suyos por defecto salía `X-Frame-Options: DENY` + `SAMEORIGIN`, y un
valor contradictorio hace que el navegador descarte la cabecera. Si se cambia
uno, se cambia el otro (el Caddy común es compartido: solo ese bloque).

`server.js` además: espera la BD con reintentos, corre `config/migrations.js` al
arrancar, y lanza el cron `autoActivar` (al arrancar y cada 60 s, con candado: §2.1 «Tareas programadas»): pasa a
`activa` las asignaciones programadas cuya `fecha_inicio` ya llegó. **Los
trabajos ya no arrancan por reloj** (desde v54): su estado lo deriva el de sus
ambulancias. Las asignaciones se
seleccionan primero y se actualizan una a una con el guard `estado =
'programada'`, porque de cada una hay que mandar un aviso push y hace falta
saber cuáles ha cambiado de verdad (§2.5).

#### Tareas programadas: candado y registro (v52, 2026-12-06)

Las diez tareas de `server.js` —`auto_activar` (60 s), `limpieza_errores`
(6 h), `anonimizacion_empleados` y `limpieza_registros` (6 h, §6.5), `buzon_facturas` (apagada por env), `retencion_asignaciones` (6 h, si
está encendida), `chat_archivo` (15 min, §2.12), `anonimizacion_postulantes` (6 h, siempre) y `buzon_postulantes` (una vez al día, apagada por env, §2.16) y `retencion_presupuestos` (6 h, §2.17)— pasan por `programable(nombre, fn)` de
`services/tareasProgramadas.service.js`. Siguen dentro del proceso HTTP con
`setInterval`, con su lógica y sus intervalos de siempre; el envoltorio añade:

- **Sin solape consigo misma**: `setInterval` no espera a la pasada anterior.
  Un `Set` del proceso guarda las que están en marcha; si la anterior sigue,
  la nueva se salta (`warn` en el log).
- **Sin solape entre contenedores**: `GET_LOCK('<base>:tarea:<nombre>', 0)`.
  Con dos backends vivos (deploy que se solapa, réplica) solo uno hace la
  pasada y el otro se la salta (`info`, no es un error). Sin esto el aviso
  push de «asignación activada» o el de «sin iniciar» saldría doble. Los
  candados de `GET_LOCK` son de **todo el servidor MySQL**, por eso llevan
  delante `DATABASE()`: otra base del mismo MySQL no se los quita.
- **Registro**: `tareas_programadas` (v52), una fila por tarea: inicio, fin,
  `ultimo_ok_at`, `duracion_ms`, `ultimo_error` e `instancia` (hostname del
  contenedor). `ultima_fin_at` NULL con inicio puesto = en marcha, o el
  proceso murió a mitad. Fechas de Node (UTC), nunca `NOW()`. Si la tabla no
  está (v52 sin aplicar), la tarea corre igual y solo avisa en el log.
- **Nunca lanza** (un rechazo sin dueño en un `setInterval` tira la API por
  `unhandledRejection`). Si la pasada lanza, lo registra y suelta el candado.

**Trampas:**
- **El candado es de la CONEXIÓN, no del proceso.** Se pide y se suelta con
  una conexión dedicada (`pool.getConnection()`), nunca con `query()`: el
  pool podría dar otra conexión para el `RELEASE_LOCK`, que entonces no
  suelta nada, y el candado viajaría con esa conexión a la siguiente
  petición. Si `RELEASE_LOCK` falla, la conexión se **destruye** en vez de
  volver al pool (MySQL suelta el candado al cerrarla). Si la conexión se
  cae a mitad de pasada, MySQL suelta el candado solo y otro contenedor puede
  entrar: es lo que se quiere.
- Cada pasada en marcha **retiene una conexión del pool** (`DB_POOL_MAX`,
  10) mientras dura. Con cuatro tareas, como mucho cuatro a la vez; la
  retención es la larga.
- `auto_activar` tiene un `try/catch` por paso para que un fallo no impida
  los demás, pero junta los fallos y **los relanza al final** (uno solo, unidos
  con « | »): si se los tragara, el envoltorio no los vería y `ultimo_error`
  saldría siempre NULL con `ultimo_ok_at` al día (lo vio la revisión del
  2026-12-06). El buzón devuelve `ok:false` en vez
  de lanzar; `server.js` lo convierte en error solo para que se registre.
- Un contenedor que se salta la pasada por el candado **no la recupera**:
  espera a su siguiente tick. Con 60 s da igual; con la retención (6 h) la
  hace el que tenga el candado.
- Pendiente: enseñar `tareas_programadas` en el panel del superadmin. Hoy
  solo se mira en la BD.

### 2.2 Rutas → controlador (prefijo `/api/v1`)

El prefijo real es `/api/${API_VERSION || 'v1'}` (`server.js`), y el
frontend lo fija en `services/api.js` (`VITE_API_URL || '/api/v1'`). Las
tablas de abajo listan la ruta **sin** ese prefijo.

| Grupo | Fichero rutas | Controlador | Endpoints |
|---|---|---|---|
| `/auth` | `auth.routes.js` | `auth.controller.js` | POST login · POST refresh · POST logout · GET me (con `impersonado_por`) · POST `/impersonacion/fin` (solo audita, §6.3) |
| `/users` | `users.routes.js` | `users.controller.js` | GET/POST `/roles` · GET `/` (`?search`, `?role=<rol>` o `sin-rol`) · GET/PUT/DELETE `/:id` · POST `/` · POST `/:id/reset-password` · GET `/anonimizacion` y POST `/anonimizacion/:id/conservar` (empleados de baja avisados y aplazar 90 días, §6.5; permiso `administrar_usuarios`, controlador en `admin.controller.js`, declaradas antes de `/:id`) |
| `/vehicles` | `vehicles.routes.js` | `vehicles.controller.js` | CRUD `/` `/:id` (GET `/` añade `incidencias_abiertas` + `incidencias_gravedad_max` y acepta `?incidencias=abiertas`, solo para admin/gestor/super — §8; GET `/:id` añade `asignaciones: {total, activa}`) · GET `/alertas` · GET `/:id/historial` · incidencias `/:id/incidencias` (+PATCH `/:vehicleId/incidencias/:incId`, POST `.../comentarios`) · revisiones `/:id/revisiones` (+PUT/DELETE `/:vehicleId/revisiones/:revId`) |
| `/asignaciones` | `asignaciones.routes.js` | `asignaciones.controller.js` | GET `/` (`?trabajo_id=N` o `sin`, v33) · GET `/alarmas` (alarma sonora, `MANAGE_TRABAJOS`; va antes de `/:id`) · GET `/revision-material/productos` (v50: la lista de equipos a revisar; va antes de `/:id`; el `GET /catalogo-material` de la v45 se quitó en la v67) · GET/PUT/DELETE `/:id` · POST `/` · POST `/:id/activar` · POST `/:id/llegada` · POST `/:id/revision-material` (revisión de material de inicio, v50) · POST `/:id/fin-servicio` · POST `/:id/jornadas/:jornadaId/inicio` y `/fin` (jornadas por día, v39, §6.1) · POST `/:id/finalizar` · GET/POST `/:id/gasto`, GET `/:id/medicacion-disponible`, PUT `/:id/gasto/tandas/:tandaId`, DELETE `/:id/gasto/medicacion/:lineaId` (gasto durante el servicio, v67, `gastoServicio.controller.js`, §2.10) · POST `/:id/incidencias` · POST `/:id/evidencias` |
| `/trabajos` | `trabajos.routes.js` | `trabajos.controller.js` | GET `/mis-trabajos` (una tarjeta por trabajo con `mi_asignacion`, v33; `?finalizados=1` añade los cerrados al final, §6.2) · GET `/calendario` (gestión ve todos) · GET `/mi-calendario` (lo suyo del mes, también para gestión; «Mis trabajos» → Calendario, §8) · GET `/` · CRUD `/:id` (el POST lleva `coordinador_user_id` y `asignaciones[]`, v33) · POST `/:id/cerrar` (v33: su coordinador o gestión, D3) · POST `/:id/volver-a-programado` (deshace una activación por error, `MANAGE_TRABAJOS`, §6.2) (las rutas del modelo v25 —`/vehiculos/:vehicleId/activar|finalize`, `/evidencias`, `/activar`, `/finalize`— se retiraron: §6.2) |
| `/admin` | `admin.routes.js` | `admin.controller.js` | GET `/stats` · GET `/roles-permisos` (qué permisos tiene cada rol, solo lectura; §6.4) · GET `/accesos` (último acceso, sesiones abiertas y reusos de sesión; §2.4 «Sesiones robadas») · GET `/audit` · GET `/audit/users` · GET `/errors` (`?origen=servidor|cliente`, devuelve `stack_trace`) · POST `/impersonar/:id` (§6.3) · GET `/backups` y POST `/backups/:nombre/descarga` (`backups.controller.js`: dumps de la BD, `docs/BACKUPS.md` §9; la descarga pide la contraseña con `backupLimiter`, 5 fallos cada 15 min (los aciertos no cuentan), y avisa por push a todos los superadmin) (solo superadmin) |
| `/features` | `features.routes.js` | `features.controller.js` | GET `/active` (todos) · GET `/` y PUT `/:key` (superadmin) |
| `/push` | `push.routes.js` | `push.controller.js` | GET `/vapid-public-key` · POST `/estado` (el GET con `?endpoint=` se retiró el 2026-10-12: el endpoint en la query acababa en el log de peticiones, y en PRO no se usaba desde el 22-sep) · POST/DELETE `/subscribe` · POST `/test`. Cualquier autenticado (hasta 2026-09-25 exigía `MANAGE_TRABAJOS`); cada endpoint solo toca las suscripciones del propio usuario. **Todo `/push` da 403 impersonando** (§6.3) |
| `/almacen` | `almacen.routes.js` | `almacen.controller.js` | GET/POST `/productos` · GET/PUT `/productos/:id` · PUT `/lotes/:id` (corregir caducidad) · POST `/lotes/:id/recuento` · POST `/productos/:id/recuento` (todos los lotes de una vez) · GET/POST `/movimientos`. **Permiso `gestionar_almacen` (administrador y superadmin), y oculto para el resto (gestor incluido): 404 como una ruta inexistente** (`ocultarSinPermiso`), como Facturas. §2.10, §6.4 · **Medicación (§2.13, `medicacion.controller.js`, mismo permiso y mismo 404):** GET/POST `/medicamentos` · PUT `/medicamentos/:id` · GET/POST `/medicacion/ubicaciones` · GET/PUT/DELETE `/medicacion/ubicaciones/:id` · POST `/medicacion/ubicaciones/:id/lotes` · POST `/medicacion/lotes/:id/{uso,descarte,recuento,traslado,fecha}` · POST `/medicacion/reposiciones` · POST/DELETE `/medicacion/descartes/:id/cerrar` · POST `/medicacion/sembrar` · GET `/medicacion/{caducidades,pendientes,avisos,movimientos}` · **Ropa (§2.14, `ropa.controller.js`, mismo permiso y mismo 404):** GET/POST `/ropa/prendas` · PUT `/ropa/prendas/:id` · POST `/ropa/prendas/:id/recuento` · GET/POST `/ropa/movimientos` · GET `/ropa/empleados` · GET `/ropa/entregado` |
| `/botiquines` | `botiquines.routes.js` | `botiquines.controller.js` | GET/POST `/` · GET `/almacen?buscar=` (lotes del almacén con stock, no caducados) · GET `/para-asignacion/:asignacionId` (selector del trabajo: `ya_lleva`, `ocupado` con texto) · POST `/asignaciones/:asignacionId` `{botiquin_id}` · DELETE `/asignaciones/:asignacionId/:botiquinId` · GET/PUT `/:id` · GET `/:id/movimientos` · POST `/:id/{carga,devolucion,descarte,recuento}`. **Permiso `gestionar_botiquines` (administrador, gestor, superadmin); oculto para el resto** (404, `ocultarSinPermiso`; `oculta_gestion` en `autorizacion-rutas.test.js`). Rutas fijas antes de `/:id`. §2.15 |
| `/presupuestos` | `presupuestos.routes.js` | `presupuestos.controller.js` → `presupuestos.service` | GET/POST `/` (`?estado` con `caducado`, `?anio`, `?cliente_id`, `?q`, `?page`; devuelve también `anios` y `numeracion`) · GET/PUT/DELETE `/:id` · POST `/:id/estado` · POST `/:id/duplicar` · GET/PUT `/ajustes` · GET `/contadores` · PUT `/contadores/:anio` · GET `/clientes` · GET `/clientes/documento/:doc` · GET/PUT `/clientes/:id`. Las rutas fijas van antes de `/:id`. **Permiso `gestionar_presupuestos` (administrador y superadmin), y oculto para el resto: 404** (`ocultarSinPermiso`). §2.17 |
| `/reposicion` | `reposicion.routes.js` | `reposicion.controller.js` | GET `/?estado=pendiente|repuesto` · GET `/pendientes` (`{ pendientes }`, contador del menú: gasto + faltas) · GET `/faltas?estado=pendiente|repuesto` · GET `/botiquines?estado=` · POST `/botiquines/:id/{repuesto,descartado}` · DELETE `/botiquines/:id/repuesto` (v68, `:id` = fila de `asignacion_botiquines`; van antes de `/:id/repuesto`) · POST/DELETE `/faltas/:id/repuesto` (v51, `:id` = id de la **revisión**; van antes de `/:id/repuesto`) · POST `/faltas/:id/descartado` · POST `/:id/repuesto` · POST `/:id/descartado` (v59) · DELETE `/:id/repuesto` (deshacer, también lo descartado; `:id` = asignación). **Permiso `reponer_material` (administrador, gestor, superadmin); oculto para el resto** (404, `ocultarSinPermiso`; clase `oculta_gestion` en `autorizacion-rutas.test.js`). §2.11 |
| `/chat` | `chat.routes.js` | `chat.controller.js` → `chat.service` | GET `/conversaciones?vista=administracion|trabajos|archivados` · GET `/no-leidos` (`{ total }`, contador del menú) · POST `/trabajos/:trabajoId/conversacion` · POST `/administracion/conversacion` (empleado) · POST `/administracion/:userId/conversacion` (Administración, `requirePermission(chat_administracion)`) · GET/POST `/conversaciones/:id/mensajes` (`?antes=`/`?despues=`; POST con `chatLimiter`, 409 cerrado, 403 impersonando) · GET `/conversaciones/:id/participantes` (`{ participantes }`, v10.1.0) · POST `/conversaciones/:id/leido` (204) · POST `/difusiones` (Administración, `requirePermission(chat_administracion)`, `chatLimiter`). Todas con `requireFeature('menu_chat')`. Sin acceso: **404**, no 403. §2.12 |
| `/csp-report` | `index.js` (directo) | `csp.controller.js` | POST público: informes de la CSP del frontend (`report-uri` del `.htaccess`). Solo log (`CSP: <directiva> ha bloqueado …`; la CSP es obligatoria desde 2026-10-12, §9), sin BD, URLs sin query, cada violación una vez por hora |
| `/errores-cliente` | `index.js` (directo) | `erroresCliente.controller.js` | POST con sesión (`authenticate` + `erroresClienteLimiter`, 4/min por usuario, cuerpo ≤ 256 KB → 413, medido sobre el cuerpo **ya parseado** (`topeErroresCliente`): mirar `content-length` se esquivaba con `Transfer-Encoding: chunked`; un `express.json` en la ruta no valdría, el global de 10 MB ya ha parseado). **Tope diario: `TOPE_DIARIO` = 200 filas por usuario en 24 h**, contadas en `error_logs`; lo que pasa se descarta con 202 (un 429/503 haría que la app reintentase sin fin). Sin él, una cuenta metía ~1,3 GB al día y la tabla entra entera en cada backup. Stack recortado a 4000: lote de hasta 20 errores de la app → `error_logs` con `origen = 'cliente'`, el usuario, el user-agent y `ocurrido_at` (reloj del móvil, solo si cae en los últimos 7 días). URL sin query también en el servidor. Lo inválido se descarta (202); si había algo válido y la BD no guardó nada, **503** para que la app conserve la cola |
| `/flota` | `flota.routes.js` | `flota.controller.js` | GET `/ubicaciones` (mapa de flota). **Permiso `ver_mapa_flota` (administrador; superadmin por código)**; el flag `menu_flota` se retiró el 2026-12-06 (§2.6, §7) |
| `/informes` | `informes.routes.js` | `informes.controller.js` | GET `/mensual?mes=YYYY-MM` (el mes + resumen del anterior y del mismo mes del año pasado) y GET `/tecnico/:userId?mes=YYYY-MM` (los servicios de un técnico con sus horas y lo que no cuadra). **Permiso `ver_informes` (administrador y superadmin)**: lleva el desglose nominal por técnico. (§2.7) |
| `/facturas` | `facturas.routes.js` | `facturas.controller.js` | GET `/` (todas, sin el PDF, con su vehículo y revisión si son de mantenimiento; `?vehicle_id=N` solo las de ese vehículo) · POST `/leer` (multipart `fichero`: paso 1 de la subida, lee el PDF y devuelve los datos **sin guardar**; `uploadLimiter` + `subirPdf`) · POST `/` (multipart `fichero` + `proveedor`, `numero`, `fecha_emision`, `importe?`, `notas?`, `vehicle_id?`, `revision_id?` —factura de mantenimiento, §2.8—; `uploadLimiter` + `subirPdf`) · GET `/:id/descarga` · DELETE `/:id` · GET `/buzon` (estado del buzón) · POST `/buzon/revisar` (revisa ya; 409 si no está configurado). **Permiso `ver_facturas` (administrador y superadmin), y oculta para el resto: 404 como una ruta inexistente** (`ocultarSinPermiso`, antes de multer). (§2.8) |
| `/postulantes` | `postulantes.routes.js` | `postulantes.controller.js` → `postulantes.service` / `buzonPostulantes.service` | GET `/buzon` (estado del buzón) · POST `/buzon/revisar` (lee ya; 409 si no está configurado) · GET `/` (`?q=&estado=&perfil=&carnet=&carnet_tipo=&page=`; `estado` también vale `anonimizado`; `carnet`/`carnet_tipo` fuera de lista: 400) · GET `/:id` (ficha con cuerpo y adjuntos sin contenido; `ver_postulante` en la auditoría) · PATCH `/:id` (`estado`, `notas`, `nombre`, `email`, `telefono`) · POST `/:id/anonimizar` · GET `/:id/adjuntos/:adjuntoId/descarga` (`descargar_cv` en cada descarga; con `?vista=1`, `ver_cv`) · POST `/:id/correcciones` · GET `/correcciones` · PATCH `/correcciones/:id` (datos mal sacados). Las fijas (también `/correcciones`) van antes de `/:id`. **Permiso `ver_postulantes` (administrador y superadmin), oculta para el resto: 404** (`ocultarSinPermiso`). **No sale en `GET /api/`.** (§2.16) |

Funciones internas útiles. **Los controladores solo traducen HTTP; lo que
se comparte está en `services/`** (y ningún servicio importa un
controlador: lo vigila `__tests__/unit/arquitectura.test.js`).
`services/asignaciones.service` → `getProgreso`, `getAsignacionCompleta`
(devuelve `responsables[]` y `personal[]`), `rolEnAsignacion` (la regla de
acceso de §6.1), `esCoordinador`, `puedeOperar`, `leerMiembros` (lee el body
en formato nuevo o viejo), `usuariosNoValidos`, `guardarMiembros`,
`insertarAsignacion` (la usa también el alta de un trabajo), `buscarSolapes`,
`buscarVehiculoOcupado`, `vehiculoYaEnTrabajo` (D5), `fueraDelTrabajo` (D4),
`ambulanciaEnOtroServicio` (bloqueo del inicio) y la regla de «Volver a
programado» (`haEmpezado`, `SQL_SIN_EMPEZAR`, `limiteVueltaProgramada`,
`textoHoraPasada`, `nombreAmbulancia`), que comparten la asignación y el
trabajo. `services/revisionFinEvento.service` → la marca «A revisar»
(`marcarFinEventoEnBase`, `veRevisionFinEvento`, `esDeRevision`,
`SQL_REVISAR_FIN_EVENTO` + `paramsRevisarFinEvento`), que leen el listado de
asignaciones, el de trabajos y los informes. Se quedan en
`asignaciones.controller` lo de un solo endpoint: `ORDEN_LISTADO` (el
`ORDER BY` del listado, §8), `trabajoAparte` (privado del servicio),
`cargarTrabajo`, `crearIncidenciaDesdeAsignacion`
(handler). `services/vehiculos.service` → `ORDEN_POR_NOMBRE` (orden de la
flota, también el mapa), `veFlota`, `veIncidencias`, `fetchComentarios`,
`kmDeMantenimiento` + `aplicarProximoMantenimiento` (§2.9);
`vehicles.controller` conserva la consulta de `getVehicleHistorial` (mezcla
trabajos + asignaciones); `trabajos.controller` →
`generateIdentificador`, `getTrabajoCompleto` (sin recortar; trae
`asignaciones` con `leerAsignacionesDelTrabajo`, `coordinadores` —todos, v35— y
`coordinador` —el principal—),
`vistaParaUsuario` (el recorte por persona, §6.2) + `ambulanciaAjena` (su lista
blanca), `leerAmbulancias` (las del alta, pueden ser ninguna), `cerrarTrabajo` +
`motivoNoSeCierra` (la regla de cierre, también para `puede_cerrar`),
`FILTRO_PROPIOS` + `propios(uid)` (el «es mío»
de los listados, tres parámetros). El estado derivado vive en
`services/estadoTrabajo.service.js`.

### 2.3 Middleware (`backend/src/middleware/`)

| Fichero | Aporta | Notas |
|---|---|---|
| `auth.middleware.js` | `authenticate` | Verifica JWT y **consulta permisos en BD en cada request** (no van en el token). Con `imp` en el token (impersonación, §6.3) comprueba que ese id sigue siendo superadmin activo, pone `req.user.impersonadoPor` y corre el resto de la petición dentro de `contextoPeticion` |
| `roles.middleware.js` | `ocultarSinPermiso(perm)` (404 de ruta inexistente en vez de 403, para secciones ocultas; §2.8), `requirePermission`, `requireSuperAdmin` (por rol: la excepción), `hasPermission`, `isSuperAdmin`, `tieneRolDeCampo` (permiso `trabajo_de_campo`), `tieneMando`, `isOperacional` (hoy en el back solo lo usa `scripts/espejos.test.mjs`, que lo compara con `esOperacional` del front: **no es código muerto**). **Ya no hay comprobaciones por nombre de rol** (§6.4) | superadmin bypassa todo; 403 se audita como `access_denied`; puro (sin BD) |
| `ownership.middleware.js` | `requireAsignacionEvidenciaAccess` | Quién puede subir fotos de una asignación, que es la única vía de escritura de `vehicle_images` (la subida suelta a un vehículo se retiró en 2026-12, [BITACORA.md](BITACORA.md) §2.2). Solo cuentan los **responsables**: nunca el personal de una asignación ni el equipo de un trabajo. Va antes de `processAndSave`: un 403 no deja la foto huérfana en disco |
| `upload.middleware.js` | Multer (memoria) + Sharp. `subirPdf(campo)` es el gemelo de `subirImagen` para las facturas (§2.8): sin Sharp y **sin `fileFilter`**, el PDF lo valida el controlador por su cabecera | Límites en `constants.UPLOAD`. **multer 2.x** desde 2026-10-04: la 1.4.5-lts tenía caídas del proceso con un multipart roto, y `npm audit` no las veía porque una versión prerelease no casa con el rango de los avisos (test `integration/subida-multipart.test.js`). Las rutas usan `subirImagen(campo)`, no `multerUpload.single`: convierte en **400** lo que no es `MulterError` (multipart mal formado, cuerpo cortado, petición abortada), que salía de busboy como `Error` genérico y acababa en 500 y en `error_logs` como fallo del servidor — una vía para llenar la tabla saltándose el tope de `/errores-cliente`. Detrás va siempre `reabrirContexto` (§6.3). **Topes de las fotos** (`UPLOAD.FOTO_*`, 2026-12-13): 3 MB, lado mayor 3200 px y 5 Mpx (env `FOTO_MAX_MB`, `FOTO_MAX_LADO`, `FOTO_MAX_MPX`). La cabecera se lee con `sharp().metadata()` **antes** de decodificar, porque una imagen de 16000×16000 pesa menos de 1 MB comprimida y ocupa cientos de MB abierta; `limitInputPixels` es la segunda barrera. De dónde salen: la app manda como mucho 1280 px de ancho (`compressImage` en `CameraCapture`) y el alto sigue a la cámara; en PRO (13-dic, 4298 fotos) lo mayor fue 1280×1920, 2,18 Mpx y 735 KB, sin ningún 413 en 90 días. El margen cubre móviles 20:9 en vertical (1280×2844, 3,6 Mpx). **Si un móvil nuevo da fotos más altas, se sube por env, no se quita el tope.** Como mucho `FOTOS_EN_PARALELO` (2) se decodifican a la vez en todo el proceso; las demás esperan turno (`conTurno`). Lo rechazado da **400** con su mensaje también en producción (`err.fotoRechazada`, `errorHandler`) y no va a `error_logs`; antes, lo que no era imagen daba 500. `MAX_SIZE_BYTES` (`MAX_FILE_SIZE_MB`) queda solo para los PDF de facturas |
| `rateLimiter.middleware.js` | `apiLimiter`, login, `uploadLimiter`, `pushLimiter`, `cspReportLimiter`, `erroresClienteLimiter` | Límite **por usuario**, no por IP; `loginLimiter` y `refreshLimiter`, que llegan sin sesión, por IP con `normalizarIp` (`utils/ip.utils.js`, /64 en IPv6). **express-rate-limit 7 cuenta por IP completa si no se le da `keyGenerator`**: un limitador nuevo por IP tiene que pasar por `normalizarIp`. `cspReportLimiter` es por IP, con cupo propio y **antes** de `apiLimiter`: los informes CSP llegan sin token y no pueden gastar el cupo anónimo de la IP (dejaría sin login a los técnicos de esa red) |
| `versionApp.middleware.js` | `exigirVersionMinima`, `tokenVersionApp` (morgan) | Contrato de versión con la app (2026-12-06, v9.3.0). Montado en `routes/index.js` tras `apiLimiter`. Lee `X-App-Version` y la compara con `APP_VERSION_MINIMA` (env, **leída en cada petición**). Vacía = no exige nada (el valor por defecto). Por debajo → **426** `{ code: 'APP_DESACTUALIZADA', version_minima }`. **Sin cabecera o ilegible cuenta como «muy vieja»**, pero solo con la mínima puesta: las apps de antes de v9.3.0 no la mandan, y son justo las que hay que echar. Comparación numérica (`9.10.0` > `9.2.0`), sufijos `-beta`/`+x` ignorados. Exentas (`EXENTAS`): `/csp-report`, `/errores-cliente` (los errores de una app vieja interesan), `/auth/logout`, y los `OPTIONS`; `/health` vive fuera del router. La actualización en sí no pasa por la API (el SW sale del hosting del front). Cómo se usa, §9 |
| `auditoria403.middleware.js` | `auditarAccesosDenegados` | Montado en `routes/index.js` tras `apiLimiter`: **todo** 403 a un usuario autenticado se audita como `access_denied` (con el `message` como `motivo`), también los que decide el controlador. `requirePermission`/`requireFeature` auditan con más detalle y marcan `req._accesoDenegadoAuditado` para no duplicar |
| `features.middleware.js` | `requireFeature(key)`, `featureActiva(key)` | Feature flags como control de acceso REAL, no solo como menú. Hoy solo lo usa el chat (`menu_chat`, §7). superadmin bypassa; un fallo de BD **deniega**; el 403 se audita como `access_denied` |
| `validate.middleware.js` | wrapper de express-validator | |
| `error.middleware.js` | `notFound`, `errorHandler`, `registrarErrorServidor` | 5xx → `error_logs` (`registrarErrorServidor` llama a `logError` de `services/auditoria.service`). **Un controlador que contesta él mismo un 500** (`return error(res, …)` en vez de `next(err)`) tiene que llamar a `registrarErrorServidor(req, err)` o el fallo no llega al panel (informes y backups lo hacen) |

### 2.4 Utils y config

| Fichero | Contenido |
|---|---|
| `config/constants.js` | `ROLES`, estados/tipos de trabajo, `IMAGEN_TIPOS*` (inicio/fin/general), `UPLOAD`, `PAGINATION`, `LOCKOUT`, `MAX_TRAMOS` (tope del horario por días). **Espejo de** `frontend/src/utils/constants.js`, y la copia la vigila `scripts/espejos.test.mjs` (§8 «Una regla que comparten backend y frontend»). Tiene que seguir siendo **puro** (sin `require` de BD, logger ni paquetes): el test lo carga sin `npm ci` |
| `config/database.js` | Pool mysql2, `query`, transacciones; sesión en UTC |
| `services/permisos.service.js` | `permisosDeUsuario`, fragmentos SQL `sqlTienePermiso/sqlRolDeMando/sqlDeMando`, `idsConPermiso`, `otrosSuperadminsActivos`, `rolesYPermisos` (§6.4) |
| `config/migrations.js` | Runner al arrancar. **Cada cambio de esquema se registra aquí** (§5) |
| `utils/contextoPeticion.utils.js` | `AsyncLocalStorage` de la petición. Hoy solo lleva `impersonadoPor`, que lee `logAudit` (`services/auditoria.service`, §6.3) |
| `utils/fecha.utils.js` | Contrato de fechas: UTC en BD, hora española de cara al usuario. Nunca `NOW()`/`CURDATE()`. También sella `vehicle_images.created_at` al subir y al **rehacer** una foto |
| `utils/jwt.utils.js` · `password.utils.js` (política de contraseña) · `response.utils.js` (`success`, errores) · `logger.utils.js` (winston) · `matricula.utils.js` · `km.utils.js` (`limpiarMilesKm`, espejo de `frontend/src/utils/kmUtils.js`) · `motivo.utils.js` (`errorMotivo`, regla del motivo de fin anticipado, espejo de `frontend/src/utils/motivo.js`; §6.1) · `mapas.utils.js` (`esEnlaceGoogleMaps`, qué enlace se admite como ubicación del trabajo, espejo de `frontend/src/utils/mapas.js`; §6.2 «Ubicación en Google Maps»). Los espejos de esta fila (km, motivo, Maps, matrícula) los compara `scripts/espejos.test.mjs` |
| `services/push.service.js` | Web Push (VAPID). Localiza a los admins, envía, borra la suscripción caducada (404/410). **Nunca lanza**: devuelve un resumen |
| `services/avisosAsignacion.service.js` | Los textos y tags de los avisos de una asignación. Lo usan el cron y el controlador, para que digan lo mismo. Con trabajo (v33) el texto lo nombra («en «Maratón»») y la url es la del trabajo (`urlAsignacion`/`urlParaMiembros`). Incluye `avisarTrabajoPendienteCierre` (a todos los coordinadores) y `avisarCoordinadorTrabajo` (acepta una lista: a los que entran) |
| `services/coordinadores.service.js` | Los coordinadores de un trabajo (v35, §6.2): `ES_COORDINADOR` (fragmento SQL, un parámetro, la tabla se tiene que llamar `t`), `NOMBRES_COORDINADORES` (para listados), `leerCoordinadores` (body nuevo `coordinadores` o viejo `coordinador_user_id`), `cambiarPrincipal`, `idsCoordinadores`, `coordinadoresDe` y `guardarCoordinadores` (lista + principal en la misma transacción). Vive fuera de los controladores porque lo leen trabajos, asignaciones y `estadoTrabajo.service`, y en un controlador crearía una dependencia circular |
| `services/jornadas.service.js` | Jornadas por día (v39, §6.1 «Jornadas por día»): `leerHorario` (valida el horario del body: ordenado, sin solapes, ≤ 24 h por tramo, dentro de las fechas), `tramosDentro` (lo que hereda una ambulancia según sus fechas), `horarioDelTrabajo`/`guardarHorarioTrabajo` (la plantilla), `jornadasDe`, `aplicarJornadas` (rehace las no fichadas, **nunca borra una fichada**), `propagarHorarioDelTrabajo`, `heredarDelTrabajo` y `resumenHorario` (auditoría). Fuera de los controladores por lo mismo que `coordinadores.service`. `MAX_TRAMOS` sale de `config/constants.js` desde 2026-12 (para que el test de espejos lo lea sin BD) y se sigue exportando de aquí |
| `services/estadoTrabajo.service.js` | El estado DERIVADO de un trabajo (v33): `sincronizarEstadoTrabajo` (lee sus asignaciones; sin ninguna no toca el trabajo y devuelve `{estado: null, cambia: false}`), `estadoTrabajoDesdeAsignaciones` y `avisarSiPendienteCierre`. Un único sitio porque lo cambian asignaciones, trabajos y el cron (§6.1) |
| `services/vigilancia.service.js` | Los avisos que no dispara nadie: el cron mira el reloj y avisa de lo que NO ha pasado. `revisarAsignacionesSinIniciar` (marca y manda el push) y `listarAlarmasSinIniciar` (lo que la alarma sonora de la app tiene sonando) |
| `services/retencion.service.js` | Purga las asignaciones cerradas (o con borrado lógico) hace más de `RETENCION_ASIGNACIONES_MESES`: fotos (fila **y** fichero), miembros y la asignación. Suma 1 a `vehicles.asignaciones_purgadas` por cada una que contaba. **Apagada por defecto (0)**; se enciende en el `.env` solo con el backup externo funcionando, porque lo purgado solo queda en Drive (cifrado). `server.js` la lanza al arrancar y cada 6 h. **Antes de purgar archiva en `informe_mensual` el informe de cada mes que va a tocar; si no puede, esa pasada no purga nada** (§2.7). Detalle y trampas: `docs/BACKUPS.md` §8 |
| `services/tareasProgramadas.service.js` | Envoltorio de las tareas de `server.js`: `ejecutarTarea(nombre, fn)` / `programable` → sin solape en el proceso, `GET_LOCK` por conexión dedicada entre contenedores y registro en `tareas_programadas` (v52). **Nunca lanza**. Detalle y trampas: §2.1 «Tareas programadas» |
| `services/miembrosTrabajo.service.js` | Quién está en un trabajo: `FILTRO_PROPIOS`/`propios` (sacados tal cual de `trabajos.controller`, que los importa de aquí: así el chat no importa un controlador) y `FILTRO_CHAT`/`paramsChat` + `idsMiembrosTrabajo` (la regla del chat, §2.12). Los dos fragmentos llevan **4 parámetros** y la tabla con alias `t` |
| `services/auditoria.service.js` | `logAudit` (anota al superadmin si se impersona, §6.3) y `logError` (`origen` servidor/cliente, recorta a 16000). **Nunca lanzan.** Vivían en `admin.controller` y los importaba medio backend: un `jest.mock` del controlador equivocado dejaba pasar el `logAudit` real, que se comía la cola de `query` del test. Se mockea **este** módulo |
| `utils/facturas.utils.js` | `texto`, `fechaValida`, `importeValido` («65,23», «1.234,56»), `esPdf` (cabecera `%PDF-`). Puras. Las usan el controlador, el buzón y el lector de facturas (§2.8); antes los servicios las importaban del controlador |
| `services/revisionFinEvento.service.js` | La marca «A revisar» del fin del evento (§6.1, §8): en JS para la ficha (`marcarFinEventoEnBase`, `veRevisionFinEvento`, `esDeRevision`) y en SQL para los listados (`SQL_REVISAR_FIN_EVENTO` + `paramsRevisarFinEvento`); **los cortes de los dos tienen que ser los mismos**. Lo leen asignaciones, trabajos e informes. Requiere `asignaciones.service` (para `veRevisionFinEvento`); al revés no, sería un ciclo |
| `services/asignaciones.service.js` | Lecturas y reglas de una asignación sin `req/res` (§2.2): `getAsignacionCompleta`, miembros, acceso (`rolEnAsignacion`, `esCoordinador`, `puedeOperar`), solapes, `ambulanciaEnOtroServicio` y la regla de «Volver a programado». Fuera del controlador porque las usan también el alta y la vuelta a programado de un **trabajo**; antes `trabajos.controller` importaba el controlador de asignaciones entero. No requiere ni `estadoTrabajo` ni avisos ni ningún controlador. Los cuerpos se movieron tal cual: los tests encolan las respuestas de `query` por orden, no cambiar el orden de las consultas |
| `services/vehiculos.service.js` | `ORDEN_POR_NOMBRE` (lo comparte el mapa de flota: dos listas de las mismas ambulancias ordenadas distinto desconciertan), `veFlota`/`veIncidencias` (lista blanca de quién ve la flota y las incidencias), `INCIDENCIAS_ABIERTAS`, `fetchComentarios` y el próximo mantenimiento (`kmDeMantenimiento`, `aplicarProximoMantenimiento`, §2.9) |
| `services/chat.service.js` | Todo el chat (§2.12): `accesoConversacion` (la ÚNICA puerta por conversación), abrir (get-or-create), `listar`, `mensajes`, `participantes`, `enviar`, `marcarLeido`, `noLeidos`, `difundir`, `archivarYPurgar` |
| `services/avisosChat.service.js` | Push de mensajes y difusiones con agrupación por usuario (`chat_lecturas.push_at`, 5 min) y los admins con «avisos de todos los chats» (`idsAvisosTodos`, v63). **Nunca lanza** |
| `services/anonimizacion.service.js` | Anonimiza a los empleados de baja a los 90 días sin entrar, con aviso push 7 días antes a quien tiene `administrar_usuarios` (admins y superadmin) y «Conservar» en `/admin` (superadmin) y en `/usuarios` (administradores). Tarea `anonimizacion_empleados` (al arrancar y cada 6 h). Nunca lanza. Todo en **§6.5** |
| `services/limpiezaRegistros.service.js` | Retención: `audit_logs` a 24 meses (salvo `purga_retencion`, `purga_registros`, `anonimizar_usuario`, `anonimizar_postulantes` y `anonimizar_postulante`, que son la prueba de un borrado) e `impersonaciones` a 12. Tarea `limpieza_registros`, al arrancar y cada 6 h, siempre encendida. Nunca lanza. §6.5 |
| `services/limpiezaErrores.service.js` | Purga de `error_logs`: los de la app (`cliente`) a 30 días, los del servidor a 180, por tandas de 5000. **Siempre encendida** (son logs, no datos del servicio; no depende del backup como la retención). `server.js` la lanza al arrancar y cada 6 h. Nunca lanza |
| `services/informes.service.js` | Informe mensual (§2.7): `calcularInforme` (en vivo), `obtenerInforme` (archivado si lo hay, si no en vivo), `archivarMeses` (lo llama la retención antes de purgar; **lanza** si no puede guardar) y `detalleTecnico` (siempre en vivo; requiere `SQL_REVISAR_FIN_EVENTO` de `revisionFinEvento.service`) |
| `services/lectorFacturas.service.js` | Lee el texto de un PDF de factura (`unpdf`, pdf.js sin dependencias nativas) y saca proveedor, número, fecha e importe para el paso 1 de la subida (§2.8). Heurístico: lo dudoso, null. **Nunca lanza** |
| `services/buzonPostulantes.service.js` · `services/postulantes.service.js` · `utils/postulantes.utils.js` | El buzón de RRHH por IMAP (solo lectura), el listado/ficha/anonimización de postulantes y sus funciones puras (`tipoAdjunto` por bytes, `telefonoDe`, `esCorreoAutomatico`, `cabecerasDe`, `hashMessageId`, `nombreDescargaCv`). §2.16 |
| `services/buzonFacturas.service.js` | Lee el buzón de facturas@ por IMAP y guarda los PDF de los remitentes permitidos (§2.8). **Apagado desde 2026-10-04** (Google no adjunta el PDF): solo con `FACTURAS_BUZON_ACTIVO=1` y `FACTURAS_IMAP_USUARIO/CONTRASENA`. **Nunca lanza** |
| `services/cartrack.service.js` | Posiciones del GPS de la flota (API de Cartrack). Caché compartida, **nunca lanza** (§2.6) |
| `utils/flota.utils.js` | El cruce GPS ↔ nuestros vehículos y el estado de cada uno (§2.6) |
| `scripts/` | `create-admin`, `create-user`, `reset-password`, `setup-db`, `seed-local`, `sonda-cartrack` (§2.6), `prueba-varios-dias` (`npm run prueba:varios-dias`, §6.1 «Jornadas por día»: recorre cuatro días contra el backend real con el reloj adelantado por `lib/reloj-de-prueba.js`) |

#### Bloqueo del login (2026-12-13)

`services/bloqueoLogin.service.js` (`evaluarIntento`, `registrarIntento`) sobre
`login_attempts`, constantes en `LOCKOUT`. Dos reglas, sin migración:

- **Por usuario + IP**: `ACCOUNT_LOCKOUT_ATTEMPTS` (5) fallos en
  `ACCOUNT_LOCKOUT_DURATION_MINUTES` (30) → 429 para ese usuario **desde esa
  IP**; desde cualquier otra entra. El bloqueo no puede ser por usuario a
  secas: echaría al titular por los fallos de otro.
- **El intento que llega ya bloqueado no se apunta**: si contara, reintentar
  alargaría el bloqueo sin fin. Por eso no sale en `login_attempts`.
- **Tope global por usuario** (4 × el anterior, sumando todas las IP): la
  respuesta se **retrasa** 1 s, doblando cada 5 fallos más hasta 8 s. Nunca
  deniega, a propósito: un bloqueo corto, renovado cada vez, sería otra vez un
  bloqueo por usuario.
- **IP conocida** (ese usuario entró bien desde ella en 30 días, lo que conserva
  el evento de limpieza): no se retrasa. Sí se bloquea si los fallos son suyos.
- La IP se agrupa con `normalizarIp` **en JS**, no en SQL: la tabla guarda la
  dirección completa (sirve para investigar) y así no hace falta otra columna.
- **Lo que queda:** quien comparte IP pública (oficina, NAT del operador)
  comparte también el bloqueo de ese usuario y el cupo de `loginLimiter`.
- **Siempre se ejecuta bcrypt**: si el usuario no existe o está de baja se
  compara con `HASH_FICTICIO` (`password.utils`), que toma las rondas de
  `BCRYPT_ROUNDS`. Un `return` antes de `comparePassword` rompe esa igualdad.
- En `auth.routes`, `isString().bail()` va **lo primero**: los demás
  validadores aceptan arrays y números, y acababan en 500.

#### Sesiones robadas y último acceso (v57, hardening T4, 2026-12-07)

`services/sesiones.service.js` + `auth.controller.refresh`. Cada refresh rota
el token: el viejo queda `revoked = 1` con **`rotado_a` = id del nuevo**.

**Cada token se usa una sola vez** (2026-12-13). Orden dentro de la
transacción, que no se cambia: `SELECT … FROM users … FOR UPDATE` (y se vuelve
a mirar `activo`/`deleted_at`) → reclamar el viejo con `UPDATE … WHERE id = ?
AND revoked = 0` → solo si afecta a 1 fila, insertar el nuevo → `rotado_a`.
- Quien llega segundo a la vez recibe 401 sin emitir nada y **sin pasar por
  `tratarReuso`**: la rotación acaba de ocurrir, es el caso «dentro del margen».
- **Trampa:** la fila leída antes de la transacción no bloquea; su `revoked`
  solo sirve para el caso normal, lo que decide es el `affectedRows`.
- **Trampa:** todo flujo que revoque las sesiones de un usuario junto a un
  cambio en su fila (reset de contraseña, baja) va en transacción y toca
  **primero `users` y después `refresh_tokens`**. Es lo que lo pone en fila con
  el refresh: al revés, deadlock; sin tocar `users`, no hay garantía de orden.
- Dos pestañas comparten los tokens: la que pierde no cierra la sesión (§3.4,
  `tokenDeOtraPestana`).

Si alguien vuelve a presentar uno **rotado**:

- **Dentro de `MARGEN_REUSO_MS` (2 min)**: 401 como siempre, sin tocar nada.
  Es el reintento del móvil cuya respuesta de refresh se perdió por cobertura
  (§3.4, «caso aceptado»): sin el margen echaríamos a todas sus sesiones y
  saltaría la alarma con cada túnel.
- **Pasado el margen y el sucesor sin usar** (el token que sustituyó al
  reutilizado nunca se ha presentado): casi seguro una respuesta perdida por
  cobertura que se reintenta tarde (túnel, app en segundo plano). Se revoca
  **solo el sucesor** huérfano, se audita (`sucesor_usado: false`) y **ni se
  avisa ni se cierran las demás sesiones**. Si quien rotó primero fue un
  ladrón, el sucesor es el suyo y también queda fuera. Antes de la revisión
  del 2026-12-07 se revocaba todo y un técnico podía perder la sesión.
- **Pasado el margen y el sucesor ya usado** (dos dispositivos con la misma
  sesión): se revocan **todos** los refresh activos del usuario (también la
  buena; el access token sigue valiendo hasta 15 min),
  `logAudit('refresh_reutilizado')` y **push a los superadmin**, uno por usuario cada
  `HORAS_AGRUPAR_AVISO` (24 h; el agrupado se mira en `audit_logs`, así
  sobrevive a reinicios). El 401 es el mismo en los dos casos.
- **Trampa:** solo cuenta un token con `rotado_a`. Uno revocado por logout,
  por esta misma revocación en bloque, por un cambio en el usuario (punto
  siguiente) o rotado antes de la v57 no lleva `rotado_a` → 401 normal, sin aviso. Si algún día otro sitio
  revoca tokens, que no ponga `rotado_a`.
- **Qué cierra las sesiones de un usuario** (`users.controller.revocarSesiones`,
  siempre dentro de la transacción del cambio): `reset-password`, borrarlo y,
  desde v12.10.1, `PUT /users/:id` cuando **se aplica** una contraseña nueva o
  `activo` falso. Se hace al dar de baja aunque el usuario inactivo ya no entre:
  si no, al reactivarlo volverían a valer los refresh de antes. Cambiar nombre,
  email o roles no cierra nada. Un camino nuevo que cambie `password_hash` o
  `activo` tiene que llamarla.
- **Decisión: también si uno se cambia su propia contraseña** desde el
  formulario. Se cierran todas sus sesiones, incluida la actual, que aguanta lo
  que le quede al access token (≤15 min) y luego pide entrar con la nueva. No se
  salva la actual: quien cambia su contraseña suele hacerlo por si alguien la
  tiene, y la petición no dice cuál de los refresh es el suyo.
- **Falso positivo que queda:** el móvil que perdió la respuesta y vuelve con
  el token viejo **más de 2 min después** (túnel largo, app en segundo plano).
  Se queda sin sesión igual que antes (tenía un token que ya no vale) y el aviso
  sale con «quizá solo mala cobertura».
- **Email (pendiente):** el usuario eligió push ahora y correo a
  soporte@vapss.net después; el backend no envía correo (solo lee IMAP). Cuando
  exista el servicio de correo (lo decide la tanda del aviso del backup), se
  añade en `tratarReuso` junto al push.
- `users.ultimo_acceso_at` (UTC) se escribe en **login y refresh**, no en cada
  petición (`marcarUltimoAcceso`, nunca lanza). Antes de la v57 no se
  apuntaba: sin fecha = no ha entrado desde entonces.
- `GET /admin/accesos` (`admin.controller.listAccesos`): usuarios activos con
  último acceso, sesiones abiertas (refresh sin revocar ni caducar), `es_mando`
  por permisos (`permisos.sqlDeMando`, nunca nombres de rol: lo vigila
  `sinRolesEnCodigo.test.js`) e `inactivo` (sin acceso en 90 días o sin fecha);
  y los reusos de 30 días. Pestaña «Accesos» de `/admin` con filtros Todos /
  Mando / Inactivos.

`__tests__/unit/arquitectura.test.js` falla si un servicio, util o middleware importa un controlador, o si un controlador importa otro (mira también los `require` dentro de funciones).

### 2.5 Avisos push (Web Push / VAPID)

Para que el teléfono de quien gestiona la flota suene cuando pasa algo en una
asignación. Sin app nativa ni Firebase.

| Pieza | Dónde |
|---|---|
| Claves VAPID | Solo en el entorno (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). **Nunca en el repo, que es público.** Se pasan en `docker-compose.yml` desde el `.env` del servidor; `.env.example` las documenta. Vacías = push apagado y el resto de la app igual |
| Suscripciones | Tabla `push_subscriptions` (v17): **una fila por navegador**, no por usuario. `endpoint` es único. `guardarSuscripcion` **solo acepta endpoints de servicios de push conocidos** (`HOSTS_PUSH`: FCM, Mozilla, WNS, Apple; https y 443): el endpoint llega en el body y sin la lista `web-push` enviaría a cualquier host. Si un navegador nuevo da 400 al activar avisos, falta su host ahí. Tope de `MAX_DISPOSITIVOS` (10) por usuario: se descartan los más viejos, no se rechaza el alta. Un endpoint ya registrado **solo cambia de dueño si llegan las mismas claves** (el caso del ordenador compartido las repite); el propio dueño sí puede renovarlas. Cada envío lleva `timeout` de 10 s |
| Destinatarios | Se calculan en CADA envío. Avisos de gestión (`notificarAdmins`): permiso `manage_trabajos` o rol `administrador`/`superadmin`, usuario activo; el responsable de la asignación se excluye. Aviso de «nuevo servicio» (`notificarUsuarios`): los miembros concretos, sea cual sea su rol, usuario activo |
| Eventos | Asignación activada (cron o botón) · fotos de inicio completas · **llegada** y **fin** del evento/servicio (desde 2026-10-03; solo la pulsación que sella la hora, un reintento no vuelve a sonar) · **inicio y fin de jornada** (v39, `avisarInicioJornada`/`avisarFinJornada`, tag `asig-<id>-jornada-<jid>-inicio|fin`: uno por jornada, el de cada día no sustituye al del anterior) · **asignación sin iniciar 30 min después de su hora** (además hace sonar la alarma de la app, abajo) · asignación finalizada (vale también por «fotos de fin», que no se manda aparte) · **nuevo servicio**, a los miembros (abajo) · **cambio de vehículo**, a los miembros que ya iban (`avisarCambioVehiculo`, desde 2026-10-03; mismo tag `asig-<id>-asignada` que el «nuevo servicio», §6.1 «El vehículo solo se puede reasignar…») · **nuevo trabajo**, a quien entra en el equipo del trabajo (`avisarEquipoTrabajo`, 2026-10-10; tag `trab-<id>-equipo`; quien además va en una ambulancia del alta ya recibe el «nuevo servicio» y no se le repite) · **coordinador del trabajo**, a quien se nombra al crearlo o al cambiarlo (`avisarCoordinadorTrabajo`, 2026-10-11; tag `trab-<id>-coordinador`; no a quien lo nombra; si a la vez entra en el equipo del trabajo, solo recibe este; si además va en una ambulancia, también el «nuevo servicio», que dice cuál lleva. Existe porque el coordinador puede ser un técnico que no va en ninguna ambulancia, y hasta entonces no se enteraba hasta el «listo para cerrar») · **trabajo pendiente de cierre**, al coordinador (v33, `avisarTrabajoPendienteCierre`; tag `trab-<id>-pendiente-cierre`; sin coordinador, a gestión) · **trabajo que sigue sin cerrar**, recordatorio a los mismos (2026-11-22, `avisarTrabajoSinCerrar`, mismo tag para que sustituya al anterior en el teléfono; lo saca el cron, `vigilancia.revisarTrabajosSinCerrar`, §6.2) · **mantenimiento a 500 km o menos**, a administración (administrador y superadmin, **no** el gestor: `notificarAdministracion`; lo saca el cron, `vigilancia.revisarMantenimientoKm`; tag `veh-<id>-mantenimiento`, abre la ficha en Revisiones; 2026-10-14, §2.9) |
| Asignación de un trabajo (v33) | Todos sus avisos **abren el trabajo** con esa ambulancia señalada, `/trabajos/<trabajo_id>?asignacion=<id>`, tanto los de gestión como los del técnico (D10), y el texto lo nombra. Las asignaciones sin trabajo conservan `/asignaciones?id=` y `/mis-asignaciones`. |
| Aviso de «nuevo servicio» | Va al TÉCNICO, no a gestión (desde 2026-09-25; el de cambio de vehículo también). `avisarAsignacionNueva` en `avisosAsignacion.service.js`, disparado sin await desde `createAsignacion` (a todo el equipo) y `updateAsignacion` (solo a quien **entra**: quien ya iba, aunque pase de personal a responsable, no se entera de nada nuevo; si solo sale gente o la edición la cancela, no suena). Dos envíos, uno por papel, porque el texto cambia («como responsable» / «con <responsables>») + la hora de inicio en hora española. Se excluye a quien asigna (el admin que se pone a sí mismo). Abre `/mis-asignaciones`: el `/asignaciones` de los demás avisos es de gestión y al técnico le rebotaría. Tag `asig-<id>-asignada`. Para que llegue, el técnico tiene que haber pulsado «Activar avisos» en su perfil: por eso `/push` ya no exige `MANAGE_TRABAJOS` |
| Aviso de «sin iniciar» | El único que no lo dispara una petición sino el reloj: `vigilancia.service.js`, en el tick del cron. **Iniciada = `inicio_real_at`**, o sea el botón «Inicio de la asignación»; el `estado` no sirve para esto, porque el cron pone en `activa` todo lo que llega a su hora y una activa con `inicio_real_at` a NULL es precisamente la que hay que vigilar: arrancó sola y nadie ha entrado. El umbral es `AVISO_SIN_INICIAR_MINUTOS` (30 por defecto; el 2026-09-25 pasó unas horas a 15 y se volvió a 30 a petición del usuario; bajarlo por entorno es la forma de probarlo sin esperar). **En PRO sale del default de `docker-compose.yml`**, no del `.env` del servidor (comprobado 2026-09-25): cambiar el default basta. Se manda **una vez por asignación**: el candado es la columna `aviso_sin_iniciar_at` (v19, renombrada desde la `aviso_fotos_pendientes_at` de la v18) |
| Alarma sonora en la app | `components/common/AlarmaSinIniciar.jsx`, montado en `Layout`, solo con `MANAGE_TRABAJOS`. Existe porque el push suena UNA vez y con el tono del sistema, que no se puede elegir: con la app abierta (móvil en primer plano u ordenador de la oficina) esto hace sonar un **«ding-dong» suave con Web Audio: 3 campanadas en 6 s y silencio** (más una vibración corta en Android); el diálogo se queda en pantalla, callado, hasta «Enterado», y solo vuelve a sonar si aparece una alarma nueva. Antes era una sirena en bucle hasta «Enterado»; se cambió porque una ventana olvidada en segundo plano sonaba sin fin sin que nadie viera el botón. «Enterado» se propaga a las otras ventanas del mismo dispositivo (evento `storage`) y cierra la notificación del sistema de esas asignaciones. Pregunta a `GET /asignaciones/alarmas` cada 30 s, al volver a la pestaña y cuando el SW le reenvía un push (`postMessage` `AVISO_PUSH`). Usa **la misma marca** `aviso_sin_iniciar_at` que el push: suena lo que ya se avisó, y se apaga sola al pulsar el técnico «Inicio de la asignación». «Enterado» es **por dispositivo** (localStorage, `utils/alarmaSinIniciar.js`), con clave `id@aviso_sin_iniciar_at` para que una asignación aplazada que vuelve a vencer suene de nuevo. Trampa: **autoplay** — el navegador no deja sonar nada sin un toque previo en la página; el contexto de audio se desbloquea con el primer `pointerdown`/`keydown` y, si la alarma salta antes, se pinta «Activar sonido». Con la app en segundo plano en el móvil no suena: ahí solo queda el push |
| Aplazar tras el aviso | `updateAsignacion` limpia `aviso_sin_iniciar_at` si cambia `fecha_inicio`, para que vuelva a avisar a la nueva hora. La asignación del SET va **la primera**: MySQL aplica el SET de izquierda a derecha y detrás de `fecha_inicio = …` compararía con el valor ya nuevo |
| Service worker | `frontend/src/sw.js` (handlers `push` y `notificationclick`; el `push` además avisa a las ventanas abiertas con `postMessage`) |
| Aviso urgente | Solo el de «sin iniciar» va con `prioridad: 'alta'` (`avisosAsignacion` → `notificarAdmins` → payload). El SW (`opcionesNotificacion` en `utils/swAvisos.js`) lo pinta distinto: «URGENTE» en el título, icono propio en la barra (`public/icons/badge-urgente-96x96.png`), vibración más larga y botón «Ver servicio». El sonido NO cambia: lo pone el sistema |
| Entrega | Todo envío va con `urgency: 'high'` y `TTL` de 1 h. Con la urgencia `normal` que pone `web-push` por defecto, Android APARCA el aviso mientras el móvil está en reposo (Doze) y lo suelta en la siguiente ventana de mantenimiento: es el «el primero llegó y los demás no» |
| «Solo llegan al abrir la app» (Android) | **No es código**: el aviso sale bien del servidor y FCM lo acepta, pero en Android quien lo recibe y ejecuta `sw.js` es **Chrome**, no la WebAPK de VAPSS, que es solo un envoltorio. Si el sistema tiene a Chrome restringido de batería, en suspensión (Samsung), sin inicio automático (Xiaomi/Huawei) o detenido por haberlo deslizado de recientes, FCM no le entrega nada y todo lo pendiente cae de golpe al abrir la app (abrirla arranca Chrome). Quitar la restricción solo a VAPSS no sirve. Las instrucciones están en `AjustesAndroid` |
| `topic` | Derivado del tag (`normalizarTopic`): resumen SHA-256 del tag, **siempre 32 caracteres hexadecimales** (hex y no base64url para no llevar `_` ni `-`, que el RFC admite pero un servicio con un filtro más estricto podría no aceptar). Sustituye el aviso del mismo suceso que siga sin entregar, en vez de encolarlo detrás. **Trampa (2026-10-11):** hasta entonces era el tag saneado tal cual, y Apple (`web.push.apple.com`) decodifica el topic: un largo que deja 1 de resto entre 4 no es base64 y contesta **400**. Con la asignación 100 (5-oct) «asig-100-activada» pasó a 17 caracteres y ningún iPhone volvió a recibir «iniciada», «fotos de inicio», «nuevo servicio» ni «cambio de vehículo» (tag `asig-N-asignada`); Android, sí. En los logs: 71 de 71 fallos con ese largo, 0 de 328 con cualquier otro. No volver a un topic legible sin garantizar un largo múltiplo de 4. El aviso fallido lleva ahora en el log el cuerpo de la respuesta (Apple: `{"reason":"…"}`) |
| Volumen y tono | **No se pueden fijar desde el código.** En Android los decide el canal de notificaciones del sistema y una web no puede crear canales. Con la PWA instalada (WebAPK) la app tiene su propia entrada en los ajustes del teléfono y ahí sí se elige tono e importancia. Las instrucciones están en la UI, en `AvisosPush` → `AjustesDelTelefono`, que enseña las de Android o las de iPhone según `esIOS()` porque los dos sistemas no dan las mismas palancas |
| iPhone | iOS 16.4+ y **solo con la PWA en la pantalla de inicio**. No hay tono propio para ninguna app web ni avisos «urgentes». Lo que sí importa tocar: quitar VAPSS del **Resumen programado** (retiene y agrupa) y de los modos de concentración. Volumen = el del timbre |
| Alta/baja | Sección «Avisos en este dispositivo» del perfil (`components/common/AvisosPush.jsx`), **para todos** los usuarios. El texto de la cabecera **repite el criterio de `push.service`** y hay que tocarlo con él: gestión (`MANAGE_TRABAJOS` o rol administrador/superadmin, como `notificarAdmins`) ve los avisos de la flota; **solo administrador y superadmin** ven además el de mantenimiento a 500 km (§2.9: el gestor tiene `MANAGE_TRABAJOS` y no lo recibe); técnico, solo «nuevo servicio». Suscribirse no da acceso a nada: qué le llega a cada uno lo decide `push.service` al enviar |

El aviso de prueba lleva **tag fijo** (`test-<userId>`), no uno por envío: con
un tag distinto cada vez las pruebas se apilan en la bandeja y Android deja de
alertar de las siguientes del montón.

**Qué NO debe volver a sonar** (es lo que más fácil se rompe): un segundo
`POST /:id/activar` sobre algo ya activo, una foto de inicio rehecha con la
tanda ya completa, y una asignación que el cron intenta activar justo después
de que el responsable pulsara el botón. El aviso de «sin iniciar» es el más
expuesto de todos, porque el cron vuelve a mirar cada minuto: sin la marca en
BD sonaría sesenta veces por hora. Por eso las condiciones que lo evitan —que
no se haya avisado ya y que siga sin iniciarse— van **dentro del UPDATE** que
reclama la fila, no solo en el SELECT que la eligió: en el hueco entre uno y
otro cabe el botón que el responsable está pulsando en ese momento.

Tests backend: `backend/src/__tests__/unit/{config,controllers,middleware,services,utils}`
(un `*.test.js` por fichero; espejo de la estructura). Helpers en
`__tests__/helpers/`. Gotcha: `clearAllMocks` no drena `mockResolvedValueOnce`,
usar `query.mockReset()`. Otro gotcha, en `push.service.test.js`:
`jest.resetModules()` (necesario porque el módulo lee las claves VAPID al
importarse) **rehace también los mocks** de `config/database` y `web-push`, así
que hay que recapturarlos tras cada carga o las aserciones miran a un espía
huérfano. `config/database.test.js` fija el contrato de fechas
(pool y sesión en UTC) y para eso hace `jest.unmock` del módulo, que `setup.js`
mockea para todos los demás. `config/sinRelojDeMysql.test.js` (2026-12) recorre
`backend/src` y falla si aparece un `NOW()`, `CURDATE()`, `UTC_TIMESTAMP()`…
en el SQL; `CURRENT_TIMESTAMP` solo pasa como `DEFAULT`/`ON UPDATE`/`STARTS`.
Quedan 8 columnas `DATETIME` con `DEFAULT CURRENT_TIMESTAMP` (`created_at` de
`audit_logs`, `error_logs`, `incidencia_comentarios`, `push_subscriptions`, y
`created_at`/`updated_at` de `vehicle_incidencias` y `vehicle_revisiones`). **Se
dejan como están, a propósito:** por el pool guardan UTC aunque el servidor
MySQL cambiara de zona (la sesión se fija a `+00:00`; probado en una MySQL
aislada con global `+01:00`: el pool sale bien y solo una conexión suelta se
desplaza 60 min), y PRO ya corre en `+00:00` global y de sistema (comprobado
2026-12-06; los datos de esas tablas casan con `audit_logs`). Ponerlas desde
Node en cada INSERT sería churn sin ganancia. El riesgo que queda es una
escritura **fuera del pool** en una MySQL que no esté en UTC.
`scripts/seed-local.js` usa ya `fecha.utils`; `reset-password.js` mantiene un
`NOW()` sobre `refresh_tokens.revoked_at`, que es `TIMESTAMP` y por tanto sale
bien con cualquier zona.

**Umbrales de cobertura** (`jest.config.js`): 85 % sentencias/líneas/funciones
y 80 % ramas, globales. Fallar el umbral **rompe el build**, así que un fichero
nuevo sin tests no se cuela. Quedan fuera del cómputo `routes/`, `logger.utils`
y `config/database`. Los tests de `vehicles.controller.listAlertasVehiculos`
congelan el reloj (`jest.setSystemTime`): el cálculo es de calendario y sin
fecha fija el resultado cambiaría cada día.

Como el umbral es **global**, un fichero grande sin tests puede tumbar el build
aunque no se haya tocado nada más: los porcentajes de todos los demás no lo
compensan. Si al añadir un servicio nuevo la cobertura cae de golpe, mirar
primero qué fichero entró, no qué test se rompió.

**Chat (v53, §2.12).** Mensaje en un trabajo → a los miembros por `FILTRO_CHAT` menos el autor; empleado → Administración: a cada usuario activo con rol de Administración; Administración → el empleado; difusión → a todos los destinatarios (url `/chat`, sin `?c=`: cada uno tiene su conversación). Tag `chat-<conversacionId>` (`chat-dif-<id>` la difusión): en el teléfono cada chat ocupa una notificación que se sustituye. **Agrupación por usuario**: solo suena si no se le mandó otro en 5 min (`CHAT_PUSH_AGRUPAR_MIN`) o si ha leído desde entonces (`marcarLeido` pone `push_at = NULL`). La condición va en el `UPDATE chat_lecturas SET push_at = :t … AND (push_at IS NULL OR push_at < :t − 5 min)` que reclama, **uno por usuario**, y se avisa a quien da `affectedRows = 1`. **Trampa:** la primera versión reclamaba a todos y luego hacía `SELECT … WHERE push_at = :t`; `push_at` es DATETIME sin decimales, MySQL redondea los milisegundos de `:t` y el SELECT no encontraba a nadie: no salía ningún push y el agrupado bloqueaba los siguientes. Los tests con `query` simulado no lo veían; se probó contra el MySQL local. Nunca al autor ni impersonando.

### 2.6 Mapa de flota (Cartrack)

Dónde está cada ambulancia según el GPS que llevan puesto, cruzado con lo que
el GPS no sabe: el alias, la ficha y quién la lleva hoy.

| Pieza | Dónde |
|---|---|
| Credenciales | `CARTRACK_USER` / `CARTRACK_KEY`, **solo en el entorno**. Nunca en el repo, que es público. Se pasan en `docker-compose.yml` desde el `.env` del servidor; `.env.example` las documenta. Vacías = mapa apagado y el resto de la app igual. Es una cuenta de **usuario estándar**, no de administrador: lo recomienda la propia documentación de Cartrack para integraciones |
| Región | `CARTRACK_BASE_URL`, por defecto `https://fleetapi-es.cartrack.com/rest`. **Con la URL de otro país las credenciales buenas dan 401**: es lo primero que mirar ante un 401 |
| Servicio | `services/cartrack.service.js`. Igual que `push.service`, **nunca lanza**: devuelve un resumen con `origen` (`api`/`cache`/`cache-vieja`/`ninguno`) y `error` |
| Cruce | `utils/flota.utils.js` → `cruzarFlota`. Por **matrícula normalizada** |
| Endpoint | `GET /api/v1/flota/ubicaciones`. Devuelve `{flota, resumen, fuente, minutosSinSenal}` |
| Quién lo ve | Superadmin y administradores, **por rol** (desde el 2026-12-06; antes lo abría a los administradores el flag `menu_flota`, retirado, §7). Gestores y personal de campo, nunca |
| Pantalla | `/flota` → `pages/flota/MapaFlota.jsx` + `components/flota/MapaLeaflet.jsx`. `?vehiculo=<id>` abre con ese vehículo seleccionado (desde la ficha: tarjeta «Asignada/Libre» y botón «Ver en el mapa»). Se aplica **una sola vez**, con la primera carga: reaplicarlo en cada refresco de 30 s haría saltar el mapa aunque el usuario ya mirase otro. Si no tiene posición, baja hasta su ficha (en el móvil queda bajo el mapa y parecería que el enlace no hizo nada). La asignación activa sale en los tres sitios: fila de la lista («Asignación #N · responsable», sin enlace porque la fila ya es un botón), globo del marcador y ficha lateral (estos dos, enlazados al detalle; ver «Enlazar a una asignación» en §8) |
| Sin tabla propia | **No se guarda ninguna posición.** Un rastro de dónde ha estado cada trabajador no es un dato cualquiera; si algún día hace falta histórico, es una decisión aparte con su migración y su política de retención |

**Por qué el acceso va más cerrado que el resto de la flota.** `/vehicles` lo
ven admin y gestor sin más; esto no, y es deliberado: enseña dónde está un
vehículo en tiempo casi real y, con él, la persona que lo conduce. Es de
superadmin y administradores **por rol**: `requireRole(SUPERADMIN,
ADMINISTRADOR)` en `flota.routes.js` (el backend manda; ocultar una entrada del
menú no impide llamar a `GET /flota/ubicaciones` a mano) y `allowedRoles` en
`/flota`. Historia: hasta el 2026-12-06 el acceso de los administradores lo
abría el flag `menu_flota` (apagado de serie, encendido en PRO desde el
2026-09-20), comprobado en el backend con `requireFeature`; se retiró por
llevar meses fijo (§7). Para cerrarlo a los administradores ahora hay que
desplegar.

Para apagar el mapa del todo, incluido el superadmin, se vacía `CARTRACK_USER`
en el `.env` del servidor.

**La trampa gorda: `registration` NO es la matrícula.** Cartrack devuelve ahí
el nombre del vehículo con la matrícula pegada detrás — `UVI-3-7740MZB`,
`VIR-01-7950KGG`, `VAL- 2066JSC` (con guion Y espacio). Normalizando el texto
entero sale `UVI37740MZB`, que no cruza con el `7740MZB` de nuestra ficha: la
sonda cruzó **0 de 10** vehículos por esto exactamente. Lo resuelve
`matricula.utils.extraerMatricula`, que busca la matrícula dentro del texto
(entero → por trozos de derecha a izquierda → pegada al final). No tiene espejo
en el frontend: el navegador nunca ve el texto crudo de Cartrack.

**Otras dos que costaron lo mismo de encontrar:** `driver` es un OBJETO
(`{driver_id, first_name, last_name, …}`), no una cadena — devolverlo tal cual
metía el objeto entero en el campo y React revienta al pintarlo; y el
`odometer` viene en **metros** salvo que se pida `odometer_in_km=true`, que el
servicio ya manda. La red de seguridad que divide por mil corta en un millón y
no más abajo porque 235.400 es un kilometraje de lo más normal en una
ambulancia y dividirlo daría 235 km.

**La caché es lo que mantiene el consumo bajo control.** Cartrack limita
`/vehicles/status` a 60 llamadas/min y el límite es de la CUENTA, no de cada
usuario: si cada admin con el mapa abierto disparara la suya, varias pestañas
refrescando cada 30 s se irían acercando al tope. Con la caché compartida de
30 s son ~2 llamadas/min haya quien haya mirando, más el *single-flight* para
que tres pestañas que abren el mapa a la vez no hagan tres llamadas. Cuando
Cartrack falla se sigue sirviendo la última foto conocida hasta 10 minutos
(`origen: 'cache-vieja'`), porque un corte de medio minuto no debería vaciar el
mapa; pasados esos 10 minutos ya no es «la última posición», es historia. En el
navegador, el refresco de 30 s **se pausa con la pestaña oculta**: si no, un
portátil con el mapa abierto de fondo gastaría cupo toda la noche para nadie.

La sonda `scripts/sonda-cartrack.js` (`--crudo` vuelca la 1ª fila) es lo primero a correr si el mapa sale vacío o Cartrack cambia algo. → [Bitácora](BITACORA.md#fase-0-sonda-de-cartrack)

Rutas de Cartrack: `/vehicles/events` admite ventana de 24 h y página de 1000; `vehicle_id` NO filtra, se filtra por `registration` crudo; `event_ts` trae zona sin minutos (completar a `+02:00`). → [Bitácora](BITACORA.md#sonda-de-ruta-que-dio-la-api-de-eventos)

**Sección «Recorrido» del servicio (2026-10-19).** En `AsignacionDetalle`,
`components/flota/RecorridoServicio.jsx` + `MapaRecorrido.jsx` →
`flota.service.getRecorrido` → `GET /flota/recorrido/:asignacionId`
(`flota.controller.getRecorrido`, mismo permiso `ver_mapa_flota` que el
mapa; en el frontend, la misma condición `puedeVerMapa` que `VehicleHistory`).
Solo en activas y finalizadas. Ventana = `inicio_real_at` (o `fecha_inicio`)
→ `finalizado_at` (o ahora si sigue en curso), **como mucho los últimos 7
días** (`recortado`). `cartrack.obtenerRecorrido` va **por días de calendario
español** con caché en memoria por día (ver «Caché por días» abajo) y pagina.
Plazo por página 30 s (Cartrack, medido, tarda de 2 a más de 16 s).
`flota.utils.construirRecorrido` salta puntos a < 15 m (un parado no hace un
ovillo), descarta los que exigirían > 250 km/h y corta el tramo en huecos de
> 5 min con salto de > 300 m. **Se carga al pulsar «Ver recorrido»**, no al
abrir el panel, y en curso se refresca cada minuto con la pestaña visible.
Respuesta de un día real: ~2.400 puntos pintados, ~47 KB. No se guarda nada.

El recorrido usa single-flight (`recorridosEnVuelo`) para que peticiones lentas no se solapen con el refresco. → [Bitácora](BITACORA.md#lo-anadido-por-la-revision-previa-a-subir)

**Caché por días (2026-10-20).** Con la caché por ventana, un servicio en curso
de más de 7 días caducaba cada minuto y el refresco volvía a pedir los siete
días enteros (7+ llamadas, 20-60 s, cupo de la cuenta) aunque seis eran pasado.
Ahora `diasDeLaVentana` parte [desde, hasta] en días de **Europe/Madrid** (la
API toma las horas en hora de España) y cada día es una entrada
`registration|AAAA-MM-DD` con su propio *single-flight*:
- **Se guarda el día completo** (00:00 → 24:00) y se recorta a la ventana al
  leer. Cachear solo el trozo pedido volvía a romperlo: el primer día de un
  servicio de > 7 días empieza en «ahora − 7 d», un instante nuevo cada
  minuto. De paso, dos servicios de la misma ambulancia el mismo día comparten
  bloque. El precio: un servicio corto ya cerrado baja el día entero (2-3
  páginas en vez de 1), una vez.
- **TTL**: hoy, o un día cerrado hace < 10 min (`RECIEN_CERRADA_MS`), 1 min. Un
  día terminado, **6 h**: los puntos de un día pasado no cambian salvo cuando
  un terminal sin cobertura (garaje, túnel) sube eventos guardados horas
  después; 6 h corrige eso en media jornada y cuesta una relectura cada 6 h.
- **Medianoches y cambio de hora.** El día de octubre tiene 25 h y pasa del
  tope de 24 h por llamada: `pedirEventos` lo parte en dos tramos. La API
  incluye los dos extremos de la ventana, así que el segundo frontera (entre
  tramos y entre días) se queda solo en el siguiente: sin eso salía repetido.
- **Si un día falla** se devuelven los puntos de los buenos **con** `error`, y
  los días que faltan solo se sirven si ya están en caché (con Cartrack caído,
  pedir cada uno serían 30 s de plazo). El fallo no se cachea.
- **El «ahora» es de cada bloque**, no de la petición: una carga en frío de 7
  días tarda minutos, y con el inicial hoy se pedía hasta una hora atrasada y
  su minuto de caché nacía caducado. Por lo mismo, `at` es cuando LLEGÓ la
  respuesta. Y un día que agota las 10 páginas por tramo (`incompleto`) avisa
  en el log y se guarda solo 1 min: cortado, no puede quedarse 6 h.
- **Memoria**: `RECORRIDOS_MAX` = 100 **bloques** (un servicio de 7 días ocupa
  8), desalojo del menos usado, y los puntos empaquetados en `Float64Array`
  `[t, lat, lng, v]` (32 B por punto frente a ~100 de un objeto).
- **`construirRecorrido`.** La salida y el final salen de los puntos que se
  pintan, no del primer y último evento crudo. Un tramo de un solo punto no se
  pinta: sin línea pero con `puntos > 0`, la pantalla dice «no se ha movido» y
  no «sin datos». Tres puntos seguidos «imposibles» respecto al último bueno
  significan que el raro era él (un primer punto sin fix): se corta y se
  recuperan esos tres.
- **Frontend.** Un refresco que trae `fuente.error` no pisa la ruta buena (la
  línea desaparecía un minuto y el mapa se reencuadraba al volver). El panel
  lleva `key={asig.id}` para no enseñar la ruta de otra asignación.

**También en `/flota` (2026-10-20, pedido del usuario).** Al elegir una
ambulancia con asignación activa (marcador o lista), `MapaFlota` pide
`getRecorrido` de esa asignación y `MapaLeaflet` lo pinta (prop `recorrido`,
capa `capaRuta`) **debajo de los marcadores y con `interactive: false`**, para
que pinchar un marcador encima de la línea siga eligiéndolo. La ficha lateral
dice km y hora de salida (`TextoRecorrido`). El efecto va por el **id de la
asignación**, no por la entrada: el refresco de 30 s de la flota crea objetos
nuevos y, atado a la entrada, repetía la petición y borraba la línea. Se
refresca cada minuto con la pestaña visible y **se encuadra una sola vez por
asignación** (`rutaEncuadrada`), igual que el resto del mapa. Los colores
(`COLOR_RUTA`, `COLOR_SALIDA`, `COLOR_FINAL`) viven en `utils/flota.js`.

**Los estados y sus colores** los decide el backend (`estadoDeGps`) y el
frontend solo los pinta: `movimiento` (verde) · `parado_contacto` (ámbar) ·
`apagado` (gris) · `sin_senal` (rojo, más de 30 min sin dar señal) · `sin_gps`.
El orden de las preguntas importa: primero si el dato sirve y solo después qué
dice, porque un vehículo que lleva dos horas mudo puede tener guardado
`speed: 90` de cuando se le fue la cobertura, y pintarlo «en movimiento» sería
mentir con datos ciertos. Por lo mismo el umbral de movimiento es 3 km/h y no
0: un GPS parado oscila él solo, y con el corte en cero media flota aparecía
moviéndose de madrugada en su propio aparcamiento.

**Una matrícula repetida no se vincula.** Si la misma matrícula normalizada
sale dos veces (en nuestra tabla o en Cartrack), no se enlaza ninguna y se
marca `ambigua`: elegir al azar pintaría el vehículo A con la posición del B, y
eso es peor que no pintar nada porque parece un dato bueno. Los dos casos de
fallo del cruce —nuestro sin GPS y GPS sin vehículo nuestro— salen en el filtro
«Sin vincular» y en el resumen del pie: se cuentan, no se esconden.

---

### 2.7 Informes para administración (2026-09-27)

Pantalla `/informes` (`pages/informes/Informes.jsx`) ← `GET /informes/mensual` ←
`services/informes.service.js`. Un mes: puntualidad, incidencias, calidad del
registro, flota y desglose por técnico. Cada cifra del resumen se compara con el
mes anterior y con el mismo mes del año pasado. No hay bloque de «actividad»
(volumen de servicios): el usuario no lo quiso. Decisiones del 2026-09-27:
inicio tardío = **más de 30 min** (`INICIO_TARDIO_MINUTOS`, backend
`config/constants.js`); desglose por técnico **solo administradores o
superior** (lo exige la ruta por rol; los gestores se quedan fuera de toda la pantalla).

**Criterios** (comentario de cabecera de `informes.service.js`): un servicio es del
mes de su `fecha_inicio` **prevista** en hora española; canceladas y borradas
no cuentan. Tardío = `inicio_real_at` > prevista + 30 min (30 justos, no). Sin
iniciar = sin `inicio_real_at` y ya pasado ese margen. Cierres
tardíos/anticipados = `finalizado_at` frente a `fecha_fin` ± el mismo margen.
Fotos tarde = el mismo corte que `marcarFotosInicioTarde` (§6.1). Por técnico:
la puntualidad es la de los servicios en que va de **responsable** (si hay
varios, el retraso cuenta para todos); el personal solo suma «como personal».
Incidencias: nuevas por `created_at`, resueltas por `resuelto_at`, abiertas al
cerrar el mes por las dos fechas; una «resuelto» sin fecha no cuenta abierta.

**«Por técnico»: carga de trabajo en tres pestañas (2026-10-04,
`VERSION_INFORME` 2).** El objetivo, dicho por el usuario, es **fiscalizar la
carga de trabajo**: el sumatorio de horas del mes de cada técnico. Por eso las
pestañas de horas son escuetas, van de más carga a menos y llevan fila
**Total** (`pie` de `Tabla`, que suma en el frontend). Pestañas
(`PESTANAS_TECNICO` en `Informes.jsx`):
- «Horas de asignación»: suma `inicio_real_at` → `finalizado_at`
  (`minutos_asignacion`), asignaciones finalizadas (`asignaciones_medidas`) e
  iniciadas sin finalizar (`asignaciones_sin_finalizar`).
- «Horas de evento/servicio»: suma `llegada_servicio_at` → `fin_servicio_at`
  (`minutos_en_evento`), completos (`eventos_medidos`) y con inicio sin fin
  (`eventos_sin_fin`). Los dos botones son opcionales: si falta uno no suma.
- «Puntualidad»: las columnas de siempre, solo de responsable.

El backend manda minutos y se pinta «15 h 15 min»; lo abierto no se cuenta; el tiempo suma también servicios como personal, la puntualidad solo de responsable (decisión por confirmar). → [Bitácora](BITACORA.md#tres-iteraciones-del-informe-por-tecnico)

**«Por técnico» va lo primero y se abre por técnico (2026-10-11).** Pedido
del usuario: la tabla de técnicos sube al principio de la pantalla y su primera
pestaña es «Horas de evento/servicio» (`PESTANAS_TECNICO[0]`, que es también la
de por defecto: una URL sin `?tecnico` abre esa). Pulsar un técnico (el nombre
es un botón; la fila entera también) abre `DetalleTecnico.jsx` encima, con
`usePanelEnUrl('detalle')`: «atrás» lo cierra. Lista cada servicio del mes con
el tramo y las horas de evento y de asignación, y **marca los que no cuadran**;
«Descargar PDF» genera lo mismo en el navegador.
- Datos: `GET /informes/tecnico/:userId?mes` → `detalleTecnico`. Las horas
  salen de `analizarServicio`, como la fila del técnico: **las sumas del
  detalle son las de la tabla**. Es **siempre en vivo**; si el mes está
  archivado (`informe_mensual`) se avisa de que puede estar incompleto.
- Avisos (`avisosServicio`, códigos; el texto lo pone `TEXTO_AVISO` del
  frontend para que pantalla y PDF digan lo mismo). `grave` = esas horas no
  suman o no son reales, fila en rojo: `sin_iniciar`, `sin_finalizar`,
  `sin_inicio_evento`, `evento_sin_fin`, `fin_evento_pegado`. `aviso` = suman
  pero no cuadran con lo previsto, en ámbar: `inicio_tardio`,
  `cierre_tardio`, `cierre_anticipado` (los mismos cortes del informe, y
  **solo al responsable**, como la pestaña Puntualidad: esos botones los pulsa
  él, y en un PDF nominal no se le carga al Equipo un retraso ajeno; visto en
  la revisión de /verifica). La cifra de arriba cuenta solo las filas en rojo
  («En rojo: horas que no valen»).

Cada servicio se abre encima del informe (`AsignacionDetalle` en `?ver=<id>`, hermano del Modal por su `transform`); con `?ver` abierto nada cierra el panel del técnico; `Modal.jsx` respeta `body.overflow`. → [Bitácora](BITACORA.md#servicio-abierto-encima-del-informe)

- **Solo se marca lo que ya debería estar hecho**: un servicio en curso (antes
  de su `fecha_fin` + el margen) no sale «sin finalizar» ni sin evento.
- **Cortes por fecha de los botones**, mirando `inicio_real_at`: la falta de
  «Inicio evento/servicio» solo desde `LLEGADA_EXIGIDA_DESDE` (26-sep 00:00
  España; llegó a PRO el 25 a las 17:32) y la de «Fin evento/servicio» desde
  `FIN_EVENTO_EXIGIDO_DESDE` (§6.1). Sin ellos, todo septiembre saldría en rojo.
- `fin_evento_pegado` sale de `SQL_REVISAR_FIN_EVENTO` con el id de **quien
  mira**: misma regla que «A revisar» (§6.1), un admin que iba en esa
  ambulancia o coordina el trabajo no la ve. Los otros avisos son hechos que la
  tabla ya cuenta para todos y no se filtran.
- **PDF en el navegador** (`utils/pdfInformeTecnico.js`, jsPDF +
  jspdf-autotable con `import()` dinámico), no en el backend: los datos ya están
  en la pantalla. Fuentes estándar = WinAnsi: tildes, ñ, «», – y — salen; una
  flecha o un emoji, no.
- **Trampa del empaquetado**: jsPDF y lo que él carga (html2canvas, DOMPurify,
  canvg) son ~800 kB y entraban en el precache de la PWA, o sea, en el móvil de
  cada técnico en cada actualización. Van con prefijo `pdf-` (`chunkFileNames`
  de `vite.config.js`) y fuera por `globIgnores`. **No meterlos en
  `manualChunks`**: el chunk se lleva módulos que comparte con la app y el
  `index` lo importaba de forma estática. Comprobar tras tocarlo: `grep pdf
  dist/sw.js` vacío y el `index-*.js` sin `from"./pdf-`.

**Jornadas por día (v39, 2026-10-17, `VERSION_INFORME` 3).** Sin ninguna
jornada medida, las horas de asignación son null y no 0: un 0 contaba como
«medida» (revisión del 2026-10-17). En pantalla, igual: sin nada medido la
tabla del mes y los totales del detalle (`totalesDetalle`) pintan «—», no
«0 min»; las notas de las pestañas explican que con horario por días se
suman las jornadas; y en una asignación finalizada la jornada sin fichar sale
«no consta», no «pendiente». Con horario por
días, las horas no salen de los sellos de la asignación (un congreso de tres
días daba 61 h con las noches) sino de la **suma de las jornadas cerradas a
mano** (decisión del usuario: los viajes no cuentan). `jornadasPorAsignacion`
las carga por id (sin ids no consulta) y `analizarJornadas` las resume. Horas
de asignación = esa suma con la asignación finalizada (lo abierto no cuenta,
como siempre); horas de evento = la misma suma, en cuanto hay alguna medida.
La jornada que **se cerró sola** (`cierre_auto`) y la que **nadie inició** no
suman. Con la asignación ya finalizada, una sin fichar cuenta como «sin
iniciar» aunque su hora sea posterior a hoy (`analizarJornadas(…, cerrada)`),
igual que la pantalla la pinta «no consta». Avisos (`avisosServicio`, rama de jornadas, que sustituye a los del
evento): graves `jornada_sin_iniciar`, `jornada_cerrada_sola`,
`jornada_sin_fin` y `fin_jornada_pegado` (el último fin a ≤15 min del cierre,
con la misma regla y quién la ve que «A revisar»); aviso
`fin_jornada_anticipado` (solo al responsable). Llevan `cuantas`, y
`TEXTO_AVISO` lo pluraliza. En el detalle y el PDF la columna de evento lista
una línea por jornada (`tramosEvento`: real, «se cerró sola», o la hora
prevista con «pendiente»/«no consta»); `detalleTecnico` manda `jornadas`.

**«Horas previstas» (2026-11-03, `VERSION_INFORME` 4).** Pedido del usuario:
ver a principio de mes, con los servicios ya programados, las horas que «en
teoría» va a trabajar cada uno. Segunda pestaña de «Por técnico» (la primera
sigue siendo la de evento, la de por defecto). Cuenta **todos** los servicios
del mes, hechos o por hacer, de responsable o de Equipo (`minutos_previstos`,
`servicios_previstos`). **Son las horas del evento, no de salida a vuelta**
(decisión del usuario): `previstoEvento` en `informes.service` toma, por este
orden, las jornadas previstas del horario por días, el `evento_inicio/fin` del
trabajo (v42) y, si no hay nada (sueltas, trabajos de antes del 23-oct o sin
evento), el tramo de la ambulancia, que lleva los viajes: esos se cuentan en
`previstos_sin_evento` y salen «con viajes» en el detalle. Trampas: (1) un
trabajo **sin ninguna ambulancia viva** (los previstos, v41) no tiene Equipo y
no suma a nadie; `trabajos_sin_ambulancia` los lista (solo previsto,
programado o activo: en uno ya cerrado no hay nada que poner) y la pestaña lo
avisa en ámbar con enlace. Una ambulancia viva sin nadie en el Equipo tampoco
suma a nadie y no se avisa. (2) La consulta lleva `asignaciones_libres al` dentro del
`NOT EXISTS`: en el `bd()` falso de los tests va **antes** del caso de
asignaciones o les devolvería las asignaciones. (3) ~~El selector de mes no
deja pasar del actual~~ Desde la v8.3.0, el selector llega hasta el último
mes con trabajo o asignación planificada (`ultimoMesConDatos` en
`informes.service`; `GET /informes/mensual` devuelve `ultimo_mes`). Un mes
futuro sale marcado `futuro: true` y la cabecera dice «mes futuro, solo
previsiones». El detalle del técnico lleva
columna «Previstas» y cifra arriba; el PDF, solo la cifra en el resumen.

**El backend manda recuentos, no porcentajes**; los porcentajes, el «por cada
100 servicios» y el color de la variación los saca `frontend/utils/informes.js`
(`METRICAS`, con `mejorSiBaja`). Así un mes archivado y uno en vivo se
comparan igual. Comparar contra un mes **sin servicios** da «—», no «+2».

**`informe_mensual` (v28): el informe se archiva ANTES de purgar.** La retención
borra asignaciones cerradas hace N meses, y a partir de la primera que borre de
un mes, el cálculo en vivo de ese mes miente. Por eso
`purgarAsignacionesAntiguas` busca primero los meses de TODAS sus candidatas
(`CONDICION_PURGA`, la misma que usa para borrar, agrupadas por hora para
situarlas en el mes español) y llama a `archivarMeses`, que guarda el JSON
completo de cada mes cerrado que no tenga fila. **Si falla, la pasada no purga
nada** (`bloqueada: true` en el resultado y un error en el log). Una fila
escrita no se recalcula nunca, y `obtenerInforme` la prefiere al cálculo en
vivo. Trampas:
- Se archiva un mes **solo cuando la retención va a tocarlo**, no cada mes.
  Hasta la primera purga la tabla está vacía, y es lo correcto.
- La retención está **encendida en PRO a 9 meses desde el 2026-12-08** (en local
  y PRE, apagada). La asignación más antigua de PRO era de 2026-09, así que la
  primera purga llega hacia junio de 2027 y hasta entonces ningún mes está a
  medio purgar. Antes de esa fecha, confirmar si el fichaje de la app es el
  registro de jornada oficial (art. 34.9 ET: 4 años): la purga se lleva las
  jornadas del servidor y solo quedan en los dumps de Drive. Si alguna vez se purgara sin este código, el primer archivo de
  ese mes ya saldría incompleto.
- `datos` lleva `version` (`VERSION_INFORME`). Si cambia la forma del JSON,
  se sube la versión y el frontend tiene que tolerar la vieja: un campo que
  falta se pinta «—» (`valorMetrica`).
- Cambiar `INICIO_TARDIO_MINUTOS` no reescribe los meses archivados: guardan
  su `umbral_min`, y la pantalla pinta el del mes que enseña.
- La llegada al servicio existe desde el 25/09/2026 (v26): los meses anteriores
  la dan baja, y la pantalla lo avisa.

El informe no lleva km: `km_inicio` casi nunca se teclea; medirlo exigiría anotar el cuentakilómetros al iniciar el servicio. → [Bitácora](BITACORA.md#informe-sin-km-a-proposito)

**Trabajos encadenados (v61).** Los tramos (`tramo_de`) no suman horas de asignación, ni
cierres, ni `sin_finalizar` (`analizarServicio` sale pronto, `minutos_servicio=null`); sí cuentan
`servicios`, `tardio` (contra su evento) y `sin_iniciar` (no emiten `sin_inicio_evento`). En
`acumular` no suman `finalizados`, fotos ni `con_llegada`: si sumaran, «cierres anticipados»
saldría 2 de 4 con solo 2 salidas cerradas. Sus horas de evento
van aparte y el detalle los muestra «dentro de TRB-…» bajo su raíz. `VERSION_INFORME` = 5.
El padre sin evento no entra en «Horas previstas».

**Trabajos de pruebas/formación (v74, 2026-12-21).** Sus asignaciones no entran
en el informe: ni horas (asignación, evento, previstas), ni puntualidad, ni flota,
ni la lista de «sin ambulancia». `SQL_SIN_FORMACION` (un `NOT EXISTS` sobre
`trabajos fm`) va en el `filtro` de `calcularInforme` —lo usan la consulta de
asignaciones y la de miembros— y en la de `detalleTecnico`, para que las sumas
del detalle sigan siendo las de la tabla. Trampas: (1) el alias es `fm` y no
`t…` a propósito: el `bd()` falso de los tests despacha por
`includes('FROM trabajos t')` y un `FROM trabajos tf` se lo comía. (2) Cambiar
la casilla después cambia el informe en vivo, pero **no un mes ya archivado**
(`informe_mensual`). (3) Un tramo encadenado mira la casilla de SU trabajo, no
la de la raíz; el encadenado la hereda del padre en el formulario. Los fichajes,
fotos y cierre funcionan igual que en uno real: solo el informe los ignora.


### 2.8 Facturas de proveedores y de mantenimiento (2026-10-04, 2026-10-12)

Pantalla `/facturas` (`pages/facturas/Facturas.jsx`) ← `services/facturas.service.js`
← `/facturas` (`facturas.controller.js`). Las facturas de Google Ads (y de
cualquier otro proveedor) se suben en PDF y se descargan desde la app. Solo
administrador y superadmin.

**Oculta para el resto (decisión del usuario, 2026-10-04: «no pueden ver ni la
ruta»).** No basta con negar el acceso: el resto de la plantilla no debe saber
que existe. Por eso, en tres sitios:
- **API:** `ocultarSinPermiso` (`roles.middleware.js`) en vez de `requirePermission`.
  Al que no es administración le da **el mismo 404 que una ruta inventada**
  (`Ruta no encontrada: GET /api/v1/facturas`), no un 403 con «Requiere rol».
  Se audita igual (`access_denied`, `entity_type: ruta_oculta`). Un token
  caducado sigue dando 401: es lo que hace refrescar la sesión del admin.
- **Flags:** ya no hay `menu_facturas` (retirado en la v56, §7); hasta la
  tanda 2 (2026-12-08) `FLAGS_OCULTOS` lo escondía a quien no era
  administración. Hoy `GET /features/active` devuelve lo activo sin filtrar.
- **Frontend:** la página se carga con `lazy()` en su propio fichero
  (`Facturas-*.js`) y está en `globIgnores` del precache de la PWA: la descarga
  solo quien la abre. A quien no es administración `ProtectedRoute` lo manda a
  la portada (`/`), igual que el `*` con una URL inexistente.
- Lo que no se puede tapar en una SPA: la cadena `/facturas` sigue en el código
  principal (rutas y menú) y el fichero `Facturas-*.js` se puede pedir por su
  URL si se conoce. No lleva datos: los datos los da la API, que dice 404.
- Test: clase **`oculta`** en `autorizacion-rutas.test.js`, probada con sin
  rol, técnico **y gestor** (404 idéntico al de una ruta inventada) y con
  administrador y superadmin (entran). Una sección nueva que deba ocultarse se
  clasifica ahí (no lleva flag: §7, regla de flags nuevos).

El buzón de facturas está apagado (FACTURAS_BUZON_ACTIVO=0 por defecto): Google no adjunta el PDF y su API no da facturas de pospago, así que se suben a mano. Lo preparado para un proveedor que sí adjunte: columna origen y UNIQUE (proveedor, numero). → [Bitácora](BITACORA.md#por-que-no-se-sacan-facturas-de-la-api-de-google-ads)

**Buzón de facturas (2026-10-04): `services/buzonFacturas.service.js`.** El
backend lee `facturas@vapss.net` (Hostalia) por IMAP y guarda solos los PDF
adjuntos con `origen = 'correo'`. Se enciende (hoy apagado, ver arriba) con `FACTURAS_BUZON_ACTIVO=1` y poniendo en el `.env` del
servidor (`/root/ambulancia/.env` en PRO) `FACTURAS_IMAP_USUARIO` y
`FACTURAS_IMAP_CONTRASENA`; el resto tiene valor por defecto en
`docker-compose.yml` (`.env.example` las documenta). `server.js` hace la
primera pasada a los 2 min del arranque y luego cada `FACTURAS_BUZON_MINUTOS`
(60). La pantalla enseña el estado de la última pasada (`GET /facturas/buzon`)
y un botón «Revisar ahora» (`POST /facturas/buzon/revisar`). Reglas y trampas:
- **Host `imap.servidor-correo.net`, no `imap.vapss.net`.** Los dos son la
  misma máquina de Hostalia (217.116.0.237), pero el certificado TLS es el
  compartido de Hostalia (`*.servidor-correo.net`): con `imap.vapss.net` la
  verificación da «hostname mismatch». Comprobado desde el servidor de PRO.
- **Solo lectura**: abre la carpeta con `readOnly`, no marca, no mueve, no
  borra. Cada pasada mira los últimos `FACTURAS_BUZON_DIAS` (45) días y se salta
  lo que ya está por (proveedor, número), con un SELECT previo para no llenar el
  log de `ER_DUP_ENTRY` cada hora. Da igual que alguien abra el correo a mano.
- **Solo remitentes de `FACTURAS_REMITENTES`** (por defecto `google.com`, y sus
  subdominios; `google.com.estafa.io` no vale). El buzón recibe correo de
  cualquiera. Se comprueba en el sobre (para no descargar) y otra vez en la
  cabecera parseada. **Y además la firma** (`firmaValida`): el From se
  falsifica gratis, y con él alguien podría colar un PDF como «Google Ads» o,
  peor, ocupar el número de una factura real para que la buena se descarte como
  «ya estaba». Se exige `dkim=pass header.d=<dominio permitido>` o `dmarc=pass
  header.from=<dominio>` en el **primer** `Authentication-Results`, el que pone
  el servidor de Hostalia al recibir (los de debajo los puede traer el correo).
  Lo descartado por esto se cuenta en `sin_firma` y la pantalla lo avisa.
  `FACTURAS_EXIGIR_FIRMA=0` lo apaga, solo si Hostalia no añadiera la cabecera.
- **`cliente.on('error')` es obligatorio.** Ya conectado, imapflow avisa de
  los fallos de red con un evento `error`; sin listener, ese evento lanza fuera
  de cualquier try y el `uncaughtException` de `server.js` hace `exit(1)`: un
  corte con Hostalia tumbaría la API entera.
- **Un adjunto que falla no para la pasada** (`errores`): si lo hiciera, ese
  correo bloquearía todos los de detrás en cada revisión. Por lo mismo,
  `numeroDe` recorta siempre a 64 (la columna) y, sin número a la vista, añade
  el día al nombre del fichero (dos «factura.pdf» no son la misma).
- **Lo que se deduce es heurístico** (`datosDeFactura`) hasta ver un correo
  real de Google: proveedor por el remitente (Google → «Google Ads», el mismo
  nombre que a mano, para que el UNIQUE case); número por el nombre del PDF
  (Google los llama por su número) o por el texto; importe por «Total/Importe»
  del texto, o NULL; **fecha = día en que llegó el correo**, no la de emisión
  (Google emite el último día del mes y avisa días después). Cuando llegue la
  primera, ajustar con el correo de verdad delante.
- Nunca lanza: devuelve un resumen (`ultima`) que vive en memoria; tras un
  deploy la pantalla dice «todavía no se ha revisado» hasta la primera pasada.
  Cron y botón a la vez comparten la misma pasada (`enCurso`).
- `GET /api/` (público) lista los grupos de la API: `/facturas` no sale, por
  lo mismo que la sección está oculta.
- La importación queda en `audit_logs` como `import_factura`, a nombre de
  «sistema (buzón de facturas)».
- `esPdf`, `importeValido` y `fechaValida` viven en `utils/facturas.utils.js`
  y los usan el controlador, el buzón y el lector. El controlador sigue
  cargando el buzón y el lector dentro de la función (`buzon()`, `lector()`)
  para no arrastrar imapflow/unpdf en cada arranque; ya no hay ciclo.
  **Trampa en los tests:** esa carga trae `imapflow` y `mailparser` (~0,5 s
  fuera de Jest), y la pagaba el primer test que entraba en
  `/facturas/buzon`; con toda la batería en paralelo, a veces pasaba de los
  5 s de Jest (`autorizacion-rutas.test.js`, «GET /facturas/buzon → entra»,
  2026-10-10). Ese test simula esas dos librerías, no el servicio: sigue
  corriendo el `estado()`/`configurado()` de verdad, sin red. Un test nuevo
  que llegue al buzón con el router real, igual. Se descartó subirle el
  timeout: solo esconde el coste, que crece con la carga de la máquina
  (0,3 s en reposo, 1,9 s con la CPU saturada).

**Subida a mano en dos pasos (2026-10-04, petición del usuario).** El popup
`SubirFactura` ya no pide todo de golpe:
1. **Elegir el PDF → «Siguiente».** `POST /facturas/leer` lo lee
   (`services/lectorFacturas.service.js`) y devuelve `{ con_texto, datos:
   { proveedor, numero, fecha_emision, importe }, duplicada }`. **No guarda
   nada**: ni fila, ni fichero temporal, ni auditoría.
2. **«Revisar los datos».** El formulario sale relleno; bajo cada campo dice
   «Leído del PDF, compruébalo» o «No está en el PDF, rellénalo a mano», y lo
   que falta y sigue vacío va en ámbar. Si (proveedor, número) ya está en la
   lista, lo avisa antes de que el backend dé el 409. Al guardar, **el PDF se
   vuelve a subir** con `POST /facturas` de siempre: son pocos KB y así no
   queda nada a medias en el servidor si se cierra el popup.

Trampas y porqués:
- **Todo se lee en el servidor, nada sale fuera.** Se descartó mandarlo a un
  servicio de IA/OCR: son facturas de la empresa y no hay clave ni presupuesto
  para eso. El precio: **un PDF escaneado (una foto) no tiene texto** y no se
  lee nada; el paso 2 lo dice («parece escaneado») y se rellena a mano. Los de
  Google y casi cualquier factura generada por un programa sí llevan texto.
- **Leer es una ayuda, no un requisito.** Si `/leer` falla por red o da 5xx,
  se pasa igual al paso 2, vacío, con el aviso. Solo un **400** (no es un PDF
  de verdad) se queda en el paso 1, porque `POST /facturas` lo rechazaría igual.

El texto del PDF se rehace por posición (renglones), agrupando por altura con tolerancia y ordenando por x, porque las facturas de Google guardan la tabla por columnas. → [Bitácora](BITACORA.md#lector-de-pdf-primera-version-no-leia-fecha-ni-importe)

- **Heurístico y conservador**: lo dudoso queda en null, porque un campo vacío
  salta a la vista y uno mal rellenado no. En concreto: la fecha solo con
  etiqueta («Fecha de factura/emisión/expedición», «Invoice date», un «Fecha:»
  suelto) y nunca la de vencimiento; el importe es el **mayor** de los renglones
  con «Total» que no sean subtotal/base/IVA/«pagado» (el último no vale: Google
  pone debajo «Total pagado 0,00»); el número tiene que llevar un dígito y no
  ser una fecha (`Fecha de factura: 30/09/2026` casaba con «factura:»).
- **Proveedor**: primero uno **ya guardado** que salga en el texto (se escribe
  igual y el UNIQUE detecta la repetida aunque el PDF lo ponga en mayúsculas);
  luego el alias Google → «Google Ads» (`ALIAS`, el mismo nombre que el buzón);
  luego «Proveedor:/Emisor:»; luego el primer renglón con forma de sociedad
  (S.L., S.A., Ltd…). **Nunca la propia empresa** (`FACTURAS_EMPRESA_PROPIA`,
  por defecto «vapss»), que también sale en la factura como cliente.
- **pdf.js con PDF de fuera**: `isEvalSupported: false` (CVE-2024-4367, JS
  desde una fuente del PDF), máximo 5 páginas y 15 s de tope. **El tope de
  tiempo no corta código síncrono** (ni las heurísticas ni partes de pdf.js),
  así que además: 20 000 trozos por página, 200 000 caracteres de texto y 300
  por renglón al buscar el total. La regex `IMPORTE` lleva límites a los lados
  y `\d{1,9}`: sin ellos, «total» seguido de una racha larga de dígitos era
  cuadrático y colgaba la API (revisión de código, 2026-10-04; hay test).
- El popup **no relee** con Atrás → Siguiente si el PDF es el mismo (pisaría
  lo corregido a mano); elegir otro PDF sí. Un 4xx de `/leer` (no es PDF, 413,
  404) se queda en el paso 1; solo red, 408, 429 o 5xx pasan al paso 2 vacío.
- `unpdf` **1.4.0 fijada**: las 1.5+ declaran `node >= 22`. Se fijó cuando
  el contenedor de PRO era `node:20-alpine`; desde 2026-10-22 es
  `node:22-alpine` y ya podría subirse (probada en 20 y 22). Carga pdf.js con un
  `import()` dinámico que Jest no soporta: en los tests se simula `unpdf`.
- El buzón **todavía no usa el lector** (sigue sacando los datos del correo y
  poniendo como fecha la de llegada). Con Google sin adjuntar PDF, solo
  importaría si se añade un proveedor que sí los adjunte.

**El PDF va dentro de la BD (`facturas.contenido`, MEDIUMBLOB), no en
`uploads/`.** `/uploads` se sirve estático y sin sesión (son las fotos; desde
v10.4.0 con firma caducable, pero quien tenga la URL la abre un día): una
factura ahí quedaría a una URL de cualquiera. **Desde el 2026-12-06 el PDF
no va en el dump diario** (era ~80 % de cada dump y Drive los guardaba
todos cada noche): el dump lleva las filas de `facturas` con `contenido`
vacío, y el script de backup saca cada PDF **una sola vez** a
`factura_<id>.pdf` y lo sube a Drive. Tras restaurar un dump hay que volver a
cargar los PDF desde ahí (`docs/BACKUPS.md` §1.2). Por eso una factura **no se
edita nunca** (se borra y se sube otra, con id nueva): si un día se pudiera
cambiar su PDF, la copia de Drive quedaría vieja. Son pocas y
pequeñas (~100 KB al mes); el tope de subida es el de siempre, 10 MB
(`UPLOAD.MAX_SIZE_BYTES`), y MEDIUMBLOB admite 16 MB. Trampas:
- **El listado nombra las columnas una a una** (`COLUMNAS`). Un `SELECT *` o
  un `f.*` arrastraría todos los PDF en cada carga de la pantalla.
- `fecha_emision` sale con `DATE_FORMAT`: un DATE leído con la sesión en UTC
  llega como Date a medianoche y se pintaría el día anterior.
- Que sea un PDF lo decide la cabecera del fichero (`%PDF-`, `esPdf`), no el
  mimetype que declara el navegador. Por eso `subirPdf` no lleva `fileFilter`:
  un `MulterError` con texto propio no sirve, porque su segundo argumento es el
  campo y no el mensaje.
- La descarga va por axios con el token y se entrega como blob (como los
  backups); un `<a href>` no llevaría `Authorization`. `Cache-Control:
  no-store`. El nombre del fichero (`Factura_<proveedor>_<numero>.pdf`) lo
  calculan igual `nombreDescarga` del controlador y de la página.
- Borrar es un `DELETE` de verdad (fila y PDF), para corregir una subida
  equivocada. Subir (`create_factura`) y borrar (`delete_factura`) quedan en
  `audit_logs`; descargar no.
- Sin edición: si un dato está mal, se borra y se vuelve a subir.

query() no vuelca BLOB ni textos largos al log (paramsParaLog: Buffer como [Buffer N B], textos recortados a 500); vale para cualquier BLOB futuro. → [Bitácora](BITACORA.md#query-volcaba-el-pdf-entero-al-log-en-un-duplicado)

- Tope del PDF: `PDF_MAX_BYTES` = `UPLOAD.MAX_SIZE_BYTES` (`MAX_FILE_SIZE_MB`; desde 2026-12-13 ya no es el de las fotos, que tienen el suyo), pero nunca más de 15 MB
  (MEDIUMBLOB son 16). Un multipart roto devuelve un mensaje de PDF, no de foto
  (`multipartRoto = 'pdf'`).

**Facturas de mantenimiento de vehículos (2026-10-12, petición del usuario).**
Las facturas del taller (revisiones, ITV, reparaciones) se suben desde la
**ficha del vehículo, pestaña Revisiones** (`VehicleHistory` → `TabRevisiones`)
y aparecen además en `/facturas`, apartado **«Mantenimiento vehículos»**.
- **Misma tabla, no una nueva** (v36): `facturas.vehicle_id` (NULL = de
  proveedor) y `facturas.revision_id` (opcional: de qué revisión). Así heredan
  todo lo de arriba sin repetirlo: PDF en la BD, lector en dos pasos, UNIQUE
  (proveedor, número), auditoría, descarga con token. La pantalla separa los
  apartados por `vehicle_id`; el de Proveedores ya no enseña las de
  mantenimiento.
- **Solo administración, también en la ficha.** El gestor gestiona revisiones
  pero **no ve nada de facturas** en la ficha (ni el botón, ni las filas, ni
  pide la lista): la sección sigue oculta para él, como decidió el usuario el
  2026-10-04. La ficha lo decide por rol (`isAdmin() || isSuperAdmin()`), no por
  el flag `menu_facturas` (retirado, §7), igual que el backend; el enlace
  «Ver las facturas de este vehículo en Facturas →» también va por rol.
- **Reglas del backend** (`errorMantenimiento`): `revision_id` exige
  `vehicle_id`; el vehículo tiene que existir y no estar borrado; la revisión
  tiene que ser **de ese vehículo** (si no, 422). Los ids se validan como texto
  (`idOpcional`) antes de tocar la BD.
- **FK:** el vehículo con `RESTRICT` (el borrado de vehículos es lógico y una
  factura no debe quedarse huérfana ni pasar a «de proveedor»); la revisión con
  `SET NULL`: borrar una revisión mal anotada deja la factura en el vehículo,
  «Otras facturas de mantenimiento», y el aviso de borrado lo dice.
- **Vehículo dado de baja:** el listado quita el sufijo `__del_<id>` de la
  matrícula (`SUBSTRING_INDEX`) y marca `vehiculo_borrado`; la pantalla pone
  «dado de baja». No se puede subir una factura nueva a un vehículo borrado.
- **El popup es el mismo** (`components/facturas/SubirFactura.jsx`, sacado de
  `Facturas.jsx`): con `vehiculo` dice de qué ambulancia es, añade el selector
  «Revisión que factura» (preseleccionada si se abrió desde una revisión) y no
  sugiere «Google Ads». **Desde la ficha se carga con `lazy()`** y su chunk
  (`SubirFactura-*.js`) está en `globIgnores`, como `Facturas-*.js`: el resto
  de la plantilla no se lo baja al móvil. Lo que comparten la pantalla, el
  popup y la ficha (`fmtEuros`, `fmtTamano`, `nombreDescarga`,
  `TIPO_REVISION_LABELS`) está en `utils/facturas.js`.

La ficha carga las facturas en su propio efecto, no en el de vehículo/incidencias/revisiones, para que el cambio de veFacturas no vuelva a pedir la ficha entera. → [Bitácora](BITACORA.md#carga-de-facturas-en-la-ficha-efecto-propio)

- Desde la ficha no se borra ni se edita: se descarga. Borrar, en `/facturas`.
- El apartado y los filtros de `/facturas` van en la URL (`?apartado=mantenimiento&vehiculo=<id>&anio=&proveedor=`,
  `useEstadoEnUrl`): desde la tabla se salta a la ficha del vehículo y «atrás»
  vuelve igual.

### 2.10 Almacén de material (2026-11-18)

Pantalla `/almacen` (`pages/almacen/Almacen.jsx` + popups en
`components/almacen/FormulariosAlmacen.jsx`, lógica pura en `utils/almacen.js`)
← `services/almacen.service.js` ← `/almacen` (`almacen.controller.js`). Sustituye
al AppSheet «AmbulanciaDB» (una hoja de Google con Productos, Stock y
Movimientos) que usaba la empresa desde junio de 2026.

**Quién: solo administración, y oculto para el resto** (decisión del usuario,
2026-11-18: «solo ha de ser visible por los administradores»). Mismo patrón que
Facturas (§2.8), en los tres sitios: `ocultarSinPermiso` en
`almacen.routes.js` (el flag `menu_almacen` se retiró en la v56, §7), y `lazy()` +
`globIgnores` (`Almacen-*.js`). El gestor recibe 404 y no ve el flag
(comprobado en local).

**Modelo (v44):** `material_productos` (catálogo: nombre, presentación libre,
tipo producto|medicación, stock mínimo, `activo`) → `material_lotes` (producto +
caducidad; NULL = no caduca) → `material_movimientos` (`cantidad` **con signo**:
+ entra, − sale; tipo entrada | salida_ambulancia | salida_otros | descarte |
ajuste). Porqués y trampas:
- **El stock no se guarda**: es `SUM(cantidad)` de los movimientos del lote
  (`STOCK_LOTES` en el controlador). Así cada cifra se explica con su historial
  y no hay contador que descuadrar; es lo mismo que hacía el AppSheet. Con
  unos pocos miles de movimientos la suma es instantánea; si algún día pesa, se
  cachea, pero la fuente sigue siendo la suma.
- **Una salida nunca deja un lote en negativo**: la transacción bloquea el
  lote (`FOR UPDATE`) antes de sumar, y da 409 «De ese lote solo quedan N».
  Una entrada bloquea el producto, para que dos entradas a la vez con la misma
  caducidad no creen dos lotes iguales; si ya hay lote con esa caducidad, se
  suma a él. **Los negativos que hay vienen del AppSheet** (lotes con más
  salidas que entradas): la pantalla los marca (⚠ y filtro «Descuadrados») y
  se arreglan con un **recuento**, que cuenta la estantería y apunta un
  `ajuste` por la diferencia. Nada se borra ni se edita: corregir es apuntar.
- **Recuento del producto entero** (`POST /productos/:id/recuento`, botón
  «Recuento» de la cabecera de la ficha, `RecuentoProductoForm`): una casilla
  por lote, todo en una transacción. Existe porque un negativo casi nunca es
  «faltan»: en el AppSheet se sacó de un lote apuntando otro, y el otro está
  inflado; cuadrar solo el rojo deja el otro mal. Casilla en blanco = no
  contado, **no** 0 (no se toca). «Otra caducidad» crea el lote con un ajuste;
  si esa fecha ya tiene lote, el backend da 409 («cuéntalo en su fila») y el
  formulario, antes, la convierte en la cuenta del lote si está vacío (los
  vacíos van plegados y si no, no habría forma de contarlos). Bloquea el
  producto (`FOR UPDATE`) por los lotes nuevos; un lote de otro producto da 409.
  Una sola fila de auditoría `recuento_material_producto` con el detalle.

Las ambulancias no tienen inventario **de material**: una salida solo dice a cuál fue (vehicle_id). La **medicación** sí lleva stock por ubicación (ambulancias y Enfermería), desde el 2026-12-07: §2.13. Descartado de forma definitiva; para subir un commit suelto a master, cherry-pick, no merge de SHA. → [Bitácora](BITACORA.md#inventario-por-ambulancia-hecho-y-descartado)

- **Consumo en el cierre de la asignación (v45, 2026-11-19; sustituido en la
  v67).** El buscador de productos del catálogo en el paso «Material
  utilizado» (`MaterialGastado.jsx`, `utils/materialGastado.js`, `GET
  /asignaciones/catalogo-material`) **ya no existe**: el material va en texto
  libre por tandas (abajo). Lo que queda: la tabla `asignacion_material` con
  lo apuntado hasta la v67, y `services/materialGastado.service.js`
  (`normalizarItems`/`textoMaterial`) **solo para PWAs viejas** que aún
  manden `material_items` al finalizar. No resta stock del almacén (ese
  material salió al cargar la ambulancia). → [Bitácora](BITACORA.md#gasto-durante-el-servicio-v67)

#### Gasto durante el servicio (v67, 2026-12-20, v14.0.0)

Todos los de la ambulancia (conductores y equipo) apuntan **durante el
servicio y en varias tandas** el material gastado (texto libre) y la
medicación o los sueros **de esa ambulancia**. Lo ven todos los de la
ambulancia y el coordinador; al cerrar, el conductor lo revisa y puede
añadir más. Plan y maquetas aprobados el 2026-12-19 (fuera de git:
`docs/planes/material-durante-servicio.md`).

- **Tablas.** `asignacion_gasto_tandas` (una por «Guardar»: `material` TEXT,
  `momento` `servicio|cierre`, `cliente_id` UUID, `apuntado_at` del móvil,
  `editado_at/por`) y `asignacion_medicacion` (líneas de la tanda: lote,
  medicamento, **caducidad copiada**, cantidad, `movimiento_id` del `uso`, y
  al quitarla `quitada_at/por` + `ajuste_id`). `medicamentos.es_suero` (la
  migración marca los que se llaman «suero»; casilla en el catálogo de
  Medicación).
- **Solo la medicación y los sueros se cuentan y restan stock** (movimiento
  `uso` con notas `Asignación #id`, §2.13). El material es texto: no se suma
  ni se descuenta. Quitar una línea **no la borra**: la marca quitada y
  apunta un `ajuste` de vuelta enlazado con `relacionado_id` al `uso`.
- **Permisos** (`services/gastoServicio.service.js`): apuntar, corregir el
  texto y quitar medicación = `rolEnAsignacion` (responsable **o personal**,
  §6.1) o `MANAGE_TRABAJOS`; ver = eso o coordinador del trabajo (§6.2;
  decisión del usuario: el coordinador solo mira, salvo en la ambulancia en
  la que va). Solo con la asignación iniciada y sin finalizar (409). Los
  tramos encadenados no apuntan: va en la raíz (400).
- **Medicación disponible:** `GET /:id/medicacion-disponible` da los lotes
  con stock > 0 de la ubicación de la ambulancia **sin caducados** (decisión
  del usuario); `motivo` = `sin_ambulancia`, `no_es_ubicacion` o
  `sin_cargar` si no hay lista. Los sueros salen en su desplegable aparte.
- **Caducidad:** al marcar un lote, aviso ámbar «Comprueba que la caducidad
  del que has administrado es MM/AAAA»; con medicación, hoja «Revisa las
  caducidades» con casilla obligatoria. El backend exige
  `caducidades_revisadas: true` (400). La fecha se enseña MM/AAAA, como el
  envase.
- **Sin cobertura (decisión del usuario):** `utils/colaGasto.js`. «Guardar»
  siempre encola (`localStorage` por usuario, `gastoPendiente:<id>`) y luego
  envía; reintenta en `online`, `visibilitychange`, al abrir la asignación y
  cada 30 s (`instalarColaGasto` en `main.jsx`). **Idempotente por
  `cliente_id`** (UNIQUE con la asignación): si llegó y se perdió la
  respuesta, el reenvío da 200 `ya_registrada` sin restar dos veces. Sin
  respuesta/401/408/429/5xx se reintenta; otro 4xx la deja «rechazada» en
  rojo con «Corregir»/«Descartar». La lista de medicación se guarda en el
  móvil para apuntar sin red (los «quedan» descuentan lo encolado).
  Corregir y quitar necesitan red. Cerrar sesión con tandas en cola avisa
  («Hay material sin enviar») y, si se sale igual, se borran.
- **Cierre:** paso «Material utilizado» = `PasoMaterialCierre.jsx`. Sin
  tandas, la pregunta de siempre (No → «Sin gasto de material»; Sí → una
  tanda `momento=cierre`). Con tandas, la revisión editable + casilla «He
  revisado…». No deja seguir con tandas pendientes o rechazadas. El cuerpo
  lleva `gasto_revisado`. **El texto `material_usado` lo monta el servidor**
  con las tandas (`utils/gastoTexto.utils.js`, espejo en
  `frontend/src/utils/gastoServicio.js`, vigilado por
  `scripts/espejos.test.mjs`), así la ficha, el historial y Reposición
  (§2.11) lo ven igual que antes.
- **Trampas:** (1) Concurrencia: orden de bloqueo **fila de la asignación
  (`FOR UPDATE`) y luego los lotes por id**; finalizar relee las tandas con
  `FOR SHARE` ya con la asignación bloqueada: si alguien apuntó entre la
  revisión y «Finalizar» da 409 y la pantalla vuelve al paso. Corregir el
  texto (PUT) y quitar (DELETE) también bloquean la asignación y rehacen la
  comprobación dentro. `bloquearLoteMed` suma con `FOR SHARE` (lectura
  actual): con dos lotes en una tanda, la foto de REPEATABLE READ no veía el
  `uso` de otra transacción y el stock podía quedar negativo. (2) La
  pregunta No/Sí se enseña mientras carga: si había tandas y se pulsa «No»,
  el backend da 409 (`num_tandas_gasto` en `getAsignacionCompleta`). (3) PWA
  vieja con tandas y sin `gasto_revisado` → 400 «actualiza la app».
  (4) `apuntado_at` del móvil solo se acepta entre el inicio real y ahora +
  5 min; si no, la hora de llegada. (5) `useGastoAsignacion` lee el usuario
  del almacenamiento, no de `useAuth` (mismo usuario que la cola), y recarga
  si la cola baja sola (reintento en segundo plano); su `vivo` se reactiva al
  montar (StrictMode de dev desmonta y vuelve a montar: sin eso la tarjeta no
  salía nunca en local). (6) Una llamada a
  `enviarPendientes` durante otra pasada espera y hace la suya: la otra leyó
  la cola antes. (7) Hueco conocido: una PWA anterior a v14 que cierra sin
  `gasto_revisado` mientras alguien apunta por primera vez puede dejar ese
  `uso` fuera de `material_usado` (el stock sí está bien).
- **Pantallas:** `TarjetaGasto` en `AsignacionDetalle` (en curso y cerrada,
  «Revisado y cerrado por X»; oculta el bloque viejo de `material_usado` si
  hay tandas); en `TrabajoDetail`, `GastoAmbulancia` bajo cada ambulancia y
  con el trabajo cerrado `ResumenGastoTrabajo` (total de medicación de todas;
  `components/trabajos/GastoTrabajo.jsx`, **un GET por ambulancia**). Sin
  push al coordinador (decisión del usuario). Auditoría `gasto_apuntado`,
  `gasto_texto_corregido` (antes/después), `gasto_linea_quitada`.
- **Filtros de la vista Movimientos (2026-11-19).** Chips de tipo: Todos,
  Entrada, Salida, Descarte, Recuento (= `ajuste`). Con «Salida» aparece una
  segunda fila: Todas, A ambulancia (+ desplegable de ambulancia), A enfermería
  y A otro sitio (+ caja de texto). En la URL: `tipo`, `destino`, `ambulancia`,
  `buscar` (`useEstadoEnUrl`; la caja con `useBuscadorEnUrl`, 400 ms). Lo
  traduce `filtroMovimientos`/`paramsMovimientos` de `utils/almacen.js`.
  Backend `GET /almacen/movimientos?tipo=salida&destino=ambulancia|enfermeria|otros&vehicle_id=&buscar=`.
  Porqués y trampas:
  - **«Salida» son `salida_ambulancia` + `salida_otros`, no el descarte**: el
    descarte tiene su chip.
  - **Enfermería no es un tipo ni una columna**: es una `salida_otros` cuyo
    `destino` (texto libre) contiene «enfermer» (`ES_ENFERMERIA` en el
    controlador; la colación `utf8mb4_unicode_ci` ya ignora mayúsculas y
    tildes). Lo que hay en los datos del AppSheet es «Botiquin enfermeria».
    Por lo mismo, «A otro sitio» es `salida_otros` **sin** las de enfermería:
    las dos opciones no se solapan y suman todas las salidas a otro sitio. Si
    algún día hay un destino «enfermería» de verdad en el formulario de
    salida, este LIKE se sustituye por él.
  - Las salidas a ambulancia importadas cuyo destino no casó con la flota
    tienen `vehicle_id` NULL: salen en «A ambulancia · Todas», no en una
    ambulancia concreta.
  - `buscar` va con `?` y con `\ % _` escapados (`escaparLike`): «50%» busca
    «50%», no «50 y lo que sea».
  - El backend da 400 con combinaciones que no casan (destino con otro tipo,
    `vehicle_id` sin «A ambulancia», `buscar` sin «A otro sitio»); el
    frontend nunca las manda porque `filtroMovimientos` descarta lo que no
    cuelga de lo elegido, y cambiar un chip borra los de debajo.
  - Enlaces viejos con `tipo=salida_ambulancia|salida_otros` siguen valiendo
    (el backend acepta los tipos exactos y el frontend los traduce al filtro
    nuevo).
- Corregir una caducidad mal apuntada: `PUT /lotes/:id`; 409 si ya hay otro
  lote del producto con esa fecha (serían dos iguales).
- Un producto que ya no se usa se **retira** (`activo = 0`): deja de salir y
  no admite entradas, pero conserva su historial. Un nombre repetido entre
  activos da 409 al crear o reactivar (el import sí deja el duplicado que trae
  la hoja: «Máscarilla/Mascarilla laringea 4»).
- `codigo_origen` (UNIQUE) en las tres tablas es el id del AppSheet; NULL en lo
  dado de alta en la app.
- Auditoría: `create_material_producto`, `update_material_producto`,
  `update_material_lote`, `material_movimiento`, `recuento_material`,
  `recuento_material_producto` (en
  `ACTION_LABEL` de `AdminPanel`).
- «Caduca pronto» = 60 días (`CADUCA_PRONTO_DIAS`, solo en el frontend). Los
  avisos por push y en Alertas son la fase 2, sin hacer.

**Importación del AppSheet: `backend/scripts/importar-almacen.js <carpeta>
[--aplicar]`**, con la lógica en `services/importacionAlmacen.service.js`. La
carpeta lleva los tres CSV (Google Sheets → Archivo → Descargar → CSV, una vez
por pestaña; el nombre del fichero tiene que contener Productos, Stock y
Movimientos). **Los CSV llevan emails: nunca dentro del repo.** Sin
`--aplicar` es un ensayo dentro de una transacción que se deshace, y enseña el
informe de lo descartado. Se puede repetir: actualiza por `codigo_origen` y
borra los movimientos importados que ya no estén en la hoja (lo apuntado en la
app no lo toca). En PRO se lanzaría dentro del contenedor del backend
(`docker cp` de la carpeta y `docker exec … node scripts/importar-almacen.js`).
Lo que tiene la hoja (visto el 2026-11-18) y cómo se trata:

La importación casa lotes por producto y caducidad de las columnas (nunca por la clave IDStock), el destino con alias o matrícula de la flota (incluso borradas), el usuario por email normalizado, y las fechas pasan por instanteEnEspana. → [Bitácora](BITACORA.md#particularidades-de-la-hoja-del-appsheet-importada)

> **Botiquines (v68, §2.15).** `material_movimientos.tipo` suma `salida_botiquin` y `devolucion_botiquin` (+ `botiquin_id`); en Movimientos, «Salida» incluye `salida_botiquin` y el destino «A botiquín» filtra por ellos. `STOCK_LOTES` y `bloquearLote` viven ahora en `services/material.service.js`. El gasto durante el servicio admite origen botiquín (`asignacion_gasto_tandas.botiquin_id`, `asignacion_botiquin_material`, `DELETE /asignaciones/:id/gasto/botiquin/:lineaId`): no resta del almacén, resta del botiquín.

### 2.11 Reposición del material gastado (2026-11-30, v48, v8.0.0)

Pantalla `/reposicion` (`pages/reposicion/Reposicion.jsx`, lógica pura en
`utils/reposicion.js`) ← `services/reposicion.service.js` ← `/reposicion`
(`reposicion.controller.js`). Cada cierre de asignación que **gastó material
de la ambulancia** sale como pendiente, con la ambulancia en grande (lo
importante: es la que hay que rellenar), el texto que escribió el equipo, el
trabajo (enlace a `/trabajos/:id?ver=<asignación>`) y el equipo, hasta que
alguien pulsa «Repuesto». En el menú, «Reposición» lleva un contador rojo con
los pendientes. Petición del usuario del 2026-11-30.

**Orden: el más reciente primero** en los dos apartados (pendientes por
`finalizado_at DESC`, repuestos por `material_repuesto_at DESC`), lo ordena el
controlador; el front no reordena. Al principio los pendientes iban del más
antiguo al más nuevo y el usuario pidió invertirlo (2026-12-03, v8.1.1).

**Quién:** administradores y gestores (y superadmin). Oculta para el resto
(404, como Facturas, pero con el gestor dentro). Flag `menu_reposicion`
(v48), retirado en la v56 (§7): hoy solo decide el rol.

**Cómo se sabe si hubo gasto: `asignaciones_libres.gasto_material` (v48)**,
1/0, NULL sin cerrar. Lo pone `finalizarAsignacion` con
`huboGastoMaterial(texto, nProductos)` de `backend/src/utils/gastoMaterial.js`.
Porqués y trampas:
- El usuario planteó dos opciones: un «No hubo gasto» obligatorio en el cierre,
  o interpretar los textos. **La primera ya existía** desde la v7.2.1: el
  paso «Material utilizado» pregunta No / Sí y el «No» guarda el texto exacto
  «Sin gasto de material» (§2.10). Pero antes el campo era libre y una PWA
  vieja en caché aún puede mandarlo libre, así que se hacen las dos: con
  productos del almacén siempre es gasto; si no, se interpreta el texto.
- **El clasificador parte el texto en trozos** (líneas, puntos, comas, «;»)
  y hay gasto si algún trozo no es un «no he gastado» («Nada», «Sin gastos»,
  «0 material», «No hay que reponer»…) ni un comentario sin material
  (recuentos de asistencias/traslados, «Día 12», limpieza, repostaje). Se
  afinó con los cierres reales de PRO a 2026-11-30. Los textos
  reales van en `__tests__/unit/utils/gastoMaterial.test.js`.
- **Ante la duda, gasto.** «Escrito por chat», «Enviado por privado» o
  «Material sin reponer» salen como pendientes: un aviso de más cuesta un
  clic; uno de menos, una ambulancia que sale sin material.
- **Se guarda, no se calcula al leer**: el contador del menú es un COUNT con
  índice (`idx_asig_reposicion`) y se pide en cada cambio de pantalla de
  gestión y cada 2 min (`usePendientesReposicion` en `Sidebar.jsx`). Al
  marcar, la respuesta trae el recuento nuevo y el servicio lo emite por
  `window` (`EVENTO_REPOSICION`) para que el menú no espere.

Lo cerrado antes del 2026-11-19 va como repuesto (material_repuesto_por NULL, «Anterior a esta pantalla»); si cambia el clasificador, los cierres viejos no se reclasifican solos. → [Bitácora](BITACORA.md#la-v48-clasifico-los-cierres-anteriores)

- **Red del despliegue:** un cierre que haga el backend viejo entre la
  migración y el arranque del nuevo se guarda sin `gasto_material`. Por eso
  el contador y la lista de pendientes clasifican antes, al vuelo, cualquier
  `finalizada` con `gasto_material IS NULL` (`clasificarSinMarcar`).
- **Los patrones «neutros» van anclados con `$`** (revisión en frío,
  2026-12-01): «Se hace limpieza y se gastó 1 suero» tiene que ser gasto. Y
  «no hay material» no cuenta como «sin gasto»: suele decir que falta.

**Marcar:** `material_repuesto_at` + `material_repuesto_por` (v48), con
la condición en el WHERE (dos clics a la vez no pisan quién lo marcó).
«Deshacer» en la pestaña «Repuestos» (los últimos 100) lo devuelve a
pendientes. Auditoría: `material_repuesto` y `material_repuesto_deshecho`
(en `ACTION_LABEL` de `AdminPanel`). No toca el stock del almacén ni
`asignacion_material`: es solo la marca de que alguien rellenó la
ambulancia.

#### Faltas de la revisión (v51, 2026-12-06, v9.1.0)

Continuación de la revisión de material (§6.1, v50). Petición del usuario:
«una forma de ver qué trabajo ha indicado que falta material, y una forma de
desactivar la alerta cuando el material sea repuesto». Es el bloque **«Falta
en la revisión»** de esta misma pantalla, encima del de gasto en cada apartado
(`TarjetaFalta` en `Reposicion.jsx`): una tarjeta por revisión (inicio o fin)
con `faltan > 0` sin reponer, con la ambulancia en grande, el momento, lo que
faltaba, la nota, quién revisó y el trabajo (`/trabajos/:id?ver=<asignación>`;
sin trabajo, `/asignaciones/:id`). Endpoints en §2.2.
- **Por qué aquí:** es donde administración ya mira qué hay que reponer y ya
  tenía el patrón «Repuesto» / «Deshacer». El contador del menú suma las dos
  cosas (`contarPendientes`: cierres con gasto + revisiones con faltas, dos
  COUNT; `pendientes` sigue siendo un solo número).
- **Por qué a mano y por revisión:** `asignacion_revisiones_material.repuesto_at`
  / `repuesto_por` (v51, índice `idx_rev_mat_pendiente (faltan, repuesto_at)`).
  Una revisión de fin completa **no** quita sola lo que faltaba al empezar:
  nadie ha repuesto nada por el mero hecho de volver a mirar. La marca va con
  la condición en el WHERE (dos «Repuesto» a la vez no pisan quién lo marcó),
  igual que la del gasto. «Deshacer» en «Repuestos» (los últimos 100).
- **La marca solo toca la alerta, no la revisión:** esta sigue siendo
  evidencia. La ficha de la asignación enseña la revisión entera y añade
  «Repuesto por X el …» (verde) o «Pendiente de reponer» (ámbar) si hubo faltas.

listVehicles.material_faltan, material_faltas y asignaciones_falta_material cuentan solo faltas sin reponer (rm.repuesto_at IS NULL); las asignaciones borradas no cuentan. → [Bitácora](BITACORA.md#la-v51-sustituye-el-criterio-de-vehiculos-de-la-v50)

- Auditoría: `falta_material_repuesta` y `falta_material_repuesta_deshecha`
  (`entityType 'asignacion'`, `entityId` = asignación, `details` con vehículo,
  momento y `revision_id`; en `ACTION_LABEL` de `AdminPanel`). El push de la
  v50 no cambia.
- **Trampa:** los ids de las dos listas son de tablas distintas (asignación en
  el gasto, revisión en las faltas); `Reposicion.jsx` los distingue al marcar
  `ocupado` y al quitar la tarjeta. El filtro por ambulancia vale para las dos.

#### «Descartar» y faltas repetidas (v59, 2026-12-07, v10.9.0)

Petición del usuario: un botón «Descartar» junto a «Repuesto», y que si una
ambulancia reporta al finalizar exactamente lo mismo que faltaba al iniciar,
salga un solo aviso.
- **Descartar = repuesto + marca:** usa las mismas `*_repuesto_at` /
  `*_repuesto_por` y además `asignaciones_libres.material_descartado` /
  `asignacion_revisiones_material.descartado` (v59, 0/1). Así todo lo que
  mira «pendiente» (contador, `listVehicles`, ficha de la asignación) sigue
  leyendo solo `repuesto_at IS NULL` y no hubo que tocarlo. En «Repuestos»
  sale «Descartado por X»; «Deshacer» (el mismo DELETE) pone la marca a 0.
  La ficha de la asignación (`ResumenRevisionMaterial`, con `descartado` de
  `revisionesDe`) dice «Descartado por X el …» en gris (v10.10.2). Auditoría: `material_descartado`,
  `falta_material_descartada`.
- **Faltas repetidas: se agrupan en el front** (`agruparFaltas` en
  `utils/reposicion.js`), no en el backend: la revisión de inicio y la de fin
  de la misma asignación se juntan si los nombres de lo que faltaba son
  exactamente los mismos (sin orden) y están en el mismo estado. Una tarjeta
  («Al iniciar y al finalizar», con la nota y quién revisó al final debajo) y
  la acción se manda una vez por revisión; si la segunda falla, la primera
  sale igual de la lista y la otra queda sola. El contador de la pestaña
  cuenta tarjetas, y **el del menú también** (v10.10.1): `contarPendientes`
  no suma la revisión de fin si repite la de inicio (`ES_FALTA_REPETIDA`,
  GROUP_CONCAT ordenado de lo no presente en las dos). **Trampa:** si se
  cambia el criterio de juntar, hay que cambiarlo en los dos sitios
  (`agruparFaltas` y `ES_FALTA_REPETIDA`).


**Botiquines (v68).** `GET /reposicion/botiquines` da una tarjeta por
(asignación finalizada, botiquín) con gasto, **separada** de la de la ambulancia:
el botiquín en grande, «En <ambulancia> · <trabajo>», cierre y quién cerró,
líneas «3 × Gasas · cad. 05/2028» y los textos. La marca vive en
`asignacion_botiquines` (`repuesto_at/repuesto_por/descartado`) y la pendiente se
calcula al leer con `WHERE_BOTIQUIN` (exportada de `services/botiquines.service.js`);
**la marca no toca stock**: reponer de verdad es «Añadir del almacén» en la ficha
del botiquín (enlace «Reponer desde el almacén →», solo con `gestionar_botiquines`).
El contador del menú (`contarPendientes`) suma **tres** cosas (gasto, faltas,
botiquines). En `Reposicion.jsx` es una tercera carga de `Promise.allSettled`
(`errorBotiquines` + Reintentar) y las claves de `ocupado` llevan prefijo `b`
(los ids de las tres listas son de tablas distintas). El filtro por ambulancia
y su contador incluyen estas tarjetas. Una asignación con gasto solo de botiquín
no sale en el bloque de la ambulancia: `material_usado` no lleva lo del botiquín.
### 2.9 Mantenimiento cada 15.000 km (2026-10-12)

Petición del usuario: el mantenimiento toca cada 15.000 km, se avisa como la
ITV/ITS, y si el taller dice «aún no hay nada que hacer, vuelva en 5.000 km»,
administración/gestión cita el siguiente a 5.000 y **ese pasa a ser la
referencia** del siguiente (cuenta desde ahí, no desde los múltiplos de 15.000).

- **Una sola referencia: `vehicles.km_proximo_mantenimiento`** (v37): a cuántos
  km toca el siguiente. Las alertas solo miran esta columna, nunca las
  revisiones. NULL = sin referencia (vehículo sin km).
- **Quién la mueve** (`utils/mantenimiento.utils.js`):
  1. Una **revisión de tipo `mantenimiento`** (`createRevision`/`updateRevision`):
     guarda `km` (los del vehículo al hacerla; por defecto los actuales) y
     `km_proximo` (por defecto `km + 15.000`; el formulario pide «dentro de
     cuántos km», 15.000 de serie) y pasa `km_proximo` al vehículo
     (`aplicarProximoMantenimiento`). **Solo si es la más reciente** por
     `fecha_revision` (empate: id mayor): anotar a posteriori uno del año
     pasado no mueve la referencia hacia atrás. Rechaza un próximo ≤ los km de
     la revisión (400). Los demás tipos no guardan km, y si una revisión deja de
     ser mantenimiento se le vacían. **Al editarla, solo vuelve a pasar el
     próximo al vehículo si ese próximo cambia** (o pasa a ser mantenimiento):
     el formulario lo reenvía siempre, y tocar la descripción o el coste
     deshacía el ajuste hecho a mano en la ficha después (lo pilló la revisión
     de código del 2026-10-12). El próximo en blanco al editar vuelve al de
     serie (`km + 15.000`), igual que al crear. Borrar la revisión, o que deje de
     ser mantenimiento, **no** devuelve el vehículo a la anterior: se corrige a
     mano en la ficha. Editar y borrar una revisión quedan en la auditoría
     (`update_revision` con los campos tocados y, si movió el vehículo, su
     nuevo `km_proximo_mantenimiento`; `delete_revision` con lo que era, porque
     después ya no se puede consultar). Borrar es solo de administración
     (`requireAdmin`): la ficha esconde «Eliminar» al gestor (`puedeBorrar`),
     que antes lo veía y recibía un 403.
  2. **A mano**: campo «Próximo mantenimiento (km)» en el Resumen de la ficha y
     en `VehicleForm`. En blanco viaja como `null`, que con los km en el mismo
     guardado significa **recalcular** (ver 3).
  3. **Relleno automático** si está vacía: la primera lectura de km > 0 la fija
     al siguiente múltiplo de 15.000 por encima (32.000 → 45.000; 45.000 justo →
     60.000). Lo hace `SQL_FIJAR_PROXIMO_MANTENIMIENTO`, metido en **todo UPDATE
     que escribe `kilometros_actuales`**: `updateVehicle`,
     `finalizarAsignacion` (los dos del v25 en `trabajos.controller` se retiraron);
     `createVehicle` lo hace en JS con
     `siguienteMultiplo`. v37 rellenó así los vehículos que ya tenían km.
- **Trampa del SQL de relleno:** va **después** de `kilometros_actuales = ?` en
  el mismo `SET` y lee la columna ya cambiada: en un UPDATE de una sola tabla
  MySQL evalúa las asignaciones de izquierda a derecha. Moverlo delante lee los
  km viejos. Y en `updateVehicle` el valor a mano va **antes** que el relleno,
  para que el `COALESCE` vea el `NULL` recién puesto.
- **Por qué un km 0 no rellena:** `kilometros_actuales` entra a 0 por defecto y
  casi siempre es «no anotado»; fijar 15.000 a una ambulancia de 230.000 reales
  avisaría de «pasado 215.000 km» en cuanto se corrigiera.
- **Alertas** (`listAlertasVehiculos`): tipo `mantenimiento` cuando faltan
  `MANTENIMIENTO_AVISO_KM` (2.000) o menos, **sin mirar el horizonte en días**.
  Lleva `km_objetivo`, `km_actuales`, `km_restantes` y `dias_restantes: null`.
  Orden: vencidas (días < 0 o km ≤ 0) primero, luego las de fecha por días y al
  final las de km por km (no se comparan entre sí). En el frontend
  (`vehicleAlerts.js`) los umbrales de km son cadenas (`km500`, `km1000`,
  `km2000`) para que la clave de descarte no choque con los de días, y los textos
  salen de `tituloAlerta`/`venceAlerta`/`margenAlerta`, que usan la tarjeta
  flotante y `/alertas` (KPI «Mantenimiento ≤ 2.000 km», `?umbral=km`, filtro
  de tipo). Las ve el mismo público que la ITV: administrador y superadmin.
- **Push a 500 km** (2026-10-14, petición del usuario): cuando al mantenimiento
  le quedan `MANTENIMIENTO_PUSH_KM` (500) o menos, `vigilancia.revisarMantenimientoKm`
  (tercera pasada del tick de un minuto de `server.js`) manda un push a
  administración —administrador y superadmin, el mismo público que la alerta,
  vía `push.notificarAdministracion`/`notificarRoles`—. Si un cierre con muchos
  km lo deja ya pasado, el texto dice «vencido» y cuánto se ha pasado.
  En el perfil, «Avisos en este dispositivo» lo anuncia solo a ese público
  (`AvisosPush`, §2.5); el aviso abre `/vehiculos/:id?tab=revisiones` y, con la
  sesión caducada, el login devuelve a esa pestaña (`utils/destinoLogin.js`, §3.2).
  **Por qué el reloj y no las peticiones:** los km los escriben cuatro UPDATE
  distintos (arriba) y la referencia se mueve a mano o con una revisión; el cron
  los cubre todos sin tocar ninguno, con un minuto de retraso que aquí no importa.
  **Candado `vehicles.aviso_mantenimiento_km` (v38): guarda la REFERENCIA
  avisada, no una fecha.** Un mantenimiento nuevo o un ajuste a mano mueve
  `km_proximo_mantenimiento`, la marca deja de coincidir y el aviso queda
  armado solo para la referencia nueva; nadie tiene que limpiarla (no hay que
  tocar `createRevision`/`updateVehicle`). Las condiciones van también dentro
  del UPDATE que reclama la fila, con la referencia del SELECT, como el de «sin
  iniciar» (§2.5). Trampas: la comparación es `kilometros_actuales + 500 >=
  km_proximo_mantenimiento`, **nunca una resta** (las dos columnas son UNSIGNED
  y MySQL da error de rango con un negativo); km a 0 no avisa (no anotado). Al
  desplegar no hubo ráfaga: en PRO ningún vehículo estaba a ≤ 500 km
  (2026-10-14, el más cercano a 1.495). Probado en local contra MySQL: avisa a
  480, no repite en el siguiente tick ni al pasarse, vuelve con la referencia
  nueva y no avisa con km 0.
- Los km se pintan con `formatKm` (`utils/kmUtils.js`): `toLocaleString('es-ES')`
  no agrupa los de cuatro cifras («5650 km» al lado de «90.000 km»).

La referencia inicial sale del múltiplo de 15.000 sin saber el último mantenimiento real; administración ajusta a mano lo que no cuadre. seed-local.js repite el cálculo. → [Bitácora](BITACORA.md#al-desplegar-v37-la-referencia-salio-del-multiplo)

- Los km del mantenimiento llevan tope (`KM_MAX`, 9.999.999 en
  `vehicles.routes`): por encima del INT UNSIGNED, MySQL daba 500 en vez de 400.
- Guardar una revisión recarga también el vehículo
 (`recargarVehiculo` en
  `TabRevisiones`): el Resumen enseñaba la ITV y el mantenimiento de antes.

### 2.12 Chat (2026-12-06, v53, v10.0.0)

> Desde el conductor (2026-12), quien conduce una ambulancia está también en
> `trabajo_usuarios`: sigue en el chat del trabajo hasta que se cierra, no
> solo mientras su asignación está viva. El Equipo de la ambulancia sigue
> saliendo al finalizar la suya.

Pantalla `/chat` (§3.2) ← `services/chat.service.js` del front ← `/chat`
(`chat.routes.js` → `chat.controller.js` → `services/chat.service.js`). Tres
cosas: el chat de **cada trabajo** entre su personal, el chat **individual**
de cada empleado con «Administración» (interlocutor genérico) y la
**difusión** («Mensaje a todos») de Administración, cuyas respuestas caen en
el chat individual de cada uno. Plan y decisiones: `docs/planes/chat.md`
(fuera de git).

**Quién es Administración:** el permiso `chat_administracion` (§6.4) = administrador,
gestor y superadmin (superadmin por código). El front no conoce los permisos
de los demás: `GET /users` trae `administracion_chat` calculado en SQL. **Un administrador también es
empleado** (10.2.0, decisión del usuario: antes se le trataba como si no lo
fuera): tiene su propio chat con Administración —fijo arriba de su pestaña
«Individuales» como «Administración (tu chat)», exista o no— y recibe las
difusiones ahí. Ese chat **lo ven los demás administradores**, como el de
cualquier empleado: no es privado entre dos. En su chat escribe como
empleado (`como_administracion = 0`); los demás le contestan como
Administración. Para escribir a otro administrador se abre su chat desde el
buscador, igual que con un empleado. No hay chats privados admin↔admin (se
llegó a montar una versión con «directas» y se descartó por no ser lo que se
pedía). El empleado ve siempre «Administración» como autor; entre
administradores se ve quién contestó («Administración · Nombre»). **El
recorte se hace en el backend** (`autorVisible`): hecho en el front, la API
lo filtraría igual. Destinatarios de la difusión = **todos** los usuarios
activos y sin borrar **menos el autor**, administradores incluidos (también
los sin rol, la mayoría en PRO); `destinatariosDifusion` del front aplica lo
mismo para «Le llegará a N personas».

**Quién ve el chat de un trabajo** (`FILTRO_CHAT`, se calcula en cada
petición, sin tabla de participantes): coordinadores; responsable o equipo
de una asignación del trabajo **`programada` o `activa`** (al quedar
`finalizada` SU asignación, ese técnico deja de verlo aunque el trabajo siga
abierto; con dos asignaciones, mientras quede una viva); el equipo
`trabajo_usuarios` (hasta que se cierra el trabajo).
Quien sale pierde el chat en el acto; sus mensajes se quedan con su nombre.
Administración ve todos los chats de trabajo; solo le suman al contador
aquellos en los que es miembro (si no, su contador no bajaría nunca).
Un admin miembro escribe como persona; si no es miembro, «como
Administración».

**Estados:** `previsto` **no tiene chat para nadie**. Abierto =
`programado`, `activo`, `pendiente_cierre`. Cerrado = `finalizado`,
`finalizado_anticipado` o borrado: el bloqueo se mira **en vivo** en cada
POST (409, no espera al cron); el personal deja de verlo (404) y
Administración lo ve en «Archivados» en solo lectura. La tarea
`chat_archivo` (cada 15 min, `programable`) sella `archivada_at`, la quita si
el trabajo volviera a abrirse y borra (`DELETE … LIMIT 500` en bucle, FK en
cascada a mensajes y lecturas) las archivadas hace más de 7 días. Los días
cuentan desde `archivada_at`, no desde `cerrado_at`.
**Chat individual: sus mensajes se borran a los 6 meses** (decisión del
usuario, 2026-12-08), mensaje a mensaje por su `created_at`, no la
conversación: el chat de cada empleado se queda. Lo hace
`limpiezaRegistros.service` (tarea `limpieza_registros`, §6.5). **Las
difusiones también** (mismo día, decisión del usuario): sus copias en cada
chat individual caen como un mensaje más y la fila de `chat_difusiones` por
su `created_at`. No hay nada colgando del
mensaje: sin adjuntos, `chat_lecturas` guarda un id suelto (los no leídos se
cuentan sobre lo que queda) y `ultimo_mensaje_id` puede quedar apuntando a un
borrado; el `LEFT JOIN` lo deja sin vista previa en la lista y el orden sigue
por `ultimo_mensaje_at`.

**No leídos: por usuario, también los admins** (`chat_lecturas`). En un chat
individual ajeno, a un admin solo le cuentan los mensajes del empleado
(`como_administracion = 0`), no las respuestas de otros admins; **en el suyo**
le cuentan también esas respuestas (`OR c.empleado_id = ?`, en `listar` y en
`noLeidos`). Un admin
nuevo ve como no leído todo el histórico de los chats individuales.

**Por qué sondeo y no WebSocket/SSE:** durante cada deploy conviven dos
backends (un socket en uno no ve lo del otro sin Redis), habría que tocar la
CSP de los dos hostings y el Caddy común, y con la app en segundo plano ni
iOS ni Android mantienen un socket: ahí solo llega el push, que ya existe. La
conversación abierta pide `?despues=<último id>` cada 10 s, solo con la
pestaña visible, y en el acto con `AVISO_PUSH` del SW. El contador del menú
(`useNoLeidosChat`) es **el único sondeo de fondo** (60 s, solo con el flag
encendido). La lista de `/chat` **no** se sondea: se recarga al montar, al
cambiar de pestaña, al volver a ser visible, con `AVISO_PUSH` y cuando
`EVENTO_CHAT` trae un total distinto, y cuando la conversación abierta
envía o recibe mensajes (`onNovedades`: si no, la vista previa de la lista se
quedaba vieja). `cargar` descarta respuestas que no sean la última petición
(cambiar de pestaña con una lista en camino pintaba la de otra pestaña). La
conversación y el contador dejan de sondear con 401/403 (flag apagado: cada
403 se audita). Desde la ficha, Administración entra con `?vista=trabajos`
o `archivados`. `ultimo_mensaje_id` nunca retrocede (`AND ultimo_mensaje_id
< ?` en el UPDATE): dos envíos cruzados lo dejaban apuntando al viejo.

**Participantes (v10.1.0):** `GET /chat/conversaciones/:id/participantes`
pasa por `accesoConversacion` como los mensajes (404 sin acceso). Cada uno
`{ id, nombre, detalle, administracion, tu }`. Trabajo: los miembros
**actuales** con la regla de `FILTRO_CHAT` desplegada como en
`idsMiembrosTrabajo` (solo usuarios activos; quien ya salió no aparece, aunque
sus mensajes sigan), una fila por persona con «Coordinador» y/o la ambulancia
(alias o matrícula) en `detalle`, y al final un rótulo genérico
«Administración» (ve todos los chats; no se listan sus nombres: los de quien
escribe ya salen en el mensaje). Chat con Administración: el empleado recibe
solo «Administración» y él mismo (**la consulta de admins ni se lanza**, igual
que `autorVisible`); un admin recibe el empleado («dado de baja» si lo está),
«Administración» y los admins que han escrito (`como_administracion = 1`). En
el front, `components/chat/Participantes.jsx`: «N participantes ▾» en la
cabecera de `Conversacion`; despliega la lista bajo la cabecera con
`max-h-48` para no comerse el móvil. Se pide al abrir la conversación y otra
vez al desplegarla; **no se sondea**. Si la petición falla, no se pinta el
contador. Si cambia `FILTRO_CHAT`, cambiar también esta consulta (y
`idsMiembrosTrabajo`).

**Push (`services/avisosChat.service.js`):** chat de un trabajo → sus
miembros (`idsMiembrosTrabajo`); empleado → Administración: todos los que
tienen `chat_administracion`; Administración → empleado: solo el empleado;
difusión: todos sus destinatarios. Nunca al autor. Agrupado por usuario y
conversación (5 min, o hasta que lee). **Avisos de todos los chats (v63,
v12.5.0):** `users.avisos_chat_todos`, preferencia del propio administrador
en `/perfil` → tarjeta «Avisos del chat» (`components/chat/AvisosChatTodos.jsx`,
`GET`/`PUT /chat/preferencias`). Encendida, le llegan además los chats de
trabajos de los que no es miembro y las respuestas de otros admins en los
chats individuales (este aviso lleva «Chat con Administración» y el nombre de
quien contesta: «Administración» a secas no le diría nada). Apagada, lo de
siempre. Solo cuenta si sigue teniendo `chat_administracion` (se cruza con
`idsConPermiso`; quitarle el rol basta, aunque la columna se quede a 1). Es
del usuario, no del dispositivo, y se respeta el mismo agrupado. La v63 la
enciende de serie solo a fjtamayo (decisión del usuario, 2026-12-08), y
solo al crear la columna: si la apaga, un arranque no se la vuelve a encender.
No toca el contador de no leídos (sigue contando solo donde es miembro).

**Por qué 404 y no 403 sin acceso:** todo 403 se audita; un técnico al que
quitan del trabajo con el chat abierto llenaría `audit_logs` sondeando cada
10 s. El front deja de sondear con 404/409.

**Impersonación («Ver como»):** leer sí; escribir y difundir, 403; marcar
leído es un 204 que **no toca nada** (si no, el superadmin le borraría los
no leídos al técnico).

**Logs:** morgan se salta (`res.locals.sinRegistroHttp`) `GET /chat/no-leidos`
y el `GET …/mensajes?despues=` sin mensajes nuevos, salvo errores (≥ 400):
el sondeo multiplicaría las líneas. Y el servicio `backend` del
`docker-compose.yml` lleva `logging` con `max-size: 10m`, `max-file: 3`
(antes no tenía rotación y no hay `daemon.json`); se aplica al recrear el
contenedor.

**Backups: las tablas `chat_*` NO van** (decisión del usuario: en una
empresa de ambulancias alguien acabará escribiendo datos de un paciente, y
Drive lo guardaría para siempre). `scripts/backup/backup-ambulancia.sh` hace
`--ignore-table` de cada `chat_%` (sacadas de `information_schema`: las
futuras entran solas) y añade al mismo `.sql.gz` un `mysqldump --no-data` de
esas tablas: al restaurar quedan creadas y vacías, y como `schema_migrations`
sí va en el dump, el runner no intenta recrearlas (`docs/BACKUPS.md` §1.1).
Bajo la caja de texto, fijo: «No escribas datos de pacientes».

**Trampas:**
- `FILTRO_CHAT` y `FILTRO_PROPIOS` llevan **4 parámetros** y la tabla con
  alias `t`.
- Fechas de `ahora()` en todo INSERT y comparación; los 7 días se restan en
  JS. Nunca `NOW()`.
- Solo texto, 1..2000 caracteres, sin caracteres de control salvo `\n`; se
  pinta como texto (`whitespace-pre-wrap`), nunca HTML. `utf8mb4` por los
  emoji.
- El push suena también con la app abierta (no hay push silencioso fiable en
  iOS); la agrupación de 5 min limita el ruido.
- **Tag del push único por mensaje** (`chat-<conv>-<mensaje>`, v12.6.1): con
  `chat-<conv>` fijo, el iPhone sustituía el aviso anterior de esa
  conversación sin sonar ni enseñarlo (Safari ignora `renotify`; el `topic`
  sale del tag y APNs colapsa los iguales). A fjtamayo no le llegaron dos
  chats de trabajo el 2026-12-09 aunque el servidor sí le incluía. No volver a
  un tag fijo por conversación: el ruido lo frena la agrupación, no el tag.
- Un empleado dado de baja: su chat queda en «Individuales» en solo lectura.
  La cabecera de la conversación trae `motivo_solo_lectura` y el pie lo
  enseña; «Trabajo cerrado» solo sale en chats de trabajo (antes salía
  también en el de un empleado de baja).
- Los mensajes de una difusión llevan `difusion: true` y la burbuja dice
  «Mensaje a todos».
- **Scroll de la conversación (v10.2.1)** en `Conversacion.jsx`: una orden
  (`siguiente`: `inicio`/`propio`/`nuevos`/`anteriores`) que gasta un
  `useLayoutEffect` sobre `mensajes`, antes de pintar. Al abrir y al enviar,
  al fondo; lo que trae el sondeo, al fondo solo si estaba abajo (`pegado`,
  < 80 px), si no, botón «Mensajes nuevos ↓»; «Cargar anteriores» conserva la
  posición con `scrollHeight` nuevo − viejo (medido tras la respuesta, no
  antes). Si la caja encoge estando abajo (teclado de Android, textarea que
  crece, participantes) un `ResizeObserver` y el `resize` de
  `visualViewport` (teclado del iPhone) la mantienen abajo. **Trampa:** el
  efecto corre también con la lista vacía del montaje, sin caja de scroll
  todavía; antes se gastaba ahí la orden de bajar y el chat se abría arriba.
  La orden no se consume hasta que la caja existe y el estado es `ok`.
  Test: `__tests__/component/chat/Conversacion.scroll.test.jsx` (simula
  `scrollHeight`/`scrollTop`, que jsdom no calcula).
- `chatLimiter`: 30 envíos/min por usuario en mensajes y difusión; el
  sondeo va por `apiLimiter` (600/15 min): cabe con dos pestañas.
- El Workbox del SW no cachea `/chat` (regex anclada a `/vehicles` y
  `/trabajos/calendario`): no ampliarla al chat.
- «Le llegará a N empleados» se calcula en el front con `users.service`
  (hasta 300 usuarios); el número real lo devuelve la difusión.
- Fuera de v1: adjuntos, enlaces clicables, editar/borrar, «visto», difusión
  a un grupo, SSE.

### 2.13 Medicación: ubicaciones, caducidades, descarte y reposición (2026-12-07, v60, v11.0.0)

Control **manual de administración** de la medicación de las ambulancias y de
Enfermería, centrado en **descartar lo caducado y reponerlo**. Solo
administrador y superadmin (`gestionar_almacen`; el gestor no lo ve, 404).
Reabre solo para la medicación el inventario por ambulancia que se descartó
(§2.10; relato en [Bitácora](BITACORA.md#medicacion-por-ambulancia-se-reabre-solo-para-medicacion)).

**Dónde está.** Backend: `services/medicacion.service.js` (SQL y reglas
compartidas, también la usa la migración) → `controllers/medicacion.controller.js`
(rutas en `almacen.routes.js`, tabla en §2.2). Frontend: pestañas de
`pages/almacen/Almacen.jsx` (`Stock · Caducidades · Reponer · Historial
medicación · Movimientos`), componentes en `components/almacen/`
(`MedicacionUbicacion`, `CaducidadesMedicacion`, `ReponerMedicacion`,
`HistorialMedicacion`, `FormulariosMedicacion`), lógica pura en
`utils/medicacion.js`, menú en `services/avisosMedicacion.service.js`.
En Stock, un medicamento con **más de un lote con existencias** enseña sus
lotes siempre debajo del total (cantidad + caducidad de cada uno, sin
desplegar; v11.1.0, lo pidió el usuario para comprimidos con dos fechas); al
desplegarlo, esas filas dejan paso a los lotes con sus acciones.
Migración **v60_medicacion** (el plan la llamaba v59; la v59 ya era «Descartar»
de Reposición). Lista mínima de UVI: `config/medicacionMinima.js` (46
medicamentos; solo la lee la migración).

**Modelo (cuatro tablas, §4).**
- `medicamentos`: catálogo propio (nombre + tipo de dosis, único el par;
  «NOLOTIL» inyectable y blíster son dos), `minimo_ambulancia` (0 = no está en
  la lista de UVI) y `activo`. No es `material_productos`: aquel trae nombres
  libres del AppSheet y su stock es el del almacén.
- `medicacion_ubicaciones`: `ambulancia` (con `vehicle_id`), `enfermeria`
  (una sola, sin vehículo) o `ampulario` (v64, 2026-12-10: «Ampulario 1»,
  «Ampulario 2», «Ampulario críticos 1» y «Ampulario críticos 2», sin vehículo,
  con su `nombre` propio), `activa`, `usa_minimo`. **Todo lo que no es
  `ambulancia` es fijo**: sin lista mínima (PUT 400), no se quita (DELETE 400) y
  el front esconde «Quitar» y la casilla (`esFija`). El nombre sale de
  `NOMBRE_UBICACION` (y su copia con alias `ub` en `listMovimientos`): un tipo
  nuevo hay que añadirlo en los dos `CASE`. Orden en pantalla: ambulancias,
  ampularios, Enfermería (`ordenarUbicaciones`). No hay alta desde la pantalla:
  un ampulario más es una migración. Tabla propia y no columna en
  `vehicles` para no arrastrar los dos formularios del vehículo (§8, «Un campo
  de vehículo»).
- `medicacion_lotes`: (ubicación, medicamento, caducidad). `caducidad` NULL =
  «Sin fecha». La unicidad va sobre la columna generada
  `cad_clave = IFNULL(caducidad,'9999-12-31')`: un UNIQUE normal no impide
  duplicados con NULL. **Los INSERT no nombran `cad_clave`.**
- `medicacion_movimientos`: `cantidad` con signo y `tipo` (`carga_inicial`,
  `alta`, `reposicion`, `uso`, `descarte_caducidad`, `descarte_otro`, `ajuste`,
  `traslado_salida`, `traslado_entrada`, `cambio_fecha`), `repone_id` (la
  reposición apunta al descarte que repone), `relacionado_id` (la otra mitad
  de un traslado o cambio de fecha) y `cierre_*` (descarte cerrado sin reponer).

**Reglas y porqués.**
- **El stock se calcula, no se guarda** (suma de movimientos, como el almacén
  §2.10): si fuera una columna, historial y cifra podrían descuadrarse y «por
  qué hay 3» no tendría respuesta. Toda resta va tras `FOR UPDATE` del lote
  (`bloquearLoteMed`), nunca deja negativo (409 «De ese lote solo quedan N») y
  corregir es apuntar un `ajuste`. `apuntar()` es el **único** INSERT de
  movimientos; `loteDe()` usa `ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`
  (sin eso `insertId` no daría el lote que ya existía).
- **Reposición enlazada al descarte.** `POST /medicacion/reposiciones` reparte
  la cantidad entre los descartes pendientes de (ubicación, medicamento), del
  más antiguo al más nuevo, con **una `reposicion` por descarte** (`repone_id`)
  y todo al mismo lote; lo que sobra va sin enlace (reposición por mínimo).
  **Exige caducidad** (y que no venga ya caducada): la reposición es justo el
  punto de control de la fecha. Pendiente de un descarte = lo descartado − lo
  repuesto con su `repone_id`; 0 si está cerrado. Un descarte se puede **cerrar
  sin reponer** con motivo (`cierre_*`, con «Deshacer» en el historial; mismo
  patrón que «Repuesto» de §2.11).
- **«Bajo mínimo»** (solo ubicaciones con `usa_minimo`): stock **válido** del
  medicamento (sin caducados; los «Sin fecha» cuentan) < `minimo_ambulancia`.
  Se calcula en vivo y desaparece al reponer. **Una ubicación que nunca ha
  tenido lotes no está «bajo mínimo»: está sin cargar** (si no, el contador
  del menú sería 46 × nº de UVI). Las UVI con 7 adrenalinas caducadas sí están
  bajo mínimo; al descartarlas aparece por las dos vías y una reposición
  resuelve las dos.
- **Umbral «por caducar» = 30 días, fijo en el backend**
  (`MEDICACION_DIAS_AVISO` en `config/constants.js`). La API lo devuelve en
  cada respuesta (`dias_aviso`) y **el front no tiene constante propia**. El
  material del almacén sigue con sus 60 días (solo en el front). **Caducado** =
  `caducidad < hoy` con hoy = `fechaEnEspana()` (nunca `NOW()`/`CURDATE()`).
- **VAL y VIR** se reconocen **solo en la migración** (`esValVir(alias)`:
  quita lo que no es letra/número, mayúsculas, empieza por `VAL` o `VIR`;
  «VALDEMORO» también caería, riesgo aceptado) y no reciben ubicación. A partir
  de ahí manda la tabla: cualquier vehículo se añade desde «+ Añadir vehículo…»
  con `usa_minimo` desmarcado. Un **vehículo nuevo no es ubicación** hasta que
  se añade (no se toca `createVehicle`: lo usa también el gestor). La migración
  escribe en el log qué vehículos ha dejado fuera.
- **La lista mínima no se carga sola.** `POST /medicacion/sembrar` (botón
  «Cargar lista mínima» en la ubicación, o «Cargar la lista mínima en las
  vacías» en Reponer) crea lotes «Sin fecha» con `carga_inicial` = mínimo, solo
  en ubicaciones activas, con `usa_minimo` y que **nunca** han tenido lotes,
  con la fila de la ubicación bloqueada (un doble clic no duplica). Luego se
  pone fecha a cada lote («Poner fecha» puede partir un lote: 3 de una fecha y
  2 de otra, con una pareja `cambio_fecha`).
- **Traslados** entre ambulancias y Enfermería: pareja `traslado_salida` /
  `traslado_entrada` enlazada. Una **salida del almacén a una ambulancia no
  suma sola** en la ambulancia (decisión 6).
- **Auditoría** (`ACTION_LABEL` de `AdminPanel`): catálogo, ubicaciones,
  cambio de fecha por UPDATE, cierres/reaperturas de descarte y `sembrar`. Los
  movimientos **ya son el historial** y no se duplican en `audit_logs`, salvo el
  **descarte** (`medicacion_descarte`), que es lo que se quiere controlar.
- **Menú:** «Almacén» lleva un contador rojo = caducados + tarjetas pendientes
  de reponer (`GET /medicacion/avisos`, sondeo cada 2 min, en cada cambio de
  ruta y con `EVENTO_MEDICACION`). Lo que está por caducar solo sale en la
  pestaña. Los contadores de las pestañas salen de `GET /medicacion/ubicaciones`.

**Trampas.**
- `avisosMedicacion.service.js` va en el bundle común (Sidebar): **no puede
  importar `almacen.service` ni `utils/medicacion`**. Todo lo demás está en el
  chunk lazy `Almacen-*.js`.
- Rutas sin clasificar en `ACCESO` (`autorizacion-rutas.test.js`) tumban el
  deploy (§8): las 22 nuevas son `oculta`.
- **Un controlador no importa a otro** (`arquitectura.test.js`): los helpers de
  validación (`texto`, `entero`, `idOpcional`, `caducidadValida`,
  `escaparLike`) viven en `utils/validacion.utils.js` y los usan los dos.
- **Reposición concurrente:** `descartesPendientesBloqueados` lee con
  `FOR UPDATE` (también las reposiciones por `LEFT JOIN`): una lectura normal
  vería la foto de antes de esperar el bloqueo y dos reposiciones a la vez
  repondrían lo mismo dos veces. Cerrar un descarte lleva `cierre_at IS NULL` en
  el `WHERE`.
- **Vehículo dado de baja:** su ubicación sigue en BD con su historial, pero no
  sale en el selector, en los avisos ni en «todas las vacías» (siempre
  `activa = 1 AND (vehicle_id IS NULL OR v.deleted_at IS NULL)` con `LEFT JOIN
  vehicles`). Si tenía stock, se pierde de vista; dar de baja un vehículo no pasa
  por aquí.
- **`useEstadoEnUrl` comparte claves entre vistas** (`estado`, `tipo`,
  `ubicacion`): cada vista descarta los valores que no son suyos (p. ej. el
  `estado=minimo` del stock del material no filtra la medicación). Cambiar de
  ubicación limpia `q/tipo/estado/retirados` en **una** llamada a `cambiar`. Una
  ubicación de la URL que ya no está activa cae a Almacén.
- **En PRO** la v60 solo crea tablas, catálogo y ubicaciones: nada cambia para
  nadie hasta que un admin carga la lista mínima. Mirar el log del arranque: si
  el alias de la VAL/VIR no empieza por VAL/VIR, tendrá ubicación con
  `usa_minimo=1` (se quita desde la pantalla; no tiene stock).
- `GET /medicacion/movimientos` pagina con `page`/`limit` (como `/movimientos`
  del material), no `pagina`.

### 2.14 Ropa del almacén (2026-12, v66, v13.0.0)

Pestaña **Ropa** de `/almacen`: stock por prenda y **talla** (XS a 4XL), entradas,
entregas a un empleado o a un destino de texto libre, devoluciones, recuento e
historial. Solo administrador y superadmin (`gestionar_almacen`); el gestor y el
resto, 404 como el resto del almacén.

**Dónde está.** Backend: `controllers/ropa.controller.js` (sin servicio: nadie
más usa su SQL; rutas `/almacen/ropa/*` en `almacen.routes.js`, tabla en §2.2).
Frontend: `components/almacen/{RopaAlmacen,HistorialRopa,FormulariosRopa}.jsx`,
lógica pura en `utils/ropa.js`, métodos `ropa*` en `almacen.service.js`. Va en
el chunk lazy `Almacen-*.js`: no importar nada de ropa desde el bundle común.

**Modelo (v66).** `ropa_prendas` (nombre, `activo` = retirada) y
`ropa_movimientos` (`talla` ENUM, `tipo` ENUM `entrada|entrega|devolucion|ajuste`,
`cantidad` con signo, `empleado_id` FK a `users` RESTRICT, `destino` texto,
`user_id` SET NULL). Sin tabla de lotes: no hay caducidad.

**Reglas y trampas.**
- **Stock = `SUM(cantidad)`** por (prenda, talla); nada se edita ni se borra:
  corregir = recuento (`ajuste`). `SUM` llega como texto: `Number()`.
- **El candado es la fila de la prenda** (`FOR UPDATE`) en toda escritura, y
  `stockTalla`/`netoEmpleado` se leen SIEMPRE después, en la misma transacción.
- **Entrega y devolución = `empleado_id` XOR `destino`**, validado en el
  controlador (sin `CHECK`). Entrega: empleado activo (422 si no). Devolución:
  admite empleado **de baja** (consulta a `users` sin mirar `activo`) y no puede
  devolver más de lo que tiene neto de esa prenda y talla (409); con texto libre
  no se comprueba nada. Son dos consultas distintas: no unificarlas.
- Talla con mayúsculas exactas (`xl` da 400). Retirar una prenda con stock se
  permite y sigue saliendo mientras tenga stock.
- `GET /ropa/empleados` va aparte de `/users` (id + nombre) y añade los de baja
  con movimientos, para el filtro del historial. `GET /ropa/entregado?empleado=`
  da entregado, devuelto y neto (con `otros` el neto puede ser negativo).
- Claves de URL `ropa_*` (`ropa_ver`, `ropa_retiradas`, `ropa_tipo`,
  `ropa_empleado`, `ropa_pagina`): `tipo` y `pagina` ya los usan otras vistas.
  Cambiar el chip de tipo limpia empleado y página en **una sola** llamada a `cambiar`.
- Las escrituras usan `pedir`, no `escribir`: `escribir` dispara
  `EVENTO_MEDICACION` (contador del menú) y la ropa no lo toca.
- Auditoría solo de catálogo y recuento (`create_prenda_ropa`,
  `update_prenda_ropa`, `recuento_ropa`); entradas y entregas ya son el historial.
- Anonimización (§6.5): hoy conserva el nombre; si algún día lo vacía, el
  historial enseñará el anonimizado.
- Una talla nueva = migración `MODIFY COLUMN` + las dos `constants.js`.

### 2.15 Botiquines (2026-12, v68, v15.0.0)

Sección **Botiquines** del menú (separada de Almacén): botiquines con nombre que
se montan para un evento (carreras, kickboxing…), con **stock propio**
opcional, que se asignan a las ambulancias de un trabajo **sin editar el
trabajo**. Una ambulancia lleva de 0 a N. Al apuntar material gastado se dice
de dónde salió: la ambulancia (como siempre) o uno de sus botiquines. Admin y
gestor (`gestionar_botiquines`); el resto, 404.

**Dónde está.** Backend: `controllers/botiquines.controller.js` + 
`services/botiquines.service.js` (`STOCK_BOTIQUIN`, `WHERE_BOTIQUIN`,
`bloquearBotiquin`, `stockLoteBotiquin`, `apuntarBotiquin`,
`botiquinesDeAsignacion`, `solapesBotiquin`, `lotesDisponiblesBotiquin`) y
`services/material.service.js` (`STOCK_LOTES`, `bloquearLote`, movidos desde
`almacen.controller.js` para que un controlador no importe a otro). Rutas en
§2.2. El gasto vive en `gastoServicio.controller/service` (§2.10), la
Reposición en `reposicion.controller` (§2.11). Frontend:
`pages/botiquines/{Botiquines,BotiquinDetalle}.jsx` (lazy, `globIgnores` del
PWA), `components/botiquines/FormulariosBotiquin.jsx`,
`components/trabajos/BotiquinesAmbulancia.jsx` (chips con × y «+ Botiquín» en
`TrabajoDetail`, FUERA del botón de `Ambulancia`), `services/botiquines.service.js`,
`utils/botiquines.js` (lógica pura; copia a propósito `CADUCA_PRONTO_DIAS` de
`utils/almacen.js` para no arrastrar el almacén).

**Modelo (v68).** `botiquines` (nombre único entre activos, `activo` = retirado),
`asignacion_botiquines` (asignación + botiquín, UNIQUE; lleva también la marca de
Reposición `repuesto_at/repuesto_por/descartado`; CASCADE con la asignación),
`botiquin_movimientos` (stock **propio por (botiquín, lote del almacén)**, tipos
`carga|devolucion|descarte|uso|ajuste`, cantidad con signo),
`asignacion_botiquin_material` (líneas de una tanda de botiquín),
`material_movimientos.tipo` + `salida_botiquin|devolucion_botiquin` y
`material_movimientos.botiquin_id`, `asignacion_gasto_tandas.botiquin_id`
(NULL = ambulancia).

**Reglas.**
- **Meter material en el botiquín es un traspaso** del almacén: `salida_botiquin`
  (−N en el almacén) + `carga` (+N en el botiquín), enlazados por
  `material_movimiento_id`. Devolver = `devolucion_botiquin` (+N) y `devolucion`
  (−N). **Gastar de un botiquín NO toca el almacén**: solo escribe `uso` en
  `botiquin_movimientos`. Quitar una línea de gasto = `ajuste` +N enlazado
  (`gasto_linea_botiquin_quitada`, `DELETE /asignaciones/:id/gasto/botiquin/:lineaId`).
- **Una tanda, un origen**: `botiquin_id` NULL = ambulancia; con valor = ese
  botiquín, con texto y sus propias líneas. Medicación de la ambulancia dentro
  de una tanda de botiquín → 400.
- **Solape bloqueado** (409 con texto «En UVI-07 · TRB-…, 21/12 08:00–14:00»): un
  botiquín no puede estar en dos asignaciones abiertas que se pisan en horas.
  Tramos encadenados no llevan botiquines (van en la salida/raíz).
- **Retirar** solo vacío y sin asignación abierta. **Quitar** de una ambulancia
  no se puede si ya tiene gasto en esa asignación (la marca de Reposición vive
  en esa fila).
- **`material_usado` / `textoGasto` ignoran las tandas de botiquín**; si todo el
  gasto fue de botiquines, queda «Sin gasto de material» con `gasto_material = 0`
  (el historial del vehículo es de la ambulancia). Está en la tarjeta «Material
  gastado» de la asignación, en la ficha del botiquín y en Reposición.
- `medicacion-disponible` trae `botiquines: [{id, nombre, lotes}]` (también en
  `sin_ambulancia`/`no_es_ubicacion`); la consulta va LA ÚLTIMA.

**Trampas.**
- **Orden de bloqueo único**: asignación → botiquín → lote del almacén. En
  `postTanda` el botiquín se bloquea ANTES de insertar la tanda (la FK toma un
  lock compartido sobre el botiquín; un `FOR UPDATE` posterior en dos
  transacciones daría deadlock).
- **Stock con `FOR SHARE`** tras bloquear el botiquín (`stockLoteBotiquin`).
- **Claves botiquín + lote, nunca solo `lote_id`**: el mismo lote del almacén
  vive en varios botiquines (cola, `quedanConCola`, `key` de React,
  `totalBotiquin`). En Reposición, las claves de `ocupado` llevan prefijo `b`.
- **Solape: se bloquea al asignar y al mover horas** (v15.0.1). Editar las
  horas de la ambulancia (`updateAsignacion`), alargar el trabajo con
  «mover fin de ambulancias» (`updateTrabajo`) o retrasar la vuelta a base al
  encadenar (`createTrabajo`) llaman, dentro de la transacción y tras el
  UPDATE, a `botiquinOcupadoTrasMover` (botiquines.service): bloquea los
  botiquines (asignación → botiquín) y, si uno pisa otra asignación abierta,
  lanza `BotiquinOcupado` → 409 con dónde está. Se captura en el controlador y
  no en el middleware: en PRO el middleware cambia el texto por «Error
  interno». En los tests de asignaciones y trabajos el helper va mockeado (las
  colas de `mockResolvedValueOnce` no lo admiten).
- **El material entra solo por traspaso**: el recuento (`recontar`) solo
  ajusta lotes que ya han tenido movimientos en ese botiquín (409 si no), y
  `cargar` rechaza productos retirados del almacén (`activo = 0`).
- **Deploy: backend primero**: un frontend nuevo contra el viejo mandaría
  `botiquin_id` ignorado y el gasto se apuntaría a la ambulancia; además
  pregunta por `gestionar_botiquines`, que nace en la v68.
- **PWA viejas** (sin `botiquin_id`): todo como «ambulancia». No exigir el campo.
- **Cola sin red**: la tanda de botiquín se encola como las demás; si el botiquín
  ya no va en esa ambulancia → 400 → «rechazada» con Corregir/Descartar.
- **Chunks**: `utils/gastoServicio.js`, `colaGasto.js` y `BotiquinesAmbulancia.jsx`
  no importan `pages/botiquines/*`, `utils/botiquines.js` ni el almacén.
- **Un botón dentro de otro** (HTML inválido): el bloque de botiquines va al
  lado de `Ambulancia` en `TrabajoDetail`, no dentro.
- **Tests con `mockResolvedValueOnce` por orden** (`trabajos`, `gastoServicio`,
  `reposicion`): una consulta nueva desplaza la cola; el `listBotiquines` de la
  Reposición y `contarPendientes` (3.er COUNT) ya van al final por eso.
- Decisiones y lo descartado → [Bitácora](BITACORA.md) §2.15.

---

### 2.16 Postulantes: los CV del buzón de RRHH (2026-12-20, v71, v16.0.0; perfil y carnet v72, v17.2.0)

Pantalla `/postulantes` (`pages/postulantes/Postulantes.jsx` + panel
`components/postulantes/DetallePostulante.jsx`) ← `services/postulantes.service.js`
← `/postulantes` (`postulantes.controller.js`). Los administradores ven los
correos que llegan a `rrhh@vapss.net`: quién escribe, email, teléfono, el texto
y el CV para descargar; cambian el estado (`nuevo / interesante / descartado /
contactado`), apuntan notas y pueden anonimizar a mano. **Todo se anonimiza solo
a los 9 meses de recibido.**

**La cadena.** `server.js` → tarea `buzon_postulantes` →
`buzonPostulantes.service.revisarBuzon()` (IMAP, imapflow + mailparser, copiado
de `buzonFacturas.service.js`, que no se toca) → `importarCorreo()` → tablas
`postulantes` + `postulante_adjuntos` (v71, MEDIUMBLOB) y `postulantes_buzon`
(una fila por carpeta: `uidvalidity`, `ultimo_uid`, última pasada y su
resumen, que sobrevive a un reinicio).

**Cuándo lee.** **Una vez al día**, a `POSTULANTES_BUZON_HORA` (7, hora de
Madrid): `server.js` mira cada 10 min `toca(ultima_pasada_at)` (ya es la hora
y la última pasada es anterior a la de hoy; si el backend estaba caído a las
7:00, la hace al volver). Al arrancar **no** lee, salvo que
`postulantes_buzon.ultima_pasada_at` sea nula o tenga más de 24 h: un deploy no
dispara pasadas de más. El botón «Revisar ahora» (`POST /buzon/revisar`) lee
cuando se quiera. Una pasada fallida también apunta `ultima_pasada_at`: no se
reintenta hasta mañana (para eso está el botón). La **anonimización**, en
cambio, corre **siempre** (aunque el buzón esté apagado), al arrancar y cada 6 h.

**Variables** (`POSTULANTES_*`, tanto en `docker-compose.yml` como en
`backend/.env.example`; sin estar en el compose el `.env` no llega al
contenedor): `_IMAP_HOST` (`imap.servidor-correo.net`, el de Hostalia que casa
con su certificado), `_IMAP_PORT` (993), `_IMAP_USUARIO`, `_IMAP_CONTRASENA`,
`_IMAP_CARPETA` (INBOX), `_BUZON_ACTIVO` (0), `_BUZON_HORA` (7),
`_IMPORTAR_DESDE` (`YYYY-MM-DD`; vacío = hoy − 6 meses), `_MAX_ADJUNTO_MB`
(10, tope 15 por el MEDIUMBLOB). **Usuario y contraseña, solo en el `.env` del
servidor.** `backend/scripts/sonda-buzon-postulantes.js` comprueba host y
contraseña en solo lectura (UIDVALIDITY, nº de mensajes, sin asuntos ni
remitentes): `docker exec ambulancia-backend node scripts/sonda-buzon-postulantes.js`.

**Solo lectura de verdad.** El buzón se abre con `getMailboxLock(carpeta,
{ readOnly: true })` (EXAMINE: el servidor no pone `\Seen` al descargar) y
nada llama a `messageFlagsAdd/Set`, `messageMove`, `messageDelete` ni
`mailboxOpen`; un test lo vigila. Solo `INBOX`, sin subcarpetas ni Spam. Los
originales los gestiona RRHH a mano (la D4 lo dice): **la política de 9 meses
solo se cumple en la app, no en Hostalia.**

**Reanudar por UID.** Se guarda `UIDVALIDITY` + último UID. La primera vez
(`ultimo_uid = 0`) se busca `since: importarDesde`; después `uid: N+1:*`,
**filtrando siempre `uid > ultimo`** (en IMAP `N:*` devuelve el último mensaje
aunque su UID sea menor que N), de menor a mayor y con tope de 50 por pasada.
Si cambia UIDVALIDITY se vuelve a 0 y se avisa en el log; los ya importados no
se duplican porque `message_id_hash` es UNIQUE (SHA-256 del Message-ID; sin él,
de fecha|remitente|asunto|tamaño). Cada correo avanza el UID, **también si
falla por sí mismo** (parseo, datos): si no, uno malo bloquearía a todos los de
detrás. **Pero un fallo de conexión o de bloqueo de la BD** (`ECONN*`,
`PROTOCOL_*`, `ER_LOCK_*`…, `esFalloDeInfraestructura`) **corta la pasada sin
avanzar**: si avanzara, ese CV no se volvería a leer nunca (`uid > ultimo`).

**Fecha de recepción = INTERNALDATE.** `recibido_at`, del que cuenta la
retención de 9 meses, es la llegada al servidor IMAP (`internalDate`), no el
`Date:` del correo, que lo pone el remitente (2099 = no se anonimizaría nunca;
2010 = se borraría al llegar). Sin INTERNALDATE, el `Date:` pero nunca en el
futuro.

**Qué entra y qué no.** Primero solo sobre, tamaño y 4 cabeceras
(`auto-submitted`, `list-id`, `list-unsubscribe`, `precedence`): lo automático
(rebotes, boletines, respuestas automáticas, `no-reply`) cuenta en
`descartados`, no se descarga y avanza. Más de 30 MB: se guarda con los datos
del sobre, sin cuerpo y con `aviso = 'correo_demasiado_grande'`. El resto, con
`simpleParser`: el cuerpo es **solo `text`** (mailparser lo saca del HTML),
hasta 100 000 caracteres; **nunca se guarda ni se pinta HTML**. Teléfono
heurístico (`telefonoDe`, normaliza a `+34 6XX XXX XXX`, recorta la entrada a
20 000 caracteres antes de la regex). **El prefijo admite separadores entre
sus cifras** («+ 3 4 7 1 2…»): hay PDF cuyo texto sale con un espacio entre
cada carácter y el número se descartaba por arrancar pegado al «4» (regla de
«cifra pegada a otras»); «34» sin «+» vale como prefijo solo suelto y delante
de un 6-9 (2026-12-21). Adjuntos: hasta 5, cada uno ≤ 10 MB y
**de tipo decidido por los bytes** (`%PDF-`; OLE y nombre `.doc`; ZIP y nombre
`.docx`), nunca por el mimetype: un `.exe` llamado `cv.pdf` o un `.xlsm` no
entran y suman a `adjuntos_descartados` («N adjuntos no admitidos» en la
ficha). **Un correo sin ningún PDF/DOC/DOCX válido no es un CV** (decisión del
usuario, 2026-12-20, v17.2.0): `importarCorreo` devuelve `descartado`, no se
guarda y cuenta en `descartados` como lo automático (también si solo traía un
`.exe` o un `.zip`). Solo cuando se ha leído el correo entero: uno de más de 30 MB
entra con el sobre porque no se sabe qué trae. Los 36 importados antes de esta
regla sin adjunto se borraron en PRO el 2026-12-20 con el sí del usuario (auditoría
`borrar_postulantes_sin_cv`), y ese día se pasó `reextraer-postulantes.js` a todos. Postulante y adjuntos van en **una transacción**.
**Cuerpo de un HTML con adjunto:** mailparser solo saca `text` del HTML cuando el
correo es SOLO HTML; si el HTML va en un `multipart/mixed` con el CV, `text` sale
vacío y la carta se perdía. Ahí se convierte en `textoDeHtml` con `html-to-text`
(la misma que usa mailparser, declarada en `backend/package.json`).

**Trampas.**
- **`cliente.on('error')` es obligatorio**: sin él, un corte de red tras
  conectar tumba la API (`uncaughtException` → `exit(1)`), igual que en facturas.
- **No se agota nada dentro del bucle del `fetch`**: se recogen primero los
  sobres y luego se piden los correos (imapflow no admite otro comando dentro
  de `for await`).
- **Logs sin datos personales**: solo UID y `err.code`. Ojo con `query()`, que
  ante un error vuelca los parámetros (§2.8): el catch nunca registra `err.sql`.
- **Descarga del CV**: por el servicio (`api.get` blob + `<a download>`), nunca
  `window.open` ni `<a href>` (no llevaría el token y abriría el fichero). La
  API contesta `application/octet-stream`, `attachment`, `nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox` y `no-store`; no hay
  «abrir» (un DOC/DOCX puede traer macros) y la vista previa solo existe para
  PDF, ver «Vista previa del CV». Cada descarga queda
  en la auditoría (`descargar_cv`), sin deduplicar por hora.
- **Vista previa del CV (solo PDF).** Botón «Ver CV» por adjunto →
  `components/postulantes/VistaPreviaPdf.jsx`, **arriba de la ficha y a todo su
  ancho** (al lado, a media ficha, la letra no se leía; petición del usuario,
  v17.2.0), en la página 1, con «−» / «+» (`ZOOMS`, 75-300 %, desplazamiento en
  los dos ejes al ampliar), X de cierre y «Descargar» a la vista: **pdf.js (`pdfjs-dist` 5.4.624,
  build `legacy`) pintando en `<canvas>`**, página a página (Anterior /
  Siguiente). **No `<iframe>` ni `<object>`**: la CSP de PRO no tiene
  `frame-src` (cae en `default-src 'self'`), tiene `object-src 'none'`, y Chrome
  de Android no pinta PDF en iframe. **No se toca la CSP**: el worker sale de
  `'self'` (import `?url` de Vite; `worker-src 'self' blob:` ya lo permite),
  `isEvalSupported: false` y sin `'wasm-unsafe-eval'`, así que un decodificador
  de imagen (JPX/JBIG2) que necesite wasm puede fallar: la vista sale con aviso
  y «Puedes descargarlo», nunca rompe la ficha. Los bytes vienen del endpoint de
  descarga con `?vista=1` (`responseType: 'arraybuffer'`), que audita **`ver_cv`**
  en vez de `descargar_cv`. pdf.js se importa con `import()` al pulsar «Ver CV»;
  **fuera del precache** (`globIgnores` de `vite.config.js`): la librería sale
  como `pdf-<hash>.js` (nombre sacado de `pdf.mjs`, lo cubre `**/pdf-*.js`, el
  de jsPDF) y el worker como `pdf.worker.min-<hash>.mjs` más un puente `.js`
  de 70 bytes (`**/pdf.worker*`). Trampa: si se sube `pdfjs-dist`, mirar que
  `dist/sw.js` siga sin nombrar ni `pdf` ni `Postulantes`. Lock con npm 10.
- **De dónde sale cada dato (nombre, email, teléfono).** `importarCorreo` →
  por cada campo, **el CV primero y, si el CV no lo da, el correo**
  (`elegirDatos` en `utils/extraccionCv.utils.js`). Con varios adjuntos, el
  primero que da ese dato manda. Correo: nombre del `From` (o la parte local),
  email de `Reply-To`/`From`, teléfono del asunto+cuerpo. Se apunta el origen en
  `postulantes.nombre_origen / email_origen / telefono_origen`
  (`cv` | `correo` | `manual` | NULL = sin dato); la ficha lo enseña bajo cada
  dato («del CV», «del correo», «corregido a mano»). El texto del correo se
  titula **«Carta de presentación»** (con el asunto debajo): es lo que escribe
  el candidato al mandar el CV. `manual` lo pone el PATCH
  (solo si el valor cambia de verdad: la pantalla manda los tres datos juntos) y
  una corrección con valor.
- **Texto del CV: `services/textoCv.service.js`.** PDF: `textoDePdf` de
  `lectorFacturas.service.js` (unpdf, ahora con `{paginas, timeoutMs}`; aquí 3
  páginas y 10 s) **en un `worker_thread`** (`textoCvPdf.worker.js`, tope de 256 MB
  y se mata a los 12 s): los CV los manda cualquiera y pdf.js en Node corre en el
  hilo principal, donde un `setTimeout` no salta si el hilo está ocupado; un PDF
  hostil congelaría la API (revisión del 2026-12-20). En Jest se lee en el mismo
  hilo (unpdf está mockeado y el mock no llega a un worker). Un PDF escaneado no tiene texto: sin OCR, se queda con el
  correo. **DOCX sin dependencia**: es un ZIP; se lee el directorio central a
  mano, se infla con `zlib.inflateRawSync` con un **presupuesto TOTAL de 10 MB
  inflados** (no por entrada: un ZIP con 2000 entradas que apuntan al mismo
  bloque son 20 GB y un OOM que ni `uncaughtException` captura), cada nombre una
  sola vez y como mucho 1 cuerpo + 3 cabeceras antes de inflar; ZIP64 se ignora `word/document.xml` y las cabeceras `word/header*.xml`
  (cabeceras primero: muchas plantillas ponen ahí el nombre) y se sacan los
  `<w:t>`. Se prefirió a `mammoth` porque solo hace falta texto plano y mammoth
  arrastra jszip y otras dependencias sin necesidad. **DOC** (binario antiguo):
  sin extracción. Tope 50 000 caracteres; nunca lanza (un fallo = se importa con
  los datos del correo). Se guarda en **`postulante_adjuntos.texto`**
  (MEDIUMTEXT) para ver contra qué se equivocó una regla; **no sale por la API
  ni se enseña**, se borra con el adjunto al anonimizar y queda fuera del backup
  como el resto.
- **Las reglas, en un sitio: `utils/extraccionCv.utils.js`** (puras, con tests
  en `__tests__/unit/utils/extraccionCv.utils.test.js`). `emailDe` (primer email
  que no sea de `@vapss.net`, portales de empleo ni `noreply`; listas
  `EMAIL_DOMINIOS_EXCLUIDOS` y `EMAIL_LOCAL_EXCLUIDO`), `nombreDe` (primeras 15
  líneas: 2-5 palabras con mayúscula inicial, «de/del/la…» en medio, sin cifras,
  @, URL ni palabras de encabezado o cargo —`PALABRAS_NO_NOMBRE`—; admite
  «Nombre: …» y todo en mayúsculas, que pasa a Título; null si no hay candidato
  claro) y `telefonoDe` (la de `postulantes.utils.js`). **Para ajustar una regla:
  tocar su lista o función y añadir en el test el CV que falló.** La lista de
  palabras incluye sectores que titulan un CV («Protección Civil», «Primeros
  Auxilios»; corrección del 2026-12-20), pero **no «civil», «salud», «socorro» ni
  «vital»**, que también son nombres o apellidos. Va en una cadena a propósito: `sinRolesEnCodigo.test.js` veta
  «tecnico», «conductor»… entre comillas.
- **Perfil y carnet de conducir (v72, v17.2.0).** Mismas reglas puras en
  `extraccionCv.utils.js`, sin IA: `perfilDe` puntúa pistas por perfil
  (`PISTAS_PERFIL`: títulos 3, «enfermero/a», «TES», «DUE» 2, «transporte
  sanitario» 1; cada pista hasta 3 veces) y gana el de más puntos, con empate
  medicina > enfermería > TES y **mínimo 2**: una mención suelta («servicio
  médico») deja «sin clasificar». Antes se quita «auxiliar de enfermería» /
  TCAE (`NO_ES_ENFERMERIA`): no es enfermería. Valores `tes | enfermeria |
  medicina` (nunca «tecnico»: `sinRolesEnCodigo.test.js` veta los nombres de
  rol entre comillas) y NULL = sin clasificar. `carnetDe` busca un disparador
  («carnet/carné/permiso/licencia de conducir/conducción», o «carnet B») y lee
  los tipos que siguen **hasta la primera palabra que no sea de relleno**
  (`RELLENO_CARNET`): así «Carnet B. Idiomas: inglés C1» no cuenta el C1 del
  idioma; «C/ Mayor» no es un C; «BTP» cuenta suelto; «sin carnet» / «carnet:
  no» = 0. Tipos `TIPOS_CARNET` (B, B+E, BTP, C1, C1+E, C, C+E, D1, D1+E, D,
  D+E; sin A); si tras el disparador no queda nada en su línea, mira la
  siguiente con texto. **Un tipo que aún se saca no cuenta** (`EN_CURSO`: «en
  curso/progreso/trámite/proceso», «sacándomelo», «obteniendo», «pendiente»…
  justo detrás del tipo): se quita solo el tipo de delante («B y C (en curso)»
  = B), y «carnet: en trámite» sin tipos no es tenerlo (NULL); «BTP en curso»
  tampoco suma BTP (revisión de correcciones, 2026-12-21). **Tiene carnet pero no
  dice cuál = B** (es el carnet base; corrección de un administrador, v17.14.4):
  antes quedaba sin tipos y el filtro «B» no lo encontraba. Los de moto
  (`TIPO_MOTO`: A, A1, A2, AM) no se guardan pero se leen: «carnet A2» se queda
  sin tipos, no pasa a B, y «A y B» da B. Un «sí» escrito a mano en la
  corrección sigue sin tipos. Los ya importados no cambian hasta reextraer. **Trampa: los espacios de las regex van ACOTADOS**
  (`\s{1,3}`, `[\s:]{0,6}`): con `\s*:?\s*` un CV con 20 000 espacios tras
  «carnet» costaba ~1 s de event loop (O(n²)); un test con textos hostiles lo
  vigila. En el asunto, «técnico» suelto NO da TES («técnico de mantenimiento»):
  hace falta «técnico en/de emergencias|transporte|ambulancia». `elegirPerfilCarnet`: todos los CV juntos y, si no dan nada, el
  correo (`perfilDeCorreo`: el cuerpo con las mismas reglas y el **asunto con la
  palabra suelta**, «Candidatura TES»). Columnas `postulantes.perfil /
  perfil_origen / carnet` (1 tiene, 0 no, NULL no consta) `/ carnet_tipos`
  («B,C1») `/ carnet_origen`. Etiquetas: `components/postulantes/EtiquetasPostulante.jsx`
  (perfil por color, `POSTULANTE_PERFIL_COLORS`; carnets en gris y mono) en la
  lista (sin «Sin clasificar», para eso está el filtro `?perfil=tes|…|sin`) y en
  la ficha, con su origen y «No es correcto». `POSTULANTE_PERFILES` en las dos
  `constants.js` (`espejos.test.mjs`).
- **Filtro de carnet en la lista (v17.5.0).** `GET /postulantes?carnet=con|sin|no_consta`
  (`carnet` = 1 / 0 / NULL) y `?carnet_tipo=B|…|D+E`, combinables con `q`,
  `estado` y `perfil`. Un tipo busca **exacto** con `FIND_IN_SET(?, p.carnet_tipos)`
  y parámetro (así «C» no encaja con «C1» ni «C+E»; nunca `LIKE` ni concatenar)
  y lleva `p.carnet = 1`. **Lista cerrada en el controlador**: un valor que no
  esté en `POSTULANTE_FILTROS_CARNET` / `POSTULANTE_TIPOS_CARNET` (también un
  array por repetir el parámetro, o «c1» en minúscula) da **400** sin llegar a la
  BD; el servicio, por si acaso, ignora lo que no esté en la lista. Los tipos
  son ahora `POSTULANTE_TIPOS_CARNET` de `config/constants.js` (la
  `TIPOS_CARNET` de `extraccionCv.utils.js` apunta ahí) y su espejo en
  `utils/constants.js`, vigilados por `espejos.test.mjs`: un tipo nuevo que
  saque el CV sale solo en el filtro. En pantalla es **un solo desplegable**
  («Todos los carnets / Con carnet / Sin carnet / Carnet: no consta» + grupo «Por
  tipo») con dos claves en la URL (`carnet`, `carnet_tipo`, `useEstadoEnUrl`):
  elegir una vacía la otra, para no pedir «sin carnet» y «C1» a la vez. Valores
  `con/sin/no_consta`, nunca nombres de rol (`sinRolesEnCodigo.test.js`).
- **Ya importados: `backend/scripts/reextraer-postulantes.js`** repite
  `reextraer` en todos los no anonimizados (solo recuentos en la salida y un
  `reextraer_postulantes` en la auditoría): `docker exec ambulancia-backend node
  scripts/reextraer-postulantes.js`. **Escribe en PRO: con el sí del usuario.**
- **Revisión semanal de las correcciones.** Cada lunes una tarea programada
  local (`revisar-correcciones-postulantes`, en el equipo del usuario) lee en
  PRO, en solo lectura, las correcciones nuevas y abre un PR a `develop` con las
  reglas ajustadas; las marcadas «revisadas» las marca el usuario. La corrección
  guarda el `origen` que tenía el dato (`postulante_correcciones.origen`) para
  saber qué regla falló.
- **Volver a sacar los datos: `POST /postulantes/:id/reextraer`**
  (`ver_postulantes`, oculto; auditoría `reextraer_postulante` con solo los
  nombres de campo). Repite la extracción sobre los adjuntos guardados y
  actualiza su `texto`. **No pisa** un campo con origen `manual`, y si el CV no
  da un dato deja el que había (no baja al correo ni lo borra). **Perfil y
  carnet, en cambio, se recalculan enteros** (CV y, si no, asunto + cuerpo, como
  al importar; pueden volver a «sin clasificar» si una regla cambia), también
  sin pisar lo `manual`; **pero si esta vez ningún CV da texto** (PDF lento o
  roto) no se baja un perfil/carnet de origen `cv` al correo ni a NULL. El
  UPDATE va con `col = IF(origen = 'manual', col, ?)` (`siNoManual`, la columna
  de origen la última: MySQL asigna de izquierda a derecha): una corrección a
  mano hecha mientras se lee el PDF no se pisa. Botón «Volver a
  sacar los datos» en la ficha (solo con adjuntos). Sirve para los ya importados
  y para probar tras ajustar reglas. Trampa: los postulantes anteriores a esta
  función tienen origen NULL aunque un admin ya los corrigiera a mano; la
  reextracción los pisa.
- **Datos mal sacados: `postulante_correcciones`** (en la v71). La ficha enseña
  de dónde salió cada dato y junto a nombre, email y teléfono hay
  «No es correcto» (más «Otro error en los datos») → `FormularioCorreccion`:
  valor correcto opcional + motivo obligatorio (≤ 1000). **Para qué sirve:** es
  el registro que se revisa (a mano o en una sesión de Claude) para ajustar
  `utils/postulantes.utils.js` (`telefonoDe`, nombre desde el `From`, email
  desde `Reply-To`/`From`); **la app no aprende sola** (la revisión semanal, arriba). Endpoints (mismo
  router, `ver_postulantes`, ocultos; `/correcciones` va **antes** de `/:id`):
  `POST /:id/correcciones` `{campo, valor_correcto?, motivo}` (`campo` también
  `perfil` y `carnet` desde la v72: el perfil se elige de una lista, `sin` =
  sin clasificar; el carnet se escribe y lo entiende `carnetEscrito` —«B, C1»,
  «no», «sí»—, 422 si no; en `valor_extraido` el carnet va como «B,C1» / «sí» /
  «no»; guarda el valor
  actual como `valor_extraido`; con `valor_correcto` en nombre/email/teléfono
  **también corrige al postulante**, en la misma transacción; 409 si está
  anonimizado; auditoría `corregir_postulante` solo con el campo),
  `GET /correcciones?revisada=0|1&page=` (con `pendientes`) y
  `PATCH /correcciones/:id {revisada}`. `GET /:id` trae `correcciones`. En
  `Postulantes.jsx`, «Datos mal sacados (N pendientes)» (`?vista=correcciones`)
  → `ListaCorrecciones`. **Se borran al anonimizar** (`anonimizarUno`, manual o
  a los 9 meses): valores y motivo pueden llevar datos personales. Fuera del
  backup como el resto (`LEFT(table_name, 10) = 'postulante'` ya la incluye).
- **Los CV viven en la BD, no en `uploads/`**: `/uploads` se sirve estático con
  URL firmada y un CV no debe quedar detrás de una URL.
- **Fuera del backup de Drive** (`docs/BACKUPS.md` §1.3): los dumps de Drive no
  se borran nunca y un CV dentro viviría para siempre. `backup-ambulancia.sh`
  excluye las tablas `postulante*` y deja solo su estructura. Tras restaurar:
  `UPDATE postulantes_buzon SET ultimo_uid = 0, uidvalidity = NULL;` y
  «Revisar ahora»; **estados y notas se pierden**. El script que corre en el
  Hetzner es una copia: **reinstalarlo es una escritura en PRO que autoriza el
  usuario**. Se reinstaló el 2026-12-20 (`.antes-postulantes`, docs/BACKUPS.md
  §1.3); un cambio futuro del script vuelve a pedirlo.
- **Anonimizar es irreversible** y repite `anonimizado_at IS NULL` en el UPDATE.
  Deja `id`, `recibido_at`, `estado` y `message_id_hash` (sin el hash un cambio
  de UIDVALIDITY lo reimportaría). Borra los adjuntos. `actualizar` sobre un
  anonimizado da 409. La auditoría guarda de los cambios solo el nombre del
  campo, nunca el valor.
- **El plazo cuenta desde `recibido_at`**, no desde el último cambio: una nota
  no lo reinicia. Sin estado «contratado» ni excepciones.
- **Oculta**: `ocultarSinPermiso(VER_POSTULANTES)` antes de nada, 404 para el
  resto, ni en `GET /api/` ni en el precache (`globIgnores` `Postulantes-*.js`).
  Orden del deploy: backend (migración + permiso) y luego frontend.
- Un estado nuevo = ENUM de la v71 (migración nueva) + `POSTULANTE_ESTADOS` en
  las dos `constants.js` (`espejos.test.mjs` los compara) + colores en
  `utils/postulantes.js`.
- **Numeración**: v71 porque v69-v70 son de Presupuestos (v70, fase 2, ya en el array entre la v69 y la v71); v68 es Botiquines (§2.15).

---

### 2.17 Presupuestos y clientes (2026-12, v69 + v70, v17.1.0; logo v73, v17.4.0)

Pantalla `/presupuestos` (pestañas **Presupuestos** y **Clientes**), editor
`/presupuestos/nuevo` y `/presupuestos/:id`, PDF generado en el navegador.
Solo administrador y superadmin (permiso `gestionar_presupuestos`); para el
resto, 404 como una ruta inexistente (`ocultarSinPermiso`), igual que Facturas.

**Dónde está.** Backend: `routes/presupuestos.routes.js` → `controllers/presupuestos.controller.js`
→ `services/presupuestos.service.js` (numeración, ficha de cliente, líneas, ajustes,
`ErrorDeNegocio`) y `utils/presupuestos.utils.js` (importes en céntimos, número,
documentos, fechas: puras, **con espejo en el frontend**). Retención:
`services/retencionPresupuestos.service.js`. Frontend: `pages/presupuestos/{Presupuestos,PresupuestoEditor}.jsx`,
`components/presupuestos/*` (`PresupuestoVista` = vista previa HTML; `PresupuestoAjustes`;
`PresupuestoClientes`; `PresupuestoCliente`, `PresupuestoLineas`, `PresupuestoEstado`; fase 2: `PresupuestoTrabajos` y `MarcaPresupuesto`, esta última también en `TrabajoList`/`TrabajoDetail`),
`services/presupuestos.service.js`, lógica pura en `utils/presupuestos.js` y PDF en
`utils/pdfPresupuesto.js`.

**Modelo (v69).** `presupuesto_contadores` (por año: `ultimo`, `max_usado`, quién y
cuándo), `clientes` (una ficha por documento normalizado, UNIQUE),
`presupuestos` (lleva **su copia** del cliente y el `emisor` en JSON),
`presupuesto_lineas`, `presupuesto_ajustes` (clave/valor; la fila de la empresa se
siembra con CIF y dirección a NULL). Importes en **céntimos** (enteros); el
frontend los pasa a euros solo para pintar.

**Reglas y trampas.**
- **Validación antes de la BD** (`presupuestos.routes.js`): todo lo que MySQL rechazaría (fecha inexistente como 2026-02-31, texto más largo que la columna, tipo de documento fuera del ENUM) se para con 422, también en `PUT /clientes/:id` (`validarFichaCliente`); un 500 metería el texto del cliente en `error_logs`. `esFecha` compara el día que vuelve, porque `Date.parse` desborda en vez de fallar. Probado en `integration/presupuestos-validacion.test.js`.
- **Búsqueda de la lista**: si `q` normaliza a documento vacío («-», «.»), no se filtra por documento (un `LIKE '%%'` lo traería todo).
- **Validado en MySQL real (20-dic)**: tres altas simultáneas dan números seguidos sin repetir; tras borrar el último borrador el número no se reutiliza; `PUT /contadores` por debajo de `max_usado` da error.
- **Número `PR n/aaaa`** (`numeroPresupuesto`): se da AL CREAR, también en borrador, con
  `INSERT … ON DUPLICATE KEY UPDATE ultimo = LAST_INSERT_ID(ultimo + 1), max_usado = GREATEST(max_usado, ultimo)`
  en la **misma transacción** que el alta (si el alta falla, no se gasta el número).
  **`ultimo` y `max_usado` no son lo mismo:** `ultimo` es lo que el administrador
  dice que existe fuera de la app y es lo único que puede bajar; `max_usado` es lo
  más alto que la app ha dado y es el suelo (409 `ContadorPorDebajoError` si se
  intenta fijar por debajo). Un número borrado **no se reutiliza**.
- **Año sin numeración:** `configurado = false`. La lista avisa (franja ámbar,
  «Indicar el último número») y el editor pide confirmar el primer alta del año
  («Será el PR 1/aaaa…»). Solo se editan el año en curso y el siguiente
  (`aniosContadorEditables`).
- **Una ficha por documento** (`normalizarDocumento`: mayúsculas, sin espacios, puntos ni
  guiones). CIF/DNI/NIE con letra de control; «Documento de otro país» salta la
  validación. Tipo (`cif`/`dni`) y etiqueta («CIF», «DNI», «NIE») no es lo mismo: `etiquetaDocumento`.
- **El presupuesto guarda su copia** del cliente y del emisor: editar la ficha o los
  ajustes **no cambia** un presupuesto enviado o aceptado (los borradores sí toman los
  ajustes al guardarse). Editar la ficha desde un presupuesto la actualiza al guardar.
- **Estados:** `borrador`, `enviado`, `aceptado`, `rechazado`. **«Caducado» no existe en
  BD**: es un `enviado` con `valido_hasta` pasada (`SQL_CADUCADO` en SQL, `estadoEfectivo`
  en el front). El filtro `enviado` de la lista solo trae los vigentes. Un `aceptado` es
  solo lectura (409); para cambiarlo se duplica. Solo se borra un borrador.
- **Espejos:** `utils/presupuestos.utils.js` ↔ `frontend/src/utils/presupuestos.js`
  (totales, céntimos, número, fechas, documento). `scripts/espejos.test.mjs` los compara;
  tocar uno sin el otro rompe la CI.
- **IBAN** se guarda sin espacios y con mod-97; se muestra agrupado de 4 en 4.
- **PDF = vista previa:** los dos pintan el mismo objeto `documentoPresupuesto()`. El PDF
  (`jsPDF` + `jspdf-autotable`, importados con `import()` dentro de `descargarPdfPresupuesto`)
  copia la maqueta aprobada. Líneas que **no salen** si no hay dato (CIF, dirección,
  contacto…): nunca «[pendiente]». `rowPageBreak: 'avoid'` (una fila no se parte entre
  páginas) y pie «PR n/aaaa · Pág. X de Y» en todas. El logo (`d.logo`) se carga como imagen
  y pasa a JPEG por un canvas con fondo blanco (`logoParaPdf`): si falla, el PDF sale sin logo.
- **Logo: VAPSS o Viana (v73, v17.4.0).** Columna `presupuestos.logo` `ENUM('vapss','viana') NOT NULL
  DEFAULT 'vapss'` (los de antes quedan con VAPSS). **Solo cambia la imagen** (decisión del usuario,
  21-dic): mismo emisor de los ajustes y **misma numeración PR por año** para los dos. Selector
  «Logo» arriba del editor (`role="radio"`), VAPSS por defecto; se guarda en `create`/`update`, se
  mantiene al **duplicar** (`o.logo`) y cuenta en los `campos` de `update_presupuesto`. Un `PUT` **sin**
  `logo` (una PWA con el bundle de antes, tras un deploy) **conserva el de la fila**: `leerCuerpo`
  lo deja en null y solo el alta pone el de por defecto. Un aceptado
  no se edita, así que su logo tampoco. Los ficheros son `public/logos/logo-{vapss,viana}.jpg`
  (recortados y bajados a 200 px de alto, ~30 KB; **no** entran en el precache: `globPatterns` no
  coge `.jpg`, y solo los usa la administración). La lista y su proporción viven en
  `LOGOS_PRESUPUESTO` (`utils/presupuestos.js`): **un logo nuevo** = fichero en `public/logos` +
  entrada ahí (con su `ratio` ancho/alto: la vista previa fija solo el alto, el PDF usa el tamaño natural) + `PRESUPUESTO_LOGOS` del backend (`config/constants.js`, valida la ruta) + migración
  que amplíe el ENUM. Alto en el PDF y en la vista: 20 mm. El `logo-vapss.svg` de la raíz sigue
  siendo el de la app (Navbar, Login), no el del presupuesto.
- **Sellos de calidad (v17.12.0; en la cabecera desde v17.13.0):** ISO 9001 y UNE 179002 (ZENIT), a 24 mm de
  alto entre el logo y «PRESUPUESTO», solo en la primera página, en todos los presupuestos y con los dos
  logos (el emisor es el mismo). El alto está en `pdfPresupuesto.js` **y** en `PresupuestoVista.jsx`; con
  menos no se lee la norma dentro del círculo. Lista en `SELLOS_CALIDAD` (`utils/presupuestos.js`), ficheros
  `public/logos/sello-*.jpg`: son los de vapss.net/certificaciones-iso9001-y-une-179002, con el fondo gris
  pasado a blanco. No van en BD: al regenerar el PDF de uno viejo también salen; si caduca un certificado,
  se quita de la lista. **Trampa:** el hueco es justo (un logo más ancho que el de Viana pisaría los sellos).
  jsPDF **no cuenta el `charSpace`** al alinear a la derecha: al título se le resta a mano (v17.14.2).
- **Protección de datos (v17.14.0; texto de la empresa desde v17.14.1):** `TEXTO_PROTECCION_DATOS`
  (`utils/presupuestos.js`), literal del usuario (24-dic), en letra pequeña tras la aceptación y siempre en su
  misma página. Es fijo: la empresa y la dirección van **escritas dentro**, no salen de Ajustes → Empresa; si
  cambian, hay que tocarlo aquí. No se guarda en BD, así que también sale al regenerar el PDF de uno antiguo.
- **Chunks fuera del precache:** `Presupuesto*-*.js` y `pdfPresupuesto-*.js` van en
  `globIgnores` de `vite.config.js` (solo administración, como Facturas). `index-*.js` no
  debe importarlos de forma estática.
- **Auditoría** (`create_presupuesto`, `update_presupuesto`, `estado_presupuesto`,
  `duplicar_presupuesto`, `delete_presupuesto`, `update_ajustes_presupuestos`,
  `contador_presupuestos`, `update_cliente`): **nunca** lleva contacto, cargo, correo
  ni teléfono; solo ids, números y los nombres de los campos tocados.
- **Retención (2 meses):** tarea `retencion_presupuestos` (6 h, `programable`).
  Borra borradores y enviados con la validez pasada hace más de 2 meses y los
  rechazados; **anonimiza** (vacía contacto, cargo, correo y teléfono; la web y la dirección se quedan) los
  aceptados; borra la ficha de un cliente sin presupuestos y anonimiza la que se
  quedó sin uso. Los datos viven aún en los backups hasta que caduquen (§6.5).
  Tandas de 500.
- **URL:** `?vista=presupuestos|clientes`, `?q`, `?estado`, `?anio`, `?pagina`, `?qc`
  (búsqueda de clientes), paneles `?ajustes=<apartado>` y `?cliente=<id>`; en el editor
  `?vista=previa` (pestaña móvil) y `?cliente=<id>` (alta con la ficha ya elegida).
- Los ajustes se guardan **por apartado** (Numeración, Empresa, Pago, Condiciones): cada
  uno manda solo sus claves a `PUT /presupuestos/ajustes`.

**Del presupuesto aceptado al trabajo (fase 2, v70).** Columna `trabajos.presupuesto_id`
(`INT UNSIGNED NULL`, índice `idx_trabajo_presupuesto`, FK `ON DELETE SET NULL`).
- **Flujo:** en un aceptado, «Crear trabajo» (o «Aceptar y crear el trabajo» en la
  confirmación de «Aceptado») abre `TrabajoForm` dentro del propio editor con `inicial` y
  `presupuesto` ← `trabajoDesdePresupuesto(p)` (`utils/presupuestos.js`). Sale un trabajo
  **previsto** (rojo), tipo «Cobertura de evento»; pasa solo a programado cuando tiene
  coordinador y ambulancia. `onSaved` lleva a `/trabajos/<id>`.
- **La salida y la vuelta a base quedan VACÍAS a propósito** (decisión del usuario): el servicio
  del presupuesto no es la salida de la ambulancia, y el formulario las exige. El recuadro
  «Del presupuesto PR …» (`RecuadroPresupuesto` en `TrabajoForm.jsx`) enseña fecha, horario y
  conceptos como referencia. Si el servicio es de **varios días**, avisa; al poner salida y
  vuelta aparece el horario por días y «Rellenar los N días» arranca con las horas del
  presupuesto (`horasSugeridas` de `HorarioJornadas`). Las **ambulancias y el coordinador se
  eligen a mano**; no se copia nada de ellos.
- **Horas del evento:** `leerHorarioTexto(servicio_horario)` (espejo backend/frontend, `scripts/espejos.test.mjs`)
  entiende «16:30 – 21:30», «16:30-21:30», «16.30 a 21.30» y «de 16:30 a 21:30»; si no se
  entiende, el trabajo sale sin horas. En trabajos de 24 h o más, `payloadTrabajo` ya las manda a null.
- **Descripción del trabajo:** texto del presupuesto + «Presupuesto PR n/aaaa · razón social» + la lista
  de conceptos. **Nunca contacto, correo, teléfono ni importes** (la ve todo el equipo y el
  presupuesto se anonimiza a los 2 meses; el trabajo no). Recortada a 5000 (tope de `descripcion`).
- **Regla de ocultación (la trampa):** `presupuesto_id` y `presupuesto` **solo los ve quien tiene
  `gestionar_presupuestos`** (administrador y superadmin; un gestor NO). `vistaParaUsuario` no
  recorta campos del trabajo, así que lo hace cada controlador: `getTrabajoCompleto(id, user)`
  hace `delete t.presupuesto_id` sin el permiso (y sin `user`), y `listTrabajos` solo hace el
  `LEFT JOIN presupuestos` y pide las columnas con el permiso (más `?con_presupuesto=1`, que sin él se
  ignora). El resto de consultas (`misTrab`, `miCalendario`, `listTrabajosCalendario`,
  `getAsignacionCompleta`, `trabajoAparte`) llevan las columnas a mano: **si alguna pasa a `t.*`, hay que quitar el campo**.
  La única `t.*` es la de `getTrabajoCompleto`.
- **`createTrabajo`** acepta `presupuesto_id`: sin el permiso, 403 antes de nada; dentro de la transacción
  `SELECT estado FROM presupuestos … FOR UPDATE` (404 si no existe, 409 si no está aceptado) y lo guarda en el
  `INSERT`. Auditoría: `presupuesto_id` en el `details` de `create_trabajo`. Los parámetros del `INSERT INTO trabajos`
  tienen ahora `presupuesto_id` al final (los tests miran las posiciones desde el final).
- **Recuadro «Trabajos»** (`PresupuestoTrabajos.jsx`): lista, enlaza, «Desvincular» y «Vincular un trabajo existente»
  (buscador sobre `trabajosService.list`, solo los sin presupuesto). `GET /presupuestos/:id` y el cambio de estado
  devuelven `trabajos` (sin los borrados); `PUT` no, y el editor conserva los que ya tenía.
  `POST|DELETE /presupuestos/:id/trabajos/:trabajoId` (`['oculta']` en `ACCESO`; auditoría `vincular_trabajo_presupuesto` /
  `desvincular_trabajo_presupuesto`, solo ids e identificador).
- **Deshacer la aceptación con trabajos mantiene el vínculo** (decisión del usuario): «Volver a borrador», «Marcar
  enviado» o «Rechazado» avisan de qué trabajos hay y siguen enlazados; en Trabajos la marca sale en ámbar con el
  estado («PR 312/2026 · Rechazado») y el recuadro avisa «El presupuesto ya no está aceptado». Si no se van a hacer, se
  borran desde su ficha. Borrar un trabajo (borrado lógico) lo saca del recuadro; borrar un borrador de presupuesto
  deja el trabajo con `presupuesto_id` a NULL (FK).
- **Marca `PR n/aaaa`** (`MarcaPresupuesto.jsx`): solo se pinta si llega el dato **y** el usuario tiene el permiso
  (para no ofrecer un enlace que daría 404). Va en la tarjeta de `TrabajoList` (junto al identificador), en la
  cabecera de `TrabajoDetail` y, con el permiso, un filtro «Con presupuesto» (`?con_presupuesto=1`).

---

## 3. Frontend

### 3.1 Arranque

`main.jsx` → `App.jsx` (providers: Auth, Notification, Features; `BrowserRouter`
con `basename` = `BASE_URL`) → `Layout` (Navbar + Sidebar + Toast +
InstallPWAButton + VehicleExpirationAlerts) → páginas. `SWUpdater` gestiona la
auto-actualización de la PWA. Config en `vite.config.js` (`VITE_BASE_PATH`,
`VITE_APP_ENV`, proxy de dev a `:3001`, plugin PWA).

**Una sola Vite para build y tests (Vite 7, desde 2026-10-12).** Hasta
entonces el build iba con Vite 5.4 y los tests con la Vite 8 que Vitest 4 se
traía anidada: dos versiones que transforman distinto, y avisos de
deprecación de `plugin-react` en cada `npm test`. Bajar Vitest a 3 no sirve
(los tests usan la semántica de los mocks de Vitest 4 y fallan 20). Se subió
el build a **Vite 7.3** con **vite-plugin-pwa 1.3** (la 0.20 no admite
Vite 7) y `plugin-react` 4.7 (ya la admite), y `"overrides": { "vite":
"$vite" }` en `package.json` obliga a Vitest a usar la del proyecto. **Trampas:**
(1) Si un `npm install` vuelve a anidar otra Vite bajo `vitest/`, `npm ls
vite` lo dice («invalid»); se arregla quitando del lock las entradas
`node_modules/vitest/node_modules/*` y reinstalando. `npm dedupe` (npm 10)
casca con «reading 'edgesOut'». (2) El lock, siempre con
`npx npm@10.9.8`, el npm de CI. (3) Vite 7 pide Node 20.19+ (CI y local
llevan 22). (4) El chunk `deteccion` pasa de 1,44 MB a 0,84 MB solo porque
Vite 7 quita los 870 comentarios `@license` repetidos de TensorFlow (gzip,
234 → 216 KB); el código es el mismo. Comprobado cargando el modelo y
detectando desde el build. Aparece un chunk de 502 bytes,
`coco-ssd.es2017.esm.min-*.js` (la envoltura CJS de coco-ssd), que entra en
el precache. (5) Pasar a Vite 8 (rolldown) es otro cambio: `manualChunks`
y los plugins cambian de API.

**El service worker lo escribimos nosotros**: `src/sw.js`, con
`strategies: 'injectManifest'`. Antes lo generaba el plugin (`generateSW`) y se
cambió porque los handlers `push`/`notificationclick` no se pueden declarar en
configuración. El precio es que `skipWaiting` + `clientsClaim` (que ponía
`registerType: 'autoUpdate'`), el fallback de navegación a `index.html`,
`cleanupOutdatedCaches` y las dos reglas de `runtimeCaching` **ahora son código
de `sw.js`**: si se tocan sin cuidado, la PWA deja de actualizarse sola o deja
de funcionar sin cobertura.

**En `npm run dev` la precaché está vacía**: el plugin sustituye
`__WB_MANIFEST` por `[]`. Por eso el fallback de navegación
(`createHandlerBoundToURL(index.html)`) va detrás de `!import.meta.env.DEV`;
sin eso el SW de desarrollo lanzaba `non-precached-url` y no se instalaba, y
el navegador se quedaba con un registro clásico antiguo que daba «Cannot use
import statement outside a module». En el build `DEV` es `false` y no cambia.

**En `npm run dev` el SW tampoco intercepta nada** (`CACHE_EN_EJECUCION`):
las tres reglas de caché en ejecución (`api-cache`, `images-cache`,
`deteccion-cache`) solo se registran en el build; en dev el SW sigue instalado
(para probar los avisos push) pero todas las peticiones las hace el navegador.
Por qué (2026-10-11): **el navegador integrado de Claude —el del agente
`probador-local`— no deja salir ningún `fetch` hecho desde un service
worker**; da `net::ERR_FAILED`. Con las reglas puestas en dev, `/vehiculos`
decía «Todavía no hay vehículos registrados» con 4 en la BD, el contador del
inicio desaparecía y las fotos de `/uploads/` no cargaban. Comprobado que es el
navegador y no el código: el mismo SW de dev en un Chrome de verdad (headless
por CDP) da los 401/404 normales a través del SW, y en el navegador integrado
fallan también las rutas CacheFirst. Corolario: **una prueba con el navegador
integrado no ejercita la caché del SW**; si se toca una regla de
`runtimeCaching`, se prueba con un build (`vite preview`) en un Chrome real.

**Las cachés de Workbox se indexan por URL, no por usuario.** Por eso la regla
de `api-cache` va anclada al listado (`/vehicles` y `/trabajos/calendario`,
nunca las subrutas de un vehículo) y `utils/cachesSesion.js` borra `api-cache`
e `images-cache` al cerrar sesión (`AuthContext.logout` y `clearAuth` de
`api.js`). Una caché nueva con datos de la API o fotos se añade a esa lista.

### 3.2 Rutas (`App.jsx`) → página

| Ruta | Página | Quién entra (el rol es orientativo: la guardia es un **permiso**, §6.4) | Feature flag |
|---|---|---|---|
| `/login` | `pages/Login.jsx` | público | — |
| `/` (y el `*`, que desde 2026-10-17 es un `Navigate` a `/`: decidía fuera de la guardia y, sin sesión, mandaba al login recordando una pantalla que no se había pedido) | `PortadaInicio` en `App.jsx`, regla en `utils/portada.js` (`rutaPortada({ hasRole })`). **Solo por rol (desde 2026-12-06, sin flags): administración (administrador o superadmin, aunque lleve además `tecnico`) → `/trabajos`; el resto (gestor incluido) → `/mis-trabajos`.** Antes miraba `menu_trabajos`/`menu_mis_trabajos`/`menu_mis_asignaciones` y caía a `/perfil`; los flags se retiraron (§7). **Trampa:** `rutaPortada` solo puede devolver pantallas que `ProtectedRoute` deje pasar a ese usuario, si no rebota a `/` y de vuelta, en bucle: ambas rutas solo piden sesión (o rol de administración, que ya cumple quien va a `/trabajos`). **Si falló la carga de flags** (`errorCarga` de `FeaturesContext`), la portada no redirige: enseña «No se pudo cargar la configuración» con «Reintentar» (`reload`). Lo prueba `__tests__/component/pages/Portada.test.jsx`, que monta la App real (rutas y `ProtectedRoute` de verdad, contextos simulados) por rol × ruta de entrada y corta a los 30 `replaceState` para que un bucle falle en vez de colgarse: **quien añada una ruta candidata a portada, que la añada ahí**. `ProtectedRoute` también rebota aquí, y el login sin destino también (`DESTINO_POR_DEFECTO = '/'`) | | — |
| `/mis-asignaciones` | `asignaciones/MisAsignaciones.jsx` (el detalle se abre en `?ver=<id>` con push: el atrás del móvil lo cierra; §8 «La navegación hacia atrás») | **solo super** (sueltas antiguas; flag retirado el 2026-12-06, §7) | — |
| `/asignaciones` | `asignaciones/AsignacionList.jsx` (`?id=<n>` abre ese detalle, que es un panel del listado y no una página —pinchar una fila lo pone con push, y el atrás del móvil lo cierra—; la columna «Nº» enseña `#id`, el mismo número que el detalle, los avisos y la ficha del vehículo — sustituyó a «Km inicio» el 2026-10-03, que casi siempre salía «—» por lo mismo que en §2.7). Página y estado también van en la URL (`?page`, `?estado`; §8 «La navegación hacia atrás») | **solo super** (flag retirado, §7); sin botón de alta | — |
| `/vehiculos` | `vehicles/VehicleList.jsx`: página, búsqueda y «Solo con incidencias» en la URL (`?page`, `?q`, `?incidencias=abiertas`; §8 «La navegación hacia atrás») | admin, gestor, super | — |
| `/vehiculos/:id` y `/vehiculos/:id/historial` | `vehicles/VehicleHistory.jsx` (**el mismo componente**, con pestañas; desde el listado se llega pinchando la fila entera; `?tab=<clave>` abre esa pestaña, `tabInicial`, y cambiar de pestaña la escribe con `replace`, para que al volver de un trabajo se siga en ella; «← Volver» es la pantalla de donde se vino —Informes, Alertas, el mapa…—, no siempre el listado: `useVolver('/vehiculos')`) | ídem | — |
| `/usuarios` | `users/UserList.jsx` (a quien administra usuarios, pestañas Usuarios / Anonimización —`TabAnonimizacion`, con contador de avisados, §6.5—; `?apartado=anonimizacion` abre la segunda, con `useEstadoEnUrl`) | admin, gestor, super | — |
| `/alertas` | `AlertsPage.jsx`: filtros en la URL (`?tipo`, `?umbral`, `?estado`); «Ver vehículo» abre la ficha de ESE vehículo (hasta 2026-10-11 llevaba al listado) | admin, super | — |
| `/perfil` | `Perfil.jsx` | cualquiera | — |
| `/flota` | `flota/MapaFlota.jsx`: filtro, búsqueda y la elegida en la URL (`?filtro`, `?q`, `?vehiculo`) | **admin, super** (permiso `ver_mapa_flota`) | — |
| `/informes` | `informes/Informes.jsx`: mes y pestaña de técnicos en la URL (`?mes`, `?tecnico`); el detalle de un técnico es un panel (`DetalleTecnico.jsx`, `?detalle=<id>` con `usePanelEnUrl`) | admin, super | — |
| `/facturas` | `facturas/Facturas.jsx` | admin, super | — |
| `/postulantes` | `postulantes/Postulantes.jsx` (lazy, **fuera del precache**; ficha en `components/postulantes/DetallePostulante.jsx`, panel `?ver=<id>`) | `ver_postulantes` (admin, super) | — |
| `/admin` | `AdminPanel.jsx` (pestañas Funcionalidades, Resumen, Auditoría, Errores, Backups, Roles y permisos —`components/admin/TabRolesPermisos.jsx`, §6.4—, Accesos —`components/admin/TabAccesos.jsx`, §2.4 «Sesiones robadas»—, Anonimización —`components/admin/TabAnonimizacion.jsx`, §6.5, el mismo componente que sale en `/usuarios` a los administradores; `?tab=<clave>` abre una pestaña, lo usa el push de sesión robada; el de anonimización abre `/usuarios?apartado=anonimizacion`—; en Resumen, las cards «Errores totales» y «Errores hoy» abren la pestaña Errores sin filtros, `StatCard` con `onClick`) | solo super | — |
| `/dashboard` | `Dashboard.jsx`. Solo tiene la vista de mando: la de técnico (`DashboardOperacional`) se borró el 2026-12-06 porque nunca se podía abrir (la ruta exige permiso de mando y esa vista exigía no tenerlo) | admin, gestor, super (permiso `ver_panel_gestion`) | — |
| `/mis-trabajos` | `MisTrabajos.jsx`: la portada del técnico (v33, D7). Tarjetas por trabajo (hoy arriba, próximos debajo y **finalizados al final**, del más reciente al más antiguo, 2026-10-11: pide `misTrab` con `finalizados: 1`, de 50 en 50 con «Ver más») con «Tu ambulancia» y su estado, «Coordinas este trabajo» o «Estás en el equipo de este trabajo» (`en_equipo`); **un único botón, «Ver trabajo»**: la tarjeta no ejecuta nada. **«Lista | Calendario»** (2026-10-11): el calendario es `components/calendar/CalendarioPersonal.jsx` (`GET /trabajos/mi-calendario`), lo suyo del mes **también ya cerrado**; vista y día van en la URL (`?vista=calendario&dia=yyyy-MM-dd`, con `replace`) para que «‹» desde la ficha vuelva al mismo día, y la vista elegida se recuerda en el dispositivo (`vistaMisTrabajos` de `sessionStorage.js`, se borra al cerrar sesión). En calendario no se pide `misTrab`. Mes del ancho de un móvil y, desde `lg`, el día a la derecha, como `CalendarioTrab` | **cualquiera** (el backend filtra) | — |
| `/trabajos` | `trabajos/TrabajoList.jsx`: ordenado por fecha (en curso, luego del más próximo al más lejano, cerrados al final; `ORDEN_LISTADO_TRABAJOS`, §8) y con las fechas como dato destacado de cada tarjeta, con jerarquía título > fecha > resto (2026-10-10: título 16 px negrita; fecha 13 px `font-medium` `neutral-800` en mono; resto 12 px gris. Un primer intento a 15 px en negrita pesaba tanto como el título, porque la mono es más ancha). Bajo el identificador, **solo** quién coordina y qué ambulancias van (2026-10-17, lo pidió el usuario: «Carla Ruiz · UVI-04 y UVI-03»), a 13 px en `neutral-900`; los recuentos «N ambulancia(s) · N persona(s)» y la etiqueta «Coordina» se quitaron. Los nombres los manda `listTrabajos` en `vehiculos_nombres` (asignaciones vivas, `COALESCE(alias, matrícula)`) separados por `|` porque un alias puede llevar coma; `ambulanciasDeFila` (`utils/trabajos.js`) quita repetidas —la misma ambulancia en dos turnos— y las une con «y». Sin coordinador ni ambulancias, la línea no se pinta. Tras crear, a la ficha nueva con `recienCreado`. Vista, página, filtros y el mes y el día del calendario van en la URL (`?vista=calendario&mes=yyyy-MM&dia=yyyy-MM-dd`, `?page`, `?search`, `?estado`, `?tipo`; 2026-10-11): «‹» desde la ficha vuelve a la misma página filtrada o al mismo día del calendario —antes volvía a «Lista», página 1—, y el `/trabajos?estado=activo` del Dashboard filtra de verdad, que antes se ignoraba. La vista «Calendario» es `components/calendar/CalendarioTrab.jsx` (`GET /trabajos/calendario`), **controlado**: el mes y el día se los pasa `TrabajoList`; la cuadrícula va limitada a `max-w-md` y desde `lg` los trabajos del día pinchado salen en una columna a su derecha. Las celdas son `aspect-square` y, a todo el ancho del contenido (`max-w-7xl`), en el PC el mes salía de casi 1000 px de alto (2026-10-11): quien toque las celdas o quite el tope tiene que saber que el alto crece con el ancho | admin, gestor, super | — |
| `/trabajos/:id` | `trabajos/TrabajoDetail.jsx` (v33): ficha, aviso de pendiente de cierre con «Cerrar trabajo» (`puede_cerrar`), bloque «Tu ambulancia» con el siguiente paso (`siguientePaso`) y una tarjeta por ambulancia; ambos abren `AsignacionDetalle` (con `desdeTrabajo`, en `?ver=<id>` con push: el atrás del móvil lo cierra y deja en el trabajo), que es donde se opera. `?asignacion=<id>` **resalta** esa ambulancia y la lleva a la vista, no la abre (D10: que se vea en qué trabajo está). Gestión: «Editar» y «+ Añadir ambulancia» (`AsignacionForm` con `trabajo`). Tarjeta «Equipo del trabajo»; sin ambulancias, «Aún no lleva ninguna ambulancia», y quien está en el equipo sin ambulancia lo ve explicado (`solo-equipo`). Si `puede_cerrar` fuera de pendiente de cierre (trabajo empezado sin ambulancias en marcha), tarjeta con «Cerrar trabajo». «‹» es `useVolver`: abierta desde un aviso push o un enlace no hay pantalla anterior y va a `/trabajos` (gestión) o a la portada; antes no hacía nada. | **cualquiera** (el backend da 403 o recorta) | — |
| `/presupuestos`, `/presupuestos/nuevo` y `/presupuestos/:id` | `presupuestos/Presupuestos.jsx` (lista y clientes) y `presupuestos/PresupuestoEditor.jsx` (alta y edición; los dos lazy y fuera del precache) | **admin, super** (permiso `gestionar_presupuestos`) | — |
| `/chat` | `chat/Chat.jsx`: lista + conversación; la abierta en `?c=<id>` (`usePanelEnUrl`, el atrás del móvil vuelve a la lista) y la pestaña de Administración en `?vista=` (`useEstadoEnUrl`). Piezas en `components/chat/` (`ListaConversaciones`, `Conversacion`, `Participantes`, `CajaMensaje`, `DifusionForm`), lógica pura en `utils/chat.js`. Botón «Chat» también en la cabecera de `TrabajoDetail` (no en la ficha de un trabajo sin ambulancias) | cualquiera | `menu_chat` (**on de serie**, v53; §2.12) |

Guardia: `components/common/ProtectedRoute.jsx` (`requiredPermission`,
`soloSuperadmin`, y `requiredFeature`, que acepta una lista: vale con uno
encendido; hoy solo lo usa `/chat`). La columna «quién» de esta tabla es el
reparto de la v55: lo que manda es el permiso (§6.4). Si falta el permiso
mientras `AuthContext` revalida con `/auth/me` (`revalidando`), espera en vez
de rebotar. **Espera a que carguen los flags** antes de decidir: antes
decidía con la lista vacía y echaba a la portada a cualquiera que no fuera
superadmin al recargar o abrir un enlace a una pantalla con flag. El «cargando» de `FeaturesContext` se
deriva de si ya se cargó CON sesión (`cargadoConSesion`), no se guarda aparte:
entre el render en que llega la sesión y el efecto que lanza la carga hay un
render intermedio en que un `loading` guardado seguía en false. Quien no puede
entrar va a `/` (`PortadaInicio`): así la portada la decide un solo sitio. Menú: `components/Layout/Sidebar.jsx` (usa
`AuthContext`, y `FeaturesContext` solo para `menu_chat`); «Mis trabajos» va
**antes** que «Mis asignaciones», que es solo del superadmin (sueltas
antiguas). El menú tiene **dos ramas por rol** (gestión: `canAccessGestion`; y
el resto, que solo ve «Mis trabajos» y «Chat»); cada entrada se decide por
rol/permiso (§7). Quien añada una entrada, que la ponga en la rama que toque y
añada su fila a la tabla «menú por rol» de
`__tests__/component/components/Sidebar.test.jsx`.
Grupos de la rama de gestión (desde v17.3.0): Operación, Flota, **Oficina**
(Presupuestos, Postulantes, Informes, Facturas), **Almacén** (Almacén,
Botiquines, Reposición) y **Administración** (Usuarios, Alertas, Superadmin).
Una pantalla nueva de oficina o de material va a su grupo, no a
Administración; el reparto lo fija el test «grupos Oficina, Almacén y
Administración» del mismo fichero.

### 3.3 Página → servicios que usa → endpoint

| Página / componente | Servicio (`frontend/src/services/`) | Backend |
|---|---|---|
| `Almacen` (vistas Stock con selector de ubicación, Caducidades, Reponer, Historial medicación, Movimientos y Ropa) y sus piezas `components/almacen/{MedicacionUbicacion,CaducidadesMedicacion,ReponerMedicacion,HistorialMedicacion,FormulariosMedicacion,RopaAlmacen,HistorialRopa,FormulariosRopa}.jsx` | `almacen.service` (métodos `medicacion*`, `medicamentos`, `anadirUbicacion`, `reponerMedicacion`, `cerrarDescarte`, `sembrarMedicacion`…; cada escritura emite `EVENTO_MEDICACION`) + `utils/medicacion.js` (lógica pura) + métodos `ropa*` y `utils/ropa.js` | `/almacen/medicamentos`, `/almacen/medicacion/*` (§2.13), `/almacen/ropa/*` (§2.14) |
| `Sidebar` (contador rojo de «Almacén» = caducados + pendientes de reponer) | `avisosMedicacion.service` (`avisos()`, `EVENTO_MEDICACION`; **no importa nada de `almacen.service` ni de `utils/medicacion`**: va en el bundle común) | `GET /almacen/medicacion/avisos` |
| `Chat` y sus piezas, `Sidebar` (contador), `TrabajoDetail` (botón) | `chat.service` (`listar`, `noLeidos`, `abrirTrabajo`, `abrirAdministracion`, `mensajes`, `participantes`, `enviar`, `leido`, `difundir`; tras `enviar`/`leido` emite `EVENTO_CHAT` con el total) + `users.service` (buscador de empleado y «Le llegará a N») | `/chat/*` (§2.2) |
| `MisAsignaciones`, `AsignacionList`, `AsignacionDetalle`, `AsignacionForm` | `asignaciones.service` (+ `vehicles`, `users` para selectores) | `/asignaciones` |
| `InicioAsignacion`, `FinalizacionAsignacion` (fotos con `CameraCapture`; material con `PasoMaterialCierre` + `useGastoAsignacion`, v67; revisión de material con `RevisionMaterial`, v50) | `asignaciones.service` → `activar`, `finalizar`, `uploadEvidencia`, `gasto`, `medicacionDisponible`, `corregirTandaGasto`, `quitarMedicacionGasto`, `productosRevision`, `registrarRevisionInicio`; tras finalizar, `trabajos.service` → `get`, `cerrar` (la última ambulancia ofrece «Cerrar trabajo», §6.2) | `/asignaciones/:id/{activar,finalizar,evidencias,revision-material,gasto,medicacion-disponible}`, `/asignaciones/revision-material/productos`, `GET /trabajos/:id`, `POST /trabajos/:id/cerrar` |
| `AsignacionDetalle` → «Inicio evento/servicio» | `asignaciones.service.registrarLlegada` | `POST /asignaciones/:id/llegada` |
| `AsignacionDetalle` → «Fin evento/servicio» | `asignaciones.service.registrarFinServicio` | `POST /asignaciones/:id/fin-servicio` |
| `AsignacionDetalle` → registrar incidencia; último paso de `InicioAsignacion` y paso «Incidencias» de `FinalizacionAsignacion` | `asignaciones.service.crearIncidencia` (+ fotos `uploadEvidencia` con `momento: 'general'`) | `POST /asignaciones/:id/incidencias` |
| `VehicleList`, `VehicleForm` | `vehicles.service` | `/vehicles` |
| `VehicleHistory` (+ `ComentariosIncidencia`) | `vehicles.service` → `get`, `getHistory`, `update` (edición en línea del Resumen), incidencias, revisiones, imágenes; `facturas.service` → `list(vehicleId)`, `descargar` y, por `SubirFactura` (lazy), `leer`/`subir` — solo administración (§2.8) | `/vehicles/:id/*`, `/facturas?vehicle_id=` |
| `AlertsPage`, `VehicleExpirationAlerts` | `vehicles.service.listAlertas` + `utils/vehicleAlerts.js` | `/vehicles/alertas` (ITV, ITS, tarjeta de transporte y mantenimiento por km, todo en una) |
| `UserList`, `UserForm`, `ResetPasswordModal` | `users.service` | `/users` |
| `MapaFlota` (+ `components/flota/MapaLeaflet`) | `flota.service` + `utils/flota.js` | `GET /flota/ubicaciones` |
| `AdminPanel` | `admin.service` + `features.service` | `/admin/*`, `/features` |
| `Informes` | `informes.service` + `utils/informes.js` + `utils/pdfInformeTecnico.js` | `GET /informes/mensual`, `GET /informes/tecnico/:id` |
| `Presupuestos` / `PresupuestoEditor` (+ `components/presupuestos/*`, `pdfPresupuesto`) | `presupuestos.service` (todo: lista, ficha, estado, duplicar, ajustes, contadores, clientes; `clientePorDocumento` da `null` en 404) | `/presupuestos/*` (§2.2) |
| `Facturas` (+ `components/facturas/SubirFactura`) | `facturas.service` (`leer` y `subir`, los dos pasos de la subida, §2.8; `subir` con el timeout de las fotos, `SUBIDA_FOTO_TIMEOUT_MS`; `descargar` como blob) | `/facturas` |
| `Postulantes` (+ `components/postulantes/DetallePostulante`, `VistaPreviaPdf`, `FormularioCorreccion`, `ListaCorrecciones`) | `postulantes.service` → `listar`, `obtener`, `actualizar`, `anonimizar`, `buzon`, `revisarBuzon` (timeout largo), `descargarCv` (blob + `<a download>`, nunca `window.open`), `vistaCv` (bytes para pdf.js), `corregir`, `listarCorrecciones`, `marcarCorreccion` | `/postulantes`, `/postulantes/:id`, `/postulantes/:id/anonimizar`, `/postulantes/:id/adjuntos/:adjuntoId/descarga`, `/postulantes/buzon`, `/postulantes/buzon/revisar`, `/postulantes/:id/correcciones`, `/postulantes/correcciones` (§2.16) |
| `Login`, `AuthContext` | `auth.service` | `/auth/*` |
| `Perfil` → `AvisosPush` (todos; hasta 2026-09-25 solo `MANAGE_TRABAJOS`) | `push.service` + `utils/push.js` | `/push/*` |
| `Perfil` → `PermisoCamara` (todos, también impersonando) | `utils/permisos.js` | — (solo el navegador; §3.5 «Permiso de cámara») |
| `Perfil` → `AvisosChatTodos` (`chat_administracion`, no impersonando) | `chat.service` (`preferencias`, `guardarPreferencias`) | `GET`/`PUT /chat/preferencias` (§2.12 «Push») |
| `FeaturesContext` | `features.service.getActive` | `GET /features/active` |
| `TrabajoList/Detail/Form`, `MisTrabajos`, `CalendarioTrab`, `CalendarioPersonal` (`miCalendario` → `GET /trabajos/mi-calendario`, + `utils/calendario.js`) | `trabajos.service` (+ `utils/trabajos.js`) | `/trabajos` (`cerrar` → `POST /trabajos/:id/cerrar`). Las ambulancias se operan con `asignaciones.service`: `TrabajoDetail` abre `AsignacionDetalle` y añade con `AsignacionForm` (`trabajo_id`). Las pantallas y métodos del modelo v25 (`TrabajoV25`, `InicioTrabajo`, `Finalizacion`, `activarVehiculo`, `finalizeVehiculo`, `activar`, `finalize`, `uploadEvidencia`) se retiraron en v10.0.2 |
| `TrabajoForm` | `trabajos.service`, `vehicles.service`, `users.service` | Datos + coordinadores (1..N, `ListaMiembros` con `minimo={1}`, v35) + equipo del trabajo (`usuarios`, `ListaMiembros`). En el alta, además, las ambulancias que se sepan, **o ninguna** (vehículo, responsables y equipo —con la gente ya asociada al trabajo arriba y el resto debajo, `destacados`—, horas propias opcionales). Editar: datos, coordinadores y equipo del trabajo. `payloadTrabajo(form, { alta })` manda `coordinadores` (ya no `coordinador_user_id`) y no manda nunca `vehiculos` (400 en el backend). Tras crear, `TrabajoList` lleva a la ficha nueva y se enseñan los `avisos_alta`. **Alta encadenada (2026-10-10):** esa navegación lleva `state: { recienCreado: true }` y `TrabajoDetail` pinta entonces, solo a gestión, el aviso «Trabajo creado» con «Añadir otro trabajo», que abre otro `TrabajoForm` de alta en la misma ficha y al guardar va a la del nuevo con el mismo estado (se puede seguir encadenando) y con `replace`: la ficha nueva sustituye a la anterior en el historial, para que «‹» (`navigate(-1)`) tras varias altas vuelva al listado y no recorra las fichas recién creadas, cada una con su aviso. Va en el estado de la navegación y no en la URL para que un enlace compartido no lo arrastre; sí sobrevive a recargar la ficha (el router lo guarda en `history.state`) |

`services/api.js`: instancia axios, adjunta el token, refresca en 401 y
reintenta. Todos los servicios cuelgan de ella.

**Contrato de versión (2026-12-06, v9.3.0).** El interceptor de petición pone
`X-App-Version` = `VERSION_APP` (`utils/version.js`) en **todas** las
peticiones, y el refresco (`axios.post` directo, fuera de la instancia) la
lleva a mano. Si el backend contesta **426 `APP_DESACTUALIZADA`**
(§2.3): no se reintenta ni se reporta, el error sale con
`esAppDesactualizada` (basta el 426, sin mirar `code`: en las descargas con
`responseType: 'blob'` —facturas, exportaciones— el cuerpo es un Blob y no se
puede leer), y `utils/appDesactualizada.js` pide al SW que busque
versión nueva (si la hay se instala sola y `SWUpdater` recarga, como siempre)
y lanza el evento `app-desactualizada`, que pinta
`components/common/AvisoAppDesactualizada` (montado en `App.jsx` junto a
`SWUpdater`, también en el login): «Hay una versión nueva» con «Recargar»
(`recargarConVersionNueva`: `update()` + `SKIP_WAITING` + `reload`). **No
cierra la sesión**: un 426 en el refresco tampoco pasa por `clearAuth`, la
versión nueva sigue con el mismo token. **Trampa:** la cabecera tiene que
estar en `allowedHeaders` del `cors` de `server.js`; si no, el preflight
falla y el navegador bloquea **todas** las peticiones desde `app.vapss.net`
(otro origen). Una cabecera nueva de la app, lo mismo.

**Chunk viejo tras un deploy (2026-12-09, v12.7.2).** Una pestaña abierta
antes del deploy sigue con el `index` anterior: al abrir una pantalla
`lazy()` (Almacén, Facturas, Reposición…) pide `Pagina-<hash viejo>.js`, que
ya no existe; el fallback de la SPA devuelve `index.html` (200, `text/html`)
y salta «Failed to fetch dynamically imported module». `main.jsx` instala
`instalarRecargaPorChunkViejo` (`utils/appDesactualizada.js`), que escucha
`vite:preloadError` (Vite envuelve todos los `import()` del build con su
`__vitePreload`, que lo lanza). Reglas, y su porqué:
- **Solo si el fichero ya no está** (`esChunkViejo`: se pide la URL sacada
  del mensaje; 404 o `text/html` = viejo). El evento salta también con
  TensorFlow, jsPDF… sin cobertura: recargar ahí perdería una captura de
  fotos o un cierre a medias. Sin red → no se hace nada.
- **Una vez por minuto y pestaña** (`vapss:recargaPorChunkViejo` en
  `sessionStorage` **nativo**: el helper `utils/sessionStorage.js` traga los
  errores y en modo privado daría «nunca recargó» → bucle). Dentro del minuto,
  o sin storage, no recarga: `AvisoAppDesactualizada`.
- **Recarga cuando el SW nuevo ya está activo** (`recargarTrasChunkViejo`,
  tope 8 s): si recarga antes, el SW viejo sirve el `index.html` viejo del
  precaché y vuelve a fallar.
- No hace `preventDefault`: el `lazy()` rechaza igual y lo recoge
  `components/common/FalloPantalla` (ErrorBoundary alrededor del
  `BrowserRouter`, por debajo del aviso): «No se ha podido cargar esta
  pantalla» + «Recargar». **Antes no había ningún ErrorBoundary**: cualquier
  error al pintar dejaba la app en blanco, sin menú ni aviso.
Probado con el build: quitando el chunk de Almacén recarga una vez y, si
sigue faltando, aviso sin bucle; devolviéndolo, «Recargar» abre Almacén.

El refresco va con `axios.post` directo y no hereda el timeout de 30 s: lleva `REFRESH_TIMEOUT_MS`; sin él un refresco perdido dejaba `isRefreshing` a true y colgaba todo. → [Bitácora](BITACORA.md#sesion-colgada-con-mala-cobertura-refresco-sin-timeout)

**Volver tras el login, con query y hash** (`utils/destinoLogin.js`,
2026-10-15): un aviso push abre p. ej. `/vehiculos/2?tab=revisiones`; antes
el login solo guardaba el `pathname` y dejaba la ficha en el Resumen. Se llega
al login por **dos caminos** y los dos hay que cubrirlos: `ProtectedRoute`
(no hay sesión guardada) pasa `state.from`, la location entera; y
`clearAuth` de `services/api.js` (había sesión, pero el refresco da 401 —el
caso real de «sesión caducada»—) hace una recarga entera, sin state, así que
el destino viaja en `/login?volver=` (`urlLoginVolviendo`, que quita el
`BASE_URL` `/app/`). `?volver=` lo puede escribir cualquiera en un enlace:
`rutaInterna` solo deja pasar rutas que empiezan por una `/` (fuera `//x`,
`/\x`, URLs absolutas, caracteres de control y el propio `/login`); si no
vale, `/`, la portada, que decide por rol (`utils/portada.js`). Hasta el
2026-10-17 era `/dashboard`: el administrador entraba en el Dashboard o en
«Mis trabajos» según por dónde llegara al login (abrir la PWA pasa por
`ProtectedRoute` con `from = /`; tras «Cerrar sesión», sin destino).

`logout` pone `salidaVoluntaria` en el mismo render que `user = null` y `ProtectedRoute` manda a `/login` sin `state.from`. No basta `navigate` sin state en Navbar; la sesión caducada (`?volver=`) no cambia. → [Bitácora](BITACORA.md#tras-cerrar-sesion-no-se-recuerda-nada)

Otras dos reglas de esa parte:
- **Solo un rechazo real del servidor (4xx salvo 429) cierra la sesión.** Un
  refresco sin respuesta (timeout, sin red), con un 429 o con un 5xx (un 502
  de Caddy durante un deploy) deja los tokens como estaban.
  Echar al login a quien está sin cobertura le obligaba a meter la contraseña
  otra vez.
- **`logout` (`AuthContext`) espera al servidor como mucho `LOGOUT_ESPERA_MS`
  (3 s)** y cierra en el móvil de todas formas. Lo mismo vale para el `/fin`
  de una impersonación. El `POST /auth/logout`, que revoca el refresh token,
  sigue en segundo plano. Si no llega, ese token caduca solo a los 7 días.
- **`/auth/logout` está excluido del refresco en 401**, igual que `/login` y
  `/refresh`. Si no lo estuviera, un refresco lanzado por ese 401 podría acabar
  después de los 3 s y volver a escribir tokens con la sesión ya cerrada.
- **Un 401 en el refresco no cierra la sesión si otra pestaña acaba de
  renovarla** (`tokenDeOtraPestana`, 2026-12-13). `refrescoEnCurso` es uno por
  pestaña, pero `localStorage` es común y el servidor acepta cada refresh una
  sola vez (§2.4): se espera hasta `ESPERA_OTRA_PESTANA_MS` (1 s) a que cambie
  el refresh guardado y se usan esos tokens. Sin esto, `clearAuth` borraría
  también los de la pestaña buena. No se usa `navigator.locks` a propósito:
  una pestaña suspendida con el cerrojo cogido colgaría a las demás.
- Queda un caso aceptado: si el servidor rota el token pero la respuesta se
  pierde, el móvil se queda con un refresh token que ya no vale. El siguiente
  401 lo intenta de nuevo, el servidor lo rechaza y la app manda al login. No
  hay bucle. Si ese reintento llega más de 2 min después, el servidor lo toma
  por posible sesión robada (§2.4 «Sesiones robadas»).

Un diagnóstico de este tipo se ve en el log del backend: morgan escribe `" - -"`
como estado cuando el cliente cerró la conexión antes de recibir la respuesta.
Si no aparece ninguna petición del usuario, el problema está entre el móvil y
Caddy.

Las fotos suben de una en una antes del cierre; el «5 / 5» del resumen cuenta las hechas en el móvil, no las del servidor. → [Bitácora](BITACORA.md#fotos-no-caben-en-30-s-con-4g-flojo-asignacion-81)

`utils/subidaFotos.js`:
- `uploadEvidencia` (asignaciones y trabajos) lleva `SUBIDA_FOTO_TIMEOUT_MS`
  (120 s) y va envuelto en `conReintentos`: 2 reintentos (a los 2 s y a los
  5 s), **solo** si `esFalloDeRed` (sin respuesta, o 502/503/504). Un 4xx no se
  repite. El resto de la app sigue en 30 s.
- Reintentar es seguro para las fotos de inicio y fin: el backend guarda una
  por tipo+momento y la segunda reemplaza a la primera. Las de incidencia
  (`momento: 'general'`) se acumulan. Si se perdió solo la respuesta, puede
  quedar una foto repetida, y se acepta.
- Las pantallas de fotos (`InicioAsignacion`, `FinalizacionAsignacion`; las
  de trabajos se retiraron en la fase 4 del trabajo padre) enseñan `mensajeFalloSubida`: cuántas fotos
  hay arriba («2 de 5 subidas») y qué botón volver a pulsar, durante 15 s. Las
  ya subidas no se repiten. Si están todas arriba y lo que falla es el cierre,
  el mensaje lo dice. El cierre (`finalizar`) **no** se
  reintenta solo: no es idempotente, y un segundo intento daría «ya está
  finalizada».
- **Incidencias nuevas al cierre (2026-12-07, v10.10.0).** Pedido del usuario:
  `FinalizacionAsignacion` tiene un paso «Incidencias» tras el kilometraje,
  igual que el último del inicio («No hay incidencias nuevas» / «Reportar
  incidencia», fotos opcionales y descripción), para golpes o siniestros
  **durante** el trabajo; la pantalla avisa de que lo reseñado al inicio no
  se repite. Solo con ambulancia (sin ella `crearIncidencia` da 400). Va
  **antes** de `finalizar`, porque `uploadEvidencia` corta en `finalizada`;
  por eso, si el cierre falla después, el reintento no la duplica
  (`incidenciaHecha`) ni resube sus fotos (`subidasInc`). Sin backend nuevo:
  queda en `vehicle_incidencias` con su `asignacion_id`, como la del inicio.
- **Al dejar la ambulancia (2026-12-07, v12.4.0, migración v62).** Pedido
  del usuario: paso `comprobaciones` de `FinalizacionAsignacion` entre
  «Kilometraje» e «Incidencias», solo con ambulancia. Tres casillas fijas
  (basura retirada; luces de cruce y de la cabina asistencial apagadas; A/A
  o calefacción apagada), la pregunta «¿nave o calle?» y la casilla del sitio:
  nave → «Enchufada», calle → «Cortacorrientes quitado». **Todas marcadas**
  para seguir: es una lista de «hecho», no de faltas (no hay nota ni aviso a
  nadie). Va en el cuerpo de `finalizar` (`comprobaciones_fin`) y se guarda en
  `asignaciones_libres.comprobaciones_fin` (JSON, solo las claves del sitio
  elegido; NULL en lo cerrado antes y en solo personal). La API la **exige**
  con ambulancia: una PWA vieja recibe «cierra y vuelve a abrir la app», como
  con la revisión de material. Se ve en `AsignacionDetalle` («Al dejar la
  ambulancia», `ResumenComprobacionesFin`). Claves en
  `services/comprobacionesFin.service.js` y su espejo
  `frontend/src/utils/comprobacionesFin.js` (lo vigila
  `scripts/espejos.test.mjs`). Los tramos encadenados no la llevan: se cierran
  con la raíz.

**Trampa: una foto con el token caducado se cuelga hasta el timeout**
(2026-10-03, asignaciones 81 y 83; era el «error de tiempo» de los técnicos
que tardan en hacer las fotos). El access token dura 15 min. Quien pulsa
«Inicio de la asignación» y tarda más que eso en hacer las fotos sube la
primera con el token caducado. `authenticate` va antes de multer y contesta 401
**sin leer el cuerpo**. El log del backend registra ese 401 al instante, pero el
móvil no lo recibe hasta agotar el timeout de la subida: 30 s antes, y ahora
120 s más el reintento. Visto en el log de la 83: 401 a las 21:23:10, 401 a
las 21:25:12, refresco y las cinco fotos en un segundo. Las peticiones sin
fichero no lo sufren: su 401 llega enseguida. No está claro si el problema es
Caddy o el navegador, y no hace falta saberlo para arreglarlo. El arreglo está
en el **interceptor de petición** de `api.js`: si el cuerpo es `FormData` y el
token caduca en menos de `MARGEN_CADUCIDAD_TOKEN_S` (60 s; `tokenCaducaPronto`
lee el `exp` del JWT), primero refresca y luego manda la foto con el token
nuevo. Así vale para todas las pantallas que suben fotos. El refresco es
**uno a la vez** (`refrescar`, una promesa compartida que también usa el
refresco por 401 del interceptor de respuesta y que sustituye a la antigua
`isRefreshing`/`failedQueue`). Si el refresco falla, la foto no sale. Su error
sin respuesta lo reintenta `conReintentos`, y un 4xx ya ha cerrado la sesión.
Impersonando no se adelanta nada, porque ese token no tiene refresh. Con el
reloj del móvil adelantado, como mucho se refresca una vez de más por foto.

### 3.4 Utils, contextos, hooks

| Fichero | Contenido |
|---|---|
| `utils/constants.js` | `ROLES`, `PERMISSIONS`, estados/colores/etiquetas, definición de cada tipo de foto (`IMAGEN_TIPOS_INICIO/FIN/GENERAL`, labels, instrucciones). También `PERMISOS_SIN_MANDO` + `esOperacional(user)` (permisos + superadmin por rol; lo llama `isOperacional` de `AuthContext`), `MAX_TRAMOS` (lo reexporta `utils/jornadas.js`) y `FLOTA_ESTADOS` (lo reexporta `utils/flota.js` como `ESTADOS`). **Espejo de** `backend/src/config/constants.js` (y de `roles.middleware`/`flota.utils`), vigilado por `scripts/espejos.test.mjs`. **Sin imports**: el test lo carga con Node a pelo en la CI del backend, sin `frontend/node_modules`. `TIPO_LABELS` es la única fuente del texto de cada tipo de trabajo: las `<option>` de `TrabajoForm` y del filtro de `TrabajoList` salen de `TRABAJO_TIPOS` + `TIPO_LABELS`, en ese orden |
| `utils/dateUtils.js` | Formato/zonas: `formatDateTime`, `formatDateTimeShort`, `formatHora`, `toUtcIso`, `toInputDatetime`, `diaEnEspana`, `formatFechaSola`… |
| `utils/vehicleAlerts.js` | Umbrales 60/45/30/15 días (y `km500`/`km1000`/`km2000` del mantenimiento por km, §2.9; `lejana` = más de 60 días, solo si `/alertas` pide un horizonte mayor: `withThresholds(alertas, horizonte)` — hasta 2026-10-12 el selector «90 días / 6 meses / 1 año» pedía más al backend y la tabla lo tiraba todo; `?umbral=lejana` con horizonte 60 vuelve a «todos», porque su casilla no se pinta), ITV/ITS,
 descartes en `localStorage`. **Poda** (`pruneDismissals`) solo la tarjeta flotante, y solo tras una carga buena (`cargadas`): con la lista vacía del primer render borraba todos los descartes en cada arranque; y nunca los de `lejana`, que ella no ve. `thresholdFor` **exige un número**: en JS `null <= 15` es cierto, así que un `dias_restantes` nulo pintaba una alerta fantasma de «quedan 15 días» sobre un documento sin fecha. `withThresholds` filtra esas entradas |
| `utils/sessionStorage.js` | Almacenamiento con prefijo `vapss:<env>:` |
| `utils/destinoLogin.js` | Adónde volver tras el login (`destinoTrasLogin`, `urlLoginVolviendo`, `rutaInterna`): `state.from` o `?volver=`, con query y hash y sin salir del origen (§3.2) |
| `utils/reporteErrores.js` | Errores que ve la app → `POST /errores-cliente`. `instalarReporteDeErrores()` (en `main.jsx`, antes de montar React) engancha `error`/`unhandledrejection`; `reportarErrorDePeticion` lo llama el interceptor de `api.js`; `reportarFalloDeCarga(err, pantalla)` lo llama a mano una pantalla que se queda en «no se pudo cargar» (hoy `VehicleList` y el inicio de admin). Cola en localStorage (`erroresPendientes`), envío a los 3 s, al volver la red o la pestaña. Reglas en §8 «Errores en el panel» |
| `utils/push.js` | Lo que se le pregunta al NAVEGADOR: si admite push, si está instalada, si es iOS, permiso, suscribir/desuscribir |
| `utils/permisos.js` | El permiso de CÁMARA del navegador: `estadoCamara`, `vigilarCamara`, `pedirCamara`, `navegadorActual` (§3.5 «Permiso de cámara») |
| `utils/alarmaSinIniciar.js` | Qué alarmas de «sin iniciar» suenan en este dispositivo: lo atendido con «Enterado» (localStorage, se poda solo) y las etiquetas. El sonido está en el componente `AlarmaSinIniciar` (§2.5) |
| `utils/swAvisos.js` | Las dos decisiones del service worker que sí se pueden probar: leer el payload del push y componer la ruta del aviso. Está fuera de `sw.js` porque un SW no se monta en jsdom |
| `utils/calendario.js` | El calendario de «Mis trabajos»: cuadrícula del mes de lunes a domingo (`cuadriculaMes`), qué días ocupa cada entrada (`diasDeEntrada`, `entradasDelDia`), color (`situacionEntrada`, `SITUACIONES`), «Llevas UVI-1»/«Coordinas…» (`textoPapel`), el día a abrir (`diaInicial`, `diaAlCambiarDeMes`, acotados a `MES_MIN`..`MES_MAX`) y cuántos trabajos hay en un día (`trabajosDistintos`). Todo en días ESPAÑOLES `yyyy-MM-dd` y meses `yyyy-MM`, sin `Date` del dispositivo. Reglas en §8 |
| `utils/trabajos.js` | Formulario de trabajo (`formularioInicial`, `ambulanciaVacia`, `validarTrabajo` y `payloadTrabajo`, los dos con `{ alta }`: las ambulancias solo van en el alta) y «Tu ambulancia» (`misAmbulancias`, `siguientePaso` = texto del botón, `textoEstadoAmbulancia`, que tolera que falte `progreso_fotos` porque «Mis trabajos» no lo trae) y los coordinadores (`coordinadoresDe`, que con un backend anterior cae al `coordinador` suelto, y `esCoordinadorDe`). Solo traduce `mi_rol`/`detalle`/`puede_cerrar`, que calcula el backend |
| `utils/mapas.js` + `components/common/EnlaceMaps.jsx` | La ubicación del trabajo en Google Maps (v34): `esEnlaceGoogleMaps` (espejo de `backend/src/utils/mapas.utils.js`), `enlaceBusquedaMaps` y `mapsDeTrabajo` (`{url, exacto}`); el botón «Abrir/Buscar en Google Maps». §6.2 «Ubicación en Google Maps» |
| `components/common/ListaMiembros.jsx` | Selector de 1..N personas (con `UserCombobox`). Sacado de `AsignacionForm` para usarlo también en `TrabajoForm`. `destacados` (Set de ids): al elegir quién va en una ambulancia de un trabajo, el desplegable sale en dos bloques con título, **«Asociados al trabajo»** arriba y **«No pertenecen al trabajo»** debajo (pedido 2026-10-10); los títulos no se eligen (`role="presentation"`), un bloque vacío al buscar no sale, y el tope de 50 es solo para el resto. Quién es «asociado» lo dicen `asociadosDeTrabajo` (ficha) y `asociadosDeFormulario` (alta) de `utils/trabajos.js`: equipo del trabajo, coordinador y quien va en alguna de sus ambulancias no canceladas |
| `utils/pasosAsignacion.js` + `components/common/PasosAsignacion.jsx` | Los cuatro pasos de una asignación y la etiqueta «Sin iniciar»/«En curso» en lugar de «Activa» (`estadoVisible`). §6.1 «Pasos de la asignación» |
| `utils/miembrosAsignacion.js` | Responsables/equipo (`personal` en BD) en pantalla: qué usuarios ofrecer en cada fila (nadie dos veces, por orden alfabético de nombre y luego apellidos: `porNombre`, pedido 2026-12-07), estado inicial del formulario, texto del aviso de solape, `rolEnAsignacion` (espejo del backend, que es quien manda) |
| `utils/kmUtils.js` | `parseKm`: quita el "." solo cuando es de verdad separador de miles en español (`/^\d{1,3}(\.\d{3})+$/`, «45.000», «1.234.567») — sin esto `parseInt("45.000")` corta en el punto y guarda 45 en vez de 45000. **No** lo quita de un decimal mal tecleado («4.5», «45.5»): eso devuelve `null` (dato inválido), no un número distinto por accidente. Vacío/nulo es «sin lectura», no cero. No toca cómo se muestra después (eso es `toLocaleString()`). Espejo backend: `backend/src/utils/km.utils.js` (`limpiarMilesKm`, mismo criterio, usado como `customSanitizer` de express-validator) |
| `utils/imageCompress.js`, `imageUtils.js`, `matricula.js` | Compresión previa a subir, URL de imagen, normalización de matrícula |
| `context/AuthContext.jsx` | `useAuth`: usuario, roles, `hasPermission`; `impersonando`, `impersonar(id)`, `terminarImpersonacion()` (§6.3) |
| `utils/impersonacion.js` + `components/common/FranjaImpersonacion.jsx` | Guardar/restaurar la sesión del superadmin en `imp:*` y la franja ámbar bajo el Navbar mientras dura (§6.3) |
| `context/FeaturesContext.jsx` | `useFeatures`: flags activos; `errorCarga` si falló `GET /features/active` (la lista se queda vacía y la portada enseña el error en vez de redirigir, §3.2) |
| `context/NotificationContext.jsx` | `useNotification`: toasts |
| `hooks/useDebounce.js`, `usePWAInstall.js` | |
| `hooks/useVistasPrevias.js` | Vistas previas `blob:` de las fotos aún sin subir de los asistentes (lista o `{ clave: File }`; devuelve la misma forma) y su liberación. **Trampa:** se llama desde el asistente, que se monta sin fotos, y no desde un componente que se monte ya con ellas: en local, `StrictMode` desmonta y monta, la limpieza libera las URL y el `useMemo` no las rehace → imágenes rotas |
| `hooks/useNavegacion.js` | Que «atrás» vuelva a donde se estaba, como se estaba: `useEstadoEnUrl` (estado de pantalla en la URL, con `replace`), `useVolver(alternativa)` (el «‹ Volver»), `usePanelEnUrl` (panel encima que el atrás del móvil cierra), `useBuscadorEnUrl` (buscador con el texto en local y la URL reposada), `hayAtrasEnLaApp`, `paginaDeUrl`. Reglas y trampas en §8 «La navegación hacia atrás» |
| `utils/flota.js` | Cómo se pinta cada estado del mapa, los filtros y los textos de antigüedad del dato. **Espejo de** `backend/src/utils/flota.utils.js`: los estados los calcula el backend y aquí solo se traducen. Los colores son hex LITERALES porque los consume el SVG del marcador de Leaflet, fuera de React, y Tailwind purgaría una clase compuesta al vuelo |
| `components/camera/` | `CameraCapture` (orden forzado de fotos) + `PhotoSilhouette` + `useCameraStream` (stream, orientación, flash/linterna, gran angular en exteriores) + la revisión de cada foto: `analizarFoto` (Blob → píxeles) y `detectorVehiculo` (carga de TensorFlow y del modelo). Ver §3.5. **Solo en `npm run dev`**: botón «Saltar fotos (local)» (`fotosDePrueba.js`), ver §3.6 |
| `utils/calidadFoto.js`, `utils/encuadreVehiculo.js` | Lo que DECIDE si una foto merece aviso (borrosa, movida, oscura, quemada / ambulancia cortada, lejos o ausente). Puro, sin navegador, con tests. §3.5 |
| `components/flota/MapaLeaflet.jsx` | El mapa. **Leaflet a pelo, sin `react-leaflet`**: la 5.x exige React 19 y aquí vamos por el 18, así que habría que quedarse clavado en la 4.x hasta migrar React, y lo que necesita esta pantalla son tres llamadas. El mapa se crea UNA vez, los marcadores se reutilizan por clave (recrearlos cerraría el popup que el usuario tuviera abierto) y el encuadre automático se hace **solo la primera vez**: rehacerlo en cada refresco daría un salto cada 30 s. Teselas de OpenStreetMap, sin clave; la atribución no es opcional, es la condición de uso |
| `components/common/` | `Modal`, `ConfirmDialog`, `StatusBadge`, `LoadingSpinner` (solo `PageLoading`), `Toast`, `InstallPWAButton`, `SWUpdater`, `AvisoAppDesactualizada` (426, §3.3), `FalloPantalla` (ErrorBoundary de toda la app, §3.3), `ProtectedRoute`, `ComentariosIncidencia`, `VehicleExpirationAlerts`, `AvisosPush`, `AlarmaSinIniciar` (§2.5) |
| `components/common/VehicleExpirationAlerts.jsx` | Las alertas flotantes de caducidad (abajo a la derecha, solo admin/superadmin). **Arrancan plegadas** (2026-10-17, pedido del usuario: tapaban la pantalla en cada carga): solo se ven «Gestionar» y el botón rojo `bg-bad-600` «Ver N alertas»; las tarjetas salen al pulsarlo. El plegado vive en memoria, no en `localStorage`: cada recarga vuelve a plegarlas, y como `Layout` no se desmonta al navegar, lo abierto sigue abierto entre páginas |
| `components/common/AvisosPush.jsx` | Además del alta/baja, el bloque plegable «¿Suena demasiado flojo o llega tarde?»: `AjustesDelTelefono` elige entre `AjustesIPhone` y `AjustesAndroid` según `esIOS()`. Son instrucciones del SISTEMA OPERATIVO, no ajustes de la app — están aquí porque el volumen y el tono no se pueden tocar desde el código (§2.5) |
| `components/common/PermisoCamara.jsx`, `PasosDesbloqueoCamara.jsx` | La tarjeta «Cámara de este dispositivo» del perfil y los pasos para desbloquearla por navegador; los pasos los usa también la pantalla de error de `CameraCapture` (§3.5 «Permiso de cámara») |
| `index.css`, `tailwind.config.js` | Estilos. Tailwind **purga** `@layer components` no usadas en `src`. Los grises que cambian con el tema salen de variables (ver «Tema oscuro» abajo) |
| `utils/tema.js` | Tema `claro`/`oscuro`: `leerTema`, `aplicarTema` (pone `data-tema` en `<html>`), `cambiarTema`. Se aplica en `main.jsx` antes del primer render; el botón luna/sol está en `Navbar` |

**Tema oscuro (2026-10-04, v2.3.0).** No es un modo noche de fondo negro:
fondo gris, tarjetas en gris claro y texto hacia el negro, para leer mejor al
sol. Cómo está montado y sus trampas:

- **Escalas separadas por uso.** En `tailwind.config.js`, `textColor`,
  `backgroundColor` y `borderColor` de `neutral` leen de variables CSS
  (`--txt-400…900`, `--fnd-50…200`, `--brd-100…400`, tripletes RGB) que
  `index.css` define en `:root` (= el hex de siempre: el tema claro no
  cambia) y redefine en `html[data-tema="oscuro"]`. Separadas para poder
  oscurecer el texto sin oscurecer los fondos. Texto 50-300 y fondo 300-900
  son fijos: el texto claro va sobre el negro del visor de fotos.
- **No aplastar la escala de texto.** Con todo a «casi negro» los títulos de
  grupo del menú, las cabeceras de tabla y las etiquetas (400) se confundían
  con lo que etiquetan. El 400 se queda en gris medio.
- **Capas de fondo:** `--fondo-app` (página, utilidad `bg-app`) <
  `--fondo-menu` (`bg-menu`) < `--superficie` (`.card`, `bg-superficie` en
  modales, panel de detalle de asignación, desplegables) < blanco (inputs y
  botones, para que se vea qué se toca). Los tintados `bg-neutral-50…` van
  un punto MÁS OSCUROS que la superficie, como en claro respecto al blanco.
  Un panel nuevo que deba seguir el tema usa `bg-superficie`, no `bg-white`.
- Retoques solo del oscuro (cebra de tablas, sombra de tarjeta, raya entre
  grupos del menú) al final de `index.css`, fuera de `@layer`.
- La preferencia va en localStorage `vapss:tema`, **sin** el prefijo de
  entorno de `sessionStorage.js`: es del dispositivo y `limpiarEntorno()` al
  cerrar sesión no debe borrarla.
- **Trampa de desarrollo:** el `npm run dev` no recarga `tailwind.config.js`;
  tras tocarlo hay que reiniciar el servidor o se ve la config vieja.

Tests frontend: `frontend/src/__tests__/{unit,component}` (servicios, utils,
contextos, hooks, pantallas y componentes). Vitest. Helpers comunes en
`src/__tests__/helpers/`: `sesion.js` (`iniciarSesion`, y los usuarios `ADMIN`,
`GESTOR`, `TECNICO`, `SUPERADMIN`, `GESTOR_Y_TECNICO`: sesión real bajo
`PREFIJO`, no `useAuth` simulado) y `montar.jsx` (`montar`, `Avisos`, `Donde`,
`esperarCarga`). No llevan `.test.`, así que ni se ejecutan ni cuentan en la
cobertura.

**Umbrales de cobertura** (`vitest.config.js`): **90 % sentencias, funciones y
líneas y 80 % ramas** sobre TODO `src` salvo `main.jsx`, `sw.js`, `index.css` y
`__tests__/` (plan `docs/planes/cobertura-frontend-90.md`, cerrado en la T5).
Es el suelo acordado, no lo medido (medido al cerrar: ver el plan): pantallas y
componentes cuentan para cubrir errores de red, estados vacíos, permisos por rol
y validaciones. No se bajan para que pase un cambio: quien añade una pantalla
añade su test. En JSX, cada `onClick={() => …}` es una función: hay que pulsar
los botones, no basta con renderizar. **La CI mide cobertura**: el job `build`
de `deploy-frontend.yml` corre `npm run test:coverage` (Node 22, sin
`NODE_OPTIONS`; el informe no se sube como artefacto y `frontend/coverage/` está
en `.gitignore`), así que un umbral incumplido para el deploy. Historial: fin de
T1 77,2/71,0/73,4/78,7; T2 84,5/78,8/80,8/86,2; T3 90,9/85,2/88,3/92,3; T4
95,15 sentencias / 90,11 ramas / 95,71 funciones / 96,24 líneas.

Trampas de tests (T1):
- Fecha fija con `vi.useFakeTimers({ toFake: ['Date'] })` + `setSystemTime`:
  solo `Date`, para que `userEvent` y las promesas sigan con relojes reales.
  Los tests del calendario (`TrabajoList`, `MisTrabajos`) usan
  2026-09-15T10:00Z; con `new Date()` el caso cambiaba cada día.
- `virtual:pwa-register/react` no existe en vitest: alias en `vitest.config.js`
  al stub `src/__tests__/stubs/pwa-register-react.js`, y cada test lo simula
  con `vi.mock`.
- `beforeEach(() => mockFn.mockReset())` **devuelve el mock**, y vitest lo
  ejecuta como limpieza al acabar el test: si el mock rechaza, el test falla
  con ese error aparentemente sin causa. Poner llaves: `beforeEach(() => { … })`.
- `reporteErrores` y `detectorVehiculo` guardan estado de módulo: `vi.resetModules()`
  + `import()` dinámico por caso. Los handlers globales se capturan con
  `vi.spyOn(window, 'addEventListener')` y se llaman a mano.
- jsdom no tiene canvas, `createImageBitmap`, TensorFlow ni `AudioContext`:
  stubs (`getContext`, `toBlob`, `vi.stubGlobal`).
- `window.location`: técnica de `appDesactualizada.test.js` (`delete` + objeto
  y restaurar en `afterEach`), también en `AuthContext.test.jsx`.

Trampas de tests (T2):
- Las `<label>` de `UserForm`, `VehicleForm`, `AdminPanel`… **no llevan
  `htmlFor`**: `getByLabelText` no las encuentra. Se busca la etiqueta y se
  sube a su contenedor (`getByText(/^Nombre/, { selector: 'label' }).parentElement
  .querySelector('input')`) o se usa `getAllByRole('combobox')[n]`.
- `userEvent.setup()` **instala su propio `navigator.clipboard`**: un stub
  puesto antes se pierde. Hay que definir el del test (`Object.defineProperty`)
  DESPUÉS de llamar a `setup()` y borrarlo en `afterEach`.
- Un `<input type="date">` no admite `user.type()`: `fireEvent.change`.
- `AdminPanel` usa `useFeatures`: se simula `FeaturesContext` (no hace falta
  `FeaturesProvider`) y se monta con `montar(…, { auth: false })`.
- `useEstadoEnUrl` no escribe el valor por defecto en la URL: tras volver a la
  página 1 la URL ya no lleva `page=`. Los filtros que se apagan también
  desaparecen.
- `ConfirmDialog` y `Modal` repiten el texto del botón en título y pie
  («Eliminar»): acotar con `within(titulo.closest('div.fixed'))`.
- `AuthProvider` llama a `authService.me()` al montar: en los tests con sesión
  real hay que simular `auth.service.js` (`me` → `null`).
- Los listados pintan tabla Y tarjetas móviles a la vez (jsdom no aplica CSS):
  casi todo sale duplicado, usar `getAllBy*` o acotar con `within`.

Trampas de tests (T3):
- Hay dos `screen`: el de Testing Library y `window.screen` (el del navegador).
  Para simular `screen.orientation` en el hook de la cámara se define sobre
  `window.screen`; el `screen` importado de RTL no es el que lee el código.
- Si un test borra en `afterEach` algo que el desmontaje del componente aún lee
  (`window.screen.orientation`), hay que llamar a `cleanup()` ANTES de borrarlo:
  el `cleanup` de `setup.js` va después y revienta el efecto de limpieza.
- `AlarmaSinIniciar`: `vi.useFakeTimers()` completo y `act(async () => {…})`
  para dejar correr la consulta; `vi.advanceTimersByTimeAsync(30000)` para el
  ciclo de consulta. El `AudioContext` es una clase falsa cuyo `state` se fija
  por test (`running` suena, otro valor pinta «Activar sonido»). La ventana de
  sonido sigue abierta tras «Activar sonido»: la campanada llega a la
  siguiente vuelta del intervalo, no al instante.
- `CameraCapture`: al desmontar programa un `history.back()` con `setTimeout`;
  el `afterEach` espera ~20 ms tras `cleanup()` para que no dispare un
  `popstate` en el test siguiente y cierre su cámara.
- Un test que lanza un `userEvent` largo (más de ~5 clics o muchos `type`)
  puede pasar de los 5 s con la suite entera en Windows. Receta: `userEvent.setup({ delay: null })`
  y `it(nombre, { timeout: 30000 }, fn)`. Es lo que arregló `TrabajoList` («‹» desde
  la ficha) y `UserForm` (email, teléfono y dirección).
- `esperarCarga` lanza si la promesa del servicio rechaza: en los casos de «error
  de red» se hace `await act(() => servicio.mock.results.at(-1).value.catch(() => {}))`.
- `toLocaleString()` depende del ICU de Node: «1.200» o «1200» o «1,200». Los
  tests de kilometraje comparan con regex (`/^1[.,]?200 km$/`).
- Los mocks de `CameraCapture` en los tests de `InicioAsignacion` y
  `FinalizacionAsignacion` completan TODOS los tipos que se les piden,
  aunque se haya tocado la miniatura de uno solo.

Gotcha en `sessionStorage.test.js`: el módulo lee `VITE_APP_ENV` y ejecuta la
migración de claves antiguas **al importarse**, así que cada caso necesita
`vi.resetModules()` + `vi.stubEnv()` y un `import()` dinámico; con un import
estático arriba todos los tests compartirían el primer entorno cargado.

Gotcha de tests de página: **`findBy*`/`waitFor` sondean contra un reloj de
1 s**, y con la suite entera (varios workers jsdom a la vez, en Windows) montar
una página y llegar al estado final puede pasarse de ese segundo aunque solo
tarde ~200 ms cuando el test se ejecuta aislado. `MapaFlota.test.jsx` fallaba
así ~1 de cada 5 `vitest run`. Subir el timeout solo mueve el umbral. Lo
determinista es esperar a la promesa del servicio mockeado dentro de `act`
(`await act(() => servicio.mock.results[0].value)`): al salir, React ya ha
aplicado toda la cadena de estados y efectos, y se afirma con `getBy*`
síncrono. Es el helper `montar` de ese test.

Gotcha de tests con **`lazy()`** (2026-12-07): un componente cargado con
`React.lazy` suspende la primera vez que se pinta en cada fichero de test,
hasta que vitest resuelve el `import()` dinámico, y eso pasa por RPC al
proceso principal: aislado es inmediato, con la suite entera puede pasar del
segundo. `VehicleHistory.revisiones.test.jsx` («subir factura… popup») hacía
`getByText` del popup `SubirFactura` justo tras el clic y fallaba a veces solo
en la suite completa. Receta: **precargar el módulo en un `beforeAll`**
(`beforeAll(() => import('…/SubirFactura.jsx'))`, vale también si está
simulado con `vi.mock`) y esperar con `findBy*`. Comprobado metiendo 3 s de
retraso en la fábrica del `vi.mock`: con la precarga pasa incluso con
`getByText` síncrono. Aplica a lo que se pinte bajo los `lazy()` de
`App.jsx` (Facturas, Almacén, Reposición) si un test lo afirma en síncrono.

### 3.5 Revisión de las fotos de evidencia (calidad y encuadre)

Al hacer cada foto, `CameraCapture` la revisa en el propio móvil y, si algo no
cuadra, lo dice bajo la previsualización («La foto ha salido movida» + cómo
arreglarlo) con dos botones: **Repetir** (destacado) y **Usar igualmente**.

**Regla que no se negocia: nunca bloquea.** Lo pidió así el usuario y es lo
correcto: los umbrales son heurísticos y un falso positivo que impidiera
avanzar dejaría un servicio sin cerrar. Los botones están activos también
mientras se revisa; si el técnico pulsa antes de que acabe, sigue sin aviso.

| Pieza | Qué hace |
|---|---|
| `utils/calidadFoto.js` | Borrosa, movida, oscura, quemada, lisa (lente tapada). Umbrales en `UMBRALES`, perfil de luz por tipo en `PERFIL_POR_TIPO` |
| `utils/encuadreVehiculo.js` | Solo frontal/trasera/laterales: sin vehículo, girada (lateral de lado), cortada por la izquierda/derecha, demasiado cerca, lejos |
| `components/camera/analizarFoto.js` | Reduce la foto a 512 px de lado largo y llama a lo anterior. Dos tiempos: la calidad sale al momento (`onCalidad`), el encuadre cuando responde el detector |
| `components/camera/detectorVehiculo.js` | COCO-SSD sobre TensorFlow.js, con `import()` dinámico. Se precarga al abrir la cámara si hay alguna foto exterior. Cualquier fallo (sin WebGL, sin red) = sin aviso de encuadre, nunca un error |
| `public/modelos/coco-ssd-v1/` | El modelo (7 MB), servido desde nuestro hosting, no desde Google. Lo genera `scripts/cuantizar-modelo.js` |
| `scripts/calibrar-calidad-foto.mjs` | Banco de pruebas de los umbrales (escenas sintéticas degradadas). Correr antes y después de tocar `UMBRALES` |

**Los porqués y las trampas:**

- **Flash = linterna (2026-10-12).** La foto es un fotograma del `<video>`
  (`captureBlob` pinta el vídeo en un canvas), no una foto de la app de
  cámara: no hay destello en el disparo. El botón «Flash» de la barra
  superior enciende la linterna de la cámara (`applyConstraints({ advanced:
  [{ torch }] })`) y queda puesta mientras se encuadra, que además es lo útil
  para niveles y cuadro de noche. Trampas: (1) **solo aparece si el track
  anuncia `torch` en `getCapabilities()`** — Chrome Android sí; la frontal y
  los navegadores sin soporte (iPhone según versión) no enseñan el botón;
  (2) el stream se para en la previsualización y al girar de cámara, y al
  parar el track la linterna se apaga sola: `useCameraStream` la **reaplica
  cada vez que la cámara arranca**, así sigue puesta de una foto a la
  siguiente. `arranqueRef` descarta un `getUserMedia` que responde cuando ya
  se ha pausado, girado o cerrado (antes esa cámara se quedaba abierta y, con
  flash, encendida bajo la previsualización); y como `advanced` no rechaza
  aunque el móvil no aplique la luz, si `getSettings().torch` sale `false` o
  `applyConstraints` falla, el botón vuelve a «apagado» en vez de mentir;
  (3) con la cámara abierta por la app, Android no deja encender
  la linterna del sistema, por eso el aviso de foto *oscura* ya no dice
  «enciende la linterna del móvil» sino «pulsa Flash». Se descartó
  `ImageCapture.takePhoto({ fillLightMode: 'flash' })` (destello real):
  solo Chrome Android, otra resolución y orientación distinta a lo que se ve
  en el visor. Test: `unit/hooks/useCameraStream.flash.test.jsx`.

Regla del visor: nunca recorta los lados. Se pide 4:3; `object-cover` si la pantalla es más apaisada que la imagen, si no `object-contain`. La silueta se mide sobre la parte visible (`areaVideo`). → [Bitácora](BITACORA.md#el-visor-con-zoom-4-3-y-sin-recortar-lados)

- **Gran angular en las exteriores (2026-10-20, v5.5.0).** Tras lo anterior
  siguieron diciendo que había que alejarse más de 3 m. Ya no era recorte:
  la app abría la lente principal (el «1×»), y con ella una ambulancia de lado
  pide 4-5 m; la app de cámara del móvil pasa sola al 0,5× y la gente no lo
  nota. Ahora, en frontal/trasera/laterales (`granAngular` =
  `TIPOS_CON_ENCUADRE`), `useCameraStream` abre lo más ancho que haya:
  (1) una cámara aparte cuya etiqueta lleve «Ultra» (iPhone, Safari 17+:
  «Back Ultra Wide Camera»; «Dual Wide»/«Triple» NO cuentan) → `deviceId
  exact`; (2) si no, un `zoom` mínimo por debajo del de arranque (Android con
  cámara lógica) → se baja al mínimo. Botón **0,5×** en la barra superior para
  volver a la normal; solo sale si hay alguna de las dos vías. En cuadro y
  niveles no se usa: de cerca el ultra gran angular enfoca peor. Trampas:
  (a) las etiquetas solo salen con el permiso dado, así que la primera vez
  abre la normal y salta a la ultra al encontrarla; se recuerda en el módulo
  (`ultraCache`) para el resto de la sesión; (b) `applyConstraints` sustituye
  el conjunto entero: el flash vuelve a pedir el zoom (`zoomRef`) o lo
  deshace, y el cambio de zoom con el botón lleva el flash por lo mismo;
  (c) si la ultra no abre se vuelve a la de siempre, nunca a un error, y solo
  se olvida para la sesión con `OverconstrainedError`/`NotFoundError`: un
  `NotReadableError` (otra app la tiene) se reintenta la próxima vez;
  (d) en Android el zoom se cambia en caliente sobre el mismo track, sin
  reabrir la cámara, y la elección del botón se deriva en el render (no en un
  efecto) para no arrancar con un valor viejo. **Sin comprobar en móvil real.** Un Android que liste
  varias traseras sin nombre («camera2 2, facing back») y sin zoom < 1× se
  queda con la principal: no hay forma de saber cuál es la ancha. Test:
  `unit/hooks/useCameraStream.granAngular.test.jsx`.
- **La nitidez no es el laplaciano de siempre.** Se probó y daba «borrosa» a
  toda foto nocturna del cuentakilómetros (casi todo negro) y no veía las
  movidas. Ahora se mide la *anchura de los bordes* (salto máximo / contraste
  del borde), que no depende de la luz ni de cuánto ocupa el contenido.
- **Movida se detecta por dos vías.** Los bordes gruesos se ensanchan en la
  dirección del movimiento, pero los trazos *finos* (dígitos, agujas del
  cuadro) no: dejan una estela de bordes nítidos. Para esos está la
  «estela» (autocorrelación negativa de la derivada, en 4 direcciones). Un
  damero nítido de la carrocería también da estela a medio periodo; se
  descuenta porque vuelve a correlar en positivo al periodo entero.
- **Cuentakilómetros de noche.** El perfil `cuadro` no mira el brillo medio
  (lo normal es que casi todo esté negro), solo que haya *algo* encendido
  (percentil 99,5). Con poca luz, el consejo de «movida» es apoyar el móvil.
- **El modelo NO va todo a uint8.** Cuantizado entero (4,3 MB) se degrada
  mucho (correlación 0,58 con el original) porque MobileNet lleva la
  normalización fundida en las convoluciones. Va en float16 salvo las capas de
  clasificación (uint8): 7 MB, correlación 0,9994. Detalle en el script.
- **Qué sabe el detector y qué no.** Sabe si hay un coche/camión/autobús (una
  ambulancia sale como «truck» o «car») y su recuadro. No sabe si es ESTA
  ambulancia ni si es el lateral izquierdo o el derecho; no se intenta.

Umbrales calibrados con fotos reales: oscura = nada iluminado (percentil 98); cortada solo por los lados (margen 1 % frente/detrás, 2 % laterales); lisa = sin bordes con luz. → [Bitácora](BITACORA.md#calibracion-de-umbrales-con-254-fotos-reales-de-pro)

- **Empaquetado.** TensorFlow va en el chunk `deteccion` (`vite.config.js`),
  **excluido del precache** del PWA: si no, lo bajaría todo el que instala la
  app aunque nunca abra la cámara. Chunk y modelo los cachea `sw.js` para
  siempre en el primer uso (CacheFirst `deteccion-cache`). Por eso el modelo
  lleva versión en la carpeta: un modelo nuevo va en `coco-ssd-v2/` y se
  cambia la ruta en `detectorVehiculo.js`.

#### Permiso de cámara (2026-12-06, v9.2.0)

Un técnico de Android no podía hacer fotos: tenía la cámara bloqueada para la
web y no sabía quitarlo. **Una web no puede cambiar sus permisos ni abrir los
ajustes del navegador o del móvil**: con el permiso en `denied`, `getUserMedia`
falla al momento y el navegador ya no pregunta. Lo que hace la app:

- **Perfil → «Cámara de este dispositivo»** (`PermisoCamara`): estado con chip
  (permitida / sin decidir / bloqueada / sin comprobar / sin cámara). Sin
  decidir → «Permitir cámara» saca el aviso del navegador (`pedirCamara`, que
  abre y suelta la cámara). Bloqueada → `PasosDesbloqueoCamara` + «Ya lo he
  cambiado, comprobar» + «Recargar la página». Se refresca sola con el
  `change` del permiso y con `visibilitychange` (lo fiable al volver de los
  ajustes de Android). No toca el backend: se ve también impersonando.
- **Pantalla de error de `CameraCapture`**: `useCameraStream` da `errorTipo`
  (`permiso` / `sin-camara` / `otro`) y `reintentar()` (sube `intento`, que
  está en las dependencias del efecto que arranca la cámara). Con `permiso`
  salen los pasos ahí mismo. **No manda al perfil a propósito**: la cámara se
  abre en mitad del inicio o del fin y salir perdería el flujo.
  `NotReadableError` (otra app tiene la cámara) tiene mensaje propio.
- **Pasos por navegador** (`navegadorActual`): Chrome, Samsung Internet (va
  antes que Chrome: su user agent también lleva «Chrome»), iPhone (todos sus
  navegadores son Safari por dentro) y «otro». Con la PWA instalada en
  Android los permisos son los de Chrome.

Trampas: (1) `permissions.query({ name: 'camera' })` lanza en Firefox y en
Safari antiguos → `desconocido`, y entonces solo `pedirCamara` sabe la
respuesta; (2) en Chrome Android, tras cambiar el permiso en los ajustes, a
veces `getUserMedia` no lo ve hasta recargar: por eso el botón de recarga, y
las fotos ya subidas no se pierden (cuentan en `getProgreso`); (3) en los
pasos, «Reintentar» va en negrita como texto: en tests, buscar el botón por
rol. **El desbloqueo de verdad en un Android real está sin probar.** Tests:
`unit/utils/permisos.test.js`, `PermisoCamara.test.jsx`,
`CameraCapture.permiso.test.jsx`, `useCameraStream.permiso.test.jsx`.

---

### 3.6 Saltarse las fotos en local (`fotosDePrueba.js`)

Desde el escritorio no hay cámara (o el navegador la deniega), así que el
asistente de inicio/fin no se podía recorrer. Con `npm run dev`,
`CameraCapture` pinta un botón «Saltar fotos (local)» en la barra superior y
también en la pantalla de error de cámara. Genera un JPEG de verdad (canvas,
«FOTO DE PRUEBA» + tipo + hora) por cada tipo que falta y lo entrega por el
mismo `onComplete` que la cámara.

- **No toca el backend a propósito**: las fotos se suben, pasan por Sharp y
  cuentan en `getProgreso`/`finalizarAsignacion` como las reales, así que el
  cierre se prueba entero. Un atajo en el servidor sería una puerta en
  producción.
- **Va detrás de `import.meta.env.DEV`**, que en cualquier `vite build`
  (PRE y producción) es `false`. El módulo se importa con `import()` DENTRO de
  esa rama: con un `import` estático el botón desaparecía pero el generador
  seguía en el bundle. Comprobación: `vite build` y buscar «FOTO DE PRUEBA» en
  `dist/assets` → no debe salir.
- **Tres candados automáticos** (2026-10-02): (1) `deploy-frontend.yml`,
  paso «Comprobar el build», falla y no publica si «FOTO DE PRUEBA» o
  «Saltar fotos» aparecen en `dist`; (2) `CameraCapture.saltarFotos.test.jsx`
  comprueba que con `DEV=false` el botón no se pinta; (3) en el backend,
  `finalizarAsignacion` da 400 y no escribe nada si falta UNA foto de inicio
  o de fin, y el PUT no admite
  `estado: 'finalizada'` (tests en `asignaciones.controller.test.js`). Los
  tres se han comprobado rompiendo a propósito lo que vigilan.
  **Única excepción al 400 (§6.1), «Continuar sin fotos», por dos caminos:**
  quien tiene `omitir_fotos_vehiculo` y va en la asignación (v77), o cualquiera
  que pueda operarla si el trabajo es de «Fotos opcionales» (v78).
  Eso no es el atajo de local: no genera ninguna imagen, funciona en PRO y
  queda guardado quién lo hizo. El rótulo no puede ser «Saltar fotos» o la CI
  no publica.
- Lo que el backend NO puede saber es si la foto es buena: cualquiera con
  sesión puede subir una imagen cualquiera por la API. Eso ya era así antes
  del atajo; lo que lo controla es la revisión de un admin.
- **Trampa que se arregló de paso**: con `React.StrictMode` (solo en dev)
  la cámara se cerraba nada más abrirse. El efecto del botón «atrás» se monta,
  se desmonta y se vuelve a montar; el `history.back()` del desmontaje es
  asíncrono, llegaba después del segundo `pushState` y disparaba `popstate` →
  `onCancel`. Ahora el desmontaje deja el `back()` en un `setTimeout(0)`
  (`atrasPendiente`, a nivel de módulo) y un montaje en el mismo tick lo
  cancela y reaprovecha la entrada. Mirar `e.state` en `popstate` NO sirve:
  se aterriza en la entrada del router, no en la de la cámara.

#### Piezas comunes de las fotos (2026-12-27)

Lo que inicio, cierre y ficha repetían está en `components/asignaciones/`;
un cambio visual se hace una vez:

| Pieza | Quién la usa | Lo que cambia entre usos |
|---|---|---|
| `CasillasFoto` (cuadrícula) y `CasillaFoto` (una) | `InicioAsignacion`, `FinalizacionAsignacion` | En el inicio, «hecha» y la vista previa cuentan también lo ya subido (`fotoHecha`, `enServidor`). El cuentakilómetros del cierre va con `conMarca={false}`: borde verde sin ✓, como estaba |
| `FotosIncidencia` | Los dos asistentes | La instrucción de la cámara. Los botones «No hay… / Reportar» y el texto de cada paso **siguen separados a propósito**: cambian textos, bloqueo (`incidenciaHecha`) y campo |
| `CuadriculaEvidencias` | `AsignacionDetalle`, inicio y fin | `marcarTardias` (etiqueta «+N min») solo en el inicio, y solo con `fotos_inicio_tarde` |

Las «Fotos aportadas en la incidencia» de la ficha no usan
`CuadriculaEvidencias`: son N fotos sin tipo ni huecos. Son piezas de pintar:
estado, subida y orden de los pasos siguen en cada asistente. Tests:
`component/components/FotosAsignacion.test.jsx`,
`unit/hooks/useVistasPrevias.test.js`.

### 3.7 Fotos de inicio en dos tandas (2026-11-27, v8.2.0)

Las tres de mecánica (aceite, líquidos, cuentakilómetros) se hacen con la
ambulancia dentro; para las cuatro de la carrocería hay que sacarla, y entre
medias el móvil se bloquea. Con las siete en memoria hasta «Finalizar
revisión», a muchos técnicos se les caía la subida o perdían las fotos (el
navegador descarta la pestaña, el token caduca). Ahora `InicioAsignacion`:

- En «Revisión mecánica» el botón es **Guardar** (`seccion.guardar`): sube
  esas tres en el acto y enseña una pausa («Ahora, la carrocería… puedes
  bloquear el teléfono») con «Más tarde» (cierra el asistente) y «Fotos de la
  carrocería →».
- **Al abrir, retoma donde se quedó** (`pasoInicial`): lo que ya está en el
  servidor (`asignacion.evidencias`, `momento='inicio'`) cuenta como hecho y se
  pinta con su miniatura; abre por la primera sección de fotos a la que le
  falte alguna. «Finalizar revisión» solo sube lo que falta.
- La ficha lo dice con `faltaSoloCarroceria` (`utils/pasosAsignacion.js`):
  «Faltan las fotos de la carrocería» + «Hacer fotos» en `AsignacionDetalle`,
  el aviso de la barra de pasos y `textoEstadoAmbulancia` de `utils/trabajos.js`.

**El backend no cambia**: ya aceptaba las fotos de inicio de una en una (una
por tipo+momento, la segunda reemplaza) y el aviso push «fotos de inicio
completas» sale solo al llegar a las siete. **Trampa:** la carrocería hecha
más de `FOTOS_INICIO_TARDE_MINUTOS` (30) después de «Inicio de la asignación»
sale como «Fotos de inicio subidas tarde» para gestión; eso es correcto (es lo
que mide), pero con dos tandas es más fácil que pase. Tests:
`component/pages/InicioAsignacion.test.jsx`.

**Con las fotos omitidas (v77)** `InicioAsignacion` no pasa por las secciones
`photos` (`vecina`, `pasoInicial`), no hay pausa de carrocería y la revisión
de material y las incidencias siguen. `omitidas` es estado propio porque la
ficha no se recarga con el asistente abierto.

**«Revisión de material» (v50), entre la mecánica y la carrocería** (desde
v12.9.0, 2026-12-12, pedido del usuario; antes iba delante de la mecánica). El
orden es aceite/líquidos/cuadro → «Guardar» → material → «Guardar» → pausa →
carrocería: todo lo de dentro antes de sacar la ambulancia. Sale solo si
`asignacion.revision_material.exigida` y
no `exenta` (§6.1 «Revisión de material (v50)»). Va con «Guardar» (endpoint
propio, `registrarRevisionInicio`) por la misma razón que la mecánica: lo
guardado no se pierde si el móvil se bloquea. `InicioAsignacion` construye las
secciones con `seccionesInicio(conRevision)` y las **fija una sola vez al
abrir** (`useState`): si cambiaran con el asistente abierto, `step` apuntaría
a otro paso. `pasoInicial` abre por la primera sección sin terminar, en ese
orden; si la revisión ya estaba hecha (orden de antes), la mecánica salta a la
pausa. **Los textos siguen el mismo orden** con `tocaRevisionMaterial`
(`utils/pasosAsignacion.js`; ficha, barra de pasos, `siguientePaso` y
`textoEstadoAmbulancia`): «Falta la revisión de material» solo sale con la
mecánica subida; `revisionInicioPendiente` sigue siendo lo que bloquea. El
backend no impone orden entre fotos y revisión. Con la revisión ya en el servidor, el paso pinta
`ResumenRevisionMaterial` y «Siguiente» no envía nada.

## 4. Base de datos

Tablas (dónde se crean): `schema.sql` → `users, roles, user_roles,
login_attempts, refresh_tokens, vehicles, trabajos,
trabajo_usuarios, vehicle_images` + eventos de limpieza (las vistas
`v_users_roles` y `v_trabajos_activos` ya no se crean desde la v40). Migraciones → `vehicle_revisiones`,
`vehicle_incidencias` (v2), `audit_logs`, `error_logs` (v3), `permissions`,
`role_permissions` (v4), `asignaciones_libres` (v6), `app_features` (v9),
`incidencia_comentarios` (v13), `push_subscriptions` (v17),
`asignaciones_libres.aviso_sin_iniciar_at` (v18 + v19),
`asignaciones_libres.material_usado` (v21), `asignacion_usuarios` (v23),
`trabajos.descripcion/ubicacion` + ciclo de vida en `trabajo_vehiculos` +
`trabajo_vehiculo_responsables` (v25, retirados en v54), `v54_retirar_v25` (borra esas dos tablas y las columnas `trabajos.activado_por/motivo_finalizacion_anticipada`, `vehicle_images.trabajo_id`, `vehicle_incidencias.trabajo_id`), `asignaciones_libres.llegada_servicio_at` (v26), `asignaciones_libres.fin_servicio_at` (v29), `error_logs.origen/user_agent/ocurrido_at` (v30), `vehicles.asignaciones_purgadas` (v27, contador de la retención), `informe_mensual` (v28, informe de un mes archivado antes de purgarlo, §2.7), `impersonaciones` (v31, sesiones de «Ver como» para poder revocarlas, §6.3), `facturas` (v32, con el PDF dentro, §2.8), `facturas.vehicle_id/revision_id` (v36, facturas de mantenimiento, §2.8), `asignaciones_libres.trabajo_id` + `trabajos.coordinador_user_id/cerrado_at/cerrado_por` + estado `pendiente_cierre` (v33, el trabajo padre), `trabajos.ubicacion_url` (v34, enlace de Google Maps, §6.2), `trabajo_coordinadores` (v35, varios coordinadores, §6.2), `trabajos.coordinador_como_conductor` (v65, llamar «Conductor» al coordinador, §6.2), `vehicles.km_proximo_mantenimiento` + `vehicle_revisiones.km/km_proximo` (v37, mantenimiento por km, §2.9), `vehicles.aviso_mantenimiento_km` (v38, candado del push de mantenimiento, §2.9), `trabajo_jornadas` + `asignacion_jornadas` + `asignaciones_libres.horario_propio` (v39, jornadas por día, §6.1), estado `previsto` de `trabajos` (v41, trabajo a semanas vista sin ambulancia ni coordinador, §6.2), `trabajos.evento_inicio/evento_fin` (v42, horas del evento dentro del trabajo, §6.2), `asignaciones_libres.solo_personal` + `vehicle_id` NULL (v43, asignación de solo personal sin ambulancia, §6.1), `material_productos` + `material_lotes` + `material_movimientos` (v44, almacén de material, §2.10), `asignacion_material` (v45, productos gastados al cerrar una asignación, §2.10; ya no se escribe salvo PWAs viejas), `asignacion_gasto_tandas` + `asignacion_medicacion` + `medicamentos.es_suero` (v67, gasto durante el servicio, §2.10), `trabajos.presupuesto_id` (v70, el trabajo que nace de un presupuesto aceptado; solo lo ve la administración, §2.17), `presupuestos.logo` (v73, logo del PDF, §2.17), `postulantes` + `postulante_adjuntos` + `postulantes_buzon` + `postulante_correcciones` (v71, CV del buzón de RRHH y avisos de datos mal sacados, **fuera del backup**, §2.16; perfil y carnet en v72), `trabajos.aviso_cierre_olvidado_at` (v47, candado del recordatorio de trabajo sin cerrar, §6.2), `asignaciones_libres.gasto_material/material_repuesto_at/material_repuesto_por` (v48, reposición del material gastado, §2.11), tipos `botiquin` y `logistica_nave` de `trabajos.tipo` (v49: es un ENUM, así que un tipo nuevo de trabajo pide migración además de `TRABAJO_TIPOS` en `backend/src/config/constants.js` —lo valida `trabajos.routes.js`—, `TRABAJO_TIPOS`/`TIPO_LABELS` en `frontend/src/utils/constants.js` ; las `<option>` salen solas de ahí desde 2026-12, §8 «Un tipo de trabajo nuevo»), `tareas_programadas` (v52, última pasada de cada tarea programada, §2.1 «Tareas programadas»), `schema_migrations` (control). Filas, no tablas: rol `superadmin` (v3),
permisos y su reparto (v4), flags (v9, v20), rol `tes_conductor` (v22),
email liberado en usuarios ya borrados (v24).

**Chat (v53, §2.12):** `chat_conversaciones` (tipo `trabajo` con `trabajo_id` o `administracion` con `empleado_id`, cada uno `UNIQUE`), `chat_mensajes` (índice `(conversacion_id, id)`), `chat_lecturas` (PK `(conversacion_id, user_id)`: leído y `push_at` por usuario) y `chat_difusiones`. En `users`, `avisos_chat_todos` (v63): preferencia de Administración de recibir el push de todos los chats. Todas `utf8mb4` y **fuera de los backups** (§2.12).

Relaciones clave:

```
users ─N:M─ roles (user_roles) ─N:M─ permissions (role_permissions)
vehicles 1─N asignaciones_libres (user_id = responsable PRINCIPAL, created_by = admin)
asignaciones_libres 1─N asignaciones_libres (tramo_de, v61: tramo → su raíz; solo guarda el evento, §6.1)
trabajos 1─N trabajos (trabajo_padre_id, v61: de qué trabajo se encadenó, §6.2)
trabajos 1─N asignaciones_libres (trabajo_id, v33; NULL = asignación del modelo antiguo)
trabajos N─1 users (coordinador_user_id, v33: el coordinador PRINCIPAL, orden 0 de la lista)
trabajos N:M users (trabajo_coordinadores, v35: orden; TODOS ven todas las ambulancias y cierran)
trabajos 1─N trabajo_jornadas (v39: el horario por días, plantilla; CASCADE)
asignaciones_libres 1─N asignacion_jornadas (v39: lo que se ficha cada día; CASCADE)
asignaciones_libres N:M users (asignacion_usuarios: rol responsable|personal, orden)
vehicles 1─N vehicle_images (asignacion_id | trabajo_id, tipo_imagen, momento inicio/fin/general)
vehicles 1─N vehicle_incidencias (trabajo_id?, reported_by) 1─N incidencia_comentarios
vehicles 1─N vehicle_revisiones
material_productos 1─N material_lotes 1─N material_movimientos (cantidad con signo; vehicle_id = salida a esa ambulancia, v44)
asignaciones_libres 1─N asignacion_material N─1 material_productos (gastado al cerrar; no toca el stock, v45)
asignaciones_libres 1─N asignacion_gasto_tandas 1─N asignacion_medicacion N─1 medicacion_lotes (gasto durante el servicio; movimiento_id → el `uso`, ajuste_id → la vuelta al quitarla, v67, §2.10)
medicamentos 1─N medicacion_lotes N─1 medicacion_ubicaciones N─1 vehicles (v60; vehicle_id NULL = Enfermería o ampulario (v64, con `nombre`); UNIQUE vehicle_id; lote UNIQUE ubicación+medicamento+cad_clave)
botiquines 1─N asignacion_botiquines N─1 asignaciones_libres (CASCADE; marca de Reposición repuesto_at/descartado, v68, §2.15)
botiquines 1─N botiquin_movimientos N─1 material_lotes (stock propio del botiquín por lote del almacén; carga/devolucion enlazan con material_movimientos `salida_botiquin`/`devolucion_botiquin`; v68)
asignacion_gasto_tandas.botiquin_id → botiquines (NULL = ambulancia) 1─N asignacion_botiquin_material (líneas de la tanda, movimiento_id → el `uso`, v68)
ropa_prendas 1─N ropa_movimientos (cantidad con signo; talla ENUM; empleado_id → users o destino texto, v66, §2.14)
clientes 1─N presupuestos 1─N presupuesto_lineas (importes en céntimos; el presupuesto guarda su copia del cliente y del emisor; v69, §2.17)
presupuesto_contadores (año → `ultimo` / `max_usado`) · presupuesto_ajustes (clave/valor: empresa, pago, validez, condiciones)
presupuestos 1─N trabajos (trabajos.presupuesto_id, v70, `ON DELETE SET NULL`; solo lo ve la administración, §2.17)
medicacion_lotes 1─N medicacion_movimientos (cantidad con signo); medicacion_movimientos.repone_id → el descarte que repone, relacionado_id → la otra mitad de un traslado / cambio de fecha (v60, §2.13)
asignaciones_libres 1─N asignacion_revisiones_material (UNIQUE asignación+momento 'inicio'|'fin', ON DELETE CASCADE) 1─N asignacion_revision_material_items N─1 revision_material_productos (v50, revisión de material: §6.1; el item copia el nombre del producto; v51: la cabecera lleva `repuesto_at`/`repuesto_por`, §2.11 «Faltas de la revisión»)
vehicles 1─N facturas (vehicle_id, v36: de mantenimiento; NULL = de proveedor) ─N:1 vehicle_revisiones (revision_id, opcional)
users    1─N push_subscriptions (una por navegador; endpoint único, ON DELETE CASCADE)
trabajos 1─N asignaciones_libres (trabajo_id, v33: las ambulancias del trabajo)
trabajos N:M users (trabajo_usuarios = el EQUIPO DEL TRABAJO: la gente asignada, vaya o no en
                   una ambulancia; ve la ficha y quién va, no la evidencia. 
```

Estados: asignación `programada → activa → finalizada | cancelada`; el
trabajo se DERIVA de sus asignaciones (§6.2) y va `programado → activo →
pendiente_cierre → finalizado`, y el último paso solo lo da el coordinador
(§6.1); incidencia
`pendiente → en_revision → resuelto`. Borrado lógico con `deleted_at`.
`vehicles.alias` es el titular visible; `matricula` es única.

**`asignacion_usuarios` (v23) es quién va en la asignación**. En una ambulancia
de trabajo los responsables se llaman «Conductores» (1..N, ver §6.1); sin tabla ni columna nuevas. `user_id` se
conserva como responsable principal (el `orden` 0) y lo mantiene
`guardarMiembros` en la misma transacción. Se conserva porque el frontend se
sube a mano y durante un rato un frontend viejo habla con el backend nuevo
mandando `user_id` suelto en TODO PUT (`leerMiembros` lo acepta; al crear es el
único responsable y al editar **solo cambia el principal**: los demás
responsables y el personal se conservan, o un formulario viejo recortaría la
lista sin avisar), y porque flota, historial y
avisos lo usan de respaldo. La PK `(asignacion_id, user_id)` impide que la
misma persona figure dos veces, también como responsable y personal a la vez.
**Trampa:** una fila de `asignaciones_libres` insertada a mano, sin sus
miembros, solo la ve su `user_id` (el listado y `ownership` lo aceptan de
respaldo). Le pasó a `scripts/seed-local.js`, que corre después de las
migraciones y por tanto no recibe el relleno de v23: ahora lo repite él.

**Ojo:** `schema.sql` es solo la base (10 tablas de la v1) y empieza con
`DROP TABLE`: solo sirve para una base vacía. Le faltan
`asignaciones_libres` y las demás. La fuente real es `schema.sql` +
`migrations.js`, que reescribe también las v2–v8 antiguas con guardas.
`scripts/setup-db.js` hace las tres cosas (schema, seed y migraciones) y sale en
rojo si una migración falla; comprobado 2026-09-26 contra una base vacía: queda
idéntica a la local (23 tablas, 25 migraciones, 16 filas de `role_permissions`)
y una segunda pasada no aplica nada. Repetido 2026-10-18 con la v40: 29 tablas,
ninguna vista, una sola collation, 39 migraciones y 15 filas de `role_permissions`.

La v40 borró las vistas, `access_admin` y `test_rol_api`, y pasó `app_features`/`schema_migrations` a `utf8mb4_unicode_ci`. Las vistas son de root: el errno 1227 se traga y en bases viejas siguen hasta un `DROP VIEW` como root. `migration_v4.sql` no se aplica a mano: resucitaría `access_admin`. → [Bitácora](BITACORA.md#v40-limpieza-segura-de-la-revision-de-la-bd)

**Lo que quedó pendiente de la revisión (2026-10-17), por tener riesgo:**
- (Hecho) Retirar el **modelo v25**: ver §6.2 «Retirado el modelo v25 (v54)».
- El tipo de foto legacy `niveles_liquidos` (0 fotos en PRO): quitarlo del ENUM
  reconstruye `vehicle_images`.
- Los «principales» duplicados (`asignaciones_libres.user_id`,
  `trabajos.coordinador_user_id`): hoy cuadran con sus listas, pero hay que
  mantener las dos.
- Dos fuentes para la última ITV/ITS/revisión: los campos del vehículo
  (editados a mano) y `vehicle_revisiones` (1 fila en PRO).
- `DATETIME DEFAULT CURRENT_TIMESTAMP` en tablas viejas: un `INSERT` a mano
  desde el contenedor (Europe/Madrid) escribe hora local, el fallo de la v16.
- Texto con doble codificación («GestiÃ³n») en filas cargadas a mano o
  pegadas desde fuera: se arregla con
  `CONVERT(CAST(CONVERT(col USING latin1) AS BINARY) USING utf8mb4)` sobre las
  filas afectadas.

`deleteUser` sufija también el email con `__del_<id>` (como username y dni) por el `UNIQUE uq_email`; la v24 reparó los usuarios ya borrados. → [Bitácora](BITACORA.md#email-de-usuario-borrado-no-se-liberaba-arreglo-y-v24)

---

## 5. Cómo se añade un cambio de esquema

1. Añadir el bloque `vN_nombre` al array `MIGRATIONS` de
   `backend/src/config/migrations.js` (idempotente: `IF NOT EXISTS`,
   `ensureColumn`). **Sin registrarlo ahí, el `.sql` de `/database` no se
   ejecuta.**
2. Opcional: dejar copia en `database/migration_vN.sql`.
3. Test en `backend/src/__tests__/unit/config/migrations.test.js`.
4. Probar desde cero con `/verifica` (BD local vacía).
5. **Que sea aditiva** respecto al código que ya está en producción. En el
   deploy la migración corre (`scripts/migrar.js`) **antes** de sustituir el
   contenedor, mientras el código viejo sigue sirviendo, y si falla se queda
   sirviendo él con lo que se haya aplicado (MySQL no revierte DDL). Borrar o
   renombrar una columna/tabla que el código viejo lee: primero un deploy que
   deje de usarla, después otro que la quite. Detalle en §9.

**Migraciones en dos tandas (`PENDIENTES_DE_TANDA` en `migrations.js`).** Una migración destructiva que el backend en PRO aún lee se escribe y se deja en `PENDIENTES_DE_TANDA` (fuera de `MIGRATIONS`): tanda 1, el código que deja de usarlo; tanda 2, días después, repetir en PRO el `COUNT` de lo que borra, sacarla de la lista y desplegar. Motivo: durante el deploy el backend viejo convive unos segundos con la migración y, si leía lo borrado, da 500 sin vuelta atrás (MySQL no revierte DDL). Mientras una esté en la lista, ninguna migración nueva puede depender de ella (puede llevar número mayor: el runner mira el nombre en `schema_migrations`, no el orden). `runMigrations(lista)` acepta otra lista solo para los tests (`TODAS_LAS_MIGRACIONES`). **Hoy la lista está vacía**: `v54_retirar_v25` (tablas `trabajo_vehiculos`/`trabajo_vehiculo_responsables` y columnas `trabajos.activado_por/motivo_finalizacion_anticipada`, `vehicle_images.trabajo_id`, `vehicle_incidencias.trabajo_id`; lanza si encuentra datos) y `v56_retirar_flags_decididos` (los 13 flags de §7) se aplican desde la tanda 2 del 2026-12-08, comprobado antes en PRO: 0 filas v25 y solo PWA 12.4.0 en el log.

Última migración: **v78_trabajo_fotos_opcionales** (`trabajos.fotos_opcionales` TINYINT DEFAULT 0 tras `formacion`, §6.1 y §6.2; los «no repite» llevan `trabajos.fotos_opcionales` en `COLUMNAS_V72`). Antes **v77_omitir_fotos_vehiculo** (`asignaciones_libres.fotos_inicio_omitidas_at/_por` y `fotos_fin_omitidas_at/_por`, las `_por` con FK `ON DELETE SET NULL`, y el permiso `omitir_fotos_vehiculo`, §6.1; los «no repite» llevan las cuatro en `COLUMNAS_V72`). Antes **v76_vehiculo_revision_material** (`vehicles.revision_material`, §6.1). Antes **v75_trabajo_telefono_contacto** (`trabajos.telefono_contacto` VARCHAR(30) NULL tras `ubicacion_url`, §6.2; en `COLUMNAS_V72` de los tests). Antes **v74_trabajo_formacion** (`trabajos.formacion` TINYINT DEFAULT 0, §2.7 y §6.2; los «no repite» llevan `trabajos.formacion` en `COLUMNAS_V72`). Antes **v73_presupuestos_logo** (`presupuestos.logo` ENUM vapss/viana, DEFAULT vapss, §2.17; los «no repite» de los tests llevan `presupuestos.logo` en `COLUMNAS_V72`). Antes **v72_postulantes_perfil** (`postulantes.perfil/perfil_origen/carnet/carnet_tipos/carnet_origen` + índice `idx_postulante_perfil`, y `perfil`/`carnet` en el ENUM `postulante_correcciones.campo`; solo añade, §2.16). Antes **v71_postulantes** (`postulantes`, `postulante_adjuntos` —CV en MEDIUMBLOB—, `postulantes_buzon` —UID por carpeta— y `postulante_correcciones` —avisos de datos mal sacados—, y el permiso `ver_postulantes`, §2.16; la v70 va entre la v69 y la v71 en el array `MIGRATIONS`: el runner aplica por nombre). Antes **v70_trabajos_presupuesto** (`trabajos.presupuesto_id` con índice y FK `ON DELETE SET NULL`, fase 2 de Presupuestos, §2.17; los «no repite» de los tests llevan `trabajos.presupuesto_id` en `COLUMNAS_V57`/`V58`). Antes **v69_presupuestos** (`clientes`, `presupuestos`, `presupuesto_lineas`, `presupuesto_contadores`, `presupuesto_ajustes`; permiso `gestionar_presupuestos` solo para administrador y superadmin, §2.17). Antes **v68_botiquines** (`botiquines`, `asignacion_botiquines`, `botiquin_movimientos`, `asignacion_botiquin_material`; ENUM de `material_movimientos.tipo` + `salida_botiquin`/`devolucion_botiquin`; `material_movimientos.botiquin_id` y `asignacion_gasto_tandas.botiquin_id`; permiso `gestionar_botiquines` con `REPARTO_V68`; los «no repite» llevan las dos columnas en `COLUMNAS_V57`/`V58`, §2.15). Antes **v67_gasto_durante_servicio** (`medicamentos.es_suero` + `asignacion_gasto_tandas` + `asignacion_medicacion`, §2.10; los «no repite» llevan `medicamentos.es_suero` en `COLUMNAS_V57`/`V58`). Antes **v66_ropa** (`ropa_prendas` + `ropa_movimientos`: ropa por prenda y talla, solo crea tablas, §2.14). Antes **v65_coordinador_como_conductor** (`trabajos.coordinador_como_conductor`, solo el rótulo). Antes **v64_ampularios** (ENUM `medicacion_ubicaciones.tipo` + `ampulario`, columna `nombre` y las cuatro ubicaciones de ampulario, §2.13; los «no repite» de los tests llevan `medicacion_ubicaciones.nombre` en `COLUMNAS_V57`). Antes **v63_avisos_chat_todos** (`users.avisos_chat_todos` TINYINT NOT NULL DEFAULT 0; la enciende a fjtamayo solo al crear la columna, §2.12 «Push»). Antes **v62_comprobaciones_fin** (`asignaciones_libres.comprobaciones_fin` JSON NULL, §3.3: «Al dejar la ambulancia»). Antes **v61_trabajos_encadenados** (`asignaciones_libres.tramo_de` y `trabajos.trabajo_padre_id`, con índice y FK `ON DELETE SET NULL`, §6.1). Antes **v60_medicacion** (catálogo, ubicaciones, lotes y movimientos de medicación; solo crea tablas, catálogo y ubicaciones, §2.13). Antes **v59_reposicion_descartar** (marca «descartado» en el gasto y en las faltas, §2.11). Antes **v58_anonimizacion** (`users`: `baja_at`, `aviso_anonimizar_at`, `conservar_hasta`, `anonimizado_at`, y asegura `ultimo_acceso_at` por si llega antes que la v57; §6.5). Antes, **v57_sesiones_accesos** (`users.ultimo_acceso_at` y `refresh_tokens.rotado_a`, §2.4 «Sesiones robadas»). Antes **v55_permisos_bd** (permisos en BD, §6.4; la v54 y la v56 se aplican desde la tanda 2 del 2026-12-08, §5; antes v53_chat, tras v52_tareas_programadas, v51_revision_material_repuesto, v50_revision_material y v49_trabajo_tipos_botiquin_logistica; no hay v46: era el inventario de las ambulancias, descartado, §2.10). (En alguna BD local puede
aparecer un `v23_vehiculo_cartrack_id`: es de un trabajo descartado, está muerto
y no existe en el código.)

---

## 6. Roles y permisos

Roles: `superadmin > administrador > gestor > tecnico / enfermero / medico /
tes_conductor` (tabla `user_roles`, N:M). **Quién puede hacer qué sale de los
permisos de la BD** (`permissions`, `role_permissions`), no de nombres de rol en
el código; la única excepción es el **superadmin**, que se salta todo por
código. Backend: `requirePermission(...)`, `ocultarSinPermiso(...)`;
frontend: `hasPermission(...)` y `requiredPermission` en `ProtectedRoute`. El
catálogo, el reparto y las trampas, en **§6.4**. El usuario normal queda
acotado a **Mis trabajos**.

**Quién gestiona usuarios (2026-09-26).** Admin y superadmin, todo (el rol
`superadmin` solo lo da, quita o edita otro superadmin). El **gestor** crea y
edita usuarios **solo por debajo de su rol**: ni puede dar `gestor`,
`administrador` ni `superadmin`, ni tocar a quien ya los tiene; a sí mismo solo
puede guardarse la ficha sin cambiar sus roles. «Por debajo» = no es rol de
mando (superadmin o algún permiso fuera de `PERMISOS_SIN_MANDO`: §6.4), para
que un rol creado a mano al que un día se le den permisos de gestión no pueda
repartirlo un gestor. Resetear contraseñas, activar/desactivar y borrar son de
quien tiene `administrar_usuarios` (§6.4). Todo
en `users.controller` (`motivoRolProhibido` + `motivoGestor`). **Los roles que llegan se normalizan antes de comprobar nada** (`normalizarRoles`: minúsculas, sin espacios, sin repetir): la tabla compara sin distinguir mayúsculas y las listas del código no, así que «Administrador» o «Superadmin» esquivaban las reglas; `GET
/users/roles` ya solo le devuelve al gestor los roles que puede dar, y
`UserList`/`UserForm` esconden lo que no puede hacer (el backend es quien manda).

**Filtro por rol en `/usuarios` (2026-10-03).** `GET /users?role=<nombre>`
filtra por un rol; `?role=sin-rol` saca los que no tienen ninguno (la mayoría
en producción). El literal lleva guion a propósito: los nombres de rol solo
llevan `[a-z_]`, así que ningún rol real puede chocar con él; está duplicado en
`users.controller` (`ROL_FILTRO_NINGUNO`) y `UserList` (`SIN_ROL`). Si `role`
llega repetido se usa el primero (un array en el `= ?` daba error de SQL). Las
opciones del selector parten de `ROL_LABELS` y se completan con
`GET /users/roles`: esa ruta al gestor solo le da los roles que puede repartir,
y sin `ROL_LABELS` no podría filtrar por administrador.

**Los roles no son excluyentes.** Un administrador o un gestor pueden llevar
además `tecnico` porque también salen de servicio. Por eso `isOperacional()`
(back y front) significa «personal de campo **sin mando**» y devuelve `false`
en cuanto hay mando (§6.4): es el predicado que *recorta* lo que se ve
(flota y trabajos), y ese recorte dejaba al administrador sin un solo vehículo
que asignar. Para preguntar «¿sale con la ambulancia?» a secas,
`tieneRolDeCampo` (permiso `trabajo_de_campo`).

**Los roles no se crean desde la app** (`POST /users/roles` se retiró en
2026-12: ninguna pantalla lo llamaba): SQL a mano o una migración, con nombre
en `[a-z_]`. **La fila sola no gana nada** (ni acceso, ni «de campo»): hay que
darle permisos por el mismo camino (§6.4); no hay UI para editarlos.
Como tecnico/enfermero/medico/tes_conductor, sin permisos de gestión queda
acotado a **Mis trabajos**.

En pantalla el nombre de BD no se pinta tal cual: `ROL_LABELS`/`labelRol()`
(`frontend/utils/constants.js`) lo traducen («TES Conductor»), con respaldo al
nombre crudo para los roles creados a mano. Lo usan `RolBadge` y `UserForm`.

### 6.1 Quién hace qué en una asignación

> **Conductores (2026-12; de 1 a N desde v12.10.0).** En una ambulancia **de un
> trabajo** (no solo personal) los «Responsables» se llaman **Conductores** y
> son **uno o varios**: son las filas `rol='responsable'` de
> `asignacion_usuarios` (sin tabla ni columna nueva), así que heredan todo lo
> de esta tabla y **cualquiera de ellos** inicia, sube fotos y finaliza. Cierran
> la ambulancia pero **no el trabajo** (eso es del coordinador, §6.2). No hay
> tope en la app salvo el de 20 de los validadores; las libres y «Solo
> personal» siguen la misma regla y solo cambia el nombre (`llevaConductor`/
> `etiquetaQuienLleva` de `utils/miembrosAsignacion.js`). **Trampa:** una PWA
> anterior a v12.10.0 que edite una ambulancia con varios conductores deja al
> primero y pasa los demás al Equipo (lo avisa en el formulario). Entre v10.3.0
> y v12.9.x era exactamente uno: ver [BITACORA.md](BITACORA.md) §6.1, 2026-12-13.

**Continuar sin fotos (v77, ampliado en v78).** Saltarse las fotos del
vehículo al iniciar y al finalizar, tras confirmarlo. Regla única en
`puedeOmitirFotos` (`asignaciones.service`): ni solo personal ni tramo, hay que
poder operarla (`puedeOperar`) y además:

- el trabajo es de **«Fotos opcionales»** (`trabajos.fotos_opcionales`, v78):
  basta con eso (también un técnico responsable, o gestión aunque no vaya); o
- permiso `omitir_fotos_vehiculo` + miembro (v77). Un admin que va de
  «personal» la opera por `manage_trabajos`.

La pantalla no calcula nada: lee `puede_omitir_fotos`, que añade `fichaPara`
en el controlador (depende del usuario, por eso no va en
`getAsignacionCompleta`). **Trampa:** toda respuesta que `AsignacionDetalle`
meta en `setAsig` tiene que pasar por `fichaPara`, o el botón desaparece en
silencio tras esa acción.

En una cadena manda **el trabajo de la salida (la raíz)**: un tramo no tiene
fotos propias, y marcar el hijo no quita las de la salida del padre. Desmarcar
no anula lo ya omitido. Mover la asignación a otro trabajo conserva la omisión
de inicio (borrarla pediría esas fotos con el servicio en marcha).

- Inicio: `POST /asignaciones/:id/omitir-fotos-inicio` (se guarda al
  confirmar, idempotente). Fin: `omitir_fotos_fin: true` en `/finalizar`, para
  no dejar una omisión colgando de una asignación sin cerrar.
- **Trampa:** al omitir las de inicio, las hechas y aún sin subir esperan a
  «Finalizar revisión»; si se cierra el asistente antes, se pierden (y sin
  revisión de material no se puede reabrir). Aceptado por el usuario: por eso
  el aviso no promete que se conserven.
- Columnas `fotos_{inicio,fin}_omitidas_{at,por}` en `asignaciones_libres`.
- **Se resuelve en el progreso** (`conOmision`: `completo`, sin `faltantes`,
  `omitidas`; `completado` queda real), así llegada, jornadas, cierre y
  tramos no saben nada. `uploadEvidencia` usa el progreso real a propósito
  (si luego se suben las siete, sale su push).
- **Cambiar de ambulancia borra la omisión de inicio** (`updateAsignacion`):
  valía para la anterior.
- Solo se saltan las fotos: revisión de material, km, comprobaciones,
  incidencias y motivo siguen obligatorios.

| Acción | Responsable | Personal | Gestión (`manage_trabajos`) |
|---|---|---|---|
| Verla (Mis asignaciones, detalle) | sí | **sí** | sí |
| Activar / fotos de inicio / finalizar | sí (cualquiera de ellos) | **no** | sí |
| Subir evidencias (`ownership` incluido) | sí | **no** | sí |
| Registrar incidencia desde la asignación | sí (la incidencia queda a su nombre) | **no** | sí (`manage_incidencias`; atribuye al principal o a quien elija) |
| Apuntar material gastado y medicación durante el servicio, corregir un texto, quitar una medicación (v67, §2.10) | sí | **sí** | sí |

La regla vive en `rolEnAsignacion` (backend); el frontend solo esconde
botones (`mi_rol` en el listado, `rolEnAsignacion` del util en el detalle).
Que una persona se solape en fechas con otra asignación abierta **no se
bloquea**: create/update devuelven `solapes` y el formulario pinta un aviso.

**«Inicio de la asignación» no antes de media hora de la hora prevista, para
nadie** (gestión incluida): un servicio de las 8:00 se inicia desde las 7:30.
`activarAsignacion` devuelve 400 con la hora desde la que se puede
(`diaYHoraEnEspana`, en hora española). El porqué: `inicio_real_at` es la
evidencia de cuándo empezó el servicio, y pulsarlo la noche antes la falseaba.
El corte es `INICIO_ANTICIPADO_MAX_MINUTOS` (backend `config/constants.js`,
espejo en `frontend/utils/constants.js`); en pantalla lo aplican
`inicioServicioPermitidoDesde`/`esProntoParaIniciar` (`dateUtils`) con
`useAhora`, que refresca cada 30 s para que el botón se habilite solo:
`InicioAsignacion` deshabilita el botón y explica desde cuándo, el
«Activar» de `AsignacionList` pasa a «Desde dd/MM HH:mm» y la tarjeta de
`MisAsignaciones` dice «Se puede iniciar desde dd/MM HH:mm» (su «Activar» se
quitó el 2026-10-12: ver «Pasos de la asignación»).
Trampas: (1) solo se mira mientras `inicio_real_at` es NULL, para que repetir
la pulsación siga siendo idempotente; (2) **no** se mira el estado: el cron
pasa a `activa` a la hora prevista, así que una `activa` sin hora real ya está
dentro de la ventana, y una que gestión puso `activa` a mano por `PUT` antes de
tiempo sigue sin poder sellarse antes de la media hora; (3) `uploadEvidencia`
no exige la ventana — el asistente no deja llegar a las fotos sin pasar por el
botón, pero la API a pelo sí. Los trabajos (feature oculta) conservan su
propia regla de 24 h en `activarTrabajo`.

**«Inicio de la asignación» tampoco con una ambulancia que está en otro
servicio, para nadie (2026-10-30).** `ambulanciaEnOtroServicio` +
`textoAmbulanciaEnOtroServicio` en `activarAsignacion`: 400 si otra asignación
viva (`programada`/`activa`, sin borrar) con el mismo `vehicle_id` **la tiene a
la misma hora** (doble reserva) o **ya está iniciada, sin cerrar y dentro de su
horario previsto**. El texto dice dónde está (trabajo o asignación) y manda
avisar a la oficina. Al planificar sigue siendo solo aviso
(`buscarVehiculoOcupado`, «Ambulancia ya ocupada» más abajo); el usuario eligió
bloquear solo al iniciar, que es el último momento antes de salir de base.
Origen (PRO, 2026-10-30): dos trabajos eran **el mismo servicio creado dos
veces** (el segundo, ocho minutos después de editar el primero, con el nombre
escrito distinto, mismo equipo y coordinador; los avisos de solape no pararon
a nadie). Una ambulancia estaba a la misma hora en los dos, iba al día
siguiente, y se inició. Se arregló a mano por SQL, con filas en `audit_logs`
que llevan `motivo`. Trampas:
- **La doble reserva bloquea a los dos lados**: el primero que pulse no puede
  iniciar hasta que gestión borre o mueva la que sobra. Es a propósito.
- **«En marcha» solo cuenta hasta el `fecha_fin` previsto de la otra.** Sin ese
  corte, un servicio olvidado sin cerrar bloqueaba la ambulancia al día
  siguiente, y cerrarlo exige sus fotos de fin, que quizá nadie puede hacer ya.
  Lo olvidado lo marca «Sin cerrar» (§6.2).
- Como la media hora, solo se mira mientras `inicio_real_at` es NULL: repetir
  la pulsación sigue siendo idempotente.
- **Compara el rango entero de la asignación, no sus jornadas** (v39): una
  ambulancia en un evento de lunes a viernes cuenta como ocupada también de
  noche, entre jornadas. Si un día hiciera falta usarla en ese hueco, habría
  que comparar con `asignacion_jornadas`.
- **Relevo con la misma ambulancia** (A de 8 a 14, B de 14 a 20): B puede
  pulsar desde las 13:30 por la media hora, pero mientras A siga en marcha y
  antes de su fin previsto sale «ya está en marcha». Se resuelve cerrando A, o
  solo a las 14:00.

**Vocabulario: asignación frente a evento/servicio (decisión del usuario,
2026-10-03).** Son dos parejas distintas y los textos tienen que dejarlo claro:
- **Inicio / Fin de la asignación**: lo primero y lo último del día, en base y
  con las fotos. Botones «Inicio de la asignación» (`inicio_real_at`) y
  «Finalizar asignación» (`finalizado_at`). En la ficha y en las tarjetas los
  títulos son **«Inicio en base» / «Fin en base»** (las horas reales) e
  **«Inicio previsto en base» / «Fin previsto en base»** (`fecha_inicio` /
  `fecha_fin`) — decisión del usuario 2026-10-12, para que la hora prevista se
  lea como la de salida/vuelta a base y no como la del evento. Los botones
  conservan su nombre. Hasta entonces: «Inicio/Fin de la asignación» e
  «Inicio/Fin previsto». Trabajos (`TrabajoDetail` y la tarjeta
  de trabajo del `Dashboard`) siguen con «Fin previsto».
- **Inicio / Fin evento/servicio**: llegar al lugar donde se interviene y
  abandonarlo. Botones «Inicio evento/servicio» (`llegada_servicio_at`) y
  «Fin evento/servicio» (`fin_servicio_at`).

**Pasos de la asignación y un solo botón principal (2026-10-12).** La
revisión de usabilidad de ese día vio que el técnico no sabía qué botón tocaba:
seis nombres parecidos, la acción debajo de una docena de datos y, a veces, dos
botones azules a la vez. **No se renombró nada** (los nombres son decisión del
usuario, arriba); se añadió:
- `utils/pasosAsignacion.js` (con tests): `pasosAsignacion(asig)` da los cuatro
  pasos en orden —Inicio de la asignación → Inicio evento/servicio →
  Fin evento/servicio → Finalizar asignación— con su `situacion`
  (`hecho`/`actual`/`pendiente`/`no_consta`) y su hora. Los dos del evento
  llevan `opcional` en los datos, pero la barra **no** pinta «(opcional)»
  (quitado a petición del usuario el mismo 2026-10-12); en una cerrada sin
  ellos salen «No consta», no pendientes. El inicio no cuenta como hecho hasta tener las fotos (`progreso`
  de la ficha o `progreso_fotos` de la de un trabajo; sin ninguno, no se le
  pone pega). La pinta `components/common/PasosAsignacion.jsx`, solo informa.
- **`AsignacionDetalle`**: la barra va lo primero y, justo debajo, la acción del
  momento (equipo/coordina, inicio, llegada, fin del evento, «Finalizar»); los
  datos, incidencias y fotos van después. Mientras falte marcar el evento
  (`faltaLlegada || faltaFinServicio`), «Finalizar asignación» es `btn-secondary`:
  sigue ahí porque el evento es opcional. Sin pulsar el inicio, la tarjeta
  amarilla dice «Inicio de la asignación» y su botón «Empezar» (con el inicio
  pulsado, «Faltan fotos de inicio» / «Subir ahora», como antes).
  Al salir de los asistentes (`?paso=`), como sea, se recarga la ficha, y cada
  cambio tras la primera carga llama a `onCambio`: `TrabajoDetail` refresca con
  él la cabecera que se ve detrás, **en silencio** (no con su `load`, que si
  falla saca del trabajo: sin cobertura echaría al técnico) (v12.9.1).
- **«Activa» ya no se enseña**: en BD solo quiere decir que pasó la hora
  prevista (el cron la activa sola) y salía «Activa» pegado a «Sin iniciar».
  `estadoVisible(a)` la parte en «Sin iniciar» (rojo) y «En curso» (azul); el
  resto, con su etiqueta de siempre. Lo usan la cabecera del detalle,
  `MisAsignaciones`, `AsignacionList` y las tarjetas de ambulancia de
  `TrabajoDetail` (que ya no repiten debajo el texto si coincide). El filtro
  por estado de `AsignacionList` sigue diciendo «Activa»: filtra por la BD.
- **`TrabajoDetail` → «Tu ambulancia»** lleva también la barra.
- **`MisAsignaciones`**: un solo botón, que abre la ficha: «Inicio de la
  asignación», «Continuar» o «Ver» (equipo, o antes de la media hora previa,
  con «Se puede iniciar desde…» debajo). Se quitó su «Activar», que marcaba el
  inicio desde el listado saltándose el asistente de fotos, y «Abrir jornada».
  El «Activar» de `AsignacionList` (gestión) sigue.

Solo cambiaron los textos: columnas, rutas, funciones y acciones de auditoría conservan el nombre viejo (`llegada`, `arrive_asignacion`, `activate_asignacion`); en el código «llegada» = inicio evento/servicio. Trabajos sigue con «Inicio de servicio». → [Bitácora](BITACORA.md#nombres-antiguos-de-los-botones-de-inicio-y-fin)

**«Inicio evento/servicio» (v26; se llamó «Llegada a evento/servicio» hasta el
2026-10-03).** Entre el inicio (recoger la ambulancia y
fotografiarla) y el trabajo en el sitio va el desplazamiento; la llegada es la
hora real a la que empieza el servicio en el punto establecido. En
`AsignacionDetalle`, con las fotos de inicio completas y sin llegada aparece
la tarjeta «¿Has llegado al evento/servicio?» (`faltaLlegada`) **junto a** «Finalizar
asignación», no en su lugar (desde el 2026-10-12, con «Finalizar» en secundario
mientras tanto: ver «Pasos de la asignación»). `registrarLlegada` pide responsable o `manage_trabajos` (el
personal no), `estado = 'activa'` con `inicio_real_at`, y la tanda de inicio
completa (`getProgreso`); si ya hay hora devuelve 200 sin tocar nada, antes de
mirar el estado, para que un reintento no dé error. El `UPDATE` lleva
`llegada_servicio_at IS NULL` y solo audita (`arrive_asignacion`) si afectó a
la fila: dos toques cruzados sellan y auditan una vez. **Es OPCIONAL, por
decisión del usuario (2026-09-25): ni la pantalla ni `finalizarAsignacion` la
exigen**, porque quien olvide pulsarla tiene que poder cerrar el servicio igual.
No convertirla en obligatoria sin preguntar. Una asignación sin llegada
(olvido, o anterior a v26) tiene NULL («no consta») y se pinta con `—`.

**«Fin evento/servicio» (v29, 2026-10-01; se llamó «Fin del servicio»
hasta el 2026-10-03).** La inversa de la llegada, pedida por
el usuario: en base «Inicio de la asignación» + fotos; en el evento «Inicio
evento/servicio»; al terminar allí «Fin evento/servicio»; y de vuelta en base
«Finalizar asignación» con las fotos de fin. Entre llegada y fin va el tiempo en el sitio;
del fin al cierre, la vuelta. `registrarFinServicio` es un calco de
`registrarLlegada` (responsable o `manage_trabajos`, no-op 200 si ya hay hora,
`UPDATE … fin_servicio_at IS NULL`, audita `end_service_asignacion` solo si
afectó a la fila), con una diferencia: **exige la llegada**, no el inicio ni
las fotos, porque la llegada ya los exige. Por eso, quien se olvidó de la
llegada tampoco puede marcar el fin: fin sin llegada no mide nada, y se decidió
así a falta de que el usuario pida lo contrario. En `AsignacionDetalle` la
tarjeta «¿Has terminado en el evento/servicio?» (`faltaFinServicio`) sustituye a la de la
llegada en cuanto esta se registra, y va **junto a** «Finalizar asignación».
**También es OPCIONAL**: `finalizarAsignacion` no la exige. Trampa de nombres:
el botón de cierre se llamaba «Finalizar servicio» y se renombró a «Finalizar
asignación» (como ya decía el Dashboard), y el 2026-10-03 el usuario pidió además
renombrar «Fin del servicio» a «Finalización del evento» (los dos botones
seguían sonando a lo mismo) y, ese mismo día, dejar la pareja en
«Llegada a evento/servicio» y «Fin evento/servicio», y al final en
**«Inicio evento/servicio»** y **«Fin evento/servicio»** (ver «Vocabulario»
más arriba). Solo cambiaron los textos (botón, tarjeta, ficha,
toasts, mensajes de la API, auditoría en `AdminPanel`); la columna
`fin_servicio_at`, la ruta `/fin-servicio`, `registrarFinServicio` y la acción
`end_service_asignacion` conservan el nombre viejo para no migrar nada. La
llegada se renombró igual (ruta `/llegada`, columna y acción
`arrive_asignacion` intactas). Llegada y fin del evento/servicio **avisan por push a gestión** (`avisarLlegadaEvento`, `avisarFinEvento`,
§2.5), dentro del `if (affectedRows)`, igual que la auditoría. Informes
lo usa para las horas «en el evento/servicio» de cada técnico (§2.7).

**El motivo de fin anticipado se pide en «Fin evento/servicio», no al
finalizar la asignación (decisión del usuario, 2026-10-04).** Lo que acaba
antes de tiempo es el evento; la vuelta a base y las fotos de fin no explican
nada. **La hora con la que se compara es `finEventoPrevisto`** (backend en
`asignaciones.controller`, espejo en `utils/trabajos.js`): el fin del evento
del trabajo si lo tiene (v42, §6.2) y, si no, el `fecha_fin` de la ambulancia.
Hasta v42 era siempre `fecha_fin`, que desde el 2026-10-12 es la vuelta a
base: el partido que acaba a las 12:00 con la ambulancia de vuelta a las 13:00
pedía motivo en todo servicio normal. Lo mismo vale abajo para «Finalizar
asignación» y el paso «motivo» de `FinalizacionAsignacion`; el informe sigue
midiendo cierres tardíos/anticipados contra `fecha_fin` (es la vuelta a base,
§2.7). Si se pulsa antes de esa hora, la tarjeta de `AsignacionDetalle`
(`finAnticipado`) muestra un textarea y el botón no se habilita sin texto;
`registrarFinServicio` lo vuelve a comprobar con el reloj del servidor (400 sin
motivo, sin tocar la fila), lo guarda en **la misma columna `motivo_fin`** de
siempre (sin migración; pasada esa hora guarda NULL aunque llegue uno) y lo
audita en `end_service_asignacion` (`anticipado`, `motivo_fin`).
**Red si se olvida el botón (mismo día):** el fin del evento es opcional y
exige la llegada, así que `finalizarAsignacion` vuelve a pedir el motivo
**solo** si es antes de `finEventoPrevisto` y **no hay `motivo_fin` guardado**
(`pideMotivo`; 400 sin él), y `FinalizacionAsignacion` añade el paso «motivo»
con la misma condición, calculada una vez al abrir (si se recalculara, al pasar
esa hora con el asistente abierto cambiaría el número de pasos bajo `step`).
Se mira el motivo y **no** `fin_servicio_at` a propósito: un fin del evento
pulsado tras `fecha_fin` (sin motivo) seguido de una `fecha_fin` ampliada por
gestión, o una asignación en curso de antes del cambio, cerrarían antes de hora
sin motivo. Con motivo ya guardado no se pide, y los dos `UPDATE` usan
`motivo_fin = COALESCE(?, motivo_fin)` con NULL: **no cambiarlo por
`motivo_fin = ?`**, pisaría con NULL el que ya había.
**Reloj del móvil frente al del servidor:** la pantalla decide con
`new Date()` si enseña el campo, y el servidor con `ahora()`. Si discrepan y el
servidor lo exige, el 400 lleva `errors: [{ field: 'motivo_fin' }]` y la
pantalla reacciona: `AsignacionDetalle` enseña el textarea (`forzarMotivo`) y
`FinalizacionAsignacion` inserta el paso del motivo justo antes de «Confirmar»,
de modo que `step` pasa a apuntar a él (las fotos ya subidas no se repiten).
En la ficha se lee «Motivo de fin anticipado»; las asignaciones anteriores
conservan el que se escribió al cerrar.
**Qué vale como motivo (2026-10-05):** `errorMotivo` (backend
`utils/motivo.utils.js`, espejo `frontend/src/utils/motivo.js`) pide al menos
5 caracteres **ya recortado** (solo espacios no cuenta) y rechaza un mismo
carácter repetido, mirado sin espacios y sin mayúsculas («aaaaa», «a a a a a»,
«AaAaA», «.....»). Se aplica en los cuatro sitios que piden motivo:
`registrarFinServicio` y `finalizarAsignacion` (400 con `errors: [{ field:
'motivo_fin' }]`, así que la pantalla reacciona igual que a un motivo que
falta) (los de trabajos v25 se retiraron en v54).
**No se dan pistas de la regla (decisión del usuario, 2026-10-05):** en las
cuatro pantallas el botón se habilita en cuanto hay texto, nada se avisa
mientras se escribe, y solo al pulsar se enseña el error debajo del campo
(`avisoMotivo`/`avisoMotivoFin`, que se borra al volver a escribir). El mínimo
de 5 se dice abiertamente; la letra repetida da un genérico «Escribe un motivo
válido» **a propósito**, también en el 400 del backend — no cambiarlo por un
mensaje que explique por qué. El caso vacío conserva su mensaje
propio en el backend («Hay que explicar el motivo…»). No mira el contenido más
allá de eso: «asdfg» pasa; la regla es para que no se pueda despachar con una
tecla, no un filtro de calidad.

**Fotos de inicio subidas tarde (2026-09-25).** Olvidar las fotos de inicio
no deja el servicio atascado: se pueden subir hasta que se finaliza
(`uploadEvidencia` solo corta en `finalizada`), y `finalizarAsignacion` exige
la tanda completa. La contrapartida es que una foto «de inicio» subida al
final del turno ya no enseña la ambulancia al recogerla. Por eso, cuando llega
más de `FOTOS_INICIO_TARDE_MINUTOS` (30, backend `config/constants.js`)
después de `inicio_real_at`, **se marca para gestión, sin bloquear nada**:
- `getAsignacionCompleta` → `marcarFotosInicioTarde`: cada evidencia de inicio
  lleva `retraso_min` y `tardia`, y la asignación `fotos_inicio_tarde`
  (`{fotos, max_retraso_min, umbral_min}` o null).
- `listAsignaciones` → columna `fotos_inicio_tarde` (recuento, subconsulta).
- `AsignacionDetalle`: aviso sobre la tanda de inicio y la marca `+1h 35min`
  en cada miniatura tardía. `AsignacionList`: badge «Fotos inicio tarde».
  **Solo `manage_trabajos`**: el técnico no lo ve.
- **Se calcula al leer, no se guarda**: sale de dos horas que ya están en BD.
  Vale para las asignaciones antiguas sin migración, y un cambio del umbral
  afecta también al pasado. Rehacer una foto vuelve a sellar su `created_at`,
  y es lo correcto porque la imagen que se conserva es la tardía.
- Sin `inicio_real_at` (nadie pulsó «Inicio de la asignación») no hay referencia y
  no se marca. Una foto subida antes del botón sale con retraso negativo y
  tampoco se marca.
- **Trampa del corte:** en la ficha es «más de N min» en milisegundos, y en el
  listado `created_at > inicio_real_at + INTERVAL N MINUTE`. Tienen que decir
  lo mismo; comparar minutos redondeados dejaba discrepar la ficha y la lista
  con una foto subida a los 30 min y 20 s.
- El frontend no tiene espejo de la constante: pinta el `umbral_min` que le
  llega. El `title` del badge del listado no lleva la cifra por eso mismo.

**Fin del evento pegado al cierre o sin pulsar: «A revisar» (2026-10-11).**
Pedido por el usuario para pillar a quien se olvida de «Fin evento/servicio» en
el sitio: o lo pulsa ya en base, justo antes de «Finalizar asignación» (y
entonces `fin_servicio_at` no es la hora real y las horas «en el evento» de
Informes, §2.7, salen infladas con la vuelta), o no lo pulsa nunca. Dos motivos,
solo en asignaciones `finalizada`:
- `pegado`: entre `fin_servicio_at` y `finalizado_at` hay
  **`FIN_EVENTO_EN_BASE_MINUTOS` (15) o menos**.
- `sin_fin`: cerrada sin `fin_servicio_at`. Incluye a quien tampoco pulsó la
  llegada, porque el fin la exige (la ficha lo dice). **Solo desde
  `FIN_EVENTO_EXIGIDO_DESDE`** (3-oct 00:00 en hora española, guardado en UTC):
  el botón llegó a PRO el 2-oct a las 19:33, y hasta ese día **todas** las
  cerradas salen sin él. Se mira `inicio_real_at` o, sin él, `finalizado_at`.
  En PRO, a 11-oct, desde el corte solo había una sin fin: el corte no deja
  ruido. No mover el corte hacia atrás.
No bloquea nada ni avisa a nadie: es una marca para revisar.
- **Quién la ve (decisión del usuario): solo administradores, gestores y
  superadmin, y nunca un coordinador ni quien va en la ambulancia**, aunque
  tenga además uno de esos roles (los roles no son excluyentes). Va **por rol**
  (`ROLES_REVISION_FIN_EVENTO`, `esDeRevision`), no por `MANAGE_TRABAJOS`: un
  permiso dado a otro rol no la abre. La regla es `veRevisionFinEvento`.
  **Se filtra en el backend, no en la pantalla**, a diferencia de las fotos
  tarde: a quien no debe verla no le llega el campo.
- Ficha: `marcarFinEventoEnBase` → `revisar_fin_evento` = `{motivo, minutos
  (solo pegado), umbral_min}` o null. **Se añade en `getAsignacion`, no en
  `getAsignacionCompleta`**, porque esa la devuelven también las acciones del
  técnico (activar, fotos, fin del evento, cierre) y le llegaría la marca.
  `AsignacionDetalle` pinta el aviso «A revisar» bajo «Fin evento/servicio».
- Listado: columna `revisar_fin_evento` (`'pegado'`, `'sin_fin'` o NULL; `NULL`
  literal si no es de la oficina) con `SQL_REVISAR_FIN_EVENTO`, y filtro
  `?revisar=fin_evento` (a quien no es de la oficina se le ignora). En
  `AsignacionList`, badge rojo «A revisar: fin evento» / «A revisar: sin fin
  evento» y chip «A revisar» junto a los de estado, que **se suma** al estado
  elegido (va en la URL, `revisar`). El chip no se esconde por rol: la pantalla
  ya solo la abren quienes tienen `manage_trabajos` (`requiredPermission`).
- **Mismos cortes en ficha y listado**: «N min o menos» en milisegundos y
  `finalizado_at <= fin_servicio_at + INTERVAL N MINUTE` (15 min y 20 s ya no
  es); el corte de fecha con `>=` en los dos. El coordinador se mira con
  `trabajo_coordinadores` sobre `al.trabajo_id`, sin el JOIN a `trabajos`,
  porque el `COUNT(*)` del listado no lo tiene y el filtro va en su `WHERE`.
- **Listado de trabajos (2026-10-11, «necesito la notificación en el
  listado, no en el detalle»):** con Trabajos encendido la oficina trabaja
  desde `/trabajos`, no desde `/asignaciones`, y abrir cada trabajo para
  encontrar la marca no le servía. `listTrabajos` añade
  `asignaciones_a_revisar` (cuántas ambulancias del trabajo la llevan; `NULL`
  literal si no es de la oficina) con el **mismo** `SQL_REVISAR_FIN_EVENTO`
  en una subconsulta que llama `al` a la asignación (por eso vive en
  `revisionFinEvento.service`, con `esDeRevision` y `paramsRevisarFinEvento`), y
  el filtro `?revisar=fin_evento` (`> 0`, en el WHERE y por tanto también en
  el COUNT). Sus `?` van **antes** que los del WHERE. Un gestor que coordina
  el trabajo lo ve a 0, y las ambulancias en las que va no le cuentan.
  `TrabajoList` pinta el badge **«Tiempos que no cuadran»** (texto elegido
  por el usuario; el número de ambulancias va en el `title`) y un botón con
  el mismo texto junto a los desplegables (va en la URL, `revisar`). El
  calendario de trabajos no lo lleva. Dentro de la ambulancia sigue diciendo
  «A revisar». Trampa vista al subirlo: el usuario «no veía nada» y era la
  caché de la PWA; antes de investigar, pedir la versión del pie del menú.
- **Con jornadas por día (v39)** no hay «sin fin del evento» que echar de
  menos: el motivo es `jornada_sola` (alguna se cerró sola, olvido del «Fin de
  jornada») o `pegado` con el **último** «Fin de jornada» (`MAX(fin_real_at)`).
  Mismo cambio en `marcarFinEventoEnBase` (lee `asig.jornadas`) y en
  `SQL_REVISAR_FIN_EVENTO`, que gana un `?` (el umbral, antes del corte de
  fecha): `paramsRevisarFinEvento` devuelve ahora 6. Los tests que fijaban la
  posición de los parámetros (listado de asignaciones, `listTrabajos`,
  `detalleTecnico`) se movieron con él. En pantalla: aviso propio bajo la
  lista de jornadas de `AsignacionDetalle` y badge «A revisar: jornada sin
  cerrar» en `AsignacionList` (`TEXTO_REVISAR`/`TITULO_REVISAR`).
- Se calcula al leer: vale para el pasado y un cambio de umbral también lo
  reescribe. La ficha del trabajo (`getTrabajoCompleto`) y `MisAsignaciones`
  no la llevan: las ven coordinadores y técnicos. Dentro del trabajo sale al
  abrir la ambulancia (`AsignacionDetalle`), y solo a la oficina.

**Jornadas por día (v39, 2026-10-17).** Pedido del usuario a raíz de CONGRESO
SEVILLA (TRB-2026-0034, 3 días) y MANIOBRAS CHINCHILLA (TRB-2026-0041, con el
horario de cada día escrito a mano en las notas, turno partido incluido): una
ambulancia de varios días era UNA asignación con un solo juego de sellos, y las
«Horas de asignación» del informe salían de 61 h con las noches dentro.
Decisiones del usuario:
- El administrador define un **horario por día** en el trabajo (uno o varios
  tramos; el turno partido es opcional). Lo **heredan todas** sus ambulancias
  y se puede **personalizar en cada una** (`horario_propio`).
- Cada tramo, el responsable pulsa «Inicio de jornada» / «Fin de jornada», sin
  fotos. Las fotos de inicio van una vez (el primer día, en base) y las de fin
  con «Finalizar asignación» el último, como siempre. En una asignación con
  jornadas, la jornada **sustituye** a «Inicio/Fin evento/servicio».
- Horas de asignación = **suma de jornadas** (los viajes no cuentan).
Modelo: `trabajo_jornadas` es la plantilla (lo que se ve y se edita en el
trabajo); `asignacion_jornadas` son las filas que ficha cada ambulancia. Las
fechas son instantes UTC y el «día» es la fecha española del inicio, así que un
tramo puede pasar de medianoche (máx. 24 h). Reglas de `jornadas.service`:
- **Una jornada fichada no se borra nunca** (su hora real es la evidencia).
  `aplicarJornadas` **compara, no borra y recrea** (revisión del
  2026-10-17): un tramo igual a una jornada sin fichar la deja intacta (id y
  `aviso_sin_iniciar_at`), uno encima de una fichada le mueve la hora prevista
  (**esto se mira antes** que reutilizar una libre por el mismo inicio: al
  revés, la libre estirada quedaba solapada con la fichada), uno con el mismo
  inicio que una libre solo le cambia el fin, y solo se borran las sin fichar
  que ya no están. Recrearlas cambiaba los ids (quien tenía la ficha
  abierta pulsaba sobre una jornada inexistente) y perdía el candado del push,
  que volvía a sonar. Importa porque `AsignacionForm` manda `horario` en cada
  edición de una ambulancia con horario propio, y cualquier cambio del horario
  del trabajo pasa por todas las que lo siguen.
- Una ambulancia que sigue al trabajo (`horario_propio = 0`) recibe solo los
  tramos que tocan **sus** fechas (`tramosDentro`): la que va dos de tres días
  hereda dos. Se recalcula al crearla, al cambiarle fechas o trabajo y al
  cambiar el horario del trabajo (`propagarHorarioDelTrabajo`, solo
  `programada`/`activa`). Con horario propio, sus días no se tocan, **salvo
  los días nuevos del trabajo** (abajo, «Alargar un trabajo»).
- **Alargar un trabajo (2026-10-19).** CONGRESO SEVILLA y MANIOBRAS
  CHINCHILLA se ampliaron un día y no había forma clara de darles horario a
  sus ambulancias ese día: cada ambulancia tiene su propio fin (no se movía
  con el del trabajo, así que `tramosDentro` no le daba el día nuevo) y las
  dos tenían horario propio, al que el trabajo no llega. Arreglo:
  - `PUT /trabajos/:id` con `mover_fin_ambulancias: true` y un `fecha_fin`
    distinto (al minuto) mueve el fin de sus ambulancias **abiertas**
    (`programada`/`activa`, también en curso) que acababan **justo** con el
    trabajo. Las que acababan antes o después, las cerradas y las borradas se
    quedan. Se bloquean primero (asignación → trabajo, como el cambio de
    horario) y el fin «de antes» se **relee con el trabajo bloqueado**: con
    el leído al principio, dos ediciones cruzadas perdían la casilla sin
    decirlo. Sin la casilla no se mueve nada (una PWA vieja no la manda).
    **Al acortar**, no se mueve la que quedaría con el fin antes de su inicio
    ni antes de su última jornada fichada (`MAX(COALESCE(fin_real_at,
    inicio_real_at))`): se quedan como están y se devuelven en
    `ambulancias_no_alargadas` (`{id, nombre}`), que la pantalla avisa
    («No se ha cambiado el fin de …»). **Esas no se tocan en nada**: el
    reparto del horario se las salta (`saltar` de
    `propagarHorarioDelTrabajo`); antes, si seguían al trabajo, perdían las
    jornadas de los días quitados y a la fichada se le recortaba la hora
    prevista (prueba local del 2026-10-19). La casilla sale marcada por defecto,
    así que esto no podía depender de que alguien la desmarcara (revisión
    del 2026-10-19: guardar sin más dejaba intervalos invertidos y borraba
    sus jornadas sin fichar).
    Audita `update_trabajo` con `fecha_fin`, `ambulancias_alargadas` y
    `ambulancias_no_alargadas`, y un `update_asignacion` por cada movida con
    `con_el_trabajo` (antes de cualquier relectura, para que un fallo no la
    deje sin rastro). Devuelve `ambulancias_alargadas` (cuántas) y
    `avisos_alta` (gente o ambulancia ocupada con el fin nuevo, como el alta).
  - Con ambulancias movidas o el horario cambiado, se reparte el horario
    (`propagarHorarioDelTrabajo`) **después** de mover los fines: las que lo
    siguen heredan el día nuevo por sus fechas. A las de horario propio les
    llegan los `diasNuevos` del trabajo (días que el horario nuevo tiene y el
    anterior no) que caen en sus fechas y en los que **no tienen ninguna
    jornada**: personalizar es por día, y un día que se le quitó a mano no
    vuelve porque no es nuevo en el trabajo. Da igual hacerlo en una edición
    (fin + día) o en dos (primero el fin, luego el día). **El primer horario
    de un trabajo no cuenta como días nuevos** (`nuevos` vacío si no tenía
    ninguno): si no, metía todos sus días en las de horario propio,
    también los que se les quitaron a mano. El «antes» se lee dentro de la
    transacción. Solo a una propia **a la que se acaba de mover el fin**
    (`recortar`) se le quitan las jornadas sin fichar que quedan fuera de
    sus fechas; en cualquier otra propagación no se le borra nada.
  - En pantalla: `TrabajoForm`, al cambiar el fin, enseña la casilla «Cambiar
    también el fin de su(s) ambulancia(s)» (marcada, con sus nombres) si hay
    alguna que acababa con él (`ambulanciasQueAcabanConElTrabajo` de
    `utils/trabajos.js`). `AsignacionForm` de una activa ya dice que se puede
    alargar (el backend siempre lo dejó, pero el texto decía «responsables,
    equipo y notas»); con horario propio ofrece «Copiar ese día» con los días
    del trabajo que no lleva (`diasQueFaltanDelTrabajo`), y dice cuándo el
    trabajo tiene horario fuera de sus fechas (`diasFueraDeLasFechas`).
- API: `horario: [{inicio, fin}]` en el trabajo (`POST`/`PUT /trabajos`) y en
  cada ambulancia del alta (`asignaciones[].horario`, con él es propia); en
  `POST`/`PUT /asignaciones`, `horario` (= propio, aunque venga vacío) y
  `horario_propio: false` (= volver a seguir al trabajo). Sin el campo no se
  toca nada. Solo dentro de un trabajo (400 en una suelta). Cada tramo dentro
  de las fechas de quien lo lleva (400). Validador de ruta solo de forma
  (`isISO8601`); orden, solapes y fechas, `leerHorario`.
- Lectura: `getTrabajoCompleto` → `horario`, y `jornadas` +
  `horario_propio` por ambulancia (`leerAsignacionesDelTrabajo`; de una ajena
  no salen: `ambulanciaAjena` es lista blanca). `getAsignacionCompleta` →
  `jornadas` (consulta solo si tiene trabajo, como los coordinadores).
- Auditoría: `create_trabajo` lleva `horario`; `update_trabajo`,
  `horario_antes`/`horario` si cambió; `update_asignacion`, `cambios.horario` y
  `cambios.horario_propio` (`cambiosAsignacion`).
- **Pantalla del administrador:** `components/trabajos/HorarioJornadas.jsx`
  (editor: un bloque por día; «Rellenar los N días» con una hora para todos,
  luego se retoca cada uno; «+ Añadir tramo» para el turno partido; «(+1 día)»
  si pasa de medianoche; lo fichado sale bloqueado) y la lógica pura en
  `utils/jornadas.js` (`horarioDesdeApi`/`horarioAPayload` hacen de puente:
  el formulario piensa en **días y tramos de hora española**, la API en
  instantes UTC; `errorHorario` repite lo que valida el backend; `horarioDentro`
  es el `tramosDentro` del backend). Sale en `TrabajoForm` cuando el trabajo
  dura **24 h o más** (`cruzaDias`) o ya hay horario. Hasta el 2026-11-03
  bastaba con pasar de medianoche, y un servicio de noche (TRB-2026-0126)
  se tomaba por dos días: no pedía las horas del evento. La resta va en hora
  de reloj (sin zona), para que el cambio de hora no la mueva; en cada ambulancia del alta, «Igual que el trabajo» (lista lo que
  hereda) / «Horario propio» (arranca con una copia de lo heredado). En
  `AsignacionForm`, lo mismo solo si va en un trabajo; al editar, «propio»
  arranca con sus jornadas actuales (fichadas incluidas) y volver a «igual»
  manda `horario_propio: false`. `TrabajoDetail` enseña el horario en la ficha
  y «Con horario por días propio» en la ambulancia que lo lleva.

«Rellenar» recorta primer y último día a las horas del trabajo y conserva los días fuera de fechas; el editor valida en vivo; «Finalizar» con jornadas sin fichar pide confirmación; con la anterior abierta sale «Fin de jornada de la anterior». → [Bitácora](BITACORA.md#prueba-local-de-jornadas-por-dia)

- **Cada día de las fechas sale en el editor (`HorarioJornadas`,
  2026-10-19).** Con horario, los días del rango sin tramo salen en la lista
  como «Sin horario» con «+ Poner horario este día», que copia los tramos
  del día anterior más cercano (sin la marca de fichado), o lo que
  propondría «Rellenar», o un tramo vacío. Pedido tras subir «Alargar un
  trabajo»: el usuario alargó CHINCHILLA un día y no supo dónde ponerle el
  horario, porque el día nuevo no salía en ninguna parte y solo se añadía
  con la barra de «Rellenar». Sin ningún horario no se pintan (se empieza
  por «Rellenar»).
- **La barra «Cada día de … a … / Rellenar»** sale si añadiría algún día
  con las horas que tiene, o si ya se han tocado sus horas y queda algún día
  sin tramo (`tocada`): con solo `faltan > 0`, escribir una hora de inicio
  igual a la de fin la escondía con el campo dentro (prueba local del
  2026-10-19), y con solo «hay días sin tramo» salía apagada desde el
  principio en un trabajo que acaba de madrugada (CHINCHILLA, a las 02:30).
  Sin hueco, el botón se desactiva («Con esas horas no cabe ningún día»).
- **Prueba de principio a fin (2026-12-27):** `cd backend && npm run
  prueba:varios-dias` (medio minuto, paso fijo de `/verifica`). Crea su propia
  base (`ambulancia_local_prueba_<pid>`, con todas las migraciones) en el MySQL
  local, lanza `server.js` con `lib/reloj-de-prueba.js` precargado y lo borra
  todo al acabar. Mover el reloj funciona solo porque ningún SQL usa `NOW()`:
  uno nuevo que lo use vería la hora de verdad, no la de la prueba. El
  reloj se salta de día por IPC, y la tarea de cada minuto se dispara a mano
  (`setInterval` de 60 s justos: si `autoActivar` cambia de cadencia, cambiar
  también ahí).
- **Cerrar antes de la vuelta a base pide motivo aunque la última jornada haya
  acabado a su hora:** `finEventoPrevisto` no mira las jornadas y compara con
  `fecha_fin`. En un trabajo de un día eso se arregló con las horas del evento
  (v42); en uno de varios sigue igual (visto el 2026-12-27, sin decidir).
- **Fichar** (`iniciarJornada`/`finalizarJornada`, `POST
  /asignaciones/:id/jornadas/:jornadaId/inicio|fin`): responsable o gestión
  (`cargarJornada`, como la llegada; el equipo no). Calcados de la llegada:
  no-op 200 si ya está sellada (antes de mirar el estado), `… IS NULL` en el
  `WHERE` y auditoría (`start_jornada`/`end_jornada`, en `ACTION_LABEL`) y
  push a gestión solo si selló. El inicio exige asignación `activa` con
  `inicio_real_at` y las fotos de inicio completas (así `haEmpezado` y
  `SQL_SIN_EMPEZAR` no cambian: no se puede fichar sin haber empezado), no
  antes de `INICIO_ANTICIPADO_MAX_MINUTOS` de la prevista, **no una que ya ha
  terminado** (su hora real sería la de hoy) ni una anterior a otra ya
  iniciada.
- **Olvido del «Fin de jornada»** (decisión del usuario): al iniciar la
  siguiente, la abierta se cierra sola a su hora **prevista** con
  `cierre_auto = 1`, en la misma transacción, y la auditoría lo dice
  (`cerradas_solas`). Sus horas no se dan por buenas en el informe. **Solo si
  ya pasó su hora prevista**: una abierta aún dentro de su horario se está
  trabajando, y cerrarla sola le ponía una hora de fin futura (pasaba al
  iniciar la siguiente en su media hora previa con tramos pegados); entonces
  400 «Antes pulsa «Fin de jornada»…», y en pantalla `accionJornada` deja
  «Fin de jornada» como principal mientras siga en su horario.
- **Todo se decide con las jornadas bloqueadas** (`SELECT … FOR UPDATE`
  dentro de la transacción de `iniciarJornada`): la jornada posterior ya
  iniciada, cuáles están olvidadas y si la pedida sigue existiendo. Si la
  ganó otra pulsación, no-op 200; si ya no existe (cambio de horario), **409**
  (`MSG_JORNADA_CAMBIADA`), no un «iniciada» falso. Lo mismo si el id ya no
  está al cargar (`cargarJornada`): 409 «recarga la ficha», no 404. `finalizarJornada`,
  igual: si no selló porque se cerró sola o desapareció, 409 (su motivo no se
  guardó). Errores de dentro de la transacción: `FichajeRechazado`. La
  pantalla, ante un 409, recarga la ficha sola.
- **Carrera «Inicio de jornada» / «Finalizar asignación» y orden de
  bloqueo.** Las dos bloquean primero la fila de la asignación (`SELECT …
  FOR UPDATE`). `iniciarJornada` rechaza si ya no está `activa` (o 409 si ya
  no existe); `finalizarAsignacion`, con jornadas, vuelve a mirar si hay una
  abierta **después** de `sincronizarEstadoTrabajo` (lectura plana: el
  bloqueo del trabajo tiene que ser la primera lectura consistente, «Estado
  del padre»; y ninguna jornada nueva puede confirmarse en medio porque
  `iniciarJornada` espera al bloqueo de la asignación). Su `UPDATE` lleva
  `estado NOT IN ('finalizada','cancelada')`: dos «Finalizar» cruzados ya no
  cierran, avisan y auditan dos veces (el segundo, 400). **Orden de bloqueo
  de todo el proyecto: asignación → trabajo** (finalizar, activar, editar una
  ambulancia, el cron). Por eso `updateTrabajo`, cuando cambia el horario,
  bloquea las asignaciones del trabajo (`ORDER BY id`) **antes** de tocar el
  trabajo: al revés, cambiar el horario a la vez que un técnico finalizaba
  podía interbloquearse (revisión del 2026-10-18). `deleteTrabajo` también:
  bloquea sus ambulancias, las vuelve a mirar (409 si una empezó en el hueco)
  y borra ambulancias antes que el trabajo. Al sincronizar dos trabajos
  (mover una ambulancia), en orden de id. La herencia del horario
  (`heredarDelTrabajo`, lectura plana de la plantilla) va **después** de
  `sincronizarEstadoTrabajo` en el alta y la edición de una ambulancia, para
  no fijar la foto de REPEATABLE READ antes del bloqueo del trabajo. Un camino
  nuevo que toque asignaciones y su trabajo en la misma transacción tiene que
  respetar todo esto. **Pendiente, anterior a las jornadas:** el alta de una
  ambulancia toma un bloqueo S sobre su trabajo por la clave foránea y luego X
  al sincronizar; con un «Finalizar»/«Activar» cruzado del mismo trabajo
  MySQL puede abortar una de las dos (1213, un 500 que se arregla
  reintentando). Lo resolvería reintentar una vez ante `ER_LOCK_DEADLOCK` en
  `transaction()` (`config/database.js`).
- **Fin anticipado:** más de `INICIO_TARDIO_MINUTOS` (30) antes del fin
  previsto pide motivo (`errorMotivo`, 400 con `errors[{field:'motivo_fin'}]`
  como el fin del evento), guardado en `asignacion_jornadas.motivo_fin`. Por
  acabar cinco minutos antes, no (decisión del usuario).
- **Pantalla del responsable:** en `AsignacionDetalle` la tarjeta de la
  jornada del momento sale de `accionJornada` (`utils/jornadas.js`, misma
  regla que el backend): `inicio` si la siguiente ya está en su media hora
  previa (aunque haya una abierta: avisa de que se cerrará sola), `fin` si hay
  una abierta (con motivo si `finJornadaAnticipado`, y `forzarMotivoJornada`
  si el servidor lo pide), `esperar` (botón apagado «desde dd/MM HH:mm»).
  Con jornadas no salen las tarjetas del evento, y «Finalizar asignación» va en
  secundario mientras quede jornada y **no sale con una abierta** (el backend
  da 400). Debajo de las horas, `ListaJornadas`: previsto, real, «No consta»,
  «Pendiente», «Se cerró sola · a revisar» y el motivo. La barra de pasos pasa
  a tres (Inicio → «Jornadas n de m» → Finalizar; `pasosAsignacion`, clases de
  columnas escritas enteras en `PasosAsignacion` por la purga de Tailwind).
  «Tu ambulancia» de `TrabajoDetail` y la tarjeta de `MisTrabajos` usan
  `siguientePaso`/`textoEstadoAmbulancia` con `resumenJornadas`, que lee la
  lista de la ficha o el resumen que trae `misTrab` (`num_jornadas`,
  `jornadas_hechas`, `en_jornada`). `FIN_JORNADA_ANTICIPADO_MINUTOS` en
  `frontend/utils/constants.js` es espejo de `INICIO_TARDIO_MINUTOS`.
- **Jornada sin iniciar** (`vigilancia.revisarJornadasSinIniciar`, en el
  tick del cron justo tras el de asignaciones): pasado
  `AVISO_SIN_INICIAR_MINUTOS` de su hora prevista sin «Inicio de jornada»,
  push urgente a gestión (`avisarJornadaSinIniciar`, tag
  `asig-<id>-jornada-<jid>-sin-iniciar`) y alarma sonora. Candado propio
  (`asignacion_jornadas.aviso_sin_iniciar_at`, dentro del `UPDATE` como el de
  la asignación). Solo con la asignación `activa` **e iniciada** (si no, ya
  suena la de la asignación: serían dos por lo mismo) y **mientras el tramo
  no ha terminado** (después no se puede iniciar y la alarma no tendría
  arreglo; queda «no consta» para el informe). `listarAlarmasSinIniciar`
  devuelve también esas jornadas, con `jornada_id` y `fecha_inicio` = la de
  la jornada; en la app, `claveAlarma` y `tagAviso` las distinguen de la
  asignación (`<id>-j<jid>@…`) y la fila dice «Jornada · Prevista HH:mm».
  Probado en local: avisó al primer tick y sonó en la app.
- Con jornadas, `/llegada` y `/fin-servicio` dan 400
  (`MSG_FICHA_POR_JORNADAS`): la jornada los sustituye. `finalizarAsignacion`
  da 400 con una jornada abierta: cerrarla sola le pondría la hora de base.
  Las que nadie pulsó quedan «no consta».

**Editar una asignación (`programada` o `activa`) permite cambiar también los
responsables**, no solo fechas/notas: `PUT /asignaciones/:id` ya aceptaba
`responsables`/`personal` sin condición (mismo `requirePermission(MANAGE_TRABAJOS)`
que crear/borrar). **Vale también con el servicio en curso y las fotos de
inicio ya subidas**: cambiar quién va no toca la evidencia — las fotos cuelgan
de `asignacion_id`, no de quien las subió, así que el nuevo responsable sigue
desde donde está (fotos de fin y cierre). El vehículo, en cambio, se bloquea
en cuanto hay fotos o incidencias (abajo). Se edita desde el «Editar» del listado (`AsignacionList`) **y** desde
la cabecera de `AsignacionDetalle` (solo `manage_trabajos`, no en
finalizada/cancelada); los dos abren el mismo `AsignacionForm`, que en una
`activa` avisa de lo anterior.

**Trampa de las notas:** el `UPDATE` de `updateAsignacion` usa `COALESCE(?, col)`
para «lo que no venga se conserva», y el formulario manda `notas: null` cuando
se vacían — así que borrar las notas no las borraba nunca. Las notas van aparte
con `IF(?, ?, notas)`: bandera «vienen notas» (`notas !== undefined`) y valor
recortado (vacío → `NULL`). El resto de campos sigue con `COALESCE`; si otro
campo necesita poder vaciarse, hay que sacarlo igual.

**El vehículo solo se puede reasignar mientras la asignación no tenga ni una
foto ni una incidencia, esté `programada` o ya `activa` (desde 2026-10-03;
antes solo en `programada`).** El caso real: el técnico llega a por la
ambulancia, no le vale y **llama por teléfono**; gestión la cambia desde
«Editar» y al técnico le llega el aviso. La trampa que manda: `getProgreso`
(§2.2) cuenta las evidencias por `asignacion_id`, no por vehículo, así que si
se permitiera reasignar con fotos ya subidas, las del vehículo anterior
seguirían dando por completada la tanda del nuevo sin haberlo fotografiado
nunca — se podría cerrar el servicio sin evidencia real, que es justo lo que
el producto existe para garantizar. Por eso el candado va por la
**evidencia**, no por el estado (nada impide subir la foto de "inicio" con la
asignación todavía `programada`, así que el estado nunca fue la señal buena).
Se incluyen las incidencias porque `crearIncidenciaDesdeAsignacion` tiene la
misma trampa: graba `vehicle_id = asig.vehicle_id` y no lo vuelve a tocar si
luego se reasigna. `AsignacionForm` repite la comprobación
(`motivoVehiculoBloqueado`) solo para no hacer el viaje al servidor; quien
manda es el backend.

Lo que arrastra el cambio de vehículo (`updateAsignacion`):
- **Carrera con la primera foto.** En una `activa` el técnico puede estar
  subiendo la primera foto justo mientras gestión guarda. El `UPDATE` repite
  el candado en el `WHERE` (`NOT EXISTS` sobre `vehicle_images` y
  `vehicle_incidencias`, solo si cambia el vehículo); si no toca la fila,
  lanza `VehiculoConEvidencia` dentro de la transacción (deshace también los
  miembros de esa edición) y contesta **409**.
- **`km_inicio` se descarta**: los de la ambulancia anterior no valen ni como
  referencia del cierre (`finalizarAsignacion` compara `km_fin` con ellos). Se
  queda el que venga en esa misma edición o `NULL` (`IF(cambia, ?, COALESCE…)`).
  El formulario vacía el campo al elegir otra ambulancia y lo recupera si se
  vuelve a la original.
- **Aviso `avisarCambioVehiculo`** a los miembros que ya iban, menos a quien
  edita; quien entra en la misma edición recibe el «nuevo servicio», que ya
  nombra la ambulancia nueva. Lleva el **mismo tag** que el «nuevo servicio»
  (`asig-<id>-asignada`) para sustituir en la bandeja el aviso con la
  ambulancia vieja.
- `inicio_real_at` no se toca: es cuándo empezó la asignación, no con qué
  vehículo. La auditoría ya recoge `vehiculo` antes/después.
- **Ambulancia ya ocupada: aviso, no bloqueo** (desde 2026-10-03).
  `buscarVehiculoOcupado` devuelve `vehiculo_ocupado` en la respuesta de
  crear y de editar, junto a `solapes` (que es de personas). Mira otras
  asignaciones `programada`/`activa` con esa ambulancia en `[inicio, fin)` (las fechas del
  trabajo, que no tiene por vehículo). No bloquea porque se encadenan
  servicios y la hora de fin prevista no es la real. Al editar solo se
  pregunta si cambia la ambulancia o las fechas: una edición de notas no
  repite el aviso. `AsignacionForm` lo pinta con `textoVehiculoOcupado`
  (`utils/miembrosAsignacion.js`) tras guardar, igual que `textoSolapes`.

**El kilometraje no retrocede al cerrar un servicio.** `finalizarAsignacion`
rechaza (400) un `km_fin` menor que `vehicles.kilometros_actuales` del momento
— no solo menor que `km_inicio` de la propia asignación, que puede haberse
quedado atrás si otra asignación avanzó el contador mientras esta seguía
abierta. Tanto `getAsignacionCompleta` (`GET /:id`, detalle) como
`listAsignaciones` (`GET /`, listados — incluido el Dashboard, que abre
`FinalizacionAsignacion` directamente con la fila del listado) traen ese dato
como `vehiculo_km_actual`; si solo uno de los dos lo trajera, el aviso previo
del wizard fallaría en silencio según desde dónde se entrara — el backend
seguiría protegido igual, pero el técnico se llevaría un 400 sorpresa al
confirmar, ya con las fotos subidas. Bajarlo a propósito (corregir una lectura
mal anotada) solo se puede desde la ficha del vehículo — `VehicleForm` o el
Resumen de `VehicleHistory` — que **sí** dejan escribir cualquier valor porque
las edita quien ya tiene `manage_trabajos` (admin/gestor/superadmin, por
`manage_incidencias`/`manage_vehicles` en `vehicles.routes`); ambos avisan con un
`ConfirmDialog` antes de guardar si el valor escrito es menor que el actual,
para que bajarlo sea una decisión y no un despiste. El guard
`kilometros_actuales < ?` que ya llevaba el `UPDATE` de vehículo (§ arriba)
sigue ahí como red de seguridad para la carrera entre la validación y el
`UPDATE`, no como la regla en sí — ver el comentario en
`asignaciones.controller.finalizarAsignacion`.

**Ni se dispara (v12.10.2, hallazgo B2 del 13-dic).** Unos km de más dejan el
contador tan alto que los cierres siguientes, con la cifra buena, ya no caben por la
regla de arriba; y hay quien sale del paso sumando uno. `evaluarSaltoKm`
(`utils/km.utils.js`) mide `km_fin` contra la última lectura: la **mayor** entre
`km_inicio` (casi siempre vacío) y `vehiculo_km_actual`, el mismo mínimo de antes.
- Más de `KM_SALTO_AVISO` (1.000): 400 con `errors[0].field = 'km_confirmado'`; se
  acepta reenviando `km_confirmado: true`, y la auditoría guarda `salto_km_confirmado`.
- Más de `KM_SALTO_BLOQUEO` (5.000): 400 siempre, confirmado o no. Si el dato es
  bueno, antes se corrigen los km en la ficha del vehículo.
- Más de `KM_MAXIMO` (7 cifras): 422 en el validador, para que no llegue a la columna.
- Umbrales medidos en PRO el 13-dic; los dos primeros, ajustables por entorno. Es un
  salto, **no el recorrido del servicio**: incluye lo rodado sin asignación.
- Con el vehículo a 0 km (valor por defecto) no hay con qué comparar: solo el máximo.
- El front no replica los números: le llegan en `km_umbrales` (ficha **y** listado, que
  la portada abre el cierre con la fila). Pregunta en el paso de km (`saltoKm`), y si el
  contador cambió con el asistente abierto, al recibir el 400. Lo confirmado es **esa
  cifra**: si se cambia, vuelve a preguntar.

En `VehicleHistory`, `guardar()` devuelve el sentinel `PENDIENTE_CONFIRMACION_KM` (no `false`) al esperar la confirmación del km; no leer `edicion.confirmKm` tras el `await`, es la foto del render anterior. → [Bitácora](BITACORA.md#trampa-de-react-en-vehiclehistory-km)

**Ventana estrecha sin cerrar, a propósito:** el candado se evalúa contra el
`asig` leído al principio de `updateAsignacion`, fuera de la transacción del
`UPDATE`. Si entre esa lectura y el `UPDATE` alguien sube una evidencia o una
incidencia por otra petición, el cambio de vehículo la pasaría por alto. Exige
que dos peticiones distintas lleguen casi al mismo milisegundo sobre la misma
asignación programada — a diferencia del aviso de «sin iniciar» (§2.5), que
sí necesita el guard dentro del `UPDATE` porque el cron reintenta cada minuto
y la ventana se abre sesenta veces por hora. Aquí no hay reintento: se ha
aceptado el riesgo en vez de meter un `SELECT ... FOR UPDATE` dentro de la
transacción. Si se quiere cerrar del todo, es ahí donde iría.

**La asignación dentro de su trabajo (v33, 2026-10-09).** Decisión de producto
del 2026-09-27: el trabajo es el padre; una asignación es UNA ambulancia
dentro de un trabajo, con sus responsables y su equipo (el «personal» de
siempre: en BD sigue `personal`, en pantalla «Equipo»). Plan completo y
decisiones D1–D11 en `docs/PLAN_TRABAJO_PADRE.md` (solo en local). Lo que ya
hace el backend:
- `trabajo_id` sigue siendo **opcional** (fase 8 del plan, pendiente): desde
  2026-12-06 ninguna pantalla ofrece el alta suelta (`AsignacionList` sin
  botón de alta), así que exigirlo es una decisión aparte, que ya no depende de
  ningún flag. Además las PWA ya
  instaladas siguen un rato con el frontend anterior. Las asignaciones que ya
  existían se quedan sin trabajo y funcionan como siempre.
- `getAsignacionCompleta` trae `trabajo` (título, descripción, ubicación,
  fechas, estado y coordinador principal) con un `LEFT JOIN`, y los
  coordinadores (`trabajo.coordinadores`, v35) con **una consulta más, solo si
  la asignación tiene trabajo**: los tests antiguos de este controlador encolan
  las respuestas por orden y una consulta más las desplaza todas; las
  asignaciones sin trabajo (las de esos tests) no la hacen. El listado trae `trabajo_nombre` y filtra con
  `?trabajo_id=N` (o `sin`).
- **Coordinador (D2):** cualquiera de ellos (v35) ve cualquier asignación de su
  trabajo (`esCoordinador` en `getAsignacion`, mira `trabajo.coordinadores`), pero no la opera por serlo: activar, fotos, llegada y
  cierre siguen pidiendo responsable o `manage_trabajos`.
- **D5, la misma ambulancia no va dos veces en un trabajo:** `vehiculoYaEnTrabajo`
  al crear, al cambiar de ambulancia y al mover de trabajo. Cuentan las vivas
  (ni canceladas ni borradas). Va en el controlador y no como UNIQUE porque el
  borrado es lógico y una cancelada tiene que poder convivir con la nueva.
- **Un trabajo puede quedarse sin ambulancias (2026-10-10, deshace la D6):**
  se puede crear sin ninguna y añadirlas después, y cancelar, borrar o sacar
  de él la última. Lo que no se puede es dejar una asignación sin trabajo.
- **D4, fechas fuera de las del trabajo:** se guarda y la respuesta lleva
  `fuera_del_trabajo: true` para que el formulario avise, como los solapes.
- **Mover a otro trabajo** (o meter en uno una antigua): solo `programada` y
  sin fotos ni incidencias, el mismo candado que el cambio de vehículo y por
  lo mismo; el `WHERE` del `UPDATE` lo repite (carrera → 409). Dejarla sin
  trabajo (`trabajo_id: null`) da 400.
- **Volver a programada (2026-10-16).** Nada desactivaba: el cron pasa a
  `activa` toda `programada` con la hora de inicio cumplida, y nada hacía el
  camino de vuelta. El caso real fue el TRB-2026-0040 en PRO: una ambulancia
  se dio de alta con el inicio **ya pasado** (hoy a las 12:55 en vez de
  mañana; probablemente el selector de fecha del móvil propone el día de hoy y
  solo se cambió la hora), el cron la activó al minuto, el trabajo pasó a
  `activo`, y al moverle la hora a mañana **siguió activa**. Se arregló a mano
  por SQL. Desde entonces, en `updateAsignacion`:
  - una `activa` **sin empezar** (`haEmpezado`: ni `inicio_real_at`, ni
    llegada, ni fin del evento, ni fotos, ni incidencias) vuelve sola a
    `programada` si la edición **cambia** la `fecha_inicio` a una futura.
    **Trampa:** el formulario manda `fecha_inicio` en todo `PUT`, la haya
    tocado o no; por eso se compara con la guardada (a precisión de minuto:
    `toUtcIso` corta los segundos) y editar solo las notas no mueve el estado.
    «Futura» es **más de 2 minutos** por delante (`limiteVueltaProgramada`, el
    mismo valor en JS y en el `WHERE`): más cerca, el cron la reactivaría casi
    en el acto con un segundo push de «activada». `haEmpezado` da por empezada
    una fila que no traiga ni la cuenta ni la lista de fotos e incidencias:
    ante la duda, no se deshace;
  - `estado: 'programada'` pedido a mano sobre una `activa` exige lo mismo, y
    da 400 si ya ha empezado (**hasta ese día el `PUT` lo aceptaba sin mirar
    nada**, aunque hubiera fotos) o si la hora ya ha pasado, con el texto de
    `textoHoraPasada` (cuál, a qué hora y qué hacer);
  - la vuelta va en un `UPDATE` **aparte** dentro de la misma transacción, con
    `SQL_SIN_EMPEZAR` y `fecha_inicio > ahora` en el `WHERE` (la carrera con el
    técnico que pulsa «Inicio» o sube la primera foto): pedida a mano es 409;
    por mover la hora, se queda activa sin más. Limpia `aviso_sin_iniciar_at`
    y sincroniza el trabajo. La respuesta lleva `vuelta_a_programada` y
    `AsignacionForm` lo dice; el formulario avisa además, antes de guardar, de
    una hora de inicio ya pasada (`inicioYaPasado`, `AVISO_INICIO_PASADO` en
    `dateUtils`, también en las ambulancias del alta de `TrabajoForm`). Avisa,
    no bloquea: dar de alta un servicio ya en marcha es legítimo.
  - La auditoría sale sola: `update_asignacion` con `cambios.estado`.
  - No se avisa por push de la vuelta: quien recibió el «asignación activada»
    no se entera de que se deshizo.
- **Estado del padre:** todo lo que cambia el estado de una asignación con
  trabajo llama a `estadoTrabajo.sincronizarEstadoTrabajo` **dentro de la
  misma transacción**: crear, activar, finalizar, cancelar o mover por `PUT`,
  borrar y el cron. Todas finalizadas (las canceladas no cuentan) →
  `pendiente_cierre`, nunca `finalizado`: el trabajo lo cierra el coordinador
  (D3). Sin ninguna viva, `programado`. Para saber que un trabajo es del
  modelo nuevo basta con que haya tenido UNA asignación, aunque esté borrada
  (la consulta las trae todas con `borrada`); uno que no ha tenido ninguna
  (recién creado sin ambulancias) no se toca desde aquí: `sincronizarEstadoTrabajo` devuelve `{estado: null, cambia: false}`.
  **Lo primero que hace es `SELECT … FROM trabajos … FOR UPDATE`**: sin ese
  bloqueo, dos cierres cruzados de las dos últimas ambulancias veían cada uno
  a la otra aún `activa` (REPEATABLE READ) y el trabajo se quedaba en `activo`
  sin avisar al coordinador (reproducido contra MySQL en la revisión del
  2026-10-10). Por eso se llama **dentro de una transacción**, también en el
  cron, y el bloqueo tiene que ser la primera lectura de esa transacción: hoy
  los llamadores solo escriben antes.
- El `UPDATE` del padre lleva `estado <> ?` para saber si ESTA llamada
  lo cambió (mysql2 cuenta filas encontradas, no cambiadas): así dos cierres
  cruzados no avisan dos veces al coordinador, y no hace falta marca en BD
  porque el cron nunca deja un trabajo pendiente de cierre (solo activa).
- El cron ya no activa trabajos (v54). Uno arranca cuando arranca su primera
  ambulancia, y sin ambulancias se queda `programado`: se las pueden poner después.

**Solo personal, sin ambulancia (v43, 2026-11-07).** Pedido del usuario: hay
trabajos (o partes de un trabajo) que solo llevan personal, sin ambulancia,
y tienen que fichar horas. Se descartó una casilla en el TRABAJO: las horas
son de cada asignación, no del trabajo, y una casilla así no deja mezclar
(2 ambulancias + un puesto a pie en el mismo evento) y obligaba a una
segunda vía de horas en paralelo. Lo que hay es **una asignación más del
trabajo, sin vehículo**: `solo_personal = 1` y `vehicle_id` NULL, siempre las
dos juntas (el tipo va en su columna, no se deduce del NULL). Decisiones del
usuario: **sin fotos**; **cuenta como ambulancia viva** para sacar un trabajo
de previsto; **horas en global** (las del grupo, como el equipo de una
ambulancia) y **las inicia y finaliza el coordinador**; **se mide como una
ambulancia** en el informe (horas y puntualidad; «las importantes son las de
servicio»).
- **Alta:** en `POST /asignaciones` (`solo_personal: true`, sin `vehicle_id`
  ni `km_inicio`, y obligatoriamente con `trabajo_id`: una suelta da 400) y
  en las `asignaciones[]` del alta del trabajo (`leerAmbulancias`). D5 es de
  ambulancias: puede haber varios grupos de solo personal en un trabajo. El
  validador de la ruta exige `vehicle_id` solo si no es de solo personal
  (`.if`). Pantalla: casilla «Solo personal, sin ambulancia» en
  `AsignacionForm` al añadir desde la ficha del trabajo («+ Añadir ambulancia
  o personal»), y botón «+ Solo personal» en el alta de `TrabajoForm`.
- **El tipo no cambia** después: ni ponerle vehículo ni quitárselo
  (`updateAsignacion` da 400). Se borra y se crea la otra. Con fotos y
  kilómetros de por medio, convertir una en otra dejaba evidencia colgando.
- **Quién la opera (`puedeOperar`):** gestión y sus responsables, como
  siempre, y además **cualquier coordinador del trabajo**. Solo en estas: en
  una ambulancia el coordinador sigue viéndola sin operarla (D2). El
  responsable sigue siendo obligatorio (es a quien se le mide la
  puntualidad, y `user_id` es NOT NULL); el frontend replica la regla en
  `AsignacionDetalle` (`soyResponsable` con `sinAmbulancia && coordinaTrabajo`).
- **Sin fotos ni km:** `getProgreso(id, true)` devuelve un progreso completo y
  vacío (`total: 0`), y así llegada, jornadas y cierre no tienen que
  distinguirla. Lo mismo `progreso_fotos` en la ficha del trabajo.
  `uploadEvidencia` da 400 y borra la imagen que ya guardó el middleware;
  incidencias, 400 (son del vehículo); `km_fin` al finalizar, 400; no se
  toca `vehicles`. No se mira «ambulancia ocupada» ni al planificar ni al
  iniciar. `material_usado` se sigue pidiendo (el personal también gasta
  material). En pantalla, el inicio es un botón directo en la ficha
  (`handleInicioSinAmbulancia`, con la misma media hora de margen), sin el
  asistente de fotos, y `FinalizacionAsignacion` se queda en material (+
  motivo) y confirmar.
- **TRAMPA: ningún INNER JOIN de una asignación con `vehicles`.** Un `JOIN
  vehicles v ON v.id = al.vehicle_id` hace desaparecer en silencio las de
  solo personal: el cron no las activaba, la vigilancia no avisaba de «sin
  iniciar», no salían en la ficha del trabajo, ni en el calendario, ni en el
  informe de horas. Se pasaron todos a LEFT (`asignaciones.controller`,
  `trabajos.controller`, `vigilancia.service`, `informes.service`,
  `server.js`) y **`joinsSoloPersonal.test.js` falla si vuelve a aparecer
  uno**. La única excepción es `flota.getRecorrido`: el GPS es del vehículo y
  una de solo personal da 404 (la ficha no ofrece el recorrido).
- **Cómo se nombra:** «Solo personal» donde iría la ambulancia (listados,
  avisos push con `etiquetaVehiculo`, alarmas, calendario, informes, PDF). En
  SQL va con `COALESCE(v.alias, v.matricula, 'Solo personal')`.
- **Informe:** cuenta como servicio (horas, puntualidad del responsable) y
  queda fuera de la flota (`porVehiculo` y `vehiculos_usados` la saltan; un
  NULL contaba como un vehículo usado).
- **«Fin del evento pegado al cierre» no se marca** (2026-11-08, lo vio la
  verificación): esa marca supone una vuelta a base entre el fin del evento y
  «Finalizar»; sin ambulancia, cerrar justo después es lo normal, y el grupo
  salía en «A revisar» y con sus horas de evento en rojo en el informe
  (`fin_evento_pegado`, grave). `SQL_REVISAR_FIN_EVENTO` (las dos ramas de
  «pegado», evento y jornadas) y `marcarFinEventoEnBase` lo saltan. Siguen
  `sin_fin` (no pulsó «Fin evento/servicio») y `jornada_sola`, que sí valen.
- **Textos:** donde la ambulancia dice «en base», el grupo no (`Inicio
  previsto`, `Inicio de la asignación`…), ni «En camino» / «De vuelta a base»
  (`textoEstadoAmbulancia`: «Iniciada» / «Evento/servicio terminado»), y el
  aviso de hora pasada es `AVISO_INICIO_PASADO_PERSONAL`. **El coordinador va
  siempre en el equipo del grupo** (dicho por el usuario): por eso le sale en
  «Mis asignaciones» y no hace falta avisarle desde «Mis trabajos».

**Revisión de material (v50, 2026-12-06, v9.0.0).** Pedido del usuario: al
iniciar y al finalizar una asignación **con ambulancia**, el responsable marca
en una lista qué equipos hay en la ambulancia (Pulsi, termómetros, DESA,
bomba de infusión… 15, una lista para todas las ambulancias); si deja alguno
sin marcar, explica qué ha pasado. Sin ella no se sigue (inicio) ni se cierra
(fin), y lo valida el backend. Piezas: `services/revisionMaterial.service.js`
(`productosActivos`, `normalizarRevision`, `guardarRevision`, `revisionesDe`,
`exigeRevision`, `revisionInicioPendiente`), `registrarRevisionInicio` y
`productosRevision` en `asignaciones.controller`, `components/asignaciones/
RevisionMaterial.jsx` + `utils/revisionMaterial.js`, y los dos asistentes.

- **«Asignación» = la ambulancia dentro de su trabajo**; la revisión cuelga de
  `asignaciones_libres.id`, así que vale igual para las sueltas del modelo
  antiguo. El trabajo no se toca.
- **Lista en tabla, no en constante** (`revision_material_productos`, sembrada
  con los 15 por la migración): cada revisión guarda una **copia del nombre**
  por fila (`asignacion_revision_material_items.nombre`), así renombrar o
  retirar un producto no reescribe el histórico. Cambiar la lista hoy = una
  migración nueva; la pantalla de administración para editarla se dejó para
  más adelante (decisión del usuario). **El backend exige exactamente el
  conjunto de productos activos en ese momento**: si la lista cambia con el
  asistente abierto, 400 «La lista de material ha cambiado: cierra y vuelve a
  abrir la revisión».
- **Inicio: endpoint propio** `POST /asignaciones/:id/revision-material`;
  **fin: dentro del cuerpo de `finalizar`** (`revision_material`), en la misma
  transacción que el cierre y **después** del `UPDATE … estado NOT IN
  (finalizada, cancelada)`: no queda una revisión de fin colgando de una
  asignación sin cerrar y el doble «Finalizar» no la apunta dos veces.
- **No se rehace** (`UNIQUE(asignacion_id, momento)`): la primera es evidencia.
  Un segundo POST de inicio devuelve 200 con `ya_registrada: true` sin
  escribir, auditar ni avisar (también si el `INSERT` choca por `ER_DUP_ENTRY`
  en un doble toque): así el reintento tras perder la respuesta por cobertura es
  idempotente. Por eso el front no usa `conReintentos` y deja que el usuario
  vuelva a pulsar «Guardar».
- **Qué bloquea la de inicio** (si `exigida` y no `exenta`): «Inicio
  evento/servicio» (`registrarLlegada`), la primera jornada (`iniciarJornada`)
  y `finalizarAsignacion`, justo donde ya se exigen las fotos de inicio.
  Cuenta como **evidencia para el candado del vehículo**: con una revisión
  guardada ya no se cambia de vehículo ni de trabajo (JS en `updateAsignacion`
  **y** `NOT EXISTS` en su `WHERE`; el `motivoVehiculoBloqueado` de
  `AsignacionForm` lo dice igual).
- **Solo personal (v43): no la lleva** (`exigeRevision` false), como sus
  fotos. Tampoco los trabajos de tipo **Logística nave**
  (`TIPOS_TRABAJO_SIN_REVISION_MATERIAL`, `constants.js`); **Botiquín** sí.
  Tampoco los vehículos con **`vehicles.revision_material = 0`** (v76: VIR y
  SVA = «V.I.R.-01» y «V.A.L.» en PRO). La migración siembra por alias
  (`esVirSva`: prefijo VIR o igual a VAL; «VALDEMORO» no cae) solo si la
  columna es nueva y lo escribe en el log; luego manda la casilla «Lleva
  revisión de material» de Editar vehículo (`VehicleForm`). `exigeRevision`
  lee `vehiculo_revision_material` (columna del SELECT de
  `getAsignacionCompleta` y de `leerAsignacionesDelTrabajo`; ausente = la
  lleva). Las revisiones y faltas ya guardadas se quedan; el front no decide,
  usa `revision_material.exigida`. Trampa: **marcar** un vehículo con una
  asignación ya iniciada sin revisión de inicio la deja con `inicio_pendiente`.
  Los pasos de «Al dejar la ambulancia» (v62) siguen pidiéndose.
- **Exentas (`revision_material_exenta`):** la migración marca así las ya
  iniciadas al desplegar (`inicio_real_at` no NULL, sin cerrar) y solo si la
  columna es nueva: no se les pide la de inicio; la de fin sí. Si la v50 se
  aplicara tarde, esas quedan sin revisión de inicio para siempre (la ficha
  dice «no se pedía»).
- **Nota:** obligatoria si falta algo (`errorMotivo`, mensaje propio «Explica
  qué ha pasado con el material que falta…»); con todo marcado es opcional
  («Observaciones»). **Sin «Marcar todos»** (decisión del usuario: invita a
  marcar sin mirar).
- **Aviso a administración:** bloque «Revisión de material» en la ficha
  (visible para todo el que ve la ficha); marca «Falta material» en
  `AsignacionList` (`material_faltas`, solo `canManageTrabajos()`), en
  `TrabajoList` (`asignaciones_falta_material`, NULL salvo gestión) y en
  `VehicleList` (`material_faltan`, solo `veFlota`). **Desde la v51 las tres
  marcas cuentan solo faltas sin reponer** (`repuesto_at IS NULL`; se quitan a
  mano en `/reposicion`, §2.11 «Faltas de la revisión»): ya no hay el criterio
  «la última revisión del vehículo» de la v50, y una revisión posterior
  completa no quita la marca sola. Push `avisarFaltaMaterial` a
  administradores **solo la primera vez** que la asignación trae faltas: si la
  de inicio ya avisó y sigue sin reponer, la de fin no repite (la ficha y las
  marcas sí la reflejan). Si la falta de inicio ya se marcó «Repuesto» (v51),
  lo que falte al cerrar es un problema nuevo y sí avisa (hallazgo de la
  revisión del 2026-12-06: antes se callaba). Sin incidencia automática. Auditoría: `revision_material_inicio`
  (en el cierre, dentro de `details` de `finalize_asignacion`).
- **TRAMPA, tests con cola de mocks:** `getAsignacionCompleta` no hace
  consultas nuevas sin revisión: el `COUNT(*)` va como columna de la primera
  consulta (`num_revisiones_material`) y `revisionesDe` solo se llama si es > 0
  (si no, los tests que encolan respuestas por orden se descolocan, como con
  coordinadores y jornadas). `finalizarAsignacion` **sí** añade una consulta
  (`productosActivos`) y las inserciones de `guardarRevision`: los tests de
  cierre tienen `mockProductosRevision()` y `mockGuardarRevision()`, y los
  fixtures llevan `revision_material_exenta: 1` para no pedir la de inicio.
  En `leerAsignacionesDelTrabajo` el `LEFT JOIN trabajos tt` cambió el
  fragmento SQL que busca el mock de `trabajos.controller.test.js`.
- **TRAMPA, PWA vieja con backend nuevo:** el front (app.vapss.net) y el
  backend se despliegan por separado. Un móvil con la app anterior no sabe
  hacer la revisión y se queda con un 400 en la llegada, la primera jornada o
  el cierre: los mensajes dicen «cierra y vuelve a abrir la app». Desplegar
  los dos en el mismo merge y comprobar que el pie del menú dice 9.0.0.
- **TRAMPA, `Header` del asistente:** `InicioAsignacion` define `Header` dentro
  del componente, así que se remonta en cada render; en un test, un elemento
  encontrado con `findBy…` puede quedar desmontado. Volver a consultar con
  `waitFor(() => expect(screen.getBy…))`.
- **UX:** el botón «Guardar» del inicio se habilita con la lista cargada (no
  espera a que la nota sea válida) y el error de la nota sale al pulsarlo:
  deshabilitarlo por la nota hacía imposible «intentar seguir».

#### Trabajos encadenados (v61)

**Para qué:** una cobertura y un traslado en la misma salida de la ambulancia, sin
repetir fotos, km ni revisión. **Modelo raíz + tramos:** la asignación raíz lleva
salida, fotos, km, revisión y cierre; cada trabajo encadenado es una fila de
`asignaciones_libres` con `tramo_de` = id de la raíz que solo guarda su evento
(`llegada_servicio_at`, `fin_servicio_at`, `motivo_fin`). Código: `services/encadenados.service.js`.

- **«Inicio evento/servicio» de un tramo** sella a la vez `llegada_servicio_at` e
  `inicio_real_at` y lo pasa a `activa` (`sellarLlegadaEnCadena`, con bloqueo de la
  cadena): así la alarma «sin iniciar» vale sin tocarla y el tardío se mide contra su evento.
- **Un solo evento abierto a la vez** en la cadena: «Primero finaliza el evento anterior…».
- **Cierre de la raíz:** no se bloquea. Finaliza los tramos vivos con la misma hora,
  `material_usado` «Declarado en el cierre de la asignación de TRB-x» y `gasto_material = 0`.
  Los eventos incompletos los calcula el BACKEND con las filas bloqueadas, salen en el push
  «asignación finalizada» (mismo tag) y en la auditoría (`eventos_incompletos`); el front
  avisa antes con un modal («Volver y marcarlo» / «Cerrar igual»).
- **400 en un tramo:** activar, subir fotos, finalizar, cambiar vehículo/trabajo, cancelar con
  llegada. **400 en una raíz con tramos:** cancelar, borrar, cambiar ambulancia o trabajo.
- **Exclusiones v1:** solo personal, jornadas (horario por días) y raíz ya cerrada/cancelada.
- **Revisión de material:** `exigeRevision` es false en un tramo.
- **Fotos en la ficha del trabajo:** la tarjeta de una ambulancia que es tramo no enseña
  «Fotos inicio/fin» (`conFotos` en `Ambulancia` de `TrabajoDetail.jsx`): el progreso del
  tramo siempre daba «0/7» porque las fotos van en la raíz (v12.6.2).
- **Trampas:** (1) los tests antiguos encolan respuestas por orden de consulta y fijan
  posiciones de parámetros SQL: `tramo_de` va ANTES de `solo_personal` en el INSERT y el
  `AND COALESCE(al.tramo_de, al.id) <> ?` solo se añade si hay `raizId`. (2) `num_tramos`
  va en el SELECT principal; el bloqueo de la cadena al cerrar se hace SIEMPRE en una raíz
  sin jornadas, aunque la ficha no trajera tramos: si no, un tramo dado de alta en el hueco
  quedaba colgando de una raíz cerrada (revisión 2026-12-07). Al dar de alta un tramo, la
  vuelta a base de la raíz se mueve con `GREATEST(fecha_fin, ?)`: dos altas a la vez no se la
  acortan. «Inicio evento» de un tramo cancelado o borrado en el hueco → 400, nunca lo reactiva.
  Las comprobaciones de ambulancia ocupada y solapes al editar o alargar pasan `raizDe(...)`
  para no avisar contra la propia cadena. (3) Orden de bloqueo: asignaciones
  por id, luego trabajos. (4) `leerRaiz` usa `require` perezoso (dependencia circular con
  `asignaciones.service`). (5) Front: barra de pasos con hasta 3 eventos «Evento n»; con
  más, «Eventos n de m».
- **Varias ambulancias en un encadenado (v12.1.0, sin migración).** El alta
  (`POST /trabajos`) admite `encadenar_a` POR ASIGNACIÓN dentro de `asignaciones[]`: cada
  ambulancia es un tramo de SU raíz (la suya en el padre). `leerEncadenado` devuelve
  `tramos: Map(indice -> { raiz, nuevaVueltaBase, avisos })` y `raices` ordenadas por id.
  Reglas: mismo `vehicle_id` que la raíz (si no, 400; para otra ambulancia no se manda
  `encadenar_a`), dos ambulancias a la misma raíz → 400, validaciones POR RAÍZ, una sola
  `vuelta_base` para todas. **Compatibilidad:** el `encadenar_a` suelto en el cuerpo (v12.0.0,
  PWA vieja) se aplica a la ambulancia con el mismo vehículo, como antes. **Bloqueo:** todas
  las raíces `FOR UPDATE` en orden de id antes de insertar nada (409 si alguna dejó de estar
  abierta); cada vuelta se mueve con `GREATEST` y su auditoría. `avisos_alta[i]` lleva
  `tramo_de` y `avisos_encadenado` de SU raíz. Front: un solo «+ Trabajo encadenado» en la
  cabecera de «Ambulancias y personal», con el mismo `btn-secondary` que «+ Añadir ambulancia o
  personal» (v12.10.3: en `btn-ghost` parecía un título, no un botón); `TrabajoEncadenadoForm` recibe el trabajo y precarga una
  fila por ambulancia encadenable (con «Quitar», no la última); `payloadEncadenado` empareja por
  vehículo. **Equipo precargado** (`equipoPrecargado`): el del padre MENOS conductores y personal
  de TODAS sus ambulancias vivas; los conductores de cada fila entran solos al equipo del hijo (el
  personal no: va solo en su ambulancia). Trampa de tests: la vuelta por defecto se calcula en
  hora española con `toUtcIso`, nunca con `new Date('…T…')` local (la CI va en UTC).
- **Retrasar la salida y el padre (v12.7.0).** Si el encadenado acaba después de la vuelta
  a base de su salida o del fin del padre, el backend los retrasa para envolver a los dos,
  siempre con `GREATEST` (nunca adelanta) y auditado con `por_encadenado`. **Alta:** la raíz
  hasta la `vuelta_base` elegida y el padre (`trabajos.fecha_fin`) hasta la mayor de las
  vueltas y el fin del hijo. **Editar** (`PUT /trabajos/:id` con `mover_fin_ambulancias`):
  el tramo se mueve con el trabajo y, si pasa de la vuelta de su raíz, la raíz se lleva al
  fin nuevo; el padre igual. Solo se mira la cadena si el trabajo tiene `trabajo_padre_id`.
  Respuesta: `encadenado_atrasado` (`vuelta_base[]`, `trabajo_padre`) y el texto
  `MSG_ENCADENADO_ATRASADO` en `avisos_encadenado` (en `avisos_alta[i]` al crear, arriba al
  editar), para el front que no pudo avisar antes. **Front:** `atrasoEncadenado` (utils,
  mismo criterio, compara 'yyyy-MM-ddTHH:mm' de hora española como texto) +
  `AvisoEncadenadoAtrasado` antes de mandar, en `TrabajoEncadenadoForm` y en `TrabajoForm`
  (edición); para calcularlo la ficha trae `trabajo_padre.fecha_fin` y, por ambulancia,
  `raiz_fecha_fin`. Tras «Guardar igual» no se repite el mismo texto en un toast.
  **Trampas:** (1) el padre se cambia con un UPDATE directo, NO con el «alargar» de PUT:
  ese arrastraría el fin de sus otras ambulancias. (2) Orden de bloqueo al editar: raíces
  (`WHERE id IN … ORDER BY id`; una raíz siempre tiene id menor que sus tramos) → tramos
  del trabajo → padre → hijo; al crear: raíces → padre → INSERT. (3) El aviso va fuera del
  `Modal` del formulario (hermano en un fragmento): dentro, su `fixed` quedaba preso del
  panel animado; con el aviso abierto, Escape (llega a los dos modales) solo cierra el
  aviso. (4) No cubre cambiar el fin del tramo desde `PUT /asignaciones/:id`. (5) Nunca se
  retrasa lo ya cerrado (v12.7.1): al editar, las raíces se bloquean todas pero solo se mueven
  las `programada`/`activa` sin borrar, y `bloquearFinTrabajo` devuelve null con el padre
  `finalizado`/`finalizado_anticipado`; si no, se reescribían horas reales de los informes.
  → [Bitácora](BITACORA.md#encadenado-alargado-fuera-de-la-salida)
- **Descartado:** cerrar el padre en «Fin evento» (partía las horas de asignación) y una
  tabla de tramos sin asignación (el hijo se quedaba sin estado, visibilidad, cierre ni chat).
  → [Bitácora](BITACORA.md#trabajos-encadenados)

### 6.2 Quién hace qué en un trabajo

**Desde v33 (el trabajo padre)** sus ambulancias son asignaciones (§6.1 «La
asignación dentro de su trabajo») y cada una tiene sus responsables y su
equipo. El modelo anterior (v25) se retiró en v54: ver «Retirado el modelo
v25» al final de esta sección.

| Acción | Conductor de una ambulancia | Equipo de una ambulancia | Coordinador (cualquiera de ellos, v35) | Gestión |
|---|---|---|---|---|
| Ver la ficha (título, descripción, ubicación y su botón de Google Maps, fechas, coordinadores) | sí | sí | sí | sí (`view_all_trabajos` o `manage_trabajos`) |
| Su ambulancia entera (estado, horas, km, progreso de fotos) | sí | sí | — | — |
| Las demás ambulancias | **solo cuál es y quién va** | **solo cuál es y quién va** | todo (D2) | todo |
| Operar una ambulancia (activar, fotos, llegada, finalizar) | la suya | no | no, salvo que además sea su responsable o gestión | todas |
| Ver el material gastado de cada ambulancia (v67, §2.10) | el de la suya | el de la suya | **sí, solo ver** (apunta solo en la ambulancia en la que va) | sí |
| Cerrar el trabajo (`POST /:id/cerrar`) | no | no | **sí**, sin ambulancias abiertas (D3) | sí |
| Crear / editar / borrar el trabajo, añadir ambulancias | no | no | no | sí (admin o gestor) |

- **`presupuesto_id` / `presupuesto` (v70, §2.17):** solo los ven administrador y superadmin
  (`gestionar_presupuestos`), **no** el gestor ni el equipo. No pasan por `vistaParaUsuario`: los
  quitan `getTrabajoCompleto(id, user)` (`delete t.presupuesto_id`) y `listTrabajos` (sin permiso, ni `JOIN` ni columnas).
  Crear un trabajo con `presupuesto_id` pide ese permiso (403 si no) y un presupuesto aceptado (409).
- **El recorte es `vistaParaUsuario`**, como antes: cada ambulancia sale con
  `mi_rol` (`responsable` | `equipo` | null) y `detalle`, el trabajo con
  `mi_rol` (`gestion` | `coordinador` | `responsable` | `equipo`) y
  `puede_cerrar`. De una ambulancia ajena solo sale lo que lista
  `ambulanciaAjena` (vehículo y personas): **lista blanca**, para que un campo
  nuevo de la asignación no se filtre a nadie por olvido. Las canceladas no se
  enseñan a quien no es gestión ni coordinador, y haber ido en una cancelada
  no da acceso.
- **Equipo del trabajo (2026-10-10):** la gente asignada al trabajo
  (`trabajo_usuarios`, campo `usuarios` de la API), vaya o no en una
  ambulancia. Ve la ficha y, de las ambulancias, lo mismo que de las ajenas
  (`mi_rol` del trabajo = `equipo`). El responsable de una ambulancia puede ser
  de ese equipo o no. **Los conductores entran solos** (2026-12): `insertarAsignacion`
  y `updateAsignacion` los meten a todos con `conductorAlEquipo`, y `updateTrabajo` los
  re-añade (`conductoresDelTrabajo`) tras reescribir el equipo, de modo que
  quitarlos a mano no funciona (en `TrabajoForm` salen aparte, de solo
  lectura, `conductores-equipo`). **Al sustituir** a un conductor, el anterior
  se queda en el equipo (no se sabe si estaba antes por su cuenta): gestión lo
  quita a mano. Siempre `INSERT IGNORE ... VALUES` tras un `SELECT` plano y
  nunca `INSERT ... SELECT`: bloquearía filas de `asignaciones_libres` en la
  transacción y abre interbloqueos con finalizar/activar. Sin backfill: los
  trabajos abiertos lo incorporan en su primera edición. Consecuencia: el
  conductor sigue viendo el trabajo y su chat hasta que se cierra (§2.12),
  no solo mientras su asignación está viva. En pantalla, al elegir,
  arriba salen los asociados al trabajo (equipo, coordinador y quien va en sus
  ambulancias) y debajo, aparte, los que no (`destacados` de `ListaMiembros`). Al entrar en él, aviso «nuevo
  trabajo».
- **Trabajo de pruebas/formación (v74, 2026-12-21, v17.6.0):** casilla
  «Trabajo de pruebas / formación» en el alta y en «Editar» (se puede corregir
  si se olvidó; el encadenado la hereda del padre), columna `trabajos.formacion`.
  Pedido del usuario: formar a gente nueva con un trabajo que se hace entero como
  uno real (fotos, fichajes, cierre) pero **cuyas horas no cuentan**. Decisión
  tomada al implementarlo: fuera de **todo** el informe mensual, no solo de las
  horas (puntualidad, flota, «sin ambulancia»), porque un servicio de práctica
  tampoco es puntualidad de verdad (§2.7, `SQL_SIN_FORMACION`). En pantalla,
  distintivo amarillo «Formación» (`BadgeFormacion`) en la lista y la ficha;
  `esDeFormacion` de `utils/trabajos.js` lee 0/1 o booleano. Las asignaciones del
  técnico (Mis asignaciones, `AsignacionDetalle`) no lo enseñan.
- **«Fotos opcionales» (v78, v17.11.0):** casilla
  (`CasillaFotosOpcionales`) en el alta, en «Editar» (efecto inmediato) y en el
  encadenado, que la hereda y solo la enseña **y la guarda** si alguna ambulancia
  lleva salida propia (si no, va a `false`: una ambulancia añadida después no debe
  nacer con una marca que nadie vio). Marcarla en el alta y cambiarla al editar
  quedan en `audit_logs` (`details.fotos_opcionales`). Columna `trabajos.fotos_opcionales`; distintivo gris solo en la ficha
  del trabajo. La regla, en §6.1 «Continuar sin fotos». En el `INSERT` de
  `createTrabajo` va **entre `estado` y `trabajo_padre_id`** (parámetro 13):
  los tests leen desde el principio hasta `estado` y desde el final, y ahí no
  se mueve ningún índice.
- **«Conductor» en vez de «Coordinador» (v65, 2026-12-17, v12.11.0):** casilla
  del alta y de «Editar» (también en el encadenado, que la hereda del padre),
  columna `trabajos.coordinador_como_conductor`. **Es solo la palabra**: el papel,
  los permisos (cerrar el trabajo) y la tabla son los del coordinador, y el código
  sigue diciendo `coordinador` en todas partes. Se pidió porque a algunos no les
  gusta que les llamen coordinador. Dónde se traduce: `coordinaComoConductor` /
  `palabraCoordinador` de `utils/trabajos.js` → `TrabajoForm`,
  `TrabajoEncadenadoForm`, `TrabajoDetail`, `MisTrabajos`, `AsignacionDetalle`
  (tarjeta del trabajo y «Coordinas…»); `textoPapel` de `utils/calendario.js`;
  backend: el push `avisarCoordinadorTrabajo` («eres conductor», mismo tag) y
  `chat.service.participantes` (el `2` de la columna `coordinador` = Conductor).
  **Trampa:** «Conductor» ya era el responsable de una ambulancia (§6.1); con la
  casilla las dos cosas se llaman igual en pantalla, a propósito. Un sitio nuevo
  que pinte «Coordinador» tiene que mirar la casilla; los listados con columnas a
  mano la llevan (`misTrab`, `miCalendario`, `getAsignacionCompleta`/`trabajoAparte`),
  la ficha sale de `t.*`.
- **Quién lo ve** (`FILTRO_PROPIOS`, también el 403): sus coordinadores, quien va
  en una asignación viva suya, quien está en su equipo.
  Tres parámetros, todos el id del usuario (`propios(uid)`).
- **Alta:** `POST /trabajos` exige al menos un coordinador (`coordinadores[]`,
  o `coordinador_user_id` suelto de una PWA sin actualizar; D1: cualquier
  usuario activo, no hace falta que vaya); `usuarios[]` (el equipo del trabajo)
  y `asignaciones[]` (las ambulancias que ya se sepan) son opcionales, y lo
  crea todo en **una transacción** (`leerAmbulancias` +
  `asignaciones.insertarAsignacion`). Sin ambulancias no se consulta
  `vehicles` (un `IN ()` vacío es SQL inválido). Las fechas de cada ambulancia son por
  defecto las del trabajo. Devuelve `avisos_alta` por ambulancia (solapes,
  ambulancia ocupada, fuera del trabajo) y manda el «nuevo servicio» a cada
  uno. **El formulario anterior (`vehiculos`) da 400** con «recárgala para
  actualizarla»: ese modelo ya no se crea. Las siguientes ambulancias se
  añaden con `POST /asignaciones` y `trabajo_id`.
- **Editar:** los coordinadores se cambian, añaden y quitan, pero siempre queda uno; el equipo del trabajo
  (`usuarios`) se rehace entero, y solo avisa a quien entra. En un trabajo del
  modelo nuevo (con coordinador o con asignaciones) `vehiculos` da 400: las
  ambulancias y quién va en ellas se cambian en cada una. Las fechas se
  cambian también activo; con `mover_fin_ambulancias`, el fin arrastra a las
  ambulancias abiertas que acababan con él (§6.1, «Alargar un trabajo»).
- **Borrar:** solo si ninguna ambulancia ha empezado ni terminado (sus fotos y
  horas son la evidencia del servicio); sus asignaciones se borran con él, en
  la misma transacción, para no dejar tarjetas colgando.
- **Cerrar (D3):** `cerrarTrabajo` mira las asignaciones, no el estado
  guardado (`motivoNoSeCierra`, la misma regla que `puede_cerrar`): ninguna
  `programada` ni `activa`; **sin ninguna viva, solo si ya ha empezado** (antes
  no se cierra como hecho: si no se va a hacer, se elimina). Sella `cerrado_at`
  y `cerrado_por`, y el `WHERE` repite la regla: «no cerrado», para que dos
  pulsaciones cruzadas auditen una vez (`close_trabajo`, con `por_gestion`), y
  «ninguna ambulancia abierta», por si entra una entre la comprobación y el
  `UPDATE` (entonces 409, no «cerrado»).
- **Cerrar el trabajo al finalizar la última ambulancia (2026-11-22).**
  Pedido del usuario: muchos finalizaban su ambulancia (fotos de fin) y no
  volvían atrás a cerrar el trabajo. Dos piezas:
  - **En el momento:** tras `finalizar`, `FinalizacionAsignacion` pide el
    trabajo (`trabajosService.get`) y, si está `pendiente_cierre` **y
    `puede_cerrar`**, no sale: enseña «Asignación finalizada» + «Cerrar
    trabajo» (llama directo a `POST /trabajos/:id/cerrar`, la propia pantalla
    hace de confirmación) y «Ahora no». A quien no puede cerrarlo (va en la
    ambulancia pero no coordina ni es gestión) no se le enseña nada nuevo: el
    cierre sigue siendo del coordinador (D3). Si la lectura del trabajo falla,
    sale como siempre; si el cierre da 409/400, avisa y se queda.
  - **Si se olvida:** `vigilancia.revisarTrabajosSinCerrar` (cron de cada
    minuto en `server.js`) manda UNA vez «sigue sin cerrar» a los
    coordinadores (sin coordinador, a gestión) cuando la última ambulancia
    finalizó hace más de `AVISO_CIERRE_TRABAJO_MINUTOS` (30, por entorno). El
    candado `trabajos.aviso_cierre_olvidado_at` (v47) se compara con el
    **último `finalizado_at`**, no con NULL: si el trabajo se reabre con otra
    ambulancia y vuelve a quedar pendiente, el aviso se rearma solo sin
    limpiar la marca. Va dentro del UPDATE por la carrera con un cierre en el
    hueco. **Trampa del despliegue:** v47 marca como ya avisados los que
    estaban pendientes al migrar, para no mandar de golpe un push por cada
    trabajo viejo; esos los sigue señalando «Sin cerrar» en /trabajos.
- **Volver a programado (2026-10-16, decisión del usuario: botón del
  TRABAJO, no de cada ambulancia).** Deshace una activación por error
  (§6.1, «Volver a programada»). `POST /trabajos/:id/volver-a-programado`,
  solo `MANAGE_TRABAJOS` (ni coordinadores ni quien va). La regla es
  `motivoNoVuelveAProgramado`, compartida con la ficha: trabajo `activo` del
  modelo nuevo, **ninguna ambulancia empezada ni terminada** (`haEmpezado`; lo
  hecho no se deshace y el trabajo seguiría activo igual) y **ninguna con la
  hora de inicio ya pasada**, porque el cron la volvería a activar en un
  minuto (con el mismo margen de 2 minutos). En ese caso el texto dice **cuál y a qué hora** y qué hacer
  (ponerle una hora futura con «Editar»; al guardar vuelve sola, y con ella
  el trabajo): pedido expresamente por el usuario, que avisara de la
  situación concreta. Lo que vuelve son las ambulancias (`UPDATE` con
  `SQL_SIN_EMPEZAR` y la hora en el `WHERE`); el estado del trabajo lo pone
  `sincronizarEstadoTrabajo`, nunca se escribe a mano, y si no sale
  `programado` (alguien empezó en medio) se deshace todo con 409. Audita
  `reprogramar_trabajo` con las ambulancias devueltas.
  La ficha lleva `volver_a_programado`: `null` si no se ofrece (no gestión,
  no activo, o alguna ambulancia en marcha, que es lo normal en un trabajo
  activo: por eso no se enseña apagado en todos), o `{ motivo }`. En
  `TrabajoDetail` el botón va junto a «Editar»; con `motivo` abre un aviso
  («Antes hay que cambiar la hora») sin opción de seguir, y sin él, la
  confirmación.
- **Tras el commit del alta nada devuelve 500**: avisos y relecturas van en un
  `try/catch` que solo registra, porque un 500 con el trabajo ya creado haría
  que se reintentara y se duplicara. El formulario viejo (manda `vehiculos` y
  no coordinador) recibe el «recárgala» del controlador: por eso «falta el
  coordinador» lo dice el controlador (después de mirar `vehiculos`) y no el
  validador de la ruta.
- **Horas del evento (v42, 2026-10-23).** Decisión del usuario a raíz del
  ejemplo del partido (11:00–12:00, ambulancia de 10:00 a 13:00): **el trabajo
  va de la salida de base a la vuelta** (`fecha_inicio`/`fecha_fin`, en
  pantalla «Inicio: salida de base» / «Fin: vuelta a base»; en la ficha
  «Salida de base» / «Vuelta a base») y **el evento va dentro**
  (`evento_inicio`/`evento_fin`). Las ambulancias siguen heredando las del
  trabajo si no se les ponen otras (no cambia nada ahí: la distancia a cada
  sitio es distinta, por eso no hay margen automático). Reglas:
  - Opcional, las dos horas o ninguna, dentro del trabajo (`leerEvento` en
    `trabajos.controller`, espejo en `errorEvento` de `utils/trabajos.js`). Al
    editar se valida lo que quedará guardado: acortar el trabajo con un evento
    que se queda fuera da 400. Sin los campos en el body no se tocan (PWA vieja).
  - **Solo en trabajos de un día** (`pideEvento` = `!cruzaDias`): en los de
    varios (24 h o más), el horario por días hace de horario del evento. El
    formulario pide dos `time` y les pone el día del inicio del trabajo, **o
    el siguiente** si el trabajo acaba otro día y la hora es anterior a la
    de salida (servicio de 20:00 a 06:00, evento de 22:00 a 02:00;
    `eventoLocal`). Con menos de 24 h cada hora cae en un solo día, así que
    no hay ambigüedad. Al pasar a varios días manda `null` y el evento se borra.
  - Para qué sirve: el motivo de fin anticipado (§6.1, `finEventoPrevisto`) y
    que el técnico vea la hora del evento junto a la de salida: ficha del
    trabajo, tarjeta de «Mis trabajos» (`misTrab` trae las columnas) y tarjeta
    del trabajo dentro de la ambulancia (`trabajoAparte`, `trabajo.evento_*`).
    `textoEvento` las pinta «11:00 – 12:00». El calendario y los listados de
    gestión no lo enseñan todavía (`listTrabajos` ya lo manda).
  - Auditoría: `create_trabajo` lleva `evento`; `update_trabajo`, `evento`
    con antes/después si cambió.
- **Previsto (v41, 2026-10-18).** Pedido del usuario: entran trabajos a
  semanas vista sin previsión aún de ambulancias ni de personal. En el alta,
  la casilla «Trabajo previsto» (`previsto: true` en el body) deja crearlo
  **sin coordinador ni ambulancias**, y nace con `estado = 'previsto'`. Sin
  la casilla, el coordinador sigue siendo obligatorio: un olvido no se
  convierte en previsto. **Sale solo**, nunca a mano: pasa a `programado`
  cuando tiene **coordinador (la lista) y al menos una ambulancia viva** (ni
  borrada ni cancelada) — «una vez se les asigne vehículos y coordinador»,
  decisión del usuario. Lo decide `sincronizarEstadoTrabajo`
  (`previstoCompleto`), y lo llaman lo de siempre: el alta (si ya trae las
  dos cosas no llega a quedarse previsto), `createAsignacion` con
  `trabajo_id` (añadir la ambulancia desde la ficha) y `updateTrabajo` **solo
  si es previsto y se han guardado coordinadores** (`coordGuardados`). Si una
  ambulancia arranca antes de completarlo, manda lo que pasa (`activo`) y deja
  de ser previsto. Nada lo devuelve a previsto (un programado que se queda
  sin ambulancias sigue programado). **Trampas:** (1) Sin coordinador ni asignaciones, `motivoNoVuelveAProgramado` gana la guarda «sin ambulancias vivas». (2) El cron solo activa `estado = 'programado'`: un
  previsto con la fecha pasada sigue previsto, en rojo, que es justo el aviso.
  (3) No se cierra (`motivoNoSeCierra`): no ha pasado nada, se elimina. (4)
  `misTrab` no lo saca (no está en `abiertos`): no es un trabajo firme;
  `miCalendario` sí, a quien ya lo coordine, con punto rojo. (5) El
  validador exige al menos un coordinador **si viene la lista**: el
  formulario no manda `coordinadores` vacío (`payloadTrabajo`). En pantalla:
  fondo rojo en `TrabajoList` (`bg-bad-50`, borde `bad-500`) y botón
  «Previstos» que es el mismo filtro `?estado=previsto` del desplegable;
  badge rojo «Previsto» (`ESTADO_COLORS`), punto rojo en los calendarios, y
  en `TrabajoDetail` el aviso de lo que le falta (`faltaParaProgramado`).
  La auditoría de `create_trabajo` lleva `previsto: true`.
- **«Sin cerrar» (2026-10-25).** Pedido del usuario: los trabajos que siguen
  abiertos cuando ya deberían haberse cerrado, marcados en el listado para que
  la oficina los vea y actúe. Regla (`SQL_SIN_CERRAR` en
  `trabajos.controller`): estado `programado`, `activo` o `pendiente_cierre`
  y pasados `TRABAJO_SIN_CERRAR_MINUTOS` (30, el mismo margen que los cierres
  tardíos de Informes) de la **última vuelta a base prevista**
  (`SQL_FIN_PREVISTO_TRABAJO`: `GREATEST` del `fecha_fin` del trabajo y el
  `MAX(fecha_fin)` de sus ambulancias vivas). **Trampa:** con solo el
  `fecha_fin` del trabajo, uno con una ambulancia alargada más allá (se
  puede, con aviso) saldría «sin cerrar» estando en curso según lo previsto;
  por eso el texto cuenta desde esa vuelta y no desde la fecha que pinta la
  tarjeta. Un previsto no entra: ya va en rojo y no se cierra, se elimina.
  El límite (ahora − margen) lo pone Node y va como `?`: uno en el SELECT
  (`sin_cerrar_desde`, la vuelta prevista o NULL), otro en el ORDER BY
  (encabezan los abiertos) y otro en el WHERE con `?sin_cerrar=1`; el orden de
  los parámetros es SELECT (recuento «A revisar» + límite) → WHERE → ORDER BY
  → LIMIT. `ambulancias_abiertas` (asignaciones `programada`/`activa`) dice qué lo tiene abierto: 0 =
  solo falta que el coordinador lo cierre, salvo en un `programado`, que con
  0 no tiene ambulancias y no se cierra (`motivoNoSeCierra`): la línea dice
  «sin ambulancias: alárgalo o elimínalo». **Lo ve todo el que ve el listado**
  (decisión mía, no del usuario): sale del estado y las fechas que ya ve, y
  el coordinador es quien tiene que cerrarlo; no es como «A revisar», que es
  un control sobre el personal. En `TrabajoList`: fondo rojo como el previsto
  (`border-l-bad-600`), badge «Sin cerrar», línea roja «Debía terminar hace
  N min/h/días · 2 ambulancias sin finalizar | falta cerrar el trabajo»
  (`sinCerrar` de `utils/trabajos.js`) y botón «Sin cerrar» (`sin_cerrar` en
  la URL). La ficha, el calendario y el Dashboard no lo llevan.
- **Mis trabajos (D7, D11):** `misTrab` saca los trabajos `programado`,
  `activo` o `pendiente_cierre` que coordino, en cuyo equipo estoy o en los
  que voy, con `mi_asignacion` (si voy en dos, la que llevo como responsable),
  `soy_coordinador` y `en_equipo`. Filtra por el estado **del trabajo**, no de la asignación:
  con su ambulancia finalizada la tarjeta sigue hasta que el coordinador
  cierra.
  **Con `?finalizados=1` (2026-10-11)** saca también los `finalizado` y
  `finalizado_anticipado`: los trabajadores ven lo que ya hicieron. El orden
  lo pone la SQL y es lo que garantiza que lo abierto no se pierda entre lo
  cerrado al paginar: cerrados al final (`t.estado IN CERRADOS` como primera
  clave), los abiertos por `FIELD(activo, pendiente_cierre, programado)` y
  fecha de inicio ascendente, y los cerrados del más reciente al más antiguo
  (`IF(cerrado, NULL, fecha_inicio) ASC, fecha_inicio DESC`). **Trampa:** sin
  el parámetro siguen sin salir, y debe seguir así: quien cuente o pinte
  «lo pendiente» con esta llamada (lo hacía el `DashboardOperacional`,
  borrado el 2026-12-06) vería crecer el número sin fin. En el
  frontend la sección «Finalizados» separa con `estaCerrado`
  (`utils/trabajos.js`), no con `esDeHoy`, que mete en «Hoy» todo lo que no
  es `programado`.
- **Varios coordinadores (v35, 2026-10-11):** pedido del usuario, «como los
  responsables de un vehículo». Todos pueden lo mismo: ver todas las
  ambulancias con detalle (D2), cerrar el trabajo (D3) y recibir el «listo
  para cerrar»; no hay un coordinador «de verdad» y otros de adorno. La lista
  es `trabajo_coordinadores` (con `orden`) y el primero se copia en
  `trabajos.coordinador_user_id`, el **principal**, igual que
  `asignaciones_libres.user_id` en v23. Se conserva porque la PWA
  sin actualizar manda y lee el coordinador suelto (`cambiarPrincipal`). **Trampa: quién coordina lo dice la
  lista, nunca la columna.** Mirar `coordinador_user_id = ?` dejaría fuera a
  todos menos al primero; por eso `FILTRO_PROPIOS`, `soy_coordinador`
  (`misTrab`, `miCalendario`) y `cerrarTrabajo` usan `ES_COORDINADOR`
  (`coordinadores.service`), y `vistaParaUsuario` y `esCoordinador` miran
  `coordinadores`. Sin filas en la lista no coordina nadie, aunque la columna
  tenga valor: todo lo que escriba coordinadores pasa por
  `guardarCoordinadores` (alta, edición) y la migración rellenó los que había.
  **Formato viejo al editar** (`coordinador_user_id` suelto): solo cambia el
  principal y conserva al resto (`cambiarPrincipal`), o un formulario sin
  actualizar borraría sin avisar a los coordinadores que no ve. Avisos: «eres
  coordinador» solo a los que **entran** (ni a quien ya lo era ni a quien
  sale), y ningún coordinador recibe además «nuevo trabajo». Los que ya lo
  eran no bloquean una edición aunque estén de baja (`usuariosNoValidos` con
  `yaMiembros`). La auditoría de `create_trabajo` guarda `coordinadores`; la de
  `update_trabajo`, `coordinadores_antes`/`coordinadores` si cambiaron; la de
  `close_trabajo`, `por_gestion` = no era coordinador. **Al editar, la lista
  que manda se relee dentro de la transacción con `SELECT … FOR UPDATE`
  sobre el trabajo** (la lectura de antes solo sirve para validar): dos
  ediciones cruzadas, sobre todo con el formato viejo, que mezcla lo que
  había con el principal nuevo, resucitaban a un coordinador recién quitado
  (lo vio la revisión de código del 2026-10-11). Si la lista no cambia, no se
  reescribe ni se audita como cambio. El listado trae `coordinadores_nombres`
  y `num_coordinadores` (el plural «Coordinan» sale del contador, no de
  buscar comas en los nombres) y **sigue trayendo `coordinador_nombre`** (el
  principal) para la PWA sin actualizar. Al aviso de «listo para cerrar» le
  llegan los ids como `coordinadores_ids`, para no confundirlos con
  `coordinadores`, que en la ficha es la lista de personas.

- **Ubicación en Google Maps (v34, 2026-10-11):** además del texto libre
  `ubicacion`, el trabajo puede llevar `ubicacion_url`, el enlace que quien lo
  crea pega desde «Compartir» de Google Maps. Opcional, en el alta y al
  editar (vacío lo borra). **Solo se admiten enlaces de Google Maps**
  (`esEnlaceGoogleMaps`: `https`, sin usuario ni puerto, y hosts **por
  nombre**: `maps.app.goo.gl`, `goo.gl/maps`, `maps.google.com|es` y
  `[www.]google.com|es/maps`), porque acaba como botón en el móvil de toda la
  gente del trabajo: sin la lista blanca el campo serviría para repartir
  cualquier enlace. **Trampa (revisión 2026-10-11):** la primera versión usaba
  una regex por forma (`google\.[a-z]{2,3}(\.[a-z]{2})?`) y aceptaba
  `maps.google.abc.me` o `google.cc`, dominios que registra cualquiera: un
  botón «Abrir en Google Maps» hacia una web falsa. Otro país se añade por
  nombre, nunca con un comodín. Lo que no cierra ninguna lista: `maps.app.goo.gl`
  es un acortador (no se ve adónde va) y `maps.google.*` acepta cualquier
  ruta; se asume porque solo admin o gestor pegan el enlace. 422 del validador de
  `trabajos.routes`. Lo ve quien ve la ficha, porque es un campo del trabajo
  (`vistaParaUsuario` lo pasa con `...t`): coordinador, equipo del trabajo,
  responsables y equipo de cada ambulancia, gestión. El botón
  (`EnlaceMaps`) sale en `TrabajoDetail` y la tarjeta del
  trabajo de `AsignacionDetalle` — **esta última lee de `trabajoAparte`
  (`asignaciones.controller`), que copia los campos del trabajo uno a uno:
  un campo nuevo del trabajo que no se añada ahí no llega a la ambulancia**.
  No sale en la tarjeta de «Mis trabajos» (D7: su único botón es «Ver
  trabajo»). **Sin enlace pero con texto**, el botón es «Buscar en Google
  Maps» con una búsqueda del texto, que puede no llevar al sitio exacto
  («Retiro, puerta 3»): por eso no dice «Abrir», y el formulario, mientras
  haya texto sin enlace, avisa de que la búsqueda puede no ser precisa y
  deja «Comprobar en Google Maps» antes de guardar (pedido del usuario). Es
  un enlace normal en pestaña nueva (`noopener noreferrer`): no toca la CSP.
  En Android abre la app de Maps; en la PWA del iPhone se abre en la ventana
  de Safari de la app, con su «Abrir en la app».

- **Teléfono de contacto del servicio/paciente (v75, 2026-12-21, v17.7.0):**
  `trabajos.telefono_contacto` `VARCHAR(30) NULL`, el de quien gestiona el
  evento o el del paciente del traslado. Opcional en el alta (también la del
  encadenado, `TrabajoEncadenadoForm`) y al editar; vacío lo borra. Regla en
  `utils/telefono.utils.js` (backend) **espejo** de `utils/telefono.js`
  (frontend), vigilada por `scripts/espejos.test.mjs`: solo cifras, espacios y
  `+ ( ) . -`, al menos 6 cifras, máx. 30 (texto libre porque se escribe de
  muchas formas, pero acaba en un `tel:` en el móvil de todos). 422 del
  validador de `trabajos.routes`. Se ve como en la ubicación: ficha del
  trabajo (`t.*` + `vistaParaUsuario`) y tarjeta del trabajo de
  `AsignacionDetalle` (`getAsignacionCompleta` + `trabajoAparte`), con el botón
  `TelefonoContacto` («Llamar · 600 12 34 56», `tel:` con solo cifras y el `+`).
  No sale en listados ni en «Mis trabajos». **Trampa:** en el `INSERT` de
  `createTrabajo` la columna va **al final** (detrás de `presupuesto_id` y
  `formacion`), porque los tests leen los parámetros por posición desde el
  final (`at(-2)` es `formacion`, `at(-3)` `presupuesto_id`): una columna
  nueva al final obliga a correr esos índices. **Es un dato
  personal de un tercero** (el paciente) que no anonimiza nada: ni
  `anonimizacion.service` (solo `users`) ni retención propia; se borra con el
  trabajo o editándolo.

El modelo v25 (ciclo por vehículo de un trabajo) está retirado; un trabajo sin coordinador ni asignaciones es del modelo nuevo, y FILTRO_PROPIOS/FILTRO_CHAT toman 3 parámetros. → [Bitácora](BITACORA.md#retirado-el-modelo-v25-de-trabajos-migracion-v54)

- **Lecciones que se conservan:** (1) el recorte de visibilidad de la flota se
  escribe como lista blanca de permisos (`veFlota`: `manage_vehicles`,
  `manage_trabajos` o `view_all_trabajos`), nunca «si es operacional, recorta»:
  un usuario sin ningún rol veía toda la flota. (2) El `finalizeTrabajo` antiguo
  cerraba el trabajo ENTERO comprobando fotos de un solo vehículo: el estado
  de un trabajo se deriva siempre de sus partes.

Un recorte de visibilidad (trabajos, flota) se escribe como lista blanca de permisos (`view_all_trabajos`, `manage_trabajos`, `veFlota`), nunca «si es operacional, recorta»: un usuario sin rol veía todo. → [Bitácora](BITACORA.md#quien-ve-la-lista-de-isoperacional-a-permisos)

Trampa de las fechas: el backend guarda `fecha_inicio`/`fecha_fin` tal cual
llegan y MySQL rechaza (500) un ISO con milisegundos y `Z`. El frontend manda
`YYYY-MM-DDTHH:mm` (`toUtcIso`) y funciona; un cliente que mande
`toISOString()` entero no. Ya pasaba antes.

**Trabajos encadenados en el trabajo (v61).** `trabajos.trabajo_padre_id` (FK
`ON DELETE SET NULL`) dice de qué trabajo se encadenó. La ficha (`getTrabajoCompleto`)
devuelve `trabajo_padre` y `encadenados` (la consulta de hijos solo si
`num_encadenados > 0`); el listado, `trabajo_padre_identificador` y el badge
«Tras TRB-…». `createTrabajo` acepta `trabajo_padre_id`, `encadenar_a` (asignación
raíz) y `vuelta_base`: con la MISMA ambulancia crea un tramo (bloquea antes la raíz;
409 si ya no está abierta) y, si hace falta, alarga el `fecha_fin` de la raíz; con
OTRA ambulancia es un trabajo enlazado normal con su propia salida.
`deleteTrabajo` da 400 si hay tramos. «Sin cerrar» se mide desde la vuelta de la raíz.

### 6.3 Impersonación: el superadmin «Ver como» (2026-09-26)

El superadmin entra desde `/usuarios` → «Ver como» y usa la app **como ese
usuario, mirando y actuando**. Se puede a cualquiera activo, administradores
incluidos; a otro superadmin y a uno mismo, no.

- **Token.** `POST /admin/impersonar/:id` devuelve un access token normal del
  usuario (`sub` es el suyo) con `imp: <id del superadmin>`, de **60 min**
  (`IMPERSONATION_EXPIRY_MIN`) y **sin refresh token**. Como los roles y
  permisos se leen de BD en cada petición, el resto de la API ve al usuario
  impersonado sin tocar ningún controlador. `auth.middleware` rechaza el token
  en cuanto `imp` deja de ser superadmin activo. No se puede encadenar:
  impersonando a un admin ya no eres superadmin y `/admin/*` da 403.
- **Revocable (v31, 2026-10-04).** `impersonar` apunta el `jti` en
  `impersonaciones`; `auth.middleware` solo acepta un token `imp` cuyo `jti`
  esté ahí abierto (`fin_at IS NULL`) y con ese superadmin y ese usuario; y
  `/auth/impersonacion/fin` (lo llaman «Volver a mi sesión» y «Cerrar sesión»)
  pone `fin_at`. Hasta entonces el fin solo se auditaba y el token seguía
  valiendo hasta 60 min. Un token emitido antes de v31 no tiene fila: da 401 y
  el frontend vuelve solo a la sesión del superadmin.
- **Auditoría: la trampa que hay que conocer.** La fila de lo que se hace
  impersonando es **del usuario impersonado** (`user_id`), con
  `user_info = "jlopez (vía findelias)"` y `details.impersonado_por`. Así se
  ve en su historial y a la vez queda quién fue. Lo hace `logAudit` solo,
  leyendo `impersonadoPor` de `contextoPeticion` (`AsyncLocalStorage`), que
  abre `auth.middleware`. Lo que se audita **fuera** de la cadena de la
  petición no hereda el contexto y debe pasar `impersonadoPor` a mano (lo hace
  `auditoria403`, que corre en `res.on('finish')`). **multer 1.x también
  lo perdía**: llamaba a `next()` desde los eventos del stream, que son del
  contexto de antes de `authenticate` (BUG-03). multer 2.4 lo conserva solo
  (comprobado 2026-10-04), pero el fallo era silencioso, así que las tres rutas
  de subida llevan además `reabrirContexto` detrás de `subirImagen`. Una ruta
  de subida nueva, igual. El filtro por usuario del
  panel `/admin` agrupa por `user_id`: para ver lo que hizo un superadmin
  impersonando se busca «vía <superadmin>» o `impersonate_start/_end`, que sí
  van a su nombre.
- **Push, no.** Decisión del usuario: el navegador es el del superadmin, y
  darlo de alta impersonando le mandaría los avisos del técnico (y se los
  quitaría al técnico en ese dispositivo). `push.routes` da 403 a todo `/push`
  y `Perfil` no pinta `AvisosPush`.
- **Frontend.** `guardarYEntrarComo` aparta `accessToken/refreshToken/user` en
  `imp:*`; `restaurarSesionPropia` los devuelve. **Cada cambio de identidad
  recarga la app entera y vacía las cachés del SW**: los contextos y la
  `api-cache` de Workbox van por URL, no por usuario, y sin recargar se
  mezclarían datos. La vuelta es por el botón de la franja, por la caducidad
  (la franja la detecta; y un 401 impersonando, en `api.js`, restaura en vez
  de echar al login) o por «Cerrar sesión», que cierra la sesión **del
  superadmin** tras restaurarla.

### 6.4 Permisos en BD (v55, 2026-12)

**La regla.** El acceso se decide con permisos de la BD, nunca con nombres de
rol. `backend/src/middleware/roles.middleware.js`: `requirePermission(p)`
(403), `ocultarSinPermiso(p)` (el mismo 404 que una ruta inexistente, para
secciones ocultas), `hasPermission(user, p)`; en el frontend, `hasPermission`
de `AuthContext`, `requiredPermission` de `ProtectedRoute`. **Excepción única:
el superadmin** pasa por código (`isSuperAdmin`, `requireSuperAdmin`,
`soloSuperadmin`), tenga o no las filas; las tiene igualmente para que `/admin`
lo pinte entero. Decisión del usuario (2026-12): un superadmin **sin** rol
administrador gana por eso 15 rutas de vehículos, incidencias, revisiones y
trabajos que antes le daban 403 (`requireAdminOrGestor`/`requireAdmin` no lo
incluían). No «arreglarlo».

**Catálogo y reparto** (`REPARTO_V55` y `PERMISOS_V55` en `config/migrations.js`,
exportados; el test `migrations.test.js` los compara con
`__tests__/helpers/permisosPorRol.js`, escrito a mano). Los 5 de v4 **conservan
su nombre**: la v55 corre antes de cambiar el contenedor y el backend viejo y
las PWA sin actualizar preguntan por ellos.

| Permiso | Qué abre | Administrador | Gestor | Campo |
|---|---|---|---|---|
| `manage_vehicles` (v4) | Alta/edición de vehículos, ficha, historial, tarjeta de transporte, fotos a cualquier vehículo, ver flota | sí | sí | — |
| `manage_users` (v4) | Usuarios: listar, ver, alta, edición, `GET /users/roles` | sí | sí | — |
| `manage_trabajos` (v4) | Trabajos y asignaciones: alta/edición/borrado, alarmas, volver a programado, recibir el push de gestión | sí | sí | — |
| `view_all_trabajos` (v4) | Ver todos los trabajos | sí | sí | — |
| `manage_incidencias` (v4) | Incidencias y revisiones de vehículos, columna de incidencias del listado | sí | sí | — |
| `administrar_usuarios` | Crear roles, resetear contraseñas, activar/desactivar, borrar usuarios, ver borrados, repartir cualquier rol salvo superadmin (sin esto, `manage_users` es «solo por debajo») | sí | — | — |
| `borrar_registros` | Borrar vehículos y revisiones; botón de borrar trabajos en la lista (el backend deja borrar trabajos al gestor con `manage_trabajos`: asimetría de siempre, no se corrige) | sí | — | — |
| `ver_alertas` | `/alertas`, `GET /vehicles/alertas`, aviso de caducidades y push de mantenimiento (`notificarAdministracion`) | sí | — | — |
| `ver_informes` | `/informes` | sí | — | — |
| `ver_facturas` | `/facturas` (oculta), facturas en la ficha | sí | — | — |
| `gestionar_almacen` | `/almacen` (oculto) | sí | — | — |
| `gestionar_botiquines` | `/botiquines` (oculto), asignar botiquines a una ambulancia del trabajo (nació en la v68, `REPARTO_V68`, no en la v55) | sí | sí | — |
| `ver_postulantes` (v71) | `/postulantes` (oculta): los CV del buzón de RRHH, §2.16 | sí | — | — |
| `omitir_fotos_vehiculo` (v77) | «Continuar sin fotos» en una asignación en la que va (o cualquiera que la opere si el trabajo es de fotos opcionales, sin este permiso), §6.1 | sí | — | — |
| `gestionar_presupuestos` | `/presupuestos` (oculto) | sí | — | — |
| `ver_mapa_flota` | `/flota` y recorrido | sí | — | — |
| `inicio_en_trabajos` | La portada es «Trabajos» (preferencia, solo frontend; `rutaPortada` exige además `ver_panel_gestion`, la guardia de `/trabajos`, o habría bucle, §3.2) | sí | — | — |
| `ver_panel_gestion` | Menú de gestión, `/dashboard`, `/trabajos` (solo frontend) | sí | sí | — |
| `reponer_material` | `/reposicion` (oculta) | sí | sí | — |
| `chat_administracion` | Ser «Administración» en el chat (§2.12): ver todos, abrir chat con un empleado, difundir; queda fuera de las difusiones y recibe los push del chat individual | sí | sí | — |
| `revisar_fin_evento` | Ver la marca «A revisar» del fin del evento | sí | sí | — |
| `trabajo_de_campo` | Personal que sale con la ambulancia: subir fotos al vehículo que lleva; con él y sin mando, la vista recortada | — | — | sí |

Campo = tecnico, enfermero, medico, tes_conductor. El superadmin tiene todos
menos `trabajo_de_campo` (a propósito: no sale con la ambulancia). Un rol
creado desde la app, o un usuario sin rol, no tiene ninguno y **no gana nada**.

**«Mando» = superadmin o algún permiso fuera de `PERMISOS_SIN_MANDO`**
(`['trabajo_de_campo']`, en `config/constants.js` y su espejo del frontend).
Sustituye a la antigua lista `ROLES_DE_MANDO` en `isOperacional`
(`tieneMando`), `motivoGestor` y `listRoles` (SQL `sqlRolDeMando`).
**Trampa:** `trabajo_de_campo` no cuenta como mando, o el gestor dejaría de
poder repartir `tecnico` (para él «por debajo» = no es de mando).
`tieneRolDeCampo` mira `user.permissions` a pelo, **sin `hasPermission`**: el
bypass le daría «de campo» al superadmin.

**Una sola consulta de permisos.** `services/permisos.service.js`
(`permisosDeUsuario`), usada por `auth.middleware`, `auth.controller` e
`impersonar`; SQL literal (el mock de `autorizacion-rutas.test.js` lo reconoce
por `FROM role_permissions rp`). También los fragmentos SQL para clasificar a
**otros** usuarios sin consultar permisos uno a uno: `sqlTienePermiso(col,
permiso)` (incluye al superadmin por nombre, y lanza si el permiso no está en
`PERMISSIONS`: interpola constantes, nunca entrada), `sqlRolDeMando`,
`sqlDeMando`, `idsConPermiso` (push y chat: quién recibe un aviso = quien tiene
el permiso), `otrosSuperadminsActivos` y `rolesYPermisos`.
`roles.middleware.js` sigue siendo **puro** (lo carga `espejos.test.mjs` sin
`npm ci`): no importa `permisos.service` ni la BD.

**Sin caché de permisos**: dos consultas indexadas por petición (decenas de
usuarios). Quitar un permiso o un rol surte efecto en la petición siguiente,
impersonación incluida; una caché en memoria obligaría a invalidar entre
contenedores (en el deploy conviven dos) para ganar ~1 ms.

**Datos de otros usuarios en el frontend.** El frontend no conoce los permisos
de los demás: `GET /users` devuelve `recibe_avisos` (= `manage_trabajos`),
`de_mando` y `administracion_chat` (calculados en SQL) y `GET /users/roles`
`de_mando` por rol. `UserList` (columna de avisos, `puedeEditar`),
`UserForm` (`rolBloqueado`) y `destinatariosDifusion` del chat los usan; no hay
listas de roles en el frontend.

**Salvaguarda del último superadmin.** `PUT /users/:id` (quitarle el rol o
desactivarlo) y `DELETE /users/:id` dan 409 si dejan la app sin ningún
superadmin activo. Solo se consulta cuando el objetivo es superadmin, y
**dos veces**: una rápida antes de nada y otra dentro de la transacción con
`SELECT … FOR UPDATE` sobre los superadmin activos
(`otrosSuperadminsActivos(id, conn)` → `UltimoSuperadminError` → 409). La
segunda cierra la carrera de dos superadmin que se quitan el rol el uno al
otro a la vez: sin el bloqueo los dos veían «queda otro» y la app se quedaba
sin ninguno. Un superadmin inactivo que sea el único tampoco se puede borrar
(aceptado).

**Vista en `/admin` → «Roles y permisos»** (solo lectura): `GET
/admin/roles-permisos` → `TabRolesPermisos.jsx`. Cambiar el reparto, por ahora,
es SQL a mano o una migración: **cómo dar un permiso a un rol nuevo** =
`INSERT IGNORE INTO role_permissions (role_id, permission_id) SELECT r.id, p.id
FROM roles r, permissions p WHERE r.nombre = '<rol>' AND p.nombre = '<permiso>'`.
La v55 reparte cada permiso **solo si aún no lo tiene ningún rol**, para no
resucitar lo que alguien revoque a mano (la trampa de v4 y v10), y avisa en el
log si administrador o gestor no tienen los 5 de v4.

**Vigilancia.** `sinRolesEnCodigo.test.js` (backend y frontend) falla si fuera
de `config/constants.js`, `config/migrations.js` (y `utils/constants.js`)
aparece `ROLES.GESTOR`, `'administrador'`, etc. Las matrices
`autorizacion-rutas.test.js` («nadie gana ni pierde»), `RutasPorPermiso.test.jsx`
y `Sidebar.test.jsx` (perfil × ruta/entrada) fijan el reparto.

**Trampas.**
- **Orden del deploy:** el frontend nuevo pregunta por permisos que solo existen
  tras la v55; subir backend primero o a la vez, no el frontend solo (un admin
  vería un rato el menú del técnico hasta recargar).
- **Sesiones abiertas antes del deploy:** el usuario guardado en el móvil trae
  los permisos viejos hasta que contesta `/auth/me`. `AuthContext` expone
  `revalidando` y `ProtectedRoute`, si falta el permiso mientras revalida,
  enseña «cargando» en vez de rebotar a la portada (antes un admin que abría
  `/informes` justo tras el deploy aterrizaba en «Mis trabajos»). Si `/auth/me`
  falla (sin red), se decide con lo guardado.
- **`trabajo_de_campo` no lo salta el superadmin** (`tieneRolDeCampo` y
  `esOperacional` leen el permiso a pelo): por eso la vista «Roles y permisos»
  pinta esa fila del superadmin según su fila real y no «Sí» por código.
- **Los tests que encolan `query` por orden** se desplazan si se añade una
  consulta: `rolesDeMando` hace una consulta por cada lista de roles no vacía,
  y `otrosSuperadminsActivos`, solo con objetivo superadmin.
- **`users.controller` no puede importar controladores** (test de arquitectura):
  importa `services/permisos.service`.
- Las PWA sin actualizar siguen funcionando: los 5 permisos viejos conservan
  su nombre y `roles` sigue viajando en `/auth/me`.
- **Impersonación:** los permisos son los del impersonado (`auth.middleware` los
  lee de BD con el `sub` del token); el superadmin impersonando no es superadmin.

### 6.5 Datos personales: anonimización de bajas, retención y rastro de accesos (v58, 2026-12-07)

Hardening T1 (RGPD 5.1.e: los borrados conservaban DNI, dirección, teléfono y
email para siempre). Decisiones del usuario, todas a propósito:

- **Solo bajas**: `activo = 0` (borrado o desactivado). Un empleado activo
  **nunca** se anonimiza, aunque lleve meses sin entrar: hay gente que trabaja
  poco y perder su DNI sería un problema.
- **Plazo**: 90 días desde la fecha más reciente entre `baja_at` y
  `ultimo_acceso_at`.
- **Se quedan nombre y apellidos** (informes, trabajos, chat y auditoría siguen
  diciendo quién fue). Se vacían `email`, `telefono`, `direccion`;
  `username` y `dni` pasan a `anon_<id>` (son `NOT NULL` y `UNIQUE`);
  `password_hash = ''`. Se borran sus `push_subscriptions` y sus
  `refresh_tokens` (guardan IP y navegador). Marca: `anonimizado_at`.
- **Fuera quien tenga rol de mando** (`permisos.sqlDeMando`: superadmin o
  algún permiso fuera de `PERMISOS_SIN_MANDO`). El usuario pidió excluir admin
  y superadmin; como el código no compara nombres de rol (§6.4) se usa «de
  mando», que deja fuera también al gestor. Errar hacia «no anonimizar» es lo
  seguro; a esos, a mano.
- **Aviso 7 días antes**: la pasada sella `aviso_anonimizar_at` a quien vence en
  7 días y manda **un** push con el recuento a admins y superadmin
  (`/usuarios?apartado=anonimizacion`; ver «Quién lo ve y aplaza»). Solo se anonimiza con el aviso dado **hace ≥ 7
  días**, también a quien ya estaba vencido el día que se encendió esto: el
  primer despliegue solo avisa. «Conservar» pone `conservar_hasta = +90 días`
  y quita el aviso (audita `conservar_datos_usuario`).
- **Quién lo ve y aplaza** (2026-12-07, petición del usuario): superadmin en
  `/admin` → Anonimización, y **administradores** en `/usuarios` → pestaña
  «Anonimización» (con el número de avisados; el gestor no ve pestañas). El
  usuario pidió pestaña y no un bloque encima de la lista de usuarios activos. Por eso los endpoints
  viven en `/users/anonimizacion` con `administrar_usuarios`, no en `/admin`
  (que es solo superadmin). El push del aviso va a quien tiene
  `administrar_usuarios` (`push.notificarConPermiso`, admins y superadmin) y
  abre `/usuarios?apartado=anonimizacion`.

Quién escribe cada columna: `ultimo_acceso_at` → `login` y `refresh` vía
`sesiones.marcarUltimoAcceso` (T4, v57_sesiones_accesos; la v58 solo la
asegura). Sin fecha (nadie ha entrado desde la v57) **no** cuenta como
«inactivo»: la referencia cae en `baja_at`, y una cuenta de baja no puede
entrar, así que en la práctica manda la baja; `baja_at` → `deleteUser` y
`updateUser` al desactivar (`COALESCE`: no pisa una baja anterior); al
reactivar se ponen a `NULL` `baja_at` y el aviso. La v57 rellenó las bajas que
ya había (lo hace la v58) con `COALESCE(deleted_at, updated_at)`: `updated_at` es ≥ la
desactivación real, así que solo puede retrasar, nunca adelantar.

Trampas:
- **Irreversible.** El `UPDATE` de cada usuario repite todas las condiciones
  (carrera con una reactivación entre la consulta y la transacción); si no
  toca la fila, no borra push ni sesiones ni audita.
- Reactivar a un anonimizado se puede, pero entra sin DNI ni contraseña: el
  admin le pone usuario, DNI y contraseña nuevos.
- `audit_logs.user_info` y `login_attempts` guardan el `username` viejo; el
  segundo se purga a 30 días y el primero con la retención de auditoría
  (propuesta T1, sin hacer).
- Auditoría: `anonimizar_usuario`, `user_id` NULL (sistema), `entity_id` = el
  usuario, sin datos personales en `details`.
- Prueba contra MySQL de verdad (los tests unitarios mockean la BD): usuarios
  de prueba activo sin entrar, admin, gestor, conservado, desactivado con
  acceso reciente → no se tocan; técnico borrado y enfermero desactivado →
  aviso en la 1.ª pasada, nada en la 2.ª, anonimizados en la de +8 días.

**Postulantes a 9 meses** (v71, §2.16; borra también sus `postulante_correcciones`): `anonimizacion_postulantes` cada 6 h anonimiza **todo** postulante con `recibido_at` de hace más de 9 meses, sea cual sea su estado (no hay «contratado» ni excepción), y borra sus CV. El plazo cuenta desde que llegó el correo, no desde el último cambio. «Anonimizar ahora» en la ficha cubre el derecho de supresión. El buzón de `rrhh@` **no se toca**: los originales los borra RRHH a mano.

**Retención de registros** (`services/limpiezaRegistros.service.js`, tarea
`limpieza_registros` cada 6 h, mismos plazos por defecto que aceptó el
usuario): `audit_logs` a **24 meses** e `impersonaciones` a **12** (desde
`inicio_at`), por tandas de 5000, con el corte calculado en Node
(`haceMeses`: mismo día del mes; un 31 cae en el último del mes corto). Nunca
se borran `purga_retencion`, `purga_registros`, `anonimizar_usuario` ni `anonimizar_postulante(s)`: sin
ellas no se puede demostrar qué borró la retención (docs/BACKUPS.md §8). Cada
pasada que borra algo deja un `purga_registros` con los recuentos y los cortes.
**Chat individual y difusiones a 6 meses** (2026-12-08, v12.6.0):
`chat_mensajes` de conversaciones `tipo = 'administracion'` (copias de
difusión incluidas) y después `chat_difusiones`, por su `created_at`, en la
misma pasada (`chat_individual`, `chat_difusiones` y `corte_chat_individual`
en el `purga_registros`). Va en su propio `try`: si falla, lo ya borrado de
auditoría e impersonaciones se apunta igual. `DELETE … IN (SELECT … chat_conversaciones) LIMIT`:
el DELETE multi-tabla de MySQL no admite `LIMIT`. Sin índice en
`chat_mensajes.created_at` (tabla pequeña; si crece, añadirlo). Los chats de
trabajo van aparte (`chat_archivo`, 7 días desde archivar, §2.12). El chat no va en los backups: lo borrado no sigue en
Drive.
Lo borrado sigue en los dumps de Drive mientras vivan.

**Quién mira datos sensibles** (`logAccesoSensible` de
`services/auditoria.service.js`): `GET /flota/recorrido/:asignacionId`
apunta `ver_recorrido` (entity `asignacion`) y `GET /informes/tecnico/:userId`
apunta `ver_informe_tecnico` (entity `user`, `details.mes`). Solo si existe
(un 404 no deja rastro). Como mucho **una fila por hora** por persona, acción y
objeto: el recorrido de un servicio en curso se refresca cada minuto. La
memoria es un `Map` del proceso con tope de 5000 claves (al llenarse tira lo
caducado, y si no basta lo vacía): con dos contenedores o tras un reinicio
puede salir alguna fila de más, que es aceptable para un rastro. Las etiquetas
están en `ACTION_LABEL` de `AdminPanel`. Un endpoint nuevo que enseñe
ubicación, horas o datos personales de alguien debería llamarlo igual.

**Presupuestos y clientes (v69, 2 meses).** La tarea `retencion_presupuestos` borra o anonimiza lo que lleva más de 2 meses sin uso: borradores, enviados con la validez pasada y rechazados se borran; los aceptados se anonimizan; la ficha sin presupuestos se borra y la que lleva tiempo sin uso se anonimiza. Anonimizar vacía contacto, cargo, correo y teléfono; la razón social, el documento, la dirección y la web se quedan (decisión del usuario). **Los backups conservan el dato hasta que caducan**, como con el resto de retenciones. Detalle y trampas: §2.17.


## 7. Feature flags

Tabla `app_features` (v9), gestionada desde `/admin` por superadmin.
Backend: `features.controller.js` (+ `features.middleware.js`). Frontend:
`FeaturesContext` + `requiredFeature` en `ProtectedRoute`.

**Queda un solo flag: `menu_chat` (v53, encendido de serie y en PRO).** Es un
interruptor real: apagado, el backend corta `/chat` con 403
(`requireFeature` en `chat.routes.js`), `/chat` rebota en el frontend, el
menú deja de sondear `GET /chat/no-leidos` y el chat de `TrabajoDetail`
desaparece. Es la palanca para parar el chat ante un problema sin desplegar.

**Retirados (2026-12-06, migración v56)**: flags que llevaban meses fijos en
PRO y de los que el código mantenía dos ramas sin uso. El código ya no los lee;
las pantallas se abren por rol (el backend decide igual que antes).

| Clave | PRO | En qué se convirtió |
|---|---|---|
| `menu_dashboard`, `menu_trabajos`, `menu_mis_trabajos` | on | siempre (el rol de la ruta ya filtra) |
| `menu_vehiculos`, `menu_usuarios`, `menu_alertas` | on | siempre (rol/permiso) |
| `menu_informes`, `menu_facturas`, `menu_almacen`, `menu_reposicion` | on | siempre (rol; el backend: `ocultarSalvoRoles` / `requireRole`) |
| `menu_flota` | on | por rol: superadmin + administrador (`requireRole` en `flota.routes.js`, `allowedRoles` en `/flota`) |
| `menu_asignaciones`, `menu_mis_asignaciones` | **off** | **solo superadmin**, por rol (`allowedRoles={[SUPERADMIN]}`, `isSuperAdmin()`) |

Porqués y trampas:

- **`/asignaciones` y `/mis-asignaciones` NO se borran**: con sus flags
  apagados solo las veía el superadmin (`isFeatureEnabled` le dice sí a todo), y
  conservan el listado de las sueltas finalizadas, su detalle (`?id=`), el
  filtro «A revisar» y los enlaces desde el mapa y la ficha del vehículo.
  Borrarlas cambiaría para el superadmin: es otra tarea, la decide el usuario.
  `AsignacionList` ya no tiene botón de alta (el formulario sirve para editar).
- Donde antes se miraba el flag, ahora se mira el rol con `isSuperAdmin()` /
  `isAdmin()` de `AuthContext`: **el administrador NO es superadmin**; donde el
  flag daba paso a los dos hay que escribir `isAdmin() || isSuperAdmin()`.
  Con «Ver como» (§6.3) el superadmin ve lo del rol suplantado, como antes.
- `utils/enlaceAsignacion.js` no cambió (su `trabajosVisibles` por defecto
  sigue en `false`: `MapaFlota` llama `tituloAsignacion(a)` sin él a propósito);
  quien lo usaba pasa `true`.
- `utils/portada.js` es solo por rol: administrador/superadmin → `/trabajos`;
  el resto → `/mis-trabajos`. Ya no hay `/perfil` de reserva.
- Si falla `GET /features/active`, la portada sigue enseñando «No se pudo
  cargar la configuración»; solo `/chat` rebota (el resto ya no lleva flag).
- **La v56 fue en dos tandas**, como la v54 (§5): una PWA vieja abierta lee
  `menu_mis_trabajos`…, y sin las filas el personal se queda sin menú. Tanda 1
  (2026-12-06): el código dejó de leerlos y `FLAGS_OCULTOS` siguió escondiendo
  `menu_facturas`/`menu_almacen` a quien no era administración. Tanda 2
  (2026-12-08, tras ver en el log de PRO solo PWA 12.4.0): la v56 se aplica y
  `FLAGS_OCULTOS` desapareció; `GET /features/active` devuelve lo activo sin
  filtrar (hoy, solo `menu_chat`).
- Una BD nueva no necesita nada: `menu_chat` nace encendido (v53) y la v56
  borra el resto de lo que crearon v9…v48.
- Ya rotos antes y fuera de alcance: `Reposicion.jsx` enlaza a
  `/asignaciones/<id>` (ruta que no existe, rebota a la portada) y
  `Dashboard.jsx` («Mis asignaciones» en `DashboardOperacional`) solo sirve al
  superadmin.

**Regla nueva: un flag nuevo solo si apagarlo tiene un uso operativo, y con
fecha para retirarlo.** Un flag que decide ACCESO tiene que comprobarse también
en el backend (`requireFeature`, ejemplo: `menu_chat`); uno que solo actúa en
el navegador no es un control de acceso.

El `personal` de las asignaciones es el EQUIPO de la ambulancia: en BD sigue `personal` (renombrar el ENUM obliga a aceptar ambos valores con frontends viejos) y en pantalla se llama «Equipo». → [Bitácora](BITACORA.md#anulado-retirar-el-personal-de-asignaciones)

## 8. Flujos transversales (qué tocar si cambias…)

| Si cambias… | Toca |
|---|---|
| Quién puede continuar sin fotos | `puedeOmitirFotos` y `fichaPara` (`asignaciones.service`; toda respuesta que acabe en `setAsig` pasa por ella) + reparto del permiso (`migrations.js`, los dos `permisosPorRol.js`). La omisión se aplica en `conOmision`: ficha (`getProgreso`) y trabajo (`leerAsignacionesDelTrabajo`) |
| Un test del frontend que mide cobertura (umbral 90/80/90/90 en la CI) | `vitest.config.js` (`thresholds`, `exclude`) + `deploy-frontend.yml` (`npm run test:coverage`). Un fichero nuevo en `src/` entra solo en el cómputo: su test va en `src/__tests__/{unit,component}`. Leaflet se simula entero con `vi.hoisted` + `vi.mock('leaflet')` (ver `MapaLeaflet.test.jsx`); helpers comunes en `__tests__/helpers/` |
| La versión que enseña la app | `frontend/package.json` → `version` (se sube a mano con cada cambio: mayor/menor/parche, regla en `CLAUDE.md` → «Versión») → `vite.config.js` la inyecta como `__APP_VERSION__` → `utils/version.js` (`VERSION_APP`, «desarrollo» fuera de Vite) → pie de `components/Layout/Sidebar.jsx`. El backend no la tiene: su `/health` da `commit`, y su `version` es siempre 1.0.0 (`npm_package_version` no existe con `node server.js`). La misma versión viaja en cada petición (`X-App-Version`, §3.3) y el backend puede exigir una mínima (`APP_VERSION_MINIMA`, §2.3 y §9). |
| Los datos personales de `users` (una columna nueva, quién se anonimiza) | `services/anonimizacion.service.js` (vaciarla en `anonimizarUno` si es personal; la condición `SQL_CANDIDATOS`) + su test + §6.5. Una columna personal nueva que no se vacíe ahí sobrevive a la anonimización |
| Una tarea programada (nueva o su intervalo) | `server.js`, siempre envuelta con `programable('<nombre>', fn)` de `services/tareasProgramadas.service.js` (sin solape + `GET_LOCK` + registro en `tareas_programadas`). Nunca un `setInterval` desnudo: con dos contenedores la pasada saldría doble (§2.1 «Tareas programadas») |
| La pantalla en la que se entra en la app | Solo `rutaPortada` (`utils/portada.js`), que usa `PortadaInicio` (`App.jsx`). A ella llegan `/`, el `*`, los rebotes de `ProtectedRoute` y el login sin destino (`DESTINO_POR_DEFECTO` de `utils/destinoLogin.js`). No mandar a una ruta que `ProtectedRoute` rechace para ese usuario: bucle (§3.2); el último destino es `/perfil`, sin flag, y si falló la carga de flags la portada enseña el error. Una ruta nueva candidata a portada se añade también a `__tests__/component/pages/Portada.test.jsx`. La impersonación («Ver como») va aparte, a `/dashboard` (`recargarComoOtraIdentidad`) |
| Colores grises o un fondo de panel | Si debe seguir el tema oscuro: variables de `index.css` (`:root` y `html[data-tema="oscuro"]`) + escalas de `tailwind.config.js`; paneles con `bg-superficie`. Reiniciar `npm run dev` tras tocar la config (§3.4 «Tema oscuro») |
| Las facturas (un campo, quién las ve, el popup de subida) | Backend: `facturas.controller` (`COLUMNAS` + `DESDE`, nunca `SELECT *`) y `facturas.routes` (`ocultarSinPermiso`). Frontend: `components/facturas/SubirFactura.jsx` lo usan **dos sitios**, la pantalla `Facturas` (proveedores) y la ficha del vehículo (`TabRevisiones`, mantenimiento, cargado con `lazy()`); lo compartido en `utils/facturas.js`. Quién las ve en la ficha va por permiso (`veFacturas` en `VehicleHistory`, `ver_facturas`), igual que el backend. Un chunk nuevo solo de administración, a `globIgnores` de `vite.config.js` (§2.8) |
| La revisión de material (v50: lista, qué bloquea, dónde se ve) | `revision_material_productos` (migración nueva para cambiar la lista) → `services/revisionMaterial.service.js` (`normalizarRevision`, `exigeRevision`, `revisionInicioPendiente`) → `asignaciones.controller` (`registrarRevisionInicio`, `productosRevision`, guardas en `registrarLlegada`/`iniciarJornada`/`finalizarAsignacion`, candado de `updateAsignacion`, `getAsignacionCompleta`, `listAsignaciones` → `material_faltas`) + `trabajos.controller` (`leerAsignacionesDelTrabajo`, `listTrabajos` → `asignaciones_falta_material`) + `vehicles.controller.listVehicles` (`material_faltan`) + las tres marcas cuentan solo `repuesto_at IS NULL` (v51) y se quitan en `reposicion.controller` (`listFaltas`, `cambiarMarcaFalta`, contador) → bloque «Falta en la revisión» de `Reposicion.jsx` + `ResumenRevisionMaterial` (repuesto/pendiente) + `avisosAsignacion.avisarFaltaMaterial` → `components/asignaciones/RevisionMaterial.jsx` + `utils/revisionMaterial.js` → `InicioAsignacion` (`seccionesInicio`), `FinalizacionAsignacion` (paso `revision`), `AsignacionDetalle` → `pasosAsignacion`/`textoEstadoAmbulancia`/`siguientePaso` → `AsignacionList`/`TrabajoList`/`VehicleList` (marca «Falta material») → `ACTION_LABEL` de `AdminPanel`. Tipos excluidos: `TIPOS_TRABAJO_SIN_REVISION_MATERIAL` (§6.1) |
| Una respuesta de la API que devuelve fotos (`image_url`) | Firmarla al responder con `firmarUrl`/`firmarImagenes` de `utils/firmaUploads.utils.js`, **nunca** al guardar (la BD guarda la ruta limpia; `retencion.service` y `deleteFile` la usan para borrar). Hoy firman: `vehicles.controller` (ficha `images`, `getVehicleImages`, subida, historial `fotos`), `asignaciones.controller` (subida de evidencia) y `asignaciones.service` (`evidencias`). Una ruta nueva que se olvide de firmar da fotos rotas (404), no fuga. `server.js` responde 404 a `/uploads` sin `?e=&s=` válidos; `UPLOADS_FIRMA=aviso` en el `.env` es la marcha atrás de urgencia. El SW (`sw.js`, `images-cache`) guarda la foto con clave **sin** la query |
| Un tipo de foto obligatoria | `backend/config/constants.js` **y** `frontend/utils/constants.js`; `CameraCapture`; `asignaciones.controller` (`getProgreso`, `finalizarAsignacion`); posiblemente ENUM `vehicle_images.tipo_imagen` (migración); `PERFIL_POR_TIPO` (`calidadFoto.js`) si necesita otro criterio de luz y `TIPOS_CON_ENCUADRE` (`encuadreVehiculo.js`) si es una vista exterior de la ambulancia (lo vigila `scripts/espejos.test.mjs`) |
| Una regla que comparten backend y frontend (una constante, un umbral, una validación copiada) | Las dos copias: backend `config/constants.js` (o su `utils/*.utils.js`) **y** frontend `utils/constants.js` (o su `utils/*.js`) → **un caso en `scripts/espejos.test.mjs`** que importe las dos y las compare (datos con `deepEqual`; funciones con una batería de casos). Se corre con `node --test scripts/espejos.test.mjs` desde la raíz y en CI en los dos workflows (job `comprobar` del backend y `build` del frontend): si una copia se mueve sola, no se despliega ninguno de los dos. **Trampa:** el test va sin `npm ci`, así que solo puede importar módulos puros. En el backend, nada que acabe en `config/database`, `logger.utils` o un paquete (los controladores y casi todos los servicios quedan fuera); en el frontend, nada que importe `dateUtils.js` (date-fns) o React. Si la regla vive ahí, su dato se lleva a los `constants.js` y el módulo lo reexporta (como `MAX_TRAMOS` y `FLOTA_ESTADOS`), o la función pura a un util sin dependencias. Una diferencia que se quiera mantener se escribe en el test como «diferencia conocida», con el porqué. **Fuera del test hoy:** `finEventoPrevisto` y `rolEnAsignacion` (el lado backend está en `asignaciones.controller`), y el comportamiento de `errorHorario` frente a `leerHorario` (solo se compara `MAX_TRAMOS`) |
| Un tipo de trabajo nuevo | Migración del ENUM `trabajos.tipo` (como v49, §4) → `TRABAJO_TIPOS` en backend `config/constants.js` (lo valida `trabajos.routes.js`) **y** `TRABAJO_TIPOS` + `TIPO_LABELS` en frontend `utils/constants.js`, en el mismo orden (es el de las `<option>`). Las `<option>` de `TrabajoForm` y del filtro de `TrabajoList` salen solas. Decidir si lleva revisión de material (`TIPOS_TRABAJO_SIN_REVISION_MATERIAL`, solo backend). Si falta un lado o un texto, `scripts/espejos.test.mjs` se pone en rojo |
| La subida de fotos de evidencia (timeout, reintentos, mensaje sin cobertura) | `utils/subidaFotos.js` → `uploadEvidencia` de `asignaciones.service` → catch de `InicioAsignacion`, `FinalizacionAsignacion`. Antes de reintentar algo nuevo, comprobar que el backend lo trata como idempotente (§3.3) |
| Qué fotos de inicio van en cada tanda (mecánica con «Guardar», carrocería después) | `IMAGEN_TIPOS_INICIO_MECANICA`/`_EXTERIOR` de `frontend/utils/constants.js` → `SECCIONES` (`guardar`) y `pasoInicial` de `InicioAsignacion` → `faltaSoloCarroceria` (`utils/pasosAsignacion.js`, que usan `AsignacionDetalle` y `textoEstadoAmbulancia`) (§3.7) |
| Un campo nuevo del trabajo que deba ver quien va en una ambulancia | La ficha (`getTrabajoCompleto`, `SELECT t.*`) lo lleva sola, pero la tarjeta del trabajo dentro de la ambulancia NO: `getAsignacionCompleta` (`t.<campo> AS trabajo_<campo>`) **y** `trabajoAparte` en `services/asignaciones.service`. Listados con columnas a mano: `listTrabajos`, `misTrab`, `miCalendario`, `listTrabajosCalendario`. Formulario: `formularioInicial`/`validarTrabajo`/`payloadTrabajo` de `utils/trabajos.js`. Ejemplos: `ubicacion_url` (v34, §6.2), `telefono_contacto` (v75, §6.2), `fotos_opcionales` (v78, §6.1) |
| El atajo de fotos en local | `components/camera/fotosDePrueba.js` + `saltarFotos`/`botonSaltar` en `CameraCapture`. Siempre detrás de `import.meta.env.DEV` y con `import()` dinámico; tras tocarlo, `vite build` y comprobar que «FOTO DE PRUEBA» no está en `dist/assets` (§3.6) |
| Cuándo avisa la revisión de una foto | `UMBRALES` en `utils/calidadFoto.js` / `UMBRALES_ENCUADRE` en `utils/encuadreVehiculo.js` → pasar `scripts/calibrar-calidad-foto.mjs` antes y después → tests. Texto y botones del aviso: `RevisionFoto` en `CameraCapture`. Nunca convertirlo en bloqueo (§3.5) |
| Algo que lea asignaciones con su vehículo (una consulta, un listado, un aviso) | **`LEFT JOIN vehicles`**, nunca INNER: las de solo personal (v43) no tienen vehículo y desaparecerían sin error. Lo vigila `joinsSoloPersonal.test.js`. Para el nombre, `COALESCE(v.alias, v.matricula, 'Solo personal')` o mirar `solo_personal`. Si es algo del vehículo (fotos, km, incidencias, GPS), decidir qué pasa sin él: hoy 400 o se salta (§6.1 «Solo personal») |
| Un campo de asignación | migración → `services/asignaciones.service` (`getAsignacionCompleta`) y `asignaciones.controller` (create/update; en el `UPDATE`, `COALESCE` impide vaciar el campo — si debe poder vaciarse, va como `notas`, §6.1) → `asignaciones.routes` (validadores) → `AsignacionForm`/`AsignacionDetalle` → tests |
| Quién va en una asignación (responsables / personal = «Equipo» en pantalla, D8) | migración v23 → `services/asignaciones.service` (`leerMiembros`, `guardarMiembros`, `rolEnAsignacion`, `buscarSolapes`, `conductorAlEquipo`, `conductoresDelTrabajo`) + `asignaciones.controller` (filtro del listado) + `asignaciones.routes` (validadores `responsables`/`personal`, `user_id` opcional por compatibilidad) + `ownership.middleware` + nombres en `vehicles.controller` (ficha e historial), `flota.controller`, `vigilancia.service` y `avisosAsignacion.service` → `AsignacionForm` (`ListaMiembros`), `AsignacionDetalle`, `MisAsignaciones`, `AsignacionList`, `VehicleHistory` + `utils/miembrosAsignacion.js` (`etiquetaQuienLleva`) → `scripts/seed-local.js` si siembra asignaciones. Reglas en §6.1 |
| El orden del listado de asignaciones | `ORDEN_LISTADO` en `asignaciones.controller` (es un `ORDER BY` de SQL, **no** un `sort` en el navegador: `AsignacionList` pagina de 20 en 20 y ordenar solo la página que ha llegado daría un orden distinto en cada página). Hoy: cerradas (finalizada/cancelada) al final; las `activa` encabezan las abiertas; el resto por `fecha_inicio` ASC, la más próxima a activarse arriba; entre las cerradas, la que se cerró más tarde primero (`COALESCE(finalizado_at, fecha_fin)` — una cancelada no tiene `finalizado_at`). **El criterio de las `activa` parece redundante y no lo es**: `activarAsignacion` no mira el reloj, así que quien pulsa «Inicio de la asignación» antes de hora deja una `activa` con `fecha_inicio` futura, y sin él el servicio EN CURSO se hunde bajo los que no han empezado. `al.id` cierra el orden para que la paginación no repita ni pierda filas. Quien consume ese orden sin tocarlo: `AsignacionList`, y `MisAsignaciones` y `Dashboard`, que piden 50 y descartan las cerradas en el cliente (por eso mandarlas al final les llena la ventana de filas útiles) |
| El calendario de «Mis trabajos» (qué sale y en qué días) | `trabajos.controller.miCalendario` (dos consultas: las ambulancias en las que va, con las fechas de ESA ambulancia, y los trabajos en los que está sin ir en ninguna —coordina o equipo del trabajo—, con las del trabajo; `mi_papel` dice cuál) → `trabajos.service.miCalendario` → `utils/calendario.js` → `CalendarioPersonal` → `MisTrabajos`. **Trampas:** (1) el `NOT EXISTS` de la segunda consulta es la condición de la primera **sin las fechas**: si su ambulancia cae en otro mes, ese mes no trabaja en él aunque el trabajo lo pise; tocar una y no la otra duplica o pierde entradas. (2) Lo que acaba justo a medianoche no ocupa el día siguiente: el backend pide `fecha_fin > desde` (no `>=`) y `diasDeEntrada` mira el fin menos 1 ms; un servicio de 19:00 a 01:00 sí sale en los dos días. (3) Es siempre lo SUYO, también para gestión (`propios(uid)` sin mirar `veTodo`): el de todos es `/trabajos/calendario`. (4) Las asignaciones sueltas (sin trabajo) no salen: modelo antiguo, siguen en «Mis asignaciones». (5) El color lo da su ambulancia si va en una (su parte puede estar terminada con el trabajo abierto) y si no el trabajo. (6) Un fallo de carga se pinta como fallo, con «Reintentar» (`error` + `intento` en `CalendarioPersonal`): con la lista vacía decía «Este mes no tienes trabajos» a quien estaba sin cobertura. (7) La API solo acepta `year` 2020-2100 (400 fuera): las flechas se desactivan en `MES_MIN`/`MES_MAX` y `diaInicial` ignora un `?dia=` fuera de rango; si se amplía el validador de la ruta, ampliar las dos constantes. (8) El día dice «N trabajos» con `trabajosDistintos`, no con el número de entradas: quien va en dos ambulancias del mismo trabajo tiene dos entradas y un trabajo |
| El orden del listado de trabajos | `ORDEN_LISTADO_TRABAJOS` en `trabajos.controller` (`listTrabajos`), el mismo criterio y por lo mismo que `ORDEN_LISTADO` de asignaciones (SQL, porque `TrabajoList` pagina de 15 en 15): cerrados (`finalizado`/`finalizado_anticipado`) al final; los «Sin cerrar» (`SQL_SIN_CERRAR`, §6.2, lleva un `?`) encabezan los abiertos y después los `activo` (un trabajo pasa a activo en cuanto arranca una de sus ambulancias, y eso puede ser antes de su `fecha_inicio`); el resto de abiertos (`programado`, `pendiente_cierre`) por `fecha_inicio` ASC; entre los cerrados, el último cerrado primero (`COALESCE(cerrado_at, fecha_fin)`: los cerrados antes de v33 no tienen `cerrado_at`); `t.id` desempata. Hasta 2026-10-10 era `fecha_inicio DESC` a secas y el usuario pidió «ordenados por fecha»: el más lejano arriba enterraba los de hoy. El calendario (`listTrabajosCalendario`) y `misTrab` tienen su propio orden y no cambian. **Quien más lo consume sin tocarlo:** el panel del `Dashboard` (`list({ limit: 6 })`), que se llamaba «Últimos trabajos» porque con el `DESC` lo eran y desde entonces es «Próximos trabajos» — un consumidor nuevo de este listado tiene que saber que el orden no es cronológico inverso. Test del SQL en `trabajos.controller.test.js` |
| Un campo de vehículo | migración → `vehicles.controller` → `vehicles.routes` (validadores) → **dos formularios**: `VehicleForm` (modal del listado) y la edición en línea del Resumen en `VehicleHistory` (`CAMPOS_FICHA` + `formDesdeVehiculo`, que deciden si hay cambios sin guardar; el km en blanco **se omite del payload**, mandarlo como 0 borraba el cuentakilómetros) → `VehicleList` → `vehicleAlerts.js` si es fecha de caducidad |
| El mínimo de km al cerrar un servicio | `asignaciones.controller.finalizarAsignacion` (compara con `vehiculo_km_actual`, añadido a `getAsignacionCompleta`) → `FinalizacionAsignacion.jsx` (min del input y aviso en el paso de kilometraje) → `utils/kmUtils.js` (`parseKm`, usado también en `VehicleForm`/`VehicleHistory` al editar el vehículo). Bajarlo a propósito: solo desde la ficha del vehículo, con `ConfirmDialog`. Detalle y porqué en §6.1 |
| Las comprobaciones al dejar la ambulancia (casillas, nave/calle) | `services/comprobacionesFin.service.js` (claves y validación) **y** su espejo `frontend/src/utils/comprobacionesFin.js` (lo vigila `scripts/espejos.test.mjs`) → `asignaciones.controller.finalizarAsignacion` (la exige con ambulancia; columna `comprobaciones_fin`, v62; §3.3) → paso `comprobaciones` de `FinalizacionAsignacion` (`components/asignaciones/ComprobacionesFin.jsx`) → `ResumenComprobacionesFin` en `AsignacionDetalle`. Una casilla nueva: en los dos ficheros; lo ya cerrado no la tiene y el resumen la pinta como no hecha |
| El material utilizado al cerrar un servicio | `asignaciones.controller.finalizarAsignacion` (es quien lo exige) + `asignaciones.routes` (solo acota el tamaño) → paso `material` de `FinalizacionAsignacion` (el **primero** del cierre, antes de las fotos de fin; por eso el botón izquierdo de cada paso es `BotonVolver`: «Cancelar» en el paso 0, «Atrás» en el resto) → dónde se lee: `AsignacionDetalle` y el grupo de la asignación en `getVehicleHistorial` → `VehicleHistory`. La columna es NULL-able a propósito (§4) |
| El horario por días de un trabajo (qué hereda cada ambulancia) | `services/jornadas.service.js` (`leerHorario`, `tramosDentro`, `aplicarJornadas`, `propagarHorarioDelTrabajo` + `diasNuevos`, que también llegan a las de horario propio) ← `trabajos.controller` (`leerAmbulancias`, `createTrabajo`, `updateTrabajo`, `getTrabajoCompleto`, `leerAsignacionesDelTrabajo`) y `asignaciones.controller` (`createAsignacion`, `updateAsignacion`, `getAsignacionCompleta`, `cambiosAsignacion`) + validadores `horario` de `trabajos.routes`/`asignaciones.routes`. **Nunca borrar una fila de `asignacion_jornadas` con `inicio_real_at`** (§6.1 «Jornadas por día») |
| Alargar un trabajo (y sus ambulancias) | Backend: `updateTrabajo` (`mover_fin_ambulancias`, validador en `trabajos.routes`) → `jornadas.propagarHorarioDelTrabajo` con `diasNuevos`. Frontend: casilla de `TrabajoForm` (`ambulanciasQueAcabanConElTrabajo`), «Copiar ese día» de `AsignacionForm` (`diasQueFaltanDelTrabajo`, `diasFueraDeLasFechas` de `utils/jornadas.js`). El criterio «acaba con el trabajo» es al minuto en los dos lados (§6.1 «Alargar un trabajo») |
| El editor del horario por días | `utils/jornadas.js` (formato de días y tramos ↔ API, validación espejo de `leerHorario`) → `components/trabajos/HorarioJornadas.jsx` → `TrabajoForm` (trabajo y ambulancias del alta, vía `formularioInicial`/`validarTrabajo`/`payloadTrabajo` de `utils/trabajos.js`), `AsignacionForm` y la ficha en `TrabajoDetail`. Si cambia una regla del horario, cambiarla también en `jornadas.service.leerHorario` (§6.1 «Jornadas por día») |
| Fichar una jornada (ventana, motivo, olvido) | Frontend: `accionJornada`/`finJornadaAnticipado`/`resumenJornadas` (`utils/jornadas.js`) → `AsignacionDetalle` (tarjeta y `ListaJornadas`), `pasosAsignacion`, `siguientePaso`/`textoEstadoAmbulancia` (+ el resumen de `misTrab`). Backend: `asignaciones.controller` (`cargarJornada`, `iniciarJornada`, `finalizarJornada`; la guarda en `registrarLlegada`/`registrarFinServicio`/`finalizarAsignacion`) + rutas en `asignaciones.routes` (clasificadas en `ACCESO` de `autorizacion-rutas.test.js`) + `avisarInicioJornada`/`avisarFinJornada` + `ACTION_LABEL` de `AdminPanel`. Los cortes son `INICIO_ANTICIPADO_MAX_MINUTOS` (inicio) e `INICIO_TARDIO_MINUTOS` (motivo de fin) (§6.1 «Jornadas por día») |
| Un campo de trabajo | migración → `trabajos.controller` (`createTrabajo`/`updateTrabajo`; `getTrabajoCompleto` lo trae con `t.*`) → `trabajos.routes` (`validarCamposTrabajo`) → `utils/trabajos.js` (`formularioInicial`, `payloadTrabajo`) → `TrabajoForm`/`TrabajoDetail` → ¿lo ve el equipo? (`vistaParaUsuario` recorta por ambulancia, no por campo del trabajo; si el campo es solo de la administración, como `presupuesto_id` (v70, §2.17), lo recorta el controlador por permiso: `getTrabajoCompleto(id, user)` y `listTrabajos`, no `vistaParaUsuario`) → ¿lo necesita la cabecera de la asignación? (`trabajoAparte` en `asignaciones.controller`, que lo trae por `LEFT JOIN`) |
| Quién está en un trabajo sin ir en una ambulancia | `trabajo_usuarios` (el equipo del trabajo) → `trabajos.controller` (`createTrabajo`/`updateTrabajo` con `usuarios`, `FILTRO_PROPIOS`, `vistaParaUsuario`, `misTrab.en_equipo`) + `avisarEquipoTrabajo` → `TrabajoForm` (`ListaMiembros`; los conductores entran solos y salen aparte, `conductoresDelTrabajo` de `utils/trabajos.js`), `TrabajoDetail` («Equipo del trabajo», `solo-equipo`), `MisTrabajos`; los `destacados` de `ListaMiembros` en `TrabajoForm` y `AsignacionForm` (§6.2) |
| Quién ve el chat de un trabajo (o recibe su push) | `FILTRO_CHAT` de `services/miembrosTrabajo.service.js` (NO `FILTRO_PROPIOS`: el técnico lo pierde al acabar SU asignación) → `chat.service.accesoConversacion`/`listar`/`noLeidos`, la consulta de `chat.service.participantes` (la regla desplegada) y `idsMiembrosTrabajo` → `avisosChat`. Si cambia quién está en un trabajo (`FILTRO_PROPIOS`), mirar si el chat debe seguirlo. Tests en `chat.service.test.js` y `miembrosTrabajo.service.test.js`. Los admins con `avisos_chat_todos` (v63) reciben el push además de los miembros (`idsAvisosTodos`) |
| El chat (estados, quién es Administración, borrado) | `CHAT_*` en `config/constants.js` **y** su espejo en `frontend/src/utils/constants.js` → `chat.service` (`ABIERTOS`/`CERRADOS`, `trabajoCerrado`) → `archivarYPurgar` (tarea `chat_archivo`) → `Chat.jsx`/`Conversacion.jsx`. Una tabla `chat_*` nueva queda fuera del backup sola (el script la busca por prefijo) (lo vigila `scripts/espejos.test.mjs`) |
| Un campo de la ambulancia que ven los demás del trabajo | `ambulanciaAjena` en `trabajos.controller`: es una lista blanca, y lo que no esté ahí no lo ve nadie que no sea gestión, coordinador o de esa ambulancia (§6.2) |
| Quién coordina un trabajo (uno o varios, v35) | `trabajo_coordinadores` + `coordinadores.service` (`ES_COORDINADOR`, `leerCoordinadores`, `guardarCoordinadores`) → `trabajos.controller` (`FILTRO_PROPIOS`, `getTrabajoCompleto`, `vistaParaUsuario`, `listTrabajos`, `miCalendario`, `misTrab`, `createTrabajo`, `updateTrabajo`, `cerrarTrabajo`) + `trabajos.routes` (`validarCoordinadores`) + `asignaciones.controller` (`getAsignacionCompleta`, `esCoordinador`) + `estadoTrabajo.avisarSiPendienteCierre` + `avisosAsignacion` → `utils/trabajos.js` (`coordinadoresDe`, `esCoordinadorDe`, formulario) → `TrabajoForm`, `TrabajoDetail`, `TrabajoList`, `AsignacionDetalle`. **Nunca comparar con `coordinador_user_id`**: es solo el principal (§6.2). Un texto nuevo con la palabra «coordinador» pasa por `palabraCoordinador` (v65, la casilla «Conductor») |
| Deshacer una activación por error (qué cuenta como «empezado», cuándo vuelve) | `haEmpezado` + `SQL_SIN_EMPEZAR` en `services/asignaciones.service` (las dos a la vez: JS para decidir, SQL para el `WHERE` de la carrera) → la usan `updateAsignacion` (vuelta al mover la hora o pedida) y `trabajos.controller` (`motivoNoVuelveAProgramado`, `ofrecerVolverAProgramado` → `volver_a_programado` de la ficha, `volverAProgramado`) → `textoHoraPasada` (el aviso de cuál y a qué hora) → `TrabajoDetail` (botón y aviso) + `AsignacionForm` (`activaSinEmpezar`, `vuelta_a_programada`) + `inicioYaPasado` en `dateUtils` (aviso antes de guardar) → `reprogramar_trabajo` en `ACTION_LABEL` de `AdminPanel` (§6.1, §6.2) |
| Cerrar un trabajo (quién, cuándo) | `trabajos.controller.cerrarTrabajo` (+ `puede_cerrar` en `vistaParaUsuario`, que tiene que decir lo mismo; los dos aceptan a cualquier coordinador) → `POST /trabajos/:id/cerrar` (clasificada `controlador` en `autorizacion-rutas.test.js`) → aviso previo `avisarTrabajoPendienteCierre` → acción `close_trabajo` en `ACTION_LABEL` de `AdminPanel` (§6.2). Dónde se ofrece: `TrabajoDetail` y, al finalizar la última ambulancia, la pantalla final de `FinalizacionAsignacion` (lee `puede_cerrar` con `trabajosService.get`); si nadie lo cierra, recordatorio del cron (`vigilancia.revisarTrabajosSinCerrar`, `AVISO_CIERRE_TRABAJO_MINUTOS`, candado v47) |
| El modelo v25 (ciclo por vehículo de un trabajo) | Retirado en v54: §6.2 «Retirado el modelo v25». Si aparece un `trabajo_vehiculos` en el código, es un resto |
| Incidencias / comentarios | `vehicles.controller` (`createIncidencia`, `addIncidenciaComentario`, `updateIncidencia`) + `asignaciones.controller.crearIncidenciaDesdeAsignacion` → `ComentariosIncidencia`, `VehicleHistory`, `AsignacionDetalle` |
| El aviso de incidencias del listado de vehículos | `vehicles.controller.listVehicles` (`veIncidencias`, `INCIDENCIAS_ABIERTAS` de `vehiculos.service`, `LEFT JOIN` agregado) → `VehicleList` (`IncidenciasAbiertas`, columna + filtro «Solo con incidencias») → enlace a `/vehiculos/:id?tab=incidencias` (`tabInicial` en `VehicleHistory`). Abierta = `estado <> 'resuelto'`; rojo si alguna es grave, ámbar si no. **Trampas:** (1) la gravedad máxima se saca con `MAX(gravedad + 0)` y `ELT`: `MAX()` sobre un ENUM compara el TEXTO en MySQL y daba `moderado` por encima de `grave`. (2) Solo se calcula para quien tiene `manage_incidencias` (`veIncidencias`), **no** con `veFlota`: un técnico responsable lista su vehículo, y la ficha le niega las incidencias (`manage_incidencias`). El filtro va en el `WHERE`, así que el total y la paginación ya salen filtrados |
| El aviso de asignación del listado de vehículos | `vehicles.controller.listVehicles` (`conAsignacion` = `veFlota`, `LEFT JOIN` agregado sobre `asignaciones_libres` `programada`/`activa`) → `asignacion_estado` (`activa` gana a `programada`) + `asignacion_proxima_inicio` (la programada más próxima) → `VehicleList` (`AsignacionFlag`: verde «En servicio», azul «Programada · dd/MM HH:mm»; libre no se pinta). Es una columna, no un filtro: el `COUNT` no la lleva. Gateado con `veFlota` y no con `veIncidencias` porque es el mismo dato que el resumen de asignaciones de la ficha (`getVehicle`), que usa ese criterio |
| La tarjeta «Asignada/Libre» de la ficha | `VehicleHistory` (cabecera de tres tarjetas). En móvil cada una mide ~100 px: el padding lateral y la cifra encogen por debajo de `sm` (`px-2`, 16 px) o «Asignada» salía cortada. Si `puedeVerMapa`, la tarjeta es un enlace a `/flota?vehiculo=<id>` con «Ver mapa →» (texto corto a propósito: «Ver en el mapa» no cabía) |
| Enlazar a una asignación desde otra pantalla | `utils/enlaceAsignacion.js` (`rutaAsignacion(asig, trabajosVisibles)`, `tituloAsignacion`, `enlazaAlTrabajo`) + `components/common/EnlaceAsignacion.jsx`. **Con trabajo (v33), el enlace lleva al trabajo** (los llamantes pasan `trabajosVisibles = true` desde 2026-12-06; el valor por defecto de `utils/enlaceAsignacion.js` sigue siendo `false` y `MapaFlota` llama `tituloAsignacion(a)` sin él a propósito, así que pinta «Asignación #N») (`/trabajos/:id?asignacion=N`, «Trabajo «X»»; decisión 8); si no —o sin trabajo—, a `/asignaciones?id=N` («Asignación #N»), que `AsignacionList` abre con un **efecto** (no solo en el estado inicial: la alarma se pulsa también estando ya en el listado) y quita de la URL al cerrar (si no, recargar lo reabre y repetir el mismo enlace no hace nada). Quién enlaza: cabecera de `VehicleHistory` (la activa de `getVehicle`, que trae `trabajo_id`/`trabajo_nombre`), `MapaFlota` (ficha lateral) + `MapaLeaflet` (globo, con la prop `trabajosVisibles`; `flota.controller` también trae el trabajo), `AlarmaSinIniciar` (`vigilancia.listarAlarmasSinIniciar` trae el trabajo). **Trampas:** (1) `/asignaciones` es solo del superadmin: el enlace al listado depende del rol (prop `enlazar` = `isSuperAdmin()`); quien no lo es ve la asignación nombrada sin enlazar (si no, `ProtectedRoute` rebota a la portada). El enlace al trabajo va siempre. (2) El globo de Leaflet es DOM a mano, fuera de React: lleva un `<button>` que llama a `onAbrirAsignacion` **con la asignación entera** (vía ref) y navega con el router; un `<a href>` recargaría la app entera y sin el `basename` de `/app/`. (3) Hasta 2026-09-27 la alarma ya enlazaba a `?id=` pero el listado **no lo leía**: se llegaba a la lista sin abrir nada. (4) Una consulta nueva que alimente uno de estos enlaces necesita `trabajo_id` y `trabajo_nombre` |
| Historial del vehículo | `vehicles.controller.getVehicleHistorial` → `VehicleHistory` (+ test `VehicleHistory.test.jsx`). **Trampa:** la clave React de cada tarjeta de la pestaña Fotos sale de `claveGrupo`, que repite la del backend (`t<id>`, `a<id>`, `sin_asignar`). Hasta 2026-10-03 era `trabajo_id ?? 'sin_trabajo'`: todas las asignaciones (sin `trabajo_id`) compartían clave y React avisaba de hijos duplicados. Sin prefijo, el trabajo 5 chocaría con la asignación 5. Si el backend cambia cómo agrupa, cambiar las dos |
| El aviso de «cambios sin guardar» | `VehicleHistory`: cubre las pestañas, «Volver» y `beforeunload` (recarga/cierre). **No** cubre el menú lateral ni el botón atrás: haría falta `useBlocker`, y eso pide migrar a `createBrowserRouter` |
| Las horas reales de un servicio | Cuatro sellos, todos con `ahora()`: `inicio_real_at` (`activarAsignacion`, botón «Inicio de la asignación», no el cron), `llegada_servicio_at` (v26, `registrarLlegada`, botón «Inicio evento/servicio»), `fin_servicio_at` (v29, `registrarFinServicio`, botón «Fin evento/servicio») y `finalizado_at` (`finalizarAsignacion`, botón «Finalizar asignación»). `getAsignacionCompleta` los devuelve con `al.*`; el listado (`listAsignaciones`) trae inicio, llegada y fin del evento/servicio, no el cierre. En `AsignacionDetalle` van bajo las previstas: «Inicio de la asignación» y «Fin de la asignación» en pareja (se llamaron «Inicio/Fin real de servicio» hasta el 2026-10-03: el usuario reserva «evento/servicio» para lo que pasa en el sitio —llegada y fin— y llama asignación a lo que va de las fotos de inicio a las de cierre) y debajo «Inicio evento/servicio» con lo que tardó desde el inicio (`duration`) y «Fin evento/servicio» con el tiempo en el sitio desde la llegada; `—` si falta una, y nada si faltan inicio y fin. `MisAsignaciones` pinta llegada y «Fin evento/servicio» en la tarjeta. Reglas de ambos en §6.1 | En un TRAMO la llegada sella también `inicio_real_at` (misma hora).
| Un trabajo encadenado (alta, eventos, cierre) | `services/encadenados.service.js` (`raizDe`, `tramosDe`, `eventoAbiertoEnCadena`, `eventosIncompletos`) + `trabajos.controller` (`createTrabajo` con `trabajo_padre_id`/`encadenar_a`/`vuelta_base`, `updateTrabajo` con `mover_fin_ambulancias` → `atrasarFinPadre`/`MSG_ENCADENADO_ATRASADO`, `getTrabajoCompleto`) + `asignaciones.controller` (`sellarLlegadaEnCadena`, `registrarLlegada`, `finalizarAsignacion`) + `asignaciones.service` (`getAsignacionCompleta` con `tramos`/`raiz`) + front `utils/encadenados.js`, `TrabajoEncadenadoForm`, `AvisoEncadenadoAtrasado` (también en `TrabajoForm`), `pasosAsignacion.pasosDeTramo/pasosDeCadena` + `informes.service`/`utils/informes.js` |
| La marca «A revisar» del fin del evento (umbral, corte de fecha, quién la ve; con jornadas, `jornada_sola` y el último fin pegado) | `FIN_EVENTO_EN_BASE_MINUTOS` y `FIN_EVENTO_EXIGIDO_DESDE` en backend `config/constants.js` → `services/revisionFinEvento.service.js`: `marcarFinEventoEnBase`, `SQL_REVISAR_FIN_EVENTO` (listado y su filtro `?revisar=fin_evento`) y `veRevisionFinEvento` (ficha, solo en `getAsignacion`; por rol admin/gestor/superadmin, nunca coordinador ni miembro); los cortes tienen que ser los mismos en los dos → `AsignacionDetalle` (aviso) y `AsignacionList` (badge + chip). El recuento por trabajo reutiliza el mismo SQL en `trabajos.controller.listTrabajos` (`asignaciones_a_revisar`, `?revisar=fin_evento`) → `TrabajoList` (badge y botón «Tiempos que no cuadran»). §6.1 |
| La hora de una foto de evidencia | La pone `ahora()` al subir/rehacer en `asignaciones.controller`, `trabajos.controller` y `vehicles.controller`; se pinta en `AsignacionDetalle` (tanda + hora por miniatura) y `VehicleHistory` (día+hora y badge de momento) |
| Alertas de caducidad | `vehicles.controller.listAlertasVehiculos` + `utils/vehicleAlerts.js` → `AlertsPage`, `VehicleExpirationAlerts`. Una alerta que no sea por fecha (como el mantenimiento por km, §2.9) necesita su umbral en `withThresholds`, su color en `thresholdStyle` y sus textos en `tituloAlerta`/`venceAlerta`/`margenAlerta` |
| El mantenimiento por km (intervalo, aviso, qué lo mueve) | `MANTENIMIENTO_INTERVALO_KM`/`MANTENIMIENTO_AVISO_KM` en backend `config/constants.js` **y** su espejo en `frontend/utils/constants.js` → `utils/mantenimiento.utils.js` → `vehicles.controller` (`createVehicle`, `updateVehicle`, `createRevision`/`updateRevision` con `aplicarProximoMantenimiento`, `listAlertasVehiculos`). **Un UPDATE nuevo que escriba `kilometros_actuales` tiene que llevar `SQL_FIJAR_PROXIMO_MANTENIMIENTO` detrás del km**, o un vehículo sin referencia se queda sin aviso. Frontend: `TabRevisiones` y Resumen de `VehicleHistory`, `VehicleForm`. §2.9 (lo vigila `scripts/espejos.test.mjs`) |

| Permisos de un endpoint | `routes/*.routes.js` (middleware) + tabla `role_permissions` + `ownership.middleware` si depende de asignación + **clasificarlo en `ACCESO` de `backend/src/__tests__/integration/autorizacion-rutas.test.js`** (`denegada` / `propia` / `controlador` / `abierta`). Una ruta nueva sin clasificar tumba los tests, y con ellos el deploy del backend. `propia` exige que TODAS sus consultas lleven el id del usuario: es el test que habría pillado SEC-10. **Si es `denegada` y no es para gestor o más, va también en `NIVEL`** (`administrador` o `superadmin`): el test prueba que el escalón de abajo recibe 403 y que el que debe entrar no, y que un token de «Ver como» no abre nada de superadmin |
| Quién puede hacer algo (un permiso) | Constante en `PERMISSIONS` de `config/constants.js` **y** `frontend/src/utils/constants.js` (lo vigila `espejos.test.mjs`) → migración que lo crea y lo reparte (`PERMISOS_V55`/`REPARTO_V55` en `migrations.js` o una nueva; añadir al helper `__tests__/helpers/permisosPorRol.js` de back **y** front) → la ruta (`requirePermission`/`ocultarSinPermiso`) y la guardia del frontend (`requiredPermission`, `hasPermission`) → clasificar la ruta en `autorizacion-rutas.test.js` y en `RutasPorPermiso.test.jsx`/`Sidebar.test.jsx`. Nunca un nombre de rol: lo vigila `sinRolesEnCodigo.test.js` (§6.4) |
| Un rol nuevo **de campo** (sale de servicio con la ambulancia) | Migración que lo da de alta y le da el permiso `trabajo_de_campo` (`INSERT IGNORE INTO role_permissions`, como `REPARTO_V55`) + `ROLES` en `backend/config/constants.js` **y** `frontend/utils/constants.js` si el código lo nombra + `ROL_LABELS` y color en `RolBadge`. **Ya no hace falta tocar `tieneRolDeCampo` ni `esOperacional`**: miran el permiso (§6.4). Crearlo solo desde `/usuarios` deja un rol sin permisos: sin `trabajo_de_campo` se come un 403 al subir la evidencia de su propia asignación |
| Quién puede gestionar el gestor | `motivoGestor` en `users.controller`: «por debajo de su rol» = sin rol de mando **ni rol con algún permiso**, y vale tanto para los roles que se le dan como para los que **ya tiene** el usuario (hasta 2026-10-04 los actuales solo se miraban «de mando», SEC-20). Un rol propio al que se le den permisos deja a sus usuarios fuera del alcance del gestor |
| Menú / nueva pantalla | `App.jsx` (ruta + `requiredFeature`) + `Sidebar.jsx` + feature en `migrations.js` |
| Fechas/horas | `fecha.utils.js` (back) y `dateUtils.js` (front); nunca `NOW()` en SQL. **Fechas de entrada por la API:** el frontend manda UTC sin zona (`toUtcIso`, `YYYY-MM-DDTHH:mm`), pero `isISO8601` acepta también una ISO con `Z` o `+02:00`, que MySQL rechaza en una DATETIME (500 «Incorrect datetime value»). Por eso los `fecha_inicio`/`fecha_fin` de `asignaciones.routes` y `trabajos.routes` pasan por `customSanitizer(fechaApiAMysql)`: con zona → UTC sin zona; sin zona → intacto. Un campo de fecha nuevo en una ruta necesita lo mismo. **Para comparar o pasar como parámetro, `instanteUtc`, nunca `new Date(texto)`**: el backend de producción corre con `TZ=Europe/Madrid` (`docker-compose.yml`) y `new Date('2026-09-25T08:00')` lo lee como hora española, 1-2 h desplazado. Pasaba en `buscarSolapes` (desde `createAsignacion`, con los textos del body) y en `updateTrabajo` al cambiar una sola fecha (texto del body contra `Date` de BD). Un `Date` de mysql2 no tiene el problema. Los tests fijan `process.env.TZ = 'Europe/Madrid'` para reproducirlo |
| Auditoría | `audit_logs` vía el helper que usan los controladores; visible en `AdminPanel`. **Una acción nueva necesita su entrada en `ACTION_LABEL` de `AdminPanel.jsx`**: sin ella sale en crudo (`update_asignacion`) y no aparece en el filtro «Acción», que se construye con ese mismo diccionario. `update_asignacion` guarda `details.cambios` (`{campo: {antes, despues}}`, de `cambiosAsignacion`) y solo se registra si algo cambió |
| Errores en el panel del superadmin | `error_logs`, pestaña Errores de `AdminPanel`. Dos orígenes: **servidor** = 5xx que pasan por `errorHandler` (o `registrarErrorServidor`); **cliente** = lo que manda `utils/reporteErrores.js`. Por qué existe el segundo: hasta v30 la tabla de PRO llevaba **0 filas desde siempre** (AUTO_INCREMENT=1) mientras los técnicos sí veían fallos — subidas que agotan el timeout, 502 de Caddy en un deploy, el 401 que no llega con mala cobertura —, y nada de eso pasa por Express. La app reporta: petición **sin respuesta que no es GET** (un GET sin red es el sondeo de alarmas cada 30 s: ruido), **502/503/504** de cualquier método (el 500 ya lo graba el backend), errores de JS / promesas sin capturar (no las de axios), y — desde 2026-10-11 — el **GET sin respuesta que deja una pantalla en «no se pudo cargar»**, solo donde la pantalla lo pide con `reportarFalloDeCarga` (`VehicleList`, contadores y próximos trabajos del inicio de admin). Opt-in y no en el interceptor a propósito: el GET perdido por cobertura o el sondeo seguirían siendo ruido; lo que interesa es «alguien se quedó sin poder trabajar». Nació de que `/vehiculos` decía «no hay vehículos» con el GET muerto y el panel seguía a 0. Una pantalla de listado que cargue datos imprescindibles debe distinguir **fallo** de **vacío** (estado de error con «Reintentar», nunca el mensaje de lista vacía) y llamar a `reportarFalloDeCarga` El mismo error en 5 min suma `veces` («(×3)» en el mensaje) en vez de añadir fila, y si ya se envió no se vuelve a apuntar (mapa en memoria `vistosRecientes`: la cola sola no basta, lo enviado sale de ella y un error en cada render acabaría en 429 en bucle); lo enviado se borra de la cola por `id`; la cola guarda como mucho 30; al enviar se tiran los de **otro usuario** (no se pueden atribuir con honradez). Los 4xx **no** se graban a propósito (sesiones caducadas y validaciones: ruido). Trampas: `logError` recorta a 16000 caracteres porque TEXT son 65535 **bytes** y en utf8mb4 un carácter ocupa hasta 4; y ya no se traga el fallo de INSERT en silencio, lo escribe en consola. Antes de v30 el panel tenía «Ver stack trace» pero la API no devolvía la columna. **Volumen:** `TOPE_DIARIO` por usuario en `erroresCliente.controller` y purga en `limpiezaErrores.service` (30 días los de la app, 180 los del servidor); todo endpoint que escriba en BD por petición de usuario necesita las dos cosas |
| Login / sesión | Bloqueo por fallos: `services/bloqueoLogin.service.js` (§2.4 «Bloqueo del login»). `auth.controller`, `jwt.utils`, `password.utils`, `rateLimiter`, `AuthContext`, `services/api.js`, `utils/destinoLogin.js` (adónde vuelve, §3.2). Rotación y reuso del refresh, último acceso: `services/sesiones.service.js` (margen de 2 min, `rotado_a`, push agrupado) → `admin.controller.listAccesos` → `TabAccesos`; `refresh_reutilizado` en `ACTION_LABEL` (§2.4 «Sesiones robadas»). Cambio de contraseña, baja o borrado: `users.controller.revocarSesiones`, sin `rotado_a` (§2.4) |
| Impersonación (superadmin «Ver como») | `admin.controller.impersonar` + `jwt.utils.generateImpersonationToken` + `auth.middleware` (claim `imp`) + `auditoria.service.logAudit` (vía `contextoPeticion`) + `push.routes` (bloqueo) → `utils/impersonacion.js`, `AuthContext`, `api.js` (401), `FranjaImpersonacion`, `UserList` (botón), `Perfil`. Un sitio nuevo que audite **fuera** de la petición (un `res.on('finish')`, un cron lanzado desde ella) tiene que pasar `impersonadoPor` a mano, como `auditoria403`. Una ruta de subida: `subirImagen` + `reabrirContexto` detrás. La sesión vive en `impersonaciones` (v31): lo que cambie su duración o su cierre toca `impersonar`, `auth.middleware` y `finImpersonacion` a la vez. §6.3 |
| La retención de asignaciones (qué se borra, cuándo) | `RETENCION_ASIGNACIONES_MESES` en `config/constants.js` **y** en el `environment` de `docker-compose.yml` (si no está ahí, el `.env` no llega al contenedor) → `services/retencion.service.js` → el total de la ficha en `vehicles.controller` (`getVehicle`: vivas + `asignaciones_purgadas`). **Una tabla nueva que cuelgue de `asignaciones_libres` hay que borrarla en `purgarUna`** si su FK no es CASCADE, o queda huérfana (le pasa a `vehicle_images`, que es SET NULL). `docs/BACKUPS.md` §8 |
| El informe mensual (qué se mide, umbral, quién lo ve; con jornadas, `jornadasPorAsignacion`/`analizarJornadas` y `tramosEvento`) | `INICIO_TARDIO_MINUTOS` en backend `config/constants.js` → `services/informes.service.js` (`analizarServicio`, `calcularInforme`; si cambia la forma del JSON, subir `VERSION_INFORME`) → `controllers/informes.controller.js` → `routes/informes.routes.js` (rol) → `frontend/utils/informes.js` (`METRICAS`: denominador de cada tasa y si bajar es mejor) → `pages/informes/Informes.jsx`. El detalle de un técnico: `avisosServicio`/`detalleTecnico` del servicio (códigos y cortes) → `TEXTO_AVISO` de `utils/informes.js` (lo que dicen, igual en pantalla y PDF) → `DetalleTecnico.jsx` y `utils/pdfInformeTecnico.js`; una ruta nueva va también en `ACCESO`/`NIVEL` de `autorizacion-rutas.test.js`. §2.7 | Los tramos (`tramo_de`) no suman horas de asignación, cierres ni `sin_finalizar`; `VERSION_INFORME` 5 (§2.7).
| Los postulantes (buzón, retención, quién los ve) | `POSTULANTES_*` en `docker-compose.yml` **y** `backend/.env.example` (sin el compose el `.env` no llega al contenedor) → `buzonPostulantes.service.js` (solo lectura, UID) → `postulantes.service.js` (retención, `POSTULANTE_ESTADOS` en las dos `constants.js` + `espejos.test.mjs` + el ENUM de la v71) → `postulantes.routes.js` (`ocultarSinPermiso`) + `lazy()` en `App.jsx` y `globIgnores` en `vite.config.js` + `ACTION_LABEL` de `AdminPanel` + `ACCESO` de `autorizacion-rutas.test.js` + `scripts/backup/backup-ambulancia.sh`. Si cambian las reglas de extracción (nombre/email/teléfono, perfil o carnet del CV): `extraccionCv.utils.js` + su test (el CV que falló) + el registro `postulante_correcciones`; si cambia cómo se lee el PDF/DOCX: `textoCv.service.js` (§2.16). Una ruta nueva de postulantes: también `ACCESO` de `autorizacion-rutas.test.js`. pdf.js: `globIgnores` de `vite.config.js` (`pdf-*`, `pdf.worker*`). §2.16 |
| Las facturas (quién las ve, qué se acepta, cómo llegan) | `routes/facturas.routes.js` (`ocultarSinPermiso`) + `FLAG_PERMISO` de `features.controller` + `lazy()` en `App.jsx` y `globIgnores` en `vite.config.js` (las tres cosas: está oculta, no solo prohibida) → `controllers/facturas.controller.js` (validación, `esPdf`, `COLUMNAS` sin el PDF, `nombreDescarga`) → lo que se lee del PDF en el paso 1: `services/lectorFacturas.service.js` (`datosDelTexto`, `ALIAS`; usa `importeValido`/`fechaValida` del controlador) → `facturas.service.js` → `pages/facturas/Facturas.jsx` (que repite `nombreDescarga` y la regla del importe). Acciones `create_factura`/`delete_factura` en `ACTION_LABEL` de `AdminPanel`. Lo que llega por correo: `services/buzonFacturas.service.js` (`datosDeFactura`, `FACTURAS_REMITENTES`) + variables `FACTURAS_*` en `docker-compose.yml` **y** el `.env` del servidor + cron en `server.js`; `import_factura` en `ACTION_LABEL` (§2.8) |
| La medicación (stock, descarte, reposición) | `services/medicacion.service.js` (SQL compartido: `STOCK_LOTES_MED`, `bloquearLoteMed`, `apuntar`, `loteDe`, `repartirReposicion`, `pendientesReponer`, `contarAvisos`) → `controllers/medicacion.controller.js` → rutas en `almacen.routes.js` (+ `ACCESO` `oculta` en `autorizacion-rutas.test.js`) → `almacen.service` + `utils/medicacion.js` → componentes de `components/almacen/` → `Almacen.jsx`. Constantes en los **dos** `constants.js` (`TIPOS_DOSIS`, `TIPOS_MOV_MEDICACION`; espejo en `scripts/espejos.test.mjs`). Un tipo de movimiento nuevo es un ENUM: migración. §2.13 |
| El contador del menú de Almacén | `GET /almacen/medicacion/avisos` (`contarAvisos`) → `avisosMedicacion.service` → `useAvisosMedicacion` en `Sidebar.jsx`; se refresca con `EVENTO_MEDICACION` (lo emite `almacen.service` tras cada escritura). Las pestañas de Almacén cogen sus números de `GET /medicacion/ubicaciones`, no de este. §2.13 |
| Los presupuestos (un campo, la numeración, el PDF, quién los ve) | Migración nueva (§5) + `presupuestos.service` (`COLUMNAS`) + `presupuestos.controller` (validación, auditoría **sin datos de contacto**) + `presupuestos.routes` (`ocultarSinPermiso`, `autorizacion-rutas.test.js`). El trabajo enlazado (`trabajos.presupuesto_id`, v70): ocultación por permiso en `trabajos.controller`, no en `vistaParaUsuario` (§2.17, §6.2). **Importes, número, fechas y documentos tienen espejo** (`utils/presupuestos.utils.js` ↔ `frontend/src/utils/presupuestos.js`, `scripts/espejos.test.mjs`). Lo que sale en el PDF y en la vista previa es `documentoPresupuesto()`: se toca ahí, no en `PresupuestoVista` ni en `pdfPresupuesto` por separado. Un campo del cliente nuevo: ficha (`clientes`), copia en `presupuestos`, `retencionPresupuestos.service` (si es personal), `formDesdeFicha` y `ACTION_LABEL` si hay acción. Chunks nuevos de administración a `globIgnores` (§2.17) |
| La ropa (tallas, stock, entregas) | `TALLAS_ROPA`/`TIPOS_MOV_ROPA` en los **dos** `constants.js` (espejo en `scripts/espejos.test.mjs`) **y** el ENUM de la v66 (una talla nueva = migración `MODIFY COLUMN` + las dos constantes) → `controllers/ropa.controller.js` → rutas en `almacen.routes.js` (+ `ACCESO` `oculta`) → `almacen.service` (`ropa*`) + `utils/ropa.js` → `RopaAlmacen`/`HistorialRopa`/`FormulariosRopa` → `Almacen.jsx`; acciones en `ACTION_LABEL`. §2.14 |
| El almacén (quién lo ve, cómo se calcula el stock, la importación) | `routes/almacen.routes.js` (`ocultarSinPermiso`) + `FLAG_PERMISO` de `features.controller` + `lazy()` en `App.jsx` y `Almacen-*.js` en `globIgnores` de `vite.config.js` + rutas `oculta` en `autorizacion-rutas.test.js` → `controllers/almacen.controller.js` (`STOCK_LOTES`/`COLUMNAS_PRODUCTO`: el stock es la suma de movimientos; `bloquearLote` para las salidas y el recuento) → `services/almacen.service.js` → `pages/almacen/Almacen.jsx` + `components/almacen/FormulariosAlmacen.jsx` + `utils/almacen.js` (avisos, filtros, `CADUCA_PRONTO_DIAS`). Importación: `services/importacionAlmacen.service.js` + `scripts/importar-almacen.js`. Acciones en `ACTION_LABEL` de `AdminPanel` (§2.10) |
| Qué cuenta como «gasto de material» (pantalla Reposición) | `backend/src/utils/gastoMaterial.js` (`huboGastoMaterial`) → `finalizarAsignacion` guarda `gasto_material` → `reposicion.controller` (lista, contador) → `Reposicion.jsx` y contador de `Sidebar.jsx`. Añadir el texto real al test `gastoMaterial.test.js`. Los cierres ya guardados no se reclasifican solos (§2.11) |
| Los botiquines (stock, traspasos, asignación, gasto) | `services/botiquines.service.js` + `material.service.js` → `controllers/botiquines.controller.js` → `routes/botiquines.routes.js` (`oculta_gestion` en `autorizacion-rutas.test.js`) → `services/botiquines.service.js` (front) + `utils/botiquines.js` → `Botiquines`/`BotiquinDetalle`/`FormulariosBotiquin`/`BotiquinesAmbulancia` (+ `leerAsignacionesDelTrabajo` da `botiquines`); acciones en `ACTION_LABEL`; ruta/menú con `gestionar_botiquines`; chunk lazy en `globIgnores`. §2.15 |
| El material gastado (durante el servicio y al cerrar) | `utils/gastoServicio.js` + `utils/colaGasto.js` + `hooks/useGastoAsignacion.js` → `GastoTanda`/`TandasGasto`/`TarjetaGasto`/`PasoMaterialCierre` (+ `trabajos/GastoTrabajo.jsx`) → `asignacionesService.{gasto,medicacionDisponible,corregirTandaGasto,quitarMedicacionGasto,finalizar}` → `gastoServicio.controller.js` (origen botiquín: `botiquin_id`/`botiquin` en la cola, `GastoTanda`, `quedanConCola`, `totalBotiquin`; el texto del cierre las ignora) + `finalizarAsignacion` → `services/gastoServicio.service.js` (permisos, lotes) y `utils/gastoTexto.utils.js` (**el texto del cierre, espejo en el front**, `scripts/espejos.test.mjs`) → tablas v67 + `medicacion_movimientos` (`uso`/`ajuste`). Ruta nueva → `ACCESO` de `autorizacion-rutas.test.js`. §2.10 «Gasto durante el servicio» |
| Qué se purga en la retención | `CONDICION_PURGA` de `retencion.service.js`: la usan a la vez la búsqueda de candidatas y la de meses a archivar. Tocar una y no la otra deja meses purgados sin archivar. Desde v33 excluye las cerradas de un trabajo **sin cerrar** (se quedaría pendiente de cierre para siempre, sin ambulancias que cerrar), y `purgarUna` se lleva el trabajo cerrado o borrado con su última ambulancia (`DELETE … NOT EXISTS`, tras borrar la asignación). El informe mensual no cambia: cuenta por asignación y las de un trabajo entran solas (`docs/BACKUPS.md` §8) |
| Cron de activación | `server.js` (`autoActivar`). Las asignaciones se activan **una a una** para poder avisar de cada una, y si tienen trabajo se sincroniza el padre (con su propio `catch`: un fallo ahí no deja sin activar al resto). Los trabajos no arrancan por reloj: su estado lo deriva el de sus ambulancias. En el mismo tick, después de activar, corre `vigilancia.revisarAsignacionesSinIniciar()` — ese orden es a propósito: son las mismas filas, y así el aviso mira el estado ya actualizado y no el del minuto anterior |
| Cuándo una foto de inicio cuenta como «subida tarde» | `FOTOS_INICIO_TARDE_MINUTOS` en backend `config/constants.js` (sin espejo en el frontend: le llega `umbral_min`). Lógica en `asignaciones.controller` (`marcarFotosInicioTarde` para la ficha **y** la subconsulta de `listAsignaciones`, con el mismo corte) → `AsignacionDetalle` (aviso + marca por miniatura) y `AsignacionList` (badge), solo para gestión. §6.1 |
| Qué vale como motivo de fin anticipado | `errorMotivo` en backend `utils/motivo.utils.js` **y** su espejo `frontend/src/utils/motivo.js`. Lo usan `registrarFinServicio`, `finalizarAsignacion` y las pantallas `AsignacionDetalle` y `FinalizacionAsignacion`. Si solo cambia uno, la pantalla deja pasar y la API da 400 (o al revés). Los mensajes no explican la regla de la letra repetida, a propósito (§6.1) (lo vigila `scripts/espejos.test.mjs`) |
| Cuánto antes se puede pulsar «Inicio de la asignación» | `INICIO_ANTICIPADO_MAX_MINUTOS` en backend `config/constants.js` **y** su espejo en `frontend/utils/constants.js` (§6.1). Si solo cambia uno, la pantalla y la API discrepan (lo vigila `scripts/espejos.test.mjs`) |
| Los topes de km al finalizar (aviso, bloqueo, máximo) | `KM_SALTO_AVISO`/`KM_SALTO_BLOQUEO`/`KM_MAXIMO` en backend `config/constants.js` (los dos primeros, también en `docker-compose.yml` y `.env.example`). El front los recibe en `km_umbrales` (§6.1) |
| El margen antes de avisar de una asignación sin iniciar | `AVISO_SIN_INICIAR_MINUTOS` en `config/constants.js` (leíble por entorno) + `docker-compose.yml` + `.env.example`. La lógica no cambia: solo el corte. Vale a la vez para el push y para la alarma sonora de la app |
| La alarma sonora (sirena, cadencia, quién la oye) | Con jornadas por día (v39) suenan también las jornadas sin iniciar: `vigilancia.revisarJornadasSinIniciar` + la segunda consulta de `listarAlarmasSinIniciar`, y `claveAlarma`/`tagAviso` con `jornada_id`. `components/common/AlarmaSinIniciar.jsx` (sonido, sondeo, UI) + `utils/alarmaSinIniciar.js` («Enterado») + `vigilancia.listarAlarmasSinIniciar` (qué suena) + ruta `GET /asignaciones/alarmas` (quién) + el `postMessage` de `sw.js`. §2.5 |
| Un aviso push (texto, tag, a quién) | `services/avisosAsignacion.service.js` (texto y tag) + `services/push.service.js` (destinatarios y envío) + `frontend/src/sw.js` (cómo se pinta). Si el aviso va a técnicos: `notificarUsuarios` y url `urlParaMiembros` (la del trabajo, o `/mis-asignaciones` sin él), nunca `/asignaciones`. Una consulta nueva que alimente un aviso necesita `trabajo_id` y `trabajo_nombre` (como el cron y `vigilancia`), o el aviso pierde el enlace al trabajo | El push «asignación finalizada» lleva `eventosIncompletos` (título «…con eventos sin marcar»), mismo tag.
| La marca «Sin cerrar» de los trabajos (qué estados, el margen, desde qué hora cuenta) | `TRABAJO_SIN_CERRAR_MINUTOS` en backend `config/constants.js` → `SQL_FIN_PREVISTO_TRABAJO`/`SQL_SIN_CERRAR`/`limiteSinCerrar` de `trabajos.controller` (`listTrabajos`: columna, orden y filtro `?sin_cerrar=1`; mover un `?` descoloca los parámetros, test en `trabajos.controller.test.js`) → `sinCerrar` de `utils/trabajos.js` → `TrabajoList`. §6.2 | «Sin cerrar» de un trabajo con tramos se mide desde la vuelta de la RAÍZ (`COALESCE(raiz.fecha_fin, af.fecha_fin)` en `SQL_FIN_PREVISTO_TRABAJO`).
| Un trabajo previsto (v41: cuándo deja de serlo, cómo se ve) | `previstoCompleto` en `estadoTrabajo.service` (coordinador + una ambulancia viva) ← `sincronizarEstadoTrabajo` ← alta, `createAsignacion` y `updateTrabajo` (solo previsto + coordinadores guardados) + las guardas de `trabajos.controller` (`motivoNoSeCierra`) + `previsto` en `trabajos.routes` → `utils/trabajos.js` (`esPrevisto`, `faltaParaProgramado`, formulario) → `TrabajoForm` (casilla del alta), `TrabajoList` (fondo y filtro), `TrabajoDetail` (aviso), `CalendarioTrab` y `SITUACIONES` de `utils/calendario.js`. `TRABAJO_ESTADOS.PREVISTO` en las dos `constants.js`. §6.2 |
| El estado de un trabajo (qué lo mueve) | `services/estadoTrabajo.service.js` → quien lo llama: `asignaciones.controller` (create, activar, finalizar, `PUT` con estado o trabajo o al volver a programada, delete), `trabajos.controller` (ciclo antiguo, alta y `volverAProgramado`) y el cron de `server.js`. Un camino nuevo que cambie el estado de una asignación con trabajo **tiene que** sincronizar dentro de su transacción y, si puede dejarlo pendiente de cierre, llamar después a `avisarSiPendienteCierre` (§6.1) | El cierre de la raíz de una cadena sincroniza los trabajos de todos sus tramos, en orden de id y tras el UPDATE (v61, §6.1).
| A quién avisa el «nuevo servicio» | `asignaciones.controller` (`createAsignacion`: todo el equipo; `updateAsignacion`: solo los que entran) **y** `trabajos.controller.createTrabajo` (las ambulancias del alta) → `avisarAsignacionNueva` (reparto por papel y exclusión de quien asigna) |
| A quién avisa que lo han puesto en un trabajo | `trabajos.controller`: `createTrabajo` (coordinadores → `avisarCoordinadorTrabajo`; equipo del trabajo que no va en ninguna ambulancia del alta y no es coordinador → `avisarEquipoTrabajo`) y `updateTrabajo` (coordinadores solo los que **entran**; equipo solo quien **entra**, sin los coordinadores nuevos). Los tres avisos al empleado (servicio, equipo, coordinador) los reparte el controlador para que nadie reciba dos por lo mismo: si se añade un camino nuevo que meta gente, repetir ese reparto. Que le llegue de verdad depende de que haya pulsado «Activar avisos» en ese teléfono (columna de dispositivos en `UserList`) y, en iPhone, del `topic` (§2.5) |
| Cuándo se puede cambiar el vehículo de una asignación | `updateAsignacion`: candado previo **y** el `WHERE` del `UPDATE` (carrera → 409) → `motivoVehiculoBloqueado` en `AsignacionForm` → `avisarCambioVehiculo`. Una revisión de material guardada también cuenta como evidencia (v50). Las tres a la vez, o el formulario y el backend dicen cosas distintas (§6.1) |
| Qué cuenta como «ambulancia ocupada» | `buscarVehiculoOcupado` en `services/asignaciones.service` (solo asignaciones abiertas) → `textoVehiculoOcupado` en `miembrosAsignacion.js`. Un estado nuevo de asignación o de vehículo de trabajo hay que añadirlo al `IN (...)`. **Al iniciar es otra consulta y bloquea:** `ambulanciaEnOtroServicio` en `activarAsignacion` (§6.1); un cambio de criterio va en las dos | Excluye toda la cadena (`COALESCE(al.tramo_de, al.id) <> raiz`): un tramo no choca con su propia salida.
| Cuándo suena un aviso | `asignaciones.controller` (`activarAsignacion`, `uploadEvidencia`, `finalizarAsignacion`), el cron de `server.js` y `vigilancia.service.js`. Cada punto compara el estado **antes y después**: sin eso se avisa dos veces del mismo suceso. Los que salen del cron necesitan además una marca en BD, porque el «antes» se lo encuentran igual cada minuto |
| Que un aviso suene más fuerte | **No es código.** Lo decide el sistema operativo: en Android el canal de notificaciones de la PWA instalada, en iPhone los ajustes de la app y el «Resumen programado». Lo único que sí está en el código es la ENTREGA (`urgency`/`TTL` en `push.service.js`) y el texto de ayuda en `AvisosPush` |
| El mapa Leaflet (`MapaLeaflet`) | **Nada de animaciones que puedan seguir vivas al desmontar**: el primer `fitBounds` va con `animate: false` y el cleanup hace `stop()` antes de `remove()`. Sin eso, salir del mapa a mitad de una animación lanzaba «reading '_leaflet_pos'» (visto el 2026-09-26, 1 de cada 5 salidas rápidas). **Al elegir de la lista, el globo se abre en `moveend`, nunca a la vez que el `setView`**: el autoPan del popup para la animación a medio camino y el vehículo quedaba en una esquina en vez de centrado (2026-09-27; medido en 800×400: esquina (726,131) antes, centro (400,200) después). Y `stop()` antes del `setView`: con dos clics seguidos, el segundo llegaba con el zoom del primero aún animando, Leaflet lo ignoraba y el elegido quedaba fuera de la vista, abajo a la izquierda |
| Algo del mapa de flota | `services/cartrack.service` (lo que se lee de Cartrack) → `utils/flota.utils` (el cruce y el estado) → `flota.controller` (lo que se junta con nuestra BD) → `frontend/utils/flota.js` (nombres y colores) → `MapaFlota` / `MapaLeaflet`. **Antes de tocar nada, correr `scripts/sonda-cartrack.js`**: dice qué manda la API hoy, que no es lo que dice su documentación (§2.6) |
| Quién puede ver el mapa de flota | `routes/flota.routes.js` (el que manda: rol) **y** `App.jsx` + `Sidebar.jsx` + los enlaces al mapa de `VehicleHistory` (botón «Ver en el mapa» y tarjeta «Asignada/Libre»; `puedeVerMapa`, comodidad). Superadmin y administradores, por rol (flag `menu_flota` retirado el 2026-12-06, §7) — leer §2.6 antes de ampliarlo a nadie más |
| Un feature flag que decida ACCESO y no solo menú | No basta con `requiredFeature` en `ProtectedRoute`: hay que añadir `requireFeature(key)` en las rutas del backend, o el endpoint queda abierto a quien sepa la URL (§2.3) |
| La navegación hacia atrás (que «‹» y el atrás del navegador vuelvan a donde se estaba, como se estaba) | `hooks/useNavegacion.js`. **Regla:** lo que una pantalla tiene que conservar al ir a una ficha y volver (página, filtros, búsqueda, pestaña, vista, mes, día, lo elegido) va en la URL con `useEstadoEnUrl`, no en `useState`, que se pierde al desmontar; y se escribe con `replace`, para que mirar páginas y filtros no deje rastro y «atrás» salga de la pantalla. Los «‹ Volver» usan `useVolver(alternativa)`: `navigate(-1)` si hay una pantalla de la app detrás y, si no (aviso push en ventana nueva, enlace, marcador), la alternativa — ahí `navigate(-1)` no hacía nada o sacaba de la app. Lo usan `TrabajoList` (+ `CalendarioTrab`, controlado), `VehicleList`, `VehicleHistory`, `AsignacionList`, `AlertsPage`, `Informes`, `MapaFlota`, `TrabajoDetail`; `MisTrabajos` lo hace a mano (es anterior al hook). Revisión de todas las pantallas el 2026-10-11, a raíz de que el calendario de `/trabajos` volvía a «Lista». **Trampas:** (1) `cambiar` parte de la URL **del momento** (`navigator.location` del historial del router, vía `UNSAFE_NavigationContext`), no de los `params` del render: el router 7 aplica cada navegación en una transición y, hasta el 2026-10-17, un segundo `cambiar` antes del siguiente render se construía sobre la URL vieja y pisaba el primero — en `/trabajos`, quitar «Tiempos que no cuadran» y pulsar «Calendario» enseguida dejaba `?revisar=fin_evento&vista=calendario` y el filtro volvía (lo cazó la prueba funcional de ese día). La forma funcional `setParams(prev => …)` **no** lo arregla: el router la evalúa con los `params` de su propio render, no encola como `setState`. Con un router de datos (`RouterProvider`), cuyo navegador no expone `location`, se vuelve a la URL del render y la trampa reaparece. Aun así, lo que cambia junto (un filtro y la página 1) va en un solo `cambiar`: es una navegación en vez de dos. (2) Volver a la página 1 al cambiar un filtro va en ese mismo `cambiar`, **nunca** en un efecto sobre el filtro: el efecto también salta al montar y al volver se perdía la página (así estaba `VehicleList`). (3) Las dependencias de `useCallback`/`useEffect` son los valores sueltos (`url.estado`), no un objeto armado en cada render, o la carga entra en bucle. (4) «Hay pantalla detrás» mira `history.state.idx` del router y no la `key`: un `replace` en la primera entrada cambia la key y sigue sin haber nada detrás. (5) Lo que llega de la URL se valida (`paginaDeUrl`, `esDiaValido`, el patrón del mes): es texto que cualquiera puede escribir. (5 bis) **Un campo de texto nunca se ata a la URL directamente** (`value={url.q}` + `cambiar` en `onChange`): el router 7 aplica cada cambio de ubicación en una transición, el `value` llega un render tarde y React devuelve el campo al texto viejo entre medias — salta el cursor, se pierden teclas en un móvil lento, se lía el autocompletado del teclado. Los buscadores (`VehicleList`, `TrabajoList`, `MapaFlota`) usan `useBuscadorEnUrl`: texto en local, a la URL ya reposado (400 ms) y con la vuelta a la página 1 en esa escritura; si la URL cambia por fuera (atrás), el campo la sigue. Lo encontró la revisión del 2026-10-11 antes de subir. Los `<select>` y botones sí van directos: no hay cursor que perder. **Paneles encima de la pantalla** (`usePanelEnUrl`): el detalle de una asignación (`?ver=<id>` en `TrabajoDetail` y `MisAsignaciones`, `?id=<id>` en `AsignacionList`) y sus revisiones de inicio y fin (`?paso=inicio|fin`, dentro de `AsignacionDetalle`) se abren con un parámetro puesto con **push** y marcado en el estado de la navegación (`state.panel`): el atrás del móvil quita el parámetro y cierra solo la capa de arriba (cámara → revisión → detalle → trabajo), en vez de sacar de la pantalla entera como hasta 2026-10-11. Su botón de cerrar deshace esa entrada (`navigate(-1)`) si la puso la app, o quita el parámetro con `replace` si llegó de fuera (los enlaces `?id=` de `rutaAsignacion`), y la recarga de lo de debajo va en `alCerrar`, que corre se cierre como se cierre. Trampas: (6) `cerrar` mira la URL del momento (un ref), no la del render en que se creó: una subida larga puede acabar con el paso ya cerrado por «atrás», y con la del render viejo haría un `navigate(-1)` de más y cerraría también el detalle. Por lo mismo, un segundo `cerrar` antes de que se aplique el primero (`cerrando`) o con el dueño ya desmontado (`montado`) no hace nada. (7) `?paso=` va con `soloDesdeLaApp`: un enlace o una URL pegada no abre una revisión a medias. (8) `CameraCapture` sigue con su propio `pushState` (sin `idx` del router) y convive porque el router ve la vuelta a la entrada de debajo como un POP a la misma URL; un panel nuevo encima de la cámara tendría que respetar ese orden |
| La versión de Vite o Vitest | `frontend/package.json` (`vite`, `vite-plugin-pwa`, `@vitejs/plugin-react`, `vitest`, `@vitest/coverage-v8` y el `overrides` de `vite`) → lock con `npx npm@10.9.8` → `npm ls vite` tiene que dar UNA versión → tests con cobertura + build + cargar el detector desde el build (§3.1) |
| El service worker | `frontend/src/sw.js` + `vite.config.js` (`injectManifest`) + `utils/swAvisos.js` + el bloque `FilesMatch` de `public/.htaccess` (gana el ÚLTIMO que encaja). Las reglas de caché en ejecución solo existen en el build (`CACHE_EN_EJECUCION`, §3.1): pruébalas con `vite preview` en un Chrome real, el navegador integrado no deja hacer fetch al SW |
| Un origen externo nuevo en el frontend (API, CDN, fuentes, teselas) | La CSP de `frontend/public/.htaccess` **y** la de `deploy/app-web/Caddyfile` (`app.vapss.net`; la CI para si no coinciden) (§9). **Es obligatoria desde 2026-10-12**: sin añadirlo ahí no carga, y el bloqueo sale en el log del backend como «CSP: … ha bloqueado» |
| Cabeceras o caché de la PWA (`.htaccess`) | Lo mismo en `deploy/app-web/Caddyfile`, que sirve `app.vapss.net` desde el Hetzner (§9, «Dos direcciones»). Probarlo en local con `docker run caddy:2-alpine` montando `deploy/app-web` y `dist` |

## 9. Entornos y despliegue

**Versión mínima de la app (`APP_VERSION_MINIMA`, desde 2026-12-06,
v9.3.0).** Front y back se despliegan por separado y una PWA abierta puede
seguir días con una versión vieja; por eso el backend arrastra formatos
antiguos (`user_id` suelto en `leerMiembros`, `coordinador_user_id` en
`leerCoordinadores`…). Para retirar uno:
1. Publicar el frontend que ya no lo manda y apuntar su versión (p. ej. 9.5.0).
2. Medir cuántas apps viejas quedan: cada línea del log de morgan en PRO
   acaba en `app=<versión>` (`app=-` = app de antes de v9.3.0 u otro cliente),
   `docker logs ambulancia-backend --since 24h | grep -o 'app=[^ ]*' | sort | uniq -c`.
3. Poner `APP_VERSION_MINIMA=9.5.0` en el `.env` del servidor (lo pasa
   `docker-compose.yml`) y recrear el contenedor del backend. Desde ahí, una
   app por debajo recibe 426 y se le pide recargar (§3.3).
4. Solo entonces quitar el formato viejo del backend.
Vacía (lo normal) = no se exige nada. **Ojo, sin cabecera = muy vieja**: con
la mínima puesta, cualquier cliente que no mande `X-App-Version` (un `curl`,
un script) recibe 426 salvo en las rutas exentas (§2.3).

`develop → PRE`, `master → PRODUCCIÓN`. Workflows:
`.github/workflows/deploy-backend.yml` (empaqueta `backend database
docker-compose.yml`, sube por SSH a Hetzner, `docker compose`, comprueba
`/health`; **antes, el job `comprobar`: `npm test` + `npm audit --omit=dev
--audit-level=high` + `scripts/dependencias-obsoletas.mjs` + `scripts/espejos.test.mjs` (§8), y si falla no se
despliega** — hasta 2026-09-26 el backend llegaba a producción sin pasar un
test en CI) y `deploy-frontend.yml` (job `build`: tests + `scripts/espejos.test.mjs` + los mismos dos
controles + build; job `publicar-pre`: subida por FTPS a `vapss.net/app-pre/`;
job `publicar-produccion`, en `master`: scp al Hetzner del build de
`app.vapss.net`; ver «Dos direcciones» más abajo).

**Migraciones antes de sustituir el contenedor (2026-12-06).** En el deploy
del backend, entre `docker compose build` y `up -d`, se corre
`docker compose run --rm --no-deps -T backend node scripts/migrar.js`: la
imagen nueva en un contenedor de un solo uso, con la misma red (`internal`) y
las mismas `DB_*` que el servicio. `scripts/migrar.js` espera a MySQL como el
arranque, ejecuta `runMigrations()`, cierra el pool y sale con 1 si alguna
falla. Si sale ≠ 0 **no se hace `up -d`**: el contenedor viejo sigue sirviendo
y el workflow sale en rojo con la salida del script. Por qué: `up -d` tira el
viejo y levanta el nuevo **sin solape**, así que una migración que fallaba al
arrancar dejaba el nuevo sirviendo con el esquema a medias y el viejo ya no
existía. Lo que **no** se hizo: que `server.js` se niegue a arrancar si falla
una migración — con `restart: unless-stopped`, tras un reinicio del Hetzner la
API se quedaría caída en bucle; el arranque sigue corriendo `runMigrations()`
y solo lo registra, y el grep de «Migración FALLIDA» tras el `/health` se
queda como red de seguridad. **Trampa:** MySQL no revierte un DDL a medias, así
que tras un fallo el código viejo sirve con lo que sí se aplicó. Es aceptable
porque las migraciones son **aditivas** (columnas, tablas, índices nuevos); una
que borre o renombre algo que el código viejo usa rompe esa garantía y hay que
partirla en dos deploys (§5).

**Dos direcciones de la app (2026-11-22 → 2026-12-06):** `master` se
construyó dos veces, para `vapss.net/app/` (Hostalia, FTPS) y para
`https://app.vapss.net/`. **Desde 2026-12-06 (v10.1.3) se construye una sola
vez, para `app.vapss.net`:** `.env.production` es el antiguo
`.env.production-app` (`VITE_BASE_PATH=/`), sin modo `production-app` ni
`dist-app/`, y el job `publicar-produccion` de `deploy-frontend.yml` solo sube
al Hetzner. FTPS queda solo para PRE (`publicar-pre`, `/app-pre/`).
**`vapss.net/app/` ya no se publica:** allí se queda, fija, la página puente
(ver «Versión puente» abajo) que subió el último deploy con build doble; el
workflow no la vuelve a tocar y nadie debe borrarla mientras quede algún móvil
con la PWA vieja. Si hubiera que rehacerla, sale de `0c73565` o anterior
(`main.jsx` + `AvisoNuevaDireccion` + `utils/direccionAntigua.js`, ya
borrados). Era el mismo
código; lo único que cambiaba era la base, y la app ya era agnóstica a ella
(`BASE_URL` en router, logos y modelo; el `sw.js` deduce su carpeta de su
propia URL; las rutas de los avisos push son de la SPA y cada SW les antepone
la suya, así que el backend manda el mismo aviso a las dos). El plugin
`htaccess-con-base` escribe en la `outDir` real (antes tenía `dist/` fijo).
**`app.vapss.net` no está en Hostalia sino en el Hetzner (desde 2026-11-25).**
Hostalia no da certificado para subdominios (su Plesk no tiene Let's Encrypt
y el SSL incluido cubre solo `vapss.net` y `www`), así que el A del subdominio
apunta al Hetzner y el **Caddy común** saca y renueva el certificado
(`app.vapss.net { encode zstd gzip; reverse_proxy ambulancia-web:8080 }`).
Los ficheros los sirve el contenedor **`ambulancia-web`** (`caddy:2-alpine`,
64 MB, solo red `proxy-net`, sin `ports:`), definido en `deploy/app-web/`
(`docker-compose.yml` + `Caddyfile`) y montado en `/root/ambulancia-web`
(carpeta aparte: el deploy del backend borra y repone lo suyo en
`/root/ambulancia`). Por qué un contenedor y no un `file_server` dentro del
Caddy común: las reglas de la app (cabeceras, caché, SPA) quedan versionadas
en este repo, el deploy no toca el Caddyfile común ni recarga el proxy de
todos, y montar una carpeta en el Caddy común obligaría a recrearlo (tumba
todos los sitios). Es el patrón de taller-estrella y dulces-navidad.
El deploy (`deploy-frontend.yml`, job `publicar-produccion`) empaqueta
`dist/` (en el servidor se sigue llamando `dist-app/`) + `deploy/app-web/`, lo sube por scp
como el backend, valida el Caddyfile con `caddy validate`, deja el build en
`sitio/releases/<sha>` y cambia el enlace `sitio/actual` de golpe (`mv -T`):
nunca se sirve un build a medias. Guarda el actual y los 2 anteriores; volver
atrás es apuntar `sitio/actual` a otro. Si el Caddyfile cambia, recrea el
contenedor (corta solo `app.vapss.net` un segundo); si no, el build nuevo se
ve por el enlace sin tocar nada. Al final compara el `index.html` servido con
el del release. **Trampa de cabeceras:** `deploy/app-web/Caddyfile` es una
traducción a mano de `frontend/public/.htaccess`; el paso «Mismas cabeceras en
app.vapss.net que en /app/» («Mismas cabeceras en el Caddyfile que en el .htaccess» desde 12-06) del
job `build` compara las 7 cabeceras de
seguridad (CSP incluida) y para en rojo si difieren: un origen nuevo se
añade **en los dos**. Diferencias que no se ven en el `.htaccess`: en Caddy
`header` corre **antes** del fallback de la SPA, así que la caché larga exige
que el fichero exista (un chunk viejo que cae en `index.html` no puede salir
«immutable»), y `.webmanifest` lleva su `Content-Type` a mano (la imagen
alpine no trae `/etc/mime.types`). El `.htaccess` viaja en el build pero está
oculto (`hide`). El secret `FTP_REMOTE_DIR_APP` ya no se usa (la carpeta
`app.vapss.net` de Hostalia se quedó con el build del 2026-11-22).
La API necesita los dos orígenes en `CORS_ORIGIN` del `.env` del servidor
(`https://vapss.net,https://app.vapss.net`; `server.js` ya lo parte por comas).
**Trampa:** para el navegador son dos webs distintas: sesión, PWA instalada,
`localStorage` y suscripciones push **no pasan** de una a otra. Cada técnico
tiene que entrar, instalar y activar los avisos otra vez en `app.vapss.net`
(una suscripción por origen; mientras conviven, un móvil con las dos recibe
el aviso dos veces). **Versión puente (2026-11-30, v7.7.0):** el build de
`/app/` lleva `VITE_DIRECCION_ANTIGUA=true` (`.env.production`) y `main.jsx`
monta `AvisoNuevaDireccion` en vez de `App`: no hay login ni ninguna llamada a
la API, solo «La app ha cambiado de dirección» y un botón a `app.vapss.net`.
Al montarse da de baja el SW de ese origen y borra sus cachés
(`utils/direccionAntigua.js`); con el SW se va su suscripción push y el
backend la limpia con el 410 del siguiente aviso. Por qué así y no un 301 en
el `.htaccess`: el SW viejo sirve `index.html` de su caché sin preguntar, así
que la redirección no llegaría nunca a una PWA instalada; en cambio el SW nuevo
sí se instala (`skipWaiting` + recarga de `SWUpdater` en la versión vieja) y
trae la pantalla. Se muestra un aviso y no una redirección automática para
que el técnico sepa que tiene que reinstalar (sesión, PWA y avisos no pasan).
El build doble se quitó el 2026-12-06 (la puente ya está servida y no cambia);
se fueron con él las configs `frontend-antigua` y `frontend-app-preview` de
`.claude/launch.json`. Quién sigue entrando por `/app/` se mide con el
referrer `"https://vapss.net/"` del log de morgan del backend; mientras haya
alguien, `CORS_ORIGIN` conserva `https://vapss.net`.
**El backend corre en `node:22-alpine` (`backend/Dockerfile`), el mismo Node
mayor que la CI.** Era `node:20-alpine` hasta 2026-10-22: Node 20 dejó de
recibir parches el 30-abr-2026 y el aviso de seguridad de octubre (Brotli con
ejecución remota, saltos de la validación TLS) ya no le llegaba. La etiqueta
flotante `22-alpine` coge el último parche **solo al reconstruir**, y por eso
el deploy hace `docker compose build --pull`: sin `--pull` el servidor reusa la
imagen base que ya tiene y el parche no llega nunca. Un aviso de seguridad de
Node se aplica relanzando el deploy, aunque el código no cambie.
Cuando Node 22 caduque (30-abr-2027), subir a la siguiente LTS aquí y en
`node-version` de los dos workflows. Los tests de fechas dan por hecho
`TZ=Europe/Madrid` (lo pone la CI); fuera de ella, uno falla sin ella.

La imagen no lleva compilador: `sharp` trae libvips precompilada y el Dockerfile hace `require('sharp')` para que el build falle si falta binario; el usuario va con uid 100/gid 101 fijos por los volúmenes. → [Bitácora](BITACORA.md#imagen-del-backend-sin-compilador)

**`dependencias-obsoletas.mjs` existe porque `npm audit` no ve las prerelease:**
multer 1.4.5-lts.2 pasó meses con avisos públicos y daba 0. El script lee el
lockfile y pregunta al registro si npm marca obsoleta cada dependencia de
producción: una **directa** para el deploy (se cambia en `package.json`); una
transitiva solo deja un aviso en el run; si el registro no responde, avisa y
no falla. Se prueba en local con `node scripts/dependencias-obsoletas.mjs backend`.
**La subida la hace `frontend/scripts/publicador/publicar-ftp.mjs`, no FTP-Deploy-Action**
(desde 2026-09-26): `FTP_HOST` es una IP y el certificado del FTP es el de
Hostalia (`*.servicio-online.net`), así que la acción solo funcionaba sin
verificar el certificado. El script valida la cadena y el nombre contra
`FTP_TLS_NOMBRE` (en el propio workflow). **Si un día el deploy del frontend
falla con «altnames»**, Hostalia ha cambiado de certificado: mirar el nuevo con
`openssl s_client -starttls ftp -connect <ip>:21` y actualizar
`FTP_TLS_NOMBRE` aquí. Sube `index.html`
y `sw.js` los últimos y no resube lo de `assets/` y `modelos/` que ya esté con
el mismo tamaño (**un modelo nuevo, siempre en carpeta nueva**: en `modelos/` no hay hash). Su única dependencia, `basic-ftp`, va fijada con lockfile en esa carpeta y se instala con `npm ci --ignore-scripts`. El workflow que subía `lcp-fix.php` al
WordPress (`emergency-delete-mu-plugin.yml`) se borró el 2026-12-27; queda la
copia del plugin en `.github/files/lcp-fix.php`, que ya no publica nadie: si
hay que reponerlo en `wp-content/mu-plugins`, se sube a mano.

La CSP del `.htaccess` es obligatoria: un origen externo nuevo se añade ahí antes de subir, los bloqueos salen en el log como «CSP: … ha bloqueado», y las cabeceras se comprueban en un Chrome real, no con curl. → [Bitácora](BITACORA.md#csp-de-report-only-a-obligatoria)

**Fuentes propias, nada de Google Fonts** (desde v10.5.1, T6 del hardening): Inter e IBM Plex Mono vienen de `@fontsource/inter` y `@fontsource/ibm-plex-mono` y se importan en `frontend/src/main.jsx`. Solo se cargan el subconjunto latino (`latin-NNN.css`) y los pesos que se usan: Inter 300–700 y Plex Mono 400–600. Así la IP de cada empleado no sale hacia Google (RGPD: sentencia de Múnich de 2022). La CSP se queda en `'self'` para `style-src` y `font-src`, y los `.woff2` entran en el precache del SW, así que se ven también sin conexión. **Trampa:** si se usa un peso nuevo (`font-extrabold`…) sin importar su `latin-NNN.css`, el navegador lo imita con el peso más cercano y no da ningún error. Y no se vuelve a meter un `@import` de Google en `index.css`: la CSP lo bloquearía.

**La app no se indexa en Google** (desde 2026-10-05; Search Console la veía
como página normal de vapss.net): cabecera `X-Robots-Tag: noindex, nofollow`
en ese `.htaccess`, que cubre también manifest, iconos y assets, y
`<meta name="robots">` en `index.html` por si el hosting pierde
`mod_headers`. **Trampa: no bloquear `/app/` en el robots.txt del
WordPress** (lo edita Yoast): si Google no puede rastrearla, no ve el
`noindex` y puede seguir listando la URL sin contenido.
**El despliegue a PRE está detrás de la variable de repositorio `PRE_ACTIVO`**:
si no vale `true`, el job `destino` marca `activo=false` y los jobs de deploy se
saltan con un aviso en el resumen del run, en vez de morir en rojo por el
entorno que falta. `master` no la mira. Detalle en `docs/ENTORNOS.md` §2. Los avisos push necesitan claves VAPID **en el `.env` de cada servidor**, que
no está en el repo y no lo toca el workflow: se generan con `npx web-push
generate-vapid-keys`, se pegan en el `.env` del entorno y se reinicia el
backend. Si se pierde la privada, todas las suscripciones dejan de valer y cada
admin tiene que volver a pulsar «Activar avisos».
El mapa de flota necesita `CARTRACK_USER`/`CARTRACK_KEY` **en el `.env` de
cada servidor**, igual que las claves VAPID: no están en el repo y el workflow
no las toca. Sin ellas la pantalla se explica sola y el resto de la app
funciona igual. En local van en `backend/.env`, que está en `.gitignore`.
**El buzón de RRHH (postulantes) necesita `POSTULANTES_IMAP_USUARIO`,
`POSTULANTES_IMAP_CONTRASENA` y `POSTULANTES_BUZON_ACTIVO=1` en el `.env` de
cada servidor** (§2.15): las pone el usuario por SSH, nunca el repo (público) ni
el chat; el resto (`_HOST`, `_PORT`, `_CARPETA`, `_BUZON_HORA`,
`_IMPORTAR_DESDE`, `_MAX_ADJUNTO_MB`) tiene valor por defecto y ya está en el
`environment` de `docker-compose.yml`. Sin ellas el buzón queda apagado y la
pantalla lo dice.
**Backups: `scripts/backup/` + `docs/BACKUPS.md`** (escrito el 2026-09-26;
**instalado y en verde en PRO desde el 2026-10-01**, cron a las 02:00 UTC; lo
que falta está en `docs/BACKUPS.md`: aviso de healthchecks.io, encender la
retención y la descarga semanal del dump al PC). Van por cron del servidor, no por el workflow, porque el deploy
no toca MySQL ni los volúmenes. Se hace un `mysqldump` diario, que se verifica
antes de darlo por bueno, y las fotos nuevas. Las dos copias van con `rclone`
a **Google Drive, cifradas** (remoto `crypt`; en Drive solo hay nombres
ilegibles) con `copy --ignore-existing`, que nunca borra ni pisa nada en el
remoto. Era un Storage Box de Hetzner hasta el 2026-09-30, descartado porque no
se puede contratar nada de pago; lo que se pierde es que el servidor ya puede
borrar la copia, y se compensa con una descarga semanal del dump al PC
(`docs/BACKUPS.md` §2.1). El `cron.d/maraya-pg-backup` del servidor es de
otro proyecto (Postgres) y no copia nada de ambulancia. **Drive es además
el archivo de la retención** (`retencion.service.js`): el servidor purga las
asignaciones cerradas hace N meses y lo purgado solo sigue allí. Por eso
**nunca `rclone sync`**: dejaría Drive igual que el servidor, borrando el archivo.
Los 15 GB gratis dan para ~3 años al ritmo actual (§3 de BACKUPS.md).
**Los dumps se descargan desde `/admin` → Backups** (superadmin, auditado como
`download_backup`, **pidiendo otra vez la contraseña** y con aviso push a todos
los superadmin, SEC-18: un token robado o un XSS no bastan para sacar la BD
entera en una petición; la contraseña mal es 403 y no 401, porque la app trata
el 401 como sesión caducada). El backend no los genera: `docker-compose.yml` monta la
carpeta del host en solo lectura (`/root/<STACK_NAME>-backups/db` →
`/app/backups`, por stack para que PRE nunca vea los de producción), y el
script de backup les da lectura al **grupo** del backend, porque corre como
`appuser` y los dumps son de root con 600. Detalle en `docs/BACKUPS.md` §9.
Local: `docker-compose.local.yml` (MySQL en **3307**),
`npm run local:db`, `seed:local`, y los comandos `/local`, `/verifica`,
`/a-pro`. Detalle en `docs/ENTORNOS.md` y `docs/LOCAL.md`.

**Dependencias y Dependabot** (`.github/dependabot.yml`, rutina en
`docs/DEPENDENCIAS.md`). Las actualizaciones de versión llegan los lunes contra
`develop`, agrupadas; las de seguridad, siempre contra `master`. **Trampa: sus
PR no se mergean desde GitHub.** Las de seguridad desplegarían a producción sin
`/verifica`. Además, Dependabot escribe el `package-lock.json` del frontend con
otro npm, se come `lightningcss*` y el `npm ci` del deploy se cae. Se
reproducen en develop con `npx -y npm@10 update …` y luego se cierran.
Quedan abiertas a propósito las alertas de `glob`/`minimatch` (las traen
`workbox-build` y `jest`, solo desarrollo; el porqué está en el doc).

## 10. Documentación existente

| Doc | Para qué |
|---|---|
| `docs/MAPA_CODIGO.md` | Este fichero: lo que hay hoy y sus trampas |
| `docs/BITACORA.md` | La historia: incidentes, decisiones, lo descartado, por áreas con la numeración del mapa |
| `docs/ESTADO_PROYECTO.md` | Alcance actual y problemas conocidos |
| `docs/PLAN_*.md` | Planes. **Solo en local**: están en `.gitignore` desde 2026-09-27, para que `/a-pro` pueda subir con merge y no con cherry-pick. A 2026-10-12 quedan `PLAN_CARTRACK.md` y `PLAN_TRABAJO_PADRE.md`. Los de trabajo, seguridad y push ya no están en local; la última versión versionada se saca con `git show b8c03a0^:docs/PLAN_SEGURIDAD.md` (igual con los otros nombres) |
| `docs/guia-uso/` | Guías de uso en HTML/PNG para el personal. **Solo en local** (`.gitignore` desde 2026-10-12): no son código y pesan |
| `docs/ENTORNOS.md`, `docs/LOCAL.md` | Despliegue y entorno local |
| `docs/BACKUPS.md` | Backup de BD y fotos: instalación, vigilancia, prueba de restauración y restauración |
| `docs/DEPENDENCIAS.md` | Dependabot y la rutina semanal para subir dependencias sin romper el deploy |
| `docs/FLUJO_SERVICIO.md` | Rediseño inicio → jornada → cierre |
| `docs/API.md`, `docs/README.md`, `docs/DEPLOY.md` | Legado; `DEPLOY.md` está obsoleto (nginx+PM2) |
| `docs/AUDITORIA_SEGURIDAD.md` | Informe de seguridad (no se commitea, repo público) |
| `docs/rediseno/estilo-v2.html` | Mockup del diseño v2 |

## 11. Mantenimiento de este mapa

La regla está en `docs/README.md` → «Regla de documentación»: **todo cambio de
lógica o de funcionalidad se documenta aquí, en el mismo commit que lo
introduce**. Se lee antes de tocar nada y se actualiza después. Qué va aquí y
qué a [`BITACORA.md`](BITACORA.md), en esa misma regla.

Actualizar cuando se: añada/borre/mueva un fichero relevante; añada un endpoint,
ruta de frontend, tabla, migración, feature flag, permiso o rol; cambie qué
servicio usa una página; cambie una regla de negocio, un criterio de
autorización o un flujo de §8; o se tome una decisión de infraestructura o de
despliegue.

Y sobre todo, dejar escritos **los porqués y las trampas**: lo que no se deduce
leyendo el código es justo lo que hace falta dentro de seis meses. Un cambio que
arregla algo raro merece una línea diciendo qué era lo raro — por ejemplo, la
urgencia de los avisos push (§2.5) es una línea de código y un párrafo de
explicación, y el párrafo vale más.

Si el cambio da para más de un par de párrafos, va en su propio fichero de
`docs/` y aquí queda el enlace desde la sección que corresponda.

Al final de cada tarea, repasar las secciones afectadas y la fecha de
«última revisión».

Última revisión: **2026-12-06** (separada la historia a `docs/BITACORA.md`).
Las revisiones anteriores, en la bitácora, §11.

Trampas de tests (T4):
- `vi.resetAllMocks()` en `beforeEach` también borra los `mockResolvedValue`
  puestos en la fábrica de `vi.mock` (p. ej. `facturasService.list` o
  `featuresService.getActive`): hay que reponerlos en el `beforeEach`, o el
  `useEffect` de la página revienta con «Cannot read properties of undefined
  (reading 'then')».
- Ficha del vehículo (`VehicleHistory`): `helpers/fichaVehiculo.jsx` monta la
  ficha con Auth + Features reales (`montarFicha`, `VEHICULO`). Se parte en
  `VehicleHistory.{incidencias,revisiones,ficha}.test.jsx` porque cada uno
  simula servicios distintos. `SubirFactura` (lazy) se simula con un stub que
  enseña `revisionInicial`/`proveedores`: su propio test ya cubre el popup.
- Los textos con `{dias}` y `(en 10d)` salen en varios nodos de texto: usar
  regex, no cadena exacta. Las fechas «próximas» se calculan con `Date.now()`
  del test (`dias(n)`), no con fechas fijas.
- `TrabajoForm`: `ListaMiembros` con `minimo=0` (equipo del trabajo) no pinta
  ningún buscador hasta pulsar «+ Añadir al equipo del trabajo»; el de
  coordinadores y los de ambulancia sí. Se elige con `elegirEn(user, bloque, …)`
  buscando dentro del bloque (los índices globales de
  `getAllByPlaceholderText` cambian con cada fila). `fireEvent.mouseDown` sobre
  el nombre, como el resto de tests.
- `ConfirmDialog`/`Modal` repiten texto con el botón de la lista: acotar con
  `within(titulo.closest('div.fixed'))` o `div.relative`.
- `Almacen`: la ficha abierta va en `?producto=<id>`; el mock de `movimientos`
  tiene que respetar `page` (`mockImplementation`), o «Anterior» queda
  desactivado porque la respuesta sigue diciendo `hasPrev: false`.
- Un `mockRejectedValueOnce` encadenado sirve para probar el mensaje del
  servidor y el genérico en el mismo test sin remontar la pantalla.

