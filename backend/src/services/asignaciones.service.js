/**
 * services/asignaciones.service.js
 * Lecturas y reglas de una asignación sin req/res (mapa §2.2, §2.4): la ficha
 * completa, los miembros, los solapes y la regla de «Volver a programado».
 * Fuera del controlador porque las usan también el alta y la vuelta a
 * programado de un trabajo (trabajos.controller).
 */

'use strict';

const { query } = require('../config/database');
const { IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN, FOTOS_INICIO_TARDE_MINUTOS, PERMISSIONS } = require('../config/constants');
const { KM_UMBRALES } = require('../utils/km.utils');
const { hasPermission } = require('../middleware/roles.middleware');
const { ahora, diaYHoraEnEspana, instanteUtc } = require('../utils/fecha.utils');
const coordinadores   = require('./coordinadores.service');
const jornadasSrv     = require('./jornadas.service');
const revisionMaterial = require('./revisionMaterial.service');
const encadenados     = require('./encadenados.service');
const { firmarImagenes } = require('../utils/firmaUploads.utils');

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

/**
 * Fotos omitidas (v77): la omisión se resuelve aquí, así que la llegada, las
 * jornadas, el cierre y las pantallas siguen mirando solo `completo` y
 * `faltantes`. `faltantes` va vacío a propósito (`tocaRevisionMaterial` del
 * frontend esconde la revisión mientras falte una foto de mecánica);
 * `completado` y `total` se quedan con lo que hay de verdad.
 */
function conOmision(tanda, omitidasAt) {
  if (!omitidasAt || tanda.completo) return tanda;
  return { ...tanda, faltantes: [], completo: true, omitidas: true };
}

/** `omision`: la fila de la asignación, para aplicar sus fotos omitidas. */
async function getProgreso(asignacionId, soloPersonal = false, omision = null) {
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
  return {
    inicio: conOmision(inicio, omision?.fotos_inicio_omitidas_at),
    fin:    conOmision(fin, omision?.fotos_fin_omitidas_at),
  };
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
    trabajo_telefono_contacto, trabajo_fotos_opcionales,
    trabajo_tipo, trabajo_estado, trabajo_fecha_inicio, trabajo_fecha_fin, trabajo_evento_inicio, trabajo_evento_fin,
    trabajo_coordinador_id, trabajo_coordinador_como_conductor,
    trabajo_coordinador_nombre, trabajo_coordinador_apellidos, ...asig
  } = fila;
  asig.trabajo = asig.trabajo_id ? {
    id:            asig.trabajo_id,
    identificador: trabajo_identificador,
    nombre:        trabajo_nombre,
    descripcion:   trabajo_descripcion,
    ubicacion:     trabajo_ubicacion,
    ubicacion_url: trabajo_ubicacion_url,
    telefono_contacto: trabajo_telefono_contacto ?? null,
    fotos_opcionales: !!Number(trabajo_fotos_opcionales),
    tipo:          trabajo_tipo,
    estado:        trabajo_estado,
    fecha_inicio:  trabajo_fecha_inicio,
    fecha_fin:     trabajo_fecha_fin,
    evento_inicio: trabajo_evento_inicio ?? null,
    evento_fin:    trabajo_evento_fin ?? null,
    // v65: solo el rótulo («Conductor» en vez de «Coordinador»)
    coordinador_como_conductor: !!Number(trabajo_coordinador_como_conductor),
    coordinador:   trabajo_coordinador_id
      ? { id: trabajo_coordinador_id, nombre: trabajo_coordinador_nombre, apellidos: trabajo_coordinador_apellidos }
      : null,
  } : null;
  return asig;
}

