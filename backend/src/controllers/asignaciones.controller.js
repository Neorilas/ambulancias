/**
 * controllers/asignaciones.controller.js
 * CRUD de asignaciones libres de vehículo + flujo de finalización con evidencias
 */

'use strict';

const { query, transaction }    = require('../config/database');
const { success, created, error, notFound, forbidden, paginated } =
  require('../utils/response.utils');
const { PAGINATION, IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN, IMAGEN_TIPOS_GENERAL, PERMISSIONS,
  INICIO_ANTICIPADO_MAX_MINUTOS, INICIO_TARDIO_MINUTOS, FOTOS_INICIO_TARDE_MINUTOS } =
  require('../config/constants');
const { hasPermission } = require('../middleware/roles.middleware');
const { deleteFile }             = require('../middleware/upload.middleware');
const { logAudit }               = require('../services/auditoria.service');
const { ahora, fechaEnEspana, diaYHoraEnEspana, instanteUtc } = require('../utils/fecha.utils');
const { errorMotivo }            = require('../utils/motivo.utils');
const { SQL_FIJAR_PROXIMO_MANTENIMIENTO } = require('../utils/mantenimiento.utils');
const avisos                     = require('../services/avisosAsignacion.service');
const vigilancia                 = require('../services/vigilancia.service');
const botiquinesSrv              = require('../services/botiquines.service');
const estadoTrabajo              = require('../services/estadoTrabajo.service');
const jornadasSrv                = require('../services/jornadas.service');
const materialGastado            = require('../services/materialGastado.service');
const gastoServicio              = require('../services/gastoServicio.service');
const revisionMaterial           = require('../services/revisionMaterial.service');
const { normalizarComprobaciones } = require('../services/comprobacionesFin.service');
const encadenados                = require('../services/encadenados.service');
// Lo que se descubre dentro de la transacción, con las filas bloqueadas: se deshace y se contesta
const { FichajeRechazado }      = require('../utils/fichajeRechazado');
const { evaluarSaltoKm, KM_UMBRALES } = require('../utils/km.utils');
const { huboGastoMaterial }     = require('../utils/gastoMaterial');
const { firmarUrl }             = require('../utils/firmaUploads.utils');
const { marcarFinEventoEnBase, esDeRevision, veRevisionFinEvento, SQL_REVISAR_FIN_EVENTO, paramsRevisarFinEvento } = require('../services/revisionFinEvento.service');
const { getProgreso, getAsignacionCompleta, fueraDelTrabajo, insertarAsignacion, leerMiembros, usuariosNoValidos, guardarMiembros,
  buscarSolapes, buscarVehiculoOcupado, rolEnAsignacion, esCoordinador, puedeOperar, vehiculoYaEnTrabajo,
  ambulanciaEnOtroServicio, textoAmbulanciaEnOtroServicio, haEmpezado, limiteVueltaProgramada, SQL_SIN_EMPEZAR, textoHoraPasada,
  conductorAlEquipo, puedeOmitirFotos, fichaPara }
                                   = require('../services/asignaciones.service');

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

const MSG_SOLO_PERSONAL_SIN_VEHICULO = 'Esta asignación es solo de personal: no lleva ambulancia';

// Trabajos encadenados (v61, mapa §6.1): textos de lo que no se puede hacer en
// un tramo y de lo que se pide a la raíz.
const idRaiz = asig => asig.raiz?.trabajo_identificador || `#${asig.tramo_de}`;
const MSG_EVENTO_ABIERTO = f =>
  `Primero finaliza el evento anterior: pulsa «Fin evento/servicio» de ${encadenados.nombreTrabajo(f)}`;
const textoTramosVivos = tramos => tramos.map(t => t.identificador || `#${t.id}`).join(', ');

// ============================================================
// Helpers: la asignación dentro de su trabajo (v33)
// ============================================================

/**
 * El trabajo al que se quiere colgar una ambulancia. `abierto` es falso si ya
 * lo cerró el coordinador: entonces no admite ambulancias nuevas.
 */
