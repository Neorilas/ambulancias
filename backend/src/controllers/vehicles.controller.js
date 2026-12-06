/**
 * controllers/vehicles.controller.js
 * CRUD de vehículos + imágenes + incidencias + revisiones
 *
 * Control de acceso para operacionales:
 *   - Solo pueden ver/acceder a vehículos que tengan asignados en un trabajo
 *     con estado = 'activo' EN ESTE MOMENTO.
 *   - No pueden ver el estado de un vehículo aunque lo hayan usado antes
 *     o lo vayan a usar en el futuro.
 */

'use strict';

const { query, transaction }  = require('../config/database');
const { success, created, error, notFound, forbidden, paginated } = require('../utils/response.utils');
const { PAGINATION, IMAGEN_TIPOS, PERMISSIONS, ROLES } = require('../config/constants');
const { hasPermission } = require('../middleware/roles.middleware');
const { normalizarMatricula, esMatricula, MENSAJE_FORMATO } = require('../utils/matricula.utils');
const { deleteFile }               = require('../middleware/upload.middleware');
const { logAudit }                 = require('../services/auditoria.service');
const { ahora, fechaEnEspana, diaCalendarioEnEspana } = require('../utils/fecha.utils');
const { siguienteMultiplo, SQL_FIJAR_PROXIMO_MANTENIMIENTO } = require('../utils/mantenimiento.utils');
const { MANTENIMIENTO_INTERVALO_KM, MANTENIMIENTO_AVISO_KM } = require('../config/constants');

// ── Orden de la flota: por nombre de la ambulancia ────────────
// Alfabético simple dejaría "Ambulancia 10" antes que "Ambulancia 2", que es
// justo lo que el personal no espera. Se ordena por la parte no numérica y
// después por el número como número. La flota es de decenas de vehículos, así
// que renunciar al índice idx_veh_alias en esta consulta no tiene coste real.
const ORDEN_POR_NOMBRE = `
  REGEXP_REPLACE(v.alias, '[0-9]+', '') ASC,
  CAST(REGEXP_SUBSTR(v.alias, '[0-9]+') AS UNSIGNED) ASC,
  v.alias ASC`;

/**
 * Ve la flota entera: quien gestiona vehículos o servicios (superadmin
 * incluido, `hasPermission` lo deja pasar). El resto, solo los vehículos de
 * los que es responsable ahora mismo.
 *
 * Es una lista BLANCA a propósito. Antes el recorte colgaba de
 * `isOperacional` (lista negra de roles de campo) y un usuario sin ningún rol
 * —la mayoría de la plantilla— o con un rol creado a mano no cumplía la
 * condición y veía toda la flota y todas las fotos de evidencia. Es el mismo
 * fallo que `trabajos.controller` ya corrigió con `veTodo`.
 */
const veFlota = (user) =>
  hasPermission(user, PERMISSIONS.MANAGE_VEHICLES) ||
  hasPermission(user, PERMISSIONS.MANAGE_TRABAJOS) ||
  hasPermission(user, PERMISSIONS.VIEW_ALL_TRABAJOS);

/**
 * Quién ve las incidencias en el listado: los mismos que pueden abrirlas
 * (`GET /:id/incidencias` va con `requireAdminOrGestor`) más el superadmin.
 * No es `veFlota`: un técnico responsable de un trabajo lista su vehículo y
 * no debe enterarse por aquí de lo que la ficha le niega.
 */
const veIncidencias = (user) =>
  [ROLES.ADMINISTRADOR, ROLES.GESTOR, ROLES.SUPERADMIN]
    .some(rol => (user?.roles || []).includes(rol));

// Abierta = todo lo que no está resuelto (pendiente o en revisión).
const INCIDENCIAS_ABIERTAS = `
  SELECT 1 FROM vehicle_incidencias vi
  WHERE vi.vehicle_id = v.id AND vi.estado <> 'resuelto'`;

// ── Helper: ¿puede quien no ve la flota acceder a este vehículo? ────
async function canOperacionalAccess(userId, vehicleId) {
  const [rows] = await query(
    `SELECT tv.id
     FROM trabajo_vehiculos tv
     JOIN trabajos t ON tv.trabajo_id = t.id
     JOIN trabajo_vehiculo_responsables tvr ON tvr.trabajo_vehiculo_id = tv.id
     WHERE tv.vehicle_id = ?
       AND tvr.user_id   = ?
       AND tv.estado     = 'activo'
       AND t.deleted_at  IS NULL`,
    [vehicleId, userId]
  );
  return rows.length > 0;
}

