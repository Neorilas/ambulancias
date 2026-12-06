/**
 * controllers/trabajos.controller.js
 * CRUD de trabajos, su cierre por el coordinador y «mis trabajos».
 *
 * Desde v33 el trabajo es el PADRE: sus ambulancias son asignaciones
 * (`asignaciones_libres.trabajo_id`), cada una con su ciclo de vida completo,
 * sus responsables y su equipo, y todo eso lo opera asignaciones.controller.
 * Aquí queda lo del trabajo: los datos, quién lo coordina, quién ve qué
 * (`vistaParaUsuario`) y el cierre. El estado se DERIVA de las asignaciones
 * (services/estadoTrabajo.service) salvo el último paso, que es un acto del
 * coordinador (`cerrarTrabajo`).
 *
 * Conviven los trabajos del modelo v25, con sus vehículos en
 * `trabajo_vehiculos` y su ciclo propio (activarVehiculo, finalizeVehiculo,
 * uploadEvidencia, y activar/finalize de trabajos sin vehículos). Esas rutas
 * siguen vivas hasta la fase 6 del plan del trabajo padre, y la pantalla
 * `TrabajoV25` las usa para que los trabajos antiguos a medias se puedan
 * terminar (`esV25` decide de qué modelo es cada uno). Reglas en §6.1 y §6.2
 * del mapa.
 */

'use strict';

const { query, transaction }          = require('../config/database');
const { success, created, error, notFound, forbidden, paginated } =
  require('../utils/response.utils');
const { PAGINATION, TRABAJO_ESTADOS, TRABAJO_ID_PREFIX, PERMISSIONS,
        IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN, TRABAJO_SIN_CERRAR_MINUTOS } =
  require('../config/constants');
const { hasPermission }               = require('../middleware/roles.middleware');
const { logAudit }                    = require('./admin.controller');
const { ahora, fechaEnEspana, anioMesEnEspana, instanteEnEspana, instanteUtc } =
  require('../utils/fecha.utils');
const { errorMotivo }                 = require('../utils/motivo.utils');
const { SQL_FIJAR_PROXIMO_MANTENIMIENTO } = require('../utils/mantenimiento.utils');
const estadoTrabajo                   = require('../services/estadoTrabajo.service');
const avisos                          = require('../services/avisosAsignacion.service');
const coordinadores                   = require('../services/coordinadores.service');
const revisionMaterial                 = require('../services/revisionMaterial.service');
const jornadas                        = require('../services/jornadas.service');
const asignaciones                    = require('./asignaciones.controller');
const logger                          = require('../utils/logger.utils');

const { CERRADOS } = estadoTrabajo;
const { ES_COORDINADOR, NOMBRES_COORDINADORES } = coordinadores;
const { sincronizarEstadoTrabajo } = estadoTrabajo;

// ============================================================
// Quién es quién
// ============================================================

/** Activa, cierra y edita cualquier vehículo de cualquier trabajo. */
const gestiona = (user) => hasPermission(user, PERMISSIONS.MANAGE_TRABAJOS);

/**
 * Ve todos los trabajos y el detalle completo de todos sus vehículos. Sin
 * esto solo se ven los trabajos propios (equipo o responsable de un vehículo).
 * Antes el recorte colgaba de `isOperacional`, y un usuario SIN ningún rol —la
 * mayoría de la plantilla— no era «operacional» y veía la lista entera.
 */
const veTodo = (user) =>
  gestiona(user) || hasPermission(user, PERMISSIONS.VIEW_ALL_TRABAJOS);

/**
 * ¿Es un trabajo del modelo v25? Con vehículos en `trabajo_vehiculos`, o sin
 * coordinador y sin haber tenido nunca una asignación (el «trabajo sin
 * vehículos», que gestión activa y cierra a mano). Una sola regla para
 * `cerrarTrabajo`, `puede_cerrar` y la pantalla (campo `v25` de la ficha, que
 * decide si se pinta la operación v25 o la del trabajo padre).
 * `num_asignaciones` cuenta también las borradas: haber tenido una ya lo hace
 * del modelo nuevo. Un trabajo `previsto` (v41) nunca lo es, aunque aún no
 * tenga coordinador ni ambulancias: se crea así a propósito, del modelo nuevo.
 */
function esV25({ num_vehiculos_v25, coordinador_user_id, num_asignaciones, estado }) {
  if (estado === TRABAJO_ESTADOS.PREVISTO) return false;
  return Number(num_vehiculos_v25) > 0 || (!coordinador_user_id && !Number(num_asignaciones));
}

/**
 * «Es mío»: soy uno de sus coordinadores (v35), o voy en alguna de sus ambulancias (responsable o
 * equipo de una asignación viva: la cancelada ya no lleva a nadie). Y los del
 * modelo v25: en su equipo o responsable de alguno de sus vehículos. Lleva
 * CUATRO parámetros, todos el id del usuario (`propios(uid)`).
 */
const FILTRO_PROPIOS = `(
  ${ES_COORDINADOR}
  OR EXISTS (SELECT 1 FROM asignaciones_libres alp
               JOIN asignacion_usuarios aup ON aup.asignacion_id = alp.id
              WHERE alp.trabajo_id = t.id AND alp.deleted_at IS NULL
                AND alp.estado <> 'cancelada' AND aup.user_id = ?)
  OR EXISTS (SELECT 1 FROM trabajo_usuarios tu WHERE tu.trabajo_id = t.id AND tu.user_id = ?)
  OR EXISTS (SELECT 1 FROM trabajo_vehiculos tvp
               JOIN trabajo_vehiculo_responsables tvr ON tvr.trabajo_vehiculo_id = tvp.id
              WHERE tvp.trabajo_id = t.id AND tvr.user_id = ?))`;
const propios = (uid) => [uid, uid, uid, uid];

// ============================================================
// Helpers
// ============================================================

/** Genera identificador único: TRB-2024-0001 */
async function generateIdentificador() {
  const year = anioMesEnEspana().anio;
  const [rows] = await query(
    `SELECT identificador FROM trabajos
     WHERE identificador LIKE ? ORDER BY id DESC LIMIT 1`,
    [`${TRABAJO_ID_PREFIX}-${year}-%`]
  );
  let seq = 1;
  if (rows.length) {
    const last = rows[0].identificador.split('-').pop();
    seq = parseInt(last) + 1;
  }
  return `${TRABAJO_ID_PREFIX}-${year}-${String(seq).padStart(4, '0')}`;
}

/** Texto opcional: recortado, y el vacío se guarda como NULL. */
function textoOpcional(valor) {
  if (valor === undefined) return undefined;
  if (valor === null) return null;
  const t = String(valor).trim();
  return t || null;
}

/**
 * Las horas del evento (v42): lo contratado (el partido de 11:00 a 12:00),
 * dentro del trabajo, que va de la salida de base a la vuelta. Opcionales:
 * las dos o ninguna. Se valida con lo que quedará guardado, así que al
 * editar solo las fechas del trabajo se mira el evento que ya tenía: acortar
 * el trabajo no puede dejarlo fuera.
 *
 * @returns {{evento?: {inicio, fin}, error?: string}} `evento` undefined = no se toca
 */
function leerEvento(body, { fecha_inicio, fecha_fin }, antes = {}) {
  const vienen = body.evento_inicio !== undefined || body.evento_fin !== undefined;
  const ini = (body.evento_inicio !== undefined ? body.evento_inicio : antes.evento_inicio) || null;
  const fin = (body.evento_fin    !== undefined ? body.evento_fin    : antes.evento_fin)    || null;
  if (ini || fin) {
    if (!ini || !fin) return { error: 'El evento necesita la hora de inicio y la de fin' };
    if (instanteUtc(fin) <= instanteUtc(ini)) {
      return { error: 'El fin del evento debe ser posterior a su inicio' };
    }
    if (instanteUtc(ini) < instanteUtc(fecha_inicio) || instanteUtc(fin) > instanteUtc(fecha_fin)) {
      return { error: 'El evento tiene que caer entre el inicio y el fin del trabajo (la salida y la vuelta a base)' };
    }
  }
  return { evento: vienen ? { inicio: ini, fin } : undefined };
}

/** Lista de ids enteros de un campo del body, o undefined si no viene. */
function idsDe(valor) {
  if (valor === undefined || valor === null || valor === '') return undefined;
  const lista = Array.isArray(valor) ? valor : [valor];
  return lista.map(v => Number(v));
}

/**
 * Normaliza `vehiculos` del body. Cada uno necesita al menos un responsable.
 * Acepta `responsable_user_id` suelto (el formulario anterior) además de
 * `responsables: [ids]`.
 *
 * @returns {{vehiculos?: Array<{vehicle_id, responsables, kilometros_inicio}>, error?: string}}
 */
function leerVehiculos(lista) {
  if (lista === undefined) return {};
  if (!Array.isArray(lista)) return { error: 'vehiculos debe ser una lista' };

  const vehiculos = [];
  for (const veh of lista) {
    const vehicleId = Number(veh?.vehicle_id);
    if (!Number.isInteger(vehicleId) || vehicleId < 1) {
      return { error: 'Cada vehículo del trabajo necesita un vehicle_id válido' };
    }
    const responsables = idsDe(veh.responsables) ?? idsDe(veh.responsable_user_id) ?? [];
    if (!responsables.length) {
      return { error: 'Cada vehículo necesita al menos un responsable' };
    }
    if (responsables.some(id => !Number.isInteger(id) || id < 1)) {
      return { error: 'Los responsables deben ser ids de usuario válidos' };
    }
    if (new Set(responsables).size !== responsables.length) {
      return { error: 'La misma persona no puede figurar dos veces como responsable del mismo vehículo' };
    }
    const km = veh.kilometros_inicio;
    vehiculos.push({
      vehicle_id: vehicleId,
      responsables,
      kilometros_inicio: km === undefined || km === null || km === '' ? null : Number(km),
    });
  }
  if (new Set(vehiculos.map(v => v.vehicle_id)).size !== vehiculos.length) {
    return { error: 'El mismo vehículo no puede figurar dos veces en el trabajo' };
  }
  return { vehiculos };
}

/**
 * Ids que no existen o están dados de baja. `yaMiembros` se salta: quien ya
 * iba en el trabajo no bloquea una edición aunque desde entonces lo hayan
 * dado de baja.
 */
async function usuariosNoValidos(ids, yaMiembros = []) {
  const nuevos = [...new Set(ids)].filter(id => !yaMiembros.includes(id));
  if (!nuevos.length) return [];
  const [rows] = await query(
    `SELECT id FROM users
     WHERE id IN (${nuevos.map(() => '?').join(',')})
       AND deleted_at IS NULL AND activo = 1`,
    nuevos
  );
  const ok = new Set(rows.map(r => r.id));
  return nuevos.filter(id => !ok.has(id));
}

/**
 * Reescribe los responsables de un vehículo del trabajo y sincroniza el
 * principal (`trabajo_vehiculos.responsable_user_id`, el primero de la lista),
 * que sigue leyendo el historial del vehículo.
 */
async function guardarResponsables(conn, trabajoVehiculoId, responsables) {
  await conn.execute(
    'DELETE FROM trabajo_vehiculo_responsables WHERE trabajo_vehiculo_id = ?',
    [trabajoVehiculoId]
  );
  await conn.execute(
    `INSERT INTO trabajo_vehiculo_responsables (trabajo_vehiculo_id, user_id, orden)
     VALUES ${responsables.map(() => '(?, ?, ?)').join(', ')}`,
    responsables.flatMap((id, i) => [trabajoVehiculoId, id, i])
  );
  await conn.execute(
    'UPDATE trabajo_vehiculos SET responsable_user_id = ? WHERE id = ?',
    [responsables[0], trabajoVehiculoId]
  );
}

/** Progreso de fotos de inicio y fin de un vehículo, a partir de sus imágenes. */
function progresoDe(fotosVeh) {
  const tanda = (tipos, momento) => {
    const ok = tipos.filter(t => fotosVeh.some(i => i.momento === momento && i.tipo_imagen === t));
    return {
      completado: ok.length,
      total:      tipos.length,
      faltantes:  tipos.filter(t => !ok.includes(t)),
      completo:   ok.length === tipos.length,
    };
  };
  return { inicio: tanda(IMAGEN_TIPOS_INICIO, 'inicio'), fin: tanda(IMAGEN_TIPOS_FIN, 'fin') };
}

/**
 * Las ambulancias de un trabajo del modelo nuevo (v33): sus asignaciones vivas
 * con quién va en cada una y el progreso de sus fotos. Sin las imágenes: se
 * ven en la ficha de cada asignación, que es donde se operan.
 */
