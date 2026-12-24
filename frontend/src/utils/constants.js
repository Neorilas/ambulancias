// Sin imports a propósito: scripts/espejos.test.mjs lo carga con Node a pelo,
// también en la CI del backend, donde no hay frontend/node_modules.
export const ROLES = {
  SUPERADMIN:    'superadmin',
  ADMINISTRADOR: 'administrador',
  GESTOR:        'gestor',
  TECNICO:       'tecnico',
  ENFERMERO:     'enfermero',
  MEDICO:        'medico',
  TES_CONDUCTOR: 'tes_conductor',
};

// Cómo se escribe cada rol en pantalla. En BD el nombre va en minúsculas y sin
// espacios (lo exige el validador de POST /users/roles), así que sin esto un
// `tes_conductor` sale tal cual, con el guion bajo a la vista. Un rol creado a
// mano desde la app no estará aquí: se pinta con su nombre de BD, que es lo
// razonable, y por eso esto es un mapa con respaldo y no un objeto cerrado.
export const ROL_LABELS = {
  superadmin:    'Superadmin',
  administrador: 'Administrador',
  gestor:        'Gestor',
  tecnico:       'Técnico',
  enfermero:     'Enfermero',
  medico:        'Médico',
  tes_conductor: 'TES Conductor',
};

export const labelRol = (nombre) => ROL_LABELS[nombre] || nombre;

/**
 * ¿Personal de campo SIN mando? Espejo de `isOperacional` de
 * backend/src/middleware/roles.middleware.js (scripts/espejos.test.mjs los
 * compara con todas las combinaciones). Los permisos no son excluyentes: un
 * administrador o un gestor que además es técnico manda como gestión.
 *
 * De campo = tiene el permiso `trabajo_de_campo` (a pelo, sin el bypass del
 * superadmin). Mando = superadmin o algún permiso fuera de PERMISOS_SIN_MANDO.
 */
export function esOperacional(user) {
  const permisos = user?.permissions || [];
  const deCampo = permisos.includes(PERMISSIONS.TRABAJO_DE_CAMPO);
  const tieneMando = (user?.roles || []).includes(ROLES.SUPERADMIN)
    || permisos.some(p => !PERMISOS_SIN_MANDO.includes(p));
  return deCampo && !tieneMando;
}

// Chat (§2.12). Espejo de backend/src/config/constants.js: los límites que el
// backend también impone. «Administración» es el permiso `chat_administracion`.
export const CHAT_TEXTO_MAX = 2000;
export const CHAT_PAGINA = 50;
export const CHAT_ARCHIVO_DIAS = 7;
/** Cada cuánto pide mensajes nuevos la conversación abierta (solo con la pestaña visible) */
export const CHAT_SONDEO_MS = 10 * 1000;
/** Cada cuánto pregunta el menú por el total de no leídos */
export const CHAT_CONTADOR_MS = 60 * 1000;

export const PERMISSIONS = {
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
  // v71: los CV del buzón de RRHH
  VER_POSTULANTES:      'ver_postulantes',
  // v77: continuar sin fotos del vehículo en una asignación en la que va
  OMITIR_FOTOS_VEHICULO: 'omitir_fotos_vehiculo',
};

// Permisos que NO hacen «de mando» (espejo del backend, config/constants.js)
export const PERMISOS_SIN_MANDO = ['trabajo_de_campo'];

// ---- Presupuestos (v69, MAPA_CODIGO.md §2.17). Espejo del backend ----
// 'caducado' no se guarda: es `enviado` con `valido_hasta` pasada.
export const PRESUPUESTO_ESTADOS = ['borrador', 'enviado', 'aceptado', 'rechazado'];
export const PRESUPUESTO_ESTADO_LABELS = {
  borrador: 'Borrador', enviado: 'Enviado', aceptado: 'Aceptado', rechazado: 'Rechazado', caducado: 'Caducado',
};
export const PRESUPUESTO_PREFIJO = 'PR';
export const PRESUPUESTO_VALIDEZ_DIAS = 7;
export const PRESUPUESTO_MAX_LINEAS = 50;
export const PRESUPUESTO_NUMERO_MAX = 999999;
export const PRESUPUESTO_RETENCION_MESES = 2;
export const TIPOS_DOCUMENTO_CLIENTE = ['cif', 'dni'];

export const TRABAJO_ESTADOS = {
  // Entra a semanas vista, aún sin ambulancia o sin coordinador (v41). Pasa a
  // programado solo, cuando tiene las dos cosas (lo decide el backend)
  PREVISTO:              'previsto',
  PROGRAMADO:            'programado',
  ACTIVO:                'activo',
  // Todas sus ambulancias han finalizado; falta que el coordinador lo cierre (v33)
  PENDIENTE_CIERRE:      'pendiente_cierre',
  FINALIZADO:            'finalizado',
  FINALIZADO_ANTICIPADO: 'finalizado_anticipado',
};

export const TRABAJO_TIPOS = {
  TRASLADO:         'traslado',
  COBERTURA_EVENTO: 'cobertura_evento',
  BOTIQUIN:         'botiquin',
  LOGISTICA_NAVE:   'logistica_nave',
  OTRO:             'otro',
};

