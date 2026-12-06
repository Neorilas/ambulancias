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

// Roles que salen de servicio con la ambulancia y roles de mando. Espejo de
// tieneRolDeCampo / isOperacional de backend/src/middleware/roles.middleware.js
// (scripts/espejos.test.mjs los compara con todas las combinaciones de roles).
export const ROLES_DE_CAMPO = [ROLES.TECNICO, ROLES.ENFERMERO, ROLES.MEDICO, ROLES.TES_CONDUCTOR];
export const ROLES_DE_MANDO = [ROLES.SUPERADMIN, ROLES.ADMINISTRADOR, ROLES.GESTOR];

/**
 * ¿Personal de campo SIN mando? Los roles no son excluyentes: un
 * administrador o un gestor que además es técnico manda como gestión.
 */
export function esOperacional(roles) {
  const lista = roles || [];
  return lista.some(r => ROLES_DE_CAMPO.includes(r)) && !lista.some(r => ROLES_DE_MANDO.includes(r));
}

// Chat (§2.12). Espejo de backend/src/config/constants.js: quién es
// «Administración» en el chat y los límites que el backend también impone.
export const ROLES_ADMINISTRACION_CHAT = [ROLES.ADMINISTRADOR, ROLES.GESTOR, ROLES.SUPERADMIN];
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
};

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