// ============================================================
// GET /vehicles
// ============================================================
async function listVehicles(req, res, next) {
  try {
    const page   = Math.max(1, parseInt(req.query.page) || PAGINATION.DEFAULT_PAGE);
    const limit  = Math.max(1, Math.min(parseInt(req.query.limit) || PAGINATION.DEFAULT_LIMIT, PAGINATION.MAX_LIMIT));
    const offset = (page - 1) * limit;
    const search = req.query.search ? `%${req.query.search}%` : null;

    let where  = 'WHERE v.deleted_at IS NULL';
    const params = [];

    // Sin permiso de gestión: solo ven los vehículos de los que son responsables en un
    // trabajo, con ese vehículo ACTIVO ahora mismo. El equipo del trabajo no:
    // ve la ficha del trabajo, no la del vehículo (§6.2 del mapa).
    if (!veFlota(req.user)) {
      where += `
        AND EXISTS (
          SELECT 1 FROM trabajo_vehiculos tv
          JOIN trabajos t ON tv.trabajo_id = t.id
          JOIN trabajo_vehiculo_responsables tvr ON tvr.trabajo_vehiculo_id = tv.id
          WHERE tv.vehicle_id = v.id
            AND tvr.user_id   = ?
            AND tv.estado     = 'activo'
            AND t.deleted_at  IS NULL
        )`;
      params.push(req.user.id);
    }

    if (search) {
      // La matrícula se guarda sin separadores, así que buscar "1234 BCD" solo
      // encuentra algo si el término se normaliza igual que el dato.
      where += ' AND (v.alias LIKE ? OR v.matricula LIKE ?)';
      params.push(search, `%${normalizarMatricula(req.query.search)}%`);
    }

    // Incidencias abiertas por vehículo, para verlas sin entrar en cada ficha.
    // Solo para quien puede abrirlas; al resto ni se le calculan ni se le filtra.
    const conIncidencias = veIncidencias(req.user);
    if (conIncidencias && req.query.incidencias === 'abiertas') {
      where += ` AND EXISTS (${INCIDENCIAS_ABIERTAS})`;
    }
    // Gravedad máxima: `gravedad + 0` es la posición en el ENUM
    // ('leve','moderado','grave') y ELT la devuelve a texto. Un MAX(gravedad)
    // a secas compara el TEXTO en MySQL y daría 'moderado' por encima de 'grave'.
    const columnasIncidencias = conIncidencias
      ? `,
              COALESCE(inc.abiertas, 0) AS incidencias_abiertas,
              ELT(inc.gravedad_max, 'leve', 'moderado', 'grave') AS incidencias_gravedad_max`
      : '';
    const joinIncidencias = conIncidencias
      ? `LEFT JOIN (
           SELECT vi.vehicle_id, COUNT(*) AS abiertas, MAX(vi.gravedad + 0) AS gravedad_max
           FROM vehicle_incidencias vi
           WHERE vi.estado <> 'resuelto'
           GROUP BY vi.vehicle_id
         ) inc ON inc.vehicle_id = v.id`
      : '';

    // Si el vehículo está en servicio o tiene uno por delante, para verlo sin
    // entrar en la ficha. Mismo criterio que el resumen de asignaciones de la
    // ficha (`getVehicle`): solo para quien ve la flota. Un técnico lista su
    // propio vehículo y no tiene por qué ver aquí la agenda de los demás.
    // `activa` gana a `programada`: si ya está fuera, lo que viene después
    // importa menos que saber que ahora mismo no está libre.
    const conAsignacion = veFlota(req.user);
    const columnasAsignacion = conAsignacion
      ? `,
              CASE WHEN asg.activas > 0 THEN 'activa'
                   WHEN asg.proxima IS NOT NULL THEN 'programada' END AS asignacion_estado,
              asg.proxima AS asignacion_proxima_inicio,
              -- Revisión de material (v50/v51): lo que falta en las revisiones
              -- de este vehículo que nadie ha marcado como repuestas. Se quita
              -- a mano en /reposicion, no por una revisión posterior. Sin parámetros.
              (SELECT COALESCE(SUM(rm.faltan), 0) FROM asignacion_revisiones_material rm
                 JOIN asignaciones_libres ra ON ra.id = rm.asignacion_id
                WHERE ra.vehicle_id = v.id AND ra.deleted_at IS NULL
                  AND rm.faltan > 0 AND rm.repuesto_at IS NULL) AS material_faltan`
      : '';
    const joinAsignacion = conAsignacion
      ? `LEFT JOIN (
           SELECT al.vehicle_id,
                  SUM(al.estado = 'activa') AS activas,
                  MIN(CASE WHEN al.estado = 'programada' THEN al.fecha_inicio END) AS proxima
           FROM asignaciones_libres al
           WHERE al.deleted_at IS NULL AND al.estado IN ('programada', 'activa')
           GROUP BY al.vehicle_id
         ) asg ON asg.vehicle_id = v.id`
      : '';

    const [countRows] = await query(`SELECT COUNT(*) AS total FROM vehicles v ${where}`, params);
    const total = countRows[0].total;

    const [rows] = await query(
      `SELECT v.id, v.matricula, v.alias, v.kilometros_actuales, v.km_proximo_mantenimiento,
              v.fecha_matriculacion, v.fecha_itv, v.fecha_its,
              v.fecha_tarjeta_transporte,
              v.fecha_ultima_revision, v.fecha_ultimo_servicio,
              v.created_at, v.updated_at${columnasIncidencias}${columnasAsignacion}
       FROM vehicles v
       ${joinIncidencias}
       ${joinAsignacion}
       ${where}
       ORDER BY ${ORDEN_POR_NOMBRE}
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return paginated(res, { data: rows, total, page, limit });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /vehicles/:id
// ============================================================
async function getVehicle(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);

    if (!veFlota(req.user)) {
      const ok = await canOperacionalAccess(req.user.id, vehicleId);
      if (!ok) return forbidden(res, 'No tienes acceso a este vehículo');
    }

    const [rows] = await query(
      `SELECT id, matricula, alias, kilometros_actuales, km_proximo_mantenimiento,
              fecha_matriculacion, fecha_itv, fecha_its,
              fecha_tarjeta_transporte,
              fecha_ultima_revision, fecha_ultimo_servicio, created_at, updated_at
       FROM vehicles WHERE id = ? AND deleted_at IS NULL`,
      [vehicleId]
    );
    if (!rows.length) return notFound(res, 'Vehículo');

    const [images] = await query(
      `SELECT id, tipo_imagen, image_url, trabajo_id, created_at
       FROM vehicle_images
       WHERE vehicle_id = ?
       ORDER BY created_at DESC`,
      [vehicleId]
    );

    // Resumen de asignaciones: cuántas veces ha salido el vehículo y si ahora
    // mismo lo lleva alguien. El historial fotográfico no sirve para esto,
    // porque solo recoge las asignaciones que llegaron a tener fotos.
    //
    // Solo para quien gestiona: lo pinta la ficha, que es de admin/gestor, y
    // lleva el nombre de quién tiene el vehículo ahora mismo. Un operacional
    // llega aquí por su propio vehículo y no tiene por qué ver eso.
    if (!veFlota(req.user)) {
      return success(res, { ...rows[0], images });
    }

    // Las vivas + las que ya borró la retención (v27): el total es de toda la
    // vida del vehículo, no de lo que queda en el servidor.
    const [asigTotal] = await query(
      `SELECT (SELECT COUNT(*) FROM asignaciones_libres
                WHERE vehicle_id = ? AND deleted_at IS NULL)
              + v.asignaciones_purgadas AS total
         FROM vehicles v WHERE v.id = ?`,
      [vehicleId, vehicleId]
    );
    const [asigActiva] = await query(
      `SELECT al.id, al.fecha_inicio, al.fecha_fin, al.inicio_real_at,
              -- El enlace de la cabecera lleva al trabajo si lo tiene (v33)
              al.trabajo_id, t.nombre AS trabajo_nombre,
              -- Todos los responsables (v23), con el principal de respaldo
              COALESCE((SELECT GROUP_CONCAT(CONCAT(mru.nombre,' ',mru.apellidos) ORDER BY mr.orden SEPARATOR ', ')
                 FROM asignacion_usuarios mr JOIN users mru ON mr.user_id = mru.id
                WHERE mr.asignacion_id = al.id AND mr.rol = 'responsable'),
                       CONCAT(u.nombre,' ',u.apellidos)) AS responsable_nombre
       FROM asignaciones_libres al
       JOIN users u ON al.user_id = u.id
       LEFT JOIN trabajos t ON t.id = al.trabajo_id
       WHERE al.vehicle_id = ? AND al.deleted_at IS NULL AND al.estado = 'activa'
       ORDER BY al.fecha_inicio DESC
       LIMIT 1`,
      [vehicleId]
    );

    return success(res, {
      ...rows[0],
      images,
      asignaciones: {
        total:  asigTotal[0]?.total || 0,
        activa: asigActiva[0] || null,
      },
    });
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /vehicles  (admin o gestor)
// ============================================================
async function createVehicle(req, res, next) {
  try {
    const { matricula, alias, kilometros_actuales = 0, km_proximo_mantenimiento,
            fecha_matriculacion, fecha_itv, fecha_its,
            fecha_tarjeta_transporte,
            fecha_ultima_revision, fecha_ultimo_servicio } = req.body;

    // Se guarda en forma canónica (mayúsculas, sin espacios ni guiones) para
    // que "1234 BCD" y "1234-BCD" no puedan entrar como vehículos distintos.
    const matriculaNorm = normalizarMatricula(matricula);
    if (!esMatricula(matriculaNorm)) return error(res, MENSAJE_FORMATO, 400);

    const [existing] = await query(
      'SELECT id FROM vehicles WHERE matricula = ? AND deleted_at IS NULL', [matriculaNorm]
    );
    if (existing.length) return error(res, 'Ya existe un vehículo con esa matrícula', 409);

    const [result] = await query(
      `INSERT INTO vehicles
         (matricula, alias, kilometros_actuales, km_proximo_mantenimiento,
          fecha_matriculacion, fecha_itv, fecha_its,
          fecha_tarjeta_transporte,
          fecha_ultima_revision, fecha_ultimo_servicio)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      // Sin próximo mantenimiento anotado, el siguiente múltiplo de 15.000
      // por encima de los km con que llega (ninguno si llega sin km)
      [matriculaNorm, alias.trim(), kilometros_actuales,
       km_proximo_mantenimiento || siguienteMultiplo(kilometros_actuales),
       fecha_matriculacion || null, fecha_itv || null, fecha_its || null,
       fecha_tarjeta_transporte || null,
       fecha_ultima_revision || null, fecha_ultimo_servicio || null]
    );

    const [newVehicle] = await query('SELECT * FROM vehicles WHERE id = ?', [result.insertId]);
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_vehicle',
      entityType: 'vehicle', entityId: result.insertId,
      details:  { matricula: matriculaNorm, alias },
      ip: req.ip,
    });
    return created(res, newVehicle[0], 'Vehículo creado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// PUT /vehicles/:id  (admin o gestor)
// ============================================================
async function updateVehicle(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const [existing] = await query(
      'SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [id]
    );
    if (!existing.length) return notFound(res, 'Vehículo');

    const { matricula, alias, kilometros_actuales, km_proximo_mantenimiento,
            fecha_matriculacion, fecha_itv, fecha_its,
            fecha_tarjeta_transporte,
            fecha_ultima_revision, fecha_ultimo_servicio } = req.body;

    const updates = [];
    const vals    = [];

    // La matrícula es editable: los primeros vehículos se dieron de alta con
    // el nombre en este campo y hay que poder corregir a mano lo que la
    // migración v14 no pudo desambiguar.
    if (matricula !== undefined) {
      const matriculaNorm = normalizarMatricula(matricula);
      if (!esMatricula(matriculaNorm)) return error(res, MENSAJE_FORMATO, 400);

      const [dup] = await query(
        'SELECT id FROM vehicles WHERE matricula = ? AND id <> ? AND deleted_at IS NULL',
        [matriculaNorm, id]
      );
      if (dup.length) return error(res, 'Ya existe un vehículo con esa matrícula', 409);

      updates.push('matricula = ?'); vals.push(matriculaNorm);
    }
    if (alias                    !== undefined) { updates.push('alias = ?');                    vals.push(String(alias).trim()); }
    if (kilometros_actuales      !== undefined) { updates.push('kilometros_actuales = ?');      vals.push(kilometros_actuales); }
    if (fecha_matriculacion      !== undefined) { updates.push('fecha_matriculacion = ?');      vals.push(fecha_matriculacion || null); }
    if (fecha_itv                !== undefined) { updates.push('fecha_itv = ?');                vals.push(fecha_itv || null); }
    if (fecha_its                !== undefined) { updates.push('fecha_its = ?');                vals.push(fecha_its || null); }
    if (fecha_tarjeta_transporte !== undefined) { updates.push('fecha_tarjeta_transporte = ?'); vals.push(fecha_tarjeta_transporte || null); }
    if (fecha_ultima_revision    !== undefined) { updates.push('fecha_ultima_revision = ?');    vals.push(fecha_ultima_revision || null); }
    if (fecha_ultimo_servicio    !== undefined) { updates.push('fecha_ultimo_servicio = ?');    vals.push(fecha_ultimo_servicio || null); }
    // El próximo mantenimiento a mano (p. ej. el taller dice «vuelva en
    // 5.000»). En blanco (null) = sin referencia, y si en el mismo guardado
    // viajan los km, la línea de abajo la recalcula con ellos: vaciar el campo
    // es «recalcular». Tiene que ir ANTES que esa línea.
    if (km_proximo_mantenimiento !== undefined) { updates.push('km_proximo_mantenimiento = ?'); vals.push(km_proximo_mantenimiento || null); }
    if (kilometros_actuales      !== undefined) { updates.push(SQL_FIJAR_PROXIMO_MANTENIMIENTO); }

    if (!updates.length) return error(res, 'No hay campos para actualizar', 400);

    await query(`UPDATE vehicles SET ${updates.join(', ')} WHERE id = ?`, [...vals, id]);

    const [updated] = await query('SELECT * FROM vehicles WHERE id = ?', [id]);
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'update_vehicle',
      entityType: 'vehicle', entityId: id,
      details:  req.body,
      ip: req.ip,
    });
    return success(res, updated[0], 'Vehículo actualizado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// DELETE /vehicles/:id  (soft delete - solo admin)
// ============================================================
async function deleteVehicle(req, res, next) {
  try {
    const id = parseInt(req.params.id);
    const [existing] = await query(
      'SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [id]
    );
    if (!existing.length) return notFound(res, 'Vehículo');

    const [activeJobs] = await query(
      `SELECT t.id FROM trabajo_vehiculos tv
       JOIN trabajos t ON tv.trabajo_id = t.id
       WHERE tv.vehicle_id = ? AND tv.estado IN ('programado','activo') AND t.deleted_at IS NULL`,
      [id]
    );
    if (activeJobs.length) {
      return error(res, 'No se puede eliminar: el vehículo tiene trabajos activos asignados', 400);
    }

    // Al hacer soft-delete, liberar la matrícula añadiendo sufijo __del_ID
    // para que el UNIQUE KEY de MySQL no bloquee futuras matrículas iguales.
    await query(
      "UPDATE vehicles SET deleted_at = ?, matricula = CONCAT(matricula, '__del_', id) WHERE id = ?",
      [ahora(), id]
    );
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'delete_vehicle',
      entityType: 'vehicle', entityId: id,
      ip: req.ip,
    });
    return success(res, null, 'Vehículo eliminado');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /vehicles/:id/images
// ============================================================
async function getVehicleImages(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);

    if (!veFlota(req.user)) {
      const ok = await canOperacionalAccess(req.user.id, vehicleId);
      if (!ok) return forbidden(res, 'No tienes acceso a este vehículo');
    }

    const trabajoId = req.query.trabajo_id ? parseInt(req.query.trabajo_id) : undefined;

    let sql    = 'SELECT * FROM vehicle_images WHERE vehicle_id = ?';
    const vals = [vehicleId];

    if (trabajoId !== undefined) {
      sql += ' AND trabajo_id = ?';
      vals.push(trabajoId);
    }

    sql += ' ORDER BY created_at DESC';

    const [rows] = await query(sql, vals);
    return success(res, rows);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /vehicles/:id/images  - Subir imágenes al vehículo
// ============================================================
async function uploadImages(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);
    const trabajoIdRaw = req.body.trabajo_id;
    const trabajoId = (trabajoIdRaw === undefined || trabajoIdRaw === null || trabajoIdRaw === '')
      ? null
      : parseInt(trabajoIdRaw);
    const tipoImagen = req.body.tipo_imagen;

    const [veh] = await query(
      'SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicleId]
    );
    if (!veh.length) {
      // La imagen ya está en disco a estas alturas: si la petición no sigue
      // adelante hay que barrerla, o el directorio se llena de huérfanos.
      if (req.processedFile) deleteFile(req.processedFile.url);
      return notFound(res, 'Vehículo');
    }

    if (!IMAGEN_TIPOS.includes(tipoImagen)) {
      if (req.processedFile) deleteFile(req.processedFile.url);
      return error(res, `tipo_imagen debe ser uno de: ${IMAGEN_TIPOS.join(', ')}`, 400);
    }

    if (!req.processedFile) {
      return error(res, 'No se recibió ninguna imagen', 400);
    }

    // El `trabajo_id` llega del cliente: si viene, tiene que ser un trabajo de
    // verdad y de este vehículo. Si no, la foto acabaría colgando de un
    // trabajo ajeno en el historial, que es lo que mira el admin para dar por
    // buena la evidencia.
    if (trabajoId !== null) {
      const [rel] = await query(
        `SELECT 1 AS ok
         FROM trabajo_vehiculos tv
         JOIN trabajos t ON tv.trabajo_id = t.id
         WHERE tv.trabajo_id = ? AND tv.vehicle_id = ? AND t.deleted_at IS NULL`,
        [trabajoId, vehicleId]
      );
      if (!rel.length) {
        deleteFile(req.processedFile.url);
        return error(res, 'El vehículo no está asignado a ese trabajo', 400);
      }

      // Y tiene que ser SU trabajo. El middleware deja subir a quien lleva el
      // vehículo en cualquier servicio; sin esto, un técnico podía colgar fotos
      // en el trabajo de otro equipo que lleva el mismo vehículo.
      if (!hasPermission(req.user, PERMISSIONS.MANAGE_VEHICLES) &&
          !hasPermission(req.user, PERMISSIONS.MANAGE_TRABAJOS)) {
        const [mio] = await query(
          `SELECT 1 AS ok
           FROM trabajo_vehiculos tv
           JOIN trabajo_vehiculo_responsables tvr ON tvr.trabajo_vehiculo_id = tv.id
           WHERE tv.trabajo_id = ? AND tv.vehicle_id = ? AND tvr.user_id = ?`,
          [trabajoId, vehicleId, req.user.id]
        );
        if (!mio.length) {
          deleteFile(req.processedFile.url);
          return forbidden(res, 'No eres el responsable de este vehículo en ese trabajo');
        }
      }
    }

    // El instante lo pone Node, no la BD (contrato de fechas).
    const tomadaEn = ahora();

    const [result] = await query(
      `INSERT INTO vehicle_images (vehicle_id, tipo_imagen, image_url, trabajo_id, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [vehicleId, tipoImagen, req.processedFile.url, trabajoId, req.user.id, tomadaEn]
    );

    return created(res, {
      id:          result.insertId,
      vehicle_id:  vehicleId,
      tipo_imagen: tipoImagen,
      image_url:   req.processedFile.url,
      trabajo_id:  trabajoId,
      created_at:  tomadaEn,
    }, 'Imagen subida correctamente');

  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /vehicles/:id/historial  (admin o gestor)
// ============================================================
async function getVehicleHistorial(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);

    const [vrow] = await query(
      'SELECT id, matricula, alias, kilometros_actuales FROM vehicles WHERE id = ? AND deleted_at IS NULL',
      [vehicleId]
    );
    if (!vrow.length) return notFound(res, 'Vehículo');

    const [rows] = await query(`
      SELECT
        vi.id,
        vi.tipo_imagen,
        vi.momento,
        vi.image_url,
        vi.created_at               AS foto_fecha,
        vi.trabajo_id,
        vi.asignacion_id,
        -- Datos del trabajo (si la foto pertenece a un trabajo)
        t.identificador             AS trabajo_referencia,
        t.nombre                    AS trabajo_nombre,
        t.fecha_inicio              AS trabajo_fecha_inicio,
        t.fecha_fin                 AS trabajo_fecha_fin,
        t.estado                    AS trabajo_estado,
        tv_km.kilometros_fin        AS trabajo_km_fin,
        tv_km.kilometros_inicio     AS trabajo_km_inicio,
        tv_km.responsable_user_id   AS trabajo_responsable_id,
        CONCAT(resp.nombre,' ',resp.apellidos) AS trabajo_responsable_nombre,
        -- Datos de la asignación libre (si la foto pertenece a una asignación)
        al.fecha_inicio             AS asig_fecha_inicio,
        al.fecha_fin                AS asig_fecha_fin,
        al.estado                   AS asig_estado,
        al.km_inicio                AS asig_km_inicio,
        al.km_fin                   AS asig_km_fin,
        al.material_usado           AS asig_material_usado,
        al.user_id                  AS asig_responsable_id,
        -- Todos los responsables (v23) y el personal que fue con el vehículo
        COALESCE((SELECT GROUP_CONCAT(CONCAT(mru.nombre,' ',mru.apellidos) ORDER BY mr.orden SEPARATOR ', ')
                 FROM asignacion_usuarios mr JOIN users mru ON mr.user_id = mru.id
                WHERE mr.asignacion_id = al.id AND mr.rol = 'responsable'),
                 CONCAT(au.nombre,' ',au.apellidos)) AS asig_responsable_nombre,
        (SELECT GROUP_CONCAT(CONCAT(mpu.nombre,' ',mpu.apellidos) ORDER BY mp.orden SEPARATOR ', ')
                 FROM asignacion_usuarios mp JOIN users mpu ON mp.user_id = mpu.id
                WHERE mp.asignacion_id = al.id AND mp.rol = 'personal') AS asig_personal_nombres,
        u.id                        AS uploader_id,
        u.nombre                    AS uploader_nombre,
        u.apellidos                 AS uploader_apellidos,
        u.username                  AS uploader_username
      FROM vehicle_images vi
      LEFT JOIN trabajos t           ON vi.trabajo_id = t.id
      LEFT JOIN trabajo_vehiculos tv_km
                                     ON tv_km.trabajo_id = vi.trabajo_id
                                    AND tv_km.vehicle_id  = vi.vehicle_id
      LEFT JOIN users resp           ON tv_km.responsable_user_id = resp.id
      LEFT JOIN asignaciones_libres al ON vi.asignacion_id = al.id
      LEFT JOIN users au             ON al.user_id = au.id
      LEFT JOIN users u              ON vi.uploaded_by = u.id
      WHERE vi.vehicle_id = ?
      ORDER BY FIELD(vi.momento,'inicio','fin','general'), vi.created_at ASC, vi.id ASC
    `, [vehicleId]);

    const gruposMap = new Map();
    for (const row of rows) {
      // Clave de grupo: cada trabajo y cada asignación forman su propio grupo.
      let key, grupo;
      if (row.trabajo_id) {
        key = `t${row.trabajo_id}`;
        grupo = {
          tipo:                'trabajo',
          trabajo_id:          row.trabajo_id,
          asignacion_id:       null,
          referencia:          row.trabajo_referencia,
          nombre:              row.trabajo_nombre,
          fecha_inicio:        row.trabajo_fecha_inicio,
          fecha_fin:           row.trabajo_fecha_fin,
          estado:              row.trabajo_estado,
          km_inicio:           row.trabajo_km_inicio,
          km_fin:              row.trabajo_km_fin,
          material_usado:      null,
          responsable_nombre:  row.trabajo_responsable_nombre,
          responsable_user_id: row.trabajo_responsable_id,
        };
      } else if (row.asignacion_id) {
        key = `a${row.asignacion_id}`;
        grupo = {
          tipo:                'asignacion',
          trabajo_id:          null,
          asignacion_id:       row.asignacion_id,
          referencia:          null,
          nombre:              null,
          fecha_inicio:        row.asig_fecha_inicio,
          fecha_fin:           row.asig_fecha_fin,
          estado:              row.asig_estado,
          km_inicio:           row.asig_km_inicio,
          km_fin:              row.asig_km_fin,
          material_usado:      row.asig_material_usado,
          responsable_nombre:  row.asig_responsable_nombre,
          responsable_user_id: row.asig_responsable_id,
          personal_nombres:    row.asig_personal_nombres || null,
        };
      } else {
        key = 'sin_asignar';
        grupo = {
          tipo:                'sin_asignar',
          trabajo_id:          null,
          asignacion_id:       null,
          referencia:          null,
          nombre:              null,
          fecha_inicio:        null,
          fecha_fin:           null,
          estado:              null,
          km_inicio:           null,
          km_fin:              null,
          material_usado:      null,
          responsable_nombre:  null,
          responsable_user_id: null,
        };
      }

      if (!gruposMap.has(key)) {
        gruposMap.set(key, { ...grupo, _sortFecha: null, fotos: [] });
      }
      const g = gruposMap.get(key);
      g.fotos.push({
        id:          row.id,
        tipo_imagen: row.tipo_imagen,
        momento:     row.momento,
        image_url:   row.image_url,
        fecha:       row.foto_fecha,
        subido_por: {
          id:        row.uploader_id,
          nombre:    row.uploader_nombre,
          apellidos: row.uploader_apellidos,
          username:  row.uploader_username,
        },
      });
      // Para ordenar grupos por la actividad más reciente (foto más nueva).
      if (row.foto_fecha && (!g._sortFecha || row.foto_fecha > g._sortFecha)) {
        g._sortFecha = row.foto_fecha;
      }
    }

    // Grupos ordenados por la foto más reciente: lo recién finalizado va arriba.
    const trabajos = [...gruposMap.values()]
      .sort((a, b) => {
        const fa = a._sortFecha ? new Date(a._sortFecha).getTime() : 0;
        const fb = b._sortFecha ? new Date(b._sortFecha).getTime() : 0;
        return fb - fa;
      })
      .map(({ _sortFecha, ...g }) => g);

    return success(res, {
      vehicle:  vrow[0],
      trabajos,
    });
  } catch (err) {
    next(err);
  }
}

// ── Helper: comentarios de un conjunto de incidencias ─────────
/**
 * Devuelve un Map incidencia_id → [comentarios]. Se consulta en bloque para
 * no hacer una query por incidencia al pintar el listado.
 */
async function fetchComentarios(incidenciaIds) {
  const mapa = new Map();
  if (!incidenciaIds.length) return mapa;

  const placeholders = incidenciaIds.map(() => '?').join(',');
  const [rows] = await query(
    `SELECT c.id, c.incidencia_id, c.comentario, c.created_at,
            u.id AS autor_id, u.nombre AS autor_nombre, u.apellidos AS autor_apellidos
     FROM incidencia_comentarios c
     LEFT JOIN users u ON c.user_id = u.id
     WHERE c.incidencia_id IN (${placeholders})
     ORDER BY c.created_at ASC, c.id ASC`,
    incidenciaIds
  );

  for (const r of rows) {
    if (!mapa.has(r.incidencia_id)) mapa.set(r.incidencia_id, []);
    mapa.get(r.incidencia_id).push({
      id:         r.id,
      comentario: r.comentario,
      created_at: r.created_at,
      autor: r.autor_id
        ? { id: r.autor_id, nombre: r.autor_nombre, apellidos: r.autor_apellidos }
        : null,
    });
  }
  return mapa;
}

// ============================================================
// GET /vehicles/:id/incidencias  (admin o gestor)
// ============================================================
async function listIncidencias(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);

    const [vrow] = await query(
      'SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicleId]
    );
    if (!vrow.length) return notFound(res, 'Vehículo');

    const [rows] = await query(`
      SELECT
        vi.id, vi.tipo, vi.gravedad, vi.descripcion, vi.estado,
        vi.created_at, vi.resuelto_at,
        vi.trabajo_id, vi.asignacion_id,
        t.identificador  AS trabajo_referencia,
        t.nombre         AS trabajo_nombre,
        rep.id           AS reporter_id,
        rep.nombre       AS reporter_nombre,
        rep.apellidos    AS reporter_apellidos,
        res.id           AS resolutor_id,
        res.nombre       AS resolutor_nombre,
        res.apellidos    AS resolutor_apellidos,
        -- responsable directo de la incidencia (técnico de la asignación)
        rsp.id           AS responsable_id,
        rsp.nombre       AS responsable_nombre,
        rsp.apellidos    AS responsable_apellidos,
        -- responsable del vehículo en ese trabajo (fallback histórico)
        CONCAT(tresp.nombre,' ',tresp.apellidos) AS trabajo_responsable_nombre,
        tv.responsable_user_id AS trabajo_responsable_id
      FROM vehicle_incidencias vi
      LEFT JOIN trabajos t          ON vi.trabajo_id = t.id
      LEFT JOIN trabajo_vehiculos tv ON vi.trabajo_id = tv.trabajo_id
                                    AND tv.vehicle_id = vi.vehicle_id
      LEFT JOIN users tresp         ON tv.responsable_user_id = tresp.id
      LEFT JOIN users rsp           ON vi.responsable_user_id = rsp.id
      LEFT JOIN users rep           ON vi.reported_by  = rep.id
      LEFT JOIN users res           ON vi.resuelto_by  = res.id
      WHERE vi.vehicle_id = ?
      ORDER BY
        FIELD(vi.estado,'pendiente','en_revision','resuelto'),
        FIELD(vi.gravedad,'grave','moderado','leve'),
        vi.created_at DESC
    `, [vehicleId]);

    const comentarios = await fetchComentarios(rows.map(r => r.id));

    return success(res, rows.map(r => ({
      id:          r.id,
      tipo:        r.tipo,
      gravedad:    r.gravedad,
      descripcion: r.descripcion,
      estado:      r.estado,
      created_at:  r.created_at,
      resuelto_at: r.resuelto_at,
      asignacion_id: r.asignacion_id,
      comentarios: comentarios.get(r.id) || [],
      trabajo: r.trabajo_id ? {
        id:         r.trabajo_id,
        referencia: r.trabajo_referencia,
        nombre:     r.trabajo_nombre,
        responsable_nombre:  r.trabajo_responsable_nombre,
        responsable_user_id: r.trabajo_responsable_id,
      } : null,
      // Técnico responsable al que queda asignada la incidencia: el directo
      // (asignación) o, en su defecto, el responsable del vehículo en el trabajo.
      responsable: r.responsable_id
        ? { id: r.responsable_id, nombre: r.responsable_nombre, apellidos: r.responsable_apellidos }
        : (r.trabajo_responsable_id
            ? { id: r.trabajo_responsable_id, nombre: r.trabajo_responsable_nombre, apellidos: '' }
            : null),
      reportado_por: { id: r.reporter_id, nombre: r.reporter_nombre, apellidos: r.reporter_apellidos },
      resuelto_por:  r.resolutor_id ? { id: r.resolutor_id, nombre: r.resolutor_nombre, apellidos: r.resolutor_apellidos } : null,
    })));
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /vehicles/:id/incidencias  (admin o gestor)
// ============================================================
async function createIncidencia(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);
    const { tipo, gravedad, descripcion, trabajo_id } = req.body;

    if (!descripcion?.trim()) return error(res, 'Descripción requerida', 400);

    const [vrow] = await query(
      'SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicleId]
    );
    if (!vrow.length) return notFound(res, 'Vehículo');

    const [result] = await query(
      `INSERT INTO vehicle_incidencias
         (vehicle_id, trabajo_id, reported_by, tipo, gravedad, descripcion)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [vehicleId, trabajo_id || null, req.user.id,
       tipo || 'dano_exterior', gravedad || 'leve', descripcion.trim()]
    );

    const [created_row] = await query(
      'SELECT * FROM vehicle_incidencias WHERE id = ?', [result.insertId]
    );
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_incidencia',
      entityType: 'vehicle', entityId: vehicleId,
      details:  { tipo, gravedad, descripcion: descripcion.trim() },
      ip: req.ip,
    });
    return created(res, created_row[0], 'Incidencia registrada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// POST /vehicles/:vehicleId/incidencias/:incId/comentarios
// ============================================================
/**
 * Añade un comentario a una incidencia YA registrada.
 *
 * Existe para que el administrador no tenga que dar de alta una incidencia
 * nueva solo para aportar su versión: antes de esto, el mismo daño acababa
 * duplicado (la entrada del técnico y la del administrador).
 *
 * Pueden comentar admin/gestor (MANAGE_INCIDENCIAS), quien la reportó y el
 * empleado al que está asignada.
 */
async function addIncidenciaComentario(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.vehicleId);
    const incId     = parseInt(req.params.incId);
    const { comentario } = req.body;

    if (!comentario?.trim()) return error(res, 'Comentario requerido', 400);

    const [rows] = await query(
      `SELECT id, reported_by, responsable_user_id
       FROM vehicle_incidencias WHERE id = ? AND vehicle_id = ?`,
      [incId, vehicleId]
    );
    if (!rows.length) return notFound(res, 'Incidencia');
    const inc = rows[0];

    const puedeComentar =
      hasPermission(req.user, PERMISSIONS.MANAGE_INCIDENCIAS) ||
      inc.reported_by === req.user.id ||
      inc.responsable_user_id === req.user.id;

    if (!puedeComentar) {
      return forbidden(res, 'No puedes comentar esta incidencia');
    }

    const [result] = await query(
      'INSERT INTO incidencia_comentarios (incidencia_id, user_id, comentario) VALUES (?, ?, ?)',
      [incId, req.user.id, comentario.trim()]
    );

    const [created_row] = await query(
      `SELECT c.id, c.comentario, c.created_at,
              u.id AS autor_id, u.nombre AS autor_nombre, u.apellidos AS autor_apellidos
       FROM incidencia_comentarios c
       LEFT JOIN users u ON c.user_id = u.id
       WHERE c.id = ?`,
      [result.insertId]
    );
    const c = created_row[0];

    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'comment_incidencia',
      entityType: 'vehicle', entityId: vehicleId,
      details:  { incidencia_id: incId, comentario: comentario.trim() },
      ip: req.ip,
    });

    return created(res, {
      id:         c.id,
      comentario: c.comentario,
      created_at: c.created_at,
      autor: c.autor_id
        ? { id: c.autor_id, nombre: c.autor_nombre, apellidos: c.autor_apellidos }
        : null,
    }, 'Comentario añadido');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// PATCH /vehicles/:vehicleId/incidencias/:incId  (admin o gestor)