async function leerAsignacionesDelTrabajo(id) {
  const [asigs] = await query(
    `SELECT al.id, al.vehicle_id, al.solo_personal, al.user_id, al.estado, al.fecha_inicio, al.fecha_fin,
            al.inicio_real_at, al.llegada_servicio_at, al.fin_servicio_at, al.finalizado_at,
            al.km_inicio, al.km_fin, al.notas, al.horario_propio,
            v.matricula, v.alias AS vehiculo_alias,
            -- Para «Volver a programado» (haEmpezado): ¿hay alguna prueba del servicio?
            (SELECT COUNT(*) FROM vehicle_images vi WHERE vi.asignacion_id = al.id) AS num_evidencias,
            (SELECT COUNT(*) FROM vehicle_incidencias vn WHERE vn.asignacion_id = al.id) AS num_incidencias,
            -- Revisión de material (v50): solo si falta la de inicio (inicio_pendiente)
            al.revision_material_exenta, tt.tipo AS trabajo_tipo,
            (SELECT COUNT(*) FROM asignacion_revisiones_material rm
              WHERE rm.asignacion_id = al.id AND rm.momento = 'inicio') AS revision_inicio
     FROM asignaciones_libres al
     -- LEFT: las de solo personal (v43) no tienen vehículo y tienen que salir
     LEFT JOIN vehicles v ON v.id = al.vehicle_id
     LEFT JOIN trabajos tt ON tt.id = al.trabajo_id
     WHERE al.trabajo_id = ? AND al.deleted_at IS NULL
     ORDER BY al.estado = 'cancelada', al.fecha_inicio, al.id`,
    [id]
  );
  if (!asigs.length) return [];

  const [miembros] = await query(
    `SELECT au.asignacion_id, au.rol, u.id, u.nombre, u.apellidos, u.username
     FROM asignacion_usuarios au
     JOIN asignaciones_libres al ON al.id = au.asignacion_id
     JOIN users u ON u.id = au.user_id
     WHERE al.trabajo_id = ? AND al.deleted_at IS NULL
     ORDER BY au.asignacion_id, au.orden, au.created_at`,
    [id]
  );
  const [fotos] = await query(
    `SELECT vi.asignacion_id, vi.tipo_imagen, vi.momento
     FROM vehicle_images vi
     JOIN asignaciones_libres al ON al.id = vi.asignacion_id
     WHERE al.trabajo_id = ? AND al.deleted_at IS NULL`,
    [id]
  );
  // Las jornadas de cada ambulancia (v39). Son de la ambulancia: a quien no
  // va en ella no le llegan (`ambulanciaAjena` es lista blanca)
  const [filasJornadas] = await query(
    `SELECT j.id, j.asignacion_id, j.inicio, j.fin, j.inicio_real_at, j.fin_real_at, j.cierre_auto
     FROM asignacion_jornadas j
     JOIN asignaciones_libres al ON al.id = j.asignacion_id
     WHERE al.trabajo_id = ? AND al.deleted_at IS NULL
     ORDER BY j.inicio, j.id`,
    [id]
  );
  const persona = ({ asignacion_id, rol, ...p }) => p;
  return asigs.map(({ revision_material_exenta, trabajo_tipo, revision_inicio, ...a }) => ({
    ...a,
    // Solo la ve quien ya ve la ambulancia entera: NO está en `ambulanciaAjena`
    revision_material: (() => {
      const exigida = revisionMaterial.exigeRevision({
        solo_personal: !!Number(a.solo_personal), trabajo: { tipo: trabajo_tipo },
      });
      return {
        exigida,
        inicio_pendiente: exigida && !Number(revision_material_exenta) && !Number(revision_inicio),
      };
    })(),
    horario_propio: !!Number(a.horario_propio),
    solo_personal: !!Number(a.solo_personal),
    responsables: miembros.filter(m => m.asignacion_id === a.id && m.rol === 'responsable').map(persona),
    personal:     miembros.filter(m => m.asignacion_id === a.id && m.rol === 'personal').map(persona),
    // Solo personal (v43): sin fotos, el progreso sale completo y vacío
    progreso_fotos: Number(a.solo_personal)
      ? { inicio: { completado: 0, total: 0, faltantes: [], completo: true },
          fin:    { completado: 0, total: 0, faltantes: [], completo: true } }
      : progresoDe(fotos.filter(f => f.asignacion_id === a.id)),
    jornadas: (filasJornadas || []).filter(j => j.asignacion_id === a.id)
      .map(({ asignacion_id, cierre_auto, ...j }) => ({ ...j, cierre_auto: !!Number(cierre_auto) })),
  }));
}

/** Obtiene el trabajo completo, SIN recortar (el recorte es `vistaParaUsuario`). */
async function getTrabajoCompleto(id) {
  const [trows] = await query(
    `SELECT t.*, u.nombre AS creado_por_nombre, u.apellidos AS creado_por_apellidos,
            co.nombre AS coordinador_nombre, co.apellidos AS coordinador_apellidos,
            (SELECT COUNT(*) FROM asignaciones_libres na WHERE na.trabajo_id = t.id) AS num_asignaciones
     FROM trabajos t
     JOIN users u ON t.created_by = u.id
     LEFT JOIN users co ON co.id = t.coordinador_user_id
     WHERE t.id = ? AND t.deleted_at IS NULL`,
    [id]
  );
  if (!trows.length) return null;

  const { coordinador_nombre, coordinador_apellidos, num_asignaciones, ...t } = trows[0];
  // Todos los coordinadores (v35), con las mismas funciones; `coordinador` es
  // solo el principal, para la PWA sin actualizar que aún lo lee
  t.coordinadores = await coordinadores.coordinadoresDe(id);
  t.coordinador = t.coordinador_user_id
    ? { id: t.coordinador_user_id, nombre: coordinador_nombre, apellidos: coordinador_apellidos }
    : null;
  t.asignaciones = await leerAsignacionesDelTrabajo(id);
  // El horario por días (v39): la plantilla que heredan sus ambulancias
  t.horario = await jornadas.horarioDelTrabajo(id);

  const [vehicles] = await query(
    `SELECT tv.id AS trabajo_vehiculo_id, tv.vehicle_id, tv.responsable_user_id,
            tv.estado, tv.inicio_real_at, tv.finalizado_at, tv.motivo_finalizacion_anticipada,
            tv.kilometros_inicio, tv.kilometros_fin,
            v.matricula, v.alias AS vehiculo_alias, v.kilometros_actuales AS vehiculo_km_actual
     FROM trabajo_vehiculos tv
     JOIN vehicles v ON tv.vehicle_id = v.id
     WHERE tv.trabajo_id = ?
     ORDER BY tv.id`,
    [id]
  );

  const [responsables] = await query(
    `SELECT tvr.trabajo_vehiculo_id, u.id, u.username, u.nombre, u.apellidos
     FROM trabajo_vehiculo_responsables tvr
     JOIN trabajo_vehiculos tv ON tv.id = tvr.trabajo_vehiculo_id
     JOIN users u ON u.id = tvr.user_id
     WHERE tv.trabajo_id = ?
     ORDER BY tvr.trabajo_vehiculo_id, tvr.orden`,
    [id]
  );

  // Equipo: ve la ficha del trabajo, no la evidencia de los vehículos
  const [usuarios] = await query(
    `SELECT tu.user_id, u.username, u.nombre, u.apellidos,
            GROUP_CONCAT(r.nombre SEPARATOR ',') AS roles
     FROM trabajo_usuarios tu
     JOIN users u ON tu.user_id = u.id
     LEFT JOIN user_roles ur ON u.id = ur.user_id
     LEFT JOIN roles r ON ur.role_id = r.id
     WHERE tu.trabajo_id = ?
     GROUP BY tu.user_id`,
    [id]
  );

  const [images] = await query(
    `SELECT vi.id, vi.vehicle_id, vi.tipo_imagen, vi.momento, vi.image_url, vi.created_at,
            v.matricula
     FROM vehicle_images vi
     JOIN vehicles v ON vi.vehicle_id = v.id
     WHERE vi.trabajo_id = ?
     ORDER BY FIELD(vi.momento,'inicio','fin','general'), vi.created_at ASC`,
    [id]
  );

  return {
    ...t,
    // Sin la cuenta (filas de test antiguas), las vivas: solo difiere si las
    // que tuvo están todas borradas
    v25: esV25({
      num_vehiculos_v25: vehicles.length,
      coordinador_user_id: t.coordinador_user_id,
      num_asignaciones: num_asignaciones ?? t.asignaciones.length,
      estado: t.estado,
    }),
    vehiculos: vehicles.map(v => ({
      ...v,
      responsables: responsables
        .filter(r => r.trabajo_vehiculo_id === v.trabajo_vehiculo_id)
        .map(({ trabajo_vehiculo_id, ...r }) => r),
      progreso_fotos: progresoDe(images.filter(i => i.vehicle_id === v.vehicle_id)),
    })),
    usuarios:  usuarios.map(u => ({ ...u, roles: u.roles ? u.roles.split(',') : [] })),
    evidencias: images,
  };
}

/**
 * Por qué NO se puede cerrar el trabajo ahora (o null si se puede). La usan
 * `cerrarTrabajo` (que manda) y `vistaParaUsuario` (`puede_cerrar`, para no
 * ofrecer el botón en vano), así que dicen lo mismo.
 *  - D3: ninguna ambulancia abierta (programada o activa).
 *  - Sin ninguna viva (2026-10-10: un trabajo puede no tener ambulancias, o
 *    quedarse sin ellas), solo una vez empezado: antes, lo que toca si no se
 *    va a hacer es eliminarlo, no cerrarlo como hecho.
 *  - Un trabajo previsto (v41) no ha tenido nada en marcha: se elimina.
 *  - Un trabajo v25 se cierra por su ciclo de siempre: con vehículos, por
 *    ellos; sin vehículos ni coordinador, con /finalize, que pide el motivo de
 *    fin anticipado (por aquí se lo saltaría).
 *
 * @param {{estado, fecha_inicio, v25: boolean}} t
 * @param {string[]} estados  los de sus asignaciones no borradas
 */
function motivoNoSeCierra(t, estados) {
  if (CERRADOS.includes(t.estado)) return 'El trabajo ya está cerrado';
  if (t.estado === TRABAJO_ESTADOS.PREVISTO) {
    return 'El trabajo está previsto y no se ha hecho nada: si no se va a hacer, elimínalo';
  }
  if (t.v25) return 'Este trabajo es del modelo anterior: se cierra como hasta ahora, no con «Cerrar trabajo»';
  const abiertas = estados.filter(e => e === 'programada' || e === 'activa').length;
  if (abiertas) {
    return `No se puede cerrar: ${abiertas === 1 ? 'queda 1 ambulancia' : `quedan ${abiertas} ambulancias`} sin finalizar`;
  }
  const vivas = estados.filter(e => e !== 'cancelada').length;
  if (!vivas && instanteUtc(t.fecha_inicio) > ahora()) {
    return 'Aún no ha empezado y no lleva ninguna ambulancia: si no se va a hacer, elimínalo';
  }
  return null;
}

/**
 * Por qué el trabajo NO puede volver a `programado` ahora (o null si puede).
 * Lo pidió el usuario el 2026-10-16, tras el TRB-2026-0040: se creó con una
 * ambulancia con la hora de inicio ya pasada, el cron la activó al minuto y
 * el trabajo quedó «activo» sin que nadie hubiera empezado nada. Es un botón
 * del TRABAJO (decisión del usuario), pero lo que vuelve son sus ambulancias:
 * el estado del trabajo se deriva de ellas.
 *  - Solo un trabajo `activo` del modelo nuevo.
 *  - Ninguna ambulancia empezada (`haEmpezado`: hora real, fotos,
 *    incidencias) ni terminada: lo hecho no se deshace, y con una en marcha
 *    el trabajo seguiría activo de todos modos.
 *  - Ninguna con la hora de inicio ya pasada: el cron la volvería a activar
 *    en un minuto. El texto dice CUÁL y a qué hora, y qué hacer (pedido
 *    expresamente: que avise de lo que hay que arreglar).
 * La usan `volverAProgramado` (que manda) y la ficha
 * (`volver_a_programado`), así que dicen lo mismo.
 *
 * @param {{estado, v25: boolean}} t
 * @param {object[]} asigs  las de `leerAsignacionesDelTrabajo`
 */
function motivoNoVuelveAProgramado(t, asigs, instante = ahora()) {
  if (CERRADOS.includes(t.estado)) return 'El trabajo ya está cerrado';
  if (t.v25) return 'Este trabajo es del modelo anterior: no se puede volver a programado';
  if (t.estado === TRABAJO_ESTADOS.PROGRAMADO) return 'El trabajo ya está programado';
  const vivas = asigs.filter(a => a.estado !== 'cancelada');
  const empezadas = vivas.filter(a => a.estado === 'finalizada' || asignaciones.haEmpezado(a));
  if (empezadas.length) {
    const una = empezadas.length === 1;
    return `No puede volver a programado: ${empezadas.map(asignaciones.nombreAmbulancia).join(', ')} ` +
      `ya ${una ? 'ha' : 'han'} empezado el servicio (hay hora de inicio, fotos o incidencias)`;
  }
  // Con el mismo margen que el PUT: una hora a punto de llegar la reactivaría el cron
  const limite = asignaciones.limiteVueltaProgramada(instante);
  const horaPasada = vivas.filter(a => instanteUtc(a.fecha_inicio) <= limite);
  if (horaPasada.length) return asignaciones.textoHoraPasada(horaPasada);
  return null;
}

/**
 * El botón «Volver a programado» de la ficha: null si no se ofrece; si se
 * ofrece, `{ motivo }`, con el motivo null si se puede ya. Solo gestión
 * (`manage_trabajos`), y solo en un trabajo activo en el que nadie ha
 * empezado: con alguna ambulancia en marcha (lo normal en un trabajo activo)
 * el botón no tiene sentido y no se enseña, en vez de enseñarlo apagado en
 * todos. Lo que sí se enseña es el caso de la hora ya pasada, que es el que
 * hay que saber arreglar.
 */
function ofrecerVolverAProgramado(t, user) {
  if (!gestiona(user) || t.v25 || t.estado !== TRABAJO_ESTADOS.ACTIVO) return null;
  const vivas = (t.asignaciones || []).filter(a => a.estado !== 'cancelada');
  if (vivas.some(a => a.estado === 'finalizada' || asignaciones.haEmpezado(a))) return null;
  return { motivo: motivoNoVuelveAProgramado(t, t.asignaciones || []) };
}

/**
 * De una ambulancia ajena solo se ve cuál es y quién va en ella (decisión 6
 * del plan del trabajo padre): ni estado, ni fechas, ni km, ni fotos. Es una
 * LISTA BLANCA a propósito (§6.2 del mapa): un campo nuevo de la asignación no
 * se le escapa a nadie por no haberlo quitado aquí.
 */
function ambulanciaAjena(a) {
  return {
    id: a.id, vehicle_id: a.vehicle_id, matricula: a.matricula, vehiculo_alias: a.vehiculo_alias,
    solo_personal: a.solo_personal,
    responsables: a.responsables, personal: a.personal,
    mi_rol: null, detalle: false,
  };
}

/**
 * Lo que este usuario puede ver del trabajo, o null si no puede verlo.
 *
 * Modelo nuevo (asignaciones, v33):
 *  - Gestión (ver todo) y cualquiera de sus coordinadores: todas las
 *    ambulancias, con detalle (D2).
 *  - Quien va en una ambulancia (responsable o equipo): la suya entera; de las
 *    demás, `ambulanciaAjena`. Las canceladas no se le enseñan.
 * Cada ambulancia sale con `mi_rol` ('responsable' | 'equipo' | null) y
 * `detalle`, para que el frontend no tenga que repetir la regla.
 *
 * Modelo v25 (vehículos):
 *  - Responsable: el detalle (km, fotos, progreso) de SUS vehículos; el resto,
 *    recortado como a cualquiera del equipo.
 *  - Equipo: título, descripción, ubicación, fechas y qué vehículos van (alias,
 *    matrícula, estado, responsables), sin evidencia ni kilómetros.
 * Cada vehículo sale con `soy_responsable` y `detalle`.
 */
