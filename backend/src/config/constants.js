/**
 * config/constants.js
 * Constantes globales de la aplicación
 */

'use strict';

module.exports = {

  // ---- Roles del sistema (deben coincidir con los nombres en BD) ----
  ROLES: {
    SUPERADMIN:    'superadmin',
    ADMINISTRADOR: 'administrador',
    GESTOR:        'gestor',
    TECNICO:       'tecnico',
    ENFERMERO:     'enfermero',
    MEDICO:        'medico',
    TES_CONDUCTOR: 'tes_conductor',
  },

  // ---- Estados de trabajos ----
  TRABAJO_ESTADOS: {
    // Entra a semanas vista y aún sin ambulancia o sin coordinador (v41). Pasa
    // a programado solo, en cuanto tiene las dos cosas (estadoTrabajo.service)
    PREVISTO:            'previsto',
    PROGRAMADO:          'programado',
    ACTIVO:              'activo',
    // Todas sus ambulancias han finalizado; falta que el coordinador lo cierre (v33)
    PENDIENTE_CIERRE:    'pendiente_cierre',
    FINALIZADO:          'finalizado',
    FINALIZADO_ANTICIPADO: 'finalizado_anticipado',
  },

  // ---- Tipos de trabajos ----
  TRABAJO_TIPOS: {
    TRASLADO:         'traslado',
    COBERTURA_EVENTO: 'cobertura_evento',
    BOTIQUIN:         'botiquin',
    LOGISTICA_NAVE:   'logistica_nave',
    OTRO:             'otro',
  },

  // ---- Medicación de ambulancias y Enfermería (MAPA_CODIGO.md §2.13) ----
  TIPOS_DOSIS: ['inyectable', 'pastillas', 'cajas', 'botes', 'blister', 'nebulizacion'],
  TIPOS_MOV_MEDICACION: [
    'carga_inicial', 'alta', 'reposicion', 'uso', 'descarte_caducidad', 'descarte_otro',
    'ajuste', 'traslado_salida', 'traslado_entrada', 'cambio_fecha',
  ],
  // Días de antelación con que se avisa «por caducar». Fijo aquí: la API lo
  // devuelve (`dias_aviso`) y el frontend no lo replica.
  MEDICACION_DIAS_AVISO: 30,

  // ---- Ropa del almacén (MAPA_CODIGO.md §2.14) ----
  // En este orden se pintan; es también el del ENUM de ropa_movimientos.talla (v66).
  TALLAS_ROPA: ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'],
  TIPOS_MOV_ROPA: ['entrada', 'entrega', 'devolucion', 'ajuste'],

  // ---- Postulantes: los CV del buzón de RRHH (MAPA_CODIGO.md §2.16) ----
  // Mismo orden que el ENUM de postulantes.estado (v71). Sin «contratado»:
  // no se lleva ese control y la retención alcanza a todos.
  POSTULANTE_ESTADOS: ['nuevo', 'interesante', 'descartado', 'contactado'],
  POSTULANTES_RETENCION_MESES: 9,
  // Perfil sacado del CV (v72); NULL en la BD = sin clasificar. Mismo orden que el ENUM.
  POSTULANTE_PERFILES: ['tes', 'enfermeria', 'medicina'],
  // Tipos de carnet que se reconocen en el CV (v72), en el orden en que se
  // guardan en postulantes.carnet_tipos («B,C1») y se enseñan.
  POSTULANTE_TIPOS_CARNET: ['B', 'B+E', 'BTP', 'C1', 'C1+E', 'C', 'C+E', 'D1', 'D1+E', 'D', 'D+E'],
  // Filtro ?carnet= de la lista: con (carnet = 1), sin (0), no_consta (NULL).
  POSTULANTE_FILTROS_CARNET: ['con', 'sin', 'no_consta'],

  // ---- Tipos de imágenes de vehículo ----
  // ENUM completo de la columna `vehicle_images.tipo_imagen` (incluye 'niveles_liquidos' histórico)
  IMAGEN_TIPOS: [
    'frontal', 'lateral_izquierdo', 'lateral_derecho', 'trasera',
    'niveles_liquidos', 'nivel_aceite', 'nivel_liquidos_general',
    'cuentakilometros', 'danos',
  ],
  // Momentos posibles
  IMAGEN_MOMENTOS: ['inicio', 'fin', 'general'],
  // Fotos obligatorias al ASIGNARSE el vehículo (momento = 'inicio')
  // Revisión mecánica (aceite, líquidos, cuadro) + estado exterior (4 caras).
  IMAGEN_TIPOS_INICIO: [
    'frontal', 'lateral_izquierdo', 'trasera', 'lateral_derecho',
    'nivel_aceite', 'nivel_liquidos_general', 'cuentakilometros',
  ],
  // Fotos obligatorias al FINALIZAR (momento = 'fin')
  IMAGEN_TIPOS_FIN: [
    'frontal', 'lateral_izquierdo', 'trasera', 'lateral_derecho',
    'cuentakilometros',
  ],
  // Fotos opcionales de incidencia/observación (momento = 'general'); no bloquean
  IMAGEN_TIPOS_GENERAL: ['danos'],

  // Minutos de margen desde la hora prevista antes de dar por hecho que la
  // asignación no la ha iniciado nadie. Pasados, los administradores reciben
  // un aviso push (una sola vez por asignación, ver v19 y vigilancia.service)
  // y, con la app abierta, la alarma sonora (`GET /asignaciones/alarmas`).
  // Se puede bajar por entorno para probarlo sin esperar media hora. 30 desde
  // 2026-09-25 (hubo unas horas a 15 y se volvió a 30 por petición).
  AVISO_SIN_INICIAR_MINUTOS: Number(process.env.AVISO_SIN_INICIAR_MINUTOS) > 0
    ? Number(process.env.AVISO_SIN_INICIAR_MINUTOS)
    : 30,
  // Minutos desde que finalizó la última ambulancia de un trabajo que sigue
  // pendiente de cierre antes de recordárselo a sus coordinadores (una vez por
  // cierre de la última ambulancia; vigilancia.revisarTrabajosSinCerrar, v47).
  // Muchos cerraban su ambulancia y olvidaban volver a cerrar el trabajo.
  AVISO_CIERRE_TRABAJO_MINUTOS: Number(process.env.AVISO_CIERRE_TRABAJO_MINUTOS) > 0
    ? Number(process.env.AVISO_CIERRE_TRABAJO_MINUTOS)
    : 30,
  // Cuánto antes de la hora prevista se puede pulsar «Inicio de la asignación».
  // Un servicio de las 8:00 se puede iniciar desde las 7:30, no antes: la hora
  // real que sella el botón es la evidencia de cuándo empezó el servicio.
  // Vale para todos, gestión incluida. Espejo en frontend/src/utils/constants.js.
  INICIO_ANTICIPADO_MAX_MINUTOS: 30,
  // Una foto de inicio subida más de estos minutos después de «Inicio de
  // servicio» (`inicio_real_at`) ya no enseña la ambulancia al recogerla: se
  // marca como tardía para los administradores. No bloquea nada. Lo calcula el
  // backend (`asignaciones.controller`); el frontend solo pinta lo que recibe.
  FOTOS_INICIO_TARDE_MINUTOS: 30,
  // Revisión de material al iniciar y finalizar (v50, MAPA_CODIGO.md §6.1).
  // Tipos de trabajo cuyas asignaciones NO la llevan («Botiquín» sí).
  TIPOS_TRABAJO_SIN_REVISION_MATERIAL: ['logistica_nave'],
  // Largo máximo de la nota de la revisión (faltas u observaciones).
  REVISION_MATERIAL_NOTA_MAX: 2000,
  // «Fin evento/servicio» pulsado a estos minutos o menos de «Finalizar
  // asignación»: casi seguro que se pulsó ya en base, al cerrar, y no al
  // terminar en el sitio. Se marca para revisión (también si no se pulsó),
  // sin bloquear nada. Solo lo ven administradores, gestores y superadmin, y
  // nunca un coordinador ni quien va en la ambulancia. Decisión del usuario (2026-10-11). Lo calcula el backend; el
  // frontend pinta el `umbral_min` que le llega.
  FIN_EVENTO_EN_BASE_MINUTOS: 15,
  // Desde cuándo se exige «Fin evento/servicio»: el botón llegó a PRO el
  // 2026-10-02 a las 19:33 (b8c1b33). Una asignación iniciada antes no lo
  // tenía y no se marca por no llevarlo. Corte: 3 de octubre a las 00:00 en
  // hora española, en UTC y con el formato de las columnas DATETIME.
  FIN_EVENTO_EXIGIDO_DESDE: '2026-10-02 22:00:00',
  // Informes: un servicio se inició tarde si «Inicio de la asignación» se pulsó más
  // de estos minutos después de la hora prevista. El mismo margen decide los
  // cierres tardíos/anticipados frente a `fecha_fin`. Decisión de
  // administración (2026-09-27). Cambiarlo no reescribe los meses ya
  // archivados en `informe_mensual`: esos guardan su `umbral_min`.
  INICIO_TARDIO_MINUTOS: 30,
  // Trabajo «Sin cerrar» (2026-10-25, petición del usuario: que la oficina vea
  // en el listado los trabajos que siguen abiertos cuando ya deberían haber
  // terminado). Abierto = programado, activo o pendiente de cierre; «ya
  // deberían» = pasados estos minutos de la última vuelta a base prevista (la
  // del trabajo o la de su ambulancia que acabe más tarde). Mismo margen que
  // los cierres tardíos de Informes. Lo calcula `listTrabajos`.
  TRABAJO_SIN_CERRAR_MINUTOS: 30,
  // Tope de tramos de un horario por días (v39): dos meses con un tramo al
  // día, de sobra. Lo usa services/jornadas.service.js (leerHorario). Espejo
  // en frontend/src/utils/constants.js (scripts/espejos.test.mjs).
  MAX_TRAMOS: 62,
  // Mantenimiento por kilómetros (2026-10-12, petición del usuario): toca cada
  // 15.000 km contados desde el último realizado, no desde los múltiplos de
  // 15.000 (si el taller manda volver en 5.000, el siguiente cuenta desde ahí).
  // Se avisa como la ITV/ITS cuando faltan estos km o menos. Espejo de ambos
  // en frontend/src/utils/constants.js. Lógica en utils/mantenimiento.utils.js.
  MANTENIMIENTO_INTERVALO_KM: 15000,
  MANTENIMIENTO_AVISO_KM: 2000,
  // Push a administración cuando al mantenimiento le quedan estos km o menos
  // (2026-10-14, petición del usuario). Una vez por referencia: la marca es
  // `vehicles.aviso_mantenimiento_km` (v38). services/vigilancia.service.js.
  MANTENIMIENTO_PUSH_KM: 500,
  // Km al finalizar (hallazgo B2, 2026-12-13): cuánto puede subir `km_fin` sobre
  // la última lectura conocida. Por encima del aviso se pide confirmación; por
  // encima del bloqueo se rechaza siempre y se corrige desde la ficha del
  // vehículo. El salto incluye lo rodado sin asignación desde el último cierre,
  // no solo el servicio. Medido en PRO el 13-dic. Los reparte el backend en
  // `km_umbrales`: el frontend no los replica. utils/km.utils.js.
  KM_SALTO_AVISO: Number(process.env.KM_SALTO_AVISO) > 0
    ? Number(process.env.KM_SALTO_AVISO)
    : 1000,
  KM_SALTO_BLOQUEO: Number(process.env.KM_SALTO_BLOQUEO) > 0
    ? Number(process.env.KM_SALTO_BLOQUEO)
    : 5000,
  // Tope técnico de un cuentakilómetros (7 cifras): muy por debajo del INT
  // UNSIGNED de la columna, para que una cifra enorme dé 422 y no un 500.
  KM_MAXIMO: 9999999,
  // Retención: meses desde que una asignación se CIERRA (finalizada/cancelada)
  // o se borra hasta que se purga del servidor con sus fotos. 0 = apagado, y
  // es el valor por defecto a propósito: solo se enciende (en el .env del
  // servidor) cuando el backup a Drive (cifrado) está funcionando, porque es la
  // única copia que queda de esa evidencia. services/retencion.service.js y
  // docs/BACKUPS.md §8.
  RETENCION_ASIGNACIONES_MESES: Number(process.env.RETENCION_ASIGNACIONES_MESES) > 0
    ? Math.floor(Number(process.env.RETENCION_ASIGNACIONES_MESES))
    : 0,
  // Carpeta de los dumps de la BD que se descargan desde /admin. En el
  // contenedor es el montaje de docker-compose.yml (/app/backups, solo
  // lectura); en local, backend/backups (en .gitignore). Ver docs/BACKUPS.md §9.
  BACKUPS_DIR: process.env.BACKUPS_DIR
    || require('path').join(__dirname, '..', '..', 'backups'),
  // DEPRECATED: mantenido por compatibilidad con tests/código legado
  IMAGEN_TIPOS_REQUERIDOS: [
    'frontal', 'lateral_izquierdo', 'lateral_derecho', 'trasera',
    'cuentakilometros',
  ],

  // ---- Configuración de uploads ----
  UPLOAD: {
    MAX_SIZE_BYTES: (parseInt(process.env.MAX_FILE_SIZE_MB) || 10) * 1024 * 1024,
    ALLOWED_MIMETYPES: ['image/jpeg', 'image/png', 'image/webp'],
    RESIZE_WIDTH:  1280,  // px - redimensionar si supera
    JPEG_QUALITY:  82,    // % compresión JPEG
    // Topes de las FOTOS (MAPA_CODIGO.md §2.3, upload.middleware). La app ya
    // las manda reducidas a 1280 px de ancho; en PRO (13-dic, 4298 fotos) lo
    // mayor fue 1280×1920, 2,18 Mpx y 735 KB. Con margen para móviles 20:9
    // (1280×2844, 3,6 Mpx). Lo que pase de aquí no viene de la cámara de la
    // app y solo serviría para agotar memoria al decodificar.
    // MAX_SIZE_BYTES de arriba se queda para los PDF de facturas.
    FOTO_MAX_BYTES:   (parseFloat(process.env.FOTO_MAX_MB) || 3) * 1024 * 1024,
    FOTO_MAX_LADO:    parseInt(process.env.FOTO_MAX_LADO) || 3200,        // px, el lado mayor
    FOTO_MAX_PIXELES: (parseFloat(process.env.FOTO_MAX_MPX) || 5) * 1e6, // ancho × alto
    // Fotos que se decodifican a la vez en todo el proceso; el resto espera turno
    FOTOS_EN_PARALELO: parseInt(process.env.FOTOS_EN_PARALELO) || 2,
  },

  // ---- Paginación por defecto ----
  PAGINATION: {
    DEFAULT_PAGE:  1,
    DEFAULT_LIMIT: 20,
    MAX_LIMIT:     100,
  },

  // ---- Bloqueo del login (services/bloqueoLogin.service.js) ----
  LOCKOUT: {
    // Por usuario + IP
    MAX_ATTEMPTS: parseInt(process.env.ACCOUNT_LOCKOUT_ATTEMPTS) || 5,
    DURATION_MINUTES: parseInt(process.env.ACCOUNT_LOCKOUT_DURATION_MINUTES) || 30,
    // Fallos de un usuario sumando todas las IP: a partir de aquí se retrasa la
    // respuesta (no se deniega), doblando cada MAX_ATTEMPTS fallos más.
    MAX_GLOBAL:       4 * (parseInt(process.env.ACCOUNT_LOCKOUT_ATTEMPTS) || 5),
    RETRASO_BASE_MS:  1000,
    RETRASO_MAX_MS:   8000,
    // Una IP desde la que ese usuario entró bien en estos días no se retrasa.
    // No más de 30: es lo que conserva el evento de limpieza de login_attempts.
    IP_CONOCIDA_DIAS: 30,
  },

  // ---- Chat (MAPA_CODIGO.md, Chat) ----
  // «Administración» en el chat = el permiso `chat_administracion` (PERMISSIONS)
  CHAT_TEXTO_MAX:         2000,
  CHAT_PAGINA:            50,
  // Minutos mínimos entre dos push del mismo chat al mismo usuario
  CHAT_PUSH_AGRUPAR_MIN:  5,
  // Días que sobrevive un chat de trabajo tras cerrarse el trabajo
  CHAT_ARCHIVO_DIAS:      7,

  // ---- Prefijo identificador trabajos ----
  TRABAJO_ID_PREFIX: 'TRB',

  // ---- Permisos granulares (deben coincidir con los nombres en BD tabla permissions) ----
  PERMISSIONS: {
    MANAGE_VEHICLES:    'manage_vehicles',
    MANAGE_USERS:       'manage_users',
    MANAGE_TRABAJOS:    'manage_trabajos',
    VIEW_ALL_TRABAJOS:  'view_all_trabajos',
    MANAGE_INCIDENCIAS: 'manage_incidencias',
    // v55: control de acceso por permiso de BD (MAPA_CODIGO.md §6.4)
    ADMINISTRAR_USUARIOS: 'administrar_usuarios',
    BORRAR_REGISTROS:     'borrar_registros',
    VER_ALERTAS:          'ver_alertas',
    VER_INFORMES:         'ver_informes',
    VER_FACTURAS:         'ver_facturas',
    GESTIONAR_ALMACEN:    'gestionar_almacen',
    GESTIONAR_BOTIQUINES: 'gestionar_botiquines',
    VER_MAPA_FLOTA:       'ver_mapa_flota',
    INICIO_EN_TRABAJOS:   'inicio_en_trabajos',
    VER_PANEL_GESTION:    'ver_panel_gestion',
    REPONER_MATERIAL:     'reponer_material',
    CHAT_ADMINISTRACION:  'chat_administracion',
    REVISAR_FIN_EVENTO:   'revisar_fin_evento',
    TRABAJO_DE_CAMPO:     'trabajo_de_campo',
    // v69: presupuestos y clientes (solo administrador; el superadmin por código)
    GESTIONAR_PRESUPUESTOS: 'gestionar_presupuestos',
    // v71: los CV del buzón de RRHH (solo administrador)
    VER_POSTULANTES:      'ver_postulantes',
    // v77: saltarse las fotos del vehículo en una asignación en la que va (solo administrador)
    OMITIR_FOTOS_VEHICULO: 'omitir_fotos_vehiculo',
  },

  // Permisos que NO hacen «de mando» a quien los tiene: el personal de campo
  // (trabajo_de_campo) no manda. Espejo en frontend/src/utils/constants.js.
  PERMISOS_SIN_MANDO: ['trabajo_de_campo'],

  // ---- Presupuestos (v69, MAPA_CODIGO.md §2.17). Espejo en frontend/src/utils/constants.js ----
  // 'caducado' no se guarda: es `enviado` con `valido_hasta` pasada.
  PRESUPUESTO_ESTADOS: ['borrador', 'enviado', 'aceptado', 'rechazado'],
  PRESUPUESTO_PREFIJO: 'PR',
  PRESUPUESTO_VALIDEZ_DIAS: 7,
  PRESUPUESTO_MAX_LINEAS: 50,
  PRESUPUESTO_NUMERO_MAX: 999999,
  PRESUPUESTO_RETENCION_MESES: 2,
  TIPOS_DOCUMENTO_CLIENTE: ['cif', 'dni'],
  // v73: el logo del presupuesto (solo la imagen; el emisor y el número son los mismos)
  PRESUPUESTO_LOGOS: ['vapss', 'viana'],
  PRESUPUESTO_LOGO_DEFECTO: 'vapss',
};