// Helper: obtener asignación completa con relaciones
async function getAsignacionCompleta(id, { sinTramos = false } = {}) {
  const [rows] = await query(
    `SELECT al.*,
            v.matricula, v.alias AS vehiculo_alias,
            v.kilometros_actuales AS vehiculo_km_actual,
            v.revision_material AS vehiculo_revision_material,
            CONCAT(u.nombre,' ',u.apellidos) AS responsable_nombre,
            u.username AS responsable_username,
            CONCAT(c.nombre,' ',c.apellidos) AS creado_por_nombre,
            CONCAT(uo.nombre,' ',uo.apellidos) AS fotos_inicio_omitidas_por_nombre,
            CONCAT(uf.nombre,' ',uf.apellidos) AS fotos_fin_omitidas_por_nombre,
            t.identificador AS trabajo_identificador, t.nombre AS trabajo_nombre,
            t.descripcion AS trabajo_descripcion, t.ubicacion AS trabajo_ubicacion,
            t.ubicacion_url AS trabajo_ubicacion_url,
            t.telefono_contacto AS trabajo_telefono_contacto,
            t.fotos_opcionales AS trabajo_fotos_opcionales,
            t.tipo AS trabajo_tipo, t.estado AS trabajo_estado,
            t.fecha_inicio AS trabajo_fecha_inicio, t.fecha_fin AS trabajo_fecha_fin,
            t.evento_inicio AS trabajo_evento_inicio, t.evento_fin AS trabajo_evento_fin,
            t.coordinador_user_id AS trabajo_coordinador_id,
            t.coordinador_como_conductor AS trabajo_coordinador_como_conductor,
            co.nombre AS trabajo_coordinador_nombre, co.apellidos AS trabajo_coordinador_apellidos,
            (SELECT COUNT(*) FROM asignacion_revisiones_material rm
              WHERE rm.asignacion_id = al.id) AS num_revisiones_material,
            (SELECT COUNT(*) FROM asignaciones_libres tr
              WHERE tr.tramo_de = al.id AND tr.deleted_at IS NULL AND tr.estado <> 'cancelada') AS num_tramos,
            -- Gasto por tandas (v67): el cierre las lee solo si hay alguna
            (SELECT COUNT(*) FROM asignacion_gasto_tandas gt WHERE gt.asignacion_id = al.id) AS num_tandas_gasto
     FROM asignaciones_libres al
     -- LEFT: una asignación de solo personal (v43) no tiene vehículo
     LEFT JOIN vehicles v ON al.vehicle_id = v.id
     JOIN users u    ON al.user_id    = u.id
     JOIN users c    ON al.created_by = c.id
     LEFT JOIN trabajos t ON t.id = al.trabajo_id
     LEFT JOIN users co   ON co.id = t.coordinador_user_id
     -- Quién continuó sin fotos (v77)
     LEFT JOIN users uo   ON uo.id = al.fotos_inicio_omitidas_por
     LEFT JOIN users uf   ON uf.id = al.fotos_fin_omitidas_por
     WHERE al.id = ? AND al.deleted_at IS NULL`,
    [id]
  );
  if (!rows.length) return null;

  const asig = trabajoAparte(rows[0]);
  asig.km_umbrales = KM_UMBRALES;
  asig.horario_propio = !!Number(asig.horario_propio);
  asig.num_tandas_gasto = Number(asig.num_tandas_gasto) || 0;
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

  // URL firmada (firmaUploads.utils): /uploads no sirve nada sin firma.
  asig.evidencias  = firmarImagenes(evidencias);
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

  asig.progreso = await getProgreso(id, asig.solo_personal, asig);

  // Trabajos encadenados (v61). `num_tramos` va en la consulta principal: una
  // asignación normal no hace consultas nuevas. Una raíz carga sus tramos; un
  // tramo, su raíz (sin recursión) y los tramos hermanos, y su progreso es el
  // de la raíz (las fotos de inicio y el cierre van allí).
  const numTramos = Number(asig.num_tramos) || 0;
  delete asig.num_tramos;
  asig.tramos = [];
  if (asig.tramo_de) {
    if (!sinTramos) {
      const raiz = await encadenados.leerRaiz(asig);
      if (raiz) {
        asig.raiz = {
          id: raiz.id, trabajo_id: raiz.trabajo_id,
          trabajo_identificador: raiz.trabajo?.identificador ?? null,
          trabajo_nombre: raiz.trabajo?.nombre ?? null,
          estado: raiz.estado, inicio_real_at: raiz.inicio_real_at,
          llegada_servicio_at: raiz.llegada_servicio_at, fin_servicio_at: raiz.fin_servicio_at,
          progreso: raiz.progreso, revision_material: raiz.revision_material,
          fecha_inicio: raiz.fecha_inicio, fecha_fin: raiz.fecha_fin, vehicle_id: raiz.vehicle_id,
          evento_inicio: raiz.trabajo?.evento_inicio ?? null, evento_fin: raiz.trabajo?.evento_fin ?? null,
          trabajo_tipo: raiz.trabajo?.tipo ?? null, trabajo_ubicacion: raiz.trabajo?.ubicacion ?? null,
          motivo_fin: raiz.motivo_fin ?? null,
          jornadas: raiz.jornadas,
        };
        asig.progreso = raiz.progreso;
      }
      asig.tramos = await encadenados.tramosDe(asig.tramo_de);
    }
  } else if (numTramos > 0 && !sinTramos) {
    asig.tramos = await encadenados.tramosDe(id);
  }

  return asig;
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
          fecha_inicio, fecha_fin, km_inicio, notas, horario_propio = false, solo_personal = false,
          tramo_de = null } = datos;
  // Solo personal (v43): sin vehículo ni km, nunca a medias
  const [result] = await conn.execute(
    `INSERT INTO asignaciones_libres
       (vehicle_id, user_id, created_by, fecha_inicio, fecha_fin, km_inicio, notas, tramo_de, solo_personal, trabajo_id, horario_propio)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [solo_personal ? null : vehicle_id, responsables[0], creadoPor, fecha_inicio, fecha_fin,
     solo_personal ? null : (km_inicio || null), notas || null, tramo_de, solo_personal ? 1 : 0, trabajo_id, horario_propio ? 1 : 0]
  );
  await guardarMiembros(conn, result.insertId, responsables, personal);
  if (trabajo_id && !solo_personal) await conductorAlEquipo(conn, trabajo_id, responsables);
  return result.insertId;
}

/**
 * Los conductores (1..N) de una ambulancia entran solos en el equipo del trabajo.
 * `INSERT IGNORE ... VALUES` y nunca `... SELECT`: un SELECT dentro de la
 * transacción bloquearía filas de `asignaciones_libres` y abre interbloqueos
 * con finalizar/activar.
 */
async function conductorAlEquipo(conn, trabajoId, ids) {
  if (!trabajoId || !ids?.length) return;
  for (const id of ids) {
    await conn.execute('INSERT IGNORE INTO trabajo_usuarios (trabajo_id, user_id) VALUES (?, ?)', [trabajoId, id]);
  }
}

/** Ids de los conductores de las ambulancias vivas de un trabajo (lectura plana). */
async function conductoresDelTrabajo(trabajoId, ejecutar = query) {
  const [filas] = await ejecutar(
    `SELECT DISTINCT au.user_id
       FROM asignacion_usuarios au
       JOIN asignaciones_libres al ON al.id = au.asignacion_id
      WHERE al.trabajo_id = ? AND al.deleted_at IS NULL AND al.estado <> 'cancelada'
        AND al.solo_personal = 0 AND au.rol = 'responsable'`,
    [trabajoId]
  );
  return (filas || []).map(f => f.user_id);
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
async function buscarSolapes(userIds, fechaInicio, fechaFin, excluirId = 0, raizId = 0) {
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
       ${raizId ? 'AND COALESCE(al.tramo_de, al.id) <> ?' : ''}
     ORDER BY al.fecha_inicio ASC`,
    // instanteUtc y no new Date: desde createAsignacion llegan los textos
    // del body, UTC sin zona, y new Date los leería en hora española.
    [...userIds, excluirId, instanteUtc(fechaFin), instanteUtc(fechaInicio), ...(raizId ? [raizId] : [])]
  );
  return rows || [];
}