function vistaParaUsuario(t, user) {
  const todo     = veTodo(user);
  // Cualquiera de ellos (v35), no solo el principal de `coordinador_user_id`
  const coordina = (t.coordinadores || []).some(c => c.id === user.id);
  const enEquipo = t.usuarios.some(u => u.user_id === user.id);

  const rolEn = (a) => (a.responsables.some(r => r.id === user.id) ? 'responsable'
    : a.personal.some(p => p.id === user.id) ? 'equipo' : null);
  const asignacionesVista = (t.asignaciones || [])
    .map(a => ({ ...a, mi_rol: a.estado === 'cancelada' ? null : rolEn(a) }))
    .filter(a => todo || coordina || a.estado !== 'cancelada')
    .map(a => ((todo || coordina || a.mi_rol) ? { ...a, detalle: true } : ambulanciaAjena(a)));
  const rolNuevo = asignacionesVista.some(a => a.mi_rol === 'responsable') ? 'responsable'
    : asignacionesVista.some(a => a.mi_rol === 'equipo') ? 'equipo' : null;

  const vehiculos = t.vehiculos.map(v => {
    const soy = v.responsables.some(r => r.id === user.id)
      // Red de seguridad: una fila sin responsables (no debería existir tras v25)
      || (!v.responsables.length && v.responsable_user_id === user.id);
    if (todo || soy) return { ...v, soy_responsable: soy, detalle: true };
    const {
      kilometros_inicio, kilometros_fin, vehiculo_km_actual,
      progreso_fotos, motivo_finalizacion_anticipada, ...ligero
    } = v;
    return { ...ligero, soy_responsable: false, detalle: false };
  });

  const soyResponsable = vehiculos.some(v => v.soy_responsable);
  if (!todo && !coordina && !enEquipo && !soyResponsable && !rolNuevo) return null;

  const conDetalle = new Set(vehiculos.filter(v => v.detalle).map(v => v.vehicle_id));
  const v25 = t.v25 ?? esV25({
    num_vehiculos_v25: (t.vehiculos || []).length,
    coordinador_user_id: t.coordinador_user_id,
    num_asignaciones: (t.asignaciones || []).length,
    estado: t.estado,
  });
  return {
    ...t,
    v25,
    vehiculos,
    asignaciones: asignacionesVista,
    evidencias: t.evidencias.filter(e => conDetalle.has(e.vehicle_id)),
    mi_rol: todo ? 'gestion'
      : coordina ? 'coordinador'
      : (soyResponsable || rolNuevo === 'responsable') ? 'responsable' : 'equipo',
    // D3: lo cierra cualquier coordinador o gestión, con la misma regla que
    // cerrarTrabajo (motivoNoSeCierra), que es quien manda.
    puede_cerrar: (coordina || gestiona(user)) && !motivoNoSeCierra(
      { ...t, v25 }, (t.asignaciones || []).map(a => a.estado)),
    volver_a_programado: ofrecerVolverAProgramado({ ...t, v25 }, user),
  };
}

/**
 * Carga la fila trabajo↔vehículo sobre la que se va a actuar y dice si este
 * usuario puede operar en ella (gestión o responsable de ESE vehículo).
 */
async function cargarVehiculoDelTrabajo(trabajoId, vehicleId, user) {
  const [rows] = await query(
    `SELECT tv.id, tv.trabajo_id, tv.vehicle_id, tv.estado, tv.inicio_real_at,
            tv.kilometros_inicio,
            t.nombre, t.fecha_inicio, t.fecha_fin,
            v.matricula, v.alias AS vehiculo_alias, v.kilometros_actuales AS vehiculo_km_actual
     FROM trabajo_vehiculos tv
     JOIN trabajos t ON t.id = tv.trabajo_id
     JOIN vehicles v ON v.id = tv.vehicle_id
     WHERE tv.trabajo_id = ? AND tv.vehicle_id = ? AND t.deleted_at IS NULL`,
    [trabajoId, vehicleId]
  );
  if (!rows.length) return { fila: null, puede: false };
  if (gestiona(user)) return { fila: rows[0], puede: true };

  const [resp] = await query(
    'SELECT 1 AS ok FROM trabajo_vehiculo_responsables WHERE trabajo_vehiculo_id = ? AND user_id = ?',
    [rows[0].id, user.id]
  );
  return { fila: rows[0], puede: resp.length > 0 };
}

/**
 * «Sin cerrar» (2026-10-25, petición del usuario): un trabajo abierto
 * (programado, activo o pendiente de cierre) cuando ya ha pasado
 * TRABAJO_SIN_CERRAR_MINUTOS de su última vuelta a base prevista. Esa vuelta
 * es la del trabajo o, si una ambulancia acaba más tarde (se puede, con
 * aviso), la de esa ambulancia: si no, se marcaría un trabajo que sigue en
 * curso según lo previsto. Un previsto no entra: ya sale en rojo y no se
 * cierra, se elimina.
 *
 * El `?` es el instante límite (ahora menos el margen), calculado en Node:
 * nunca NOW() en SQL (contrato de fechas, §8 del mapa).
 */
const SQL_FIN_PREVISTO_TRABAJO = `GREATEST(t.fecha_fin, COALESCE(
  (SELECT MAX(af.fecha_fin) FROM asignaciones_libres af
    WHERE af.trabajo_id = t.id AND af.deleted_at IS NULL AND af.estado <> 'cancelada'),
  t.fecha_fin))`;
const SQL_SIN_CERRAR = `(t.estado IN ('programado','activo','pendiente_cierre')
  AND ${SQL_FIN_PREVISTO_TRABAJO} < ?)`;
const limiteSinCerrar = (instante = ahora()) =>
  new Date(instante.getTime() - TRABAJO_SIN_CERRAR_MINUTOS * 60 * 1000);

/**
 * Orden del listado de trabajos (2026-10-10, petición del usuario: «ordenados
 * por fecha»). Hasta entonces era `fecha_inicio DESC` a secas: el más lejano en
 * el futuro arriba, y los de hoy enterrados bajo los de dentro de semanas.
 * Mismo criterio que `ORDEN_LISTADO` de asignaciones:
 *
 * 1. Los cerrados (finalizado/finalizado_anticipado) al final.
 * 1b. Los «Sin cerrar» (`SQL_SIN_CERRAR`, 2026-10-25) encabezan los abiertos:
 *    son los que la oficina tiene que resolver. Lleva un `?` (el límite).
 * 2. Los `activo` encabezan los abiertos: un trabajo pasa a activo en cuanto
 *    arranca una de sus ambulancias, y eso puede ser antes de su
 *    `fecha_inicio` (activarAsignacion no mira el reloj).
 * 3. El resto de abiertos (programado, pendiente_cierre) por `fecha_inicio`
 *    ASC: el más próximo arriba.
 * 4. Entre los cerrados, el que se cerró más tarde primero. `cerrado_at` solo
 *    lo tiene el modelo nuevo; un v25 cae en su `fecha_fin`.
 *
 * Va en SQL y no en el navegador porque el listado pagina: ordenar solo la
 * página recibida daría un orden distinto en cada una. `t.id` cierra el orden
 * para que la paginación no repita ni pierda filas con la misma fecha.
 */
const ORDEN_LISTADO_TRABAJOS = `
  CASE WHEN t.estado IN ('finalizado','finalizado_anticipado') THEN 1 ELSE 0 END ASC,
  CASE WHEN ${SQL_SIN_CERRAR} THEN 0 ELSE 1 END ASC,
  CASE WHEN t.estado = 'activo' THEN 0 ELSE 1 END ASC,
  CASE WHEN t.estado IN ('finalizado','finalizado_anticipado') THEN NULL ELSE t.fecha_inicio END ASC,
  COALESCE(t.cerrado_at, t.fecha_fin) DESC,
  t.id ASC`;