// ============================================================
async function updateIncidencia(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.vehicleId);
    const incId     = parseInt(req.params.incId);
    const { estado, descripcion, gravedad, tipo, responsable_user_id } = req.body;

    const [existing] = await query(
      'SELECT id, estado FROM vehicle_incidencias WHERE id = ? AND vehicle_id = ?',
      [incId, vehicleId]
    );
    if (!existing.length) return notFound(res, 'Incidencia');

    const updates = [];
    const vals    = [];

    if (descripcion !== undefined) { updates.push('descripcion = ?'); vals.push(descripcion.trim()); }
    if (gravedad    !== undefined) { updates.push('gravedad = ?');    vals.push(gravedad); }
    if (tipo        !== undefined) { updates.push('tipo = ?');        vals.push(tipo); }

    // Reasignar la incidencia a otro empleado (o dejarla sin responsable con null)
    if (responsable_user_id !== undefined) {
      if (responsable_user_id === null || responsable_user_id === '') {
        updates.push('responsable_user_id = NULL');
      } else {
        const [urow] = await query(
          'SELECT id FROM users WHERE id = ? AND deleted_at IS NULL',
          [responsable_user_id]
        );
        if (!urow.length) return error(res, 'El empleado indicado no existe', 400);
        updates.push('responsable_user_id = ?');
        vals.push(urow[0].id);
      }
    }

    if (estado      !== undefined) {
      updates.push('estado = ?');
      vals.push(estado);
      if (estado === 'resuelto' && existing[0].estado !== 'resuelto') {
        updates.push('resuelto_by = ?');
        vals.push(req.user.id);
        updates.push('resuelto_at = ?');
        vals.push(ahora());
      }
    }

    if (!updates.length) return error(res, 'Sin campos para actualizar', 400);

    await query(
      `UPDATE vehicle_incidencias SET ${updates.join(', ')} WHERE id = ?`,
      [...vals, incId]
    );

    const [updated] = await query('SELECT * FROM vehicle_incidencias WHERE id = ?', [incId]);
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'update_incidencia',
      entityType: 'vehicle', entityId: vehicleId,
      details:  { incidencia_id: incId, estado, gravedad, tipo, responsable_user_id },
      ip: req.ip,
    });
    return success(res, updated[0], 'Incidencia actualizada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /vehicles/:id/revisiones  (admin o gestor)
// ============================================================
async function listRevisiones(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);

    const [vrow] = await query(
      'SELECT id FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicleId]
    );
    if (!vrow.length) return notFound(res, 'Vehículo');

    const [rows] = await query(`
      SELECT vr.*, u.nombre AS creado_por_nombre, u.apellidos AS creado_por_apellidos
      FROM vehicle_revisiones vr
      JOIN users u ON vr.created_by = u.id
      WHERE vr.vehicle_id = ?
      ORDER BY vr.fecha_revision DESC
    `, [vehicleId]);

    return success(res, rows);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// Mantenimiento por km (v37)
// ============================================================

const numOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

// Los campos que acepta el PUT de una revisión (lo demás se ignora)
const CAMPOS_REVISION = ['tipo', 'fecha_revision', 'fecha_proxima', 'resultado', 'descripcion',
                         'coste', 'realizado_por', 'km', 'km_proximo'];

const MSG_PROXIMO_POR_DEBAJO = 'El próximo mantenimiento tiene que ser a más km que esta revisión';

/**
 * Km de una revisión de mantenimiento y a cuántos toca la siguiente. Los km
 * de la revisión, si no se anotan, son los que tiene ahora el vehículo; la
 * siguiente, si el taller no dice otra cosa, a esos km + 15.000. Devuelve
 * `{ error }` si la siguiente no queda por encima de esta.
 */
function kmDeMantenimiento(km, kmProximo, kmVehiculo) {
  const kmRev = km ?? (kmVehiculo > 0 ? kmVehiculo : null);
  const prox  = kmProximo ?? (kmRev != null ? kmRev + MANTENIMIENTO_INTERVALO_KM : null);
  if (kmRev != null && prox != null && prox <= kmRev) {
    return { error: MSG_PROXIMO_POR_DEBAJO };
  }
  return { km: kmRev, kmProximo: prox };
}

/**
 * La revisión de mantenimiento pasa su «próximo» al vehículo, que es lo que
 * miran las alertas. Solo la MÁS RECIENTE: anotar a posteriori uno del año
 * pasado no puede mover la referencia hacia atrás.
 */
/** Devuelve true si ha movido la referencia del vehículo (para la auditoría). */
async function aplicarProximoMantenimiento(vehicleId, revId, fechaRevision, kmProximo) {
  if (kmProximo == null) return false;
  const [posterior] = await query(
    `SELECT id FROM vehicle_revisiones
      WHERE vehicle_id = ? AND tipo = 'mantenimiento' AND id <> ?
        AND (fecha_revision > ? OR (fecha_revision = ? AND id > ?))
      LIMIT 1`,
    [vehicleId, revId, fechaRevision, fechaRevision, revId]
  );
  if (posterior.length) return false;
  await query('UPDATE vehicles SET km_proximo_mantenimiento = ? WHERE id = ?', [kmProximo, vehicleId]);
  return true;
}

// ============================================================
// POST /vehicles/:id/revisiones  (admin o gestor)
// ============================================================
async function createRevision(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.id);
    const { tipo, fecha_revision, fecha_proxima, resultado, descripcion, coste, realizado_por } = req.body;

    if (!tipo || !fecha_revision) return error(res, 'tipo y fecha_revision son obligatorios', 400);

    const [vrow] = await query(
      'SELECT id, kilometros_actuales FROM vehicles WHERE id = ? AND deleted_at IS NULL', [vehicleId]
    );
    if (!vrow.length) return notFound(res, 'Vehículo');

    // Los km solo cuentan en el mantenimiento: es lo único que se cita por km
    let km = null;
    let kmProximo = null;
    if (tipo === 'mantenimiento') {
      const r = kmDeMantenimiento(numOrNull(req.body.km), numOrNull(req.body.km_proximo),
                                  vrow[0].kilometros_actuales);
      if (r.error) return error(res, r.error, 400);
      ({ km, kmProximo } = r);
    }

    const [result] = await query(
      `INSERT INTO vehicle_revisiones
         (vehicle_id, tipo, fecha_revision, fecha_proxima, km, km_proximo,
          resultado, descripcion, coste, realizado_por, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vehicleId, tipo, fecha_revision, fecha_proxima || null, km, kmProximo,
       resultado || 'realizado', descripcion || null,
       coste || null, realizado_por || null, req.user.id]
    );

    // Si es ITV o ITS, actualizar la fecha en el vehículo
    if (tipo === 'itv') {
      await query('UPDATE vehicles SET fecha_itv = ? WHERE id = ?', [fecha_revision, vehicleId]);
    } else if (tipo === 'its') {
      await query('UPDATE vehicles SET fecha_its = ? WHERE id = ?', [fecha_revision, vehicleId]);
    } else if (['mantenimiento','revision_preventiva','reparacion'].includes(tipo)) {
      await query('UPDATE vehicles SET fecha_ultima_revision = ? WHERE id = ?', [fecha_revision, vehicleId]);
    }
    if (tipo === 'mantenimiento') {
      await aplicarProximoMantenimiento(vehicleId, result.insertId, fecha_revision, kmProximo);
    }

    const [newRow] = await query(
      'SELECT vr.*, u.nombre AS creado_por_nombre FROM vehicle_revisiones vr JOIN users u ON vr.created_by = u.id WHERE vr.id = ?',
      [result.insertId]
    );
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'create_revision',
      entityType: 'vehicle', entityId: vehicleId,
      details:  { tipo, fecha_revision, resultado, ...(tipo === 'mantenimiento' && { km, km_proximo: kmProximo }) },
      ip: req.ip,
    });
    return created(res, newRow[0], 'Revisión registrada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// PUT /vehicles/:vehicleId/revisiones/:revId  (admin o gestor)
// ============================================================
async function updateRevision(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.vehicleId);
    const revId     = parseInt(req.params.revId);

    const [existing] = await query(
      'SELECT id, tipo, fecha_revision, km, km_proximo FROM vehicle_revisiones WHERE id = ? AND vehicle_id = ?',
      [revId, vehicleId]
    );
    if (!existing.length) return notFound(res, 'Revisión');
    const antes = existing[0];

    const { tipo, fecha_revision, fecha_proxima, resultado, descripcion, coste, realizado_por } = req.body;
    const updates = [];
    const vals    = [];

    if (tipo           !== undefined) { updates.push('tipo = ?');            vals.push(tipo); }
    if (fecha_revision !== undefined) { updates.push('fecha_revision = ?');  vals.push(fecha_revision); }
    if (fecha_proxima  !== undefined) { updates.push('fecha_proxima = ?');   vals.push(fecha_proxima || null); }
    if (resultado      !== undefined) { updates.push('resultado = ?');       vals.push(resultado); }
    if (descripcion    !== undefined) { updates.push('descripcion = ?');     vals.push(descripcion || null); }
    if (coste          !== undefined) { updates.push('coste = ?');           vals.push(coste || null); }
    if (realizado_por  !== undefined) { updates.push('realizado_por = ?');   vals.push(realizado_por || null); }

    // Km: solo en un mantenimiento. Lo que no viaja se queda como estaba; si
    // deja de ser mantenimiento se vacían, o la ficha los pintaría en una ITV.
    const tipoFinal = tipo ?? antes.tipo;
    let kmProximo = null;
    if (tipoFinal === 'mantenimiento') {
      const km = req.body.km         !== undefined ? numOrNull(req.body.km)         : antes.km;
      kmProximo = req.body.km_proximo !== undefined ? numOrNull(req.body.km_proximo) : antes.km_proximo;
      // En blanco = el de serie, igual que al crear (con los km de la revisión)
      if (req.body.km_proximo !== undefined && kmProximo == null && km != null) {
        kmProximo = km + MANTENIMIENTO_INTERVALO_KM;
      }
      if (km != null && kmProximo != null && kmProximo <= km) {
        return error(res, MSG_PROXIMO_POR_DEBAJO, 400);
      }
      if (req.body.km         !== undefined) { updates.push('km = ?');         vals.push(km); }
      if (req.body.km_proximo !== undefined) { updates.push('km_proximo = ?'); vals.push(kmProximo); }
    } else if (antes.km != null || antes.km_proximo != null) {
      updates.push('km = NULL', 'km_proximo = NULL');
    }

    if (!updates.length) return error(res, 'Sin campos para actualizar', 400);

    await query(`UPDATE vehicle_revisiones SET ${updates.join(', ')} WHERE id = ?`, [...vals, revId]);

    // Corregir el «próximo» de la última revisión corrige el del vehículo,
    // pero SOLO si ese próximo cambia (o la revisión pasa a ser mantenimiento).
    // El formulario lo reenvía siempre: tocar la descripción o el coste no
    // puede deshacer un ajuste hecho a mano en la ficha después de la revisión.
    const cambiaProximo = antes.tipo !== 'mantenimiento' || kmProximo !== antes.km_proximo;
    const movioVehiculo = tipoFinal === 'mantenimiento' && cambiaProximo
      && await aplicarProximoMantenimiento(vehicleId, revId, fecha_revision ?? antes.fecha_revision, kmProximo);

    // Editar una revisión puede mover el próximo mantenimiento del vehículo:
    // sin esto no quedaba rastro de quién lo cambió
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'update_revision',
      entityType: 'vehicle', entityId: vehicleId,
      details:  {
        // Solo los nombres de campos que existen: el cuerpo puede traer claves
        // de cualquier tamaño y no hay que guardarlas en audit_logs
        revision_id: revId, tipo: tipoFinal,
        campos: Object.keys(req.body).filter(k => CAMPOS_REVISION.includes(k)),
        ...(tipoFinal !== antes.tipo && { tipo_antes: antes.tipo }),
        ...(movioVehiculo && { km_proximo_mantenimiento: kmProximo }),
      },
      ip: req.ip,
    });


    const [updated] = await query(
      'SELECT vr.*, u.nombre AS creado_por_nombre FROM vehicle_revisiones vr JOIN users u ON vr.created_by = u.id WHERE vr.id = ?',
      [revId]
    );
    return success(res, updated[0], 'Revisión actualizada');
  } catch (err) {
    next(err);
  }
}

// ============================================================
// DELETE /vehicles/:vehicleId/revisiones/:revId  (solo admin)
// ============================================================
async function deleteRevision(req, res, next) {
  try {
    const vehicleId = parseInt(req.params.vehicleId);
    const revId     = parseInt(req.params.revId);

    const [existing] = await query(
      'SELECT id, tipo, fecha_revision, km, km_proximo FROM vehicle_revisiones WHERE id = ? AND vehicle_id = ?',
      [revId, vehicleId]
    );
    if (!existing.length) return notFound(res, 'Revisión');

    await query('DELETE FROM vehicle_revisiones WHERE id = ?', [revId]);
    // Lo borrado no se puede consultar después: lo que era va en la auditoría
    const r = existing[0];
    logAudit({
      userId:   req.user.id,
      userInfo: req.user.username,
      action:   'delete_revision',
      entityType: 'vehicle', entityId: vehicleId,
      details:  {
        // mysql2 la devuelve como Date (medianoche UTC): en la auditoría, el día
        revision_id: revId, tipo: r.tipo,
        fecha_revision: r.fecha_revision instanceof Date
          ? r.fecha_revision.toISOString().slice(0, 10) : r.fecha_revision,
        ...(r.km_proximo != null && { km: r.km, km_proximo: r.km_proximo }),
      },
      ip: req.ip,
    });
    return success(res, null, 'Revisión eliminada');

  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /vehicles/alertas  (solo admin)
// Devuelve alertas pre-calculadas de caducidad de documentos
// de TODOS los vehículos (ITV, ITS, tarjeta de transporte).
//
// La frecuencia de ITV depende de la antigüedad del vehículo:
//   - < 5 años  → anual
//   - ≥ 5 años  → semestral
// ITS: anual (12 meses desde la última)
// Tarjeta de transporte: la fecha almacenada ES la caducidad.
// Mantenimiento (v37): por km, no por fecha. Sale cuando faltan
// MANTENIMIENTO_AVISO_KM o menos para `km_proximo_mantenimiento`, sin mirar
// el horizonte en días; lleva `km_restantes` y `dias_restantes` nulo.
//
// Solo se devuelven entradas con `dias_restantes <= umbralMax`
// (default 60) o que ya estén vencidas.
// ============================================================
async function listAlertasVehiculos(req, res, next) {
  try {
    const umbralMax = Math.min(Math.max(parseInt(req.query.dias) || 60, 1), 365);

    const [vehicles] = await query(
      `SELECT id, matricula, alias, fecha_matriculacion,
              fecha_itv, fecha_its, fecha_tarjeta_transporte,
              kilometros_actuales, km_proximo_mantenimiento
       FROM vehicles
       WHERE deleted_at IS NULL
         AND (fecha_itv IS NOT NULL
           OR fecha_its IS NOT NULL
           OR fecha_tarjeta_transporte IS NOT NULL
           OR km_proximo_mantenimiento IS NOT NULL)`
    );

    const MS_DAY = 1000 * 60 * 60 * 24;
    // El día español en curso. Toda la aritmética de abajo es de calendario y
    // se hace con getters UTC: así no depende de la zona del contenedor ni se
    // descoloca un día al cruzar el cambio de hora.
    const hoy = diaCalendarioEnEspana();

    const diffDias = (fecha) => {
      if (!fecha) return null;
      const d = new Date(fecha);
      if (Number.isNaN(d.getTime())) return null;
      const soloDia = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      return Math.round((soloDia - hoy.getTime()) / MS_DAY);
    };

    const alertas = [];

    for (const v of vehicles) {
      // ── ITV: calcular próxima caducidad ─────────────────────
      if (v.fecha_itv) {
        let mesesIntervalo = 12;
        if (v.fecha_matriculacion) {
          const edadAnios =
            (hoy - new Date(v.fecha_matriculacion)) / (MS_DAY * 365.25);
          if (edadAnios >= 5) mesesIntervalo = 6;
        }
        const proxima = new Date(v.fecha_itv);
        proxima.setUTCMonth(proxima.getUTCMonth() + mesesIntervalo);
        const dias = diffDias(proxima);
        if (dias !== null && dias <= umbralMax) {
          alertas.push({
            vehicle_id: v.id,
            matricula:  v.matricula,
            alias:      v.alias,
            tipo:       'itv',
            fecha_caducidad: proxima.toISOString().slice(0, 10),
            dias_restantes:  dias,
          });
        }
      }

      // ── ITS: siempre anual ──────────────────────────────────
      if (v.fecha_its) {
        const proxima = new Date(v.fecha_its);
        proxima.setUTCFullYear(proxima.getUTCFullYear() + 1);
        const dias = diffDias(proxima);
        if (dias !== null && dias <= umbralMax) {
          alertas.push({
            vehicle_id: v.id,
            matricula:  v.matricula,
            alias:      v.alias,
            tipo:       'its',
            fecha_caducidad: proxima.toISOString().slice(0, 10),
            dias_restantes:  dias,
          });
        }
      }

      // ── Tarjeta de transporte ───────────────────────────────
      if (v.fecha_tarjeta_transporte) {
        const dias = diffDias(v.fecha_tarjeta_transporte);
        if (dias !== null && dias <= umbralMax) {
          const fecha = new Date(v.fecha_tarjeta_transporte);
          alertas.push({
            vehicle_id: v.id,
            matricula:  v.matricula,
            alias:      v.alias,
            tipo:       'tarjeta_transporte',
            fecha_caducidad: fecha.toISOString().slice(0, 10),
            dias_restantes:  dias,
          });
        }
      }

      // ── Mantenimiento por km ────────────────────────────────
      if (v.km_proximo_mantenimiento != null) {
        const restantes = v.km_proximo_mantenimiento - (v.kilometros_actuales || 0);
        if (restantes <= MANTENIMIENTO_AVISO_KM) {
          alertas.push({
            vehicle_id: v.id,
            matricula:  v.matricula,
            alias:      v.alias,
            tipo:       'mantenimiento',
            km_objetivo:  v.km_proximo_mantenimiento,
            km_actuales:  v.kilometros_actuales,
            km_restantes: restantes,
            fecha_caducidad: null,
            dias_restantes:  null,
          });
        }
      }
    }

    // Orden: primero las vencidas (días negativos o km ya pasados), luego las
    // de fecha por días ascendente y al final las de km por km ascendente. Km
    // y días no se pueden comparar entre sí.
    const vencida = (a) => (a.km_restantes != null ? a.km_restantes <= 0 : a.dias_restantes < 0);
    const porKm   = (a) => a.km_restantes != null;
    alertas.sort((a, b) =>
      (vencida(b) - vencida(a))
      || (porKm(a) - porKm(b))
      || (porKm(a) ? a.km_restantes - b.km_restantes : a.dias_restantes - b.dias_restantes));

    return success(res, alertas);
  } catch (err) {
    next(err);
  }
}

// ============================================================
// GET /vehicles/tarjeta-transporte/proximas  (admin o gestor)
// Devuelve vehículos con tarjeta de transporte vencida o que
// caduca en los próximos N días (por defecto 60 ≈ 2 meses).
// ============================================================
async function listTarjetaTransporteProximas(req, res, next) {
  try {
    const dias = Math.min(Math.max(parseInt(req.query.dias) || 60, 1), 365);
    const hoy  = fechaEnEspana();

    const [rows] = await query(
      `SELECT id, matricula, alias, fecha_tarjeta_transporte,
              DATEDIFF(fecha_tarjeta_transporte, ?) AS dias_restantes
       FROM vehicles
       WHERE deleted_at IS NULL
         AND fecha_tarjeta_transporte IS NOT NULL
         AND fecha_tarjeta_transporte <= DATE_ADD(?, INTERVAL ? DAY)
       ORDER BY fecha_tarjeta_transporte ASC`,
      [hoy, hoy, dias]
    );

    return success(res, rows);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  // El orden de la flota lo comparte el mapa (`flota.controller`): dos listas
  // de las mismas ambulancias ordenadas distinto desconciertan.
  ORDEN_POR_NOMBRE,
  listVehicles, getVehicle, createVehicle, updateVehicle,
  deleteVehicle, uploadImages, getVehicleImages, getVehicleHistorial,
  listIncidencias, createIncidencia, updateIncidencia, addIncidenciaComentario,
  listRevisiones,  createRevision,   updateRevision,  deleteRevision,
  listTarjetaTransporteProximas,
  listAlertasVehiculos,
};
