/**
 * controllers/asignaciones.controller.js
 * CRUD de asignaciones libres de vehículo + flujo de finalización con evidencias
 */

'use strict';

const { query, transaction }    = require('../config/database');
const { success, created, error, notFound, forbidden, paginated } =
  require('../utils/response.utils');
const { PAGINATION, IMAGEN_TIPOS, IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN, IMAGEN_TIPOS_GENERAL, PERMISSIONS,
  INICIO_ANTICIPADO_MAX_MINUTOS, INICIO_TARDIO_MINUTOS, FOTOS_INICIO_TARDE_MINUTOS, FIN_EVENTO_EN_BASE_MINUTOS,
  FIN_EVENTO_EXIGIDO_DESDE, ROLES } =
  require('../config/constants');
const { hasPermission, hasRole, isAdmin } = require('../middleware/roles.middleware');
const logger                     = require('../utils/logger.utils');
const { deleteFile }             = require('../middleware/upload.middleware');
const { logAudit }               = require('../services/auditoria.service');
const { ahora, fechaEnEspana, diaYHoraEnEspana, instanteUtc } = require('../utils/fecha.utils');
const { errorMotivo }            = require('../utils/motivo.utils');
const { SQL_FIJAR_PROXIMO_MANTENIMIENTO } = require('../utils/mantenimiento.utils');
const avisos                     = require('../services/avisosAsignacion.service');
const vigilancia                 = require('../services/vigilancia.service');
const estadoTrabajo              = require('../services/estadoTrabajo.service');
const coordinadores              = require('../services/coordinadores.service');
const jornadasSrv                = require('../services/jornadas.service');
const materialGastado            = require('../services/materialGastado.service');
const revisionMaterial           = require('../services/revisionMaterial.service');
const { huboGastoMaterial }     = require('../utils/gastoMaterial');

// ============================================================
// Helper: progreso de evidencias (inicio y fin) de una asignación
// ============================================================
// Una asignación de solo personal (v43) no lleva fotos: su progreso está
// completo y vacío, para que las reglas que lo miran (llegada, jornadas,
// cierre) no tengan que distinguirla.
const progresoSinFotos = () => ({
  inicio: { completado: 0, total: 0, faltantes: [], completo: true },
  fin:    { completado: 0, total: 0, faltantes: [], completo: true },
});

async function getProgreso(asignacionId, soloPersonal = false) {
  if (soloPersonal) return progresoSinFotos();
  const [rows] = await query(
    `SELECT tipo_imagen, momento FROM vehicle_images WHERE asignacion_id = ?`,
    [asignacionId]
  );
  const inicioSubidos = rows.filter(r => r.momento === 'inicio').map(r => r.tipo_imagen);
  const finSubidos    = rows.filter(r => r.momento === 'fin').map(r => r.tipo_imagen);

  const inicio = {
    completado: inicioSubidos.length,
    total:      IMAGEN_TIPOS_INICIO.length,
    faltantes:  IMAGEN_TIPOS_INICIO.filter(t => !inicioSubidos.includes(t)),
    completo:   IMAGEN_TIPOS_INICIO.every(t => inicioSubidos.includes(t)),
  };
  const fin = {
    completado: finSubidos.length,
    total:      IMAGEN_TIPOS_FIN.length,
    faltantes:  IMAGEN_TIPOS_FIN.filter(t => !finSubidos.includes(t)),
    completo:   IMAGEN_TIPOS_FIN.every(t => finSubidos.includes(t)),
  };
  return { inicio, fin };
}

/**
 * Fotos de inicio subidas tarde: más de FOTOS_INICIO_TARDE_MINUTOS después de
 * «Inicio de la asignación». Marca cada evidencia de inicio con `retraso_min` (null
 * si no hay con qué comparar) y `tardia`, y devuelve el resumen para la
 * asignación, o null si ninguna llega tarde.
 *
 * Se calcula al leer, no se guarda: las dos horas ya están en BD y no cambian
 * salvo al rehacer la foto, que vuelve a sellar `created_at` — y entonces la
 * imagen que se conserva ES tardía, así que la marca es la correcta. Sin
 * `inicio_real_at` (nadie pulsó el botón; la API a pelo deja subir igual) no
 * hay referencia y no se marca.
 */
function marcarFotosInicioTarde(asig, evidencias) {
  const inicioReal = asig.inicio_real_at ? instanteUtc(asig.inicio_real_at).getTime() : null;
  let maxRetraso = null;
  let tardias = 0;
  for (const ev of evidencias) {
    if (ev.momento !== 'inicio') continue;
    ev.retraso_min = null;
    ev.tardia = false;
    if (inicioReal == null || !ev.uploaded_at) continue;
    // El corte es «más de N minutos» en milisegundos, igual que el
    // `> inicio_real_at + INTERVAL N MINUTE` del listado: si no, la ficha y
    // la lista discrepan con una foto subida a los 30 min y 20 s.
    const diffMs  = instanteUtc(ev.uploaded_at).getTime() - inicioReal;
    const retraso = Math.floor(diffMs / 60000);
    ev.retraso_min = retraso;
    if (diffMs > FOTOS_INICIO_TARDE_MINUTOS * 60000) {
      ev.tardia = true;
      tardias += 1;
      if (maxRetraso == null || retraso > maxRetraso) maxRetraso = retraso;
    }
  }
  return tardias
    ? { fotos: tardias, max_retraso_min: maxRetraso, umbral_min: FOTOS_INICIO_TARDE_MINUTOS }
    : null;
}

/**
 * Marca para revisar el «Fin evento/servicio» de una asignación finalizada
 * (decisión del usuario, 2026-10-11). Dos motivos:
 * - `pegado`: pulsado a FIN_EVENTO_EN_BASE_MINUTOS o menos de «Finalizar
 *   asignación». Entre uno y otro va la vuelta a base, así que un fin pegado
 *   al cierre delata que se pulsó ya en base porque se olvidó en el sitio.
 * - `sin_fin`: finalizada sin pulsarlo nunca (tampoco se puede sin la
 *   llegada, que lo exige). Solo desde FIN_EVENTO_EXIGIDO_DESDE, cuando el
 *   botón ya existía; se mira el inicio real o, sin él, el cierre.
 * Devuelve `{ motivo, minutos?, umbral_min }` o null.
 *
 * Se calcula al leer, como las fotos de inicio tarde, y los cortes tienen que
 * ser los mismos que los de `SQL_REVISAR_FIN_EVENTO` (listado): «N minutos o
 * menos» en milisegundos frente a `<= fin_servicio_at + INTERVAL N MINUTE`.
 * Quién lo puede ver lo decide `veRevisionFinEvento`, no esta función.
 */