async function cargarTrabajo(trabajoId) {
  const [rows] = await query(
    `SELECT t.id, t.nombre, t.estado, t.fecha_inicio, t.fecha_fin
     FROM trabajos t WHERE t.id = ? AND t.deleted_at IS NULL`,
    [trabajoId]
  );
  if (!rows.length) return null;
  return { ...rows[0], abierto: !estadoTrabajo.CERRADOS.includes(rows[0].estado) };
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

    // La portada abre el cierre con la fila del listado, sin pedir la ficha
    for (const fila of rows) fila.km_umbrales = KM_UMBRALES;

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

    return success(res, fichaPara(asig, req.user));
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

    // La ambulancia dentro de su trabajo (v33). Sigue siendo opcional,
    // pero ninguna pantalla ofrece ya el alta suelta (AsignacionList sin botón
    // de alta). Exigir trabajo_id es una decisión aparte.
    const trabajoId = req.body.trabajo_id ? Number(req.body.trabajo_id) : null;
    let trabajo = null;
    if (trabajoId) {
      trabajo = await cargarTrabajo(trabajoId);
      if (!trabajo) return notFound(res, 'Trabajo');
      if (!trabajo.abierto) return error(res, 'El trabajo ya está cerrado: no admite más ambulancias', 400);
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

    // Trabajos encadenados (v61): la ambulancia y el trabajo de un tramo van
    // con su salida, y una raíz con tramos vivos no se cancela ni cambia de
    // ambulancia sin deshacer antes la cadena.
    if (asig.tramo_de) {
      if (cambiaVehiculo) {
        return error(res, `No se puede cambiar la ambulancia de un trabajo encadenado: va con la salida de ${idRaiz(asig)}`, 400);
      }
      if (req.body.trabajo_id != null && Number(req.body.trabajo_id) !== asig.trabajo_id) {
        return error(res, 'No se puede pasar a otro trabajo un trabajo encadenado', 400);
      }
      if (estado === 'cancelada' && asig.llegada_servicio_at) {
        return error(res, 'No se puede cancelar: ya se ha pulsado «Inicio evento/servicio» en este trabajo', 400);
      }
    } else if (asig.tramos.length) {
      if (cambiaVehiculo) {
        return error(res, `No se puede cambiar la ambulancia: lleva trabajos encadenados (${textoTramosVivos(asig.tramos)})`, 400);
      }
      if (estado === 'cancelada') {
        return error(res, `No se puede cancelar: lleva trabajos encadenados. Cancela antes ${textoTramosVivos(asig.tramos)}`, 400);
      }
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
        // Las fotos omitidas (v77) eran de la ambulancia anterior
        if (cambiaVehiculo && asig.fotos_inicio_omitidas_at) {
          await conn.execute(
            `UPDATE asignaciones_libres
                SET fotos_inicio_omitidas_at = NULL, fotos_inicio_omitidas_por = NULL
              WHERE id = ?`, [asig.id]);
        }
        // Botiquines (v68): mover las horas no puede dejar uno pisando otra
        // asignación. Los tramos no llevan botiquines (van en la raíz).
        if ((cambiaInicio || cambiaFin) && !asig.tramo_de) {
          const ocupado = await botiquinesSrv.botiquinOcupadoTrasMover(conn, [asig.id]);
          if (ocupado) throw new botiquinesSrv.BotiquinOcupado(ocupado);
        }
        if (cambiaMiembros) await guardarMiembros(conn, asig.id, responsables, personal);
        if (trabajoFinal && !asig.solo_personal && (cambiaMiembros || cambiaTrabajo)) {
          await conductorAlEquipo(conn, trabajoFinal, responsables);
        }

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
      if (err instanceof botiquinesSrv.BotiquinOcupado) return error(res, err.message, 409);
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
      [...responsables, ...personal], updated.fecha_inicio, updated.fecha_fin, asig.id,
      encadenados.raizDe(updated));
    // La ambulancia solo se vuelve a mirar si cambia ella o las fechas: una
    // edición de notas no tiene por qué repetir un aviso que ya se dio.
    const instante = v => (v == null ? null : new Date(v).getTime());
    const cambianFechas = instante(updated.fecha_inicio) !== instante(asig.fecha_inicio)
                       || instante(updated.fecha_fin)    !== instante(asig.fecha_fin);
    const vehiculo_ocupado = (!updated.solo_personal && (cambiaVehiculo || cambianFechas))
      ? await buscarVehiculoOcupado(updated.vehicle_id, updated.fecha_inicio, updated.fecha_fin, asig.id,
        encadenados.raizDe(updated))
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
    const tramos = await encadenados.tramosDe(rows[0].id);
    if (tramos.length) {
      return error(res, `No se puede eliminar: lleva trabajos encadenados. Cancela o elimina antes ${textoTramosVivos(tramos)}`, 400);
    }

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
    if (asig.tramo_de) {
      return error(res, `Este trabajo va dentro de la asignación de la ambulancia en ${idRaiz(asig)}: al llegar, pulsa «Inicio evento/servicio»`, 400);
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
    return success(res, fichaPara(updated, req.user), 'Asignación activada');
  } catch (err) {
    next(err);
  }
}

/**
 * «Inicio evento/servicio» dentro de una cadena de trabajos encadenados (v61).
 * Bloquea la raíz y sus tramos por id, comprueba que no haya otro evento
 * abierto y sella la llegada. En un tramo sella también `inicio_real_at` (así
 * la alarma «sin iniciar» vale sin tocarla) y lo activa si estaba programado;
 * entonces sincroniza el estado de su trabajo (tras los bloqueos de
 * asignaciones). Devuelve el resultado del UPDATE.
 */
async function sellarLlegadaEnCadena(asig) {
  const raizId = encadenados.raizDe(asig);
  let result;
  await transaction(async (conn) => {
    const [filas] = await conn.execute(
      `SELECT al.id, al.estado, al.llegada_servicio_at, al.fin_servicio_at,
              t.identificador, t.nombre
       FROM asignaciones_libres al
       LEFT JOIN trabajos t ON t.id = al.trabajo_id
       WHERE (al.id = ? OR al.tramo_de = ?) AND al.deleted_at IS NULL AND al.estado <> 'cancelada'
       ORDER BY al.id FOR UPDATE OF al`,
      [raizId, raizId]
    );
    const cadena = Array.isArray(filas) ? filas : [];
    const abierto = encadenados.eventoAbiertoEnCadena(null, cadena, asig.id);
    if (abierto) throw new FichajeRechazado(400, MSG_EVENTO_ABIERTO(abierto));

    const instante = ahora();
    if (asig.tramo_de) {
      const aqui = cadena.find(f => f.id === asig.id);
      // `!aqui`: cancelado o borrado desde que se leyó la ficha
      if (!aqui || ['finalizada', 'cancelada'].includes(aqui.estado)) {
        throw new FichajeRechazado(400, 'No se puede registrar el inicio del evento/servicio: el trabajo ya está cerrado');
      }
      [result] = await conn.execute(
        `UPDATE asignaciones_libres
            SET llegada_servicio_at = ?, inicio_real_at = COALESCE(inicio_real_at, ?), estado = 'activa'
          WHERE id = ? AND llegada_servicio_at IS NULL
            AND estado <> 'cancelada' AND deleted_at IS NULL`,
        [instante, instante, asig.id]
      );
      if (result?.affectedRows && asig.estado === 'programada' && asig.trabajo_id) {
        await estadoTrabajo.sincronizarEstadoTrabajo(conn, asig.trabajo_id);
      }
    } else {
      [result] = await conn.execute(
        'UPDATE asignaciones_libres SET llegada_servicio_at = ? WHERE id = ? AND llegada_servicio_at IS NULL',
        [instante, asig.id]
      );
    }
  });
  return result;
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
    if (asig.tramo_de && asig.raiz?.jornadas?.length) return error(res, MSG_FICHA_POR_JORNADAS, 400);

    // Ya sellada: no-op. Se mira antes que el estado para que repetir la
    // pulsación (doble toque, reintento con mala red) no dé error aunque la
    // asignación se haya cerrado mientras tanto.
    if (asig.llegada_servicio_at) {
      return success(res, fichaPara(asig, req.user), 'La llegada ya estaba registrada');
    }

    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede registrar la llegada en una asignación ${asig.estado}`, 400);
    }
    // Un tramo (v61) no tiene salida ni fotos propias: mira las de su raíz
    const origen = asig.tramo_de ? (asig.raiz || {}) : asig;
    if (asig.tramo_de) {
      if (origen.estado !== 'activa' || !origen.inicio_real_at) {
        return error(res, `Primero hay que pulsar «Inicio de la asignación» en ${idRaiz(asig)}`, 400);
      }
    } else if (asig.estado !== 'activa' || !asig.inicio_real_at) {
      return error(res, 'Primero hay que pulsar «Inicio de la asignación»', 400);
    }
    if (!asig.progreso.inicio.completo) {
      return error(
        res,
        `Antes de la llegada sube las fotos de inicio (faltan: ${asig.progreso.inicio.faltantes.join(', ')})`,
        400
      );
    }
    if ((origen.revision_material || asig.revision_material).inicio_pendiente) {
      return error(res, 'Antes de la llegada haz la revisión de material de inicio', 400);
    }

    // `IS NULL` en el WHERE: si dos pulsaciones se cruzan, solo la primera
    // sella la hora y solo ella deja rastro en la auditoría.
    let result;
    if (asig.tramo_de || asig.tramos.length) {
      // En una cadena (v61) un solo evento abierto a la vez: se mira con toda
      // la cadena bloqueada (asignaciones por id, antes que el trabajo)
      try {
        result = await sellarLlegadaEnCadena(asig);
      } catch (err) {
        if (err instanceof FichajeRechazado) return error(res, err.message, err.status);
        throw err;
      }
    } else {
      [result] = await query(
        'UPDATE asignaciones_libres SET llegada_servicio_at = ? WHERE id = ? AND llegada_servicio_at IS NULL',
        [ahora(), asig.id]
      );
    }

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
    return success(res, fichaPara(updated, req.user), 'Inicio evento/servicio registrado');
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
      return success(res, fichaPara(asig, req.user), 'El fin del evento/servicio ya estaba registrado');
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
    return success(res, fichaPara(updated, req.user), 'Fin del evento/servicio registrado');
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

const MSG_JORNADA_CAMBIADA = 'El horario de esta ambulancia ha cambiado: recarga la ficha';

async function iniciarJornada(req, res, next) {
  try {
    const cargado = await cargarJornada(req, res, 'inicio');
    if (!cargado) return;
    const { asig, jornada } = cargado;

    // Ya sellada: no-op antes que nada más (doble toque, reintento con mala red)
    if (jornada.inicio_real_at) return success(res, fichaPara(asig, req.user), 'La jornada ya estaba iniciada');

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
    return success(res, fichaPara(updated, req.user), 'Jornada iniciada');
  } catch (err) {
    next(err);
  }
}

async function finalizarJornada(req, res, next) {
  try {
    const cargado = await cargarJornada(req, res, 'fin');
    if (!cargado) return;
    const { asig, jornada } = cargado;

    if (jornada.fin_real_at) return success(res, fichaPara(asig, req.user), 'La jornada ya estaba terminada');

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
    return success(res, fichaPara(updated, req.user), 'Jornada terminada');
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
    if (asig.tramo_de) {
      return error(res, `Se cierra en la asignación de la ambulancia, en ${idRaiz(asig)}, al volver a base`, 400);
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
    // Gasto por tandas durante el servicio (v67, §2.10): si hay tandas, el
    // texto se monta con ellas dentro de la transacción y lo que llegue en
    // `material_usado` no cuenta. La app nueva manda siempre
    // `gasto_revisado`; una vieja, no: si hay tandas, se le pide actualizar.
    const conTandas = Number(asig.num_tandas_gasto) > 0;
    const leeTandas = conTandas || req.body.gasto_revisado !== undefined;
    if (conTandas && req.body.gasto_revisado === undefined) {
      return error(res, 'Hay material apuntado durante el servicio: revísalo en el paso «Material utilizado». Si no te aparece, cierra y vuelve a abrir la app para actualizarla', 400);
    }
    // La app nueva lo manda en falso si no vio tandas (cargaba, o «No»):
    // 409 y el asistente vuelve al paso del material, ya con ellas
    if (conTandas && req.body.gasto_revisado !== true) {
      return error(res, 'Hay material gastado apuntado durante el servicio: revísalo y marca «He revisado…» antes de finalizar', 409);
    }
    if (!material && !conTandas) {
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

    // Ni dispararse: una cifra de más o los km de otra ambulancia dejaban el
    // contador tan alto que los cierres siguientes ya no cabían (regla de
    // arriba). Un salto raro pero posible se confirma; uno imposible, no.
    const salto = evaluarSaltoKm(km_fin, asig);
    if (salto.nivel === 'bloqueo') {
      return error(
        res,
        `${salto.texto} Revisa el cuentakilómetros. Si el dato es correcto, la oficina tiene que corregir antes los km en la ficha del vehículo.`,
        400, [{ field: 'km_fin', msg: salto.texto }]
      );
    }
    if (salto.nivel === 'aviso' && req.body.km_confirmado !== true) {
      // La coletilla es para una app vieja, que no sabe preguntar; la nueva
      // reconoce `km_confirmado` y enseña el `msg` con su botón.
      return error(
        res,
        `${salto.texto} Revisa el cuentakilómetros. Si el dato es correcto, cierra y vuelve a abrir la app para poder confirmarlo.`,
        400, [{ field: 'km_confirmado', msg: salto.texto }]
      );
    }

    // Validar que todas las evidencias (inicio y fin) están subidas (solo
    // personal no lleva: su progreso sale completo)
    const progreso = await getProgreso(asig.id, asig.solo_personal, asig);
    if (!progreso.inicio.completo) {
      return error(
        res,
        `No se puede finalizar: faltan fotos de INICIO (${progreso.inicio.faltantes.join(', ')}). Sube primero las fotos de inicio.`,
        400
      );
    }
    // Continuar sin las fotos de fin (v77): se confirma en la app y viaja con
    // el propio cierre, para no dejar una omisión colgando sin cerrar
    const omiteFin = !progreso.fin.completo && req.body.omitir_fotos_fin === true;
    if (omiteFin && !puedeOmitirFotos(asig, req.user)) {
      return forbidden(res, 'No puedes finalizar sin las fotos de esta asignación');
    }
    if (!progreso.fin.completo && !omiteFin) {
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

    // Comprobaciones al dejar la ambulancia (v62): solo con ambulancia, y
    // todas marcadas. Una app vieja que no las manda recibe el mensaje de
    // actualizar, como la revisión de material.
    let comprobaciones = null;
    if (!asig.solo_personal) {
      const comp = normalizarComprobaciones(req.body.comprobaciones_fin);
      if (comp.error) return error(res, comp.error, 400);
      comprobaciones = comp.valor;
    }

    // Cerrar la asignación y poner al día el vehículo van juntos: si el
    // kilometraje de la flota no avanzara, la ficha del vehículo se quedaría
    // congelada aunque la ambulancia lleve meses saliendo. Y el estado del
    // trabajo, también: la última en cerrar lo deja pendiente de cierre.
    const cierreAt = ahora();
    let nMedicacion = 0;
    let nTandas = 0;
    let sincronizado = null;
    let tramosVivos = [];
    let eventosIncompletos = [];
    const sincronizadosCadena = new Map();
    try {
      await transaction(async (conn) => {
        // Con jornadas (v39), la asignación bloqueada lo primero: así un
        // «Inicio de jornada» cruzado (que también la bloquea antes que nada)
        // espera a que esto termine, o esto le espera a él y luego lo ve
        // abajo. Es una lectura con bloqueo: no fija la foto de REPEATABLE
        // READ antes del de sincronizarEstadoTrabajo (§6.1).
        if (asig.jornadas.length) {
          await conn.execute('SELECT id FROM asignaciones_libres WHERE id = ? FOR UPDATE', [asig.id]);
        } else if (!asig.tramo_de) {
          // Trabajos encadenados (v61): la raíz y sus tramos, por id, antes de
          // cualquier sincronizarEstadoTrabajo. Con ellos bloqueados se
          // calcula qué eventos quedan sin marcar. Va SIEMPRE, aunque la ficha
          // no trajera tramos: un tramo dado de alta en el hueco desde que se
          // leyó la ficha quedaría colgando de una raíz cerrada.
          const [filas] = await conn.execute(
            `SELECT al.id, al.trabajo_id, al.estado, al.llegada_servicio_at, al.fin_servicio_at,
                    t.identificador, t.nombre
             FROM asignaciones_libres al
             LEFT JOIN trabajos t ON t.id = al.trabajo_id
             WHERE (al.id = ? OR al.tramo_de = ?) AND al.deleted_at IS NULL
             ORDER BY al.id FOR UPDATE OF al`,
            [asig.id, asig.id]
          );
          const cadena = Array.isArray(filas) ? filas : [];
          tramosVivos = cadena.filter(f => f.id !== asig.id && ['programada', 'activa'].includes(f.estado));
          if (tramosVivos.length) {
            eventosIncompletos = encadenados.eventosIncompletos(
              [cadena.find(f => f.id === asig.id), ...tramosVivos].filter(Boolean));
          }
        }
        // Las tandas, con la asignación ya bloqueada (arriba, en las dos
        // ramas): un «Guardar» del equipo a la vez espera a este cierre y
        // luego lo ve cerrado; uno que llegó antes sale aquí.
        if (leeTandas) {
          const tandas = await gastoServicio.leerGasto(asig.id, conn, { bloquear: true });
          if (tandas.length && req.body.gasto_revisado !== true) {
            throw new FichajeRechazado(409, 'Alguien de la ambulancia acaba de apuntar material gastado: revísalo antes de finalizar');
          }
          if (tandas.length) {
            material = gastoServicio.textoGasto(tandas) || gastoServicio.SIN_GASTO;
            nMedicacion = gastoServicio.totalMedicacion(tandas).length;
            nTandas = tandas.length;
          } else if (!material) {
            throw new FichajeRechazado(400, 'material_usado es obligatorio: indica el material utilizado o escribe "Sin gasto de material"');
          }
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
             comprobaciones_fin = ?,
             finalizado_por = ?,
             finalizado_at  = ?,
             fotos_fin_omitidas_at  = ?,
             fotos_fin_omitidas_por = ?
           WHERE id = ? AND estado NOT IN ('finalizada', 'cancelada')`,
          // COALESCE: si no toca pedir motivo se manda NULL y se conserva el
          // que dejó «Fin evento/servicio». `gasto_material` (v48) es lo que
          // pone el cierre en la pantalla «Reposición» (§2.11).
          [km_fin ?? null, pideMotivo ? motivo : null, material,
            huboGastoMaterial(material, materialItems.length + nMedicacion) ? 1 : 0,
            comprobaciones ? JSON.stringify(comprobaciones) : null,
            req.user.id, cierreAt,
            omiteFin ? cierreAt : null, omiteFin ? req.user.id : null, asig.id]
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

        // Los tramos se cierran con la raíz, a la misma hora y con el material
        // declarado en ella (v61)
        if (tramosVivos.length) {
          const idTrabajoRaiz = asig.trabajo?.identificador || `#${asig.id}`;
          await conn.execute(
            `UPDATE asignaciones_libres
                SET estado = 'finalizada', finalizado_at = ?, finalizado_por = ?,
                    material_usado = ?, gasto_material = 0
              WHERE tramo_de = ? AND deleted_at IS NULL AND estado IN ('programada','activa')`,
            [cierreAt, req.user.id, `Declarado en el cierre de la asignación de ${idTrabajoRaiz}`, asig.id]
          );
        }
        // Cada trabajo de la cadena, en orden de id (orden de bloqueo)
        const trabajosCadena = [...new Set([asig.trabajo_id, ...tramosVivos.map(t => t.trabajo_id)]
          .filter(Boolean))].sort((a, b) => a - b);
        for (const tid of trabajosCadena) {
          const est = await estadoTrabajo.sincronizarEstadoTrabajo(conn, tid);
          sincronizadosCadena.set(tid, est);
          if (tid === asig.trabajo_id) sincronizado = est;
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
    // «fotos de fin completas»: llegar aquí exige tenerlas todas, salvo que se
    // hayan omitido (v77), y entonces el aviso lo dice.
    avisos.avisarAsignacionFinalizada(asig, { km_fin, ...(omiteFin ? { sinFotosFin: true } : {}), ...(eventosIncompletos.length ? { eventosIncompletos } : {}) });
    if (asig.trabajo_id) estadoTrabajo.avisarSiPendienteCierre(asig.trabajo_id, sincronizado);
    for (const [tid, est] of sincronizadosCadena) {
      if (tid !== asig.trabajo_id) estadoTrabajo.avisarSiPendienteCierre(tid, est);
    }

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
      details:  { vehiculo: asig.matricula, km_fin: km_fin ?? null, salto_km_confirmado: salto.nivel === 'aviso' ? salto.salto : undefined, anticipada: esAnticipada, motivo_fin: pideMotivo ? motivo : undefined, material_usado: material,
        fotos_fin_omitidas: omiteFin || undefined,
        eventos_incompletos: eventosIncompletos.length ? eventosIncompletos : undefined,
        material_items: materialItems.length ? materialItems : undefined,
        gasto_tandas: nTandas || undefined,
        revision_material: revisionAudit,
        comprobaciones_fin: comprobaciones || undefined },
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
    if (asig.tramo_de) {
      if (req.processedFile?.url) deleteFile(req.processedFile.url);
      return error(res, `Las fotos van en la asignación de la ambulancia (${idRaiz(asig)})`, 400);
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
      image_url:   firmarUrl(imageUrl),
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
         (vehicle_id, asignacion_id, reported_by, responsable_user_id,
          tipo, gravedad, descripcion)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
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

// POST /asignaciones/:id/omitir-fotos-inicio — «Continuar sin fotos» (v77). Se
// guarda al confirmar, así no se pierde si el móvil se bloquea. Idempotente:
// con las fotos ya completas u omitidas devuelve la ficha sin escribir. La
// omisión de las de fin va en el cuerpo de /finalizar.
async function omitirFotosInicio(req, res, next) {
  try {
    const asig = await getAsignacionCompleta(req.params.id);
    if (!asig) return notFound(res, 'Asignación');

    if (!puedeOmitirFotos(asig, req.user)) {
      return forbidden(res, 'No puedes continuar sin las fotos de esta asignación');
    }
    if (asig.progreso.inicio.completo) return success(res, asig);
    if (asig.estado === 'finalizada' || asig.estado === 'cancelada') {
      return error(res, `No se puede continuar sin fotos en una asignación ${asig.estado}`, 400);
    }
    if (!asig.inicio_real_at) {
      return error(res, 'Primero pulsa «Inicio de la asignación»', 400);
    }

    const [result] = await query(
      `UPDATE asignaciones_libres
          SET fotos_inicio_omitidas_at = ?, fotos_inicio_omitidas_por = ?
        WHERE id = ? AND fotos_inicio_omitidas_at IS NULL
          AND estado = 'activa' AND inicio_real_at IS NOT NULL`,
      [ahora(), req.user.id, asig.id]
    );
    if (result.affectedRows > 0) {
      logAudit({
        userId:   req.user.id,
        userInfo: req.user.username,
        action:   'omitir_fotos_inicio',
        entityType: 'asignacion', entityId: asig.id,
        details:  { vehiculo: asig.matricula, fotos_hechas: asig.progreso.inicio.completado },
        ip: req.ip,
      });
    }

    const updated = await getAsignacionCompleta(asig.id);
    if (!updated.progreso.inicio.completo) {
      return error(res, 'No se ha podido continuar sin fotos: la asignación ha cambiado. Recárgala', 409);
    }
    return success(res, updated, 'Se continúa sin las fotos de inicio');
  } catch (err) {
    next(err);
  }
}

module.exports = {
  productosRevision,
  registrarRevisionInicio,
  omitirFotosInicio,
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
};
