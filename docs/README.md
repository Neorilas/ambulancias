# Sistema de Gestión de Ambulancias

Sistema interno PWA para gestión de servicios, flota y personal de una empresa privada de ambulancias.

---

## Regla de documentación

**Todo cambio de lógica o de funcionalidad se documenta en
[`docs/MAPA_CODIGO.md`](MAPA_CODIGO.md), en el mismo commit que lo introduce.**

El mapa es el índice de «dónde está cada cosa y cómo se conecta», y el flujo de
trabajo es siempre el mismo:

1. **Antes** de tocar nada: leer el mapa, para no buscar a ciegas ni duplicar
   algo que ya existe.
2. **Solo si el mapa no responde**, buscar en el repo. Y no en paralelo «por si
   acaso»: si el mapa ya ha contestado, esa búsqueda es tiempo tirado — que es
   justo lo que el fichero existe para evitar.
3. **Después** de cambiar algo: actualizarlo, en el mismo commit.

El orden está también en `CLAUDE.md`, en la raíz, que es lo que se carga solo al
abrir el proyecto con Claude Code.

Entra en el mapa cualquier cosa que mueva, cree, borre o reconecte piezas: una
ruta o endpoint nuevo, un cambio de reglas de negocio o de permisos, una
migración, una decisión de infraestructura o de despliegue, y sobre todo **los
porqués y las trampas** — lo que no se deduce leyendo el código. No entra el
detalle de implementación que el propio fichero ya cuenta.

Un mapa desactualizado es peor que no tener ninguno: manda a buscar al sitio
equivocado y se le cree. Si el mapa y el código discrepan, **manda el código**:
se corrige el mapa.

Cuando el cambio da para más de un par de párrafos (un plan, una auditoría, un
rediseño), va en su propio fichero dentro de `docs/` y el mapa lo **enlaza**
desde la sección que corresponda, para que siga habiendo un solo sitio por el
que empezar a tirar del hilo.

### Dónde va cada nota

- **`docs/MAPA_CODIGO.md` — lo que hay hoy.** Rutas, servicios, tablas,
  permisos, migraciones, flags, entornos, la tabla §8 y las **trampas
  vigentes** (el porqué que sigue aplicando al código de hoy). Se actualiza
  en el mismo commit que el cambio. Escrito en presente; sin «el 3-oct pasó…».
- **[`docs/BITACORA.md`](BITACORA.md) — la historia.** Incidentes resueltos,
  decisiones tomadas con su porqué, alternativas descartadas, features
  retiradas, cómo se llegó a algo. Por áreas, con la numeración del mapa, y
  cada entrada con fecha. Se escribe cuando hay una decisión o un incidente,
  no con cada cambio.
- **Las dos a la vez** cuando un incidente deja una trampa: la trampa en una
  línea en el mapa, con `→ [Bitácora](BITACORA.md#ancla)`; el relato, en la
  bitácora.
- **`docs/planes/` — planes de una tarea en curso.** No se versionan; cuando la
  tarea acaba, lo que siga valiendo pasa al mapa y la decisión a la bitácora.
- **Memoria de Claude** — lo que no es del repo: estado entre sesiones (qué
  está en PRO, qué falta), preferencias del usuario. No duplica el mapa.

En la duda entre mapa y bitácora: si borrarlo haría que alguien rompa algo
mañana, es mapa.

---

## Arquitectura

```
ambulancia/
├── database/            ← Esquema MySQL y datos iniciales
├── backend/             ← API REST (Node.js + Express)
│   ├── server.js
│   ├── src/
│   │   ├── config/      ← BD, constantes
│   │   ├── middleware/  ← Auth, RBAC, rate limiting, upload
│   │   ├── routes/      ← Definición de rutas
│   │   ├── controllers/ ← Lógica de negocio
│   │   └── utils/       ← JWT, bcrypt, respuestas, logger
│   └── scripts/         ← Setup BD, creación admin
└── frontend/            ← PWA React + Vite + Tailwind
    ├── public/          ← manifest, iconos
    └── src/
        ├── components/  ← Layout, cámara, calendario, UI
        ├── pages/       ← Vistas por módulo
        ├── services/    ← Clientes API
        ├── context/     ← Auth, Notificaciones
        └── utils/       ← Helpers, constantes
```

---

## Stack tecnológico

