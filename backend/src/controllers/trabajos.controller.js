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
 */

'use strict';

const { query, transaction }          = require('../config/database');
const { success, created, error, notFound, forbidden, paginated } =
  require('../utils/response.utils');
const { PAGINATION, TRABAJO_ESTADOS, TRABAJO_ID_PREFIX, PERMISSIONS,
        IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN, TRABAJO_SIN_CERRAR_MINUTOS } =
  require('../config/constants');
const { hasPermission }               = require('../middleware/roles.middleware');
const { logAudit }                    = require('../services/auditoria.service');
const { ahora, anioMesEnEspana, instanteEnEspana, instanteUtc, fechaEnEspana } =
  require('../utils/fecha.utils');
const { numeroPresupuesto }           = require('../utils/presupuestos.utils');
const estadoTrabajo                   = require('../services/estadoTrabajo.service');
const avisos                          = require('../services/avisosAsignacion.service');
const botiquinesSrv                   = require('../services/botiquines.service');
const coordinadores                   = require('../services/coordinadores.service');
const { FILTRO_PROPIOS, propios }     = require('../services/miembrosTrabajo.service');
const revisionMaterial                 = require('../services/revisionMaterial.service');
const jornadas                        = require('../services/jornadas.service');
const asignaciones                    = require('../services/asignaciones.service');
const revisionFinEvento               = require('../services/revisionFinEvento.service');
const encadenados                     = require('../services/encadenados.service');
const { FichajeRechazado }            = require('../utils/fichajeRechazado');
const logger                          = require('../utils/logger.utils');

const { CERRADOS } = estadoTrabajo;
const { ES_COORDINADOR, NOMBRES_COORDINADORES } = coordinadores;
const { sincronizarEstadoTrabajo } = estadoTrabajo;

// ============================================================
// Quién es quién
// ============================================================

/** Activa, cierra y edita cualquier vehículo de cualquier trabajo. */
const gestiona = (user) => hasPermission(user, PERMISSIONS.MANAGE_TRABAJOS);
// El enlace con el presupuesto (v70, §2.17) solo lo ve la administración: no basta con
// `vistaParaUsuario` (no recorta campos del trabajo), lo quita cada controlador.
const vePresupuesto = (user) => !!user && hasPermission(user, PERMISSIONS.GESTIONAR_PRESUPUESTOS);

/**
 * Ve todos los trabajos y el detalle completo de todos sus vehículos. Sin
 * esto solo se ven los trabajos propios (equipo o responsable de un vehículo).
 * Antes el recorte colgaba de `isOperacional`, y un usuario SIN ningún rol —la
 * mayoría de la plantilla— no era «operacional» y veía la lista entera.
 */
const veTodo = (user) =>
  gestiona(user) || hasPermission(user, PERMISSIONS.VIEW_ALL_TRABAJOS);