/**
 * Lo mismo que buscarSolapes, pero para la ambulancia: otras asignaciones
 * abiertas que la usan en [inicio, fin).
 * También es solo un AVISO: a veces se encadenan servicios y la hora de fin
 * prevista no es la real.
 */
async function buscarVehiculoOcupado(vehicleId, fechaInicio, fechaFin, excluirId = 0, raizId = 0) {
  if (!vehicleId) return [];
  const fin = instanteUtc(fechaFin), inicio = instanteUtc(fechaInicio);
  const [rows] = await query(
    `SELECT 'asignacion' AS origen, al.id, NULL AS nombre, al.fecha_inicio, al.fecha_fin
     FROM asignaciones_libres al
     WHERE al.vehicle_id = ? AND al.id <> ?
       AND al.deleted_at IS NULL
       AND al.estado IN ('programada','activa')
       AND al.fecha_inicio < ? AND al.fecha_fin > ?
       ${raizId ? 'AND COALESCE(al.tramo_de, al.id) <> ?' : ''}
     ORDER BY al.fecha_inicio ASC`,
    [vehicleId, excluirId, fin, inicio, ...(raizId ? [raizId] : [])]
  );
  return rows || [];
}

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

// ============================================================
// Quién va en la asignación y quién la opera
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

/**
 * ¿Puede continuar sin las fotos del vehículo? Siempre hay que poder operar la
 * asignación, y además uno de dos caminos:
 *  - el trabajo es de fotos opcionales (v78): basta con eso;
 *  - si no (v77), con el permiso y yendo en ella: nadie quita la evidencia de
 *    una ambulancia ajena.
 * Una de solo personal no lleva fotos y un tramo las tiene en su raíz (en una
 * cadena manda, por tanto, el trabajo de la raíz).
 */