| Capa        | Tecnología          | Justificación                                      |
|-------------|---------------------|----------------------------------------------------|
| Frontend    | React 18 + Vite     | Ecosistema maduro, HMR rápido, JSX                 |
| Estilos     | Tailwind CSS v3     | Utility-first, responsive sin CSS custom           |
| PWA         | vite-plugin-pwa     | Workbox integrado, manifest auto                   |
| Router      | React Router v6     | Estándar de facto React SPA                        |
| HTTP Client | Axios               | Interceptores JWT, cancel tokens                   |
| Backend     | Node.js + Express   | JS isomorfo, amplio ecosistema                     |
| ORM/DB      | mysql2/promise      | Raw SQL con pool de conexiones, sin ORM overhead   |
| Auth        | JWT (HS256)         | Stateless, escalable; refresh token en BD          |
| Passwords   | bcryptjs            | Implementación bcrypt pura JS, sin nativas         |
| Rate Limit  | express-rate-limit  | Ventana deslizante, configurable                   |
| Imágenes    | Multer + Sharp      | Redimensionado/compresión en servidor              |
| Logging     | Winston             | Niveles, rotación de archivos, JSON/texto          |
| Base datos  | MySQL 8             | Transacciones ACID, FK, índices compuestos         |

---

## Diagrama Entidad-Relación

```
users
  id PK
  username UNIQUE
  password_hash
  email UNIQUE nullable
  nombre, apellidos, dni UNIQUE
  direccion, telefono
  activo
  timestamps + soft delete

roles
  id PK
  nombre UNIQUE
  descripcion

user_roles (N:M)
  user_id FK → users
  role_id FK → roles
  assigned_by FK → users

login_attempts
  id PK
  username, ip_address
  success
  attempted_at

refresh_tokens
  id PK
  user_id FK → users
  token_hash UNIQUE (SHA-256)
  expires_at
  revoked, revoked_at

vehicles
  id PK
  matricula UNIQUE
  alias
  kilometros_actuales
  fecha_ultima_revision, fecha_ultimo_servicio
  timestamps + soft delete

trabajos
  id PK
  identificador UNIQUE (TRB-YYYY-NNNN)
  nombre, tipo
  fecha_inicio, fecha_fin
  estado
  motivo_finalizacion_anticipada nullable
  created_by FK → users
  timestamps + soft delete

trabajo_vehiculos (N:M trabajos-vehicles)
  id PK
  trabajo_id FK → trabajos
  vehicle_id FK → vehicles
  responsable_user_id FK → users
  kilometros_inicio, kilometros_fin

trabajo_usuarios (N:M trabajos-users)
  trabajo_id FK → trabajos
  user_id FK → users

vehicle_images
  id PK
  vehicle_id FK → vehicles
  tipo_imagen ENUM(frontal,lateral_derecho,trasera,lateral_izquierdo,liquidos)
  image_url
  trabajo_id FK → trabajos (nullable - null=imagen general)
  uploaded_by FK → users
```

---

## Flujo de autenticación

```
1. POST /api/v1/auth/login
   → Verificar rate limit (5 intentos/15min por IP)
   → Verificar bloqueo de cuenta (5 fallos/30min)
   → Validar credenciales (bcrypt compare)
   → Emitir access token (JWT, 15min) + refresh token (UUID, 7d)
   → Guardar hash SHA-256 del refresh token en BD

2. Cada request autenticado:
   → Bearer <accessToken> en Authorization header
   → auth.middleware valida JWT y verifica usuario activo en BD
   → req.user = { id, username, roles }

3. Expirado el access token:
   → Frontend intercepta 401 automáticamente (Axios interceptor)
   → POST /api/v1/auth/refresh con refreshToken
   → Se rota el refresh token (viejo revocado, nuevo emitido)
   → Se reintentan los requests en cola
```

---

## Roles y permisos

| Acción                          | admin | gestor | técnico/enf/médico |
|---------------------------------|:-----:|:------:|:------------------:|
| Crear usuarios                  | ✅    | ✗      | ✗                  |
| Eliminar usuarios (soft)        | ✅    | ✗      | ✗                  |
| Editar usuarios                 | ✅    | ✅*    | ✗                  |
| Asignar rol administrador       | ✅    | ✗      | ✗                  |
| Crear/editar vehículos          | ✅    | ✅     | ✗                  |
| Eliminar vehículos              | ✅    | ✗      | ✗                  |
| Crear/editar trabajos           | ✅    | ✅     | ✗                  |
| Eliminar trabajos               | ✅    | ✅     | ✗                  |
| Ver trabajos propios            | ✅    | ✅     | ✅                 |
| Subir evidencias                | ✅    | ✅     | ✅                 |
| Finalizar trabajo               | ✅    | ✅     | ✅ (responsable)   |

*Gestor no puede editar a otros administradores.

---

## Lógica de finalización de trabajo

Un trabajo puede finalizarse cuando:
- La `fecha_fin` ha llegado O el responsable pulsa "Finalizar"

Al finalizar, el sistema exige:
1. **5 fotografías** por vehículo (en orden: frontal → lateral D → trasera → lateral I → líquidos)
2. **Kilómetros finales** de cada vehículo
3. Si es antes de `fecha_fin`: **motivo obligatorio**

El proceso en móvil usa `getUserMedia` con:
- Overlay con marco guía de encuadre
- Captura en orden forzado (no se puede saltar)
- Compresión cliente (canvas → JPEG ~80% calidad)
- Compresión servidor (Sharp, redimensionado a 1280px)