// ============================================================
// GET /trabajos
// ============================================================
async function listTrabajos(req, res, next) {
  try {
    const page   = Math.max(1, parseInt(req.query.page)  || PAGINATION.DEFAULT_PAGE);
    const limit  = Math.max(1, Math.min(parseInt(req.query.limit) || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT));
    const offset = (page - 1) * limit;

    const { estado, tipo, fecha_desde, fecha_hasta, search } = req.query;

    let where  = 'WHERE t.deleted_at IS NULL';
    const params = [];

    if (!veTodo(req.user)) {
      where += ` AND ${FILTRO_PROPIOS}`;
      params.push(...propios(req.user.id));
    }

    if (estado) { where += ' AND t.estado = ?';       params.push(estado); }
    if (tipo)   { where += ' AND t.tipo = ?';         params.push(tipo); }
    if (fecha_desde) { where += ' AND t.fecha_inicio >= ?'; params.push(fecha_desde); }
    if (fecha_hasta) { where += ' AND t.fecha_fin <= ?';    params.push(fecha_hasta + ' 23:59:59'); }
    if (search) {
      where += ' AND (t.nombre LIKE ? OR t.identificador LIKE ? OR t.ubicacion LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    // Ambulancias «A revisar» por el fin del evento (pegado al cierre o sin
    // pulsar), con la regla de asignaciones.controller: solo administradores,
    // gestores y superadmin, y sin contar aquellas en las que va quien
    // pregunta ni las de los trabajos que coordina (salen a 0). Lo pidió el
    // usuario el 2026-10-11: la oficina lo tiene que ver en el listado, sin
    // entrar en el trabajo. `?revisar=fin_evento` deja solo los que tienen.
    const revision = asignaciones.esDeRevision(req.user);
    const A_REVISAR = `(SELECT COUNT(*) FROM asignaciones_libres al
                         WHERE al.trabajo_id = t.id AND al.deleted_at IS NULL
                           AND (${asignaciones.SQL_REVISAR_FIN_EVENTO}) IS NOT NULL)`;
    const paramsRevisar = revision ? asignaciones.paramsRevisarFinEvento(req.user.id) : [];
    if (revision && req.query.revisar === 'fin_evento') {
      where += ` AND ${A_REVISAR} > 0`;
      params.push(...paramsRevisar);
    }

    // «Sin cerrar» (SQL_SIN_CERRAR): lo ve todo el que ve el listado, porque
    // sale del estado y las fechas que ya ve; quien lo coordina es justo
    // quien tiene que cerrarlo. `?sin_cerrar=1` deja solo esos.
    const limite = limiteSinCerrar();
    if (req.query.sin_cerrar === '1') {
      where += ` AND ${SQL_SIN_CERRAR}`;
      params.push(limite);
    }

    const [countRows] = await query(
      `SELECT COUNT(*) AS total FROM trabajos t ${where}`, params
    );
    const total = countRows[0].total;

    const [rows] = await query(
      `SELECT t.id, t.identificador, t.nombre, t.tipo, t.estado, t.ubicacion,
              t.fecha_inicio, t.fecha_fin, t.evento_inicio, t.evento_fin, t.created_at, t.coordinador_user_id,
              u.nombre AS creado_por_nombre, u.apellidos AS creado_por_apellidos,
              ${NOMBRES_COORDINADORES} AS coordinadores_nombres,
              (SELECT COUNT(*) FROM trabajo_coordinadores cc WHERE cc.trabajo_id = t.id) AS num_coordinadores,
              -- El principal suelto: lo lee la PWA sin actualizar
              CONCAT(co.nombre, ' ', co.apellidos) AS coordinador_nombre,
              -- Ambulancias: las asignaciones vivas (v33) o los vehículos (v25)
              (SELECT COUNT(*) FROM asignaciones_libres a
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada')
              + (SELECT COUNT(*) FROM trabajo_vehiculos tv WHERE tv.trabajo_id = t.id) AS num_vehiculos,
              -- Sus nombres, para la tarjeta del listado (2026-10-17). Van
              -- con «|» porque un alias puede llevar coma; puede repetirse
              -- una ambulancia (dos turnos) y la PWA lo junta
              CONCAT_WS('|',
                (SELECT GROUP_CONCAT(COALESCE(v.alias, v.matricula, 'Solo personal') ORDER BY a.fecha_inicio, a.id SEPARATOR '|')
                   FROM asignaciones_libres a LEFT JOIN vehicles v ON v.id = a.vehicle_id
                  WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada'),
                (SELECT GROUP_CONCAT(COALESCE(v.alias, v.matricula) ORDER BY tv.id SEPARATOR '|')
                   FROM trabajo_vehiculos tv JOIN vehicles v ON v.id = tv.vehicle_id
                  WHERE tv.trabajo_id = t.id)) AS vehiculos_nombres,
              -- Personas distintas: el equipo del trabajo y, además, quien
              -- vaya en una ambulancia sin estar en él
              (SELECT COUNT(*) FROM trabajo_usuarios tu WHERE tu.trabajo_id = t.id)
              + (SELECT COUNT(DISTINCT au.user_id) FROM asignacion_usuarios au
                   JOIN asignaciones_libres a ON a.id = au.asignacion_id
                  WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada'
                    AND NOT EXISTS (SELECT 1 FROM trabajo_usuarios tu2
                                     WHERE tu2.trabajo_id = t.id AND tu2.user_id = au.user_id)) AS num_usuarios,
              ${revision ? A_REVISAR : 'NULL'} AS asignaciones_a_revisar,
              -- Ambulancias con material que faltaba en alguna revisión (v50).
              -- Sin parámetros: no descoloca los del SELECT.
              ${revision ? `(SELECT COUNT(*) FROM asignaciones_libres fm
                              JOIN asignacion_revisiones_material rm ON rm.asignacion_id = fm.id
                             WHERE fm.trabajo_id = t.id AND fm.deleted_at IS NULL AND rm.faltan > 0
                               AND rm.repuesto_at IS NULL)` : 'NULL'} AS asignaciones_falta_material,
              -- «Sin cerrar»: desde cuándo debería estar terminado, o NULL
              CASE WHEN ${SQL_SIN_CERRAR} THEN ${SQL_FIN_PREVISTO_TRABAJO} END AS sin_cerrar_desde,
              -- Lo que lo tiene abierto: ambulancias sin finalizar (0 = solo
              -- falta que el coordinador lo cierre)
              (SELECT COUNT(*) FROM asignaciones_libres a
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado IN ('programada','activa'))
              + (SELECT COUNT(*) FROM trabajo_vehiculos tv
                  WHERE tv.trabajo_id = t.id AND tv.estado IN ('programado','activo')) AS ambulancias_abiertas
       FROM trabajos t
       JOIN users u ON t.created_by = u.id
       LEFT JOIN users co ON co.id = t.coordinador_user_id
       ${where}
       ORDER BY ${ORDEN_LISTADO_TRABAJOS}
       LIMIT ? OFFSET ?`,
      // Los ? del SELECT (el recuento y «sin cerrar») van antes que los del
      // WHERE, y el del ORDER BY después
      [...paramsRevisar, limite, ...params, limite, limit, offset]
    );

    return paginated(res, { data: rows, total, page, limit });
  } catch (err) {
    next(err);
  }
}

/**
 * El mes pedido (`year`, `month`; por defecto el actual en España) como
 * instantes [desde, hasta). Son medianoches ESPAÑOLAS convertidas al UTC que
 * se guarda en fecha_inicio/fecha_fin; si no, el día 1 empezaría a las 02:00.
 */
function limitesDelMes({ year, month }) {
  const hoy = anioMesEnEspana();
  const y = parseInt(year)  || hoy.anio;
  const m = parseInt(month) || hoy.mes;
  const desde = instanteEnEspana(y, m, 1);
  // Primer día del mes siguiente
  const hasta = m === 12 ? instanteEnEspana(y + 1, 1, 1) : instanteEnEspana(y, m + 1, 1);
  return { desde, hasta };
}

// ============================================================
// GET /trabajos/calendario  (para vista agenda)
// ============================================================
async function listTrabajosCalendario(req, res, next) {
  try {
    const { desde, hasta } = limitesDelMes(req.query);

    let sql    = `SELECT t.id, t.identificador, t.nombre, t.tipo, t.estado, t.ubicacion,
                         t.fecha_inicio, t.fecha_fin
                  FROM trabajos t
                  WHERE t.deleted_at IS NULL
                    AND t.fecha_inicio < ? AND t.fecha_fin >= ?`;
    const params = [hasta, desde];

    if (!veTodo(req.user)) {
      sql += ` AND ${FILTRO_PROPIOS}`;
      params.push(...propios(req.user.id));
    }

    sql += ' ORDER BY t.fecha_inicio ASC';

    const [rows] = await query(sql, params);
    return success(res, rows);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /trabajos/mi-calendario  («Mis trabajos» en forma de calendario)
// Lo SUYO del mes, también para gestión (el de todos es /calendario), y
// también lo ya cerrado: el calendario sirve para mirar atrás, no solo lo
// pendiente como «Mis trabajos». Una entrada por ambulancia en la que va, con
// las fechas de ESA ambulancia, que pueden no ser las del trabajo; y una por
// trabajo en el que está sin ir en ninguna (lo coordina, está en su equipo o
// lleva un vehículo del modelo v25), con las del trabajo. Las asignaciones
// sueltas (sin trabajo) no entran: son el modelo antiguo y siguen en «Mis
// asignaciones».
// ============================================================
async function miCalendario(req, res, next) {
  try {
    const { desde, hasta } = limitesDelMes(req.query);
    const uid = req.user.id;

    // `fecha_fin > desde`, no `>=`: lo que acaba justo a la medianoche del día
    // 1 es del mes anterior (la pantalla lo pinta igual, `diasDeEntrada`)
    const [ambulancias] = await query(
      `SELECT t.id AS trabajo_id, t.identificador, t.nombre, t.ubicacion, t.ubicacion_url, t.estado AS trabajo_estado,
              a.id AS asignacion_id, a.estado AS asignacion_estado, a.fecha_inicio, a.fecha_fin,
              COALESCE(v.alias, v.matricula, 'Solo personal') AS vehiculo, a.solo_personal, au.rol
       FROM asignaciones_libres a
       JOIN asignacion_usuarios au ON au.asignacion_id = a.id AND au.user_id = ?
       JOIN trabajos t ON t.id = a.trabajo_id AND t.deleted_at IS NULL
       LEFT JOIN vehicles v ON v.id = a.vehicle_id   -- solo personal (v43)
       WHERE a.deleted_at IS NULL AND a.estado <> 'cancelada'
         AND a.fecha_inicio < ? AND a.fecha_fin > ?`,
      [uid, hasta, desde]
    );

    // El NOT EXISTS es la misma condición que la consulta de arriba sin las
    // fechas: si su ambulancia cae en otro mes, este mes no trabaja en él
    // aunque el trabajo sí lo pise.
    const [sinAmbulancia] = await query(
      `SELECT t.id AS trabajo_id, t.identificador, t.nombre, t.ubicacion, t.ubicacion_url, t.estado AS trabajo_estado,
              t.fecha_inicio, t.fecha_fin,
              ${ES_COORDINADOR} AS soy_coordinador,
              EXISTS (SELECT 1 FROM trabajo_usuarios te
                       WHERE te.trabajo_id = t.id AND te.user_id = ?) AS en_equipo
       FROM trabajos t
       WHERE t.deleted_at IS NULL
         AND t.fecha_inicio < ? AND t.fecha_fin > ?
         AND ${FILTRO_PROPIOS}
         AND NOT EXISTS (SELECT 1 FROM asignaciones_libres am
                           JOIN asignacion_usuarios aum ON aum.asignacion_id = am.id
                          WHERE am.trabajo_id = t.id AND am.deleted_at IS NULL
                            AND am.estado <> 'cancelada' AND aum.user_id = ?)`,
      [uid, uid, hasta, desde, ...propios(uid), uid]
    );

    const entradas = [
      ...ambulancias.map(({ rol, ...a }) => ({
        ...a,
        mi_papel: rol === 'responsable' ? 'responsable' : 'equipo',
      })),
      ...sinAmbulancia.map(({ soy_coordinador, en_equipo, ...t }) => ({
        ...t,
        asignacion_id: null, asignacion_estado: null, vehiculo: null,
        mi_papel: soy_coordinador ? 'coordinador' : en_equipo ? 'equipo_trabajo' : 'v25',
      })),
    ].sort((x, y) => new Date(x.fecha_inicio) - new Date(y.fecha_inicio)
                  || x.trabajo_id - y.trabajo_id);

    return success(res, entradas);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /trabajos/:id
// ============================================================
async function getTrabajo(req, res, next) {
  try {
    const t = await getTrabajoCompleto(parseInt(req.params.id));
    if (!t) return notFound(res, 'Trabajo');

    const vista = vistaParaUsuario(t, req.user);
    if (!vista) return forbidden(res, 'No tienes acceso a este trabajo');

    return success(res, vista);
  } catch (err) {
    next(err);
  }
}

/** Inserta un vehículo en el trabajo con sus responsables. */
async function insertarVehiculo(conn, trabajoId, veh) {
  const [ins] = await conn.execute(
    `INSERT INTO trabajo_vehiculos (trabajo_id, vehicle_id, responsable_user_id, kilometros_inicio)
     VALUES (?, ?, ?, ?)`,
    [trabajoId, veh.vehicle_id, veh.responsables[0], veh.kilometros_inicio]
  );
  await guardarResponsables(conn, ins.insertId, veh.responsables);
  if (veh.kilometros_inicio) {
    await conn.execute(
      `UPDATE vehicles SET kilometros_actuales = ?, ${SQL_FIJAR_PROXIMO_MANTENIMIENTO}
        WHERE id = ? AND kilometros_actuales < ?`,
      [veh.kilometros_inicio, veh.vehicle_id, veh.kilometros_inicio]
    );
  }
}

/**
 * Normaliza las ambulancias del alta. Cada una es una asignación: vehículo,
 * responsables (1..N), equipo (`personal`, 0..N; en pantalla «Equipo», D8) y,
 * opcionales, sus fechas (por defecto las del trabajo), km de inicio y notas.
 * Pueden ser ninguna. D5: sin repetir ambulancia.
 *
 * @returns {{ambulancias?: object[], error?: string}}
 */
function leerAmbulancias(lista, trabajo) {
  // Desde el 2026-10-10 un trabajo puede nacer sin ambulancias: se le añaden
  // después desde su ficha.
  if (lista === undefined || lista === null) return { ambulancias: [] };
  if (!Array.isArray(lista)) return { error: 'asignaciones debe ser una lista' };
  const ambulancias = [];
  for (const amb of lista) {
    // Solo personal (v43): un grupo sin ambulancia, sin vehículo ni km
    const soloPersonal = amb?.solo_personal === true;
    const vehicleId = soloPersonal ? null : Number(amb?.vehicle_id);
    if (soloPersonal && (amb.vehicle_id != null || amb.km_inicio != null)) {
      return { error: 'Una asignación de solo personal no lleva ambulancia ni km' };
    }
    if (!soloPersonal && (!Number.isInteger(vehicleId) || vehicleId < 1)) {
      return { error: 'Cada ambulancia necesita un vehicle_id válido' };
    }
    const miembros = asignaciones.leerMiembros(amb);
    if (miembros.error) return { error: miembros.error };
    if (!miembros.responsables) return { error: 'Cada ambulancia necesita al menos un responsable' };
    const fecha_inicio = amb.fecha_inicio || trabajo.fecha_inicio;
    const fecha_fin    = amb.fecha_fin    || trabajo.fecha_fin;
    if (instanteUtc(fecha_fin) <= instanteUtc(fecha_inicio)) {
      return { error: 'La hora de fin de cada ambulancia debe ser posterior a la de inicio' };
    }
    // Sin `horario`, la ambulancia sigue el del trabajo; con él (aunque sea
    // vacío), tiene el suyo propio (v39)
    const propio = jornadas.leerHorario(amb.horario, { fecha_inicio, fecha_fin });
    if (propio.error) return { error: propio.error };
    ambulancias.push({
      vehicle_id: vehicleId,
      solo_personal: soloPersonal,
      responsables: miembros.responsables,
      personal: miembros.personal || [],
      fecha_inicio, fecha_fin,
      km_inicio: soloPersonal ? null : (amb.km_inicio ?? null),
      notas: textoOpcional(amb.notas) ?? null,
      horario: propio.horario,
      horario_propio: propio.horario !== undefined,
    });
  }
  // D5 es de ambulancias: varios grupos de solo personal sí pueden ir
  const conVehiculo = ambulancias.filter(a => !a.solo_personal).map(a => a.vehicle_id);
  if (new Set(conVehiculo).size !== conVehiculo.length) {
    return { error: 'La misma ambulancia no puede ir dos veces en el trabajo' };
  }
  return { ambulancias };
}

// ============================================================
// POST /trabajos  (admin o gestor)
// El trabajo, sus coordinadores (1..N, v35), su equipo (la gente asignada al trabajo,
// `usuarios` → trabajo_usuarios) y las ambulancias que ya se sepan, en una
// sola transacción. Puede nacer sin ambulancias (2026-10-10; deshace la D6):
// se añaden después desde su ficha con POST /asignaciones y trabajo_id, y su
// responsable puede ser del equipo del trabajo o no.
// ============================================================
async function createTrabajo(req, res, next) {
  try {
    const { nombre, tipo, fecha_inicio, fecha_fin } = req.body;

    if (instanteUtc(fecha_fin) <= instanteUtc(fecha_inicio)) {
      return error(res, 'fecha_fin debe ser posterior a fecha_inicio', 400);
    }
    // El formulario anterior (modelo v25) manda `vehiculos`. Ese modelo ya no
    // se crea; quien lo vea tiene la app sin actualizar.
    if (req.body.vehiculos !== undefined) {
      return error(res, 'Esta versión de la app ya no puede crear trabajos: recárgala para actualizarla', 400);
    }

    // 1..N coordinadores, todos con las mismas funciones (v35); el primero es
    // el principal. La PWA sin actualizar manda uno suelto y vale igual.
    const { coordinadores: coordLeidos, error: errCoord } = coordinadores.leerCoordinadores(req.body);
    if (errCoord) return error(res, errCoord, 400);
    // Previsto (v41): entra a semanas vista y aún no se sabe quién lo
    // coordina ni qué ambulancias van. Pasa a programado solo cuando tiene
    // las dos cosas (estadoTrabajo.service, `previstoCompleto`).
    const previsto = req.body.previsto === true;
    if (!coordLeidos && !previsto) return error(res, 'Falta el coordinador del trabajo', 400);
    const coordIds = coordLeidos || [];
    const { ambulancias, error: errAmb } = leerAmbulancias(req.body.asignaciones, { fecha_inicio, fecha_fin });
    if (errAmb) return error(res, errAmb, 400);
    // El horario por días (v39), opcional: lo heredan las ambulancias sin uno propio
    const { horario, error: errHor } = jornadas.leerHorario(req.body.horario, { fecha_inicio, fecha_fin });
    if (errHor) return error(res, errHor, 400);
    const { evento, error: errEvento } = leerEvento(req.body, { fecha_inicio, fecha_fin });
    if (errEvento) return error(res, errEvento, 400);

    // El equipo del trabajo: la gente asignada, vaya o no en una ambulancia
    const equipo = [...new Set(idsDe(req.body.usuarios) || [])];
    if (equipo.some(id => !Number.isInteger(id) || id < 1)) {
      return error(res, 'El equipo debe ser una lista de ids de usuario válidos', 400);
    }

    const vehiculoIds = ambulancias.filter(a => !a.solo_personal).map(a => a.vehicle_id);
    if (vehiculoIds.length) {
      const [vehs] = await query(
        `SELECT id FROM vehicles WHERE id IN (${vehiculoIds.map(() => '?').join(',')}) AND deleted_at IS NULL`,
        vehiculoIds
      );
      if (vehs.length !== vehiculoIds.length) return notFound(res, 'Vehículo');
    }

    const personas = [...coordIds, ...equipo, ...ambulancias.flatMap(a => [...a.responsables, ...a.personal])];
    const malos = await asignaciones.usuariosNoValidos([...new Set(personas)]);
    if (malos.length) {
      return error(res, `Usuarios inexistentes o dados de baja: ${malos.join(', ')}`, 400);
    }

    const identificador = await generateIdentificador();

    const { trabajoId, asignacionIds } = await transaction(async (conn) => {
      const [result] = await conn.execute(
        `INSERT INTO trabajos (identificador, nombre, descripcion, ubicacion, ubicacion_url, tipo,
                               fecha_inicio, fecha_fin, evento_inicio, evento_fin,
                               coordinador_user_id, created_by, estado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [identificador, nombre, textoOpcional(req.body.descripcion) ?? null,
         textoOpcional(req.body.ubicacion) ?? null, textoOpcional(req.body.ubicacion_url) ?? null,
         tipo, fecha_inicio, fecha_fin, evento?.inicio ?? null, evento?.fin ?? null,
         coordIds[0] ?? null, req.user.id,
         previsto ? TRABAJO_ESTADOS.PREVISTO : TRABAJO_ESTADOS.PROGRAMADO]
      );
      const nuevoId = result.insertId;
      if (coordIds.length) await coordinadores.guardarCoordinadores(conn, nuevoId, coordIds);
      for (const userId of equipo) {
        await conn.execute(
          'INSERT IGNORE INTO trabajo_usuarios (trabajo_id, user_id) VALUES (?, ?)', [nuevoId, userId]);
      }
      if (horario?.length) await jornadas.guardarHorarioTrabajo(conn, nuevoId, horario);
      const ids = [];
      for (const amb of ambulancias) {
        const asigId = await asignaciones.insertarAsignacion(conn, { ...amb, trabajo_id: nuevoId }, req.user.id);
        const suyas = amb.horario_propio ? amb.horario
          : jornadas.tramosDentro(horario, amb.fecha_inicio, amb.fecha_fin);
        if (suyas?.length) await jornadas.aplicarJornadas(conn, asigId, suyas);
        ids.push(asigId);
      }
      await sincronizarEstadoTrabajo(conn, nuevoId);
      return { trabajoId: nuevoId, asignacionIds: ids };
    });

    // A partir de aquí el trabajo YA está creado: un fallo no puede convertirse
    // en un 500, o quien da de alta lo reintentaría y lo duplicaría.
    let t = null;
    const avisosAlta = [];
    try {
    // Por ambulancia, lo mismo que devuelve el alta de una asignación suelta:
    // solapes de personas, ambulancia ocupada y fechas fuera del trabajo. Son
    // avisos para quien asigna, no bloqueos. Y el «nuevo servicio» a cada uno.
    for (const [i, asignacionId] of asignacionIds.entries()) {
      const amb   = ambulancias[i];
      const gente = [...amb.responsables, ...amb.personal];
      const asig  = await asignaciones.getAsignacionCompleta(asignacionId);
      if (asig) avisos.avisarAsignacionNueva(asig, gente, { asignadoPor: req.user.id });
      avisosAlta.push({
        asignacion_id: asignacionId,
        vehicle_id: amb.vehicle_id,
        solo_personal: amb.solo_personal,
        solapes: await asignaciones.buscarSolapes(gente, amb.fecha_inicio, amb.fecha_fin, asignacionId),
        // buscarVehiculoOcupado con vehicle_id null devuelve [] sin consultar
        vehiculo_ocupado: await asignaciones.buscarVehiculoOcupado(
          amb.vehicle_id, amb.fecha_inicio, amb.fecha_fin, asignacionId),
        fuera_del_trabajo: asignaciones.fueraDelTrabajo({ fecha_inicio, fecha_fin }, amb.fecha_inicio, amb.fecha_fin),
      });
    }

    t = await getTrabajoCompleto(trabajoId);
    // A cada coordinador, el suyo (puede ser cualquier usuario activo, también
    // un técnico, y si no se le avisa no se entera hasta el «listo para cerrar»).
    avisos.avisarCoordinadorTrabajo(t, coordIds, { asignadoPor: req.user.id });
    // Al equipo del trabajo, «nuevo trabajo»; quien va en una ambulancia ya
    // ha recibido el «nuevo servicio» de arriba, y los coordinadores, el suyo.
    const enAmbulancias = new Set(ambulancias.flatMap(a => [...a.responsables, ...a.personal]));
    avisos.avisarEquipoTrabajo(t, equipo.filter(id => !enAmbulancias.has(id) && !coordIds.includes(id)),
      { asignadoPor: req.user.id });
    } catch (err) {
      logger.error(`Trabajo ${trabajoId} creado, pero falló lo de después (avisos/lectura): ${err.message}`);
    }
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_trabajo',
      entityType: 'trabajo', entityId: trabajoId,
      details:  { identificador: t?.identificador, nombre, tipo,
                  coordinadores: coordIds, ambulancias: ambulancias.length,
                  ...(previsto && { previsto: true }),
                  ...(evento?.inicio && { evento: { inicio: evento.inicio, fin: evento.fin } }),
                  equipo: equipo.length,
                  ...(horario?.length && { horario: jornadas.resumenHorario(horario) }) },
      ip: req.ip,
    });
    return created(res, t ? { ...vistaParaUsuario(t, req.user), avisos_alta: avisosAlta } : { id: trabajoId },
      'Trabajo creado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// PUT /trabajos/:id  (admin o gestor)
// ============================================================
async function updateTrabajo(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const [existing] = await query(
      `SELECT id, estado, fecha_inicio, fecha_fin, evento_inicio, evento_fin, coordinador_user_id,
              (SELECT COUNT(*) FROM asignaciones_libres a
                WHERE a.trabajo_id = trabajos.id AND a.deleted_at IS NULL) AS num_asignaciones
       FROM trabajos WHERE id = ? AND deleted_at IS NULL`, [id]
    );
    if (!existing.length) return notFound(res, 'Trabajo');

    const actual = existing[0];
    if (CERRADOS.includes(actual.estado)) {
      return error(res, 'No se puede modificar un trabajo finalizado', 400);
    }
    // Del modelo nuevo (con coordinador, o con asignaciones), las ambulancias
    // y quién va en ellas se cambian en cada asignación: `vehiculos` es del
    // v25. `usuarios` sí vale: es el equipo del trabajo (2026-10-10).
    const modeloNuevo = Number(actual.num_asignaciones) > 0 || !!actual.coordinador_user_id
      || actual.estado === TRABAJO_ESTADOS.PREVISTO;
    if (modeloNuevo && req.body.vehiculos !== undefined) {
      return error(res, 'Las ambulancias de este trabajo y quién va en ellas se cambian en cada una de ellas', 400);
    }
    // Coordinadores (v35): la lista entera, o el formato viejo
    // (`coordinador_user_id` suelto), que solo cambia el principal. Esta
    // lectura es para validar; la que manda se repite dentro de la
    // transacción, con el trabajo bloqueado (ver más abajo).
    const pedidoCoord = coordinadores.leerCoordinadores(req.body);
    if (pedidoCoord.error) return error(res, pedidoCoord.error, 400);
    const listaPedida = (antes) => pedidoCoord.coordinadores && (pedidoCoord.soloPrincipal
      ? coordinadores.cambiarPrincipal(antes, pedidoCoord.coordinadores[0])
      : pedidoCoord.coordinadores);
    const coordActuales = await coordinadores.idsCoordinadores(id);
    const coordNuevos = listaPedida(coordActuales);
    // Lo que de verdad había y lo que se ha guardado (null si no cambia)
    let coordAntes = coordActuales;
    let coordGuardados = null;

    const { nombre, tipo, fecha_inicio, fecha_fin, usuarios } = req.body;
    const descripcion = textoOpcional(req.body.descripcion);
    const ubicacion   = textoOpcional(req.body.ubicacion);
    const ubicacionUrl = textoOpcional(req.body.ubicacion_url);

    const inicio = fecha_inicio !== undefined ? fecha_inicio : actual.fecha_inicio;
    const fin    = fecha_fin    !== undefined ? fecha_fin    : actual.fecha_fin;
    // Aquí se mezcla el texto del body (UTC sin zona) con el Date leído de BD
    // si solo se cambia una fecha: instanteUtc los pone en la misma escala.
    if (instanteUtc(fin) <= instanteUtc(inicio)) {
      return error(res, 'fecha_fin debe ser posterior a fecha_inicio', 400);
    }
    const { evento, error: errEvento } = leerEvento(req.body,
      { fecha_inicio: inicio, fecha_fin: fin }, actual);
    if (errEvento) return error(res, errEvento, 400);
    const minutoONulo = (f) => (f ? Math.floor(instanteUtc(f).getTime() / 60000) : null);
    const cambiaEvento = evento !== undefined
      && (minutoONulo(evento.inicio) !== minutoONulo(actual.evento_inicio)
       || minutoONulo(evento.fin)    !== minutoONulo(actual.evento_fin));

    const { vehiculos, error: errVeh } = leerVehiculos(req.body.vehiculos);
    if (errVeh) return error(res, errVeh, 400);

    // El horario por días (v39): si viene, sustituye al que hay y se lleva a
    // las ambulancias que lo siguen, sin tocar lo ya fichado
    const { horario, error: errHor } = jornadas.leerHorario(req.body.horario,
      { fecha_inicio: inicio, fecha_fin: fin });
    if (errHor) return error(res, errHor, 400);
    const filasHorarioAntes = horario !== undefined ? await jornadas.horarioDelTrabajo(id) : null;
    const horarioAntes = filasHorarioAntes ? jornadas.resumenHorario(filasHorarioAntes) : null;
    const horarioNuevo = horario !== undefined ? jornadas.resumenHorario(horario) : null;
    const cambiaHorario = horario !== undefined && JSON.stringify(horarioAntes) !== JSON.stringify(horarioNuevo);

    // Alargar (o acortar) el trabajo arrastra el fin de sus ambulancias
    // abiertas que acababan con él, si se pide (`mover_fin_ambulancias`, la
    // casilla del formulario). Sin eso, el día añadido al trabajo no llegaba a
    // ninguna: cada una seguía con su fin y no heredaba el horario de ese día
    // (2026-10-19, CONGRESO SEVILLA y CHINCHILLA ampliados un día).
    const minutoDe = (f) => Math.floor(instanteUtc(f).getTime() / 60000);
    const cambiaFin = fecha_fin !== undefined && minutoDe(fecha_fin) !== minutoDe(actual.fecha_fin);
    const moverFin = cambiaFin && req.body.mover_fin_ambulancias === true;
    let movidas = [];
    // Las que acababan con el trabajo pero no caben en el fin nuevo (al
    // acortarlo): empiezan después, o ya tienen jornadas fichadas más tarde
    let noMovidas = [];
    // Los días que el horario nuevo añade al trabajo (para las de horario propio)
    let nuevos = [];

    const equipo = idsDe(usuarios);
    if (equipo && equipo.some(id => !Number.isInteger(id) || id < 1)) {
      return error(res, 'El equipo debe ser una lista de ids de usuario válidos', 400);
    }

    // Quien ya iba en el trabajo no bloquea la edición aunque lo hayan dado de baja
    const [miembros] = await query(
      `SELECT tu.user_id FROM trabajo_usuarios tu WHERE tu.trabajo_id = ?
       UNION
       SELECT tvr.user_id FROM trabajo_vehiculo_responsables tvr
         JOIN trabajo_vehiculos tv ON tv.id = tvr.trabajo_vehiculo_id
        WHERE tv.trabajo_id = ?`,
      [id, id]
    );
    const malos = await usuariosNoValidos(
      [...(equipo || []), ...(vehiculos || []).flatMap(v => v.responsables), ...(coordNuevos || [])],
      [...miembros.map(m => m.user_id), ...coordActuales, actual.coordinador_user_id].filter(Boolean)
    );
    if (malos.length) {
      return error(res, `Usuarios inexistentes o dados de baja: ${malos.join(', ')}`, 400);
    }

    // Los vehículos se comparan con los que ya hay, no se borran y se vuelven
    // a meter: borrar la fila se llevaría por delante su estado, su hora real
    // de inicio y sus responsables. Y un vehículo que ya ha empezado (o tiene
    // fotos subidas) no se puede quitar: su evidencia quedaría colgando de un
    // trabajo que ya no lo lleva.
    let actuales = [];
    if (vehiculos !== undefined) {
      [actuales] = await query(
        `SELECT tv.id, tv.vehicle_id, tv.estado,
                (SELECT COUNT(*) FROM vehicle_images vi
                  WHERE vi.trabajo_id = tv.trabajo_id AND vi.vehicle_id = tv.vehicle_id) AS fotos,
                v.matricula
         FROM trabajo_vehiculos tv
         JOIN vehicles v ON v.id = tv.vehicle_id
         WHERE tv.trabajo_id = ?`,
        [id]
      );
      const pedidos = new Set(vehiculos.map(v => v.vehicle_id));
      const bloqueado = actuales.find(a => !pedidos.has(a.vehicle_id) &&
        (a.estado !== TRABAJO_ESTADOS.PROGRAMADO || a.fotos > 0));
      if (bloqueado) {
        return error(res,
          `No se puede quitar el vehículo ${bloqueado.matricula}: ya ha empezado o tiene fotos subidas`,
          400);
      }
    }

    await transaction(async (conn) => {
      // Un horario nuevo toca las jornadas de sus ambulancias: sus filas se
      // bloquean LO PRIMERO, antes que el trabajo. Es el orden de todos los
      // demás caminos (finalizar, activar, editar una ambulancia, el cron:
      // asignación → trabajo); al revés, cambiar el horario a la vez que un
      // técnico finaliza podía interbloquearse (revisión del 2026-10-18).
      if (cambiaHorario || moverFin) {
        const [bloqueadas] = await conn.execute(
          'SELECT id, vehicle_id, estado, fecha_inicio, fecha_fin, deleted_at FROM asignaciones_libres WHERE trabajo_id = ? ORDER BY id FOR UPDATE',
          [id]);
        if (moverFin) {
          // El fin de antes, releído con el trabajo bloqueado (después de sus
          // ambulancias: asignación → trabajo). Con el leído al principio, dos
          // ediciones cruzadas comparaban con un fin ya cambiado y la casilla
          // se perdía sin decir nada (revisión del 2026-10-19).
          const [filasTrab] = await conn.execute('SELECT fecha_fin FROM trabajos WHERE id = ? FOR UPDATE', [id]);
          const finAntes = filasTrab[0].fecha_fin;
          const candidatas = (bloqueadas || []).filter(a => !a.deleted_at
            && ['programada', 'activa'].includes(a.estado)
            && minutoDe(a.fecha_fin) === minutoDe(finAntes));
          // Acortar no puede dejar una ambulancia con el fin antes que su
          // inicio, ni antes de lo que ya se ha fichado: esas se quedan como
          // están y se dice cuáles (revisión del 2026-10-19)
          const ultimoFichado = new Map();
          if (candidatas.length) {
            const [fichadas] = await conn.execute(
              `SELECT asignacion_id, MAX(COALESCE(fin_real_at, inicio_real_at)) AS ultimo
                 FROM asignacion_jornadas
                WHERE asignacion_id IN (${candidatas.map(() => '?').join(',')}) AND inicio_real_at IS NOT NULL
                GROUP BY asignacion_id`,
              candidatas.map(a => a.id));
            for (const f of fichadas || []) ultimoFichado.set(f.asignacion_id, f.ultimo);
          }
          const cabe = (a) => minutoDe(a.fecha_inicio) < minutoDe(fecha_fin)
            && (!ultimoFichado.get(a.id) || minutoDe(ultimoFichado.get(a.id)) <= minutoDe(fecha_fin));
          movidas = candidatas.filter(cabe);
          noMovidas = candidatas.filter(a => !cabe(a));
          if (movidas.length) {
            await conn.execute(
              `UPDATE asignaciones_libres SET fecha_fin = ?
                WHERE id IN (${movidas.map(() => '?').join(',')})`,
              [fecha_fin, ...movidas.map(a => a.id)]);
          }
        }
      }
      const updates = [];
      const vals    = [];
      if (nombre       !== undefined) { updates.push('nombre = ?');       vals.push(nombre); }
      if (descripcion  !== undefined) { updates.push('descripcion = ?');  vals.push(descripcion); }
      if (ubicacion    !== undefined) { updates.push('ubicacion = ?');    vals.push(ubicacion); }
      if (ubicacionUrl !== undefined) { updates.push('ubicacion_url = ?'); vals.push(ubicacionUrl); }
      if (tipo         !== undefined) { updates.push('tipo = ?');         vals.push(tipo); }
      if (fecha_inicio !== undefined) { updates.push('fecha_inicio = ?'); vals.push(fecha_inicio); }
      if (fecha_fin    !== undefined) { updates.push('fecha_fin = ?');    vals.push(fecha_fin); }
      if (evento       !== undefined) {
        updates.push('evento_inicio = ?', 'evento_fin = ?');
        vals.push(evento.inicio, evento.fin);
      }

      if (updates.length) {
        await conn.execute(`UPDATE trabajos SET ${updates.join(', ')} WHERE id = ?`, [...vals, id]);
      }
      // La lista y el principal (`coordinador_user_id`) cambian juntos. Con
      // el trabajo bloqueado y releyendo la lista: dos ediciones cruzadas
      // (sobre todo con el formato viejo, que mezcla lo que había con el
      // principal nuevo) resucitarían a un coordinador recién quitado. Si
      // no cambia nada no se reescribe.
      if (pedidoCoord.coordinadores) {
        await conn.execute('SELECT id FROM trabajos WHERE id = ? FOR UPDATE', [id]);
        coordAntes = await coordinadores.idsCoordinadores(id, (sql, p) => conn.execute(sql, p));
        const lista = listaPedida(coordAntes);
        if (!coordinadores.mismaLista(lista, coordAntes)) {
          await coordinadores.guardarCoordinadores(conn, id, lista);
          coordGuardados = lista;
        }
      }

      if (vehiculos !== undefined) {
        const porVehiculo = new Map(actuales.map(a => [a.vehicle_id, a]));
        for (const a of actuales) {
          if (!vehiculos.some(v => v.vehicle_id === a.vehicle_id)) {
            await conn.execute('DELETE FROM trabajo_vehiculos WHERE id = ?', [a.id]);
          }
        }
        for (const veh of vehiculos) {
          const fila = porVehiculo.get(veh.vehicle_id);
          if (!fila) {
            await insertarVehiculo(conn, id, veh);
            continue;
          }
          await guardarResponsables(conn, fila.id, veh.responsables);
          if (fila.estado === TRABAJO_ESTADOS.PROGRAMADO) {
            await conn.execute('UPDATE trabajo_vehiculos SET kilometros_inicio = ? WHERE id = ?',
              [veh.kilometros_inicio, fila.id]);
          }
        }
        // Añadir o quitar vehículos puede cambiar el estado del conjunto
        await sincronizarEstadoTrabajo(conn, id);
      }
      // Previsto (v41): con los coordinadores que acaban de ponerle puede
      // tener ya lo que le faltaba y pasar a programado
      if (actual.estado === TRABAJO_ESTADOS.PREVISTO && coordGuardados) {
        await sincronizarEstadoTrabajo(conn, id);
      }

      // Un horario nuevo, o ambulancias con otro fin: cada una, con los
      // tramos que tocan sus fechas. Los días recién añadidos al trabajo
      // llegan también a las de horario propio (`propagarHorarioDelTrabajo`)
      if (cambiaHorario || movidas.length) {
        const guardado = await jornadas.horarioDelTrabajo(id, (sql, p) => conn.execute(sql, p));
        // Días nuevos solo si el trabajo ya tenía horario: el primero no
        // «añade» días, y metería en las de horario propio días que se les
        // quitaron a mano (revisión del 2026-10-19)
        if (cambiaHorario && guardado.length) nuevos = jornadas.diasNuevos(guardado, horario);
        if (cambiaHorario) await jornadas.guardarHorarioTrabajo(conn, id, horario);
        await jornadas.propagarHorarioDelTrabajo(conn, id, cambiaHorario ? horario : guardado,
          { nuevos, recortar: movidas.map(a => a.id), saltar: noMovidas.map(a => a.id) });
      }

      if (equipo !== undefined) {
        await conn.execute('DELETE FROM trabajo_usuarios WHERE trabajo_id = ?', [id]);
        for (const userId of equipo) {
          await conn.execute(
            'INSERT IGNORE INTO trabajo_usuarios (trabajo_id, user_id) VALUES (?, ?)',
            [id, userId]
          );
        }
      }
    });

    const t = await getTrabajoCompleto(id);
    // Las ambulancias que se han alargado con el trabajo: su historial lo
    // dice, y quien edita recibe los mismos avisos que al cambiarles las
    // fechas a mano (gente ocupada, ambulancia ocupada). Ya guardado: un
    // fallo aquí solo se registra.
    const avisosAlta = [];
    const deLaFicha = (aid) => (t.asignaciones || []).find(a => a.id === aid) || {};
    for (const m of movidas) {
      // La auditoría primero y sin depender de más lecturas: el cambio ya está hecho
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'update_asignacion',
        entityType: 'asignacion', entityId: m.id,
        details:  { vehiculo: deLaFicha(m.id).matricula || null, con_el_trabajo: id,
                    cambios: { fecha_fin: { antes: m.fecha_fin, despues: t.fecha_fin } } },
        ip: req.ip,
      });
      try {
        const asig = await asignaciones.getAsignacionCompleta(m.id);
        if (!asig) continue;
        const gente = [...asig.responsables, ...asig.personal].map(p => p.id);
        avisosAlta.push({
          asignacion_id: m.id,
          vehicle_id: m.vehicle_id,
          solapes: await asignaciones.buscarSolapes(gente, asig.fecha_inicio, asig.fecha_fin, m.id),
          vehiculo_ocupado: await asignaciones.buscarVehiculoOcupado(
            m.vehicle_id, asig.fecha_inicio, asig.fecha_fin, m.id),
          fuera_del_trabajo: false,
        });
      } catch (err) {
        logger.error(`Ambulancia ${m.id} alargada con el trabajo ${id}: ${err.message}`);
      }
    }
    // Coordinadores que ENTRAN: se les avisa a ellos; ni a quien ya lo era ni
    // a quien deja de serlo
    const entranCoord = (coordGuardados || []).filter(c => !coordAntes.includes(c));
    if (entranCoord.length) avisos.avisarCoordinadorTrabajo(t, entranCoord, { asignadoPor: req.user.id });
    // «Nuevo trabajo» solo a quien ENTRA en el equipo; quien ya iba no tiene
    // nada nuevo que saber, y el coordinador nuevo ya tiene el suyo. Solo en
    // el modelo nuevo: el v25 nunca avisó.
    if (equipo !== undefined && (modeloNuevo || coordNuevos)) {
      const yaIban = new Set(miembros.map(m => m.user_id));
      avisos.avisarEquipoTrabajo(t,
        equipo.filter(id => !yaIban.has(id) && !entranCoord.includes(id)),
        { asignadoPor: req.user.id });
    }
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'update_trabajo',
      entityType: 'trabajo', entityId: id,
      // Quién coordina decide quién ve y cierra el trabajo: queda dicho
      details:  { nombre: t.nombre, estado: t.estado,
                  ...(coordGuardados && { coordinadores_antes: coordAntes, coordinadores: coordGuardados }),
                  ...(cambiaFin && { fecha_fin: { antes: actual.fecha_fin, despues: t.fecha_fin } }),
                  ...(cambiaEvento && { evento: {
                    antes:   { inicio: actual.evento_inicio, fin: actual.evento_fin },
                    despues: { inicio: t.evento_inicio, fin: t.evento_fin } } }),
                  ...(movidas.length && { ambulancias_alargadas: movidas.map(m => m.id) }),
                  ...(noMovidas.length && { ambulancias_no_alargadas: noMovidas.map(m => m.id) }),
                  ...(cambiaHorario && { horario_antes: horarioAntes, horario: horarioNuevo }) },
      ip: req.ip,
    });
    return success(res, { ...t, ambulancias_alargadas: movidas.length, avisos_alta: avisosAlta,
      ambulancias_no_alargadas: noMovidas.map(m => {
        const a = deLaFicha(m.id);
        return { id: m.id, nombre: a.vehiculo_alias || a.matricula || (a.solo_personal ? 'Solo personal' : `#${m.id}`) };
      }) }, 'Trabajo actualizado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// DELETE /trabajos/:id  (soft delete - admin o gestor)
// ============================================================
async function deleteTrabajo(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const [existing] = await query(
      'SELECT id, estado FROM trabajos WHERE id = ? AND deleted_at IS NULL', [id]
    );
    if (!existing.length) return notFound(res, 'Trabajo');

    if (existing[0].estado === TRABAJO_ESTADOS.ACTIVO) {
      return error(res, 'No se puede eliminar un trabajo activo', 400);
    }
    // Con asignaciones: solo si ninguna ha empezado. Las fotos y la hora real
    // de una ambulancia que ya salió son la evidencia del servicio.
    const MSG_EMPEZADA = 'No se puede eliminar: alguna de sus ambulancias ya ha empezado o ha terminado';
    const empezada = (lista) => lista.some(a => a.estado === 'activa' || a.estado === 'finalizada');
    const [asigs] = await query(
      'SELECT estado FROM asignaciones_libres WHERE trabajo_id = ? AND deleted_at IS NULL', [id]
    );
    if (empezada(asigs)) return error(res, MSG_EMPEZADA, 400);

    // Sus ambulancias se van con él: un trabajo borrado no deja asignaciones
    // programadas colgando en «Mis trabajos» ni en el listado. Las ambulancias
    // se bloquean LO PRIMERO y se vuelven a mirar con el bloqueo: es el orden
    // de todo el proyecto (asignación → trabajo, §6.1) y cierra la carrera con
    // un técnico que pulsa «Inicio» justo ahora (revisión del 2026-10-18).
    const instante = ahora();
    let empezoEnMedio = false;
    await transaction(async (conn) => {
      const [bloqueadas] = await conn.execute(
        `SELECT id, estado FROM asignaciones_libres
          WHERE trabajo_id = ? AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [id]);
      if (empezada(bloqueadas || [])) { empezoEnMedio = true; return; }
      if ((bloqueadas || []).length) {
        await conn.execute(
          'UPDATE asignaciones_libres SET deleted_at = ? WHERE trabajo_id = ? AND deleted_at IS NULL',
          [instante, id]
        );
      }
      await conn.execute('UPDATE trabajos SET deleted_at = ? WHERE id = ?', [instante, id]);
    });
    if (empezoEnMedio) return error(res, MSG_EMPEZADA, 409);
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'delete_trabajo',
      entityType: 'trabajo', entityId: id,
      ip: req.ip,
    });
    return success(res, null, 'Trabajo eliminado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /trabajos/:id/vehiculos/:vehicleId/activar
// «Inicio de servicio» de UN vehículo del trabajo
// ============================================================
async function activarVehiculo(req, res, next) {
  try {
    const trabajoId = parseInt(req.params.id);
    const vehicleId = parseInt(req.params.vehicleId);

    const { fila, puede } = await cargarVehiculoDelTrabajo(trabajoId, vehicleId, req.user);
    if (!fila) return notFound(res, 'Vehículo en este trabajo');
    if (!puede) return forbidden(res, 'Solo un responsable de este vehículo puede activarlo');

    if (CERRADOS.includes(fila.estado)) {
      return error(res, 'Este vehículo ya ha cerrado su parte del trabajo', 400);
    }

    // Quien no gestiona solo puede adelantarse hasta 24 h. Si el cron ya lo
    // pasó a 'activo' a su hora, aquí solo se sella la hora real.
    if (!gestiona(req.user) && fila.estado === TRABAJO_ESTADOS.PROGRAMADO) {
      const horasRestantes = (new Date(fila.fecha_inicio) - ahora()) / (1000 * 60 * 60);
      if (horasRestantes > 24) {
        return error(res, 'Solo puedes activar el vehículo en las 24 horas previas al inicio', 400);
      }
    }

    // Idempotente, como «Inicio de servicio» en asignaciones: la hora real es
    // la de la PRIMERA pulsación, y funciona aunque el cron ya lo activara.
    await transaction(async (conn) => {
      await conn.execute(
        `UPDATE trabajo_vehiculos
            SET estado = ?, inicio_real_at = COALESCE(inicio_real_at, ?)
          WHERE id = ?`,
        [TRABAJO_ESTADOS.ACTIVO, ahora(), fila.id]
      );
      await conn.execute(
        'UPDATE trabajos SET activado_por = COALESCE(activado_por, ?) WHERE id = ?',
        [req.user.id, trabajoId]
      );
      await sincronizarEstadoTrabajo(conn, trabajoId);
    });

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'activate_trabajo_vehiculo',
      entityType: 'trabajo', entityId: trabajoId,
      details:  { trabajo_vehiculo_id: fila.id, vehicle_id: vehicleId, matricula: fila.matricula },
      ip: req.ip,
    });
    const t = await getTrabajoCompleto(trabajoId);
    return success(res, vistaParaUsuario(t, req.user), 'Vehículo activado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /trabajos/:id/vehiculos/:vehicleId/finalize
// Cierre de UN vehículo con evidencias obligatorias. El trabajo entero pasa a
// finalizado cuando el último de sus vehículos cierra.
// ============================================================
async function finalizeVehiculo(req, res, next) {
  try {
    const trabajoId = parseInt(req.params.id);
    const vehicleId = parseInt(req.params.vehicleId);

    const { fila, puede } = await cargarVehiculoDelTrabajo(trabajoId, vehicleId, req.user);
    if (!fila) return notFound(res, 'Vehículo en este trabajo');
    if (!puede) return forbidden(res, 'Solo un responsable de este vehículo puede cerrarlo');

    if (CERRADOS.includes(fila.estado)) {
      return error(res, 'Este vehículo ya ha cerrado su parte del trabajo', 400);
    }

    const { motivo_finalizacion_anticipada } = req.body;
    const kmFin = req.body.kilometros_fin;
    const isAnticipado = ahora() < new Date(fila.fecha_fin);

    if (isAnticipado && !motivo_finalizacion_anticipada?.trim()) {
      return error(res, 'Es obligatorio indicar el motivo de finalización anticipada', 400);
    }
    if (isAnticipado && errorMotivo(motivo_finalizacion_anticipada)) {
      return error(res, errorMotivo(motivo_finalizacion_anticipada), 400);
    }

    if (kmFin === undefined || kmFin === null || kmFin === '') {
      return error(res, 'Faltan los kilómetros finales del vehículo', 400);
    }
    if (fila.kilometros_inicio != null && kmFin < fila.kilometros_inicio) {
      return error(res, 'Los kilómetros finales no pueden ser menores que los de inicio', 400);
    }
    // El cuentakilómetros no retrocede al cerrar un servicio: mismo criterio
    // que finalizarAsignacion (§6.1 del mapa). Bajarlo a propósito, desde la
    // ficha del vehículo.
    if (fila.vehiculo_km_actual != null && kmFin < fila.vehiculo_km_actual) {
      return error(
        res,
        `Los km introducidos (${kmFin}) no pueden ser menores que los km actuales del vehículo (${fila.vehiculo_km_actual}). Si el dato es correcto, corrígelo desde la ficha del vehículo.`,
        400
      );
    }

    // Evidencias: fotos de INICIO + FIN de este vehículo en este trabajo
    const [imgs] = await query(
      'SELECT tipo_imagen, momento FROM vehicle_images WHERE vehicle_id = ? AND trabajo_id = ?',
      [vehicleId, trabajoId]
    );
    const progreso = progresoDe(imgs);
    if (!progreso.inicio.completo) {
      return error(res,
        `No se puede cerrar: faltan las fotos de INICIO de ${fila.matricula} (${progreso.inicio.faltantes.join(', ')}). Sube primero las fotos de inicio.`,
        400
      );
    }
    if (!progreso.fin.completo) {
      return error(res,
        `Faltan fotos de FIN de ${fila.matricula}: ${progreso.fin.faltantes.join(', ')}`, 400
      );
    }

    const nuevoEstado = isAnticipado
      ? TRABAJO_ESTADOS.FINALIZADO_ANTICIPADO
      : TRABAJO_ESTADOS.FINALIZADO;

    let estadoDelTrabajo;
    await transaction(async (conn) => {
      await conn.execute(
        `UPDATE trabajo_vehiculos
            SET estado = ?, kilometros_fin = ?, finalizado_at = ?,
                motivo_finalizacion_anticipada = ?
          WHERE id = ?`,
        [nuevoEstado, kmFin, ahora(), isAnticipado ? motivo_finalizacion_anticipada.trim() : null, fila.id]
      );
      // El guard `<` queda de red para la carrera entre la validación y aquí
      await conn.execute(
        `UPDATE vehicles SET kilometros_actuales = ?, fecha_ultimo_servicio = ?,
                             ${SQL_FIJAR_PROXIMO_MANTENIMIENTO}
          WHERE id = ? AND kilometros_actuales < ?`,
        [kmFin, fechaEnEspana(), vehicleId, kmFin]
      );
      ({ estado: estadoDelTrabajo } = await sincronizarEstadoTrabajo(conn, trabajoId));
    });

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'finalize_trabajo_vehiculo',
      entityType: 'trabajo', entityId: trabajoId,
      details:  { trabajo_vehiculo_id: fila.id, vehicle_id: vehicleId, matricula: fila.matricula,
                  estado: nuevoEstado, anticipado: isAnticipado, estado_trabajo: estadoDelTrabajo },
      ip: req.ip,
    });
    const t = await getTrabajoCompleto(trabajoId);
    const mensaje = CERRADOS.includes(estadoDelTrabajo)
      ? 'Vehículo cerrado. Era el último: el trabajo queda finalizado'
      : 'Vehículo cerrado correctamente';
    return success(res, vistaParaUsuario(t, req.user), mensaje);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /trabajos/:id/activar  y  /finalize
// Solo para trabajos SIN vehículos (p. ej. una cobertura sin ambulancia): no
// hay fila trabajo↔vehículo de la que colgar el ciclo de vida, así que lo lleva
// gestión a mano. Con vehículos, cada uno se activa y se cierra por separado.
// ============================================================
async function cargarTrabajoSinVehiculos(id) {
  const [rows] = await query(
    `SELECT t.id, t.estado, t.fecha_inicio, t.fecha_fin, t.coordinador_user_id,
            (SELECT COUNT(*) FROM trabajo_vehiculos tv WHERE tv.trabajo_id = t.id)
            + (SELECT COUNT(*) FROM asignaciones_libres a WHERE a.trabajo_id = t.id) AS num_vehiculos
     FROM trabajos t
     WHERE t.id = ? AND t.deleted_at IS NULL`,
    [id]
  );
  return rows[0] || null;
}

const MSG_CON_VEHICULOS =
  'Este trabajo tiene vehículos: cada responsable activa y cierra el suyo por separado';

/**
 * Activar y cerrar a mano es solo del v25 «sin vehículos». Un trabajo del
 * modelo nuevo (con coordinador, o que ha tenido ambulancias) arranca con su
 * primera ambulancia y lo cierra su coordinador: aunque se haya quedado sin
 * ambulancias (2026-10-10), por aquí gestión lo cerraría saltándose esa regla.
 * Uno previsto (v41) tampoco: es del modelo nuevo aunque aún no tenga nada.
 */
function motivoNoManual(trabajo) {
  if (trabajo.estado === TRABAJO_ESTADOS.PREVISTO) {
    return 'Este trabajo está previsto: arranca con su primera ambulancia cuando tenga coordinador y ambulancias';
  }
  if (trabajo.coordinador_user_id) {
    return 'Este trabajo arranca con su primera ambulancia y lo cierra su coordinador con «Cerrar trabajo»';
  }
  return trabajo.num_vehiculos > 0 ? MSG_CON_VEHICULOS : null;
}

async function activarTrabajo(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const trabajo = await cargarTrabajoSinVehiculos(id);
    if (!trabajo) return notFound(res, 'Trabajo');
    if (motivoNoManual(trabajo)) return error(res, motivoNoManual(trabajo), 400);
    if (trabajo.estado !== TRABAJO_ESTADOS.PROGRAMADO) {
      return error(res, 'Solo se pueden activar trabajos programados', 400);
    }

    await query(
      'UPDATE trabajos SET estado = ?, activado_por = ? WHERE id = ?',
      [TRABAJO_ESTADOS.ACTIVO, req.user.id, id]
    );

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'activate_trabajo',
      entityType: 'trabajo', entityId: id,
      ip: req.ip,
    });
    const t = await getTrabajoCompleto(id);
    return success(res, vistaParaUsuario(t, req.user), 'Trabajo activado');
  } catch (err) {
    next(err);
  }
}

async function finalizeTrabajo(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const trabajo = await cargarTrabajoSinVehiculos(id);
    if (!trabajo) return notFound(res, 'Trabajo');
    if (motivoNoManual(trabajo)) return error(res, motivoNoManual(trabajo), 400);
    if (CERRADOS.includes(trabajo.estado)) {
      return error(res, 'El trabajo ya está finalizado', 400);
    }

    const { motivo_finalizacion_anticipada } = req.body;
    const isAnticipado = ahora() < new Date(trabajo.fecha_fin);
    if (isAnticipado && !motivo_finalizacion_anticipada?.trim()) {
      return error(res, 'Es obligatorio indicar el motivo de finalización anticipada', 400);
    }
    if (isAnticipado && errorMotivo(motivo_finalizacion_anticipada)) {
      return error(res, errorMotivo(motivo_finalizacion_anticipada), 400);
    }
    const nuevoEstado = isAnticipado
      ? TRABAJO_ESTADOS.FINALIZADO_ANTICIPADO
      : TRABAJO_ESTADOS.FINALIZADO;

    await query(
      'UPDATE trabajos SET estado = ?, motivo_finalizacion_anticipada = ? WHERE id = ?',
      [nuevoEstado, isAnticipado ? motivo_finalizacion_anticipada.trim() : null, id]
    );

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'finalize_trabajo',
      entityType: 'trabajo', entityId: id,
      details:  { estado: nuevoEstado, anticipado: isAnticipado },
      ip: req.ip,
    });
    const t = await getTrabajoCompleto(id);
    return success(res, vistaParaUsuario(t, req.user), 'Trabajo finalizado correctamente');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /trabajos/:id/cerrar
// D3: lo cierra cualquiera de sus coordinadores (o gestión) cuando TODAS sus ambulancias han
// finalizado. Es el único estado del trabajo que no se deriva: el resto lo
// pone estadoTrabajo.service a partir de las asignaciones.
// ============================================================
async function cerrarTrabajo(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const [rows] = await query(
      `SELECT t.id, t.identificador, t.nombre, t.estado, t.fecha_inicio, t.coordinador_user_id,
              ${ES_COORDINADOR} AS soy_coordinador,
              (SELECT COUNT(*) FROM trabajo_vehiculos tv WHERE tv.trabajo_id = t.id) AS num_vehiculos_v25,
              (SELECT COUNT(*) FROM asignaciones_libres a WHERE a.trabajo_id = t.id) AS num_asignaciones
       FROM trabajos t WHERE t.id = ? AND t.deleted_at IS NULL`,
      [req.user.id, id]
    );
    if (!rows.length) return notFound(res, 'Trabajo');
    const trabajo = rows[0];
    // Cualquiera de sus coordinadores (v35), no solo el principal
    const soyCoordinador = !!Number(trabajo.soy_coordinador);

    if (!gestiona(req.user) && !soyCoordinador) {
      return forbidden(res, 'Solo un coordinador del trabajo puede cerrarlo');
    }

    // Se mira en las asignaciones y no en el estado guardado: es la regla, y
    // así no depende de que la última sincronización llegara a escribirse.
    const [asigs] = await query(
      'SELECT estado FROM asignaciones_libres WHERE trabajo_id = ? AND deleted_at IS NULL', [id]
    );
    // v25: con vehículos, o sin coordinador y sin haber tenido nunca una
    // asignación (el «trabajo sin vehículos», que se cierra con /finalize)
    const motivo = motivoNoSeCierra({ ...trabajo, v25: esV25(trabajo) }, asigs.map(a => a.estado));
    if (motivo) return error(res, motivo, 400);

    // El WHERE repite la regla: «no cerrado», para que si dos personas pulsan
    // a la vez solo una lo cierre y deje rastro en la auditoría; y «ninguna
    // ambulancia abierta», por si entra una entre la comprobación y aquí.
    const [upd] = await query(
      `UPDATE trabajos SET estado = ?, cerrado_at = ?, cerrado_por = ?
       WHERE id = ? AND estado NOT IN ('finalizado', 'finalizado_anticipado')
         AND NOT EXISTS (SELECT 1 FROM asignaciones_libres a
                          WHERE a.trabajo_id = ? AND a.deleted_at IS NULL
                            AND a.estado IN ('programada', 'activa'))`,
      [TRABAJO_ESTADOS.FINALIZADO, ahora(), req.user.id, id, id]
    );
    if (!upd?.affectedRows) {
      // Lo cerró otro a la vez (bien, ya está cerrado) o acaba de entrar una
      // ambulancia (no se ha cerrado: decirlo, no contestar «cerrado»)
      const [ahoraEs] = await query('SELECT estado FROM trabajos WHERE id = ?', [id]);
      if (!CERRADOS.includes(ahoraEs[0]?.estado)) {
        return error(res, 'No se ha cerrado: acaba de entrar una ambulancia en el trabajo', 409);
      }
    }
    if (upd?.affectedRows) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'close_trabajo',
        entityType: 'trabajo', entityId: id,
        details:  { identificador: trabajo.identificador, nombre: trabajo.nombre,
                    coordinador_user_id: trabajo.coordinador_user_id,
                    por_gestion: !soyCoordinador },
        ip: req.ip,
      });
    }

    const t = await getTrabajoCompleto(id);
    return success(res, vistaParaUsuario(t, req.user), 'Trabajo cerrado');
  } catch (err) {
    next(err);
  }
}

// La sincronización no dejó el trabajo en `programado`: una ambulancia empezó
// entre la comprobación y el UPDATE. Deshace la transacción.
class TrabajoSeMovio extends Error {}

// ============================================================
// POST /trabajos/:id/volver-a-programado (2026-10-16)
// Deshace una activación por error (motivoNoVuelveAProgramado). Solo gestión
// (lo pone la ruta). Devuelve a `programada` sus ambulancias activas y el
// trabajo queda `programado` por sincronización, no escrito a mano.
// ============================================================
async function volverAProgramado(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const [rows] = await query(
      `SELECT t.id, t.identificador, t.nombre, t.estado, t.coordinador_user_id,
              (SELECT COUNT(*) FROM trabajo_vehiculos tv WHERE tv.trabajo_id = t.id) AS num_vehiculos_v25,
              (SELECT COUNT(*) FROM asignaciones_libres a WHERE a.trabajo_id = t.id) AS num_asignaciones
       FROM trabajos t WHERE t.id = ? AND t.deleted_at IS NULL`,
      [id]
    );
    if (!rows.length) return notFound(res, 'Trabajo');
    const trabajo = rows[0];

    const asigs = await leerAsignacionesDelTrabajo(id);
    const instante = ahora();
    const motivo = motivoNoVuelveAProgramado({ ...trabajo, v25: esV25(trabajo) }, asigs, instante);
    if (motivo) return error(res, motivo, 400);

    const activas = asigs.filter(a => a.estado === 'activa');
    try {
      await transaction(async (conn) => {
        // El WHERE repite la regla (sin empezar, hora futura) por la carrera
        // con el técnico que pulsa «Inicio» o sube la primera foto
        await conn.execute(
          `UPDATE asignaciones_libres SET estado = 'programada', aviso_sin_iniciar_at = NULL
            WHERE trabajo_id = ? AND deleted_at IS NULL AND estado = 'activa'
              AND fecha_inicio > ? AND ${asignaciones.SQL_SIN_EMPEZAR}`,
          [id, asignaciones.limiteVueltaProgramada(instante)]
        );
        const r = await sincronizarEstadoTrabajo(conn, id);
        if (r.estado !== TRABAJO_ESTADOS.PROGRAMADO) throw new TrabajoSeMovio();
      });
    } catch (err) {
      if (err instanceof TrabajoSeMovio) {
        return error(res, 'No ha vuelto a programado: una ambulancia acaba de empezar el servicio. Recarga la ficha.', 409);
      }
      throw err;
    }

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'reprogramar_trabajo',
      entityType: 'trabajo', entityId: id,
      details:  { identificador: trabajo.identificador, nombre: trabajo.nombre,
                  estado_antes: trabajo.estado,
                  ambulancias: activas.map(a => ({ asignacion_id: a.id, vehiculo: a.matricula })) },
      ip: req.ip,
    });

    const t = await getTrabajoCompleto(id);
    return success(res, vistaParaUsuario(t, req.user), 'El trabajo vuelve a estar programado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /trabajos/:id/evidencias
// Subida de evidencias (imágenes) para un vehículo del trabajo
// ============================================================
async function uploadEvidencia(req, res, next) {
  try {
    const trabajoId = parseInt(req.params.id);
    const vehicleId = parseInt(req.body.vehicle_id);
    const tipoImagen = req.body.tipo_imagen;
    const momento    = req.body.momento || 'fin'; // 'inicio' | 'fin'

    if (!vehicleId || isNaN(vehicleId)) {
      return error(res, 'vehicle_id requerido', 400);
    }
    if (!['inicio', 'fin'].includes(momento)) {
      return error(res, 'momento debe ser "inicio" o "fin"', 400);
    }

    const listaValida = momento === 'inicio' ? IMAGEN_TIPOS_INICIO : IMAGEN_TIPOS_FIN;
    if (!listaValida.includes(tipoImagen)) {
      return error(res,
        `tipo_imagen "${tipoImagen}" no es válido para momento="${momento}". Válidos: ${listaValida.join(', ')}`,
        400
      );
    }

    // El candado es el del VEHÍCULO, no el del trabajo: con dos vehículos, el
    // que ya cerró no admite más fotos aunque el otro siga en marcha.
    const [rel] = await query(
      `SELECT tv.id, tv.estado
       FROM trabajo_vehiculos tv
       JOIN trabajos t ON t.id = tv.trabajo_id
       WHERE tv.trabajo_id = ? AND tv.vehicle_id = ? AND t.deleted_at IS NULL`,
      [trabajoId, vehicleId]
    );
    if (!rel.length) return error(res, 'El vehículo no está asignado a este trabajo', 400);

    if (CERRADOS.includes(rel[0].estado)) {
      return error(res, 'Este vehículo ya ha cerrado su parte del trabajo: no admite más fotos', 400);
    }

    if (!req.processedFile) return error(res, 'No se recibió ninguna imagen', 400);

    // Si ya existe una imagen de ese tipo+momento para este trabajo+vehículo, sobreescribir
    const [existing] = await query(
      `SELECT id, image_url FROM vehicle_images
       WHERE vehicle_id = ? AND trabajo_id = ? AND tipo_imagen = ? AND momento = ?`,
      [vehicleId, trabajoId, tipoImagen, momento]
    );

    // El instante lo pone Node (contrato de fechas), y al rehacer una foto se
    // vuelve a sellar: la hora que se ve es la de la imagen que se conserva.
    const tomadaEn = ahora();

    let imageId;
    if (existing.length) {
      // Eliminar archivo viejo
      const { deleteFile } = require('../middleware/upload.middleware');
      deleteFile(existing[0].image_url);

      await query(
        'UPDATE vehicle_images SET image_url = ?, uploaded_by = ?, created_at = ? WHERE id = ?',
        [req.processedFile.url, req.user.id, tomadaEn, existing[0].id]
      );
      imageId = existing[0].id;
    } else {
      const [result] = await query(
        `INSERT INTO vehicle_images (vehicle_id, tipo_imagen, momento, image_url, trabajo_id, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [vehicleId, tipoImagen, momento, req.processedFile.url, trabajoId, req.user.id, tomadaEn]
      );
      imageId = result.insertId;
    }

    // Calcular progreso del momento actual
    const [progress] = await query(
      `SELECT tipo_imagen FROM vehicle_images
       WHERE vehicle_id = ? AND trabajo_id = ? AND momento = ?`,
      [vehicleId, trabajoId, momento]
    );
    const tiposSubidos = progress.map(p => p.tipo_imagen);
    const faltantes    = listaValida.filter(t => !tiposSubidos.includes(t));

    return created(res, {
      id:          imageId,
      image_url:   req.processedFile.url,
      tipo_imagen: tipoImagen,
      momento,
      vehicle_id:  vehicleId,
      trabajo_id:  trabajoId,
      created_at:  tomadaEn,
      progreso: {
        completado: tiposSubidos.length,
        total:      listaValida.length,
        faltantes,
        completo:   faltantes.length === 0,
      },
    }, 'Evidencia subida correctamente');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /trabajos/mis-trabajos[?finalizados=1]
// La portada del técnico (D7): una tarjeta por trabajo que coordina, en cuyo
// equipo está o en el que va en alguna ambulancia, con «tu ambulancia» y su
// estado. Sigue
// saliendo con su ambulancia ya finalizada hasta que el coordinador cierra el
// trabajo (D11): por eso el filtro mira el estado del TRABAJO, no el de la
// asignación.
//
// Con `finalizados=1` (la lista de «Mis trabajos», 2026-10-11) salen también
// los ya cerrados, SIEMPRE detrás de los abiertos: primero lo que está en
// marcha, luego lo programado (por fecha de inicio) y al final lo cerrado, del
// más reciente al más antiguo. Sin el parámetro no salen: el inicio del
// operativo (`Dashboard`) usa esta misma llamada para contar «tus trabajos
// asignados» y pintar su tira de la semana.
// ============================================================
async function misTrab(req, res, next) {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || 1);
    const limit  = Math.max(1, Math.min(parseInt(req.query.limit) || 20, PAGINATION.MAX_LIMIT));
    const offset = (page - 1) * limit;
    const uid    = req.user.id;
    const conFinalizados = ['1', 'true'].includes(String(req.query.finalizados));

    const lista    = (estados) => estados.map(e => `'${e}'`).join(', ');
    const abiertos = ['programado', 'activo', 'pendiente_cierre'];
    const cerrado  = `t.estado IN (${lista(CERRADOS)})`;
    const where = `WHERE t.deleted_at IS NULL
                     AND t.estado IN (${lista(conFinalizados ? [...abiertos, ...CERRADOS] : abiertos)})
                     AND ${FILTRO_PROPIOS}`;

    const [countRows] = await query(
      `SELECT COUNT(*) AS total FROM trabajos t ${where}`, propios(uid)
    );

    const [rows] = await query(
      `SELECT t.id, t.identificador, t.nombre, t.tipo, t.estado, t.ubicacion, t.ubicacion_url,
              t.fecha_inicio, t.fecha_fin, t.evento_inicio, t.evento_fin, t.coordinador_user_id,
              ${ES_COORDINADOR} AS soy_coordinador,
              EXISTS (SELECT 1 FROM trabajo_usuarios te
                       WHERE te.trabajo_id = t.id AND te.user_id = ?) AS en_equipo,
              (SELECT GROUP_CONCAT(COALESCE(v.alias, v.matricula, 'Solo personal') ORDER BY a.fecha_inicio, a.id SEPARATOR ', ')
                 FROM asignaciones_libres a LEFT JOIN vehicles v ON v.id = a.vehicle_id
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada') AS vehiculos_resumen,
              -- Modelo v25 (convive hasta la fase 6): los vehículos que lleva y
              -- aún no ha cerrado. Sin esto su tarjeta no dice que tiene algo
              -- que hacer, y el trabajo no se cierra hasta que los cierre.
              (SELECT GROUP_CONCAT(COALESCE(v.alias, v.matricula) ORDER BY tv.id SEPARATOR ', ')
                 FROM trabajo_vehiculos tv
                 JOIN trabajo_vehiculo_responsables tvr
                   ON tvr.trabajo_vehiculo_id = tv.id AND tvr.user_id = ?
                 JOIN vehicles v ON v.id = tv.vehicle_id
                WHERE tv.trabajo_id = t.id
                  AND tv.estado NOT IN ('finalizado', 'finalizado_anticipado')) AS mis_vehiculos_v25
       FROM trabajos t
       ${where}
       -- Abiertos primero (en marcha, luego programados, por inicio); los
       -- cerrados al final, del más reciente al más antiguo
       ORDER BY ${cerrado}, FIELD(t.estado, 'activo', 'pendiente_cierre', 'programado'),
                IF(${cerrado}, NULL, t.fecha_inicio) ASC, t.fecha_inicio DESC, t.id
       LIMIT ? OFFSET ?`,
      [uid, uid, uid, ...propios(uid), limit, offset]
    );

    // «Tu ambulancia»: la asignación en la que va este usuario en cada
    // trabajo. Si fuera en dos (puede: D5 es por ambulancia, no por persona),
    // manda la que lleva como responsable.
    const porTrabajo = new Map();
    if (rows.length) {
      const ids = rows.map(r => r.id);
      const [mias] = await query(
        `SELECT a.trabajo_id, a.id, a.estado, a.fecha_inicio, a.fecha_fin, a.inicio_real_at,
                a.llegada_servicio_at, a.fin_servicio_at,
                -- Jornadas por día (v39): cuántas, cuántas cerradas y si hay
                -- una en curso, para que la tarjeta diga en qué punto está
                (SELECT COUNT(*) FROM asignacion_jornadas j WHERE j.asignacion_id = a.id) AS num_jornadas,
                (SELECT COUNT(*) FROM asignacion_jornadas j
                  WHERE j.asignacion_id = a.id AND j.fin_real_at IS NOT NULL) AS jornadas_hechas,
                EXISTS (SELECT 1 FROM asignacion_jornadas j WHERE j.asignacion_id = a.id
                          AND j.inicio_real_at IS NOT NULL AND j.fin_real_at IS NULL) AS en_jornada,
                a.solo_personal, v.matricula, v.alias AS vehiculo_alias, au.rol,
                (SELECT GROUP_CONCAT(CONCAT(ru.nombre, ' ', ru.apellidos) ORDER BY ra.orden SEPARATOR ', ')
                   FROM asignacion_usuarios ra JOIN users ru ON ru.id = ra.user_id
                  WHERE ra.asignacion_id = a.id AND ra.rol = 'responsable') AS responsables_nombres
         FROM asignaciones_libres a
         JOIN asignacion_usuarios au ON au.asignacion_id = a.id AND au.user_id = ?
         LEFT JOIN vehicles v ON v.id = a.vehicle_id   -- solo personal (v43)
         WHERE a.trabajo_id IN (${ids.map(() => '?').join(',')})
           AND a.deleted_at IS NULL AND a.estado <> 'cancelada'
         ORDER BY au.rol = 'responsable' DESC, a.fecha_inicio, a.id`,
        [uid, ...ids]
      );
      for (const m of mias) {
        if (!porTrabajo.has(m.trabajo_id)) {
          const { trabajo_id, rol, num_jornadas, jornadas_hechas, en_jornada, ...resto } = m;
          porTrabajo.set(trabajo_id, { ...resto, solo_personal: !!Number(resto.solo_personal),
            mi_rol: rol === 'responsable' ? 'responsable' : 'equipo',
            num_jornadas: Number(num_jornadas || 0), jornadas_hechas: Number(jornadas_hechas || 0),
            en_jornada: !!Number(en_jornada) });
        }
      }
    }

    const data = rows.map(r => ({
      ...r,
      soy_coordinador: !!r.soy_coordinador,
      en_equipo: !!r.en_equipo,
      mi_asignacion: porTrabajo.get(r.id) || null,
    }));
    return paginated(res, { data, total: countRows[0].total, page, limit });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listTrabajos, listTrabajosCalendario, miCalendario, getTrabajo,
  createTrabajo, updateTrabajo, deleteTrabajo, cerrarTrabajo, volverAProgramado,
  activarVehiculo, finalizeVehiculo,
  activarTrabajo, finalizeTrabajo,
  uploadEvidencia, misTrab,
  // Para los tests (el cálculo vive en services/estadoTrabajo.service)
  estadoTrabajoDesde: estadoTrabajo.estadoTrabajoDesde,
  sincronizarEstadoTrabajo, vistaParaUsuario, leerVehiculos, leerAmbulancias, motivoNoSeCierra,
  motivoNoVuelveAProgramado,
};