function puedeOmitirFotos(asig, user) {
  if (asig.solo_personal || asig.tramo_de || !puedeOperar(asig, user)) return false;
  // v78: el trabajo las hace opcionales para quien opera la ambulancia
  if (asig.trabajo?.fotos_opcionales) return true;
  return !!rolEnAsignacion(asig, user.id)
    && hasPermission(user, PERMISSIONS.OMITIR_FOTOS_VEHICULO);
}

/** La ficha para quien la pide: si puede continuar sin fotos depende de él. */
const fichaPara = (asig, user) => ({ ...asig, puede_omitir_fotos: puedeOmitirFotos(asig, user) });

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
       AND COALESCE(al.tramo_de, al.id) <> ?
     ORDER BY al.inicio_real_at IS NULL, al.fecha_inicio
     LIMIT 1`,
    [asig.vehicle_id, asig.id, ahora(), asig.fecha_fin, asig.fecha_inicio, encadenados.raizDe(asig)]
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

module.exports = {
  getProgreso,
  conOmision,
  puedeOmitirFotos,
  fichaPara,
  marcarFotosInicioTarde,
  getAsignacionCompleta,
  fueraDelTrabajo,
  insertarAsignacion,
  conductorAlEquipo,
  conductoresDelTrabajo,
  leerMiembros,
  usuariosNoValidos,
  guardarMiembros,
  buscarSolapes,
  buscarVehiculoOcupado,
  rolEnAsignacion,
  esCoordinador,
  puedeOperar,
  vehiculoYaEnTrabajo,
  ambulanciaEnOtroServicio,
  textoAmbulanciaEnOtroServicio,
  haEmpezado,
  limiteVueltaProgramada,
  SQL_SIN_EMPEZAR,
  nombreAmbulancia,
  textoHoraPasada,
};