// ── Definición canónica de cada tipo de foto ───────────────────────────────
const FRONTAL            = { key: 'frontal',                 label: 'Frontal',            instruccion: 'Colócate frente al vehículo a ~3m',                                landscape: false, multiple: false };
const LATERAL_IZQUIERDO  = { key: 'lateral_izquierdo',       label: 'Lateral Izquierdo',  instruccion: 'Lado izquierdo completo · gira el móvil horizontal',               landscape: true,  multiple: false };
const TRASERA            = { key: 'trasera',                 label: 'Trasera',            instruccion: 'Colócate detrás del vehículo a ~3m',                               landscape: false, multiple: false };
const LATERAL_DERECHO    = { key: 'lateral_derecho',         label: 'Lateral Derecho',    instruccion: 'Lado derecho completo · gira el móvil horizontal',                 landscape: true,  multiple: false };
const NIVEL_ACEITE       = { key: 'nivel_aceite',            label: 'Nivel de Aceite',    instruccion: 'Saca la varilla y fotografía el nivel de aceite del motor',        landscape: false, multiple: false };
const NIVEL_LIQUIDOS     = { key: 'nivel_liquidos_general',  label: 'Líquidos en General',instruccion: 'Fotografía los depósitos de refrigerante, frenos y demás líquidos', landscape: false, multiple: false };
const CUENTAKILOMETROS   = { key: 'cuentakilometros',        label: 'Cuentakilómetros',   instruccion: 'Fotografía el cuadro de instrumentos mostrando los km',            landscape: false, multiple: false };
const DANOS              = { key: 'danos',                   label: 'Daños / Incidencias',instruccion: 'Fotografía cualquier daño visible en el vehículo',                 landscape: false, multiple: true  };
// Histórico (sólo para mostrar, ya no se sube)
const NIVELES_LIQUIDOS_LEGACY = { key: 'niveles_liquidos',   label: 'Niveles (legacy)',   instruccion: 'Niveles de líquidos',                                              landscape: false, multiple: false };

// Fotos de INICIO — cuando te asignan el vehículo
export const IMAGEN_TIPOS_INICIO = [
  FRONTAL, LATERAL_IZQUIERDO, TRASERA, LATERAL_DERECHO,
  NIVEL_ACEITE, NIVEL_LIQUIDOS, CUENTAKILOMETROS,
];

// Fotos de FIN — al finalizar el trabajo/asignación
export const IMAGEN_TIPOS_FIN = [
  FRONTAL, LATERAL_IZQUIERDO, TRASERA, LATERAL_DERECHO,
  CUENTAKILOMETROS,
];

// Subconjuntos por sección del wizard de inicio
export const IMAGEN_TIPOS_INICIO_MECANICA = [NIVEL_ACEITE, NIVEL_LIQUIDOS, CUENTAKILOMETROS];
export const IMAGEN_TIPOS_INICIO_EXTERIOR = [FRONTAL, LATERAL_IZQUIERDO, TRASERA, LATERAL_DERECHO];

// Subconjuntos por sección del wizard de cierre
export const IMAGEN_TIPOS_FIN_EXTERIOR = [FRONTAL, LATERAL_IZQUIERDO, TRASERA, LATERAL_DERECHO];
export const IMAGEN_TIPO_CUENTAKILOMETROS = CUENTAKILOMETROS;

// Fotos de incidencia/observación (momento = 'general')
export const IMAGEN_TIPOS_GENERAL = [DANOS];

// Cuánto antes de la hora prevista se puede pulsar «Inicio de la asignación»
// (un servicio de las 8:00, desde las 7:30). Espejo de
// backend/src/config/constants.js, que es quien manda.
export const INICIO_ANTICIPADO_MAX_MINUTOS = 30;

// «Fin de jornada» más de estos minutos antes de su hora prevista pide motivo
// (v39). Espejo de INICIO_TARDIO_MINUTOS de backend/src/config/constants.js,
// que es quien manda (finalizarJornada).
export const FIN_JORNADA_ANTICIPADO_MINUTOS = 30;

// Tope de tramos de un horario por días. Espejo de MAX_TRAMOS de
// backend/src/config/constants.js. Vive aquí, y no en utils/jornadas.js, para
// que scripts/espejos.test.mjs pueda leerlo sin date-fns.
export const MAX_TRAMOS = 62;

// Mantenimiento cada 15.000 km desde el último realizado; se avisa con 2.000
// km o menos por delante. Espejo de backend/src/config/constants.js.
export const MANTENIMIENTO_INTERVALO_KM = 15000;
export const MANTENIMIENTO_AVISO_KM     = 2000;

// Fotos opcionales fuera del flujo principal
export const IMAGEN_TIPOS_OPCIONALES = [DANOS];

// Lookup por key para labels, tooltips, etc. (incluye legacy)
export const IMAGEN_TIPO_BY_KEY = Object.fromEntries(
  [FRONTAL, LATERAL_IZQUIERDO, TRASERA, LATERAL_DERECHO,
   NIVEL_ACEITE, NIVEL_LIQUIDOS, CUENTAKILOMETROS, DANOS,
   NIVELES_LIQUIDOS_LEGACY]
    .map(t => [t.key, t])
);