function marcarFinEventoEnBase(asig) {
  if (asig.estado !== 'finalizada' || !asig.finalizado_at) return null;
  // Solo personal (v43): no hay vuelta a base entre el fin del evento y el
  // cierre, así que «pegado» no dice nada (sí lo que se cerró solo o faltó)
  const sinBase = !!asig.solo_personal;
  const cierre = instanteUtc(asig.finalizado_at).getTime();
  // Con jornadas por día (v39) no hay fin del evento que echar de menos: se
  // revisa la jornada que se cerró sola (olvido del «Fin de jornada») y el
  // último «Fin de jornada» pegado al cierre, con el mismo umbral.
  if (asig.jornadas?.length) {
    if (asig.jornadas.some(j => j.cierre_auto)) {
      return { motivo: 'jornada_sola', umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
    }
    const fines = asig.jornadas.filter(j => j.fin_real_at).map(j => instanteUtc(j.fin_real_at).getTime());
    if (!fines.length || sinBase) return null;
    const diffJ = cierre - Math.max(...fines);
    if (diffJ > FIN_EVENTO_EN_BASE_MINUTOS * 60000) return null;
    return { motivo: 'pegado', minutos: Math.max(0, Math.floor(diffJ / 60000)), umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
  }
  if (!asig.fin_servicio_at) {
    const referencia = instanteUtc(asig.inicio_real_at || asig.finalizado_at).getTime();
    if (referencia < instanteUtc(FIN_EVENTO_EXIGIDO_DESDE).getTime()) return null;
    return { motivo: 'sin_fin', umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
  }
  if (sinBase) return null;
  const diffMs = cierre - instanteUtc(asig.fin_servicio_at).getTime();
  if (diffMs > FIN_EVENTO_EN_BASE_MINUTOS * 60000) return null;
  return { motivo: 'pegado', minutos: Math.max(0, Math.floor(diffMs / 60000)), umbral_min: FIN_EVENTO_EN_BASE_MINUTOS };
}

/** Los únicos roles que ven la marca: oficina, no el permiso MANAGE_TRABAJOS. */
const ROLES_REVISION_FIN_EVENTO = [ROLES.SUPERADMIN, ROLES.ADMINISTRADOR, ROLES.GESTOR];
const esDeRevision = (user) => ROLES_REVISION_FIN_EVENTO.some(r => hasRole(user, r));

/**
 * La marca de `marcarFinEventoEnBase` es para que la oficina revise a quien
 * se olvida del botón (decisión del usuario, 2026-10-11): **solo
 * administradores, gestores y superadmin, y nunca un coordinador del trabajo
 * ni quien va en la ambulancia**, aunque además tenga uno de esos roles (los
 * roles no son excluyentes). Va por rol y no por MANAGE_TRABAJOS a propósito:
 * un permiso dado a otro rol no debe abrirla. Por eso tampoco se pone en
 * `getAsignacionCompleta`, que devuelven también las acciones del técnico
 * (activar, fotos, cierre): solo la añade `getAsignacion`. `al.user_id`
 * cuenta como miembro, igual que el respaldo de rolEnAsignacion.
 */
function veRevisionFinEvento(user, asig) {
  return esDeRevision(user)
    && !rolEnAsignacion(asig, user.id)
    && asig.user_id !== user.id
    && !esCoordinador(asig, user.id);
}

/**
 * Lo mismo que `marcarFinEventoEnBase` + `veRevisionFinEvento` en SQL, para el
 * listado: 'pegado', 'sin_fin' o NULL (no hay que revisarla, o quien pregunta
 * va en ella o coordina su trabajo). El coordinador se mira sobre
 * `al.trabajo_id` y no con el JOIN a `trabajos`: el COUNT(*) del listado no lo
 * tiene y el filtro va en su WHERE. Parámetros: `paramsRevisarFinEvento`.
 * Solo se usa con `esDeRevision`. También lo usa `listTrabajos` (recuento por
 * trabajo), dentro de una subconsulta que llama `al` a la asignación.
 */
const SQL_REVISAR_FIN_EVENTO = `
  CASE WHEN al.estado = 'finalizada' AND al.finalizado_at IS NOT NULL
        AND al.user_id <> ?
        AND NOT EXISTS (SELECT 1 FROM asignacion_usuarios rv
                         WHERE rv.asignacion_id = al.id AND rv.user_id = ?)
        AND NOT EXISTS (SELECT 1 FROM trabajo_coordinadores rc
                         WHERE rc.trabajo_id = al.trabajo_id AND rc.user_id = ?)
       THEN CASE
         -- Jornadas por día (v39): la que se cerró sola, o el último fin
         -- pegado al cierre; nunca 'sin_fin' (no hay fin del evento)
         WHEN EXISTS (SELECT 1 FROM asignacion_jornadas rj WHERE rj.asignacion_id = al.id) THEN CASE
           WHEN EXISTS (SELECT 1 FROM asignacion_jornadas rj
                         WHERE rj.asignacion_id = al.id AND rj.cierre_auto = 1) THEN 'jornada_sola'
           WHEN al.solo_personal = 0
            AND al.finalizado_at <= (SELECT MAX(rj.fin_real_at) FROM asignacion_jornadas rj
                                      WHERE rj.asignacion_id = al.id) + INTERVAL ? MINUTE THEN 'pegado'
         END
         WHEN al.fin_servicio_at IS NULL
          AND COALESCE(al.inicio_real_at, al.finalizado_at) >= ? THEN 'sin_fin'
         -- Solo personal (v43): sin ambulancia no hay vuelta a base, y cerrar
         -- justo tras el evento es lo normal: no es «pegado»
         WHEN al.solo_personal = 0
          AND al.finalizado_at <= al.fin_servicio_at + INTERVAL ? MINUTE THEN 'pegado'
       END
  END`;
const paramsRevisarFinEvento = (userId) =>
  [userId, userId, userId, FIN_EVENTO_EN_BASE_MINUTOS, FIN_EVENTO_EXIGIDO_DESDE, FIN_EVENTO_EN_BASE_MINUTOS];

/**
 * Hasta cuándo estaba previsto el evento: su fin si el trabajo lo tiene
 * (v42) y, si no, el de la ambulancia. Con evento, el fin de la ambulancia
 * es la vuelta a base, y comparar con él pedía motivo en todo servicio que
 * acababa a su hora (el partido termina a las 12:00 y la ambulancia vuelve a
 * las 13:00). Espejo en el frontend: `finEventoPrevisto` de utils/trabajos.js.
 */
function finEventoPrevisto(asig) {
  return instanteUtc(asig.trabajo?.evento_fin || asig.fecha_fin);
}

/**
 * Saca las columnas `trabajo_*` de la fila a un objeto `trabajo` (o null si la
 * asignación es del modelo antiguo). Lo que ve todo el que va en la ambulancia
 * (decisión 1 del plan del trabajo padre): título, descripción, ubicación,
 * fechas y quién lo coordina. `trabajo_id` se queda en la fila. `coordinador`
 * es el principal; la lista entera (`coordinadores`, v35) la añade
 * `getAsignacionCompleta` con su propia consulta.
 */
function trabajoAparte(fila) {
  const {
    trabajo_identificador, trabajo_nombre, trabajo_descripcion, trabajo_ubicacion, trabajo_ubicacion_url,
    trabajo_tipo, trabajo_estado, trabajo_fecha_inicio, trabajo_fecha_fin, trabajo_evento_inicio, trabajo_evento_fin,
    trabajo_coordinador_id,
    trabajo_coordinador_nombre, trabajo_coordinador_apellidos, ...asig
  } = fila;
  asig.trabajo = asig.trabajo_id ? {
    id:            asig.trabajo_id,
    identificador: trabajo_identificador,
    nombre:        trabajo_nombre,
    descripcion:   trabajo_descripcion,
    ubicacion:     trabajo_ubicacion,
    ubicacion_url: trabajo_ubicacion_url,
    tipo:          trabajo_tipo,
    estado:        trabajo_estado,
    fecha_inicio:  trabajo_fecha_inicio,
    fecha_fin:     trabajo_fecha_fin,
    evento_inicio: trabajo_evento_inicio ?? null,
    evento_fin:    trabajo_evento_fin ?? null,
    coordinador:   trabajo_coordinador_id
      ? { id: trabajo_coordinador_id, nombre: trabajo_coordinador_nombre, apellidos: trabajo_coordinador_apellidos }
      : null,
  } : null;
  return asig;
}

// Helper: obtener asignación completa con relaciones
async function getAsignacionCompleta(id) {
  const [rows] = await query(
    `SELECT al.*,
            v.matricula, v.alias AS vehiculo_alias,
            v.kilometros_actuales AS vehiculo_km_actual,
            CONCAT(u.nombre,' ',u.apellidos) AS responsable_nombre,
            u.username AS responsable_username,
            CONCAT(c.nombre,' ',c.apellidos) AS creado_por_nombre,
            t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre,
            t.descripcion AS trabajo_descripcion, t.ubicacion AS trabajo_ubicacion,
            t.ubicacion_url AS trabajo_ubicacion_url,
            t.tipo AS trabajo_tipo, t.estado AS trabajo_estado,
            t.fecha_inicio AS trabajo_fecha_inicio, t.fecha_fin AS trabajo_fecha_fin,
            t.evento_inicio AS trabajo_evento_inicio, t.evento_fin AS trabajo_evento_fin,
            t.coordinador_user_id AS trabajo_coordinador_id,
            co.nombre AS trabajo_coordinador_nombre, co.apellidos AS trabajo_coordinador_apellidos,
            (SELECT COUNT(*) FROM asignacion_revisiones_material rm
              WHERE rm.asignacion_id = al.id) AS num_revisiones_material
     FROM asignaciones_libres al
     -- LEFT: una asignación de solo personal (v43) no tiene vehículo
     LEFT JOIN vehicles v ON al.vehicle_id = v.id
     JOIN users u    ON al.user_id    = u.id
     JOIN users c    ON al.created_by = c.id
     LEFT JOIN trabajos t ON t.id = al.trabajo_id
     LEFT JOIN users co   ON co.id = t.coordinador_user_id
     WHERE al.id = ? AND al.deleted_at IS NULL`,
    [id]
  );
  if (!rows.length) return null;

  const asig = trabajoAparte(rows[0]);
  asig.horario_propio = !!Number(asig.horario_propio);
  asig.solo_personal  = !!Number(asig.solo_personal);
  // Todos los coordinadores del trabajo (v35): cualquiera de ellos la ve entera.
  // Y sus jornadas por día (v39), que solo existen dentro de un trabajo. Las
  // dos consultas solo con trabajo: los tests antiguos encolan las respuestas
  // por orden y las asignaciones sin trabajo no las hacen.
  asig.jornadas = [];
  if (asig.trabajo) {
    asig.trabajo.coordinadores = await coordinadores.coordinadoresDe(asig.trabajo_id);
    asig.jornadas = await jornadasSrv.jornadasDe(id);
  }

  // Quién va en la asignación: responsables (activan, evidencian y cierran) y
  // personal (solo la ven). Ver v23 en migrations.js.
  const [miembros] = await query(
    `SELECT au.user_id, au.rol, au.orden,
            u.nombre, u.apellidos, u.username
     FROM asignacion_usuarios au
     JOIN users u ON au.user_id = u.id
     WHERE au.asignacion_id = ?
     ORDER BY au.orden ASC, au.created_at ASC`,
    [id]
  );
  const persona = m => ({ id: m.user_id, nombre: m.nombre, apellidos: m.apellidos, username: m.username });
  asig.responsables = (miembros || []).filter(m => m.rol === 'responsable').map(persona);
  asig.personal     = (miembros || []).filter(m => m.rol === 'personal').map(persona);

  // Evidencias subidas
  const [evidencias] = await query(
    `SELECT id, tipo_imagen, momento, image_url, created_at AS uploaded_at
     FROM vehicle_images
     WHERE asignacion_id = ?
     ORDER BY FIELD(momento,'inicio','fin','general'), created_at ASC`,
    [id]
  );

  // Incidencias registradas en esta asignación (para que admin/gestor puedan
  // leer lo que reportó el técnico, no solo crear nuevas).
  const [incidencias] = await query(
    `SELECT vi.id, vi.tipo, vi.gravedad, vi.descripcion, vi.estado,
            vi.created_at, vi.resuelto_at,
            vi.responsable_user_id,
            rep.id        AS reporter_id,
            rep.nombre    AS reporter_nombre,
            rep.apellidos AS reporter_apellidos,
            rsp.nombre    AS responsable_nombre,
            rsp.apellidos AS responsable_apellidos,
            res.id        AS resolutor_id,
            res.nombre    AS resolutor_nombre,
            res.apellidos AS resolutor_apellidos
     FROM vehicle_incidencias vi
     LEFT JOIN users rep ON vi.reported_by         = rep.id
     LEFT JOIN users rsp ON vi.responsable_user_id = rsp.id
     LEFT JOIN users res ON vi.resuelto_by         = res.id
     WHERE vi.asignacion_id = ?
     ORDER BY vi.created_at DESC`,
    [id]
  );

  // Comentarios aportados sobre esas incidencias (admin/gestor y responsable).
  const comentariosPorInc = new Map();
  if (incidencias.length) {
    const ids = incidencias.map(i => i.id);
    const [comRows] = await query(
      `SELECT c.id, c.incidencia_id, c.comentario, c.created_at,
              u.id AS autor_id, u.nombre AS autor_nombre, u.apellidos AS autor_apellidos
       FROM incidencia_comentarios c
       LEFT JOIN users u ON c.user_id = u.id
       WHERE c.incidencia_id IN (${ids.map(() => '?').join(',')})
       ORDER BY c.created_at ASC, c.id ASC`,
      ids
    );
    for (const r of comRows) {
      if (!comentariosPorInc.has(r.incidencia_id)) comentariosPorInc.set(r.incidencia_id, []);
      comentariosPorInc.get(r.incidencia_id).push({
        id:         r.id,
        comentario: r.comentario,
        created_at: r.created_at,
        autor: r.autor_id
          ? { id: r.autor_id, nombre: r.autor_nombre, apellidos: r.autor_apellidos }
          : null,
      });
    }
  }

  asig.evidencias  = evidencias;
  asig.fotos_inicio_tarde = marcarFotosInicioTarde(asig, evidencias);
  asig.incidencias = incidencias.map(r => ({
    id:          r.id,
    tipo:        r.tipo,
    gravedad:    r.gravedad,
    descripcion: r.descripcion,
    estado:      r.estado,
    created_at:  r.created_at,
    resuelto_at: r.resuelto_at,
    responsable: r.responsable_user_id
      ? { id: r.responsable_user_id, nombre: r.responsable_nombre, apellidos: r.responsable_apellidos }
      : null,
    reportado_por: r.reporter_id
      ? { id: r.reporter_id, nombre: r.reporter_nombre, apellidos: r.reporter_apellidos }
      : null,
    resuelto_por: r.resolutor_id
      ? { id: r.resolutor_id, nombre: r.resolutor_nombre, apellidos: r.resolutor_apellidos }
      : null,
    comentarios: comentariosPorInc.get(r.id) || [],
  }));

  // Revisión de material (v50). Solo se consulta si ya hay alguna (el COUNT va
  // en la primera fila): una consulta incondicional descolocaría la cola de
  // respuestas de los tests, que las encolan por orden.
  const numRevisiones = Number(asig.num_revisiones_material) || 0;
  delete asig.num_revisiones_material;
  const revisiones = numRevisiones > 0
    ? await revisionMaterial.revisionesDe(id)
    : { inicio: null, fin: null };
  asig.revision_material_exenta = !!Number(asig.revision_material_exenta);
  asig.revision_material = {
    exigida: revisionMaterial.exigeRevision(asig),
    exenta:  asig.revision_material_exenta,
    inicio:  revisiones.inicio,
    fin:     revisiones.fin,
  };
  asig.revision_material.inicio_pendiente = revisionMaterial.revisionInicioPendiente(asig);

  asig.progreso = await getProgreso(id, asig.solo_personal);

  return asig;
}

// ============================================================
// Helpers: quién va en la asignación
// ============================================================

/**
 * Papel de un usuario en una asignación ya cargada con getAsignacionCompleta:
 * 'responsable', 'personal' o null. Es la ÚNICA regla de acceso para quien no
 * gestiona: ver pide ser miembro; activar, evidenciar y cerrar piden ser
 * responsable.
 */
function rolEnAsignacion(asig, userId) {
  const responsables = asig.responsables || [];
  const personal     = asig.personal     || [];
  if (responsables.some(r => r.id === userId)) return 'responsable';
  if (personal.some(p => p.id === userId))     return 'personal';
  // Red de seguridad: una fila sin miembros (no debería existir tras v23)
  // sigue funcionando con el responsable principal.
  if (!responsables.length && asig.user_id === userId) return 'responsable';
  return null;
}

/**
 * ¿Es uno de los coordinadores del trabajo de esta asignación (v35: todos
 * cuentan, no solo el principal)? Ve la asignación entera (D2), pero serlo
 * no le deja operarla: activar, fotos y cierre siguen pidiendo ser
 * responsable o gestionar trabajos.
 */
function esCoordinador(asig, userId) {
  return (asig?.trabajo?.coordinadores || []).some(c => c.id === userId);
}

/**
 * ¿Puede operar la asignación (inicio, llegada, jornadas, fin, cierre)?
 * Gestión y sus responsables, como siempre. En una de solo personal (v43)
 * también cualquier coordinador de su trabajo (decisión del usuario,
 * 2026-11-07: «horas en global, activa y finaliza el coordinador»). En una
 * ambulancia, no: el coordinador la ve entera pero no la opera (D2).
 */
function puedeOperar(asig, user) {
  if (hasPermission(user, PERMISSIONS.MANAGE_TRABAJOS)) return true;
  if (rolEnAsignacion(asig, user.id) === 'responsable') return true;
  return !!asig?.solo_personal && esCoordinador(asig, user.id);
}

const MSG_SOLO_PERSONAL_SIN_VEHICULO = 'Esta asignación es solo de personal: no lleva ambulancia';

// ============================================================
// Helpers: la asignación dentro de su trabajo (v33)
// ============================================================

/**
 * El trabajo al que se quiere colgar una ambulancia. `abierto` es falso si ya
 * lo cerró el coordinador: entonces no admite ambulancias nuevas. `v25` dice
 * si lleva vehículos del modelo anterior (trabajo_vehiculos): con una
 * asignación dentro, su estado pasaría a calcularse por ella y ya no se podría
 * cerrar por ninguna vía.
 */
async function cargarTrabajo(trabajoId) {
  const [rows] = await query(
    `SELECT t.id, t.nombre, t.estado, t.fecha_inicio, t.fecha_fin,
            EXISTS (SELECT 1 FROM trabajo_vehiculos tv WHERE tv.trabajo_id = t.id) AS v25
     FROM trabajos t WHERE t.id = ? AND t.deleted_at IS NULL`,
    [trabajoId]
  );
  if (!rows.length) return null;
  return { ...rows[0], v25: !!Number(rows[0].v25), abierto: !estadoTrabajo.CERRADOS.includes(rows[0].estado) };
}

const MSG_TRABAJO_V25 = 'Es un trabajo del modelo anterior: no admite ambulancias nuevas';

/**
 * D5: la misma ambulancia no va dos veces en un trabajo. Cuentan las
 * asignaciones vivas: una cancelada o borrada deja volver a ponerla. Se mira
 * en el controlador y no con un UNIQUE porque el borrado es lógico y la
 * cancelada debe poder convivir con la nueva.
 */
async function vehiculoYaEnTrabajo(trabajoId, vehicleId, excluirId = 0) {
  const [rows] = await query(
    `SELECT id FROM asignaciones_libres
     WHERE trabajo_id = ? AND vehicle_id = ? AND id <> ?
       AND deleted_at IS NULL AND estado <> 'cancelada'
     LIMIT 1`,
    [trabajoId, vehicleId, excluirId]
  );
  return rows.length > 0;
}

/**
 * D4: las fechas de una ambulancia pueden salirse de las del trabajo (llega
 * antes a montar, se queda a recoger). Es un AVISO para quien asigna, como
 * los solapes de personas; no bloquea.
 */
function fueraDelTrabajo(trabajo, fechaInicio, fechaFin) {
  if (!trabajo) return false;
  return instanteUtc(fechaInicio) < instanteUtc(trabajo.fecha_inicio)
      || instanteUtc(fechaFin)    > instanteUtc(trabajo.fecha_fin);
}

/**
 * Inserta una asignación con sus miembros. La usan `createAsignacion` y el alta
 * de un trabajo con su primera ambulancia (`trabajos.controller`), que la
 * necesita dentro de su propia transacción (D6). No sincroniza el estado del
 * trabajo: lo hace quien llama, una vez, al final.
 */
async function insertarAsignacion(conn, datos, creadoPor) {
  const { trabajo_id = null, vehicle_id, responsables, personal = [],
          fecha_inicio, fecha_fin, km_inicio, notas, horario_propio = false, solo_personal = false } = datos;
  // Solo personal (v43): sin vehículo ni km, nunca a medias
  const [result] = await conn.execute(
    `INSERT INTO asignaciones_libres
       (vehicle_id, user_id, created_by, fecha_inicio, fecha_fin, km_inicio, notas, solo_personal, trabajo_id, horario_propio)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [solo_personal ? null : vehicle_id, responsables[0], creadoPor, fecha_inicio, fecha_fin,
     solo_personal ? null : (km_inicio || null), notas || null, solo_personal ? 1 : 0, trabajo_id, horario_propio ? 1 : 0]
  );
  await guardarMiembros(conn, result.insertId, responsables, personal);
  return result.insertId;
}

/** Lista de ids enteros de un campo del body, o undefined si no viene. */
function idsDe(valor) {
  if (valor === undefined || valor === null) return undefined;
  const lista = Array.isArray(valor) ? valor : [valor];
  return lista.map(v => Number(v));
}

/**
 * Normaliza los miembros del body. Acepta el formato nuevo
 * (`responsables: [ids]`, `personal: [ids]`) y el viejo (`user_id` suelto),
 * que sigue mandando el frontend anterior hasta que se sube el nuevo: el
 * frontend va en otro hosting y se sube a mano.
 *
 * @returns {{responsables?: number[], personal?: number[], error?: string}}
 */
function leerMiembros(body) {
  const responsables = idsDe(body.responsables) ?? idsDe(body.user_id);
  const personal     = idsDe(body.personal);

  const todos = [...(responsables || []), ...(personal || [])];
  if (todos.some(id => !Number.isInteger(id) || id < 1)) {
    return { error: 'Los usuarios de la asignación deben ser ids válidos' };
  }
  if (responsables !== undefined && responsables.length === 0) {
    return { error: 'La asignación necesita al menos un responsable' };
  }
  if (new Set(todos).size !== todos.length) {
    return { error: 'La misma persona no puede figurar dos veces en la asignación' };
  }
  return { responsables, personal };
}

/**
 * Comprueba que los ids existen y están activos. Devuelve los que no.
 * `yaMiembros` se salta: quien ya iba en la asignación no bloquea una edición
 * aunque desde entonces lo hayan dado de baja.
 */
async function usuariosNoValidos(ids, yaMiembros = []) {
  const nuevos = ids.filter(id => !yaMiembros.includes(id));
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

/** Reescribe los miembros de una asignación y sincroniza el responsable principal. */
async function guardarMiembros(conn, asignacionId, responsables, personal) {
  await conn.execute('DELETE FROM asignacion_usuarios WHERE asignacion_id = ?', [asignacionId]);
  const filas = [
    ...responsables.map((id, i) => [asignacionId, id, 'responsable', i]),
    ...personal.map((id, i)     => [asignacionId, id, 'personal', i]),
  ];
  await conn.execute(
    `INSERT INTO asignacion_usuarios (asignacion_id, user_id, rol, orden)
     VALUES ${filas.map(() => '(?, ?, ?, ?)').join(', ')}`,
    filas.flat()
  );
  // El principal (el primero) sigue en asignaciones_libres.user_id: lo leen
  // flota, los avisos y el frontend anterior.
  await conn.execute('UPDATE asignaciones_libres SET user_id = ? WHERE id = ?',
    [responsables[0], asignacionId]);
}

/**
 * Otras asignaciones abiertas de estas personas que se pisan en fechas con
 * [inicio, fin). Es un AVISO: no bloquea el guardado, solo se devuelve para
 * que quien asigna lo sepa.
 */
async function buscarSolapes(userIds, fechaInicio, fechaFin, excluirId = 0) {
  if (!userIds.length) return [];
  const [rows] = await query(
    `SELECT au.user_id, CONCAT(u.nombre,' ',u.apellidos) AS nombre,
            al.id AS asignacion_id, al.fecha_inicio, al.fecha_fin,
            al.solo_personal, v.matricula, v.alias AS vehiculo_alias
     FROM asignacion_usuarios au
     JOIN asignaciones_libres al ON au.asignacion_id = al.id
     JOIN users u                ON au.user_id = u.id
     LEFT JOIN vehicles v        ON al.vehicle_id = v.id
     WHERE au.user_id IN (${userIds.map(() => '?').join(',')})
       AND al.id <> ?
       AND al.deleted_at IS NULL
       AND al.estado IN ('programada','activa')
       AND al.fecha_inicio < ? AND al.fecha_fin > ?
     ORDER BY al.fecha_inicio ASC`,
    // instanteUtc y no new Date: desde createAsignacion llegan los textos
    // del body, UTC sin zona, y new Date los leería en hora española.
    [...userIds, excluirId, instanteUtc(fechaFin), instanteUtc(fechaInicio)]
  );
  return rows || [];
}

/**
 * Lo mismo que buscarSolapes, pero para la ambulancia: otras asignaciones
 * abiertas y vehículos de trabajos sin cerrar que la usan en [inicio, fin).
 * También es solo un AVISO: a veces se encadenan servicios y la hora de fin
 * prevista no es la real.
 */
async function buscarVehiculoOcupado(vehicleId, fechaInicio, fechaFin, excluirId = 0) {
  if (!vehicleId) return [];
  const fin = instanteUtc(fechaFin), inicio = instanteUtc(fechaInicio);
  const [rows] = await query(
    `SELECT 'asignacion' AS origen, al.id, NULL AS nombre, al.fecha_inicio, al.fecha_fin
     FROM asignaciones_libres al
     WHERE al.vehicle_id = ? AND al.id <> ?
       AND al.deleted_at IS NULL
       AND al.estado IN ('programada','activa')
       AND al.fecha_inicio < ? AND al.fecha_fin > ?
     UNION ALL
     SELECT 'trabajo' AS origen, t.id, t.nombre, t.fecha_inicio, t.fecha_fin
     FROM trabajo_vehiculos tv
     JOIN trabajos t ON t.id = tv.trabajo_id
     WHERE tv.vehicle_id = ?
       AND t.deleted_at IS NULL
       AND tv.estado IN ('programado','activo')
       AND t.fecha_inicio < ? AND t.fecha_fin > ?
     ORDER BY fecha_inicio ASC`,
    [vehicleId, excluirId, fin, inicio, vehicleId, fin, inicio]
  );
  return rows || [];
}

/**
 * Lo que impide pulsar «Inicio de la asignación» con esta ambulancia: otra
 * asignación viva con el mismo vehículo que ya está iniciada y sin cerrar (la
 * ambulancia está en la calle) o que lo tiene a la misma hora (doble reserva:
 * una de las dos sobra o lleva la ambulancia equivocada). Al planificar es
 * solo aviso (`buscarVehiculoOcupado`); al iniciar, bloqueo: es el último
 * momento en que alguien puede darse cuenta antes de salir de base. Caso real
 * (2026-10-30): una ambulancia estaba a la misma hora en dos trabajos
 * duplicados y se inició la que no tocaba.
 *
 * «En marcha» cuenta solo hasta su fin previsto: una que se quedó sin cerrar
 * (eso ya lo marca «Sin cerrar») no puede dejar la ambulancia bloqueada al día
 * siguiente, y cerrarla exige sus fotos de fin, que quizá nadie puede hacer.
 */
async function ambulanciaEnOtroServicio(asig) {
  const [rows] = await query(
    `SELECT al.id, al.inicio_real_at,
            t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre
     FROM asignaciones_libres al
     LEFT JOIN trabajos t ON t.id = al.trabajo_id
     WHERE al.vehicle_id = ? AND al.id <> ?
       AND al.deleted_at IS NULL
       AND al.estado IN ('programada','activa')
       AND ((al.inicio_real_at IS NOT NULL AND al.finalizado_at IS NULL AND al.fecha_fin > ?)
            OR (al.fecha_inicio < ? AND al.fecha_fin > ?))
     ORDER BY al.inicio_real_at IS NULL, al.fecha_inicio
     LIMIT 1`,
    [asig.vehicle_id, asig.id, ahora(), asig.fecha_fin, asig.fecha_inicio]
  );
  return (rows || [])[0] || null;
}

function textoAmbulanciaEnOtroServicio(asig, otra) {
  const ambulancia = asig.vehiculo_alias || asig.matricula;
  const donde = otra.trabajo_identificador
    ? `el trabajo ${otra.trabajo_identificador} «${otra.trabajo_nombre}»`
    : `la asignación #${otra.id}`;
  const como = otra.inicio_real_at ? 'ya está en marcha' : 'también está asignada a la misma hora';
  return `No se puede iniciar: la ${ambulancia} ${como} en ${donde}. ` +
    'Comprueba que es la ambulancia que te toca y avisa a la oficina para que lo corrija.';
}

// ============================================================
// GET /asignaciones
// ============================================================

/**
 * Orden del listado: arriba lo que toca ahora, abajo lo que ya no.
 *
 * 1. Las cerradas (finalizada/cancelada) van al final, siempre: ya no hay
 *    nada que hacer con ellas.
 * 2. Las `activa` encabezan las abiertas: son las que están pasando.
 * 3. El resto por `fecha_inicio` ASC — la más próxima a activarse arriba del
 *    todo y la que más queda, abajo.
 * 4. Entre las cerradas, la que se cerró más tarde primero: ahí lo último que
 *    pasó es lo que se viene a mirar. `finalizado_at` solo lo sella
 *    `finalizarAsignacion`, así que una **cancelada** no lo tiene y cae en el
 *    `fecha_fin` del COALESCE.
 *
 * El criterio 2 parece redundante —el cron activa cada asignación en cuanto
 * llega su `fecha_inicio`, así que lo normal es que una `activa` ya tenga
 * fecha pasada y suba sola— pero NO lo es: `activarAsignacion` no comprueba el
 * reloj. Un responsable que pulsa «Inicio de la asignación» antes de la hora deja
 * una `activa` con `fecha_inicio` futura, y sin este criterio el servicio que
 * está EN CURSO se hundía por debajo de las que aún no han empezado.
 *
 * El `CASE` del criterio 3 deja las cerradas a NULL para que empaten entre
 * ellas y las desempate el 4. `al.id` cierra el orden: sin un criterio único,
 * dos filas con la misma fecha pueden cambiar de sitio entre páginas y
 * repetirse o perderse en la paginación.
 */
const ORDEN_LISTADO = `
  CASE WHEN al.estado IN ('finalizada','cancelada') THEN 1 ELSE 0 END ASC,
  CASE WHEN al.estado = 'activa' THEN 0 ELSE 1 END ASC,
  CASE WHEN al.estado IN ('finalizada','cancelada') THEN NULL ELSE al.fecha_inicio END ASC,
  COALESCE(al.finalizado_at, al.fecha_fin) DESC,
  al.id DESC`;

async function listAsignaciones(req, res, next) {
  try {
    const canManage = hasPermission(req.user, PERMISSIONS.MANAGE_TRABAJOS);
    const page   = Math.max(1, parseInt(req.query.page)  || PAGINATION.DEFAULT_PAGE);
    const limit  = Math.max(1, Math.min(parseInt(req.query.limit) || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT));
    const offset = (page - 1) * limit;
    const estado = req.query.estado || null;

    const whereParts = ['al.deleted_at IS NULL'];
    const params     = [];

    // Operacionales solo ven aquellas en las que van, como responsable o
    // como personal. `al.user_id` (el responsable principal) va de respaldo,
    // igual que en rolEnAsignacion: una fila insertada sin miembros —el seed
    // local lo hacía— no puede desaparecerle a su propio responsable.
    if (!canManage) {
      whereParts.push(`(al.user_id = ? OR EXISTS (SELECT 1 FROM asignacion_usuarios au
                               WHERE au.asignacion_id = al.id AND au.user_id = ?))`);
      params.push(req.user.id, req.user.id);
    }

    if (estado) {
      whereParts.push('al.estado = ?');
      params.push(estado);
    }

    // `?revisar=fin_evento`: solo las marcadas para revisión (fin del evento
    // pegado al cierre o sin pulsar). Es de la oficina; a otro no le filtra.
    const revision = esDeRevision(req.user);
    if (revision && req.query.revisar === 'fin_evento') {
      whereParts.push(`(${SQL_REVISAR_FIN_EVENTO}) IS NOT NULL`);
      params.push(...paramsRevisarFinEvento(req.user.id));
    }

    // Filtro por trabajo (D9): `?trabajo_id=N`, o `sin` para las del modelo
    // antiguo, que no tienen.
    const trabajoFiltro = req.query.trabajo_id;
    if (trabajoFiltro === 'sin') {
      whereParts.push('al.trabajo_id IS NULL');
    } else if (parseInt(trabajoFiltro) > 0) {
      whereParts.push('al.trabajo_id = ?');
      params.push(parseInt(trabajoFiltro));
    }

    const where = 'WHERE ' + whereParts.join(' AND ');

    const [countRows] = await query(
      `SELECT COUNT(*) AS total FROM asignaciones_libres al ${where}`,
      params
    );
    const total = countRows[0].total;

    const [rows] = await query(
      `SELECT al.id, al.vehicle_id, al.solo_personal, al.user_id, al.fecha_inicio, al.fecha_fin,
              al.estado, al.inicio_real_at, al.llegada_servicio_at, al.fin_servicio_at, al.km_inicio, al.km_fin, al.notas, al.created_at,
              al.trabajo_id, t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre,
              t.estado AS trabajo_estado,
              v.matricula, v.alias AS vehiculo_alias,
              v.kilometros_actuales AS vehiculo_km_actual,
              CONCAT(u.nombre,' ',u.apellidos) AS responsable_nombre,
              u.username AS responsable_username,
              (SELECT GROUP_CONCAT(CONCAT(ru.nombre,' ',ru.apellidos) ORDER BY ra.orden SEPARATOR ', ')
                 FROM asignacion_usuarios ra JOIN users ru ON ra.user_id = ru.id
                WHERE ra.asignacion_id = al.id AND ra.rol = 'responsable') AS responsables_nombres,
              (SELECT GROUP_CONCAT(CONCAT(pu.nombre,' ',pu.apellidos) ORDER BY pa.orden SEPARATOR ', ')
                 FROM asignacion_usuarios pa JOIN users pu ON pa.user_id = pu.id
                WHERE pa.asignacion_id = al.id AND pa.rol = 'personal') AS personal_nombres,
              (SELECT ma.rol FROM asignacion_usuarios ma
                WHERE ma.asignacion_id = al.id AND ma.user_id = ?) AS mi_rol,
              -- Fotos de inicio subidas tarde: mismo corte que
              -- marcarFotosInicioTarde en la ficha (ver ahí el porqué).
              (SELECT COUNT(*) FROM vehicle_images ti
                WHERE ti.asignacion_id = al.id AND ti.momento = 'inicio'
                  AND al.inicio_real_at IS NOT NULL
                  AND ti.created_at > al.inicio_real_at + INTERVAL ? MINUTE) AS fotos_inicio_tarde,
              -- Material que faltaba en la revisión de inicio y/o fin (v50).
              -- Sin parámetros: no descoloca los parámetros de arriba.
              (SELECT SUM(rm.faltan) FROM asignacion_revisiones_material rm
                WHERE rm.asignacion_id = al.id AND rm.repuesto_at IS NULL) AS material_faltas,
              -- 'pegado' / 'sin_fin' si hay que revisarla (marcarFinEventoEnBase);
              -- NULL para quien no es de la oficina (veRevisionFinEvento).
              ${revision ? SQL_REVISAR_FIN_EVENTO : 'NULL'} AS revisar_fin_evento
       FROM asignaciones_libres al
       LEFT JOIN vehicles v ON al.vehicle_id = v.id   -- solo personal (v43): sin vehículo
       JOIN users u    ON al.user_id    = u.id
       LEFT JOIN trabajos t ON t.id = al.trabajo_id
       ${where}
       ORDER BY ${ORDEN_LISTADO}
       LIMIT ? OFFSET ?`,
      [req.user.id, FOTOS_INICIO_TARDE_MINUTOS,
       ...(revision ? paramsRevisarFinEvento(req.user.id) : []), ...params, limit, offset]
    );

    return paginated(res, { data: rows, total, page, limit });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /asignaciones/alarmas
// ============================================================
/**
 * Asignaciones con la alarma de «sin iniciar» sonando (ver
 * `vigilancia.listarAlarmasSinIniciar`). Solo gestión: la ruta exige
 * MANAGE_TRABAJOS, los mismos que reciben el push.
 */
async function listAlarmas(req, res, next) {
  try {
    const filas = await vigilancia.listarAlarmasSinIniciar({ excluirUserId: req.user.id });
    return success(res, filas);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /asignaciones/:id
// ============================================================
async function getAsignacion(req, res, next) {
  try {
    const canManage = hasPermission(req.user, PERMISSIONS.MANAGE_TRABAJOS);
    const asig = await getAsignacionCompleta(req.params.id);

    if (!asig) return notFound(res, 'Asignación');

    // Operacionales solo ven aquellas en las que van (responsable o personal),
    // y cualquier coordinador de su trabajo las ve todas (D2).
    if (!canManage && !rolEnAsignacion(asig, req.user.id) && !esCoordinador(asig, req.user.id)) {
      return forbidden(res, 'No tienes acceso a esta asignación');
    }

    if (veRevisionFinEvento(req.user, asig)) asig.revisar_fin_evento = marcarFinEventoEnBase(asig);

    return success(res, asig);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones
// ============================================================
async function createAsignacion(req, res, next) {
  try {
    const { vehicle_id, fecha_inicio, fecha_fin, km_inicio, notas } = req.body;
    // Solo personal (v43): sin ambulancia, y solo dentro de un trabajo
    const soloPersonal = req.body.solo_personal === true;

    const miembros = leerMiembros(req.body);
    if (miembros.error) return error(res, miembros.error, 400);
    if (!miembros.responsables) return error(res, 'La asignación necesita al menos un responsable', 400);
    const responsables = miembros.responsables;
    const personal     = miembros.personal || [];

    if (soloPersonal) {
      if (vehicle_id != null) return error(res, 'Una asignación de solo personal no lleva ambulancia', 400);
      if (km_inicio != null) return error(res, 'Una asignación de solo personal no lleva km', 400);
      if (!req.body.trabajo_id) return error(res, 'Una asignación de solo personal tiene que ir en un trabajo', 400);
    } else {
      if (!vehicle_id) return error(res, 'vehicle_id requerido', 400);
      // Validar que vehículo existe
      const [veh] = await query('SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicle_id]);
      if (!veh.length) return notFound(res, 'Vehículo');
    }

    // Validar que los usuarios existen y están activos
    if ((await usuariosNoValidos([...responsables, ...personal])).length) {
      return notFound(res, 'Usuario');
    }

    // Validar fechas
    if (instanteUtc(fecha_fin) <= instanteUtc(fecha_inicio)) {
      return error(res, 'fecha_fin debe ser posterior a fecha_inicio', 400);
    }

    // La ambulancia dentro de su trabajo (v33). Opcional hasta la fase 8, que
    // va DESPUÉS de encender menu_trabajos: con el flag apagado, el alta
    // suelta de AsignacionList no lo manda (MAPA_CODIGO.md §7).
    const trabajoId = req.body.trabajo_id ? Number(req.body.trabajo_id) : null;
    let trabajo = null;
    if (trabajoId) {
      trabajo = await cargarTrabajo(trabajoId);
      if (!trabajo) return notFound(res, 'Trabajo');
      if (!trabajo.abierto) return error(res, 'El trabajo ya está cerrado: no admite más ambulancias', 400);
      if (trabajo.v25) return error(res, MSG_TRABAJO_V25, 400);
      // D5 es de ambulancias: puede haber varios grupos de solo personal
      if (!soloPersonal && await vehiculoYaEnTrabajo(trabajoId, vehicle_id)) {
        return error(res, 'Esa ambulancia ya va en este trabajo', 400);
      }
    }

    // Jornadas por día (v39): con `horario`, las suyas propias; sin él, las
    // del trabajo que caen en sus fechas. Solo dentro de un trabajo.
    const { horario, error: errHor } = jornadasSrv.leerHorario(req.body.horario, { fecha_inicio, fecha_fin });
    if (errHor) return error(res, errHor, 400);
    if (horario !== undefined && !trabajoId) {
      return error(res, 'El horario por días solo existe en una ambulancia de un trabajo', 400);
    }

    const asignacionId = await transaction(async (conn) => {
      const id = await insertarAsignacion(conn, {
        trabajo_id: trabajoId, vehicle_id, responsables, personal, solo_personal: soloPersonal,
        fecha_inicio, fecha_fin, km_inicio, notas, horario_propio: horario !== undefined,
      }, req.user.id);
      if (horario !== undefined) await jornadasSrv.aplicarJornadas(conn, id, horario);
      // Una ambulancia nueva puede devolver a «activo» un trabajo pendiente
      // de cierre, o dejarlo programado si es la primera.
      if (trabajoId) await estadoTrabajo.sincronizarEstadoTrabajo(conn, trabajoId);
      // Heredar el horario DESPUÉS de sincronizar: lee la plantilla con una
      // lectura plana, y antes del bloqueo del trabajo fijaría la foto de
      // REPEATABLE READ con la que se calcula su estado (revisión 2026-10-18)
      if (horario === undefined && trabajoId) {
        await jornadasSrv.heredarDelTrabajo(conn, id, trabajoId, fecha_inicio, fecha_fin);
      }
      return id;
    });

    const asig    = await getAsignacionCompleta(asignacionId);
    const solapes = await buscarSolapes([...responsables, ...personal], fecha_inicio, fecha_fin, asignacionId);
    const vehiculo_ocupado = soloPersonal ? []
      : await buscarVehiculoOcupado(vehicle_id, fecha_inicio, fecha_fin, asignacionId);

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_asignacion',
      entityType: 'asignacion', entityId: asig.id,
      details:  {
        vehiculo:     asig.matricula,
        ...(soloPersonal && { solo_personal: true }),
        responsable:  asig.responsable_username,
        responsables: asig.responsables.map(r => r.username),
        personal:     asig.personal.map(p => p.username),
      },
      ip: req.ip,
    });
    // Sin await: el aviso no retrasa la respuesta ni puede tumbarla.
    avisos.avisarAsignacionNueva(asig, [...responsables, ...personal], { asignadoPor: req.user.id });
    return created(res, {
      ...asig, solapes, vehiculo_ocupado,
      fuera_del_trabajo: fueraDelTrabajo(trabajo, fecha_inicio, fecha_fin),
    }, 'Asignación creada correctamente');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// PUT /asignaciones/:id
// ============================================================
// Qué ha cambiado entre dos lecturas de getAsignacionCompleta, para la
// auditoría: { campo: { antes, despues } }. Fechas como ISO para comparar el
// instante y no el objeto; miembros como lista de usernames.
function cambiosAsignacion(antes, despues) {
  const iso = v => (v == null ? null : new Date(v).toISOString());
  const nombres = lista => (lista || []).map(m => m.username);
  const campos = {
    vehiculo:     [a => a.matricula],
    trabajo:      [a => a.trabajo_id ?? null],
    fecha_inicio: [a => iso(a.fecha_inicio)],
    fecha_fin:    [a => iso(a.fecha_fin)],
    km_inicio:    [a => a.km_inicio ?? null],
    notas:        [a => a.notas || null],
    estado:       [a => a.estado],
    responsables: [a => nombres(a.responsables)],
    personal:     [a => nombres(a.personal)],
    horario_propio: [a => !!a.horario_propio],
    horario:      [a => jornadasSrv.resumenHorario(a.jornadas)],
  };
  const cambios = {};
  for (const [campo, [leer]] of Object.entries(campos)) {
    const a = leer(antes);
    const d = leer(despues);
    if (JSON.stringify(a) !== JSON.stringify(d)) cambios[campo] = { antes: a, despues: d };
  }
  return cambios;
}

// El UPDATE no tocó la fila porque, entre leerla y escribir, apareció la
// primera foto o incidencia. Se lanza dentro de la transacción para deshacer
// también los miembros de esa misma edición.
class VehiculoConEvidencia extends Error {}
// Igual, con «Volver a programada»: entre leerla y escribir el técnico pulsó
// «Inicio» o subió la primera foto.
class EmpezoEnMedio extends Error {}

/**
 * ¿Ha empezado de verdad el servicio de esta ambulancia? Una `activa` no
 * basta: el cron la activa a su hora sin que nadie haga nada (2026-10-16,
 * TRB-2026-0040: se creó con la hora de inicio ya pasada y se activó al
 * minuto). Empezar es haber dejado alguna prueba: un paso pulsado, una foto
 * o una incidencia. Sin ninguna, devolverla a `programada` no borra nada del
 * servicio. Vale con la fila de `getAsignacionCompleta` (`evidencias` e
 * `incidencias` como listas) o con la de `leerAsignacionesDelTrabajo`
 * (`num_evidencias`, `num_incidencias`). `SQL_SIN_EMPEZAR` es la misma regla
 * para el WHERE, por la carrera con el técnico.
 */
function haEmpezado(a) {
  // Una fila que no trae ni la cuenta ni la lista no dice que no haya fotos:
  // se da por empezada, que es el lado seguro (revisión del 2026-10-16)
  const hay = (num, lista) => ((num == null && !Array.isArray(lista))
    ? true : Number(num ?? lista.length) > 0);
  return !!(a.inicio_real_at || a.llegada_servicio_at || a.fin_servicio_at || a.finalizado_at
    || hay(a.num_evidencias, a.evidencias)
    || hay(a.num_incidencias, a.incidencias));
}

/**
 * Hasta dónde hay que mirar para que la vuelta a programada valga: una hora
 * de inicio a menos de esto la reactivaría el cron (cada minuto) casi en el
 * acto, con un segundo push de «activada» (revisión del 2026-10-16). Se
 * compara contra `ahora + margen`, en JS y en el WHERE con el mismo valor.
 */
const MARGEN_VUELTA_PROGRAMADA_MS = 2 * 60 * 1000;
const limiteVueltaProgramada = (instante = ahora()) =>
  new Date(instante.getTime() + MARGEN_VUELTA_PROGRAMADA_MS);
const SQL_SIN_EMPEZAR = `inicio_real_at IS NULL AND llegada_servicio_at IS NULL
   AND fin_servicio_at IS NULL AND finalizado_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM vehicle_images     WHERE asignacion_id = asignaciones_libres.id)
   AND NOT EXISTS (SELECT 1 FROM vehicle_incidencias WHERE asignacion_id = asignaciones_libres.id)`;

/** «UVI-04 (7740MZB)», o la matrícula sola si no tiene nombre. */
const nombreAmbulancia = (a) =>
  (Number(a.solo_personal) ? '«Solo personal»'
    : a.vehiculo_alias ? `${a.vehiculo_alias} (${a.matricula})` : a.matricula);

/**
 * Por qué una ambulancia con la hora de inicio ya pasada no puede volver a
 * `programada`: el cron (server.js, cada minuto) activa toda `programada` con
 * `fecha_inicio <= ahora`, así que la volvería a activar enseguida. Lo que hay
 * que arreglar es la hora; al ponerla futura, `updateAsignacion` la devuelve
 * sola a programada.
 */
function textoHoraPasada(asigs) {
  const una = asigs.length === 1;
  const cuales = asigs.map(a => `${nombreAmbulancia(a)}, el ${diaYHoraEnEspana(instanteUtc(a.fecha_inicio))}`);
  const lista = cuales.length > 1
    ? `${cuales.slice(0, -1).join('; ')} y ${cuales[cuales.length - 1]}` : cuales[0];
  return una
    ? `La hora de inicio de ${lista}, ya ha pasado o está a punto: si vuelve a programada, el sistema la activará otra vez ` +
      'en un minuto. Ponle una hora de inicio futura con «Editar» en la ficha de la ambulancia: al guardarla, ' +
      'vuelve sola a programada.'
    : `Las horas de inicio de estas ambulancias ya han pasado o están a punto (${lista}): si vuelven a programada, el ` +
      'sistema las activará otra vez en un minuto. Ponle a cada una una hora de inicio futura con «Editar» ' +
      'en su ficha: al guardarla, vuelve sola a programada.';
}

async function updateAsignacion(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede editar una asignación en estado "${asig.estado}"`, 400);
    }

    const { vehicle_id, fecha_inicio, fecha_fin, km_inicio, notas, estado } = req.body;

    const miembros = leerMiembros(req.body);
    if (miembros.error) return error(res, miembros.error, 400);
    const cambiaMiembros = miembros.responsables !== undefined || miembros.personal !== undefined;

    // Lo que no venga se conserva. El frontend anterior manda `user_id` en
    // TODO PUT, lo haya tocado o no: tomarlo como la lista completa recortaría
    // a un solo responsable una asignación que tenga varios. Con el formato
    // viejo solo se cambia el PRINCIPAL y el resto de responsables se queda.
    const actualesResp = asig.responsables.map(r => r.id);
    const actualesPers = asig.personal.map(p => p.id);
    const formatoViejo = req.body.responsables === undefined && req.body.user_id !== undefined;
    const responsables = formatoViejo
      ? [miembros.responsables[0], ...actualesResp.slice(1).filter(id => id !== miembros.responsables[0])]
      : (miembros.responsables ?? actualesResp);
    const personal     = (miembros.personal ?? actualesPers).filter(id => !responsables.includes(id));
    if (cambiaMiembros && !responsables.length) {
      return error(res, 'La asignación necesita al menos un responsable', 400);
    }

    // Solo personal (v43): el tipo no cambia una vez creada (para eso se
    // borra y se crea otra), y sin ambulancia no hay vehículo ni km que tocar
    if (req.body.solo_personal !== undefined && !!req.body.solo_personal !== asig.solo_personal) {
      return error(res, asig.solo_personal
        ? 'No se puede poner ambulancia a una asignación de solo personal: elimínala y añade una ambulancia'
        : 'No se puede quitar la ambulancia: elimina la asignación y añade una de solo personal', 400);
    }
    if (asig.solo_personal && (vehicle_id || km_inicio != null)) {
      return error(res, MSG_SOLO_PERSONAL_SIN_VEHICULO, 400);
    }

    // Validar solo si se cambian
    const cambiaVehiculo = !!vehicle_id && Number(vehicle_id) !== asig.vehicle_id;
    if (vehicle_id) {
      const [veh] = await query('SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicle_id]);
      if (!veh.length) return notFound(res, 'Vehículo');

      // Reasignar el vehículo una vez hay evidencia (fotos o incidencias) es
      // peligroso: tanto getProgreso como crearIncidenciaDesdeAsignacion
      // graban/cuentan por asignación, no por vehículo, así que lo que ya se
      // subió del vehículo anterior seguiría contando —o quedaría mal
      // atribuido— para el nuevo. Lo que se mira es eso, no el estado: una
      // `activa` sin fotos (el técnico llama porque la ambulancia no le vale)
      // sí se puede cambiar. El UPDATE de abajo repite la condición para la
      // carrera con la primera foto.
      if (cambiaVehiculo && (asig.evidencias.length || asig.incidencias.length || asig.revision_material.inicio)) {
        return error(res, 'No se puede cambiar el vehículo: ya hay evidencia o incidencias registradas en esta asignación', 400);
      }
    }
    if (cambiaMiembros &&
        (await usuariosNoValidos([...responsables, ...personal], [...actualesResp, ...actualesPers])).length) {
      return notFound(res, 'Usuario');
    }

    // Solo pueden cambiar a programada/activa/cancelada mediante update
    const estadosPermitidos = ['programada', 'activa', 'cancelada'];
    if (estado && !estadosPermitidos.includes(estado)) {
      return error(res, `estado inválido. Usa el endpoint /activar o /finalizar`, 400);
    }

    // ── Volver a programada (2026-10-16) ─────────────────────
    // Una `activa` en la que nadie ha empezado nada (`haEmpezado`) vuelve a
    // `programada` de dos formas: pidiéndolo (`estado: 'programada'`) o,
    // sola, al moverle el inicio a una hora futura (lo que no pasó con el
    // TRB-2026-0040: se cambió la hora y siguió activa, porque el cron solo
    // activa y nada desactiva). Con la hora ya pasada no: el cron la
    // volvería a activar al minuto. Con el servicio empezado, nunca: la hora
    // real y las fotos son la evidencia del servicio. Hasta hoy el PUT
    // aceptaba `programada` sin mirar nada de esto.
    const limiteVuelta = limiteVueltaProgramada();
    const inicioFuturo = instanteUtc(fecha_inicio || asig.fecha_inicio) > limiteVuelta;
    const pideProgramada = estado === 'programada' && asig.estado === 'activa';
    // La vuelta sola, solo si la hora CAMBIA: el formulario manda
    // `fecha_inicio` en todo PUT, y editar las notas no debe mover el estado
    // (revisión del 2026-10-16). A precisión de minuto, que es lo que manda
    // el formulario (`toUtcIso` corta los segundos).
    const minuto = v => Math.floor(instanteUtc(v).getTime() / 60000);
    const cambiaInicio = !!fecha_inicio && minuto(fecha_inicio) !== minuto(asig.fecha_inicio);
    if (pideProgramada) {
      if (haEmpezado(asig)) {
        return error(res, 'No puede volver a programada: el servicio ya ha empezado (hay hora de inicio, fotos o incidencias)', 400);
      }
      if (!inicioFuturo) {
        return error(res, textoHoraPasada([{ ...asig, fecha_inicio: fecha_inicio || asig.fecha_inicio }]), 400);
      }
    }
    const vuelveAProgramada = pideProgramada
      || (asig.estado === 'activa' && !estado && cambiaInicio && inicioFuturo && !haEmpezado(asig));

    // ── El trabajo (v33) ─────────────────────────────────────
    // Mover la ambulancia a otro trabajo, o meter en uno una asignación del
    // modelo antiguo: solo mientras no ha empezado y sin evidencia, el mismo
    // candado que el del vehículo y por lo mismo (las fotos cuelgan de la
    // asignación). Sacarla de su trabajo no se puede: siempre va en uno. El
    // trabajo de origen sí puede quedarse sin ambulancias (2026-10-10).
    const trabajoPedido = req.body.trabajo_id;
    if (trabajoPedido === null && asig.trabajo_id) {
      return error(res, 'Una ambulancia de un trabajo no se puede dejar sin trabajo', 400);
    }
    const cambiaTrabajo = trabajoPedido != null && Number(trabajoPedido) !== asig.trabajo_id;
    let trabajoDestino = asig.trabajo;
    if (cambiaTrabajo) {
      if (asig.estado !== 'programada') {
        return error(res, 'Solo se puede pasar a otro trabajo una ambulancia que aún no ha empezado', 400);
      }
      if (asig.evidencias.length || asig.incidencias.length || asig.revision_material.inicio) {
        return error(res, 'No se puede pasar a otro trabajo: ya hay evidencia o incidencias registradas en esta asignación', 400);
      }
      trabajoDestino = await cargarTrabajo(Number(trabajoPedido));
      if (!trabajoDestino) return notFound(res, 'Trabajo');
      if (!trabajoDestino.abierto) return error(res, 'El trabajo ya está cerrado: no admite más ambulancias', 400);
      if (trabajoDestino.v25) return error(res, MSG_TRABAJO_V25, 400);
    }
    // D5, en el trabajo en el que queda: con otra ambulancia o en otro trabajo
    if ((cambiaVehiculo || cambiaTrabajo) && trabajoDestino && !asig.solo_personal &&
        await vehiculoYaEnTrabajo(trabajoDestino.id, Number(vehicle_id || asig.vehicle_id), asig.id)) {
      return error(res, 'Esa ambulancia ya va en este trabajo', 400);
    }
    const tocaPadre = asig.trabajo_id || cambiaTrabajo;
    const sincronizados = [];

    // ── Jornadas por día (v39) ───────────────────────────────
    // `horario` = horario propio (aunque venga vacío); `horario_propio: false`
    // = volver a seguir el del trabajo. Sin ninguno de los dos, si la
    // ambulancia sigue al trabajo y cambian sus fechas o su trabajo, se
    // recalculan las suyas. Lo fichado no se borra nunca (jornadas.service).
    const fechaIniFinal = fecha_inicio || asig.fecha_inicio;
    const fechaFinFinal = fecha_fin    || asig.fecha_fin;
    const { horario, error: errHor } = jornadasSrv.leerHorario(req.body.horario,
      { fecha_inicio: fechaIniFinal, fecha_fin: fechaFinFinal });
    if (errHor) return error(res, errHor, 400);
    const trabajoFinal = cambiaTrabajo ? Number(trabajoPedido) : asig.trabajo_id;
    if (horario !== undefined && !trabajoFinal) {
      return error(res, 'El horario por días solo existe en una ambulancia de un trabajo', 400);
    }
    const propioFinal = horario !== undefined ? true
      : req.body.horario_propio === false ? false : asig.horario_propio;
    const cambiaFin = !!fecha_fin && minuto(fecha_fin) !== minuto(asig.fecha_fin);
    const reheredar = trabajoFinal && !propioFinal
      && (asig.horario_propio || cambiaInicio || cambiaFin || cambiaTrabajo);

    const kmNuevo = km_inicio !== undefined ? km_inicio : null;
    let volvio = false;
    try {
      await transaction(async (conn) => {
        const [resUpd] = await conn.execute(
          // La marca del aviso «sin iniciar» se limpia si cambia la hora
          // prevista: una asignación aplazada tiene que poder volver a avisar
          // a su nueva hora. Va la PRIMERA porque MySQL aplica el SET de
          // izquierda a derecha: detrás de `fecha_inicio = …` ya compararía
          // contra el valor nuevo y nunca vería el cambio.
          //
          // km_inicio: con otro vehículo, el de antes es de la ambulancia
          // anterior y no vale ni como referencia del cierre; se queda el que
          // venga en esta edición o NULL. Sin cambio de vehículo, COALESCE.
          //
          // El WHERE repite el candado del vehículo: entre leer la asignación
          // y este UPDATE el técnico puede haber subido la primera foto.
          `UPDATE asignaciones_libres SET
             aviso_sin_iniciar_at = IF(? <> fecha_inicio, NULL, aviso_sin_iniciar_at),
             vehicle_id   = COALESCE(?, vehicle_id),
             fecha_inicio = COALESCE(?, fecha_inicio),
             fecha_fin    = COALESCE(?, fecha_fin),
             km_inicio    = IF(?, ?, COALESCE(?, km_inicio)),
             notas        = IF(?, ?, notas),
             estado       = COALESCE(?, estado),
             trabajo_id   = COALESCE(?, trabajo_id)
           WHERE id = ?
             AND (? = 0 OR (
                   estado IN ('programada', 'activa')
               AND NOT EXISTS (SELECT 1 FROM vehicle_images     WHERE asignacion_id = asignaciones_libres.id)
               AND NOT EXISTS (SELECT 1 FROM vehicle_incidencias WHERE asignacion_id = asignaciones_libres.id)
               AND NOT EXISTS (SELECT 1 FROM asignacion_revisiones_material WHERE asignacion_id = asignaciones_libres.id)))`,
          [
            fecha_inicio || null,
            vehicle_id   || null,
            fecha_inicio || null,
            fecha_fin    || null,
            cambiaVehiculo ? 1 : 0, kmNuevo, kmNuevo,
            // Las notas no van por COALESCE: vaciarlas (`null` o '') tiene que
            // borrarlas, y con COALESCE un null conservaba las de antes.
            notas !== undefined ? 1 : 0,
            notas !== undefined ? (String(notas ?? '').trim() || null) : null,
            // La vuelta a programada va aparte, con su propio candado
            (vuelveAProgramada ? null : estado) || null,
            cambiaTrabajo ? Number(trabajoPedido) : null,
            asig.id,
            (cambiaVehiculo || cambiaTrabajo) ? 1 : 0,
          ]
        );
        // Lanzar deshace también el cambio de miembros de esta misma edición.
        if ((cambiaVehiculo || cambiaTrabajo) && resUpd && resUpd.affectedRows === 0) {
          throw new VehiculoConEvidencia();
        }
        if (cambiaMiembros) await guardarMiembros(conn, asig.id, responsables, personal);

        if (propioFinal !== asig.horario_propio) {
          await conn.execute('UPDATE asignaciones_libres SET horario_propio = ? WHERE id = ?',
            [propioFinal ? 1 : 0, asig.id]);
        }
        if (horario !== undefined) await jornadasSrv.aplicarJornadas(conn, asig.id, horario);

        // El WHERE repite la regla de arriba con la fecha ya guardada: si el
        // técnico acaba de pulsar «Inicio» o subir una foto, no vuelve. Pedida
        // a mano, eso es un 409; al mover la hora, se queda activa y ya está.
        if (vuelveAProgramada) {
          const [resVuelta] = await conn.execute(
            `UPDATE asignaciones_libres SET estado = 'programada', aviso_sin_iniciar_at = NULL
              WHERE id = ? AND estado = 'activa' AND fecha_inicio > ? AND ${SQL_SIN_EMPEZAR}`,
            [asig.id, limiteVuelta]
          );
          volvio = (resVuelta?.affectedRows || 0) > 0;
          if (!volvio && pideProgramada) throw new EmpezoEnMedio();
        }

        // Cancelarla, moverla o devolverla a programada cambia el estado del
        // trabajo (o de los dos)
        // En orden de id: dos ambulancias movidas a la vez en sentidos
        // contrarios (X→Y e Y→X) bloquean los dos trabajos en el mismo orden
        if (tocaPadre && (estado || cambiaTrabajo || volvio)) {
          const ids = [...new Set([asig.trabajo_id, trabajoDestino?.id].filter(Boolean))].sort((a, b) => a - b);
          for (const tid of ids) {
            sincronizados.push([tid, await estadoTrabajo.sincronizarEstadoTrabajo(conn, tid)]);
          }
        }
        // Heredar el horario del trabajo DESPUÉS de sincronizar: es una
        // lectura plana de la plantilla y, antes, fijaría la foto de
        // REPEATABLE READ previa al bloqueo del trabajo (revisión 2026-10-18)
        if (horario === undefined && reheredar) {
          await jornadasSrv.heredarDelTrabajo(conn, asig.id, trabajoFinal, fechaIniFinal, fechaFinFinal);
        }
      });
    } catch (err) {
      if (err instanceof EmpezoEnMedio) {
        return error(res, 'No ha vuelto a programada: se acaba de iniciar el servicio en esta ambulancia', 409);
      }
      if (err instanceof VehiculoConEvidencia) {
        return error(res, cambiaVehiculo
          ? 'No se puede cambiar el vehículo: se acaba de subir evidencia en esta asignación'
          : 'No se puede pasar a otro trabajo: se acaba de subir evidencia en esta asignación', 409);
      }
      throw err;
    }
    // Cancelar la última que faltaba deja el trabajo listo para cerrar
    for (const [tid, r] of sincronizados) estadoTrabajo.avisarSiPendienteCierre(tid, r);

    const updated = await getAsignacionCompleta(asig.id);
    const solapes = await buscarSolapes(
      [...responsables, ...personal], updated.fecha_inicio, updated.fecha_fin, asig.id);
    // La ambulancia solo se vuelve a mirar si cambia ella o las fechas: una
    // edición de notas no tiene por qué repetir un aviso que ya se dio.
    const instante = v => (v == null ? null : new Date(v).getTime());
    const cambianFechas = instante(updated.fecha_inicio) !== instante(asig.fecha_inicio)
                       || instante(updated.fecha_fin)    !== instante(asig.fecha_fin);
    const vehiculo_ocupado = (!updated.solo_personal && (cambiaVehiculo || cambianFechas))
      ? await buscarVehiculoOcupado(updated.vehicle_id, updated.fecha_inicio, updated.fecha_fin, asig.id)
      : [];
    // D4, con el mismo criterio: solo si algo de lo que lo decide ha cambiado
    const fuera_del_trabajo = (cambianFechas || cambiaTrabajo)
      && fueraDelTrabajo(updated.trabajo, updated.fecha_inicio, updated.fecha_fin);

    // Se audita TODA edición que cambie algo, con el antes y el después de
    // cada campo tocado. Antes solo se registraba si cambiaban los miembros y
    // sin las notas: dos ediciones distintas dejaban entradas idénticas.
    const cambios = cambiosAsignacion(asig, updated);
    if (Object.keys(cambios).length) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'update_asignacion',
        entityType: 'asignacion', entityId: asig.id,
        details:  { vehiculo: updated.matricula, cambios },
        ip: req.ip,
      });
    }

    // Aviso de «nuevo servicio» solo a quien ENTRA en la asignación: quien ya
    // iba no tiene nada nuevo que saber. Pasar de personal a responsable no
    // cuenta como entrar. Una edición que la cancela no avisa a nadie.
    const antes = new Set([...actualesResp, ...actualesPers]);
    if (cambiaMiembros && updated.estado !== 'cancelada') {
      const entran = [...updated.responsables, ...updated.personal]
        .map(m => m.id).filter(id => !antes.has(id));
      if (entran.length) avisos.avisarAsignacionNueva(updated, entran, { asignadoPor: req.user.id });
    }

    // Cambio de vehículo: a quien YA iba (quien entra ahora recibe el «nuevo
    // servicio», que ya nombra la ambulancia nueva). Es la confirmación de la
    // llamada del técnico: hasta que le suena no sabe que puede ir a por la otra.
    if (cambiaVehiculo && updated.estado !== 'cancelada') {
      const seguian = [...updated.responsables, ...updated.personal]
        .map(m => m.id).filter(id => antes.has(id));
      if (seguian.length) {
        avisos.avisarCambioVehiculo(updated, seguian, { anterior: asig, cambiadoPor: req.user.id });
      }
    }
    return success(res, { ...updated, solapes, vehiculo_ocupado, fuera_del_trabajo,
      vuelta_a_programada: volvio }, 'Asignación actualizada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// DELETE /asignaciones/:id
// ============================================================
async function deleteAsignacion(req, res, next) {
  try {
    const [rows] = await query(
      'SELECT id, estado, trabajo_id FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL',
      [req.params.id]
    );
    if (!rows.length) return notFound(res, 'Asignación');
    const { trabajo_id: trabajoId } = rows[0];

    let sincronizado = null;
    await transaction(async (conn) => {
      await conn.execute(
        'UPDATE asignaciones_libres SET deleted_at = ? WHERE id = ?',
        [ahora(), rows[0].id]
      );
      if (trabajoId) sincronizado = await estadoTrabajo.sincronizarEstadoTrabajo(conn, trabajoId);
    });
    if (trabajoId) estadoTrabajo.avisarSiPendienteCierre(trabajoId, sincronizado);

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'delete_asignacion',
      entityType: 'asignacion', entityId: rows[0].id,
      ip: req.ip,
    });
    return success(res, null, 'Asignación eliminada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones/:id/activar
// ============================================================
async function activarAsignacion(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    // Solo un responsable o admin/gestor pueden activar; el personal no. En
    // una de solo personal, también su coordinador (`puedeOperar`).
    if (!puedeOperar(asig, req.user)) {
      return forbidden(res, 'Solo un responsable puede iniciar esta asignación');
    }

    // "Inicio de la asignación": sella la hora real. Es idempotente y funciona
    // aunque el cron ya la haya pasado a 'activa' (inicio_real_at seguiría NULL
    // hasta que el responsable pulse el botón).
    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede iniciar una asignación en estado "${asig.estado}"`, 400);
    }

    // No antes de media hora de la hora prevista, para nadie: la hora real que
    // se sella es la evidencia de cuándo empezó el servicio. Si ya está sellada
    // la pulsación es un no-op y no se le pone pega.
    if (!asig.inicio_real_at) {
      const desde = new Date(new Date(asig.fecha_inicio).getTime() - INICIO_ANTICIPADO_MAX_MINUTOS * 60000);
      if (ahora() < desde) {
        return error(
          res,
          `Aún no puedes iniciar la asignación: se puede a partir del ${diaYHoraEnEspana(desde)} ` +
          `(${INICIO_ANTICIPADO_MAX_MINUTOS} min antes de la hora prevista)`,
          400
        );
      }
      // Ni con una ambulancia que está en otro servicio (también para gestión).
      // Sin ambulancia (solo personal, v43) no hay nada que mirar.
      const otra = asig.solo_personal ? null : await ambulanciaEnOtroServicio(asig);
      if (otra) return error(res, textoAmbulanciaEnOtroServicio(asig, otra), 400);
    }

    // Se mira ANTES de tocar la fila: el endpoint es idempotente y pulsar dos
    // veces «Inicio de la asignación» no debe volver a hacer sonar los teléfonos.
    // Si el cron ya la había pasado a 'activa' tampoco se avisa aquí — el
    // aviso lo mandó el cron.
    const yaEstabaActiva = asig.estado === 'activa';

    await transaction(async (conn) => {
      await conn.execute(
        'UPDATE asignaciones_libres SET estado = ?, inicio_real_at = COALESCE(inicio_real_at, ?) WHERE id = ?',
        ['activa', ahora(), asig.id]
      );
      // La primera ambulancia que arranca pone el trabajo en marcha
      if (asig.trabajo_id) await estadoTrabajo.sincronizarEstadoTrabajo(conn, asig.trabajo_id);
    });

    if (!yaEstabaActiva) avisos.avisarAsignacionActivada(asig);

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'activate_asignacion',
      entityType: 'asignacion', entityId: asig.id,
      details:  { vehiculo: asig.matricula },
      ip: req.ip,
    });
    const updated = await getAsignacionCompleta(asig.id);
    return success(res, updated, 'Asignación activada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones/:id/llegada
// ============================================================
// «Inicio evento/servicio»: sella la hora real a la que la ambulancia llega al
// punto donde se presta el servicio. Entre el inicio (recoger el vehículo y
// revisarlo) y la llegada va el desplazamiento; sin este sello no hay forma de
// saber cuándo empezó de verdad el trabajo en el sitio.
async function registrarLlegada(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    if (!puedeOperar(asig, req.user)) {
      return forbidden(res, 'Solo un responsable puede registrar el inicio del evento/servicio');
    }
    if (asig.jornadas.length) return error(res, MSG_FICHA_POR_JORNADAS, 400);

    // Ya sellada: no-op. Se mira antes que el estado para que repetir la
    // pulsación (doble toque, reintento con mala red) no dé error aunque la
    // asignación se haya cerrado mientras tanto.
    if (asig.llegada_servicio_at) {
      return success(res, asig, 'La llegada ya estaba registrada');
    }

    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede registrar la llegada en una asignación ${asig.estado}`, 400);
    }
    if (asig.estado !== 'activa' || !asig.inicio_real_at) {
      return error(res, 'Primero hay que pulsar «Inicio de la asignación»', 400);
    }
    if (!asig.progreso.inicio.completo) {
      return error(
        res,
        `Antes de la llegada sube las fotos de inicio (faltan: ${asig.progreso.inicio.faltantes.join(', ')})`,
        400
      );
    }
    if (asig.revision_material.inicio_pendiente) {
      return error(res, 'Antes de la llegada haz la revisión de material de inicio', 400);
    }

    // `IS NULL` en el WHERE: si dos pulsaciones se cruzan, solo la primera
    // sella la hora y solo ella deja rastro en la auditoría.
    const [result] = await query(
      'UPDATE asignaciones_libres SET llegada_servicio_at = ? WHERE id = ? AND llegada_servicio_at IS NULL',
      [ahora(), asig.id]
    );

    // Auditoría y aviso, solo quien selló: la pulsación que llegó tarde a la
    // carrera no ha cambiado nada y no debe hacer sonar el teléfono otra vez.
    // Van antes de releer: si la relectura fallara, la hora ya está sellada y
    // el reintento cae en el no-op, así que no habría otra ocasión.
    if (result?.affectedRows) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'arrive_asignacion',
        entityType: 'asignacion', entityId: asig.id,
        details:  { vehiculo: asig.matricula },
        ip: req.ip,
      });
      avisos.avisarLlegadaEvento(asig);
    }

    const updated = await getAsignacionCompleta(asig.id);
    return success(res, updated, 'Inicio evento/servicio registrado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones/:id/fin-servicio
// ============================================================
// «Fin evento/servicio»: la pareja de la llegada. Sella la hora a la que se
// termina en el punto del servicio, antes de volver a base; entre la llegada y
// este sello va el tiempo en el sitio, y de aquí al cierre (fotos de fin) la
// vuelta. Igual de OPCIONAL que la llegada: el cierre no lo exige.
// Se llama «del evento» y no «del servicio» para no confundirla con el cierre
// de la asignación («Finalizar asignación»), que es otra cosa.
async function registrarFinServicio(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    if (!puedeOperar(asig, req.user)) {
      return forbidden(res, 'Solo un responsable puede registrar el fin del evento/servicio');
    }
    if (asig.jornadas.length) return error(res, MSG_FICHA_POR_JORNADAS, 400);

    // Ya sellado: no-op, antes que el estado (mismo motivo que la llegada).
    if (asig.fin_servicio_at) {
      return success(res, asig, 'El fin del evento/servicio ya estaba registrado');
    }

    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede registrar el fin del evento/servicio en una asignación ${asig.estado}`, 400);
    }
    // La llegada ya implica inicio pulsado y fotos de inicio completas
    // (registrarLlegada lo exige), así que basta con mirarla a ella.
    if (asig.estado !== 'activa' || !asig.llegada_servicio_at) {
      return error(res, 'Primero hay que pulsar «Inicio evento/servicio»', 400);
    }

    // Terminar en el sitio antes de la hora prevista exige explicarlo. Se
    // pide aquí y no al «Finalizar asignación» (decisión del usuario,
    // 2026-10-04): lo que acaba antes de tiempo es el evento; la vuelta a
    // base y las fotos de fin no dicen nada del porqué. La hora prevista es
    // el fin del EVENTO si el trabajo lo tiene (v42), no la vuelta a base.
    // Se guarda en la misma columna motivo_fin que usaba el cierre, para no migrar.
    const instante = ahora();
    const esAnticipado = instante < finEventoPrevisto(asig);
    const motivo = typeof req.body?.motivo_fin === 'string' ? req.body.motivo_fin.trim() : '';
    if (esAnticipado && !motivo) {
      // errors[].field: el móvil decide con SU reloj si enseña el campo; si
      // discrepa del servidor, con esto sabe que tiene que pedirlo.
      return error(res, 'Hay que explicar el motivo: el evento/servicio termina antes de la hora prevista', 400,
        [{ field: 'motivo_fin', msg: 'obligatorio' }]);
    }
    const falloMotivo = esAnticipado && errorMotivo(motivo);
    if (falloMotivo) return error(res, falloMotivo, 400, [{ field: 'motivo_fin', msg: falloMotivo }]);

    const [result] = await query(
      `UPDATE asignaciones_libres SET fin_servicio_at = ?, motivo_fin = COALESCE(?, motivo_fin)
       WHERE id = ? AND fin_servicio_at IS NULL`,
      [instante, esAnticipado ? motivo : null, asig.id]
    );

    // Mismo orden que la llegada: auditoría y aviso antes de releer.
    if (result?.affectedRows) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'end_service_asignacion',
        entityType: 'asignacion', entityId: asig.id,
        details:  { vehiculo: asig.matricula, anticipado: esAnticipado, motivo_fin: esAnticipado ? motivo : null },
        ip: req.ip,
      });
      avisos.avisarFinEvento(asig);
    }

    const updated = await getAsignacionCompleta(asig.id);
    return success(res, updated, 'Fin del evento/servicio registrado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// Jornadas por día (v39): POST /asignaciones/:id/jornadas/:jornadaId/inicio y /fin
// ============================================================
// En una ambulancia con horario por días, cada tramo se ficha con «Inicio de
// jornada» y «Fin de jornada», que hacen de «Inicio/Fin evento/servicio» (los
// de la asignación dan 400 aquí). Las fotos siguen siendo las de siempre: las
// de inicio una vez, antes de la primera jornada; las de fin al «Finalizar
// asignación». Reglas en §6.1 «Jornadas por día» del mapa.

const MSG_FICHA_POR_JORNADAS =
  'Esta ambulancia ficha por jornadas: usa «Inicio de jornada» y «Fin de jornada»';

/**
 * Carga la asignación y la jornada pedida, y comprueba quién puede fichar:
 * responsable o gestión, como la llegada. Devuelve `{ asig, jornada }`, o
 * `null` si ya ha contestado.
 */
async function cargarJornada(req, res, accion) {
  const asig = await getAsignacionCompleta(req.params.id);
  if (!asig) { notFound(res, 'Asignación'); return null; }
  if (!puedeOperar(asig, req.user)) {
    forbidden(res, `Solo un responsable puede registrar el ${accion} de jornada`);
    return null;
  }
  const jornada = asig.jornadas.find(j => j.id === Number(req.params.jornadaId));
  // Lo normal es una ficha abierta desde antes de un cambio de horario: no es
  // «no existe» sino «ha cambiado», y lo que toca es recargar
  if (!jornada) { error(res, MSG_JORNADA_CAMBIADA, 409); return null; }
  return { asig, jornada };
}

/** «la jornada del 21/10 10:00», para los mensajes. */
const textoJornada = (j) => `la jornada del ${diaYHoraEnEspana(instanteUtc(j.inicio))}`;

// Lo que se descubre ya dentro de la transacción, con las jornadas bloqueadas:
// se deshace lo hecho en ella y se contesta con `status` y el mensaje.
class FichajeRechazado extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const MSG_JORNADA_CAMBIADA = 'El horario de esta ambulancia ha cambiado: recarga la ficha';

async function iniciarJornada(req, res, next) {
  try {
    const cargado = await cargarJornada(req, res, 'inicio');
    if (!cargado) return;
    const { asig, jornada } = cargado;

    // Ya sellada: no-op antes que nada más (doble toque, reintento con mala red)
    if (jornada.inicio_real_at) return success(res, asig, 'La jornada ya estaba iniciada');

    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede iniciar una jornada en una asignación ${asig.estado}`, 400);
    }
    if (asig.estado !== 'activa' || !asig.inicio_real_at) {
      return error(res, 'Primero hay que pulsar «Inicio de la asignación»', 400);
    }
    if (!asig.progreso.inicio.completo) {
      return error(res,
        `Antes de la primera jornada sube las fotos de inicio (faltan: ${asig.progreso.inicio.faltantes.join(', ')})`,
        400);
    }
    if (asig.revision_material.inicio_pendiente) {
      return error(res, 'Antes de la primera jornada haz la revisión de material de inicio', 400);
    }
    // Como «Inicio de la asignación»: no antes de media hora de la prevista.
    // Y no una que ya terminó: su hora real sería la de hoy, no la de ese día.
    const instante = ahora();
    const desde = new Date(instanteUtc(jornada.inicio).getTime() - INICIO_ANTICIPADO_MAX_MINUTOS * 60000);
    if (instante < desde) {
      return error(res, `${textoJornada(jornada)} se puede iniciar desde el ${diaYHoraEnEspana(desde)}`, 400);
    }
    if (instante >= instanteUtc(jornada.fin)) {
      return error(res, `${textoJornada(jornada)} ya ha terminado: no se puede iniciar ahora`, 400);
    }
    // El resto se decide con las jornadas de la ambulancia BLOQUEADAS (revisión
    // del 2026-10-17): leídas fuera de la transacción, dos responsables
    // pulsando jornadas distintas a la vez dejaban dos abiertas, y una jornada
    // borrada por un cambio de horario contestaba «iniciada» sin sellar nada.
    let sellada = false;
    let olvidadas = [];
    try {
      await transaction(async (conn) => {
        // Primero la asignación, como `finalizarAsignacion` (mismo orden de
        // bloqueo, sin interbloqueos): si se acaba de finalizar, no se abre
        // una jornada en ella (revisión del 2026-10-18)
        const [estadoAhora] = await conn.execute(
          'SELECT estado FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        if (!estadoAhora?.[0]) throw new FichajeRechazado(409, MSG_JORNADA_CAMBIADA);
        if (estadoAhora[0].estado !== 'activa') {
          throw new FichajeRechazado(400, `No se puede iniciar una jornada en una asignación ${estadoAhora[0].estado}`);
        }
        const [filas] = await conn.execute(
          `SELECT id, inicio, fin, inicio_real_at, fin_real_at FROM asignacion_jornadas
            WHERE asignacion_id = ? FOR UPDATE`, [asig.id]);
        const lista = filas || [];
        const actual = lista.find(j => j.id === jornada.id);
        if (!actual) throw new FichajeRechazado(409, MSG_JORNADA_CAMBIADA);
        if (actual.inicio_real_at) return;   // la ganó otra pulsación: no-op
        if (lista.some(j => j.inicio_real_at && instanteUtc(j.inicio) > instanteUtc(actual.inicio))) {
          throw new FichajeRechazado(400, 'Ya hay iniciada una jornada posterior a esta');
        }
        const abiertas = lista.filter(j => j.id !== jornada.id && j.inicio_real_at && !j.fin_real_at);
        // Una abierta que aún está dentro de su horario no es un olvido: se
        // está trabajando en ella. Cerrarla sola le pondría una hora de fin
        // futura y la dejaría sin horas en el informe (revisión del
        // 2026-10-17); primero su «Fin de jornada».
        const enCurso = abiertas.find(j => instanteUtc(j.fin) > instante);
        if (enCurso) {
          throw new FichajeRechazado(400, `Antes pulsa «Fin de jornada» en ${textoJornada(enCurso)}: sigue en curso`);
        }
        // Una anterior que se quedó abierta y ya pasó su hora (olvido del «Fin
        // de jornada») se cierra sola a su hora prevista y queda marcada para
        // revisar (decisión del usuario, 2026-10-17): sus horas no cuentan.
        olvidadas = abiertas;
        for (const j of olvidadas) {
          await conn.execute(
            `UPDATE asignacion_jornadas SET fin_real_at = fin, cierre_auto = 1
              WHERE id = ? AND fin_real_at IS NULL`, [j.id]);
        }
        const [r] = await conn.execute(
          `UPDATE asignacion_jornadas SET inicio_real_at = ?, inicio_por = ?
            WHERE id = ? AND asignacion_id = ? AND inicio_real_at IS NULL`,
          [instante, req.user.id, jornada.id, asig.id]);
        sellada = (r?.affectedRows || 0) > 0;
      });
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      throw err;
    }

    if (sellada) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'start_jornada',
        entityType: 'asignacion', entityId: asig.id,
        details:  { vehiculo: asig.matricula, jornada_id: jornada.id,
                    ...(olvidadas.length && { cerradas_solas: olvidadas.map(j => j.id) }) },
        ip: req.ip,
      });
      avisos.avisarInicioJornada(asig, jornada);
    }

    const updated = await getAsignacionCompleta(asig.id);
    return success(res, updated, 'Jornada iniciada');
  } catch (err) {
    next(err);
  }
}

async function finalizarJornada(req, res, next) {
  try {
    const cargado = await cargarJornada(req, res, 'fin');
    if (!cargado) return;
    const { asig, jornada } = cargado;

    if (jornada.fin_real_at) return success(res, asig, 'La jornada ya estaba terminada');

    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede terminar una jornada en una asignación ${asig.estado}`, 400);
    }
    if (!jornada.inicio_real_at) return error(res, 'Primero hay que pulsar «Inicio de jornada»', 400);

    // Terminar más de INICIO_TARDIO_MINUTOS antes de la hora prevista pide el
    // motivo (decisión del usuario, 2026-10-17: el mismo margen que los
    // informes usan para «anticipado»; por acabar cinco minutos antes, no).
    const instante = ahora();
    const esAnticipado = instante < new Date(instanteUtc(jornada.fin).getTime() - INICIO_TARDIO_MINUTOS * 60000);
    const motivo = typeof req.body?.motivo_fin === 'string' ? req.body.motivo_fin.trim() : '';
    if (esAnticipado && !motivo) {
      return error(res, 'Hay que explicar el motivo: la jornada termina antes de la hora prevista', 400,
        [{ field: 'motivo_fin', msg: 'obligatorio' }]);
    }
    const falloMotivo = esAnticipado && errorMotivo(motivo);
    if (falloMotivo) return error(res, falloMotivo, 400, [{ field: 'motivo_fin', msg: falloMotivo }]);

    const [result] = await query(
      `UPDATE asignacion_jornadas SET fin_real_at = ?, fin_por = ?, motivo_fin = ?
        WHERE id = ? AND asignacion_id = ? AND fin_real_at IS NULL`,
      [instante, req.user.id, esAnticipado ? motivo : null, jornada.id, asig.id]);

    if (result?.affectedRows) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'end_jornada',
        entityType: 'asignacion', entityId: asig.id,
        details:  { vehiculo: asig.matricula, jornada_id: jornada.id, anticipado: esAnticipado,
                    motivo_fin: esAnticipado ? motivo : null },
        ip: req.ip,
      });
      avisos.avisarFinJornada(asig, jornada);
    }

    const updated = await getAsignacionCompleta(asig.id);
    // No selló: o la terminó otra pulsación (bien, no-op) o, mientras tanto,
    // se cerró sola al iniciar la siguiente o desapareció con un cambio de
    // horario. En esos dos casos, decirlo: un 200 haría creer que su hora y su
    // motivo se han guardado (revisión del 2026-10-17).
    if (!result?.affectedRows) {
      const ahoraJ = updated?.jornadas.find(j => j.id === jornada.id);
      if (!ahoraJ) return error(res, MSG_JORNADA_CAMBIADA, 409);
      if (ahoraJ.cierre_auto) {
        return error(res, 'Esta jornada se cerró sola al iniciar la siguiente: recarga la ficha', 409);
      }
    }
    return success(res, updated, 'Jornada terminada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones/:id/finalizar
// ============================================================
async function finalizarAsignacion(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    // Solo un responsable o admin/gestor pueden finalizar; el personal no.
    // En una de solo personal, también su coordinador (`puedeOperar`).
    if (!puedeOperar(asig, req.user)) {
      return forbidden(res, 'Solo un responsable puede finalizar esta asignación');
    }

    if (asig.estado === 'finalizada') {
      return error(res, 'La asignación ya está finalizada', 400);
    }
    if (asig.estado === 'cancelada') {
      return error(res, 'No se puede finalizar una asignación cancelada', 400);
    }
    // Con jornadas (v39), la del día se cierra antes con su botón: cerrarla
    // aquí sola le pondría la hora del cierre en base y no la del sitio
    const abierta = asig.jornadas.find(j => j.inicio_real_at && !j.fin_real_at);
    if (abierta) {
      return error(res, `Antes de finalizar, pulsa «Fin de jornada» en ${textoJornada(abierta)}`, 400);
    }

    const { material_usado } = req.body;
    // Sin ambulancia (solo personal, v43) no hay cuentakilómetros que anotar
    if (asig.solo_personal && req.body.km_fin != null) return error(res, MSG_SOLO_PERSONAL_SIN_VEHICULO, 400);
    const km_fin = asig.solo_personal ? null : req.body.km_fin;

    // El motivo de fin anticipado se pide al pulsar «Fin evento/servicio»
    // (registrarFinServicio). Aquí, como red, si se cierra antes del fin
    // previsto del evento (`finEventoPrevisto`) y no hay motivo guardado:
    // botón olvidado, fin del evento pulsado a su hora y hora ampliada luego,
    // o asignaciones de antes de esto. Se mira el motivo y no
    // fin_servicio_at justo por esos dos últimos casos.
    const esAnticipada = ahora() < finEventoPrevisto(asig);
    const pideMotivo = esAnticipada && !asig.motivo_fin;
    const motivo = typeof req.body.motivo_fin === 'string' ? req.body.motivo_fin.trim() : '';
    if (pideMotivo && !motivo) {
      return error(res, 'Hay que explicar el motivo: se finaliza antes de la hora prevista', 400,
        [{ field: 'motivo_fin', msg: 'obligatorio' }]);
    }
    const falloMotivo = pideMotivo && errorMotivo(motivo);
    if (falloMotivo) return error(res, falloMotivo, 400, [{ field: 'motivo_fin', msg: falloMotivo }]);

    // El material gastado se exige SIEMPRE, y no se acepta en blanco. Un campo
    // vacío no distingue «no gastó nada» de «no lo rellenó», y ese es
    // justamente el dato: por eso el mensaje dice qué escribir cuando no hubo
    // gasto en vez de limitarse a decir que falta.
    //
    // Desde v45 lo gastado puede venir además como productos del almacén
    // (`material_items`); entonces el texto es opcional y `material_usado`
    // se monta con los nombres del catálogo + lo escrito a mano
    // (materialGastado.service). Una app vieja que solo manda texto sigue
    // funcionando igual.
    const libre = typeof material_usado === 'string' ? material_usado.trim() : '';
    const normalizados = materialGastado.normalizarItems(req.body.material_items);
    if (normalizados.error) return error(res, normalizados.error, 400);
    const materialItems = normalizados.items;
    let material = libre;
    if (materialItems.length) {
      const productos = await materialGastado.cargarProductos(materialItems.map(i => i.producto_id));
      if (materialItems.some(i => !productos.has(i.producto_id))) {
        return error(res, 'Alguno de los productos elegidos ya no existe en el almacén: vuelve a elegirlo', 400);
      }
      material = materialGastado.textoMaterial(materialItems, productos, libre);
    }
    if (!material) {
      return error(
        res,
        'material_usado es obligatorio: indica el material utilizado o escribe "Sin gasto de material"',
        400
      );
    }

    // Validar que km_fin >= km_inicio (si se proporcionan ambos). `!= null`
    // cubre también un `km_fin: null` explícito (el validador lo permite) sin
    // que `null < km_inicio` lo confunda con un 0 real.
    if (km_fin != null && asig.km_inicio !== null && km_fin < asig.km_inicio) {
      return error(res, 'km_fin no puede ser menor que km_inicio', 400);
    }

    // El kilometraje del vehículo no puede retroceder al cerrar un servicio:
    // ni una lectura equivocada del técnico ni una asignación finalizada tarde
    // pueden dejar el contador por detrás de donde ya está. Bajarlo a
    // propósito (un error de anotación anterior, por ejemplo) solo se puede
    // desde la ficha del vehículo, que admin/gestor/superadmin sí pueden
    // editar libremente y con aviso — no desde aquí.
    if (km_fin != null && asig.vehiculo_km_actual != null && km_fin < asig.vehiculo_km_actual) {
      return error(
        res,
        `Los km introducidos (${km_fin}) no pueden ser menores que los km actuales del vehículo (${asig.vehiculo_km_actual}). Si el dato es correcto, corrígelo desde la ficha del vehículo.`,
        400
      );
    }

    // Validar que todas las evidencias (inicio y fin) están subidas (solo
    // personal no lleva: su progreso sale completo)
    const progreso = await getProgreso(asig.id, asig.solo_personal);
    if (!progreso.inicio.completo) {
      return error(
        res,
        `No se puede finalizar: faltan fotos de INICIO (${progreso.inicio.faltantes.join(', ')}). Sube primero las fotos de inicio.`,
        400
      );
    }
    if (!progreso.fin.completo) {
      return error(
        res,
        `Faltan fotos de FIN: ${progreso.fin.faltantes.join(', ')}`,
        400
      );
    }

    // Revisión de material (v50): la de inicio tiene que estar (salvo las ya
    // iniciadas al desplegar) y la de fin viene en este mismo cuerpo. Solo las
    // asignaciones con ambulancia; si no se exige, lo que llegue se ignora.
    if (asig.revision_material.inicio_pendiente) {
      return error(res, 'No se puede finalizar: falta la revisión de material de INICIO', 400);
    }
    let revisionFin = null;
    let productosRevision = null;
    if (asig.revision_material.exigida) {
      if (!req.body.revision_material) {
        return error(
          res,
          'Falta la revisión de material del cierre. Si no te aparece, cierra y vuelve a abrir la app para actualizarla',
          400
        );
      }
      productosRevision = await revisionMaterial.productosActivos();
      revisionFin = revisionMaterial.normalizarRevision(req.body.revision_material, productosRevision);
      if (revisionFin.error) return error(res, revisionFin.error, 400);
    }

    // Cerrar la asignación y poner al día el vehículo van juntos: si el
    // kilometraje de la flota no avanzara, la ficha del vehículo se quedaría
    // congelada aunque la ambulancia lleve meses saliendo. Y el estado del
    // trabajo, también: la última en cerrar lo deja pendiente de cierre.
    let sincronizado = null;
    try {
      await transaction(async (conn) => {
        // Con jornadas (v39), la asignación bloqueada lo primero: así un
        // «Inicio de jornada» cruzado (que también la bloquea antes que nada)
        // espera a que esto termine, o esto le espera a él y luego lo ve
        // abajo. Es una lectura con bloqueo: no fija la foto de REPEATABLE
        // READ antes del de sincronizarEstadoTrabajo (§6.1).
        if (asig.jornadas.length) {
          await conn.execute('SELECT id FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        }
        // `estado` en el WHERE: dos «Finalizar» a la vez (doble toque, o
        // responsable y gestión) ya no cierran, avisan y auditan dos veces
        const [resFin] = await conn.execute(
          `UPDATE asignaciones_libres SET
             estado         = 'finalizada',
             km_fin         = ?,
             motivo_fin     = COALESCE(?, motivo_fin),
             material_usado = ?,
             gasto_material = ?,
             finalizado_por = ?,
             finalizado_at  = ?
           WHERE id = ? AND estado NOT IN ('finalizada', 'cancelada')`,
          // COALESCE: si no toca pedir motivo se manda NULL y se conserva el
          // que dejó «Fin evento/servicio». `gasto_material` (v48) es lo que
          // pone el cierre en la pantalla «Reposición» (§2.11).
          [km_fin ?? null, pideMotivo ? motivo : null, material,
            huboGastoMaterial(material, materialItems.length) ? 1 : 0,
            req.user.id, ahora(), asig.id]
        );
        if (resFin?.affectedRows === 0) {
          throw new FichajeRechazado(400, 'La asignación ya no se puede finalizar: se acaba de finalizar o cancelar');
        }

        // Los productos del almacén gastados (v45). Va tras el UPDATE con
        // `estado` en el WHERE: un doble «Finalizar» no los apunta dos
        // veces. No toca el stock del almacén (materialGastado.service).
        for (const it of materialItems) {
          await conn.execute(
            `INSERT INTO asignacion_material (asignacion_id, producto_id, cantidad, created_at)
             VALUES (?, ?, ?, ?)`,
            [asig.id, it.producto_id, it.cantidad, ahora()]
          );
        }

        // Solo si el técnico ha anotado los km: aquí son opcionales (en trabajos
        // son obligatorios), y sin lectura del cuentakilómetros no hay nada que
        // propagar. La validación de arriba ya rechaza un km_fin por debajo del
        // actual; el guard `kilometros_actuales < ?` de aquí es la red de
        // seguridad para la carrera entre esa lectura y este UPDATE (otra
        // asignación que adelanta el contador justo en medio), no la regla en
        // sí. Mismo criterio que usa finalizeTrabajo, y por eso la fecha de
        // último servicio tampoco se toca cuando la lectura no supera a la que
        // ya había.
        if (km_fin != null && asig.vehicle_id) {
          await conn.execute(
            // Sin referencia de mantenimiento, la toma de esta lectura (v37)
            `UPDATE vehicles SET kilometros_actuales   = ?,
                                 fecha_ultimo_servicio = ?,
                                 ${SQL_FIJAR_PROXIMO_MANTENIMIENTO}
             WHERE id = ? AND kilometros_actuales < ?`,
            [km_fin, fechaEnEspana(), asig.vehicle_id, km_fin]
          );
        }
        // Revisión de material de fin (v50), tras el UPDATE con `estado` en el
        // WHERE: un doble «Finalizar» no la apunta dos veces.
        if (revisionFin) {
          await revisionMaterial.guardarRevision(conn, {
            asignacionId: asig.id, momento: 'fin', items: revisionFin.items,
            faltan: revisionFin.faltan, nota: revisionFin.nota, userId: req.user.id,
            productos: productosRevision,
          });
        }

        if (asig.trabajo_id) {
          sincronizado = await estadoTrabajo.sincronizarEstadoTrabajo(conn, asig.trabajo_id);
        }
        // Y ya con todo bloqueado (y tras el bloqueo del trabajo, que manda
        // ser el primero), volver a mirar que no se abriera una jornada en el
        // hueco desde la comprobación de arriba. Si la hay, se deshace todo.
        if (asig.jornadas.length) {
          const [abiertas] = await conn.execute(
            `SELECT id FROM asignacion_jornadas
              WHERE asignacion_id = ? AND inicio_real_at IS NOT NULL AND fin_real_at IS NULL`, [asig.id]);
          if (abiertas?.length) {
            throw new FichajeRechazado(400, 'Antes de finalizar, pulsa «Fin de jornada»: se acaba de iniciar una');
          }
        }
      });
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      throw err;
    }

    // Tras la transacción: si el cierre se hubiera deshecho, el aviso habría
    // anunciado un servicio que sigue abierto. Vale también por el aviso de
    // «fotos de fin completas» — llegar aquí exige tenerlas todas.
    avisos.avisarAsignacionFinalizada(asig, { km_fin });
    if (asig.trabajo_id) estadoTrabajo.avisarSiPendienteCierre(asig.trabajo_id, sincronizado);

    // Falta material al cerrar: push solo si es la primera vez que esta
    // asignación trae faltas (decisión del usuario): si la de inicio ya
    // avisó, la de fin no repite (la ficha y las marcas sí la reflejan).
    let revisionAudit;
    if (revisionFin) {
      const nombresFaltan = productosRevision
        .filter(p => revisionFin.items.some(i => i.producto_id === Number(p.id) && !i.presente))
        .map(p => p.nombre);
      revisionAudit = { faltan: nombresFaltan, nota: revisionFin.nota };
      // «Solo la primera vez»: no se repite el aviso mientras la falta de
      // inicio siga sin reponer. Si ya se marcó «Repuesto» (v51), lo que
      // falte al cerrar es un problema nuevo y sí se avisa.
      const inicioPendiente = asig.revision_material.inicio?.faltan > 0 && !asig.revision_material.inicio?.repuesto_at;
      if (revisionFin.faltan > 0 && !inicioPendiente) {
        avisos.avisarFaltaMaterial(asig, 'fin', nombresFaltan, revisionFin.nota);
      }
    }

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'finalize_asignacion',
      entityType: 'asignacion', entityId: asig.id,
      details:  { vehiculo: asig.matricula, km_fin: km_fin ?? null, anticipada: esAnticipada, motivo_fin: pideMotivo ? motivo : undefined, material_usado: material,
        material_items: materialItems.length ? materialItems : undefined,
        revision_material: revisionAudit },
      ip: req.ip,
    });
    const updated = await getAsignacionCompleta(asig.id);
    return success(res, updated, 'Asignación finalizada correctamente');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones/:id/evidencias
// ============================================================
async function uploadEvidencia(req, res, next) {
  try {
    const canManage = hasPermission(req.user, PERMISSIONS.MANAGE_TRABAJOS);
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    // Solo un responsable o admin/gestor pueden subir evidencias; el personal no
    if (!canManage && rolEnAsignacion(asig, req.user.id) !== 'responsable') {
      return forbidden(res, 'No puedes subir evidencias de esta asignación');
    }

    // Solo personal (v43): sin fotos (decisión del usuario). La imagen ya la
    // ha guardado el middleware: se borra para no dejarla huérfana.
    if (asig.solo_personal) {
      if (req.processedFile?.url) deleteFile(req.processedFile.url);
      return error(res, 'Una asignación de solo personal no lleva fotos', 400);
    }

    if (asig.estado === 'finalizada') {
      return error(res, 'No se pueden subir evidencias a una asignación ya finalizada', 400);
    }

    if (!req.processedFile) {
      return error(res, 'No se ha recibido ninguna imagen', 400);
    }

    const { tipo_imagen } = req.body;
    const momento = req.body.momento || 'fin';
    const imageUrl = req.processedFile.url;

    if (!['inicio', 'fin', 'general'].includes(momento)) {
      return error(res, 'momento debe ser "inicio", "fin" o "general"', 400);
    }
    const listaValida = momento === 'inicio' ? IMAGEN_TIPOS_INICIO
                      : momento === 'fin'    ? IMAGEN_TIPOS_FIN
                      : IMAGEN_TIPOS_GENERAL;
    if (!listaValida.includes(tipo_imagen)) {
      return error(res,
        `tipo_imagen "${tipo_imagen}" no es válido para momento="${momento}". Válidos: ${listaValida.join(', ')}`,
        400
      );
    }

    // Foto de inicio: hay que saber si esta subida es la que completa la tanda
    // para avisar una sola vez. Se mide antes y después de guardar; rehacer una
    // foto ya subida deja el progreso como estaba y no vuelve a avisar.
    const inicioCompletoAntes = momento === 'inicio'
      ? (await getProgreso(asig.id)).inicio.completo
      : true;

    // Las fotos 'general' (incidencias/observaciones) son acumulables: no se
    // reemplazan entre sí. El resto (inicio/fin) es único por tipo+momento.
    const [existing] = momento === 'general' ? [[]] : await query(
      `SELECT id, image_url FROM vehicle_images
       WHERE asignacion_id = ? AND tipo_imagen = ? AND momento = ?`,
      [asig.id, tipo_imagen, momento]
    );

    // El instante lo pone Node (contrato de fechas), y al rehacer una foto se
    // vuelve a sellar: la hora que se ve es la de la imagen que se conserva.
    const tomadaEn = ahora();

    let imageId;
    if (existing.length) {
      // Borrar el archivo anterior
      deleteFile(existing[0].image_url);
      await query(
        'UPDATE vehicle_images SET image_url = ?, uploaded_by = ?, created_at = ? WHERE id = ?',
        [imageUrl, req.user.id, tomadaEn, existing[0].id]
      );
      imageId = existing[0].id;
    } else {
      const [result] = await query(
        `INSERT INTO vehicle_images (vehicle_id, asignacion_id, tipo_imagen, momento, image_url, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [asig.vehicle_id, asig.id, tipo_imagen, momento, imageUrl, req.user.id, tomadaEn]
      );
      imageId = result.insertId;
    }

    const progreso = await getProgreso(asig.id);

    // El salto de incompleto a completo es el suceso, no el hecho de que esté
    // completo: sin esta comparación, cada foto rehecha después volvería a
    // hacer sonar los teléfonos.
    if (momento === 'inicio' && !inicioCompletoAntes && progreso.inicio.completo) {
      avisos.avisarFotosInicioCompletas(asig);
    }

    return success(res, {
      id:          imageId,
      image_url:   imageUrl,
      tipo_imagen,
      momento,
      asignacion_id: asig.id,
      uploaded_at:   tomadaEn,
      progreso,
    }, 'Evidencia subida correctamente');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /asignaciones/:id/incidencias
// Registra una incidencia detectada al revisar la asignación.
// Queda vinculada al vehículo, a ESTA asignación y al técnico
// responsable de la misma (no al responsable actual del vehículo).
// ============================================================
async function crearIncidenciaDesdeAsignacion(req, res, next) {
  try {
    const canManage = hasPermission(req.user, PERMISSIONS.MANAGE_INCIDENCIAS);
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    // El responsable de la asignación puede registrar incidencias en la suya;
    // admin/gestor (MANAGE_INCIDENCIAS) en cualquiera.
    // El personal acompañante NO registra incidencias: solo ve la asignación.
    if (!canManage && rolEnAsignacion(asig, req.user.id) !== 'responsable') {
      return forbidden(res, 'Solo un responsable o un gestor pueden registrar incidencias en esta asignación');
    }

    // Las incidencias de una asignación son del vehículo (vehicle_incidencias)
    if (asig.solo_personal) {
      return error(res, 'Una asignación de solo personal no tiene vehículo en el que registrar incidencias', 400);
    }

    const { tipo, gravedad, descripcion, responsable_user_id } = req.body;
    if (!descripcion || !descripcion.trim()) {
      return error(res, 'Descripción requerida', 400);
    }

    // Por defecto la incidencia queda asignada al responsable de la
    // asignación: a quien la registra si es uno de ellos (con varios
    // responsables, el principal puede no tener nada que ver) y si no al
    // principal. Admin/gestor puede atribuírsela a otro empleado.
    const reportaResponsable = rolEnAsignacion(asig, req.user.id) === 'responsable';
    let responsableId       = reportaResponsable ? req.user.id       : asig.user_id;
    let responsableUsername = reportaResponsable ? req.user.username : asig.responsable_username;
    if (responsable_user_id !== undefined && responsable_user_id !== null) {
      if (!canManage) {
        return forbidden(res, 'Solo un gestor puede asignar la incidencia a otro empleado');
      }
      const [urow] = await query(
        'SELECT id, username FROM users WHERE id = ? AND deleted_at IS NULL',
        [responsable_user_id]
      );
      if (!urow.length) return error(res, 'El empleado indicado no existe', 400);
      responsableId       = urow[0].id;
      responsableUsername = urow[0].username;
    }

    const [result] = await query(
      `INSERT INTO vehicle_incidencias
         (vehicle_id, trabajo_id, asignacion_id, reported_by, responsable_user_id,
          tipo, gravedad, descripcion)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
      [
        asig.vehicle_id,
        asig.id,
        req.user.id,
        responsableId,
        tipo     || 'dano_exterior',
        gravedad || 'leve',
        descripcion.trim(),
      ]
    );

    const [created_row] = await query(
      'SELECT * FROM vehicle_incidencias WHERE id = ?', [result.insertId]
    );

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_incidencia',
      entityType: 'vehicle', entityId: asig.vehicle_id,
      details:  {
        asignacion_id: asig.id,
        vehiculo:      asig.matricula,
        responsable_user_id: responsableId,
        responsable:   responsableUsername,
        tipo:          tipo || 'dano_exterior',
        gravedad:      gravedad || 'leve',
        descripcion:   descripcion.trim(),
      },
      ip: req.ip,
    });

    return created(res, created_row[0], 'Incidencia registrada y asignada al responsable');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /asignaciones/catalogo-material
// ============================================================
// El buscador de «Material utilizado» del cierre (v45). Para cualquier
// sesión, a propósito: solo id, nombre y presentación de los productos
// activos, sin stock, lotes ni movimientos. El almacén en sí sigue oculto
// salvo para administración (almacen.routes, MAPA_CODIGO.md §2.10).
async function catalogoMaterial(req, res, next) {
  try {
    return success(res, await materialGastado.catalogo());
  } catch (err) {
    next(err);
  }
}

// GET /asignaciones/revision-material/productos — la lista de equipos a
// revisar (v50): id y nombre de los activos. Cualquier sesión: es lo que ve
// el técnico en el asistente.
async function productosRevision(req, res, next) {
  try {
    return success(res, await revisionMaterial.productosActivos());
  } catch (err) {
    next(err);
  }
}

// POST /asignaciones/:id/revision-material — revisión de material de INICIO
// (v50). La de fin va dentro de `finalizar`. No se rehace: un segundo envío
// devuelve la ya guardada (`ya_registrada`) sin escribir ni avisar, así el
// reintento tras perder la respuesta por cobertura es idempotente.
async function registrarRevisionInicio(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    if (!puedeOperar(asig, req.user)) {
      return forbidden(res, 'Solo un responsable puede hacer la revisión de material');
    }
    if (!asig.revision_material.exigida) {
      return error(res, 'Esta asignación no lleva revisión de material', 400);
    }
    if (asig.revision_material.inicio) {
      return success(res, { ...asig, ya_registrada: true }, 'La revisión de material ya estaba guardada');
    }
    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede hacer la revisión de material en una asignación ${asig.estado}`, 400);
    }
    if (!asig.inicio_real_at) {
      return error(res, 'Primero pulsa «Inicio de la asignación»', 400);
    }

    const productos = await revisionMaterial.productosActivos();
    const revision = revisionMaterial.normalizarRevision(req.body, productos);
    if (revision.error) return error(res, revision.error, 400);

    try {
      await transaction(async (conn) => {
        await revisionMaterial.guardarRevision(conn, {
          asignacionId: asig.id, momento: 'inicio', items: revision.items,
          faltan: revision.faltan, nota: revision.nota, userId: req.user.id, productos,
        });
      });
    } catch (err) {
      // Doble toque: la otra petición ya la guardó. Mismo 200 idempotente.
      if (err?.code === 'ER_DUP_ENTRY') {
        const ya = await getAsignacionCompleta(asig.id);
        return success(res, { ...ya, ya_registrada: true }, 'La revisión de material ya estaba guardada');
      }
      throw err;
    }

    const nombresFaltan = productos
      .filter(p => revision.items.some(i => i.producto_id === Number(p.id) && !i.presente))
      .map(p => p.nombre);
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'revision_material_inicio',
      entityType: 'asignacion', entityId: asig.id,
      details:  { vehiculo: asig.matricula, faltan: nombresFaltan, nota: revision.nota },
      ip: req.ip,
    });
    if (revision.faltan > 0) avisos.avisarFaltaMaterial(asig, 'inicio', nombresFaltan, revision.nota);

    return success(res, await getAsignacionCompleta(asig.id), 'Revisión de material guardada');
  } catch (err) {
    next(err);
  }
}

module.exports = {
  catalogoMaterial,
  productosRevision,
  registrarRevisionInicio,
  listAsignaciones,
  listAlarmas,
  getAsignacion,
  createAsignacion,
  updateAsignacion,
  deleteAsignacion,
  activarAsignacion,
  registrarLlegada,
  registrarFinServicio,
  iniciarJornada,
  finalizarJornada,
  finalizarAsignacion,
  uploadEvidencia,
  crearIncidenciaDesdeAsignacion,
  rolEnAsignacion,
  esCoordinador,
  puedeOperar,
  leerMiembros,
  marcarFinEventoEnBase,
  veRevisionFinEvento,
  // El listado de trabajos cuenta sus ambulancias «A revisar» con la misma regla
  esDeRevision,
  SQL_REVISAR_FIN_EVENTO,
  paramsRevisarFinEvento,
  // «Volver a programado» del trabajo usa la misma regla que el PUT
  haEmpezado,
  SQL_SIN_EMPEZAR,
  limiteVueltaProgramada,
  textoHoraPasada,
  nombreAmbulancia,
  // Para el alta de un trabajo con su primera ambulancia (trabajos.controller)
  usuariosNoValidos,
  insertarAsignacion,
  fueraDelTrabajo,
  buscarSolapes,
  buscarVehiculoOcupado,
  getAsignacionCompleta,
};