// FILTRO_PROPIOS y propios(uid): ver services/miembrosTrabajo.service.js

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
            al.km_inicio, al.km_fin, al.notas, al.horario_propio, al.tramo_de,
            al.fotos_inicio_omitidas_at, al.fotos_fin_omitidas_at,
            -- Trabajos encadenados (v61): cuántos tramos lleva esta raíz
            (SELECT COUNT(*) FROM asignaciones_libres tr
              WHERE tr.tramo_de = al.id AND tr.deleted_at IS NULL AND tr.estado <> 'cancelada') AS num_tramos,
            -- Y, si es un tramo, el trabajo de su raíz («Va dentro de la salida de TRB-…»)
            (SELECT rt.identificador FROM asignaciones_libres rz
               JOIN trabajos rt ON rt.id = rz.trabajo_id WHERE rz.id = al.tramo_de) AS raiz_identificador,
            -- y su vuelta a base: el aviso «se retrasa la vuelta» al alargar el hijo
            (SELECT rz.fecha_fin FROM asignaciones_libres rz WHERE rz.id = al.tramo_de) AS raiz_fecha_fin,
            v.matricula, v.alias AS vehiculo_alias,
            -- Para «Volver a programado» (haEmpezado): ¿hay alguna prueba del servicio?
            (SELECT COUNT(*) FROM vehicle_images vi WHERE vi.asignacion_id = al.id) AS num_evidencias,
            (SELECT COUNT(*) FROM vehicle_incidencias vn WHERE vn.asignacion_id = al.id) AS num_incidencias,
            -- Revisión de material (v50): solo si falta la de inicio (inicio_pendiente)
            al.revision_material_exenta, tt.tipo AS trabajo_tipo,
            v.revision_material AS vehiculo_revision_material,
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
  // Botiquines (v68). Una consulta al final; NO está en `ambulanciaAjena`.
  const [filasBotiquines] = await query(
    `SELECT ab.asignacion_id, b.id, b.nombre FROM asignacion_botiquines ab
       JOIN botiquines b ON b.id = ab.botiquin_id
       JOIN asignaciones_libres al ON al.id = ab.asignacion_id
      WHERE al.trabajo_id = ? AND al.deleted_at IS NULL ORDER BY b.nombre`,
    [id]
  );
  const persona = ({ asignacion_id, rol, ...p }) => p;
  // Fotos omitidas (v77): la misma regla que la ficha de la asignación
  const progresoConOmision = (asignacionId, inicioAt, finAt) => {
    const p = progresoDe(fotos.filter(f => f.asignacion_id === asignacionId));
    return { inicio: asignaciones.conOmision(p.inicio, inicioAt), fin: asignaciones.conOmision(p.fin, finAt) };
  };
  return asigs.map(({ revision_material_exenta, trabajo_tipo, revision_inicio, vehiculo_revision_material,
    fotos_inicio_omitidas_at, fotos_fin_omitidas_at, ...a }) => ({
    ...a,
    // Solo la ve quien ya ve la ambulancia entera: NO está en `ambulanciaAjena`
    revision_material: (() => {
      const exigida = revisionMaterial.exigeRevision({
        solo_personal: !!Number(a.solo_personal), tramo_de: a.tramo_de, trabajo: { tipo: trabajo_tipo },
        vehiculo_revision_material,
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
      : progresoConOmision(a.id, fotos_inicio_omitidas_at, fotos_fin_omitidas_at),
    jornadas: (filasJornadas || []).filter(j => j.asignacion_id === a.id)
      .map(({ asignacion_id, cierre_auto, ...j }) => ({ ...j, cierre_auto: !!Number(cierre_auto) })),
    botiquines: (filasBotiquines || []).filter(b => b.asignacion_id === a.id).map(({ id: bid, nombre }) => ({ id: bid, nombre })),
  }));
}

/**
 * Lo que se enseña de un presupuesto junto a un trabajo: su número y su estado
 * efectivo («caducado» es un enviado con la validez pasada, no se guarda).
 */
function resumenPresupuesto(p) {
  const hasta = String(p.valido_hasta || '').slice(0, 10);
  return {
    id: p.id,
    numero: numeroPresupuesto(p.numero, p.anio),
    estado_efectivo: p.estado === 'enviado' && hasta && hasta < fechaEnEspana() ? 'caducado' : p.estado,
  };
}

/**
 * Obtiene el trabajo completo, SIN recortar (el recorte es `vistaParaUsuario`).
 * `user` decide el enlace con el presupuesto (v70): sin el permiso (o sin `user`),
 * ni `presupuesto_id` ni `presupuesto` salen de aquí.
 */
async function getTrabajoCompleto(id, user = null) {
  const [trows] = await query(
    `SELECT t.*, u.nombre AS creado_por_nombre, u.apellidos AS creado_por_apellidos,
            co.nombre AS coordinador_nombre, co.apellidos AS coordinador_apellidos,
            tp.identificador AS padre_identificador, tp.nombre AS padre_nombre, tp.fecha_fin AS padre_fecha_fin,
            (SELECT COUNT(*) FROM trabajos h
              WHERE h.trabajo_padre_id = t.id AND h.deleted_at IS NULL) AS num_encadenados
     FROM trabajos t
     JOIN users u ON t.created_by = u.id
     LEFT JOIN users co ON co.id = t.coordinador_user_id
     LEFT JOIN trabajos tp ON tp.id = t.trabajo_padre_id AND tp.deleted_at IS NULL
     WHERE t.id = ? AND t.deleted_at IS NULL`,
    [id]
  );
  if (!trows.length) return null;

  const { coordinador_nombre, coordinador_apellidos, padre_identificador, padre_nombre,
          padre_fecha_fin, num_encadenados, ...t } = trows[0];
  // El presupuesto de origen (v70): solo con el permiso, y en todas las ramas
  if (vePresupuesto(user)) {
    t.presupuesto = null;
    if (t.presupuesto_id) {
      const [prs] = await query(
        `SELECT id, anio, numero, estado, DATE_FORMAT(valido_hasta, '%Y-%m-%d') AS valido_hasta FROM presupuestos WHERE id = ?`, [t.presupuesto_id]);
      if (prs?.length) t.presupuesto = resumenPresupuesto(prs[0]);
    }
  } else {
    delete t.presupuesto_id;
  }
  // Trabajos encadenados (v61): de cuál viene y cuáles cuelgan de este. Los
  // hijos solo se consultan si hay (los tests antiguos encolan las respuestas)
  t.trabajo_padre = padre_identificador
    ? { id: t.trabajo_padre_id, identificador: padre_identificador, nombre: padre_nombre,
        fecha_fin: padre_fecha_fin ?? null } : null;
  t.encadenados = [];
  if (Number(num_encadenados) > 0) {
    const [hijos] = await query(
      `SELECT h.id, h.identificador, h.nombre, h.tipo, h.estado, h.fecha_inicio, h.evento_inicio,
              al.tramo_de, v.alias AS vehiculo_alias, v.matricula
       FROM trabajos h
       LEFT JOIN asignaciones_libres al ON al.trabajo_id = h.id AND al.tramo_de IS NOT NULL
                                       AND al.deleted_at IS NULL AND al.estado <> 'cancelada'
       LEFT JOIN vehicles v ON v.id = al.vehicle_id
       WHERE h.trabajo_padre_id = ? AND h.deleted_at IS NULL
       ORDER BY h.fecha_inicio, h.id`,
      [id]
    );
    t.encadenados = (hijos || []).map(({ tramo_de, ...h }) => ({ ...h, es_tramo: !!tramo_de }));
  }
  // Todos los coordinadores (v35), con las mismas funciones; `coordinador` es
  // solo el principal, para la PWA sin actualizar que aún lo lee
  t.coordinadores = await coordinadores.coordinadoresDe(id);
  t.coordinador = t.coordinador_user_id
    ? { id: t.coordinador_user_id, nombre: coordinador_nombre, apellidos: coordinador_apellidos }
    : null;
  t.asignaciones = await leerAsignacionesDelTrabajo(id);
  // El horario por días (v39): la plantilla que heredan sus ambulancias
  t.horario = await jornadas.horarioDelTrabajo(id);

  // Equipo del trabajo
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

  return {
    ...t,
    usuarios: usuarios.map(u => ({ ...u, roles: u.roles ? u.roles.split(',') : [] })),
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
 *
 * @param {{estado, fecha_inicio}} t
 * @param {string[]} estados  los de sus asignaciones no borradas
 */
function motivoNoSeCierra(t, estados) {
  if (CERRADOS.includes(t.estado)) return 'El trabajo ya está cerrado';
  if (t.estado === TRABAJO_ESTADOS.PREVISTO) {
    return 'El trabajo está previsto y no se ha hecho nada: si no se va a hacer, elimínalo';
  }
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
 * @param {{estado}} t
 * @param {object[]} asigs  las de `leerAsignacionesDelTrabajo`
 */
function motivoNoVuelveAProgramado(t, asigs, instante = ahora()) {
  if (CERRADOS.includes(t.estado)) return 'El trabajo ya está cerrado';
  if (t.estado === TRABAJO_ESTADOS.PROGRAMADO) return 'El trabajo ya está programado';
  const vivas = asigs.filter(a => a.estado !== 'cancelada');
  if (!vivas.length) return 'El trabajo no tiene ambulancias: no hay nada que volver a programado';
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
  if (!gestiona(user) || t.estado !== TRABAJO_ESTADOS.ACTIVO) return null;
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
 *  - Gestión (ver todo) y cualquiera de sus coordinadores: todas las
 *    ambulancias, con detalle (D2).
 *  - Quien va en una ambulancia (responsable o equipo): la suya entera; de las
 *    demás, `ambulanciaAjena`. Las canceladas no se le enseñan.
 * Cada ambulancia sale con `mi_rol` ('responsable' | 'equipo' | null) y
 * `detalle`, para que el frontend no tenga que repetir la regla.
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

  if (!todo && !coordina && !enEquipo && !rolNuevo) return null;

  return {
    ...t,
    asignaciones: asignacionesVista,
    mi_rol: todo ? 'gestion'
      : coordina ? 'coordinador'
      : rolNuevo === 'responsable' ? 'responsable' : 'equipo',
    // D3: lo cierra cualquier coordinador o gestión, con la misma regla que
    // cerrarTrabajo (motivoNoSeCierra), que es quien manda.
    puede_cerrar: (coordina || gestiona(user)) && !motivoNoSeCierra(
      t, (t.asignaciones || []).map(a => a.estado)),
    volver_a_programado: ofrecerVolverAProgramado(t, user),
  };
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
// Un tramo encadenado (v61) cuenta con el fin de su raíz: la ambulancia vuelve
// a base con ella, y su tramo sigue `activa` hasta el cierre de la raíz.
const SQL_FIN_PREVISTO_TRABAJO = `GREATEST(t.fecha_fin, COALESCE(
  (SELECT MAX(COALESCE(raiz.fecha_fin, af.fecha_fin)) FROM asignaciones_libres af
    LEFT JOIN asignaciones_libres raiz ON raiz.id = af.tramo_de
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
 * 4. Entre los cerrados, el que se cerró más tarde primero. `cerrado_at` no
 *    lo tienen los cerrados antes de v33; caen en su `fecha_fin`.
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
    // Enlace con el presupuesto (v70): solo la administración; para el resto, ni columnas ni filtro
    const conPresupuesto = vePresupuesto(req.user);
    if (conPresupuesto && req.query.con_presupuesto === '1') where += ' AND t.presupuesto_id IS NOT NULL';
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
    const revision = revisionFinEvento.esDeRevision(req.user);
    const A_REVISAR = `(SELECT COUNT(*) FROM asignaciones_libres al
                         WHERE al.trabajo_id = t.id AND al.deleted_at IS NULL
                           AND (${revisionFinEvento.SQL_REVISAR_FIN_EVENTO}) IS NOT NULL)`;
    const paramsRevisar = revision ? revisionFinEvento.paramsRevisarFinEvento(req.user.id) : [];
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
              t.formacion,
              t.trabajo_padre_id, tp.identificador AS trabajo_padre_identificador,
              u.nombre AS creado_por_nombre, u.apellidos AS creado_por_apellidos,
              ${NOMBRES_COORDINADORES} AS coordinadores_nombres,
              (SELECT COUNT(*) FROM trabajo_coordinadores cc WHERE cc.trabajo_id = t.id) AS num_coordinadores,
              -- El principal suelto: lo lee la PWA sin actualizar
              CONCAT(co.nombre, ' ', co.apellidos) AS coordinador_nombre,
              -- Ambulancias: las asignaciones vivas
              (SELECT COUNT(*) FROM asignaciones_libres a
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada') AS num_vehiculos,
              -- Sus nombres, para la tarjeta del listado (2026-10-17). Van
              -- con «|» porque un alias puede llevar coma; puede repetirse
              -- una ambulancia (dos turnos) y la PWA lo junta
              (SELECT GROUP_CONCAT(COALESCE(v.alias, v.matricula, 'Solo personal') ORDER BY a.fecha_inicio, a.id SEPARATOR '|')
                 FROM asignaciones_libres a LEFT JOIN vehicles v ON v.id = a.vehicle_id
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada') AS vehiculos_nombres,
              -- Personas distintas: el equipo del trabajo y, además, quien
              -- vaya en una ambulancia sin estar en él
              (SELECT COUNT(*) FROM trabajo_usuarios tu WHERE tu.trabajo_id = t.id)
              + (SELECT COUNT(DISTINCT au.user_id) FROM asignacion_usuarios au
                   JOIN asignaciones_libres a ON a.id = au.asignacion_id
                  WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada'
                    AND NOT EXISTS (SELECT 1 FROM trabajo_usuarios tu2
                                     WHERE tu2.trabajo_id = t.id AND tu2.user_id = au.user_id)) AS num_usuarios,
              ${conPresupuesto ? `pr.id AS presupuesto_id, pr.anio AS presupuesto_anio, pr.numero AS presupuesto_numero,
              pr.estado AS presupuesto_estado, DATE_FORMAT(pr.valido_hasta, '%Y-%m-%d') AS presupuesto_valido_hasta,` : ''}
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
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado IN ('programada','activa')) AS ambulancias_abiertas
       FROM trabajos t
       JOIN users u ON t.created_by = u.id
       LEFT JOIN users co ON co.id = t.coordinador_user_id
       LEFT JOIN trabajos tp ON tp.id = t.trabajo_padre_id AND tp.deleted_at IS NULL
       ${conPresupuesto ? 'LEFT JOIN presupuestos pr ON pr.id = t.presupuesto_id' : ''}
       ${where}
       ORDER BY ${ORDEN_LISTADO_TRABAJOS}
       LIMIT ? OFFSET ?`,
      // Los ? del SELECT (el recuento y «sin cerrar») van antes que los del
      // WHERE, y el del ORDER BY después
      [...paramsRevisar, limite, ...params, limite, limit, offset]
    );

    const data = conPresupuesto ? rows.map(conMarcaPresupuesto) : rows;
    return paginated(res, { data, total, page, limit });
  } catch (err) {
    next(err);
  }
}

/** Fila del listado → `presupuesto: { id, numero, estado_efectivo }` (o null) en vez de sus columnas sueltas. */
function conMarcaPresupuesto(fila) {
  const { presupuesto_anio, presupuesto_numero, presupuesto_estado, presupuesto_valido_hasta, ...resto } = fila;
  return {
    ...resto,
    presupuesto: resto.presupuesto_id
      ? resumenPresupuesto({ id: resto.presupuesto_id, anio: presupuesto_anio, numero: presupuesto_numero,
          estado: presupuesto_estado, valido_hasta: presupuesto_valido_hasta })
      : null,
  };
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
// trabajo en el que está sin ir en ninguna (lo coordina o está en su equipo),
// con las del trabajo. Las asignaciones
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
              t.fecha_inicio, t.fecha_fin, t.coordinador_como_conductor,
              ${ES_COORDINADOR} AS soy_coordinador
       FROM trabajos t
       WHERE t.deleted_at IS NULL
         AND t.fecha_inicio < ? AND t.fecha_fin > ?
         AND ${FILTRO_PROPIOS}
         AND NOT EXISTS (SELECT 1 FROM asignaciones_libres am
                           JOIN asignacion_usuarios aum ON aum.asignacion_id = am.id
                          WHERE am.trabajo_id = t.id AND am.deleted_at IS NULL
                            AND am.estado <> 'cancelada' AND aum.user_id = ?)`,
      [uid, hasta, desde, ...propios(uid), uid]
    );

    const entradas = [
      ...ambulancias.map(({ rol, ...a }) => ({
        ...a,
        mi_papel: rol === 'responsable' ? 'responsable' : 'equipo',
      })),
      ...sinAmbulancia.map(({ soy_coordinador, coordinador_como_conductor, ...t }) => ({
        ...t,
        coordinador_como_conductor: !!Number(coordinador_como_conductor),
        asignacion_id: null, asignacion_estado: null, vehiculo: null,
        mi_papel: soy_coordinador ? 'coordinador' : 'equipo_trabajo',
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
    const t = await getTrabajoCompleto(parseInt(req.params.id), req.user);
    if (!t) return notFound(res, 'Trabajo');

    const vista = vistaParaUsuario(t, req.user);
    if (!vista) return forbidden(res, 'No tienes acceso a este trabajo');

    return success(res, vista);
  } catch (err) {
    next(err);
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
    if (!miembros.responsables) {
      return { error: soloPersonal ? 'Cada ambulancia necesita al menos un responsable' : 'Cada ambulancia necesita al menos un conductor' };
    }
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
      ...(amb.encadenar_a != null && { encadenar_a: Number(amb.encadenar_a) }),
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
/**
 * Trabajos encadenados (v61) en el alta: lee `trabajo_padre_id`, `vuelta_base` y,
 * por ambulancia, `encadenar_a` (asignación del padre desde la que se encadena;
 * varias ambulancias pueden encadenarse, cada una a SU raíz). Formato v12.0.0:
 * un `encadenar_a` suelto en el cuerpo vale para la ambulancia con el mismo
 * vehículo. Devuelve `{ padreId, tramos: Map(indice -> { raiz, nuevaVueltaBase,
 * avisos }), raices }` o `{ error, status, notFound }`. Una ambulancia sin
 * `encadenar_a` es una asignación normal con su propia salida.
 */
async function leerEncadenado(body, { ambulancias, horario, fecha_inicio, fecha_fin }) {
  const padreId = body.trabajo_padre_id != null ? Number(body.trabajo_padre_id) : null;
  const encadenarSuelto = body.encadenar_a != null ? Number(body.encadenar_a) : null;
  const hayPorAmb = ambulancias.some(a => a.encadenar_a != null);
  const sinTramos = { tramos: new Map(), raices: [] };
  if (!padreId) {
    return (encadenarSuelto || hayPorAmb) ? { error: 'encadenar_a necesita trabajo_padre_id' } : sinTramos;
  }
  const [padre] = await query('SELECT id FROM trabajos WHERE id = ? AND deleted_at IS NULL', [padreId]);
  if (!padre.length) return { error: 'Trabajo', notFound: true };
  if (!encadenarSuelto && !hayPorAmb) return { padreId, ...sinTramos };

  // Raíz de la asignación indicada, que tiene que ser del trabajo padre
  const leerRaiz = async (id) => {
    const desde = await asignaciones.getAsignacionCompleta(id);
    if (!desde) return { error: 'Asignación', notFound: true };
    if (desde.trabajo_id !== padreId) {
      return { error: 'La asignación desde la que se encadena no es del trabajo padre' };
    }
    const raiz = desde.tramo_de ? await asignaciones.getAsignacionCompleta(desde.tramo_de, { sinTramos: true }) : desde;
    return raiz ? { raiz } : { error: 'Asignación', notFound: true };
  };

  // indice -> id desde el que se encadena (por ambulancia, o el suelto antiguo)
  const pedidos = new Map();
  ambulancias.forEach((a, i) => { if (a.encadenar_a != null) pedidos.set(i, a.encadenar_a); });
  let sueltoPorVehiculo = null;
  if (encadenarSuelto && !hayPorAmb) {
    const r = await leerRaiz(encadenarSuelto);
    if (r.error) return r;
    const i = ambulancias.findIndex(a => !a.solo_personal && a.vehicle_id === r.raiz.vehicle_id);
    // Otra ambulancia: trabajo enlazado normal, con su propia salida y vuelta
    if (i < 0 || ambulancias.length !== 1) return { padreId, ...sinTramos };
    sueltoPorVehiculo = { i, raiz: r.raiz };
  }

  const vuelta = body.vuelta_base ? instanteUtc(body.vuelta_base) : null;
  const tramos = new Map();
  const usadas = new Set();
  const candidatos = sueltoPorVehiculo ? [[sueltoPorVehiculo.i, null]] : [...pedidos.entries()];
  for (const [i, idDesde] of candidatos) {
    const amb = ambulancias[i];
    if (amb.solo_personal) return { error: 'Una asignación de solo personal no se encadena' };
    let raiz;
    if (sueltoPorVehiculo) raiz = sueltoPorVehiculo.raiz;
    else {
      if (!Number.isInteger(idDesde) || idDesde < 1) return { error: 'encadenar_a no es válido' };
      const r = await leerRaiz(idDesde);
      if (r.error) return r;
      raiz = r.raiz;
      if (amb.vehicle_id !== raiz.vehicle_id) {
        return { error: 'Una ambulancia solo puede encadenarse a su propia asignación (misma ambulancia). Para otra ambulancia, no mandes encadenar_a: es una salida propia' };
      }
    }
    if (usadas.has(raiz.id)) return { error: 'Dos ambulancias no pueden encadenarse a la misma asignación' };
    usadas.add(raiz.id);

    const motivo = encadenados.motivoNoEncadena(raiz);
    if (motivo) return { error: motivo };
    if (amb.horario_propio || horario?.length) {
      return { error: 'Un trabajo encadenado no admite horario por días' };
    }
    const ini = instanteUtc(amb.fecha_inicio), fin = instanteUtc(amb.fecha_fin);
    if (fin - ini >= 24 * 3600 * 1000) return { error: 'Un trabajo encadenado es de un día: de menos de 24 horas' };
    if (ini < instanteUtc(raiz.fecha_inicio)) {
      return { error: 'El trabajo encadenado no puede empezar antes que la salida de la ambulancia' };
    }
    const avisosEnc = [];
    const finEventoRaiz = raiz.trabajo?.evento_fin;
    if (finEventoRaiz && ini < instanteUtc(finEventoRaiz)) {
      avisosEnc.push('Empieza antes de que acabe el evento del trabajo anterior: solo puede haber un evento abierto a la vez');
    }
    let nuevaVueltaBase = null;
    if (vuelta && vuelta < fin) {
      return { error: 'La vuelta a base no puede ser anterior al fin del trabajo encadenado' };
    }
    const finRaiz = instanteUtc(raiz.fecha_fin);
    if (vuelta && vuelta > finRaiz) nuevaVueltaBase = body.vuelta_base;
    else if (!vuelta && fin > finRaiz) {
      return { error: 'Indica la vuelta a base prevista: el trabajo encadenado acaba después de la vuelta actual' };
    }
    tramos.set(i, { indice: i, raiz, nuevaVueltaBase, avisos: avisosEnc });
  }
  const raices = [...tramos.values()].map(t => t.raiz).sort((x, y) => x.id - y.id);
  return { padreId, tramos, raices };
}

/**
 * Trabajos encadenados (v61): el aviso cuando, al crear o alargar un hijo que va
 * en la misma salida, se retrasan la vuelta a base de la raíz y/o el fin del
 * trabajo padre. Mismo texto en el front (`utils/encadenados.js`).
 */
const MSG_ENCADENADO_ATRASADO = 'La fecha de fin de asignación se ha atrasado para envolver ambos trabajos. '
  + 'Revisa que esté correcta en el trabajo padre y modifícala si fuera necesario.';

/**
 * Bloquea el trabajo (FOR UPDATE) y devuelve su `fecha_fin`, o null si no está o
 * ya está cerrado (finalizado): el fin de un trabajo cerrado no se
 * retrasa, que cambiaría sus horas en los informes.
 */
async function bloquearFinTrabajo(conn, trabajoId) {
  const [filas] = await conn.execute(
    'SELECT fecha_fin, estado FROM trabajos WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [trabajoId]);
  const fila = filas?.[0];
  if (!fila || ['finalizado', 'finalizado_anticipado'].includes(fila.estado)) return null;
  return fila.fecha_fin ?? null;
}

/**
 * Retrasa (nunca adelanta) el fin del trabajo padre hasta el mayor de
 * `candidatos` (vueltas a base de sus raíces y fin del hijo), con GREATEST para
 * que dos cambios cruzados no se lo acorten. Es un UPDATE directo: NO pasa por
 * el «alargar el trabajo» de PUT /trabajos/:id, así que no arrastra el fin de
 * sus otras ambulancias. Devuelve `{ trabajo_id, antes, despues }` o null.
 */
async function atrasarFinPadre(conn, padreId, finAntes, candidatos) {
  if (!padreId || !finAntes) return null;
  const objetivo = new Date(Math.max(...candidatos.filter(Boolean).map(f => instanteUtc(f).getTime())));
  if (!(objetivo > instanteUtc(finAntes))) return null;
  await conn.execute('UPDATE trabajos SET fecha_fin = GREATEST(fecha_fin, ?) WHERE id = ?', [objetivo, padreId]);
  return { trabajo_id: padreId, antes: finAntes, despues: objetivo };
}

/** `{ vuelta_base: [{ asignacion_id, antes, despues }], trabajo_padre }` o null si no se movió nada. */
function atrasadoEncadenado(raices, padre) {
  if (!raices.length && !padre) return null;
  return {
    vuelta_base: raices.map(r => ({ asignacion_id: r.id, antes: r.antes, despues: r.despues })),
    trabajo_padre: padre,
  };
}

/** La auditoría de lo que el encadenado `trabajoId` ha retrasado (raíces y padre). */
function auditarAtrasoEncadenado(req, atrasado, trabajoId) {
  if (!atrasado) return;
  for (const v of atrasado.vuelta_base) {
    logAudit({
      userId: req.user.id, userInfo: req.user.username, action: 'update_asignacion',
      entityType: 'asignacion', entityId: v.asignacion_id,
      details: { cambios: { fecha_fin: { antes: v.antes, despues: v.despues } }, por_encadenado: trabajoId },
      ip: req.ip,
    });
  }
  if (atrasado.trabajo_padre) {
    const p = atrasado.trabajo_padre;
    logAudit({
      userId: req.user.id, userInfo: req.user.username, action: 'update_trabajo',
      entityType: 'trabajo', entityId: p.trabajo_id,
      details: { fecha_fin: { antes: p.antes, despues: p.despues }, por_encadenado: trabajoId },
      ip: req.ip,
    });
  }
}

async function createTrabajo(req, res, next) {
  try {
    const { nombre, tipo, fecha_inicio, fecha_fin } = req.body;

    if (instanteUtc(fecha_fin) <= instanteUtc(fecha_inicio)) {
      return error(res, 'fecha_fin debe ser posterior a fecha_inicio', 400);
    }
    // Trabajo que nace de un presupuesto (v70): solo quien gestiona presupuestos
    const presupuestoId = req.body.presupuesto_id != null ? parseInt(req.body.presupuesto_id) : null;
    if (presupuestoId && !vePresupuesto(req.user)) {
      return forbidden(res, 'No tienes permiso para crear un trabajo desde un presupuesto');
    }
    // El formulario anterior a v33 manda `vehiculos`: quien lo envíe tiene la
    // app sin actualizar.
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

    // Trabajo encadenado (v61): `trabajo_padre_id` lo enlaza; con `encadenar_a`
    // y la MISMA ambulancia, además va dentro de su salida como un tramo.
    const enc = await leerEncadenado(req.body, { ambulancias, horario, fecha_inicio, fecha_fin });
    if (enc.error) return enc.notFound ? notFound(res, enc.error) : error(res, enc.error, enc.status || 400);
    const eventoFinal = enc.tramos.size ? (evento?.inicio ? evento : { inicio: fecha_inicio, fin: fecha_fin }) : evento;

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

    let trabajoId, asignacionIds, atrasado;
    try {
    ({ trabajoId, asignacionIds, atrasado } = await transaction(async (conn) => {
      // Alta de un tramo: lo PRIMERO es bloquear la raíz y volver a mirar que
      // sigue abierta (si se cierra en el hueco, 409). Asignaciones antes que
      // trabajos (orden de bloqueo, §6.1).
      // Con varias raíces, en orden de id (`enc.raices` ya viene ordenada).
      const finRaizBloqueada = new Map();
      for (const r of enc.raices) {
        const [filaRaiz] = await conn.execute(
          'SELECT id, estado, fecha_fin FROM asignaciones_libres WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [r.id]);
        if (!filaRaiz?.length || !['programada', 'activa'].includes(filaRaiz[0].estado)) {
          throw new FichajeRechazado(409, 'La ambulancia ya ha vuelto o la asignación se ha cancelado: crea un trabajo normal');
        }
        finRaizBloqueada.set(r.id, filaRaiz[0].fecha_fin ?? r.fecha_fin);
      }
      // Y el trabajo padre, después de las asignaciones (orden de bloqueo): su
      // fin se retrasa para envolver la vuelta a base de la salida
      const finPadreAntes = enc.tramos.size ? await bloquearFinTrabajo(conn, enc.padreId) : null;
      // El presupuesto, bloqueado y aceptado: si lo deshacen en el hueco, 409
      if (presupuestoId) {
        const [pres] = await conn.execute('SELECT estado FROM presupuestos WHERE id = ? FOR UPDATE', [presupuestoId]);
        if (!pres?.length) throw new FichajeRechazado(404, 'Presupuesto no encontrado');
        if (pres[0].estado !== 'aceptado') {
          throw new FichajeRechazado(409, 'Solo se crea un trabajo desde un presupuesto aceptado');
        }
      }
      const [result] = await conn.execute(
        `INSERT INTO trabajos (identificador, nombre, descripcion, ubicacion, ubicacion_url, tipo,
                               fecha_inicio, fecha_fin, evento_inicio, evento_fin,
                               coordinador_user_id, created_by, estado, fotos_opcionales, trabajo_padre_id, coordinador_como_conductor,
                               presupuesto_id, formacion, telefono_contacto)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [identificador, nombre, textoOpcional(req.body.descripcion) ?? null,
         textoOpcional(req.body.ubicacion) ?? null, textoOpcional(req.body.ubicacion_url) ?? null,
         tipo, fecha_inicio, fecha_fin, eventoFinal?.inicio ?? null, eventoFinal?.fin ?? null,
         coordIds[0] ?? null, req.user.id,
         previsto ? TRABAJO_ESTADOS.PREVISTO : TRABAJO_ESTADOS.PROGRAMADO,
         // v78, aquí y no al final: los tests leen los parámetros desde los dos extremos
         req.body.fotos_opcionales === true ? 1 : 0,
         enc.padreId ?? null, req.body.coordinador_como_conductor === true ? 1 : 0,
         presupuestoId || null, req.body.formacion === true ? 1 : 0,
         // v75, al final para no mover el orden de los demás
         textoOpcional(req.body.telefono_contacto) ?? null]
      );
      const nuevoId = result.insertId;
      if (coordIds.length) await coordinadores.guardarCoordinadores(conn, nuevoId, coordIds);
      for (const userId of equipo) {
        await conn.execute(
          'INSERT IGNORE INTO trabajo_usuarios (trabajo_id, user_id) VALUES (?, ?)', [nuevoId, userId]);
      }
      if (horario?.length) await jornadas.guardarHorarioTrabajo(conn, nuevoId, horario);
      const ids = [];
      for (const [i, { encadenar_a: _e, ...amb }] of ambulancias.entries()) {
        const tramo = enc.tramos.get(i);
        const asigId = await asignaciones.insertarAsignacion(conn,
          { ...amb, trabajo_id: nuevoId, ...(tramo && { tramo_de: tramo.raiz.id }) }, req.user.id);
        const suyas = amb.horario_propio ? amb.horario
          : jornadas.tramosDentro(horario, amb.fecha_inicio, amb.fecha_fin);
        if (suyas?.length) await jornadas.aplicarJornadas(conn, asigId, suyas);
        ids.push(asigId);
      }
      // La vuelta a base de la ambulancia se retrasa si el tramo acaba después
      const vueltas = [];
      const raicesAtrasadas = [];
      for (const r of enc.raices) {
        const { nuevaVueltaBase } = [...enc.tramos.values()].find(t => t.raiz.id === r.id);
        const antes = finRaizBloqueada.get(r.id);
        if (!nuevaVueltaBase || instanteUtc(nuevaVueltaBase) <= instanteUtc(antes)) {
          vueltas.push(antes);
          continue;
        }
        // GREATEST: dos altas a la vez no se pisan la vuelta a base hacia atrás
        await conn.execute('UPDATE asignaciones_libres SET fecha_fin = GREATEST(fecha_fin, ?) WHERE id = ?',
          [nuevaVueltaBase, r.id]);
        vueltas.push(nuevaVueltaBase);
        raicesAtrasadas.push({ id: r.id, antes, despues: instanteUtc(nuevaVueltaBase) });
      }
      // Botiquines (v68): retrasar la vuelta a base no puede dejar uno pisando otra asignación
      const botOcupado = await botiquinesSrv.botiquinOcupadoTrasMover(conn, raicesAtrasadas.map(r => r.id));
      if (botOcupado) throw new botiquinesSrv.BotiquinOcupado(botOcupado);
      const padreAtrasado = enc.tramos.size
        ? await atrasarFinPadre(conn, enc.padreId, finPadreAntes, [...vueltas, fecha_fin]) : null;
      await sincronizarEstadoTrabajo(conn, nuevoId);
      return { trabajoId: nuevoId, asignacionIds: ids,
               atrasado: atrasadoEncadenado(raicesAtrasadas, padreAtrasado) };
    }));
    } catch (err) {
      if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
      if (err instanceof botiquinesSrv.BotiquinOcupado) return error(res, err.message, 409);
      throw err;
    }
    auditarAtrasoEncadenado(req, atrasado, trabajoId);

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
      const tramo = enc.tramos.get(i);
      const gente = [...amb.responsables, ...amb.personal];
      const asig  = await asignaciones.getAsignacionCompleta(asignacionId);
      if (asig) avisos.avisarAsignacionNueva(asig, gente, { asignadoPor: req.user.id });
      avisosAlta.push({
        asignacion_id: asignacionId,
        vehicle_id: amb.vehicle_id,
        solo_personal: amb.solo_personal,
        solapes: await asignaciones.buscarSolapes(gente, amb.fecha_inicio, amb.fecha_fin, asignacionId,
          tramo ? tramo.raiz.id : 0),
        // buscarVehiculoOcupado con vehicle_id null devuelve [] sin consultar
        vehiculo_ocupado: await asignaciones.buscarVehiculoOcupado(
          amb.vehicle_id, amb.fecha_inicio, amb.fecha_fin, asignacionId, tramo ? tramo.raiz.id : 0),
        ...(tramo && { tramo_de: tramo.raiz.id, avisos_encadenado: [...tramo.avisos,
          ...(atrasado && (atrasado.trabajo_padre || atrasado.vuelta_base.some(v => v.asignacion_id === tramo.raiz.id))
            ? [MSG_ENCADENADO_ATRASADO] : [])] }),
        fuera_del_trabajo: asignaciones.fueraDelTrabajo({ fecha_inicio, fecha_fin }, amb.fecha_inicio, amb.fecha_fin),
      });
    }

    t = await getTrabajoCompleto(trabajoId, req.user);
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
                  ...(req.body.fotos_opcionales === true && { fotos_opcionales: true }),
                  ...(presupuestoId && { presupuesto_id: presupuestoId }),
                  ...(enc.padreId && { trabajo_padre: enc.padreId, ...(enc.tramos.size && { tramo_de: enc.raices.length === 1 ? enc.raices[0].id : enc.raices.map(r => r.id) }) }),
                  ...(evento?.inicio && { evento: { inicio: evento.inicio, fin: evento.fin } }),
                  equipo: equipo.length,
                  ...(horario?.length && { horario: jornadas.resumenHorario(horario) }) },
      ip: req.ip,
    });
    return created(res, t ? { ...vistaParaUsuario(t, req.user), avisos_alta: avisosAlta,
      ...(atrasado && { encadenado_atrasado: atrasado }) } : { id: trabajoId },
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
      `SELECT id, estado, fecha_inicio, fecha_fin, evento_inicio, evento_fin, coordinador_user_id, trabajo_padre_id,
              fotos_opcionales
       FROM trabajos WHERE id = ? AND deleted_at IS NULL`, [id]
    );
    if (!existing.length) return notFound(res, 'Trabajo');

    const actual = existing[0];
    if (CERRADOS.includes(actual.estado)) {
      return error(res, 'No se puede modificar un trabajo finalizado', 400);
    }
    // Las ambulancias y quién va en ellas se cambian en cada asignación;
    // `usuarios` sí vale: es el equipo del trabajo (2026-10-10).
    if (req.body.vehiculos !== undefined) {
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
    const telefonoContacto = textoOpcional(req.body.telefono_contacto);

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
    let conductores = [];
    // Encadenado (v61): lo que se ha retrasado (raíces y padre) al alargar sus tramos
    let atrasado = null;

    const equipo = idsDe(usuarios);
    if (equipo && equipo.some(id => !Number.isInteger(id) || id < 1)) {
      return error(res, 'El equipo debe ser una lista de ids de usuario válidos', 400);
    }

    // Quien ya iba en el trabajo no bloquea la edición aunque lo hayan dado de baja
    const [miembros] = await query(
      `SELECT tu.user_id FROM trabajo_usuarios tu WHERE tu.trabajo_id = ?`,
      [id]
    );
    const malos = await usuariosNoValidos(
      [...(equipo || []), ...(coordNuevos || [])],
      [...miembros.map(m => m.user_id), ...coordActuales, actual.coordinador_user_id].filter(Boolean)
    );
    if (malos.length) {
      return error(res, `Usuarios inexistentes o dados de baja: ${malos.join(', ')}`, 400);
    }

    await transaction(async (conn) => {
      // Un horario nuevo toca las jornadas de sus ambulancias: sus filas se
      // bloquean LO PRIMERO, antes que el trabajo. Es el orden de todos los
      // demás caminos (finalizar, activar, editar una ambulancia, el cron:
      // asignación → trabajo); al revés, cambiar el horario a la vez que un
      // técnico finaliza podía interbloquearse (revisión del 2026-10-18).
      if (cambiaHorario || moverFin) {
        // Encadenado (v61): las raíces de sus tramos se bloquean ANTES que los
        // tramos (una raíz siempre tiene un id menor: orden de bloqueo por id)
        const finRaiz = new Map();
        if (moverFin && actual.trabajo_padre_id) {
          const [raices] = await conn.execute(
            `SELECT DISTINCT tramo_de FROM asignaciones_libres
              WHERE trabajo_id = ? AND tramo_de IS NOT NULL AND deleted_at IS NULL`, [id]);
          const idsRaiz = (raices || []).map(r => r.tramo_de).filter(Boolean);
          if (idsRaiz.length) {
            const [filasRaiz] = await conn.execute(
              `SELECT id, estado, deleted_at, fecha_fin FROM asignaciones_libres
                WHERE id IN (${idsRaiz.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`, idsRaiz);
            // Solo las salidas abiertas: la vuelta de una ya cerrada o cancelada no
            // se toca (son sus horas reales, revisión del 2026-12-09)
            for (const r of filasRaiz || []) {
              if (!r.deleted_at && ['programada', 'activa'].includes(r.estado)) finRaiz.set(r.id, r.fecha_fin);
            }
          }
        }
        const [bloqueadas] = await conn.execute(
          'SELECT id, vehicle_id, estado, fecha_inicio, fecha_fin, deleted_at, tramo_de FROM asignaciones_libres WHERE trabajo_id = ? ORDER BY id FOR UPDATE',
          [id]);
        if (moverFin) {
          // El padre (id menor) antes que este trabajo, si hay raíces que mover
          const finPadreAntes = finRaiz.size && actual.trabajo_padre_id
            ? await bloquearFinTrabajo(conn, actual.trabajo_padre_id) : null;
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
          // Un tramo alargado más allá de la vuelta a base de su raíz la
          // retrasa (nunca la adelanta), como el alta: si no, «Sin cerrar» y
          // «ambulancia ocupada», que miran la raíz, se quedaban cortos
          // (2026-12-09). Y el padre se retrasa para envolver a los dos.
          const raicesMovidas = [...new Set(movidas.map(a => a.tramo_de).filter(r => finRaiz.has(r)))];
          const raicesAtrasadas = [];
          const vueltas = [];
          for (const r of raicesMovidas) {
            const antes = finRaiz.get(r);
            if (instanteUtc(fecha_fin) <= instanteUtc(antes)) { vueltas.push(antes); continue; }
            await conn.execute('UPDATE asignaciones_libres SET fecha_fin = GREATEST(fecha_fin, ?) WHERE id = ?',
              [fecha_fin, r]);
            vueltas.push(fecha_fin);
            raicesAtrasadas.push({ id: r, antes, despues: instanteUtc(fecha_fin) });
          }
          // Botiquines (v68): alargar no puede dejar uno pisando otra asignación
          // (los tramos no llevan botiquines: van en su raíz)
          const botOcupado = await botiquinesSrv.botiquinOcupadoTrasMover(conn,
            [...movidas.filter(a => !a.tramo_de).map(a => a.id), ...raicesAtrasadas.map(r => r.id)]);
          if (botOcupado) throw new botiquinesSrv.BotiquinOcupado(botOcupado);
          const padreAtrasado = raicesMovidas.length
            ? await atrasarFinPadre(conn, actual.trabajo_padre_id, finPadreAntes, [...vueltas, fecha_fin]) : null;
          atrasado = atrasadoEncadenado(raicesAtrasadas, padreAtrasado);
        }
      }
      const updates = [];
      const vals    = [];
      if (nombre       !== undefined) { updates.push('nombre = ?');       vals.push(nombre); }
      if (descripcion  !== undefined) { updates.push('descripcion = ?');  vals.push(descripcion); }
      if (ubicacion    !== undefined) { updates.push('ubicacion = ?');    vals.push(ubicacion); }
      if (ubicacionUrl !== undefined) { updates.push('ubicacion_url = ?'); vals.push(ubicacionUrl); }
      if (telefonoContacto !== undefined) { updates.push('telefono_contacto = ?'); vals.push(telefonoContacto); }
      if (tipo         !== undefined) { updates.push('tipo = ?');         vals.push(tipo); }
      if (typeof req.body.coordinador_como_conductor === 'boolean') {
        updates.push('coordinador_como_conductor = ?'); vals.push(req.body.coordinador_como_conductor ? 1 : 0);
      }
      // v74: se puede corregir después; el informe es en vivo, así que deja de
      // contar (o vuelve a contar) en cuanto se guarda, salvo un mes ya archivado
      if (typeof req.body.formacion === 'boolean') {
        updates.push('formacion = ?'); vals.push(req.body.formacion ? 1 : 0);
      }
      // v78: efecto inmediato; desmarcar no anula lo ya omitido
      if (typeof req.body.fotos_opcionales === 'boolean') {
        updates.push('fotos_opcionales = ?'); vals.push(req.body.fotos_opcionales ? 1 : 0);
      }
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
        // Los conductores de las ambulancias vivas entran solos: reescribir el
        // equipo no los saca (SELECT plano y luego INSERT ... VALUES)
        conductores = await asignaciones.conductoresDelTrabajo(id, (sql, p) => conn.execute(sql, p));
        await asignaciones.conductorAlEquipo(conn, id, conductores);
      }
    });

    auditarAtrasoEncadenado(req, atrasado, id);
    const t = await getTrabajoCompleto(id, req.user);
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
          solapes: await asignaciones.buscarSolapes(gente, asig.fecha_inicio, asig.fecha_fin, m.id,
            encadenados.raizDe(asig)),
          vehiculo_ocupado: await asignaciones.buscarVehiculoOcupado(
            m.vehicle_id, asig.fecha_inicio, asig.fecha_fin, m.id, encadenados.raizDe(asig)),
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
    // nada nuevo que saber, y el coordinador nuevo ya tiene el suyo.
    if (equipo !== undefined) {
      const yaIban = new Set(miembros.map(m => m.user_id));
      avisos.avisarEquipoTrabajo(t,
        equipo.filter(id => !yaIban.has(id) && !entranCoord.includes(id) && !conductores.includes(id)),
        { asignadoPor: req.user.id });
    }
    const fotosOpc = req.body.fotos_opcionales;
    const cambiaFotosOpc = typeof fotosOpc === 'boolean' && fotosOpc !== !!Number(actual.fotos_opcionales);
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
                  ...(cambiaHorario && { horario_antes: horarioAntes, horario: horarioNuevo }),
                  // «Editar» la manda siempre: solo se anota si cambia de verdad
                  ...(cambiaFotosOpc && { fotos_opcionales: { antes: !fotosOpc, despues: fotosOpc } }) },
      ip: req.ip,
    });
    return success(res, { ...t, ambulancias_alargadas: movidas.length, avisos_alta: avisosAlta,
      ...(atrasado && { encadenado_atrasado: atrasado, avisos_encadenado: [MSG_ENCADENADO_ATRASADO] }),
      ambulancias_no_alargadas: noMovidas.map(m => {
        const a = deLaFicha(m.id);
        return { id: m.id, nombre: a.vehiculo_alias || a.matricula || (a.solo_personal ? 'Solo personal' : `#${m.id}`) };
      }) }, 'Trabajo actualizado');
  } catch (err) {
    if (err instanceof botiquinesSrv.BotiquinOcupado) return error(res, err.message, 409);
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
    const MSG_CON_TRAMOS = 'No se puede eliminar: lleva trabajos encadenados en su salida. Elimina o cancela antes esos trabajos';
    const empezada = (lista) => lista.some(a => a.estado === 'activa' || a.estado === 'finalizada');
    const [asigs] = await query(
      'SELECT estado FROM asignaciones_libres WHERE trabajo_id = ? AND deleted_at IS NULL', [id]
    );
    if (empezada(asigs)) return error(res, MSG_EMPEZADA, 400);
    // Trabajos encadenados (v61): con tramos colgando de su salida no se borra
    const [conTramos] = await query(
      `SELECT tr.id FROM asignaciones_libres r
       JOIN asignaciones_libres tr ON tr.tramo_de = r.id AND tr.deleted_at IS NULL AND tr.estado <> 'cancelada'
       WHERE r.trabajo_id = ? AND r.deleted_at IS NULL LIMIT 1`, [id]
    );
    if (conTramos?.length) return error(res, MSG_CON_TRAMOS, 400);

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
              ${ES_COORDINADOR} AS soy_coordinador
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
    const motivo = motivoNoSeCierra(trabajo, asigs.map(a => a.estado));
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

    const t = await getTrabajoCompleto(id, req.user);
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
      `SELECT t.id, t.identificador, t.nombre, t.estado, t.coordinador_user_id
       FROM trabajos t WHERE t.id = ? AND t.deleted_at IS NULL`,
      [id]
    );
    if (!rows.length) return notFound(res, 'Trabajo');
    const trabajo = rows[0];

    const asigs = await leerAsignacionesDelTrabajo(id);
    const instante = ahora();
    const motivo = motivoNoVuelveAProgramado(trabajo, asigs, instante);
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

    const t = await getTrabajoCompleto(id, req.user);
    return success(res, vistaParaUsuario(t, req.user), 'El trabajo vuelve a estar programado');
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
              t.coordinador_como_conductor,
              ${ES_COORDINADOR} AS soy_coordinador,
              EXISTS (SELECT 1 FROM trabajo_usuarios te
                       WHERE te.trabajo_id = t.id AND te.user_id = ?) AS en_equipo,
              (SELECT GROUP_CONCAT(COALESCE(v.alias, v.matricula, 'Solo personal') ORDER BY a.fecha_inicio, a.id SEPARATOR ', ')
                 FROM asignaciones_libres a LEFT JOIN vehicles v ON v.id = a.vehicle_id
                WHERE a.trabajo_id = t.id AND a.deleted_at IS NULL AND a.estado <> 'cancelada') AS vehiculos_resumen
       FROM trabajos t
       ${where}
       -- Abiertos primero (en marcha, luego programados, por inicio); los
       -- cerrados al final, del más reciente al más antiguo
       ORDER BY ${cerrado}, FIELD(t.estado, 'activo', 'pendiente_cierre', 'programado'),
                IF(${cerrado}, NULL, t.fecha_inicio) ASC, t.fecha_inicio DESC, t.id
       LIMIT ? OFFSET ?`,
      [uid, uid, ...propios(uid), limit, offset]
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
      coordinador_como_conductor: !!Number(r.coordinador_como_conductor),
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
  misTrab,
  // Para los tests
  sincronizarEstadoTrabajo, vistaParaUsuario, leerAmbulancias, motivoNoSeCierra,
  motivoNoVuelveAProgramado,
};