// Labels planos (para badges, filtros, listas)
export const IMAGEN_TIPO_LABELS = Object.fromEntries(
  Object.entries(IMAGEN_TIPO_BY_KEY).map(([k, v]) => [k, v.label])
);

export const ESTADO_COLORS = {
  previsto:              'badge-red',
  programado:            'badge-yellow',
  activo:                'badge-blue',
  pendiente_cierre:      'badge-yellow',
  finalizado:            'badge-green',
  finalizado_anticipado: 'badge-red',
};

export const ESTADO_LABELS = {
  previsto:              'Previsto',
  programado:            'Programado',
  activo:                'Activo',
  pendiente_cierre:      'Pendiente de cierre',
  finalizado:            'Finalizado',
  finalizado_anticipado: 'Fin. Anticipado',
};

export const TIPO_LABELS = {
  traslado:         'Traslado',
  cobertura_evento: 'Cobertura de evento',
  botiquin:         'Botiquín',
  logistica_nave:   'Logística nave',
  otro:             'Otro',
};

// ── Medicación (MAPA_CODIGO.md §2.13). Espejo de backend/src/config/constants.js ──
export const TIPOS_DOSIS = ['inyectable', 'pastillas', 'cajas', 'botes', 'blister', 'nebulizacion'];
export const TIPO_DOSIS_LABELS = {
  inyectable:   'Inyectable',
  pastillas:    'Pastillas',
  cajas:        'Cajas',
  botes:        'Botes',
  blister:      'Blíster',
  nebulizacion: 'Nebulización',
};

export const TIPOS_MOV_MEDICACION = [
  'carga_inicial', 'alta', 'reposicion', 'uso', 'descarte_caducidad', 'descarte_otro',
  'ajuste', 'traslado_salida', 'traslado_entrada', 'cambio_fecha',
];
export const TIPO_MOV_MEDICACION_LABELS = {
  carga_inicial:      'Carga inicial',
  alta:               'Alta',
  reposicion:         'Reposición',
  uso:                'Uso',
  descarte_caducidad: 'Descarte por caducidad',
  descarte_otro:      'Descarte (otro)',
  ajuste:             'Ajuste',
  traslado_salida:    'Traslado (sale)',
  traslado_entrada:   'Traslado (entra)',
  cambio_fecha:       'Cambio de fecha',
};

// ── Ropa (MAPA_CODIGO.md §2.14). Espejo de backend/src/config/constants.js ──
export const TALLAS_ROPA = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL'];
export const TIPOS_MOV_ROPA = ['entrada', 'entrega', 'devolucion', 'ajuste'];
export const TIPO_MOV_ROPA_LABELS = { entrada: 'Entrada', entrega: 'Entrega', devolucion: 'Devolución', ajuste: 'Recuento' };

// ── Postulantes (MAPA_CODIGO.md §2.16). Espejo de backend/src/config/constants.js ──
export const POSTULANTE_ESTADOS = ['nuevo', 'interesante', 'descartado', 'contactado'];
export const POSTULANTE_ESTADO_LABELS = {
  nuevo: 'Nuevo', interesante: 'Interesante', descartado: 'Descartado', contactado: 'Contactado',
};
// Perfil sacado del CV (v72); null = sin clasificar
export const POSTULANTE_PERFILES = ['tes', 'enfermeria', 'medicina'];
export const POSTULANTE_PERFIL_LABELS = { tes: 'TES', enfermeria: 'Enfermería', medicina: 'Medicina' };
// Tipos de carnet que saca el CV (v72), en el orden en que se guardan («B,C1»)
export const POSTULANTE_TIPOS_CARNET = ['B', 'B+E', 'BTP', 'C1', 'C1+E', 'C', 'C+E', 'D1', 'D1+E', 'D', 'D+E'];
// Filtro ?carnet= de la lista: con (carnet = 1), sin (0), no_consta (null)
export const POSTULANTE_FILTROS_CARNET = ['con', 'sin', 'no_consta'];
export const POSTULANTE_FILTRO_CARNET_LABELS = { con: 'Con carnet', sin: 'Sin carnet', no_consta: 'Carnet: no consta' };

export const ASIGNACION_ESTADO_COLORS = {
  programada: 'badge-yellow',
  activa:     'badge-blue',
  finalizada: 'badge-green',
  cancelada:  'badge-gray',
};

export const ASIGNACION_ESTADO_LABELS = {
  programada: 'Programada',
  activa:     'Activa',
  finalizada: 'Finalizada',
  cancelada:  'Cancelada',
};

// Estados del mapa de flota: los calcula el backend (utils/flota.utils.js,
// ESTADOS) y utils/flota.js solo los pinta. Aquí por lo mismo que MAX_TRAMOS.
export const FLOTA_ESTADOS = {
  MOVIMIENTO:      'movimiento',
  PARADO_CONTACTO: 'parado_contacto',
  APAGADO:         'apagado',
  SIN_SENAL:       'sin_senal',
  SIN_GPS:         'sin_gps',
};
