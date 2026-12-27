/**
 * config/migrations.js
 * Runner de migraciones idempotentes que se ejecuta al arrancar el backend.
 *
 * ALCANCE — este runner SOLO toca la base de datos de este proyecto:
 *   - usa el pool de `config/database.js`, es decir la BD de DB_NAME/MYSQL_URL
 *     configurada para este backend (en Docker: el servicio `mysql` de la red
 *     interna de este docker-compose);
 *   - todas las comprobaciones se hacen contra `TABLE_SCHEMA = DATABASE()`;
 *   - ninguna sentencia cualifica un esquema distinto del actual.
 * Por tanto no puede afectar a otros proyectos alojados en la misma máquina.
 *
 * CÓMO AÑADIR UNA MIGRACIÓN
 *   1. Escribe el .sql en /database (referencia y aplicación manual).
 *   2. Añade una entrada al array MIGRATIONS de abajo, con el mismo número.
 *   3. Hazla idempotente (guards con ensureColumn o IF NOT EXISTS).
 * Si no se añade aquí, la migración NO se aplica en producción: el deploy
 * reconstruye solo el backend y nunca toca MySQL.
 */

'use strict';

const { query, transaction } = require('./database');
const logger    = require('../utils/logger.utils');
const { instanteEnEspana, ahora: ahoraUtc } = require('../utils/fecha.utils');
const { esValVir } = require('../services/medicacion.service');
const { esVirSva } = require('../services/revisionMaterial.service');
const { DOTACION_MINIMA_UVI_2026 } = require('./medicacionMinima');
const { SQL_FIJAR_PROXIMO_MANTENIMIENTO } = require('../utils/mantenimiento.utils');
const { TALLAS_ROPA, TIPOS_MOV_ROPA, POSTULANTE_ESTADOS, PRESUPUESTO_LOGOS, PRESUPUESTO_LOGO_DEFECTO } = require('./constants');

// ============================================================
// Helpers idempotentes
// ============================================================

/** Aplica `alterSql` solo si la columna no existe todavía. */
async function ensureColumn(table, column, alterSql) {
  const [rows] = await query(
    `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (rows[0].c === 0) {
    await query(alterSql);
    return true;
  }
  return false;
}

/** Aplica `alterSql` solo si el indice no existe todavia. */
async function ensureIndex(table, index, alterSql) {
  const [rows] = await query(
    `SELECT COUNT(*) AS c FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index]
  );
  if (rows[0].c === 0) {
    await query(alterSql);
    return true;
  }
  return false;
}

/** Crea la tabla de control de migraciones si no existe. */
async function ensureLedger() {
  await query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name       VARCHAR(100) PRIMARY KEY,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

async function isApplied(name) {
  const [rows] = await query(`SELECT name FROM schema_migrations WHERE name = ?`, [name]);
  return rows.length > 0;
}

async function markApplied(name) {
  await query(`INSERT IGNORE INTO schema_migrations (name) VALUES (?)`, [name]);
}

// ============================================================
// Reparación de horas escritas en hora española (ver v16)
// ============================================================

// Instante a partir del cual MySQL dejó de escribir en UTC: es cuando el
// contenedor de producción se recreó ya con TZ=Europe/Madrid. Está contrastado
// contra los datos: el último registro coherente con UTC es de ese mismo día a
// las 13:54 y el contenedor arrancó a las 15:09. Todo lo anterior ya está bien
// y no se toca. Se puede ajustar por entorno con FIX_TZ_DESDE.
//
// Sobre una base creada DESPUÉS de este fix esto es siempre un no-op: v16 corre
// en el primer arranque, cuando todavía no hay filas. La única forma de hacerle
// daño sería restaurar un `schema_migrations` ajeno sobre datos ya en UTC.
const CORTE_HORA_LOCAL = process.env.FIX_TZ_DESDE || '2026-08-25 15:00:00';

// Columnas DATETIME cuyo valor lo ponía el servidor MySQL (NOW() o
// CURRENT_TIMESTAMP). NO entran fecha_inicio/fecha_fin de trabajos ni de
// asignaciones: esas las manda el navegador ya en UTC y siempre fueron
// correctas. Las columnas TIMESTAMP tampoco: MySQL las guarda internamente en
// UTC, así que se arreglan solas al fijar la sesión del pool en UTC.
const COLUMNAS_EN_HORA_LOCAL = [
  ['asignaciones_libres',    ['inicio_real_at', 'finalizado_at']],
  ['audit_logs',             ['created_at']],
  ['error_logs',             ['created_at']],
  ['incidencia_comentarios', ['created_at']],
  // updated_at va en la lista aunque no lo escriba nadie a mano: si no se
  // incluyera en el UPDATE, el ON UPDATE CURRENT_TIMESTAMP lo machacaría.
  ['vehicle_incidencias',    ['created_at', 'updated_at', 'resuelto_at']],
  ['vehicle_revisiones',     ['created_at', 'updated_at']],
];

/** ¿Existe la tabla en esta base de datos? */
async function existeTabla(tabla) {
  const [rows] = await query(
    `SELECT COUNT(*) AS c FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [tabla]
  );
  return rows[0].c > 0;
}

/** ¿Existe la columna en esta base de datos? (misma consulta que `ensureColumn`) */
async function existeColumna(tabla, columna) {
  const [rows] = await query(
    `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tabla, columna]
  );
  return rows[0].c > 0;
}

/**
 * Reinterpreta como hora española los DATETIME que escribió el servidor y los
 * reescribe en UTC. La conversión se hace en Node con instanteEnEspana(), que
 * ya conoce los cambios de hora, en vez de con CONVERT_TZ: así no depende de
 * que MySQL tenga cargadas las tablas de zonas horarias.
 *
 * La decisión de corregir o no se toma COLUMNA A COLUMNA, no por fila: una
 * asignación que se inició antes del corte (esa hora ya está bien) y se
 * finalizó después (esa está mal) solo debe mover la segunda.
 */
async function reescribirHorasLocalesComoUtc(tabla, columnas) {
  if (!await existeTabla(tabla)) return 0;

  const [cols] = await query(
    `SELECT COLUMN_NAME, EXTRA FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND DATA_TYPE = 'datetime'`,
    [tabla]
  );
  const presentes = columnas.filter(c => cols.some(r => r.COLUMN_NAME === c));
  if (!presentes.length) return 0;

  // Las columnas con ON UPDATE CURRENT_TIMESTAMP (updated_at de incidencias y
  // revisiones) se cuelan en todo UPDATE: si no van en el SET, MySQL las pisa
  // con la hora actual. Así que siempre se escriben, aunque sea con su propio
  // valor, para congelarlas.
  const seAutoActualizan = presentes.filter(c => cols.some(
    r => r.COLUMN_NAME === c && /on update CURRENT_TIMESTAMP/i.test(r.EXTRA || '')
  ));

  const condicion = presentes.map(c => `${c} >= ?`).join(' OR ');
  const [filas] = await query(
    `SELECT id, ${presentes.join(', ')} FROM ${tabla} WHERE ${condicion}`,
    presentes.map(() => CORTE_HORA_LOCAL)
  );
  if (!filas.length) return 0;

  // El Date que devuelve mysql2 lleva el literal guardado en sus campos UTC
  // (el pool declara timezone '+00:00'); ese literal ES la hora de pared
  // española, así que se vuelve a convertir en instante con instanteEnEspana.
  const aUtc = (d) => instanteEnEspana(
    d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()
  );
  // El corte se compara contra el literal guardado, que es lo que vive en los
  // campos UTC del Date: mismo criterio que el WHERE de arriba.
  const corte = new Date(`${CORTE_HORA_LOCAL.replace(' ', 'T')}Z`);
  const hayQueCorregir = (d) => d != null && d.getTime() >= corte.getTime();

  let corregidas = 0;
  await transaction(async (conn) => {
    for (const fila of filas) {
      const afectadas = presentes.filter(c => hayQueCorregir(fila[c]));
      // Puede no haber ninguna: la fila entró por otra columna que sí lo está,
      // y las columnas con NULL o anteriores al corte se quedan como están.
      if (!afectadas.length) continue;

      const escribir = [...afectadas];
      for (const c of seAutoActualizan) if (!escribir.includes(c)) escribir.push(c);

      const sets = escribir.map(c => `${c} = ?`).join(', ');
      const vals = escribir.map(c => (afectadas.includes(c) ? aUtc(fila[c]) : fila[c]));
      await conn.execute(`UPDATE ${tabla} SET ${sets} WHERE id = ?`, [...vals, fila.id]);
      corregidas++;
    }
  });
  if (corregidas) logger.info(`  · ${tabla}: ${corregidas} fila(s) con la hora corregida`);
  return corregidas;
}

// ============================================================
// Migraciones (orden de ejecución)
// ============================================================
// `name` se guarda en schema_migrations: NO renombrar las ya desplegadas.
// En concreto 'v10_baseline_vehiculos' debe conservar ese nombre exacto: si se
// reaplicara pisaría los flags que el superadmin haya cambiado desde /admin.

/**
 * Deshace el cruce alias/matricula de la flota y deja la matricula en forma
 * canonica. Idempotente: sobre una flota ya correcta no escribe nada.
 *
 * Solo son candidatas las filas VIVAS. Una fila borrada logicamente lleva la
 * matricula con sufijo __del_<id> (ver deleteVehicle) justo para liberar la
 * matricula real, asi que descruzarla la devolveria a competir por una
 * matricula que ya es de otro vehiculo.
 */
async function descruzarFlota() {
  const { normalizarMatricula, esMatricula, estaCruzado } =
    require('../utils/matricula.utils');

  const [vehiculos] = await query(
    'SELECT id, matricula, alias, deleted_at FROM vehicles ORDER BY id'
  );
  const vivos = vehiculos.filter(v => !v.deleted_at);

  // 1. Valor final de cada fila viva (sin escribir todavia).
  const objetivos = vivos.map(v => {
    const cruzado = estaCruzado(v.matricula, v.alias);
    const matricula = cruzado
      ? normalizarMatricula(v.alias)
      // Si no es una matricula reconocible se deja como esta: normalizarla
      // solo destruiria informacion que habra que revisar a mano.
      : (esMatricula(v.matricula) ? normalizarMatricula(v.matricula) : v.matricula);
    const alias = (cruzado ? v.matricula : v.alias || '').trim();
    return { id: v.id, cruzado, matricula, alias, antes: v };
  });

  // 2. Descartar los que colisionarian con la clave unica de matricula. El
  //    indice uq_matricula cubre tambien las filas borradas, asi que sus
  //    matriculas (con sufijo) cuentan como ocupadas.
  const ocupadas = new Map();
  for (const v of vehiculos) {
    if (v.deleted_at) ocupadas.set(v.matricula, [`#${v.id} (borrado)`]);
  }
  for (const o of objetivos) {
    const lista = ocupadas.get(o.matricula) || [];
    lista.push(`#${o.id}`);
    ocupadas.set(o.matricula, lista);
  }
  const conflictivas = new Set();
  for (const [matricula, lista] of ocupadas) {
    if (lista.length > 1) {
      conflictivas.add(matricula);
      logger.warn(
        `Descruce de flota: matricula duplicada tras normalizar (${matricula}) ` +
        `en ${lista.join(', ')}; se dejan sin tocar`
      );
    }
  }

  const cambios = objetivos.filter(o =>
    !conflictivas.has(o.matricula) &&
    (o.matricula !== o.antes.matricula || o.alias !== o.antes.alias)
  );

  if (!cambios.length) {
    logger.info('Descruce de flota: alias/matricula ya estaban normalizados');
    return;
  }

  // 3. Escritura en dos pasadas para no chocar con uq_matricula mientras
  //    dos filas intercambian valores.
  await transaction(async (conn) => {
    for (const c of cambios) {
      await conn.execute(
        'UPDATE vehicles SET matricula = ? WHERE id = ?',
        [`__SWAP__${c.id}`, c.id]
      );
    }
    for (const c of cambios) {
      await conn.execute(
        'UPDATE vehicles SET matricula = ?, alias = ? WHERE id = ?',
        [c.matricula, c.alias, c.id]
      );
    }
  });

  for (const c of cambios) {
    logger.info(
      `Descruce de flota: vehiculo ${c.id} ${c.cruzado ? 'descruzado' : 'normalizado'} — ` +
      `matricula "${c.antes.matricula}" -> "${c.matricula}", ` +
      `alias "${c.antes.alias}" -> "${c.alias}"`
    );
  }

  // 4. Lo que sigue sin parecer una matricula se reporta para revision. Las
  //    filas borradas quedan fuera: su sufijo __del_<id> es correcto.
  const sospechosos = objetivos.filter(o => !esMatricula(o.matricula));
  if (sospechosos.length) {
    logger.warn(
      `Descruce de flota: ${sospechosos.length} vehiculo(s) con matricula no ` +
      `reconocible, corregir a mano desde la ficha: ` +
      sospechosos.map(o => `#${o.id} "${o.matricula}"`).join(', ')
    );
  }
}

// Permisos que crea la v55 (nombre, descripción que se ve en /admin) y a qué
// roles se reparte cada uno. Exportados para que los use el test de coherencia.
const PERMISOS_V55 = [
  ['administrar_usuarios', 'Crear roles, resetear contraseñas, activar, desactivar y borrar usuarios; repartir cualquier rol salvo superadmin'],
  ['borrar_registros',     'Borrar vehículos y revisiones; enseña el botón de borrar trabajos (la API de borrar trabajos sigue con manage_trabajos)'],
  ['ver_alertas',          'Alertas de ITV, ITS, tarjeta y mantenimiento (pantalla y avisos)'],
  ['ver_informes',         'Informes para administración'],
  ['ver_facturas',         'Facturas de proveedores y de mantenimiento'],
  ['gestionar_almacen',    'Almacén de material'],
  ['ver_mapa_flota',       'Mapa de flota y recorridos'],
  ['inicio_en_trabajos',   'Entrar en la app por la lista de Trabajos'],
  ['ver_panel_gestion',    'Menú de gestión, Dashboard y lista de Trabajos'],
  ['reponer_material',     'Reposición del material gastado'],
  ['chat_administracion',  'Ser Administración en el chat: ver todos, escribir a cualquiera y difundir'],
  ['revisar_fin_evento',   'Ver la marca «A revisar» del fin del evento'],
  ['trabajo_de_campo',     'Personal que sale con la ambulancia (fotos del vehículo que lleva)'],
];
// Permiso de la v68 (botiquines). Aparte de la v55: nació después.
const PERMISOS_V68 = [
  ['gestionar_botiquines', 'Botiquines: crearlos, cargar su material y asignarlos a las ambulancias'],
];
const REPARTO_V68 = { gestionar_botiquines: ['administrador', 'gestor'] };

// Permiso que crea la v71 (los CV del buzón de RRHH) y su reparto. Solo el
// administrador; el superadmin entra por código y además recibe la fila.
// Nota: v69-v70 son de Presupuestos (otra rama): el runner aplica por NOMBRE,
// así que el hueco no le importa.
const PERMISOS_V71 = [
  ['ver_postulantes', 'Postulantes: ver los CV del buzón de RRHH, cambiar su estado y descargarlos'],
];
const REPARTO_V71 = {
  ver_postulantes: ['administrador'],
};

// Permiso que crea la v77 (continuar sin fotos del vehículo) y su reparto. Solo
// el administrador; el superadmin entra por código y además recibe la fila.
const PERMISOS_V77 = [
  ['omitir_fotos_vehiculo', 'Continuar sin fotos del vehículo en las asignaciones en las que va'],
];
const REPARTO_V77 = {
  omitir_fotos_vehiculo: ['administrador'],
};

const REPARTO_V55 = {
  administrar_usuarios: ['administrador'],
  borrar_registros:     ['administrador'],
  ver_alertas:          ['administrador'],
  ver_informes:         ['administrador'],
  ver_facturas:         ['administrador'],
  gestionar_almacen:    ['administrador'],
  ver_mapa_flota:       ['administrador'],
  inicio_en_trabajos:   ['administrador'],
  ver_panel_gestion:    ['administrador', 'gestor'],
  reponer_material:     ['administrador', 'gestor'],
  chat_administracion:  ['administrador', 'gestor'],
  revisar_fin_evento:   ['administrador', 'gestor'],
  trabajo_de_campo:     ['tecnico', 'enfermero', 'medico', 'tes_conductor'],
};

// v69 (presupuestos, mapa §2.17): un permiso nuevo, solo para el administrador
// (el superadmin pasa por código y la migración le da su fila para /admin).
// La v68 es la de botiquines: no hay dependencia entre las dos.
const PERMISOS_V69 = [
  ['gestionar_presupuestos', 'Presupuestos y clientes: crearlos, numeración, datos de la empresa, PDF y vínculo con trabajos'],
];
const REPARTO_V69 = {
  gestionar_presupuestos: ['administrador'],
};

// Condiciones que se siembran en los ajustes (la maqueta aprobada). {validez_dias}
// se sustituye al pintar el documento.
const CONDICIONES_V69 = [
  { titulo: 'Validez', texto: '{validez_dias} días desde su fecha para reservar el servicio.' },
  { titulo: 'Aceptación', texto: 'devuélvanos este presupuesto firmado y sellado.' },
  { titulo: 'Reserva', texto: 'el vehículo queda reservado al recibir el pago íntegro.' },
  { titulo: 'Precio cerrado', texto: 'si el servicio dura menos, se factura el total.' },
  { titulo: 'Ampliación de horario', texto: 'cada hora o fracción extra, a 100 €/h.' },
  { titulo: 'Cancelación', texto: 'una vez aceptado, se abonará el 100 % del total.' },
];

const TODAS_LAS_MIGRACIONES = [
  // ── v2..v8 ────────────────────────────────────────────────────────────────
  // Estas migraciones vivían solo como .sql en /database y se aplicaron a mano
  // sobre producción, así que nunca llegaron a este runner ni al ledger. Sin
  // ellas una base de datos NUEVA (entorno PRE, local, un futuro cliente)
  // arranca con las 10 tablas de schema.sql y le faltan 7. Aquí van reescritas
  // para MySQL 8 y con guardas: sobre una BD que ya las tiene son no-ops.

  {
    name: 'v2_revisiones_incidencias',
    description: 'Historial de revisiones e incidencias de vehículo',
    async run() {
      await query(`CREATE TABLE IF NOT EXISTS vehicle_revisiones (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        vehicle_id      INT UNSIGNED NOT NULL,
        tipo            ENUM('itv','its','mantenimiento','revision_preventiva','reparacion','otro') NOT NULL,
        fecha_revision  DATE NOT NULL,
        fecha_proxima   DATE,
        resultado       ENUM('aprobado','rechazado','condicionado','realizado') NOT NULL DEFAULT 'realizado',
        descripcion     TEXT,
        coste           DECIMAL(10,2),
        realizado_por   VARCHAR(200),
        created_by      INT UNSIGNED NOT NULL,
        created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at      DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id),
        INDEX idx_vrev_vehicle (vehicle_id),
        INDEX idx_vrev_fecha   (fecha_revision)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS vehicle_incidencias (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        vehicle_id     INT UNSIGNED NOT NULL,
        trabajo_id     INT UNSIGNED,
        reported_by    INT UNSIGNED NOT NULL,
        tipo           ENUM('dano_exterior','dano_interior','mecanico','fluido','electrico','otro')
                       NOT NULL DEFAULT 'dano_exterior',
        gravedad       ENUM('leve','moderado','grave') NOT NULL DEFAULT 'leve',
        descripcion    TEXT NOT NULL,
        estado         ENUM('pendiente','en_revision','resuelto') NOT NULL DEFAULT 'pendiente',
        resuelto_by    INT UNSIGNED,
        resuelto_at    DATETIME,
        created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at     DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (vehicle_id)  REFERENCES vehicles(id)  ON DELETE CASCADE,
        FOREIGN KEY (trabajo_id)  REFERENCES trabajos(id)  ON DELETE SET NULL,
        FOREIGN KEY (reported_by) REFERENCES users(id),
        FOREIGN KEY (resuelto_by) REFERENCES users(id),
        INDEX idx_vinc_vehicle  (vehicle_id),
        INDEX idx_vinc_estado   (estado),
        INDEX idx_vinc_gravedad (gravedad)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v3_superadmin_auditoria',
    description: 'Rol superadmin + tablas audit_logs y error_logs',
    async run() {
      await query(`INSERT IGNORE INTO roles (nombre, descripcion)
                   VALUES ('superadmin', 'Super administrador. Acceso completo a logs de errores y auditoría del sistema.')`);

      // El .sql original daba superadmin al user_id 1 a pelo. En una BD nueva
      // ese usuario todavía no existe (se crea con scripts/create-admin.js),
      // así que solo se asigna si está.
      const [existe] = await query(`SELECT id FROM users WHERE id = 1`);
      if (existe.length > 0) {
        await query(`INSERT IGNORE INTO user_roles (user_id, role_id)
                     SELECT 1, id FROM roles WHERE nombre = 'superadmin'`);
      }

      await query(`CREATE TABLE IF NOT EXISTS audit_logs (
        id          INT UNSIGNED   NOT NULL AUTO_INCREMENT,
        user_id     INT UNSIGNED   NULL DEFAULT NULL COMMENT 'NULL si usuario eliminado',
        user_info   VARCHAR(200)   NOT NULL          COMMENT 'username y nombre en el momento de la acción',
        action      VARCHAR(100)   NOT NULL,
        entity_type VARCHAR(50)    NULL DEFAULT NULL,
        entity_id   INT            NULL DEFAULT NULL,
        details     JSON           NULL DEFAULT NULL,
        ip_address  VARCHAR(45)    NULL DEFAULT NULL,
        user_agent  VARCHAR(500)   NULL DEFAULT NULL,
        created_at  DATETIME       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_created_at (created_at DESC),
        INDEX idx_user_id    (user_id),
        INDEX idx_action     (action),
        INDEX idx_entity     (entity_type, entity_id),
        CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS error_logs (
        id            INT UNSIGNED  NOT NULL AUTO_INCREMENT,
        method        VARCHAR(10)   NULL DEFAULT NULL,
        url           VARCHAR(1000) NULL DEFAULT NULL,
        status_code   SMALLINT      NULL DEFAULT NULL,
        error_message TEXT          NULL DEFAULT NULL,
        stack_trace   TEXT          NULL DEFAULT NULL,
        user_id       INT UNSIGNED  NULL DEFAULT NULL,
        user_info     VARCHAR(200)  NULL DEFAULT NULL,
        ip_address    VARCHAR(45)   NULL DEFAULT NULL,
        created_at    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_created_at  (created_at DESC),
        INDEX idx_status_code (status_code),
        INDEX idx_user_id     (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v4_permisos',
    description: 'Sistema de permisos granular (permissions + role_permissions)',
    async run() {
      await query(`CREATE TABLE IF NOT EXISTS permissions (
        id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
        nombre      VARCHAR(100) NOT NULL,
        descripcion VARCHAR(255) NULL DEFAULT NULL,
        created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_perm_nombre (nombre)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS role_permissions (
        role_id       INT UNSIGNED NOT NULL,
        permission_id INT UNSIGNED NOT NULL,
        PRIMARY KEY (role_id, permission_id),
        CONSTRAINT fk_rp_role       FOREIGN KEY (role_id)       REFERENCES roles(id)       ON DELETE CASCADE,
        CONSTRAINT fk_rp_permission FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`INSERT IGNORE INTO permissions (nombre, descripcion) VALUES
        ('manage_vehicles',    'Crear, editar y eliminar vehículos'),
        ('manage_users',       'Crear, editar y eliminar usuarios; gestionar roles'),
        ('manage_trabajos',    'Crear, editar y eliminar trabajos'),
        ('view_all_trabajos',  'Ver todos los trabajos (sin este permiso solo se ven los propios)'),
        ('manage_incidencias', 'Crear y gestionar incidencias y revisiones de vehículos'),
        ('access_admin',       'Acceder al panel superadmin (logs, auditoría, estadísticas)')`);

      // El reparto rol→permiso solo se siembra si la tabla está vacía. Hoy
      // nada la escribe en caliente, pero si mañana se edita desde /admin o a
      // mano, reaplicar los INSERT resucitaría permisos revocados a propósito
      // — el mismo accidente que documenta v10_baseline_vehiculos.
      const [yaSembrado] = await query(`SELECT COUNT(*) AS c FROM role_permissions`);
      if (yaSembrado[0].c === 0) {
        // superadmin: todos los permisos
        await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                     SELECT r.id, p.id FROM roles r, permissions p
                     WHERE r.nombre = 'superadmin'`);

        // administrador y gestor: todos menos access_admin
        await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                     SELECT r.id, p.id FROM roles r, permissions p
                     WHERE r.nombre IN ('administrador','gestor')
                       AND p.nombre IN ('manage_vehicles','manage_users','manage_trabajos',
                                        'view_all_trabajos','manage_incidencias')`);
      }
    },
  },

  {
    name: 'v5_trabajos_activado_por',
    description: 'Columna activado_por en trabajos',
    async run() {
      // El .sql original usaba ADD COLUMN IF NOT EXISTS, que es sintaxis de
      // MariaDB y en MySQL 8 revienta. Por eso aquí va con ensureColumn.
      await ensureColumn('trabajos', 'activado_por',
        `ALTER TABLE trabajos
           ADD COLUMN activado_por INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Usuario que activó manualmente el trabajo',
           ADD CONSTRAINT fk_trabajos_activado_por
             FOREIGN KEY (activado_por) REFERENCES users(id) ON DELETE SET NULL`);
    },
  },

  {
    name: 'v6_asignaciones_libres',
    description: 'Tabla asignaciones_libres + vínculo desde vehicle_images',
    async run() {
      await query(`CREATE TABLE IF NOT EXISTS asignaciones_libres (
        id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
        vehicle_id     INT UNSIGNED NOT NULL,
        user_id        INT UNSIGNED NOT NULL COMMENT 'Usuario responsable',
        created_by     INT UNSIGNED NOT NULL COMMENT 'Admin que creó la asignación',
        fecha_inicio   DATETIME     NOT NULL,
        fecha_fin      DATETIME     NOT NULL,
        estado         ENUM('programada','activa','finalizada','cancelada') NOT NULL DEFAULT 'programada',
        km_inicio      INT UNSIGNED NULL DEFAULT NULL,
        km_fin         INT UNSIGNED NULL DEFAULT NULL,
        motivo_fin     TEXT         NULL DEFAULT NULL,
        finalizado_por INT UNSIGNED NULL DEFAULT NULL,
        finalizado_at  DATETIME     NULL DEFAULT NULL,
        notas          TEXT         NULL DEFAULT NULL,
        created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        deleted_at     TIMESTAMP    NULL DEFAULT NULL,
        PRIMARY KEY (id),
        INDEX idx_al_vehicle (vehicle_id),
        INDEX idx_al_user    (user_id),
        INDEX idx_al_estado  (estado),
        INDEX idx_al_fechas  (fecha_inicio, fecha_fin),
        INDEX idx_al_deleted (deleted_at),
        CONSTRAINT fk_al_vehicle        FOREIGN KEY (vehicle_id)     REFERENCES vehicles(id) ON DELETE RESTRICT,
        CONSTRAINT fk_al_user           FOREIGN KEY (user_id)        REFERENCES users(id)    ON DELETE RESTRICT,
        CONSTRAINT fk_al_created_by     FOREIGN KEY (created_by)     REFERENCES users(id)    ON DELETE RESTRICT,
        CONSTRAINT fk_al_finalizado_por FOREIGN KEY (finalizado_por) REFERENCES users(id)    ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await ensureColumn('vehicle_images', 'asignacion_id',
        `ALTER TABLE vehicle_images
           ADD COLUMN asignacion_id INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'FK a asignaciones_libres; NULL si es evidencia de un trabajo',
           ADD INDEX idx_vi_asignacion (asignacion_id),
           ADD CONSTRAINT fk_vi_asignacion
             FOREIGN KEY (asignacion_id) REFERENCES asignaciones_libres(id) ON DELETE SET NULL`);
    },
  },

  {
    name: 'v7_tarjeta_transporte',
    description: 'Fecha de caducidad de la tarjeta de transporte',
    async run() {
      await ensureColumn('vehicles', 'fecha_tarjeta_transporte',
        `ALTER TABLE vehicles
           ADD COLUMN fecha_tarjeta_transporte DATE NULL DEFAULT NULL
             COMMENT 'Caducidad de la tarjeta de transporte (vigencia 2 años)'
             AFTER fecha_its`);
      await ensureIndex('vehicles', 'idx_veh_tarjeta_transporte',
        `ALTER TABLE vehicles ADD INDEX idx_veh_tarjeta_transporte (fecha_tarjeta_transporte)`);
    },
  },

  {
    name: 'v8_fotos_inicio_fin',
    description: 'Momento inicio/fin en vehicle_images + nuevos tipos de imagen',
    async run() {
      const [enumRows] = await query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'vehicle_images'
           AND COLUMN_NAME = 'tipo_imagen' AND COLUMN_TYPE LIKE '%nivel_aceite%'`
      );
      if (enumRows[0].c === 0) {
        await query(`ALTER TABLE vehicle_images MODIFY COLUMN tipo_imagen
          ENUM('frontal','lateral_izquierdo','lateral_derecho','trasera',
               'niveles_liquidos','nivel_aceite','nivel_liquidos_general',
               'cuentakilometros','danos') NOT NULL`);
      }

      await ensureColumn('vehicle_images', 'momento',
        `ALTER TABLE vehicle_images
           ADD COLUMN momento ENUM('inicio','fin','general') NOT NULL DEFAULT 'general'
             COMMENT 'inicio = foto al asignarse el vehículo; fin = al finalizar; general = otra'
             AFTER tipo_imagen`);

      await ensureIndex('vehicle_images', 'idx_vi_momento',
        `ALTER TABLE vehicle_images ADD INDEX idx_vi_momento (momento)`);
    },
  },

  {
    name: 'v9_app_features',
    description: 'Tabla app_features + flags de menú por defecto',
    async run() {
      await query(`CREATE TABLE IF NOT EXISTS app_features (
        id            INT AUTO_INCREMENT PRIMARY KEY,
        feature_key   VARCHAR(60) NOT NULL UNIQUE,
        label         VARCHAR(100) NOT NULL,
        description   VARCHAR(255) DEFAULT NULL,
        category      VARCHAR(40) NOT NULL DEFAULT 'menu',
        enabled       TINYINT(1) NOT NULL DEFAULT 0,
        display_order INT NOT NULL DEFAULT 0,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await query(`INSERT IGNORE INTO app_features (feature_key, label, description, category, enabled, display_order) VALUES
        ('menu_dashboard',        'Dashboard',         'Panel principal con resumen',                     'menu', 0, 10),
        ('menu_mis_trabajos',     'Mis Trabajos',      'Lista de trabajos asignados al usuario',          'menu', 0, 20),
        ('menu_trabajos',         'Trabajos',          'Lista general de todos los trabajos',             'menu', 0, 30),
        ('menu_mis_asignaciones', 'Mis Asignaciones',  'Asignaciones libres del usuario',                 'menu', 1, 40),
        ('menu_asignaciones',     'Asignaciones',      'Gestión de asignaciones libres (admin/gestor)',   'menu', 1, 50),
        ('menu_vehiculos',        'Vehículos',         'Gestión de vehículos/ambulancias (admin/gestor)', 'menu', 1, 60),
        ('menu_usuarios',         'Usuarios',          'Gestión de usuarios del sistema (admin/gestor)',  'menu', 1, 70),
        ('menu_alertas',          'Alertas',           'Alertas de caducidad ITV/ITS/Tarjeta (admin)',    'menu', 1, 80)`);
    },
  },

  {
    name: 'v10_baseline_vehiculos',
    description: 'Línea base "solo vehículos": oculta trabajos, activa asignaciones',
    // Solo una vez: el INSERT IGNORE de v9 no actualiza filas ya creadas, pero
    // reaplicarlo pisaría los toggles posteriores del panel de superadmin.
    async run() {
      await query(`UPDATE app_features SET enabled = 0
                   WHERE feature_key IN ('menu_dashboard','menu_mis_trabajos','menu_trabajos')`);
      await query(`UPDATE app_features SET enabled = 1
                   WHERE feature_key IN ('menu_mis_asignaciones','menu_asignaciones','menu_vehiculos','menu_usuarios','menu_alertas')`);
    },
  },

  {
    name: 'v11_incidencias_asignacion',
    description: 'Incidencias vinculadas a asignación + técnico responsable',
    async run() {
      await ensureColumn('vehicle_incidencias', 'asignacion_id',
        `ALTER TABLE vehicle_incidencias
           ADD COLUMN asignacion_id INT UNSIGNED NULL DEFAULT NULL AFTER trabajo_id,
           ADD INDEX idx_vinc_asignacion (asignacion_id),
           ADD CONSTRAINT fk_vinc_asignacion FOREIGN KEY (asignacion_id)
             REFERENCES asignaciones_libres(id) ON DELETE SET NULL`);
      await ensureColumn('vehicle_incidencias', 'responsable_user_id',
        `ALTER TABLE vehicle_incidencias
           ADD COLUMN responsable_user_id INT UNSIGNED NULL DEFAULT NULL AFTER reported_by,
           ADD INDEX idx_vinc_responsable (responsable_user_id),
           ADD CONSTRAINT fk_vinc_responsable FOREIGN KEY (responsable_user_id)
             REFERENCES users(id) ON DELETE SET NULL`);
    },
  },

  {
    name: 'v12_inicio_real_at',
    description: 'Hora real de "Inicio de servicio" en asignaciones_libres',
    async run() {
      await ensureColumn('asignaciones_libres', 'inicio_real_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN inicio_real_at DATETIME NULL DEFAULT NULL
             COMMENT 'Instante real en que se pulsó Inicio de servicio (activación)'
             AFTER estado`);
    },
  },

  {
    name: 'v13_incidencia_comentarios',
    description: 'Comentarios firmados sobre una incidencia ya registrada',
    async run() {
      await query(`CREATE TABLE IF NOT EXISTS incidencia_comentarios (
        id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
        incidencia_id INT UNSIGNED NOT NULL,
        user_id       INT UNSIGNED DEFAULT NULL,
        comentario    TEXT NOT NULL,
        created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_inccom_incidencia (incidencia_id, created_at),
        CONSTRAINT fk_inccom_incidencia FOREIGN KEY (incidencia_id)
          REFERENCES vehicle_incidencias(id) ON DELETE CASCADE,
        CONSTRAINT fk_inccom_user FOREIGN KEY (user_id)
          REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v14_normalizar_alias_matricula',
    description: 'Deshace el cruce alias/matricula en los vehiculos ya dados de alta',
    async run() {
      await descruzarFlota();
    },
  },

  {
    name: 'v15_descruzar_vehiculos_restantes',
    description: 'Remata el descruce en las bases donde v14 corrio con el criterio viejo',
    async run() {
      // v14 tomo como candidatas TODAS las filas, tambien las borradas. En
      // produccion eso dejo un vehiculo vivo sin corregir: su matricula
      // objetivo chocaba con la de una fila borrada que apunta a la misma
      // matricula. El borrado logico ya libera la matricula con el sufijo
      // __del_<id>, asi que las filas borradas no deben competir por ella.
      // Sobre una base donde v14 ya hizo bien el trabajo, esto es un no-op.
      await descruzarFlota();
    },
  },

  {
    name: 'v16_horas_a_utc',
    description: 'Pasa a UTC las horas que MySQL escribió en hora española',
    async run() {
      // El servidor MySQL corría en Europe/Madrid mientras el resto del
      // sistema daba por hecho que hablaba UTC, así que todo lo que puso
      // NOW()/CURRENT_TIMESTAMP en una columna DATETIME quedó una o dos horas
      // por delante. Se notaba sobre todo en la hora de inicio y de fin de las
      // asignaciones. A partir de ahora el instante lo calcula Node
      // (utils/fecha.utils.js) y las sesiones del pool van fijadas a UTC.
      let total = 0;
      for (const [tabla, columnas] of COLUMNAS_EN_HORA_LOCAL) {
        total += await reescribirHorasLocalesComoUtc(tabla, columnas);
      }
      logger.info(`v16: ${total} fila(s) reinterpretadas de hora española a UTC`);
    },
  },

  {
    name: 'v17_push_subscriptions',
    description: 'Suscripciones Web Push por dispositivo para avisar a los administradores',
    async run() {
      // Una fila por NAVEGADOR, no por usuario: el mismo administrador puede
      // llevar el móvil y el ordenador de la oficina, y cada uno tiene su
      // propio endpoint. `endpoint` es único porque es lo que identifica al
      // dispositivo de cara al servicio de push; si alguien vuelve a pulsar
      // «Activar avisos» el navegador devuelve el mismo endpoint y la fila se
      // actualiza en vez de duplicarse.
      //
      // Las claves p256dh/auth son las del propio navegador, no secretos del
      // servidor: sin el endpoint no sirven para nada. Se guardan tal cual las
      // entrega `PushSubscription.toJSON()`.
      await query(`CREATE TABLE IF NOT EXISTS push_subscriptions (
        id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id    INT UNSIGNED NOT NULL,
        endpoint   VARCHAR(512) NOT NULL,
        p256dh     VARCHAR(255) NOT NULL,
        auth       VARCHAR(255) NOT NULL,
        user_agent VARCHAR(255) DEFAULT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        last_ok_at DATETIME DEFAULT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_push_endpoint (endpoint),
        KEY idx_push_user (user_id),
        CONSTRAINT fk_push_user FOREIGN KEY (user_id)
          REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v18_aviso_fotos_inicio_pendientes',
    description: 'Marca de «ya se avisó de que faltaban las fotos de inicio», para no repetir el aviso',
    async run() {
      // La columna ES el candado del aviso, no un dato de negocio: el cron
      // pasa cada minuto y sin una marca persistente volvería a hacer sonar
      // los teléfonos en cada vuelta mientras las fotos siguieran sin subir.
      // Va en la fila de la asignación (y no en una tabla aparte) porque es
      // exactamente un dato por asignación y se reclama en el mismo UPDATE
      // que decide si toca avisar.
      await ensureColumn('asignaciones_libres', 'aviso_fotos_pendientes_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN aviso_fotos_pendientes_at DATETIME NULL DEFAULT NULL
             COMMENT 'Instante en que se avisó a los admins de que faltaban fotos de inicio'
             AFTER inicio_real_at`);
    },
  },

  {
    name: 'v19_aviso_sin_iniciar',
    description: 'El candado del aviso pasa a ser «nadie ha iniciado la asignación», no «faltan fotos»',
    async run() {
      // v18 nació con el criterio equivocado: avisaba de un servicio ya
      // iniciado al que le faltaban fotos. Lo que hace falta vigilar es lo
      // anterior — la asignación a la que NADIE ha entrado pasada la hora.
      // Se renombra en vez de añadir otra columna porque el dato es el mismo
      // (cuándo se avisó de esta asignación) y dejar la vieja al lado sería
      // dejar una mentira en el esquema.
      //
      // v18 ya corrió en local y puede haber corrido en PRE, así que no vale
      // con corregirla en su sitio: el runner no la repetiría y esas bases se
      // quedarían con la columna vieja y el código buscando la nueva.
      const yaRenombrada = await ensureColumn('asignaciones_libres', 'aviso_sin_iniciar_at',
        `ALTER TABLE asignaciones_libres
           RENAME COLUMN aviso_fotos_pendientes_at TO aviso_sin_iniciar_at`);

      if (yaRenombrada) {
        await query(
          `ALTER TABLE asignaciones_libres
             MODIFY COLUMN aviso_sin_iniciar_at DATETIME NULL DEFAULT NULL
               COMMENT 'Instante en que se avisó a los admins de que la asignación seguía sin iniciar'`
        );
      }

      // Las marcas que dejó v18 querían decir otra cosa, y una de ellas
      // TAPARÍA el aviso bueno: una asignación avisada «por fotos» puede
      // seguir sin iniciar, que es justo de lo que hay que avisar ahora. Se
      // borran todas — el aviso viejo no llegó a producción, así que aquí no
      // se pierde nada, y errar por avisar de más es preferible a que el
      // primer aviso con el criterio nuevo no salga nunca.
      await query(`UPDATE asignaciones_libres SET aviso_sin_iniciar_at = NULL
                    WHERE aviso_sin_iniciar_at IS NOT NULL`);
    },
  },

  // ----------------------------------------------------------
  {
    name: 'v20_feature_flota',
    description: 'Flag menu_flota: abre el mapa de flota a los administradores',
    async run() {
      // Este flag NO sirve para esconderle el mapa al superadmin —
      // `isFeatureEnabled` y `requireFeature` le dan paso siempre, igual que
      // `hasPermission`. Lo que hace es ABRIRLO a los administradores: con el
      // flag apagado, el mapa es solo del superadmin; encendido, lo ven
      // también los administradores.
      //
      // Nace APAGADO a propósito. La pantalla enseña dónde está cada vehículo
      // en tiempo casi real y, con él, quién lo conduce: ampliar quién lo ve
      // tiene que ser un acto deliberado de alguien, no el efecto de aplicar
      // una migración.
      await query(`INSERT IGNORE INTO app_features
                     (feature_key, label, description, category, enabled, display_order)
                   VALUES
                     ('menu_flota', 'Mapa de flota',
                      'Posición de las ambulancias en tiempo casi real (Cartrack). Apagado = solo superadmin; encendido = también administradores',
                      'menu', 0, 90)`);
    },
  },

  // ----------------------------------------------------------
  {
    name: 'v21_material_usado',
    description: 'Material consumido durante el servicio, que el responsable anota al cerrar',
    async run() {
      // La columna es NULL-able aunque el dato sea OBLIGATORIO al cerrar, y no
      // es una contradicción: lo obligatorio es el MOMENTO del cierre, no la
      // fila. Una asignación programada o activa todavía no tiene material que
      // declarar, y las que se cerraron antes de esta migración nunca lo
      // pidieron. Un NOT NULL DEFAULT '' convertiría «no se preguntó» y «no se
      // gastó nada» en el mismo valor, que es justo lo que este campo existe
      // para distinguir: por eso el vacío se rechaza en el controlador y ahí
      // se exige escribir «Sin gasto de material».
      await ensureColumn('asignaciones_libres', 'material_usado',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN material_usado TEXT NULL DEFAULT NULL
             COMMENT 'Material consumido en el servicio; obligatorio al finalizar'
             AFTER motivo_fin`);
    },
  },

  // ----------------------------------------------------------
  {
    name: 'v22_rol_tes_conductor',
    description: 'Rol tes_conductor (personal de campo que conduce la ambulancia)',
    async run() {
      // Un rol se podía crear con POST /users/roles (retirado en 2026-12), pero
      // ese camino solo escribía la fila: el código no lo reconoce como personal de
      // campo, y quien lo llevara se quedaría sin poder subir la evidencia de
      // su asignación (403 en ownership.middleware). Este rol SÍ es de campo,
      // así que entra por migración —para que exista con el mismo nombre en
      // los tres entornos— y acompañado de `ROLES` y `tieneRolDeCampo`.
      //
      // Sin permisos, igual que tecnico/enfermero/medico: queda acotado a
      // «Mis Asignaciones». El reparto de v4 no se toca.
      await query(`INSERT IGNORE INTO roles (nombre, descripcion)
                   VALUES ('tes_conductor',
                           'TES Conductor. Ver sus asignaciones y subir la evidencia fotográfica del vehículo.')`);
    },
  },

  // ----------------------------------------------------------
  {
    name: 'v23_asignacion_usuarios',
    description: 'Varios responsables y personal acompañante por asignación',
    async run() {
      // Una asignación pasa de tener UN usuario (asignaciones_libres.user_id)
      // a tener 1..N responsables y 0..N personal. Los responsables activan,
      // evidencian y cierran; el personal solo VE la asignación.
      //
      // El UNIQUE es la regla «la misma persona no sale dos veces»: ni
      // repetida como responsable ni a la vez responsable y personal. Se
      // impone aquí y no solo en el formulario.
      //
      // `asignaciones_libres.user_id` se queda: es el responsable PRINCIPAL
      // (el primero de la lista) y el controlador lo mantiene sincronizado.
      // Hace falta mientras conviven un backend nuevo y un frontend viejo
      // (el frontend se sube a mano, a otro hosting), y porque flota y los
      // avisos lo usan para nombrar a alguien.
      //
      // PROVISIONAL: el `personal` se retira cuando exista Trabajos
      // (trabajo → vehículos → personal). Ver MAPA_CODIGO.md §7.
      await query(`CREATE TABLE IF NOT EXISTS asignacion_usuarios (
        asignacion_id INT UNSIGNED NOT NULL,
        user_id       INT UNSIGNED NOT NULL,
        rol           ENUM('responsable','personal') NOT NULL,
        orden         SMALLINT UNSIGNED NOT NULL DEFAULT 0
                      COMMENT 'Orden dentro de su rol; el responsable 0 es el principal',
        created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (asignacion_id, user_id),
        INDEX idx_au_user (user_id),
        CONSTRAINT fk_au_asignacion FOREIGN KEY (asignacion_id)
          REFERENCES asignaciones_libres(id) ON DELETE CASCADE,
        CONSTRAINT fk_au_user FOREIGN KEY (user_id)
          REFERENCES users(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Relleno: cada asignación existente conserva a su usuario como único
      // responsable. INSERT IGNORE para que un rearranque no duplique nada.
      await query(`INSERT IGNORE INTO asignacion_usuarios (asignacion_id, user_id, rol, orden)
                   SELECT id, user_id, 'responsable', 0 FROM asignaciones_libres`);
    },
  },

  // ----------------------------------------------------------
  {
    name: 'v24_liberar_email_borrados',
    description: 'Libera el email de los usuarios ya borrados, igual que username y dni',
    async run() {
      // deleteUser sufijaba username y dni al hacer soft delete para liberar
      // sus UNIQUE KEYs, pero se dejó fuera el email — que también es UNIQUE
      // (uq_email). Un usuario borrado y dado de alta otra vez con el mismo
      // correo chocaba con su propia fila muerta ("ya existe un usuario con
      // ese email"). Aquí se repara lo que ya está borrado; el borrado futuro
      // ya sufija el email en el propio controlador.
      const [resultado] = await query(
        `UPDATE users SET email = CONCAT(email, '__del_', id)
         WHERE deleted_at IS NOT NULL AND email IS NOT NULL
           AND email NOT LIKE CONCAT('%__del_', id)`
      );
      logger.info(`v24: ${resultado.affectedRows} usuario(s) borrado(s) con el email liberado`);
    },
  },

  // ----------------------------------------------------------
  {
    name: 'v25_trabajos_multivehiculo',
    description: 'Trabajos: descripción, ubicación, ciclo de vida y varios responsables por vehículo',
    async run() {
      // Datos del trabajo que ve TODO el equipo, no solo quien lleva vehículo.
      await ensureColumn('trabajos', 'descripcion',
        `ALTER TABLE trabajos ADD COLUMN descripcion TEXT NULL DEFAULT NULL AFTER nombre`);
      await ensureColumn('trabajos', 'ubicacion',
        `ALTER TABLE trabajos ADD COLUMN ubicacion VARCHAR(255) NULL DEFAULT NULL
           COMMENT 'Texto libre: nombre del sitio o dirección' AFTER descripcion`);

      // Ciclo de vida POR VEHÍCULO. Antes el trabajo entero se cerraba de
      // golpe: con dos vehículos y dos responsables, el primero en cerrar el
      // suyo daba por finalizado el trabajo aunque el otro no tuviera ni una
      // foto. Ahora cada responsable activa y cierra su vehículo, y
      // `trabajos.estado` se recalcula a partir de estas filas
      // (sincronizarEstadoTrabajo en trabajos.controller).
      await ensureColumn('trabajo_vehiculos', 'estado',
        `ALTER TABLE trabajo_vehiculos
           ADD COLUMN estado ENUM('programado','activo','finalizado','finalizado_anticipado')
               NOT NULL DEFAULT 'programado'`);
      await ensureColumn('trabajo_vehiculos', 'inicio_real_at',
        `ALTER TABLE trabajo_vehiculos ADD COLUMN inicio_real_at DATETIME NULL DEFAULT NULL`);
      await ensureColumn('trabajo_vehiculos', 'finalizado_at',
        `ALTER TABLE trabajo_vehiculos ADD COLUMN finalizado_at DATETIME NULL DEFAULT NULL`);
      await ensureColumn('trabajo_vehiculos', 'motivo_finalizacion_anticipada',
        `ALTER TABLE trabajo_vehiculos ADD COLUMN motivo_finalizacion_anticipada TEXT NULL DEFAULT NULL`);

      // Las filas que ya existieran heredan el estado de su trabajo: si no,
      // un trabajo ya cerrado aparecería con todos sus vehículos «programados».
      await query(`UPDATE trabajo_vehiculos tv JOIN trabajos t ON t.id = tv.trabajo_id
                      SET tv.estado = t.estado
                    WHERE tv.estado = 'programado' AND t.estado <> 'programado'`);

      // Uno o varios responsables por vehículo del trabajo. Mismo patrón que
      // asignacion_usuarios (v23), pero la clave es la fila trabajo↔vehículo:
      // el responsable lo es de UN vehículo dentro del trabajo.
      // `trabajo_vehiculos.responsable_user_id` se conserva como el principal
      // (orden 0): lo leen la vista v_trabajos_activos y el historial.
      await query(`CREATE TABLE IF NOT EXISTS trabajo_vehiculo_responsables (
        trabajo_vehiculo_id INT UNSIGNED NOT NULL,
        user_id             INT UNSIGNED NOT NULL,
        orden               SMALLINT UNSIGNED NOT NULL DEFAULT 0
                            COMMENT 'El 0 es el principal (trabajo_vehiculos.responsable_user_id)',
        created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (trabajo_vehiculo_id, user_id),
        INDEX idx_tvr_user (user_id),
        CONSTRAINT fk_tvr_trabajo_vehiculo FOREIGN KEY (trabajo_vehiculo_id)
          REFERENCES trabajo_vehiculos(id) ON DELETE CASCADE,
        CONSTRAINT fk_tvr_user FOREIGN KEY (user_id)
          REFERENCES users(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`INSERT IGNORE INTO trabajo_vehiculo_responsables (trabajo_vehiculo_id, user_id, orden)
                   SELECT id, responsable_user_id, 0 FROM trabajo_vehiculos
                    WHERE responsable_user_id IS NOT NULL`);
    },
  },

  {
    name: 'v26_llegada_servicio_at',
    description: 'Hora real de llegada al punto del servicio en asignaciones_libres',
    async run() {
      // NULL-able: las asignaciones cerradas antes de esta migración nunca
      // tuvieron el botón, y NULL es justo «no consta», no «no llegó».
      await ensureColumn('asignaciones_libres', 'llegada_servicio_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN llegada_servicio_at DATETIME NULL DEFAULT NULL
             COMMENT 'Instante real en que se pulsó Llegada al servicio (UTC)'
             AFTER inicio_real_at`);
    },
  },

  {
    name: 'v27_asignaciones_purgadas',
    description: 'Contador de asignaciones ya borradas por retención, para que el total del vehículo no baje',
    async run() {
      // La retención (services/retencion.service.js) borra las asignaciones
      // cerradas hace meses; la ficha suma este contador a las vivas para que
      // «ha tenido 100 asignaciones» siga siendo verdad después de purgar.
      await ensureColumn('vehicles', 'asignaciones_purgadas',
        `ALTER TABLE vehicles
           ADD COLUMN asignaciones_purgadas INT UNSIGNED NOT NULL DEFAULT 0
             COMMENT 'Asignaciones borradas por retención (suman al total de la ficha)'`);
    },
  },

  {
    name: 'v28_informe_mensual',
    description: 'Informe mensual archivado antes de que la retención purgue sus asignaciones + flag menu_informes',
    async run() {
      // El informe de un mes se calcula en vivo a partir de las asignaciones.
      // Cuando la retención empieza a borrar las de un mes, ese cálculo deja de
      // ser verdad; por eso, justo antes, `retencion.service` guarda aquí el
      // informe completo del mes (services/informes.service.js). Una fila por
      // mes, y una vez escrita no se recalcula: los datos de los que salió ya
      // no están enteros.
      //
      // `datos` es el mismo JSON que devuelve el cálculo en vivo; `version`
      // dice con qué forma se escribió, para que un cambio futuro del informe
      // sepa leer los meses archivados con la forma vieja.
      await query(`CREATE TABLE IF NOT EXISTS informe_mensual (
        mes          CHAR(7)           NOT NULL COMMENT 'YYYY-MM, mes del calendario español',
        version      SMALLINT UNSIGNED NOT NULL,
        datos        JSON              NOT NULL,
        generado_at  DATETIME          NOT NULL COMMENT 'UTC',
        PRIMARY KEY (mes)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // La pantalla es para administración (rol, comprobado en el backend);
      // el flag solo la pone en el menú, y nace encendido porque se pidió.
      await query(`INSERT IGNORE INTO app_features
                     (feature_key, label, description, category, enabled, display_order)
                   VALUES
                     ('menu_informes', 'Informes',
                      'Informe mensual de puntualidad, incidencias, flota y técnicos (solo administradores)',
                      'menu', 1, 95)`);
    },
  },

  {
    name: 'v29_fin_servicio_at',
    description: 'Hora real de fin del servicio en el punto (antes de volver a base) en asignaciones_libres',
    async run() {
      // La pareja de llegada_servicio_at (v26): entre las dos va el tiempo en
      // el sitio. NULL = «no consta», igual que la llegada.
      await ensureColumn('asignaciones_libres', 'fin_servicio_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN fin_servicio_at DATETIME NULL DEFAULT NULL
             COMMENT 'Instante real en que se pulsó Fin del servicio (UTC)'
             AFTER llegada_servicio_at`);
    },
  },
  {
    name: 'v30_errores_cliente',
    description: 'error_logs recoge también los errores de la app (red, timeout, JS): origen, user_agent, ocurrido_at',
    async run() {
      // Hasta aquí error_logs solo recibía los 5xx que pasan por errorHandler,
      // y en producción llevaba meses vacía: lo que ven los técnicos (subidas
      // que agotan el timeout, un 502 durante un deploy, un fallo de JS) no
      // llega nunca a Express. Esos los manda ahora la propia app.
      await ensureColumn('error_logs', 'origen',
        `ALTER TABLE error_logs
           ADD COLUMN origen ENUM('servidor','cliente') NOT NULL DEFAULT 'servidor'
             COMMENT 'servidor = 5xx de Express; cliente = lo que reporta la app'
             AFTER id`);
      await ensureColumn('error_logs', 'user_agent',
        `ALTER TABLE error_logs
           ADD COLUMN user_agent VARCHAR(500) NULL DEFAULT NULL AFTER ip_address`);
      // El error de un móvil sin cobertura se manda cuando vuelve la red, a
      // veces horas después: created_at es la llegada, esto lo que dijo el
      // reloj del móvil (acotado en el controlador, no es de fiar).
      await ensureColumn('error_logs', 'ocurrido_at',
        `ALTER TABLE error_logs
           ADD COLUMN ocurrido_at DATETIME NULL DEFAULT NULL
             COMMENT 'Instante del error según el dispositivo (UTC); NULL en los del servidor'
             AFTER user_agent`);
      await ensureIndex('error_logs', 'idx_origen',
        `ALTER TABLE error_logs ADD INDEX idx_origen (origen)`);
    },
  },
  {
    name: 'v31_impersonaciones',
    description: 'Sesiones de impersonación del superadmin, para poder revocarlas al terminar',
    async run() {
      // El token de «Ver como» es un JWT sin refresh: hasta aquí, pulsar
      // «Volver a mi sesión» solo lo apuntaba en la auditoría y el token
      // seguía valiendo hasta caducar. auth.middleware exige ahora que su
      // jti esté aquí y sin fin_at; /auth/impersonacion/fin lo cierra.
      // Las fechas las pone Node (UTC), nunca NOW().
      await query(`CREATE TABLE IF NOT EXISTS impersonaciones (
        jti            CHAR(36)     NOT NULL,
        superadmin_id  INT UNSIGNED NOT NULL,
        user_id        INT UNSIGNED NOT NULL,
        inicio_at      DATETIME     NOT NULL COMMENT 'UTC',
        expira_at      DATETIME     NOT NULL COMMENT 'UTC',
        fin_at         DATETIME     NULL DEFAULT NULL COMMENT 'UTC; NULL = sigue abierta',
        PRIMARY KEY (jti),
        INDEX idx_imp_superadmin (superadmin_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v32_facturas',
    description: 'Facturas de proveedores (PDF dentro de la BD) + flag menu_facturas',
    async run() {
      // El PDF va en la BD y no en uploads/ a propósito: /uploads se sirve
      // estático y sin sesión (son las fotos), y una factura no puede quedar
      // a una URL de cualquiera. Además así entra sola en el dump diario
      // cifrado, sin tocar el backup. Son pocas y pequeñas (una al mes de
      // Google Ads, ~100 KB); el tope de subida es 10 MB y MEDIUMBLOB da 16.
      //
      // UNIQUE (proveedor, numero): la misma factura no entra dos veces, ni a
      // mano ni cuando llegue sola por correo (origen 'correo').
      await query(`CREATE TABLE IF NOT EXISTS facturas (
        id             INT UNSIGNED  NOT NULL AUTO_INCREMENT,
        proveedor      VARCHAR(100)  NOT NULL,
        numero         VARCHAR(64)   NOT NULL,
        fecha_emision  DATE          NOT NULL,
        importe        DECIMAL(10,2) NULL DEFAULT NULL COMMENT 'Total con IVA, en euros',
        notas          VARCHAR(255)  NULL DEFAULT NULL,
        nombre_fichero VARCHAR(255)  NOT NULL COMMENT 'Nombre original del PDF',
        tamano         INT UNSIGNED  NOT NULL COMMENT 'Bytes',
        contenido      MEDIUMBLOB    NOT NULL,
        origen         ENUM('manual','correo') NOT NULL DEFAULT 'manual',
        subido_por     INT UNSIGNED  NULL DEFAULT NULL,
        created_at     DATETIME      NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_factura_proveedor_numero (proveedor, numero),
        INDEX idx_factura_fecha (fecha_emision),
        CONSTRAINT fk_factura_subido_por FOREIGN KEY (subido_por) REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Como menu_informes: el acceso lo decide el rol en el backend; el flag
      // solo pone la pantalla en el menú, y nace encendido porque se pidió.
      await query(`INSERT IGNORE INTO app_features
                     (feature_key, label, description, category, enabled, display_order)
                   VALUES
                     ('menu_facturas', 'Facturas',
                      'Facturas de proveedores (Google Ads…) para descargar (solo administradores)',
                      'menu', 1, 96)`);
    },
  },

  {
    name: 'v33_trabajo_padre',
    description: 'El trabajo es el padre: asignaciones con trabajo_id, coordinador y cierre del trabajo',
    async run() {
      // Decisión del 2026-09-27 (MAPA_CODIGO.md §6.2): una asignación es una
      // ambulancia DENTRO de un trabajo. NULL-able porque las asignaciones que
      // ya existen se quedan en el modelo antiguo hasta cerrarse, y porque el
      // frontend se sube a mano: el viejo sigue creando asignaciones sin
      // trabajo hasta que se publique el nuevo. Sin CASCADE: un trabajo con
      // asignaciones no se borra (y además el borrado de trabajos es lógico).
      await ensureColumn('asignaciones_libres', 'trabajo_id',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN trabajo_id INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Trabajo al que pertenece; NULL = asignación del modelo antiguo'
             AFTER id,
           ADD INDEX idx_al_trabajo (trabajo_id),
           ADD CONSTRAINT fk_al_trabajo FOREIGN KEY (trabajo_id)
             REFERENCES trabajos(id) ON DELETE RESTRICT`);

      // Quien cierra el trabajo. NULL-able: los trabajos de antes no tienen,
      // y esos los sigue cerrando gestión.
      await ensureColumn('trabajos', 'coordinador_user_id',
        `ALTER TABLE trabajos
           ADD COLUMN coordinador_user_id INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Quien cierra el trabajo; ve el detalle de todas sus ambulancias'
             AFTER ubicacion,
           ADD INDEX idx_trab_coordinador (coordinador_user_id),
           ADD CONSTRAINT fk_trab_coordinador FOREIGN KEY (coordinador_user_id)
             REFERENCES users(id) ON DELETE RESTRICT`);
      await ensureColumn('trabajos', 'cerrado_at',
        `ALTER TABLE trabajos
           ADD COLUMN cerrado_at DATETIME NULL DEFAULT NULL
             COMMENT 'Instante en que el coordinador cerró el trabajo (UTC)'`);
      await ensureColumn('trabajos', 'cerrado_por',
        `ALTER TABLE trabajos
           ADD COLUMN cerrado_por INT UNSIGNED NULL DEFAULT NULL,
           ADD CONSTRAINT fk_trab_cerrado_por FOREIGN KEY (cerrado_por)
             REFERENCES users(id) ON DELETE SET NULL`);

      // `pendiente_cierre`: todas sus ambulancias han finalizado y falta que
      // el coordinador cierre el trabajo. Se mira el COLUMN_TYPE, como v8,
      // porque ensureColumn no sirve para un cambio de ENUM.
      const [enumRows] = await query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trabajos'
           AND COLUMN_NAME = 'estado' AND COLUMN_TYPE LIKE '%pendiente_cierre%'`
      );
      if (enumRows[0].c === 0) {
        await query(`ALTER TABLE trabajos MODIFY COLUMN estado
          ENUM('programado','activo','pendiente_cierre','finalizado','finalizado_anticipado')
          NOT NULL DEFAULT 'programado'`);
      }
    },
  },

  {
    name: 'v34_trabajo_ubicacion_url',
    description: 'Trabajos: enlace de Google Maps opcional junto a la ubicación en texto',
    async run() {
      // El texto libre de `ubicacion` sigue siendo lo que se lee; el enlace es
      // el punto exacto que quien crea el trabajo pega desde «Compartir» de
      // Google Maps. Solo se aceptan enlaces de Google Maps (validarEnlaceMaps).
      await ensureColumn('trabajos', 'ubicacion_url',
        `ALTER TABLE trabajos ADD COLUMN ubicacion_url VARCHAR(500) NULL DEFAULT NULL
           COMMENT 'Enlace de Google Maps al sitio del trabajo' AFTER ubicacion`);
    },
  },

  {
    name: 'v35_trabajo_coordinadores',
    description: 'Varios coordinadores por trabajo, todos con las mismas funciones',
    async run() {
      // Un trabajo pasa de tener UN coordinador (trabajos.coordinador_user_id)
      // a tener 1..N, como los responsables de una asignación (v23). Todos
      // pueden lo mismo: ver todas las ambulancias y cerrar el trabajo.
      //
      // `trabajos.coordinador_user_id` se queda: es el coordinador PRINCIPAL
      // (el `orden` 0) y el controlador lo mantiene sincronizado. Hace falta
      // porque «tiene coordinador» es lo que separa el modelo nuevo del v25
      // (`esV25`, `motivoNoManual`, el cron de server.js) y porque una PWA sin
      // actualizar sigue mandando y leyendo el coordinador suelto.
      await query(`CREATE TABLE IF NOT EXISTS trabajo_coordinadores (
        trabajo_id INT UNSIGNED NOT NULL,
        user_id    INT UNSIGNED NOT NULL,
        orden      SMALLINT UNSIGNED NOT NULL DEFAULT 0
                   COMMENT 'El 0 es el principal (trabajos.coordinador_user_id)',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (trabajo_id, user_id),
        INDEX idx_tc_user (user_id),
        CONSTRAINT fk_tc_trabajo FOREIGN KEY (trabajo_id)
          REFERENCES trabajos(id) ON DELETE CASCADE,
        CONSTRAINT fk_tc_user FOREIGN KEY (user_id)
          REFERENCES users(id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Relleno: cada trabajo con coordinador lo conserva como único (y
      // principal). INSERT IGNORE para que un rearranque no duplique nada.
      await query(`INSERT IGNORE INTO trabajo_coordinadores (trabajo_id, user_id, orden)
                   SELECT id, coordinador_user_id, 0 FROM trabajos
                    WHERE coordinador_user_id IS NOT NULL`);
    },
  },

  {
    name: 'v36_facturas_mantenimiento',
    description: 'Facturas de mantenimiento: la factura puede ser de un vehículo y de una de sus revisiones',
    async run() {
      // Misma tabla que las de proveedores (v32): el PDF sigue dentro de la
      // BD, el UNIQUE (proveedor, numero) vale igual y la pantalla de
      // Facturas las separa por `vehicle_id` en «Mantenimiento vehículos».
      // RESTRICT en el vehículo: el borrado de vehículos es lógico, y una
      // factura no puede quedarse sin el suyo ni pasar a ser «de proveedor».
      await ensureColumn('facturas', 'vehicle_id',
        `ALTER TABLE facturas
           ADD COLUMN vehicle_id INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Factura de mantenimiento de este vehículo; NULL = de proveedor'
             AFTER notas,
           ADD INDEX idx_factura_vehicle (vehicle_id),
           ADD CONSTRAINT fk_factura_vehicle FOREIGN KEY (vehicle_id)
             REFERENCES vehicles(id) ON DELETE RESTRICT`);
      // SET NULL en la revisión: borrar una revisión mal anotada no se lleva
      // la factura, que sigue en el vehículo.
      await ensureColumn('facturas', 'revision_id',
        `ALTER TABLE facturas
           ADD COLUMN revision_id INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Revisión del vehículo que factura (opcional)'
             AFTER vehicle_id,
           ADD INDEX idx_factura_revision (revision_id),
           ADD CONSTRAINT fk_factura_revision FOREIGN KEY (revision_id)
             REFERENCES vehicle_revisiones(id) ON DELETE SET NULL`);
    },
  },

  {
    name: 'v37_mantenimiento_km',
    description: 'Mantenimiento cada 15.000 km: referencia en el vehículo y km en las revisiones',
    async run() {
      // A cuántos km le toca el siguiente mantenimiento. NULL = sin referencia
      // (vehículo sin km anotados). Ver utils/mantenimiento.utils.js.
      await ensureColumn('vehicles', 'km_proximo_mantenimiento',
        `ALTER TABLE vehicles
           ADD COLUMN km_proximo_mantenimiento INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Km a los que toca el siguiente mantenimiento'
             AFTER kilometros_actuales`);
      // Km del vehículo en la revisión y a cuántos km se citó la siguiente
      // (solo los usa el tipo mantenimiento; en el resto quedan NULL).
      await ensureColumn('vehicle_revisiones', 'km',
        `ALTER TABLE vehicle_revisiones
           ADD COLUMN km INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Km del vehículo al hacer la revisión'
             AFTER fecha_proxima`);
      await ensureColumn('vehicle_revisiones', 'km_proximo',
        `ALTER TABLE vehicle_revisiones
           ADD COLUMN km_proximo INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Km a los que se citó el siguiente mantenimiento'
             AFTER km`);
      // Los que ya tienen km: el siguiente múltiplo de 15.000 por encima
      // (32.000 → 45.000). Sin km, o a 0, se quedan sin referencia hasta la
      // primera lectura. Mismo cálculo que SQL_FIJAR_PROXIMO_MANTENIMIENTO.
      await query(
        `UPDATE vehicles
            SET ${SQL_FIJAR_PROXIMO_MANTENIMIENTO}
          WHERE km_proximo_mantenimiento IS NULL AND kilometros_actuales > 0`);
    },
  },

  {
    name: 'v38_aviso_mantenimiento_km',
    description: 'Candado del push de mantenimiento a 500 km',
    async run() {
      // Guarda la referencia (`km_proximo_mantenimiento`) de la que ya se
      // avisó por push, no un instante: cuando un mantenimiento nuevo mueve la
      // referencia, la marca deja de coincidir y el aviso vuelve a quedar
      // armado sin que nadie tenga que limpiarla. Ver vigilancia.service.js.
      await ensureColumn('vehicles', 'aviso_mantenimiento_km',
        `ALTER TABLE vehicles
           ADD COLUMN aviso_mantenimiento_km INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Referencia de mantenimiento ya avisada por push'
             AFTER km_proximo_mantenimiento`);
    },
  },

  {
    name: 'v39_jornadas',
    description: 'Jornadas por día: horario del trabajo y lo que ficha cada ambulancia',
    async run() {
      // Un trabajo de varios días tiene un horario por día (uno o varios
      // tramos). Es la plantilla: sus ambulancias lo heredan y cada una
      // ficha SUS jornadas en asignacion_jornadas. Fechas en UTC, como todo
      // (utils/fecha.utils.js). Ver services/jornadas.service.js.
      await query(`CREATE TABLE IF NOT EXISTS trabajo_jornadas (
        id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
        trabajo_id INT UNSIGNED NOT NULL,
        inicio     DATETIME NOT NULL COMMENT 'Inicio previsto del tramo (UTC)',
        fin        DATETIME NOT NULL COMMENT 'Fin previsto del tramo (UTC)',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_tj_trabajo (trabajo_id, inicio),
        CONSTRAINT fk_tj_trabajo FOREIGN KEY (trabajo_id)
          REFERENCES trabajos(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Lo que ficha el responsable de cada ambulancia. CASCADE: la
      // retención borra la asignación y se lleva sus jornadas.
      await query(`CREATE TABLE IF NOT EXISTS asignacion_jornadas (
        id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
        asignacion_id  INT UNSIGNED NOT NULL,
        inicio         DATETIME NOT NULL COMMENT 'Inicio previsto (UTC)',
        fin            DATETIME NOT NULL COMMENT 'Fin previsto (UTC)',
        inicio_real_at DATETIME NULL DEFAULT NULL COMMENT 'Botón «Inicio de jornada»',
        inicio_por     INT UNSIGNED NULL DEFAULT NULL,
        fin_real_at    DATETIME NULL DEFAULT NULL COMMENT 'Botón «Fin de jornada» o cierre automático',
        fin_por        INT UNSIGNED NULL DEFAULT NULL,
        motivo_fin     TEXT NULL,
        cierre_auto    TINYINT(1) NOT NULL DEFAULT 0
                       COMMENT '1 = se cerró sola a su hora prevista al iniciar la siguiente',
        aviso_sin_iniciar_at DATETIME NULL DEFAULT NULL
                       COMMENT 'Candado del push de jornada sin iniciar',
        created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_aj_asignacion (asignacion_id, inicio),
        INDEX idx_aj_vigilancia (inicio_real_at, inicio),
        CONSTRAINT fk_aj_asignacion FOREIGN KEY (asignacion_id)
          REFERENCES asignaciones_libres(id) ON DELETE CASCADE,
        CONSTRAINT fk_aj_inicio_por FOREIGN KEY (inicio_por)
          REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_aj_fin_por FOREIGN KEY (fin_por)
          REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // 0 = sus jornadas siguen al horario del trabajo; 1 = horario propio,
      // cambiar el del trabajo no lo toca.
      await ensureColumn('asignaciones_libres', 'horario_propio',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN horario_propio TINYINT(1) NOT NULL DEFAULT 0
             COMMENT '1 = jornadas propias, no siguen al horario del trabajo'`);
    },
  },

  {
    name: 'v40_limpieza_esquema',
    description: 'Fuera lo que no usa nadie (dos vistas, el permiso access_admin, el rol test_rol_api) y una sola collation',
    async run() {
      // Revisión de la BD del 2026-10-17, comprobado contra PRO: ningún
      // código lee estas vistas. v_users_roles era un atajo (los roles se
      // leen siempre de user_roles); v_trabajos_activos se apoya en
      // trabajo_vehiculos, el modelo v25, que está vacío en PRO.
      //
      // Trampa: las creó schema.sql ejecutado como root, y una vista con
      // DEFINER root solo la borra quien tenga SYSTEM_USER, que el usuario de
      // la app no tiene (ni en local ni en PRO; probado). Sin uso no molestan,
      // así que la falta de permiso no para la cadena: se avisa y quedan para
      // borrarlas a mano como root. Cualquier otro error sí la para.
      for (const vista of ['v_users_roles', 'v_trabajos_activos']) {
        try {
          await query(`DROP VIEW IF EXISTS ${vista}`);
        } catch (err) {
          if (err.errno !== 1227) throw err; // ER_SPECIFIC_ACCESS_DENIED_ERROR
          logger.warn(`v40: sin permiso para borrar la vista ${vista} (es de root); ` +
                      `queda sin uso, borrarla a mano como root: DROP VIEW ${vista}`);
        }
      }

      // access_admin no lo comprueba nadie: el panel del superadmin entra por
      // ROL (hasPermission deja pasar al superadmin sin mirar permisos).
      // role_permissions va en CASCADE, pero se borra explícito por si alguna
      // base vieja tuviera la FK sin la regla.
      await query(`DELETE rp FROM role_permissions rp
                     JOIN permissions p ON p.id = rp.permission_id
                    WHERE p.nombre = 'access_admin'`);
      await query(`DELETE FROM permissions WHERE nombre = 'access_admin'`);

      // Lo dejó test_api.mjs, que crea un rol contra la API que le digan (por
      // defecto, la de PRO). Solo se borra si nadie lo lleva: un rol con
      // usuarios ya no sería «de prueba» y no se toca.
      const [rolPrueba] = await query(
        `SELECT r.id FROM roles r
          WHERE r.nombre = 'test_rol_api'
            AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.role_id = r.id)`
      );
      if (rolPrueba.length) {
        await query('DELETE FROM role_permissions WHERE role_id = ?', [rolPrueba[0].id]);
        await query('DELETE FROM roles WHERE id = ?', [rolPrueba[0].id]);
      }

      // app_features (v9) y schema_migrations se crearon sin COLLATE y
      // MySQL 8 les dio utf8mb4_0900_ai_ci; el resto va en
      // utf8mb4_unicode_ci. Cruzar texto de unas con otras daría «Illegal
      // mix of collations». Son tablas de pocas filas: el ALTER es inmediato.
      for (const tabla of ['app_features', 'schema_migrations']) {
        const [rows] = await query(
          `SELECT TABLE_COLLATION AS collation FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`, [tabla]
        );
        if (rows.length && rows[0].collation !== 'utf8mb4_unicode_ci') {
          await query(`ALTER TABLE ${tabla} CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        }
      }
    },
  },

  {
    name: 'v41_trabajo_previsto',
    description: 'Trabajos: estado «previsto» (entra a semanas vista, sin ambulancia ni coordinador)',
    async run() {
      // Un trabajo que entra a semanas vista y aún no tiene previsión de
      // ambulancias ni de personal. Pasa a `programado` solo, cuando tiene
      // coordinador y al menos una ambulancia (estadoTrabajo.service). Como
      // v33, se mira el COLUMN_TYPE: ensureColumn no sirve para un ENUM.
      const [enumRows] = await query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trabajos'
           AND COLUMN_NAME = 'estado' AND COLUMN_TYPE LIKE '%previsto%'`
      );
      if (enumRows[0].c === 0) {
        await query(`ALTER TABLE trabajos MODIFY COLUMN estado
          ENUM('previsto','programado','activo','pendiente_cierre','finalizado','finalizado_anticipado')
          NOT NULL DEFAULT 'programado'`);
      }
    },
  },

  {
    name: 'v42_trabajo_evento',
    description: 'Trabajos: horas del evento dentro del trabajo (el trabajo va de la salida a la vuelta a base)',
    async run() {
      // Las fechas del trabajo son de la salida de base a la vuelta; el
      // evento (lo contratado: el partido de 11:00 a 12:00) va dentro.
      // Opcional y solo en trabajos de un día: en los de varios, el horario
      // por días (v39) hace de horario del evento.
      await ensureColumn('trabajos', 'evento_inicio',
        `ALTER TABLE trabajos ADD COLUMN evento_inicio DATETIME NULL DEFAULT NULL
           COMMENT 'Inicio del evento (UTC), dentro de fecha_inicio..fecha_fin' AFTER fecha_fin`);
      await ensureColumn('trabajos', 'evento_fin',
        `ALTER TABLE trabajos ADD COLUMN evento_fin DATETIME NULL DEFAULT NULL
           COMMENT 'Fin del evento (UTC)' AFTER evento_inicio`);
    },
  },

  {
    name: 'v43_asignacion_solo_personal',
    description: 'Asignaciones sin ambulancia: solo personal dentro de un trabajo (vehicle_id NULL)',
    async run() {
      // Hay trabajos que solo llevan personal (un puesto a pie). Son una
      // asignación más del trabajo, con sus horas, responsables y equipo,
      // pero sin vehículo: ni fotos, ni km, ni «ambulancia ocupada». El tipo
      // va en su propia columna y no se deduce de un NULL (MAPA §6.1).
      await ensureColumn('asignaciones_libres', 'solo_personal',
        `ALTER TABLE asignaciones_libres ADD COLUMN solo_personal TINYINT(1) NOT NULL DEFAULT 0
           COMMENT '1 = sin ambulancia (vehicle_id NULL): solo personal' AFTER vehicle_id`);
      // La FK se queda (RESTRICT): un NULL no la comprueba. MODIFY solo si
      // aún es NOT NULL, para no reconstruir la tabla en cada arranque.
      const [noNula] = await query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? AND IS_NULLABLE = 'NO'`,
        ['asignaciones_libres', 'vehicle_id']
      );
      if (noNula[0].c > 0) {
        await query(`ALTER TABLE asignaciones_libres MODIFY COLUMN vehicle_id INT UNSIGNED NULL DEFAULT NULL`);
      }
    },
  },

  {
    name: 'v44_almacen',
    description: 'Almacén de material: productos, lotes con caducidad y movimientos + flag menu_almacen',
    async run() {
      // Sustituye al AppSheet «AmbulanciaDB» (MAPA_CODIGO.md §2.10). Como
      // allí, el stock NO se guarda: es la suma de los movimientos de cada
      // lote. Así cada cifra se explica sola y no hay un contador que pueda
      // descuadrarse con su historial.
      //
      // `codigo_origen` es el id del AppSheet: el script de importación lo
      // usa para poder repetirse sin duplicar (el día del cambio se vuelve a
      // lanzar con lo último). NULL en lo que se da de alta en la app.
      await query(`CREATE TABLE IF NOT EXISTS material_productos (
        id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
        nombre        VARCHAR(150) NOT NULL,
        presentacion  VARCHAR(30)  NOT NULL DEFAULT 'Unidad' COMMENT 'Unidad, Caja, Ampolla… (texto libre)',
        tipo          ENUM('producto','medicacion') NOT NULL DEFAULT 'producto',
        stock_minimo  INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = sin mínimo',
        activo        TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = ya no se usa; se conserva por su historial',
        codigo_origen VARCHAR(40)  NULL DEFAULT NULL COMMENT 'IDProducto del AppSheet',
        created_at    DATETIME     NOT NULL COMMENT 'UTC',
        updated_at    DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_material_producto_origen (codigo_origen),
        INDEX idx_material_producto_nombre (nombre)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Un lote = un producto con una caducidad. Sin caducidad (guantes,
      // papel) es NULL: el AppSheet lo apuntaba como 01/06/2099.
      await query(`CREATE TABLE IF NOT EXISTS material_lotes (
        id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
        producto_id   INT UNSIGNED NOT NULL,
        caducidad     DATE         NULL DEFAULT NULL COMMENT 'NULL = no caduca',
        codigo_origen VARCHAR(40)  NULL DEFAULT NULL COMMENT 'IDStock del AppSheet',
        created_at    DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_material_lote_origen (codigo_origen),
        INDEX idx_material_lote_producto (producto_id, caducidad),
        CONSTRAINT fk_material_lote_producto FOREIGN KEY (producto_id)
          REFERENCES material_productos (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // `cantidad` va con signo: + entra en el almacén, − sale. Un recuento
      // (ajuste) puede ir en los dos sentidos. Las salidas a una ambulancia
      // llevan vehicle_id; a cualquier otro sitio, el texto en `destino`.
      // `destino` guarda también el destino original del AppSheet cuando no
      // casa con ninguna ambulancia («UVI-7»), para no perder el dato.
      await query(`CREATE TABLE IF NOT EXISTS material_movimientos (
        id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
        lote_id        INT UNSIGNED NOT NULL,
        tipo           ENUM('entrada','salida_ambulancia','salida_otros','descarte','ajuste') NOT NULL,
        cantidad       INT          NOT NULL COMMENT 'Con signo: + entra, - sale',
        vehicle_id     INT UNSIGNED NULL DEFAULT NULL,
        destino        VARCHAR(150) NULL DEFAULT NULL,
        notas          VARCHAR(255) NULL DEFAULT NULL,
        user_id        INT UNSIGNED NULL DEFAULT NULL,
        usuario_origen VARCHAR(150) NULL DEFAULT NULL COMMENT 'Quién lo hizo en el AppSheet, si no casa con un usuario',
        fecha          DATETIME     NOT NULL COMMENT 'UTC',
        codigo_origen  VARCHAR(40)  NULL DEFAULT NULL COMMENT 'Movimiento del AppSheet',
        created_at     DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_material_mov_origen (codigo_origen),
        INDEX idx_material_mov_lote (lote_id),
        INDEX idx_material_mov_fecha (fecha),
        INDEX idx_material_mov_vehiculo (vehicle_id),
        CONSTRAINT fk_material_mov_lote FOREIGN KEY (lote_id)
          REFERENCES material_lotes (id) ON DELETE RESTRICT,
        CONSTRAINT fk_material_mov_vehiculo FOREIGN KEY (vehicle_id)
          REFERENCES vehicles (id) ON DELETE RESTRICT,
        CONSTRAINT fk_material_mov_usuario FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Solo administración. El flag lo borra la v56 (flags retirados).
      await query(`INSERT IGNORE INTO app_features
                     (feature_key, label, description, category, enabled, display_order)
                   VALUES
                     ('menu_almacen', 'Almacén',
                      'Inventario del almacén de material: stock, caducidades y movimientos (solo administradores)',
                      'menu', 1, 97)`);
    },
  },

  {
    name: 'v45_asignacion_material',
    description: 'Material del almacén gastado al cerrar una asignación (producto + cantidad)',
    async run() {
      // Lo que el técnico elige del catálogo del almacén al cerrar
      // (MAPA_CODIGO.md §2.10 «Consumo en el cierre»). El texto
      // `material_usado` se sigue guardando (montado con estos nombres + lo
      // escrito a mano). NO resta stock del almacén: el material ya salió al
      // cargar la ambulancia. Cuando las ambulancias tengan inventario, esto
      // es lo que restará de su dotación.
      await query(`CREATE TABLE IF NOT EXISTS asignacion_material (
        id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
        asignacion_id INT UNSIGNED NOT NULL,
        producto_id   INT UNSIGNED NOT NULL,
        cantidad      INT UNSIGNED NOT NULL,
        created_at    DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        INDEX idx_asig_material_asignacion (asignacion_id),
        INDEX idx_asig_material_producto (producto_id),
        CONSTRAINT fk_asig_material_asignacion FOREIGN KEY (asignacion_id)
          REFERENCES asignaciones_libres (id) ON DELETE CASCADE,
        CONSTRAINT fk_asig_material_producto FOREIGN KEY (producto_id)
          REFERENCES material_productos (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v47_aviso_cierre_trabajo',
    description: 'Candado del recordatorio de trabajo pendiente de cierre sin cerrar',
    async run() {
      // Instante del último recordatorio «sigue sin cerrar» (vigilancia.service,
      // MAPA_CODIGO.md §6.2). Se compara con el último `finalizado_at` de sus
      // ambulancias: si el trabajo vuelve a abrirse (ambulancia nueva) y a
      // quedar pendiente, el aviso se rearma solo, sin limpiar la marca.
      const nueva = await ensureColumn('trabajos', 'aviso_cierre_olvidado_at',
        `ALTER TABLE trabajos
           ADD COLUMN aviso_cierre_olvidado_at DATETIME NULL DEFAULT NULL
             COMMENT 'UTC. Último recordatorio de trabajo sin cerrar'
             AFTER cerrado_por`);
      // Los que ya estaban pendientes al desplegar no reciben de golpe un
      // recordatorio cada uno: esos ya los marca «Sin cerrar» en /trabajos.
      if (nueva) {
        // El instante lo pone Node (contrato de fechas), nunca MySQL.
        await query(`UPDATE trabajos SET aviso_cierre_olvidado_at = ?
                      WHERE estado = 'pendiente_cierre'`, [new Date()]);
      }
    },
  },

  {
    name: 'v48_reposicion_material',
    description: 'Reposición del material gastado en las ambulancias: gasto por cierre + marca de repuesto + flag menu_reposicion',
    async run() {
      // Pantalla «Reposición» (MAPA_CODIGO.md §2.11): cada cierre que gastó
      // material queda pendiente hasta que administración lo marca repuesto.
      //   gasto_material: 1 gastó, 0 no gastó, NULL sin cerrar. Lo pone el
      //     cierre (utils/gastoMaterial.js), no se calcula al leer: así el
      //     contador del menú es un COUNT con índice.
      //   material_repuesto_at/_por: quién y cuándo lo dio por repuesto.
      await ensureColumn('asignaciones_libres', 'gasto_material',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN gasto_material TINYINT(1) NULL DEFAULT NULL
             COMMENT '1 gastó material de la ambulancia, 0 no; NULL sin cerrar'
             AFTER material_usado`);
      await ensureColumn('asignaciones_libres', 'material_repuesto_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN material_repuesto_at DATETIME NULL DEFAULT NULL
             COMMENT 'UTC. Cuándo se repuso el material gastado'
             AFTER gasto_material`);
      await ensureColumn('asignaciones_libres', 'material_repuesto_por',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN material_repuesto_por INT UNSIGNED NULL DEFAULT NULL
             AFTER material_repuesto_at`);
      // El contador del menú se pide en cada navegación de administración
      await ensureIndex('asignaciones_libres', 'idx_asig_reposicion',
        `ALTER TABLE asignaciones_libres
           ADD INDEX idx_asig_reposicion (gasto_material, material_repuesto_at)`);

      // Los cierres que ya había: se clasifica su texto con el mismo criterio
      // que el cierre. Solo los que aún no tienen valor (repetible).
      const { huboGastoMaterial } = require('../utils/gastoMaterial');
      const [filas] = await query(
        `SELECT al.id, al.material_usado, al.finalizado_at,
                (SELECT COUNT(*) FROM asignacion_material m WHERE m.asignacion_id = al.id) AS productos
           FROM asignaciones_libres al
          WHERE al.estado = 'finalizada' AND al.gasto_material IS NULL`);
      const desde = new Date(REPOSICION_PENDIENTE_DESDE);
      const ahoraMismo = new Date(); // el instante lo pone Node (contrato de fechas)
      for (const f of filas) {
        const gasto = huboGastoMaterial(f.material_usado, Number(f.productos)) ? 1 : 0;
        // Lo cerrado antes de la pregunta «¿Has gastado material?» (v7.2.1,
        // 19-nov) se da por repuesto: ese material se repuso hace tiempo y
        // llenaría la pantalla de avisos viejos. Sin `_por`: la pantalla lo
        // enseña como «anterior a esta pantalla».
        const viejo = gasto && f.finalizado_at && new Date(f.finalizado_at) < desde;
        await query(
          `UPDATE asignaciones_libres SET gasto_material = ?, material_repuesto_at = ? WHERE id = ?`,
          [gasto, viejo ? ahoraMismo : null, f.id]);
      }

      await query(`INSERT IGNORE INTO app_features
                     (feature_key, label, description, category, enabled, display_order)
                   VALUES
                     ('menu_reposicion', 'Reposición de material',
                      'Material gastado en las ambulancias pendiente de reponer (administradores y gestores)',
                      'menu', 1, 98)`);
    },
  },

  {
    name: 'v49_trabajo_tipos_botiquin_logistica',
    description: 'Trabajos: tipos «Botiquín» y «Logística nave»',
    async run() {
      // ENUM: ensureColumn no sirve, se mira el COLUMN_TYPE (como v41).
      const [enumRows] = await query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'trabajos'
           AND COLUMN_NAME = 'tipo' AND COLUMN_TYPE LIKE '%logistica_nave%'`
      );
      if (enumRows[0].c === 0) {
        await query(`ALTER TABLE trabajos MODIFY COLUMN tipo
          ENUM('traslado','cobertura_evento','botiquin','logistica_nave','otro')
          NOT NULL DEFAULT 'traslado'`);
      }
    },
  },

  {
    name: 'v50_revision_material',
    description: 'Revisión obligatoria del material de la ambulancia al iniciar y al finalizar una asignación',
    async run() {
      // MAPA_CODIGO.md §6.1 «Revisión de material (v50)».
      // Lista de productos en tabla (no constante): el histórico guarda una
      // copia del nombre por fila y la lista se amplía con una migración.
      await query(`CREATE TABLE IF NOT EXISTS revision_material_productos (
        id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
        nombre     VARCHAR(100) NOT NULL,
        orden      SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        activo     TINYINT(1)   NOT NULL DEFAULT 1,
        created_at DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_rev_mat_nombre (nombre)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      const productos = [
        'Pulsi', 'Termómetro infrarrojo', 'Termómetro digital',
        'Tensiómetro manual', 'Tensiómetro automático', 'Fonendo',
        'Tijeras corta ropa', 'Linterna pupilar', 'Glucómetro',
        'Monitor desfibrilador', 'DESA', 'Aspirador de secreciones',
        'Respirador', 'Monitor de constantes', 'Bomba de infusión',
      ];
      const ahoraMismo = new Date(); // el instante lo pone Node (contrato de fechas)
      for (let i = 0; i < productos.length; i++) {
        await query(
          `INSERT IGNORE INTO revision_material_productos (nombre, orden, activo, created_at)
           VALUES (?, ?, 1, ?)`,
          [productos[i], (i + 1) * 10, ahoraMismo]);
      }

      await query(`CREATE TABLE IF NOT EXISTS asignacion_revisiones_material (
        id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
        asignacion_id INT UNSIGNED NOT NULL,
        momento       ENUM('inicio','fin') NOT NULL,
        faltan        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
        nota          TEXT NULL,
        user_id       INT UNSIGNED NULL DEFAULT NULL,
        created_at    DATETIME NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_rev_mat_asig_momento (asignacion_id, momento),
        INDEX idx_rev_mat_faltan (faltan),
        CONSTRAINT fk_rev_mat_asignacion FOREIGN KEY (asignacion_id)
          REFERENCES asignaciones_libres (id) ON DELETE CASCADE,
        CONSTRAINT fk_rev_mat_usuario FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS asignacion_revision_material_items (
        revision_id INT UNSIGNED NOT NULL,
        producto_id INT UNSIGNED NOT NULL,
        nombre      VARCHAR(100) NOT NULL COMMENT 'Copia: renombrar el producto no reescribe el histórico',
        presente    TINYINT(1)   NOT NULL,
        PRIMARY KEY (revision_id, producto_id),
        CONSTRAINT fk_rev_mat_item_revision FOREIGN KEY (revision_id)
          REFERENCES asignacion_revisiones_material (id) ON DELETE CASCADE,
        CONSTRAINT fk_rev_mat_item_producto FOREIGN KEY (producto_id)
          REFERENCES revision_material_productos (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      const nueva = await ensureColumn('asignaciones_libres', 'revision_material_exenta',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN revision_material_exenta TINYINT(1) NOT NULL DEFAULT 0
             COMMENT '1 = ya iniciada al desplegar la v50: no se le pide la revisión de inicio'`);
      // Solo si la columna es nueva: las ya iniciadas al desplegar no pueden
      // hacer una revisión de inicio que ya no tiene sentido.
      if (nueva) {
        await query(`UPDATE asignaciones_libres SET revision_material_exenta = 1
                      WHERE inicio_real_at IS NOT NULL
                        AND estado IN ('programada','activa')
                        AND deleted_at IS NULL`);
      }
    },
  },

  {
    name: 'v51_revision_material_repuesto',
    description: 'Faltas de la revisión de material: marca «repuesto» por revisión (quién y cuándo)',
    async run() {
      // MAPA_CODIGO.md §2.11 «Faltas de la revisión (v51)».
      await ensureColumn('asignacion_revisiones_material', 'repuesto_at',
        `ALTER TABLE asignacion_revisiones_material
           ADD COLUMN repuesto_at DATETIME NULL DEFAULT NULL
             COMMENT 'UTC. Cuándo se repuso lo que faltaba; NULL = pendiente'`);
      await ensureColumn('asignacion_revisiones_material', 'repuesto_por',
        `ALTER TABLE asignacion_revisiones_material
           ADD COLUMN repuesto_por INT UNSIGNED NULL DEFAULT NULL,
           ADD CONSTRAINT fk_rev_mat_repuesto_por FOREIGN KEY (repuesto_por)
             REFERENCES users (id) ON DELETE SET NULL`);
      await ensureIndex('asignacion_revisiones_material', 'idx_rev_mat_pendiente',
        `ALTER TABLE asignacion_revisiones_material
           ADD INDEX idx_rev_mat_pendiente (faltan, repuesto_at)`);
    },
  },

  {
    name: 'v52_tareas_programadas',
    description: 'Registro de la última pasada de cada tarea programada (cron con candado)',
    async run() {
      // MAPA_CODIGO.md §2.1 «Tareas programadas». Una fila por tarea; la
      // escribe services/tareasProgramadas.service.js con fechas de Node (UTC).
      await query(`CREATE TABLE IF NOT EXISTS tareas_programadas (
        nombre            VARCHAR(64)   NOT NULL,
        ultima_inicio_at  DATETIME      NULL DEFAULT NULL COMMENT 'UTC. Inicio de la última pasada',
        ultima_fin_at     DATETIME      NULL DEFAULT NULL COMMENT 'UTC. NULL con inicio = en marcha (o el proceso murió a mitad)',
        ultimo_ok_at      DATETIME      NULL DEFAULT NULL COMMENT 'UTC. Fin de la última pasada sin error',
        duracion_ms       INT UNSIGNED  NULL DEFAULT NULL,
        ultimo_error      VARCHAR(1000) NULL DEFAULT NULL,
        instancia         VARCHAR(100)  NULL DEFAULT NULL COMMENT 'hostname del contenedor que la hizo',
        PRIMARY KEY (nombre)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },

  {
    name: 'v53_chat',
    description: 'Chat: conversaciones por trabajo y con Administración, mensajes, difusiones y lecturas',
    async run() {
      // MAPA_CODIGO.md (Chat). Todo utf8mb4 (emoji). Fechas UTC puestas por Node.
      // El leído y la agrupación del push son por usuario (chat_lecturas),
      // también para Administración. Las tablas chat_* NO van en los backups.
      await query(`CREATE TABLE IF NOT EXISTS chat_conversaciones (
        id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
        tipo               ENUM('trabajo','administracion') NOT NULL,
        trabajo_id         INT UNSIGNED NULL DEFAULT NULL,
        empleado_id        INT UNSIGNED NULL DEFAULT NULL,
        ultimo_mensaje_id  INT UNSIGNED NULL DEFAULT NULL,
        ultimo_mensaje_at  DATETIME NULL DEFAULT NULL COMMENT 'UTC',
        archivada_at       DATETIME NULL DEFAULT NULL COMMENT 'UTC. Trabajo cerrado; desde aquí cuentan los 7 días',
        created_at         DATETIME NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_chat_trabajo (trabajo_id),
        UNIQUE KEY uq_chat_empleado (empleado_id),
        KEY idx_chat_archivada (archivada_at),
        CONSTRAINT fk_chat_conv_trabajo FOREIGN KEY (trabajo_id)
          REFERENCES trabajos (id) ON DELETE CASCADE,
        CONSTRAINT fk_chat_conv_empleado FOREIGN KEY (empleado_id)
          REFERENCES users (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS chat_difusiones (
        id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
        autor_id       INT UNSIGNED NULL DEFAULT NULL,
        texto          VARCHAR(2000) NOT NULL,
        destinatarios  INT UNSIGNED NOT NULL,
        created_at     DATETIME NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        CONSTRAINT fk_chat_dif_autor FOREIGN KEY (autor_id)
          REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS chat_mensajes (
        id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
        conversacion_id      INT UNSIGNED NOT NULL,
        autor_id             INT UNSIGNED NULL DEFAULT NULL,
        como_administracion  TINYINT(1) NOT NULL DEFAULT 0,
        difusion_id          INT UNSIGNED NULL DEFAULT NULL,
        texto                VARCHAR(2000) NOT NULL,
        created_at           DATETIME NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        KEY idx_chat_msg_conv (conversacion_id, id),
        CONSTRAINT fk_chat_msg_conv FOREIGN KEY (conversacion_id)
          REFERENCES chat_conversaciones (id) ON DELETE CASCADE,
        CONSTRAINT fk_chat_msg_autor FOREIGN KEY (autor_id)
          REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT fk_chat_msg_dif FOREIGN KEY (difusion_id)
          REFERENCES chat_difusiones (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS chat_lecturas (
        conversacion_id  INT UNSIGNED NOT NULL,
        user_id          INT UNSIGNED NOT NULL,
        ultimo_leido_id  INT UNSIGNED NOT NULL DEFAULT 0,
        push_at          DATETIME NULL DEFAULT NULL COMMENT 'UTC. Último push de esta conversación (agrupar)',
        updated_at       DATETIME NOT NULL COMMENT 'UTC',
        PRIMARY KEY (conversacion_id, user_id),
        CONSTRAINT fk_chat_lec_conv FOREIGN KEY (conversacion_id)
          REFERENCES chat_conversaciones (id) ON DELETE CASCADE,
        CONSTRAINT fk_chat_lec_user FOREIGN KEY (user_id)
          REFERENCES users (id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Encendido desde el principio (decisión del usuario, 2026-12-06)
      await query(`INSERT IGNORE INTO app_features
                     (feature_key, label, description, category, enabled, display_order)
                   VALUES
                     ('menu_chat', 'Chat',
                      'Chat de los trabajos y con Administración',
                      'menu', 1, 99)`);
    },
  },

  // v54 — Fuera el modelo v25 de trabajos (retirado del código en 10.0.2).
  //
  // Comprobado en PRO el 2026-12-06 (solo lectura): trabajo_vehiculos,
  // trabajo_vehiculo_responsables y las cuatro columnas, todo a 0 filas / NULL.
  // FK de PRO: fk_tvr_*, fk_tv_* y uq_tv_trabajo_vehicle (se van con las
  // tablas), fk_trabajos_activado_por, fk_vi_trabajo y
  // vehicle_incidencias_ibfk_2 (autogenerada: por eso los nombres se leen de
  // information_schema y no se escriben aquí).
  //
  // En MySQL cada ALTER/DROP hace commit implícito: no hay transacción que
  // deshaga nada a medias. Por eso se comprueba TODO antes del primer DDL, y
  // cada paso mira antes si existe (un fallo a medias se puede relanzar).
  // Si quedan datos, `throw`: runMigrations para la cadena y no la apunta en
  // el ledger, pero la API sigue sirviendo porque el código ya no usa nada de
  // esto. Vacía a mano lo que diga el error y reinicia.
  {
    name: 'v54_retirar_v25',
    description: 'Fuera el modelo v25 de trabajos: trabajo_vehiculos, sus responsables y las columnas que solo usaba él',
    async run() {
      const ident = (n) => '`' + String(n).replace(/`/g, '``') + '`';
      // Este orden: la 1ª apunta a la 2ª
      const TABLAS = ['trabajo_vehiculo_responsables', 'trabajo_vehiculos'];
      const COLUMNAS = [
        ['trabajos', 'activado_por'],
        ['trabajos', 'motivo_finalizacion_anticipada'],
        ['vehicle_images', 'trabajo_id'],
        ['vehicle_incidencias', 'trabajo_id'],
      ];

      // 1) Comprobar TODO antes de tocar nada
      const conDatos = [];
      for (const t of TABLAS) {
        if (!(await existeTabla(t))) continue;
        const [r] = await query(`SELECT COUNT(*) AS n FROM ${t}`);
        if (Number(r[0]?.n)) conDatos.push(`${t}: ${r[0].n} filas`);
      }
      for (const [t, c] of COLUMNAS) {
        if (!(await existeColumna(t, c))) continue;
        const [r] = await query(`SELECT COUNT(*) AS n FROM ${t} WHERE ${c} IS NOT NULL`);
        if (Number(r[0]?.n)) conDatos.push(`${t}.${c}: ${r[0].n} con valor`);
      }
      if (conDatos.length) {
        throw new Error(`v54: no se retira el modelo v25 porque quedan datos (${conDatos.join('; ')}). ` +
          'Revísalos y vacíalos a mano antes de reiniciar el backend.');
      }

      // 2) Tablas (se llevan sus FK y sus índices)
      for (const t of TABLAS) {
        if (await existeTabla(t)) await query(`DROP TABLE IF EXISTS ${t}`);
      }

      // 3) Columnas: primero sus FK, luego los índices que solo eran de esa
      // columna (los de la FK, automáticos, y idx_vi_trabajo), y la columna.
      // Un índice compuesto que la incluya no se borra: MySQL le quita la
      // columna al hacer DROP COLUMN (hoy no hay ninguno).
      for (const [t, c] of COLUMNAS) {
        if (!(await existeColumna(t, c))) continue;
        const [fks] = await query(
          `SELECT CONSTRAINT_NAME AS nombre FROM information_schema.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
              AND REFERENCED_TABLE_NAME IS NOT NULL`, [t, c]);
        for (const { nombre } of fks) {
          await query(`ALTER TABLE ${t} DROP FOREIGN KEY ${ident(nombre)}`);
        }
        const [idx] = await query(
          `SELECT INDEX_NAME AS nombre FROM information_schema.STATISTICS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME <> 'PRIMARY'
            GROUP BY INDEX_NAME HAVING SUM(COLUMN_NAME = ?) > 0 AND COUNT(*) = 1`, [t, c]);
        for (const { nombre } of idx) {
          await query(`ALTER TABLE ${t} DROP INDEX ${ident(nombre)}`);
        }
        await query(`ALTER TABLE ${t} DROP COLUMN ${c}`);
      }
    },
  },
  // v55 — Permisos en BD para TODO el control de acceso (MAPA_CODIGO.md §6.4).
  // Aditiva: los 5 permisos de v4 conservan su nombre y los 13 nuevos solo
  // existen para el código nuevo; el anterior los ignora. El reparto se hace
  // por permiso y solo si ningún rol lo tiene aún, para no resucitar lo que
  // alguien revoque a mano (la trampa de v4 y v10).
  {
    name: 'v55_permisos_bd',
    description: 'Permisos en BD para todo el control de acceso (el código deja de mirar nombres de rol)',
    async run() {
      for (const [nombre, descripcion] of PERMISOS_V55) {
        await query('INSERT IGNORE INTO permissions (nombre, descripcion) VALUES (?, ?)', [nombre, descripcion]);
      }
      for (const [permiso, roles] of Object.entries(REPARTO_V55)) {
        const [ya] = await query(
          `SELECT COUNT(*) AS c FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
            WHERE p.nombre = ?`, [permiso]);
        if (Number(ya[0]?.c) > 0) continue;
        await query(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.nombre = ?
            WHERE r.nombre IN (${roles.map(() => '?').join(',')})`, [permiso, ...roles]);
      }
      // El superadmin pasa por código; la fila es para que /admin lo pinte entero.
      await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                   SELECT r.id, p.id FROM roles r, permissions p
                    WHERE r.nombre = 'superadmin' AND p.nombre <> 'trabajo_de_campo'`);
      // Con la v55 las rutas de gestión piden los permisos de v4 en vez del rol:
      // si administrador o gestor no los tienen, perderían acceso. No se
      // arregla solo (sería dar acceso); se avisa.
      const [faltan] = await query(
        `SELECT r.nombre, COUNT(DISTINCT p.id) AS n FROM roles r
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           LEFT JOIN permissions p ON p.id = rp.permission_id
                AND p.nombre IN ('manage_vehicles','manage_users','manage_trabajos','view_all_trabajos','manage_incidencias')
          WHERE r.nombre IN ('administrador','gestor') GROUP BY r.id`);
      for (const f of faltan) {
        if (Number(f.n) < 5) logger.warn(`v55: el rol ${f.nombre} no tiene los 5 permisos de gestión de v4 (${f.n}/5): revisar role_permissions`);
      }
    },
  },

  // v56: fuera de app_features los flags que ya no deciden nada (decidido el
  // 2026-12-06, mapa §7). Quedan solo `menu_chat`, que sigue siendo un
  // interruptor real. Va en dos tandas (PENDIENTES_DE_TANDA): la PWA vieja que
  // siga abierta lee estos flags y, sin ellos, el personal se queda sin menú.
  // Idempotente: un segundo DELETE no borra nada. No toca `menu_chat`: una BD
  // nueva ya lo crea encendido (v53) y forzarlo pisaría el valor de PRO.
  {
    name: 'v56_retirar_flags_decididos',
    description: 'Fuera de app_features los flags que ya no deciden nada (queda menu_chat)',
    async run() {
      await query(
        `DELETE FROM app_features WHERE feature_key IN (${FLAGS_RETIRADOS.map(() => '?').join(', ')})`,
        FLAGS_RETIRADOS);
    },
  },

  // Sesiones robadas y último acceso (hardening T4). MAPA_CODIGO.md §2.4
  // «Sesiones robadas». `rotado_a` = id del refresh que sustituyó a este: solo
  // un token rotado cuenta como reuso (uno de logout no). Sin FK a propósito:
  // es una pista, no una relación que haya que mantener.
  {
    name: 'v57_sesiones_accesos',
    description: 'Último acceso del usuario y enlace del refresh rotado a su sucesor',
    async run() {
      await ensureColumn('users', 'ultimo_acceso_at',
        `ALTER TABLE users
           ADD COLUMN ultimo_acceso_at DATETIME NULL DEFAULT NULL
             COMMENT 'UTC. Último login o refresh; no cada petición'`);
      await ensureColumn('refresh_tokens', 'rotado_a',
        `ALTER TABLE refresh_tokens
           ADD COLUMN rotado_a INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'id del refresh que lo sustituyó al rotar; NULL = revocado por otra vía'`);
    },
  },
  // v58: anonimización de empleados dados de baja (hardening T1, §6.5 del
  // mapa). `ultimo_acceso_at` es de la v57_sesiones_accesos (T4, la escriben
  // login y refresh); se asegura aquí también por si esta rama se integra
  // antes, porque la anonimización la lee (ensureColumn: no se repite);
  // `baja_at` lo escriben la baja y la desactivación (deleteUser/updateUser).
  // Las bajas que ya existían toman como fecha de baja `deleted_at` o, si solo
  // están desactivadas, `updated_at` (la última vez que se tocó la ficha: igual
  // o posterior a la desactivación, así que solo puede retrasar la
  // anonimización, nunca adelantarla). Idempotente.
  {
    name: 'v58_anonimizacion',
    description: 'users: ultimo_acceso_at, baja_at, aviso_anonimizar_at, conservar_hasta, anonimizado_at',
    async run() {
      for (const col of ['ultimo_acceso_at', 'baja_at', 'aviso_anonimizar_at', 'conservar_hasta', 'anonimizado_at']) {
        await ensureColumn('users', col, `ALTER TABLE users ADD COLUMN ${col} DATETIME NULL`);
      }
      await query(
        `UPDATE users SET baja_at = COALESCE(deleted_at, updated_at)
          WHERE activo = 0 AND baja_at IS NULL`);
    },
  },

  // «Descartar» en Reposición (MAPA_CODIGO.md §2.11): quita la alerta como
  // «Repuesto» (mismas columnas _at/_por) pero dice que no se repuso nada.
  {
    name: 'v59_reposicion_descartar',
    description: 'Reposición: marca «descartado» en el gasto del cierre y en las faltas de la revisión',
    async run() {
      await ensureColumn('asignaciones_libres', 'material_descartado',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN material_descartado TINYINT(1) NOT NULL DEFAULT 0
             COMMENT '1 = la alerta de reposición se descartó (no se repuso nada)'`);
      await ensureColumn('asignacion_revisiones_material', 'descartado',
        `ALTER TABLE asignacion_revisiones_material
           ADD COLUMN descartado TINYINT(1) NOT NULL DEFAULT 0
             COMMENT '1 = la falta se descartó (no se repuso nada)'`);
    },
  },

  // Medicación de ambulancias y Enfermería (MAPA_CODIGO.md §2.13). Solo crea
  // tablas, catálogo y ubicaciones: NO mete stock (la lista mínima se carga
  // desde la pantalla). Nombre v60 porque la v59 ya es «Descartar» de
  // Reposición. Como en la v44, el stock no se guarda: es la suma de los
  // movimientos de cada lote.
  {
    name: 'v60_medicacion',
    description: 'Medicación: catálogo, ubicaciones (ambulancias y Enfermería), lotes y movimientos',
    async run() {
      await query(`CREATE TABLE IF NOT EXISTS medicamentos (
        id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
        nombre            VARCHAR(150) NOT NULL,
        tipo_dosis        ENUM('inyectable','pastillas','cajas','botes','blister','nebulizacion') NOT NULL,
        minimo_ambulancia INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = no está en la lista mínima de UVI',
        activo            TINYINT(1)   NOT NULL DEFAULT 1,
        created_at        DATETIME     NOT NULL COMMENT 'UTC',
        updated_at        DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_medicamento (nombre, tipo_dosis)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS medicacion_ubicaciones (
        id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
        tipo        ENUM('ambulancia','enfermeria') NOT NULL,
        vehicle_id  INT UNSIGNED NULL DEFAULT NULL COMMENT 'Solo ambulancia; NULL en Enfermería',
        activa      TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = quitada de medicación; se conserva por su historial',
        usa_minimo  TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = cuenta faltas contra la lista mínima de UVI',
        updated_by  INT UNSIGNED NULL DEFAULT NULL,
        created_at  DATETIME     NOT NULL COMMENT 'UTC',
        updated_at  DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_medicacion_ubic_vehiculo (vehicle_id),
        CONSTRAINT fk_med_ubic_vehiculo FOREIGN KEY (vehicle_id) REFERENCES vehicles (id) ON DELETE RESTRICT,
        CONSTRAINT fk_med_ubic_usuario  FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // cad_clave: con caducidad NULL un UNIQUE normal no impide duplicados.
      await query(`CREATE TABLE IF NOT EXISTS medicacion_lotes (
        id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
        medicamento_id INT UNSIGNED NOT NULL,
        ubicacion_id   INT UNSIGNED NOT NULL,
        caducidad      DATE         NULL DEFAULT NULL COMMENT 'NULL = sin fecha apuntada',
        cad_clave      DATE AS (IFNULL(caducidad, '9999-12-31')) STORED,
        created_at     DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        UNIQUE KEY uq_medicacion_lote (ubicacion_id, medicamento_id, cad_clave),
        INDEX idx_medicacion_lote_cad (caducidad),
        CONSTRAINT fk_med_lote_medicamento FOREIGN KEY (medicamento_id) REFERENCES medicamentos (id) ON DELETE RESTRICT,
        CONSTRAINT fk_med_lote_ubicacion   FOREIGN KEY (ubicacion_id)   REFERENCES medicacion_ubicaciones (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS medicacion_movimientos (
        id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
        lote_id        INT UNSIGNED NOT NULL,
        tipo           ENUM('carga_inicial','alta','reposicion','uso','descarte_caducidad','descarte_otro',
                            'ajuste','traslado_salida','traslado_entrada','cambio_fecha') NOT NULL,
        cantidad       INT          NOT NULL COMMENT 'Con signo: + entra en el lote, - sale',
        notas          VARCHAR(255) NULL DEFAULT NULL,
        repone_id      INT UNSIGNED NULL DEFAULT NULL COMMENT 'reposicion: el descarte al que repone',
        relacionado_id INT UNSIGNED NULL DEFAULT NULL COMMENT 'traslado/cambio_fecha: la otra mitad de la pareja',
        cierre_at      DATETIME     NULL DEFAULT NULL COMMENT 'descarte: cerrado sin reponer (UTC)',
        cierre_por     INT UNSIGNED NULL DEFAULT NULL,
        cierre_motivo  VARCHAR(255) NULL DEFAULT NULL,
        user_id        INT UNSIGNED NULL DEFAULT NULL,
        fecha          DATETIME     NOT NULL COMMENT 'UTC',
        created_at     DATETIME     NOT NULL COMMENT 'UTC',
        PRIMARY KEY (id),
        INDEX idx_med_mov_lote (lote_id),
        INDEX idx_med_mov_tipo_fecha (tipo, fecha),
        INDEX idx_med_mov_fecha (fecha),
        INDEX idx_med_mov_repone (repone_id),
        CONSTRAINT fk_med_mov_lote    FOREIGN KEY (lote_id)    REFERENCES medicacion_lotes (id) ON DELETE RESTRICT,
        CONSTRAINT fk_med_mov_repone  FOREIGN KEY (repone_id)  REFERENCES medicacion_movimientos (id) ON DELETE RESTRICT,
        CONSTRAINT fk_med_mov_usuario FOREIGN KEY (user_id)    REFERENCES users (id) ON DELETE SET NULL,
        CONSTRAINT fk_med_mov_cierre  FOREIGN KEY (cierre_por) REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      const t = ahoraUtc();

      // Catálogo: la dotación mínima de la UVI. INSERT IGNORE: un segundo
      // arranque no duplica nada (UNIQUE nombre + tipo).
      for (const med of DOTACION_MINIMA_UVI_2026) {
        await query(
          `INSERT IGNORE INTO medicamentos (nombre, tipo_dosis, minimo_ambulancia, activo, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
          [med.nombre, med.tipo_dosis, med.minimo, t, t]
        );
      }

      // Enfermería: una sola ubicación, sin mínimos.
      const [enfermeria] = await query(`SELECT id FROM medicacion_ubicaciones WHERE tipo = 'enfermeria' LIMIT 1`);
      if (enfermeria.length === 0) {
        await query(
          `INSERT INTO medicacion_ubicaciones (tipo, vehicle_id, activa, usa_minimo, created_at, updated_at)
           VALUES ('enfermeria', NULL, 1, 0, ?, ?)`,
          [t, t]
        );
      }

      // Una ubicación por vehículo vivo, menos VAL y VIR (decisión 1 del
      // usuario). Se reconocen SOLO aquí, por el alias; a partir de ahora
      // manda la tabla. Un vehículo nuevo no es ubicación hasta que se añade.
      const [vehiculos] = await query(`SELECT id, alias FROM vehicles WHERE deleted_at IS NULL ORDER BY id`);
      const saltados = [];
      for (const v of vehiculos) {
        if (esValVir(v.alias)) {
          saltados.push(v.alias);
          continue;
        }
        await query(
          `INSERT IGNORE INTO medicacion_ubicaciones (tipo, vehicle_id, activa, usa_minimo, created_at, updated_at)
           VALUES ('ambulancia', ?, 1, 1, ?, ?)`,
          [v.id, t, t]
        );
      }
      logger.info(`Medicación: ${vehiculos.length - saltados.length} ambulancias como ubicación; sin ubicación (VAL/VIR): ${saltados.length ? saltados.join(', ') : 'ninguna'}`);
    },
  },

  // Trabajos encadenados (MAPA_CODIGO.md §6.1): varios eventos en una misma
  // salida de la ambulancia. `tramo_de` = asignación raíz de la que cuelga el
  // tramo; `trabajo_padre_id` = trabajo desde el que se encadenó. Aditiva, sin
  // backfill; ensureColumn la hace idempotente (columna, índice y FK juntos).
  {
    name: 'v61_trabajos_encadenados',
    description: 'asignaciones_libres.tramo_de y trabajos.trabajo_padre_id (trabajos encadenados)',
    async run() {
      await ensureColumn('asignaciones_libres', 'tramo_de',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN tramo_de INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Asignación raíz de la salida de la que este tramo es un evento encadenado',
           ADD INDEX idx_al_tramo_de (tramo_de),
           ADD CONSTRAINT fk_al_tramo_de FOREIGN KEY (tramo_de)
             REFERENCES asignaciones_libres (id) ON DELETE SET NULL`);
      await ensureColumn('trabajos', 'trabajo_padre_id',
        `ALTER TABLE trabajos
           ADD COLUMN trabajo_padre_id INT UNSIGNED NULL DEFAULT NULL
             COMMENT 'Trabajo desde el que se encadenó este (se fija al crear)',
           ADD INDEX idx_trabajos_padre (trabajo_padre_id),
           ADD CONSTRAINT fk_trabajos_padre FOREIGN KEY (trabajo_padre_id)
             REFERENCES trabajos (id) ON DELETE SET NULL`);
    },
  },

  // Comprobaciones al dejar la ambulancia en el cierre (MAPA_CODIGO.md §6.1):
  // basura, luces, climatización, nave/calle y enchufada/cortacorrientes.
  // Aditiva y NULL para todo lo cerrado antes (y para solo personal).
  {
    name: 'v62_comprobaciones_fin',
    description: 'asignaciones_libres.comprobaciones_fin (comprobaciones al dejar la ambulancia)',
    async run() {
      await ensureColumn('asignaciones_libres', 'comprobaciones_fin',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN comprobaciones_fin JSON NULL DEFAULT NULL
             COMMENT 'Comprobaciones al dejar la ambulancia en el cierre (v62)'`);
    },
  },

  // Avisos de todos los chats (MAPA_CODIGO.md §2.12): preferencia del perfil
  // de un administrador. Encendida de serie solo para fjtamayo (decisión del
  // usuario, 2026-12-08); en una BD sin ese usuario el UPDATE no toca nada.
  // El UPDATE va solo cuando se crea la columna: si alguien la apaga, un
  // nuevo arranque no se la vuelve a encender.
  {
    name: 'v63_avisos_chat_todos',
    description: 'users.avisos_chat_todos (push de todos los chats para administradores)',
    async run() {
      const creada = await ensureColumn('users', 'avisos_chat_todos',
        `ALTER TABLE users
           ADD COLUMN avisos_chat_todos TINYINT(1) NOT NULL DEFAULT 0
             COMMENT 'Administración: recibir el push de todos los chats (v63)'`);
      if (creada) {
        await query(`UPDATE users SET avisos_chat_todos = 1 WHERE username = 'fjtamayo'`);
      }
    },
  },
  // Ampularios (MAPA_CODIGO.md §2.13): ubicaciones fijas de medicación con
  // nombre propio, como Enfermería (sin vehículo, sin lista mínima, no se
  // quitan). Añadir un valor al ENUM es compatible con el backend anterior.
  {
    version: 64,
    name: 'v64_ampularios',
    description: 'Medicación: ubicaciones Ampulario 1, Ampulario 2, Ampulario críticos 1 y 2',
    async run() {
      // ENUM: ensureColumn no sirve, se mira el COLUMN_TYPE (como v49).
      const [enumRows] = await query(
        `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'medicacion_ubicaciones'
           AND COLUMN_NAME = 'tipo' AND COLUMN_TYPE LIKE '%ampulario%'`
      );
      if (enumRows[0].c === 0) {
        await query(`ALTER TABLE medicacion_ubicaciones
          MODIFY COLUMN tipo ENUM('ambulancia','enfermeria','ampulario') NOT NULL`);
      }
      await ensureColumn('medicacion_ubicaciones', 'nombre',
        `ALTER TABLE medicacion_ubicaciones
           ADD COLUMN nombre VARCHAR(60) NULL DEFAULT NULL
             COMMENT 'Solo ampulario; ambulancia usa el alias y Enfermería es fija' AFTER vehicle_id`);
      const t = ahoraUtc();
      for (const nombre of AMPULARIOS) {
        const [ya] = await query(
          `SELECT id FROM medicacion_ubicaciones WHERE tipo = 'ampulario' AND nombre = ? LIMIT 1`, [nombre]);
        if (ya.length === 0) {
          await query(
            `INSERT INTO medicacion_ubicaciones (tipo, vehicle_id, nombre, activa, usa_minimo, created_at, updated_at)
             VALUES ('ampulario', NULL, ?, 1, 0, ?, ?)`,
            [nombre, t, t]
          );
        }
      }
    },
  },
  // «Conductor» en vez de «Coordinador» (§6.2): solo cambia la palabra que se
  // enseña; el papel, los permisos y la tabla son los del coordinador (v35).
  {
    version: 65,
    name: 'v65_coordinador_como_conductor',
    description: 'Trabajos: casilla para llamar «Conductor» al coordinador',
    async run() {
      await ensureColumn('trabajos', 'coordinador_como_conductor',
        `ALTER TABLE trabajos
           ADD COLUMN coordinador_como_conductor TINYINT(1) NOT NULL DEFAULT 0
             COMMENT 'Solo el rótulo: el coordinador se llama Conductor (v65)' AFTER coordinador_user_id`);
    },
  },
  // Ropa del almacén (§2.14): catálogo de prendas y movimientos por talla. El
  // stock es la suma de `cantidad` (con signo) por (prenda, talla).
  {
    version: 66,
    name: 'v66_ropa',
    description: 'Almacén: ropa por prenda y talla (catálogo y movimientos)',
    async run() {
      const tallas = TALLAS_ROPA.map(t => `'${t}'`).join(',');
      const tipos = TIPOS_MOV_ROPA.map(t => `'${t}'`).join(',');
      await query(`
        CREATE TABLE IF NOT EXISTS ropa_prendas (
          id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
          nombre      VARCHAR(100) NOT NULL,
          activo      TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = retirada; conserva su historial',
          created_at  DATETIME     NOT NULL COMMENT 'UTC',
          updated_at  DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_ropa_prenda_nombre (nombre)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await query(`
        CREATE TABLE IF NOT EXISTS ropa_movimientos (
          id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
          prenda_id   INT UNSIGNED NOT NULL,
          talla       ENUM(${tallas}) NOT NULL,
          tipo        ENUM(${tipos}) NOT NULL,
          cantidad    INT          NOT NULL COMMENT 'Con signo: + entra, - sale',
          empleado_id INT UNSIGNED NULL DEFAULT NULL COMMENT 'entrega/devolución: el empleado (users)',
          destino     VARCHAR(150) NULL DEFAULT NULL COMMENT 'entrega/devolución: otro sitio (texto libre); excluye empleado_id',
          notas       VARCHAR(255) NULL DEFAULT NULL,
          user_id     INT UNSIGNED NULL DEFAULT NULL COMMENT 'quién lo apuntó',
          fecha       DATETIME     NOT NULL COMMENT 'UTC',
          created_at  DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_ropa_mov_stock (prenda_id, talla),
          INDEX idx_ropa_mov_empleado (empleado_id, fecha),
          INDEX idx_ropa_mov_tipo_fecha (tipo, fecha),
          INDEX idx_ropa_mov_fecha (fecha),
          CONSTRAINT fk_ropa_mov_prenda   FOREIGN KEY (prenda_id)   REFERENCES ropa_prendas (id) ON DELETE RESTRICT,
          CONSTRAINT fk_ropa_mov_empleado FOREIGN KEY (empleado_id) REFERENCES users (id) ON DELETE RESTRICT,
          CONSTRAINT fk_ropa_mov_usuario  FOREIGN KEY (user_id)     REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },
  // Material y medicación gastados DURANTE el servicio (§2.10 «Gasto durante
  // el servicio»): cada «Guardar» del equipo es una tanda con texto libre y,
  // si acaso, medicación/sueros de la ambulancia, que sí restan del lote con
  // un movimiento `uso`. `cliente_id` lo pone el móvil: una tanda guardada sin
  // red y reenviada dos veces se apunta una sola vez. Los sueros se marcan
  // por nombre (decisión del usuario: «todo lo que se llame suero») y luego se
  // corrigen desde el catálogo.
  {
    version: 67,
    name: 'v67_gasto_durante_servicio',
    description: 'Gasto por tandas durante el servicio (texto + medicación) y marca de sueros',
    async run() {
      await ensureColumn('medicamentos', 'es_suero',
        `ALTER TABLE medicamentos
           ADD COLUMN es_suero TINYINT(1) NOT NULL DEFAULT 0
             COMMENT '1 = va en el desplegable «Sueros» del gasto (v67)' AFTER tipo_dosis`);
      await query(`UPDATE medicamentos SET es_suero = 1 WHERE nombre LIKE '%suero%'`);

      await query(`
        CREATE TABLE IF NOT EXISTS asignacion_gasto_tandas (
          id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
          asignacion_id INT UNSIGNED NOT NULL,
          user_id       INT UNSIGNED NULL DEFAULT NULL COMMENT 'quién la apuntó',
          momento       ENUM('servicio','cierre') NOT NULL DEFAULT 'servicio',
          material      TEXT         NULL COMMENT 'material gastado en texto libre; vacío si solo trae medicación',
          cliente_id    CHAR(36)     NULL DEFAULT NULL COMMENT 'UUID del móvil: idempotencia de la cola sin red',
          apuntado_at   DATETIME     NOT NULL COMMENT 'UTC; el reloj del móvil si es creíble, si no la llegada',
          editado_at    DATETIME     NULL DEFAULT NULL COMMENT 'UTC; última corrección del texto',
          editado_por   INT UNSIGNED NULL DEFAULT NULL,
          created_at    DATETIME     NOT NULL COMMENT 'UTC; llegada al servidor',
          PRIMARY KEY (id),
          UNIQUE KEY uq_gasto_tanda_cliente (asignacion_id, cliente_id),
          CONSTRAINT fk_gasto_tanda_asignacion FOREIGN KEY (asignacion_id)
            REFERENCES asignaciones_libres (id) ON DELETE CASCADE,
          CONSTRAINT fk_gasto_tanda_usuario FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
          CONSTRAINT fk_gasto_tanda_editor  FOREIGN KEY (editado_por) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Una línea quitada no se borra: se marca y su `uso` se devuelve con un
      // `ajuste` enlazado (`ajuste_id`), como todo en la medicación.
      await query(`
        CREATE TABLE IF NOT EXISTS asignacion_medicacion (
          id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
          tanda_id       INT UNSIGNED NOT NULL,
          lote_id        INT UNSIGNED NOT NULL,
          medicamento_id INT UNSIGNED NOT NULL,
          caducidad      DATE         NULL DEFAULT NULL COMMENT 'la del lote al marcarlo: lo que vio quien lo apuntó',
          cantidad       INT UNSIGNED NOT NULL,
          movimiento_id  INT UNSIGNED NOT NULL COMMENT 'el uso de medicacion_movimientos',
          quitada_at     DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          quitada_por    INT UNSIGNED NULL DEFAULT NULL,
          ajuste_id      INT UNSIGNED NULL DEFAULT NULL COMMENT 'el ajuste que devolvió el uso al quitarla',
          created_at     DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_asig_med_tanda (tanda_id),
          CONSTRAINT fk_asig_med_tanda FOREIGN KEY (tanda_id)
            REFERENCES asignacion_gasto_tandas (id) ON DELETE CASCADE,
          CONSTRAINT fk_asig_med_lote FOREIGN KEY (lote_id) REFERENCES medicacion_lotes (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_med_medicamento FOREIGN KEY (medicamento_id) REFERENCES medicamentos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_med_movimiento FOREIGN KEY (movimiento_id) REFERENCES medicacion_movimientos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_med_ajuste FOREIGN KEY (ajuste_id) REFERENCES medicacion_movimientos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_med_quitada FOREIGN KEY (quitada_por) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    },
  },
  // v68 — Botiquines (MAPA_CODIGO.md §2.15). Un botiquín tiene stock propio
  // (suma de `botiquin_movimientos` por lote del almacén). Cargarlo es un
  // traspaso: `salida_botiquin` en el almacén + `carga` en el botiquín,
  // enlazados. Una tanda de gasto tiene un solo origen: `botiquin_id` NULL =
  // ambulancia (como en la v67).
  {
    version: 68,
    name: 'v68_botiquines',
    description: 'Botiquines con stock propio, asignados a las ambulancias, y origen del gasto',
    async run() {
      const motor = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
      await query(`
        CREATE TABLE IF NOT EXISTS botiquines (
          id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
          nombre     VARCHAR(100) NOT NULL,
          notas      VARCHAR(255) NULL DEFAULT NULL,
          activo     TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '0 = retirado',
          created_by INT UNSIGNED NULL DEFAULT NULL,
          created_at DATETIME     NOT NULL COMMENT 'UTC',
          updated_at DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_botiquin_nombre (nombre),
          CONSTRAINT fk_botiquin_creador FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
        ) ${motor}`);

      await query(`
        CREATE TABLE IF NOT EXISTS asignacion_botiquines (
          id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
          asignacion_id INT UNSIGNED NOT NULL,
          botiquin_id   INT UNSIGNED NOT NULL,
          asignado_por  INT UNSIGNED NULL DEFAULT NULL,
          created_at    DATETIME     NOT NULL COMMENT 'UTC',
          repuesto_at   DATETIME     NULL DEFAULT NULL COMMENT 'UTC; marca de Reposición',
          repuesto_por  INT UNSIGNED NULL DEFAULT NULL,
          descartado    TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = se descartó la reposición',
          PRIMARY KEY (id),
          UNIQUE KEY uq_asig_botiquin (asignacion_id, botiquin_id),
          INDEX idx_asig_botiquin_botiquin (botiquin_id),
          INDEX idx_asig_botiquin_repuesto (repuesto_at),
          CONSTRAINT fk_asig_botiquin_asignacion FOREIGN KEY (asignacion_id)
            REFERENCES asignaciones_libres (id) ON DELETE CASCADE,
          CONSTRAINT fk_asig_botiquin_botiquin FOREIGN KEY (botiquin_id)
            REFERENCES botiquines (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_botiquin_asignador FOREIGN KEY (asignado_por) REFERENCES users (id) ON DELETE SET NULL,
          CONSTRAINT fk_asig_botiquin_repuesto FOREIGN KEY (repuesto_por) REFERENCES users (id) ON DELETE SET NULL
        ) ${motor}`);

      // El ENUM del almacén crece (mismo orden, al final) antes de que
      // botiquin_movimientos enlace con sus movimientos.
      await query(`ALTER TABLE material_movimientos MODIFY COLUMN tipo
        ENUM('entrada','salida_ambulancia','salida_otros','descarte','ajuste','salida_botiquin','devolucion_botiquin') NOT NULL`);
      await ensureColumn('material_movimientos', 'botiquin_id',
        `ALTER TABLE material_movimientos
           ADD COLUMN botiquin_id INT UNSIGNED NULL DEFAULT NULL AFTER vehicle_id,
           ADD INDEX idx_material_mov_botiquin (botiquin_id),
           ADD CONSTRAINT fk_material_mov_botiquin FOREIGN KEY (botiquin_id) REFERENCES botiquines (id) ON DELETE RESTRICT`);

      await query(`
        CREATE TABLE IF NOT EXISTS botiquin_movimientos (
          id                     INT UNSIGNED NOT NULL AUTO_INCREMENT,
          botiquin_id            INT UNSIGNED NOT NULL,
          lote_id                INT UNSIGNED NOT NULL,
          tipo                   ENUM('carga','devolucion','descarte','uso','ajuste') NOT NULL,
          cantidad               INT          NOT NULL COMMENT 'Con signo: + entra, - sale',
          material_movimiento_id INT UNSIGNED NULL DEFAULT NULL COMMENT 'la otra mitad de carga/devolución en el almacén',
          asignacion_id          INT UNSIGNED NULL DEFAULT NULL COMMENT 'uso: la asignación donde se gastó',
          relacionado_id         INT UNSIGNED NULL DEFAULT NULL COMMENT 'el uso que devuelve un ajuste de gasto quitado',
          notas                  VARCHAR(255) NULL DEFAULT NULL,
          user_id                INT UNSIGNED NULL DEFAULT NULL,
          fecha                  DATETIME     NOT NULL COMMENT 'UTC',
          created_at             DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_botiquin_mov_lote (botiquin_id, lote_id),
          INDEX idx_botiquin_mov_fecha (botiquin_id, fecha),
          INDEX idx_botiquin_mov_asignacion (asignacion_id),
          CONSTRAINT fk_botiquin_mov_botiquin FOREIGN KEY (botiquin_id) REFERENCES botiquines (id) ON DELETE RESTRICT,
          CONSTRAINT fk_botiquin_mov_lote FOREIGN KEY (lote_id) REFERENCES material_lotes (id) ON DELETE RESTRICT,
          CONSTRAINT fk_botiquin_mov_material FOREIGN KEY (material_movimiento_id)
            REFERENCES material_movimientos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_botiquin_mov_asignacion FOREIGN KEY (asignacion_id)
            REFERENCES asignaciones_libres (id) ON DELETE SET NULL,
          CONSTRAINT fk_botiquin_mov_usuario FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
        ) ${motor}`);

      await ensureColumn('asignacion_gasto_tandas', 'botiquin_id',
        `ALTER TABLE asignacion_gasto_tandas
           ADD COLUMN botiquin_id INT UNSIGNED NULL DEFAULT NULL COMMENT 'NULL = de la ambulancia (v68)' AFTER momento,
           ADD CONSTRAINT fk_gasto_tanda_botiquin FOREIGN KEY (botiquin_id) REFERENCES botiquines (id) ON DELETE RESTRICT`);

      await query(`
        CREATE TABLE IF NOT EXISTS asignacion_botiquin_material (
          id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
          tanda_id      INT UNSIGNED NOT NULL,
          botiquin_id   INT UNSIGNED NOT NULL,
          lote_id       INT UNSIGNED NOT NULL,
          producto_id   INT UNSIGNED NOT NULL,
          caducidad     DATE         NULL DEFAULT NULL COMMENT 'la del lote al marcarlo',
          cantidad      INT UNSIGNED NOT NULL,
          movimiento_id INT UNSIGNED NOT NULL COMMENT 'el uso de botiquin_movimientos',
          quitada_at    DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          quitada_por   INT UNSIGNED NULL DEFAULT NULL,
          ajuste_id     INT UNSIGNED NULL DEFAULT NULL COMMENT 'el ajuste que devolvió el uso al quitarla',
          created_at    DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_asig_botmat_tanda (tanda_id),
          CONSTRAINT fk_asig_botmat_tanda FOREIGN KEY (tanda_id)
            REFERENCES asignacion_gasto_tandas (id) ON DELETE CASCADE,
          CONSTRAINT fk_asig_botmat_botiquin FOREIGN KEY (botiquin_id) REFERENCES botiquines (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_botmat_lote FOREIGN KEY (lote_id) REFERENCES material_lotes (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_botmat_producto FOREIGN KEY (producto_id) REFERENCES material_productos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_botmat_movimiento FOREIGN KEY (movimiento_id)
            REFERENCES botiquin_movimientos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_botmat_ajuste FOREIGN KEY (ajuste_id)
            REFERENCES botiquin_movimientos (id) ON DELETE RESTRICT,
          CONSTRAINT fk_asig_botmat_quitada FOREIGN KEY (quitada_por) REFERENCES users (id) ON DELETE SET NULL
        ) ${motor}`);

      // Permiso: se reparte solo si ningún rol lo tiene aún (trampa de v4/v10).
      for (const [nombre, descripcion] of PERMISOS_V68) {
        await query('INSERT IGNORE INTO permissions (nombre, descripcion) VALUES (?, ?)', [nombre, descripcion]);
      }
      for (const [permiso, roles] of Object.entries(REPARTO_V68)) {
        const [ya] = await query(
          `SELECT COUNT(*) AS c FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
            WHERE p.nombre = ?`, [permiso]);
        if (Number(ya[0]?.c) > 0) continue;
        await query(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.nombre = ?
            WHERE r.nombre IN (${roles.map(() => '?').join(',')})`, [permiso, ...roles]);
      }
      await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                   SELECT r.id, p.id FROM roles r, permissions p
                    WHERE r.nombre = 'superadmin' AND p.nombre = 'gestionar_botiquines'`);
    },
  },
  // Presupuestos y clientes (§2.17). Numeración en `presupuesto_contadores`
  // (una fila por año: `ultimo` y `max_usado`); una ficha de cliente por
  // documento; el presupuesto lleva su COPIA del cliente y de la empresa. Los
  // importes son DECIMAL; las fechas-hora, UTC con ahora(). Solo añade.
  {
    version: 69,
    name: 'v69_presupuestos',
    description: 'Presupuestos: contadores, clientes, presupuestos, líneas, ajustes y permiso gestionar_presupuestos',
    async run() {
      await query(`
        CREATE TABLE IF NOT EXISTS presupuesto_contadores (
          anio       SMALLINT UNSIGNED NOT NULL,
          ultimo     INT UNSIGNED NOT NULL COMMENT 'el último número dado o indicado a mano',
          max_usado  INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'el mayor que la app ha dado de verdad: el contador nunca baja de aquí',
          updated_by INT UNSIGNED NULL DEFAULT NULL,
          updated_at DATETIME NOT NULL COMMENT 'UTC',
          PRIMARY KEY (anio),
          CONSTRAINT fk_pre_contador_usuario FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`
        CREATE TABLE IF NOT EXISTS clientes (
          id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
          tipo_documento       ENUM('cif','dni') NOT NULL,
          documento            VARCHAR(20)  NOT NULL COMMENT 'normalizado: mayúsculas, sin espacios, puntos, guiones ni barras',
          documento_extranjero TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = solo formato genérico, sin letra de control',
          razon_social         VARCHAR(200) NOT NULL COMMENT 'persona: nombre y apellidos',
          direccion            VARCHAR(300) NULL DEFAULT NULL,
          web                  VARCHAR(150) NULL DEFAULT NULL,
          contacto             VARCHAR(150) NULL DEFAULT NULL COMMENT 'dato de contacto: lo vacía la retención',
          cargo                VARCHAR(150) NULL DEFAULT NULL COMMENT 'dato de contacto: lo vacía la retención',
          email                VARCHAR(150) NULL DEFAULT NULL COMMENT 'dato de contacto: lo vacía la retención',
          telefono             VARCHAR(40)  NULL DEFAULT NULL COMMENT 'dato de contacto: lo vacía la retención',
          notas                VARCHAR(500) NULL DEFAULT NULL,
          ultimo_uso_at        DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          anonimizado_at       DATETIME     NULL DEFAULT NULL COMMENT 'UTC; se vacía al volver a guardar contacto',
          created_by           INT UNSIGNED NULL DEFAULT NULL,
          updated_by           INT UNSIGNED NULL DEFAULT NULL,
          created_at           DATETIME     NOT NULL COMMENT 'UTC',
          updated_at           DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          UNIQUE KEY uq_cliente_documento (documento),
          INDEX idx_cliente_razon (razon_social),
          CONSTRAINT fk_cliente_creador FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
          CONSTRAINT fk_cliente_editor  FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`
        CREATE TABLE IF NOT EXISTS presupuestos (
          id                           INT UNSIGNED NOT NULL AUTO_INCREMENT,
          anio                         SMALLINT UNSIGNED NOT NULL,
          numero                       INT UNSIGNED NOT NULL,
          estado                       ENUM('borrador','enviado','aceptado','rechazado') NOT NULL DEFAULT 'borrador',
          fecha                        DATE NOT NULL,
          validez_dias                 SMALLINT UNSIGNED NOT NULL DEFAULT 7,
          valido_hasta                 DATE NOT NULL,
          cliente_id                   INT UNSIGNED NULL DEFAULT NULL,
          cliente_tipo_documento       ENUM('cif','dni') NOT NULL COMMENT 'copia del cliente: el PDF sale de aquí',
          cliente_documento            VARCHAR(20)  NOT NULL,
          cliente_documento_extranjero TINYINT(1)   NOT NULL DEFAULT 0,
          cliente_nombre               VARCHAR(200) NOT NULL,
          cliente_direccion            VARCHAR(300) NULL DEFAULT NULL,
          cliente_contacto             VARCHAR(150) NULL DEFAULT NULL COMMENT 'contacto: lo vacía la retención',
          cliente_cargo                VARCHAR(150) NULL DEFAULT NULL COMMENT 'contacto: lo vacía la retención',
          cliente_email                VARCHAR(150) NULL DEFAULT NULL COMMENT 'contacto: lo vacía la retención',
          cliente_telefono             VARCHAR(40)  NULL DEFAULT NULL COMMENT 'contacto: lo vacía la retención',
          cliente_web                  VARCHAR(150) NULL DEFAULT NULL,
          servicio                     VARCHAR(200) NULL DEFAULT NULL,
          lugar                        VARCHAR(200) NULL DEFAULT NULL,
          servicio_fecha               DATE NULL DEFAULT NULL,
          servicio_fecha_fin           DATE NULL DEFAULT NULL,
          servicio_horario             VARCHAR(60)  NULL DEFAULT NULL,
          descripcion                  TEXT NULL,
          iva_porcentaje               DECIMAL(5,2) NULL DEFAULT NULL COMMENT 'NULL = exento',
          base                         DECIMAL(12,2) NOT NULL,
          cuota_iva                    DECIMAL(12,2) NOT NULL,
          total                        DECIMAL(12,2) NOT NULL,
          pago_cuando                  VARCHAR(200) NULL DEFAULT NULL,
          condiciones                  JSON NOT NULL,
          emisor                       JSON NOT NULL COMMENT 'copia de presupuesto_ajustes al crear y en cada guardado en borrador',
          enviado_at                   DATETIME NULL DEFAULT NULL COMMENT 'UTC',
          cerrado_at                   DATETIME NULL DEFAULT NULL COMMENT 'UTC; al aceptar o rechazar',
          anonimizado_at               DATETIME NULL DEFAULT NULL COMMENT 'UTC; contacto vaciado por la retención',
          created_by                   INT UNSIGNED NULL DEFAULT NULL,
          updated_by                   INT UNSIGNED NULL DEFAULT NULL,
          created_at                   DATETIME NOT NULL COMMENT 'UTC',
          updated_at                   DATETIME NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          UNIQUE KEY uq_presupuesto_numero (anio, numero),
          INDEX idx_presupuesto_estado (estado, valido_hasta),
          INDEX idx_presupuesto_cliente (cliente_id),
          INDEX idx_presupuesto_fecha (fecha),
          INDEX idx_presupuesto_nombre (cliente_nombre),
          CONSTRAINT fk_presupuesto_cliente FOREIGN KEY (cliente_id) REFERENCES clientes (id) ON DELETE RESTRICT,
          CONSTRAINT fk_presupuesto_creador FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
          CONSTRAINT fk_presupuesto_editor  FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`
        CREATE TABLE IF NOT EXISTS presupuesto_lineas (
          id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
          presupuesto_id INT UNSIGNED NOT NULL,
          orden          SMALLINT UNSIGNED NOT NULL,
          concepto       VARCHAR(200) NOT NULL,
          detalle        TEXT NULL,
          unidades       DECIMAL(10,2) NULL DEFAULT NULL,
          horas          DECIMAL(10,2) NULL DEFAULT NULL,
          importe        DECIMAL(12,2) NOT NULL,
          PRIMARY KEY (id),
          INDEX idx_pre_linea_orden (presupuesto_id, orden),
          CONSTRAINT fk_pre_linea_presupuesto FOREIGN KEY (presupuesto_id) REFERENCES presupuestos (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`
        CREATE TABLE IF NOT EXISTS presupuesto_ajustes (
          id                  TINYINT UNSIGNED NOT NULL,
          empresa_nombre      VARCHAR(200) NOT NULL,
          empresa_cif         VARCHAR(20)  NULL DEFAULT NULL,
          empresa_direccion   VARCHAR(300) NULL DEFAULT NULL,
          empresa_email       VARCHAR(150) NULL DEFAULT NULL,
          empresa_telefono    VARCHAR(40)  NULL DEFAULT NULL,
          empresa_web         VARCHAR(150) NULL DEFAULT NULL,
          pago_medio          VARCHAR(100) NULL DEFAULT NULL,
          pago_banco          VARCHAR(100) NULL DEFAULT NULL,
          pago_iban           VARCHAR(40)  NULL DEFAULT NULL,
          pago_titular        VARCHAR(200) NULL DEFAULT NULL,
          pago_cuando         VARCHAR(200) NULL DEFAULT NULL,
          validez_dias        SMALLINT UNSIGNED NOT NULL DEFAULT 7,
          condiciones_defecto JSON NOT NULL,
          updated_by          INT UNSIGNED NULL DEFAULT NULL,
          updated_at          DATETIME NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          CONSTRAINT fk_pre_ajustes_usuario FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Una sola fila (id 1). CIF y dirección, vacíos: el PDF no los pinta
      // hasta que alguien los complete en Ajustes. Sin contador sembrado.
      await query(
        `INSERT IGNORE INTO presupuesto_ajustes
           (id, empresa_nombre, empresa_cif, empresa_direccion, empresa_email, empresa_telefono, empresa_web,
            pago_medio, pago_banco, pago_iban, pago_titular, pago_cuando, validez_dias, condiciones_defecto, updated_at)
         VALUES (1, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 7, ?, ?)`,
        ['VAP Servicios Sanitarios S.L.U.', 'info@vapss.net', '626 704 054', 'vapss.net',
         'Transferencia bancaria', 'BBVA', 'ES68 0182 2256 3902 0157 7900', 'VAP Servicios Sanitarios S.L.U.',
         'Por adelantado, en un único pago', JSON.stringify(CONDICIONES_V69), ahoraUtc()]);

      // Permiso: como la v55, solo si ningún rol lo tiene aún (no resucita un revocado)
      for (const [nombre, descripcion] of PERMISOS_V69) {
        await query('INSERT IGNORE INTO permissions (nombre, descripcion) VALUES (?, ?)', [nombre, descripcion]);
      }
      for (const [permiso, roles] of Object.entries(REPARTO_V69)) {
        const [ya] = await query(
          `SELECT COUNT(*) AS c FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
            WHERE p.nombre = ?`, [permiso]);
        if (Number(ya[0]?.c) > 0) continue;
        // El superadmin pasa por código; su fila es para que /admin lo pinte entero.
        const conSuperadmin = [...roles, 'superadmin'];
        await query(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM permissions p JOIN roles r ON r.nombre IN (${conSuperadmin.map(() => '?').join(',')})
            WHERE p.nombre = ?`, [...conSuperadmin, permiso]);
      }
    },
  },
  // Presupuestos, fase 2 (§2.17): el trabajo que nace de un presupuesto aceptado
  // guarda su enlace. Solo la ve la administración (lo recorta el controlador).
  // Va entre la v69 y la v71: el runner aplica por nombre, el orden del array no importa.
  {
    version: 70,
    name: 'v70_trabajos_presupuesto',
    description: 'trabajos.presupuesto_id: enlace del trabajo con el presupuesto que lo originó',
    async run() {
      await ensureColumn('trabajos', 'presupuesto_id',
        `ALTER TABLE trabajos
           ADD COLUMN presupuesto_id INT UNSIGNED NULL DEFAULT NULL,
           ADD INDEX idx_trabajo_presupuesto (presupuesto_id),
           ADD CONSTRAINT fk_trabajo_presupuesto FOREIGN KEY (presupuesto_id) REFERENCES presupuestos (id) ON DELETE SET NULL`);
    },
  },
  // Postulantes (§2.16): los CV que llegan a rrhh@ se copian a la BD (cuerpo y
  // adjuntos en MEDIUMBLOB, nunca en uploads/) y se anonimizan a los 9 meses.
  // Estas tres tablas quedan FUERA del backup de Drive (scripts/backup).
  {
    version: 71,
    name: 'v71_postulantes',
    description: 'Postulantes: CV del buzón de RRHH (candidatos, adjuntos, estado del buzón) y permiso ver_postulantes',
    async run() {
      const estados = POSTULANTE_ESTADOS.map(e => `'${e}'`).join(',');
      await query(`
        CREATE TABLE IF NOT EXISTS postulantes (
          id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
          message_id_hash      CHAR(64)     NOT NULL COMMENT 'SHA-256 del Message-ID; se queda tras anonimizar',
          imap_uidvalidity     BIGINT UNSIGNED NULL DEFAULT NULL,
          imap_uid             INT UNSIGNED NULL DEFAULT NULL,
          remitente            VARCHAR(190) NULL DEFAULT NULL COMMENT 'From',
          nombre               VARCHAR(150) NOT NULL COMMENT '«Anonimizado» tras anonimizar',
          email                VARCHAR(190) NULL DEFAULT NULL COMMENT 'Reply-To o From',
          telefono             VARCHAR(30)  NULL DEFAULT NULL COMMENT 'heurístico',
          nombre_origen        ENUM('cv','correo','manual') NULL DEFAULT NULL COMMENT 'de dónde salió el nombre',
          email_origen         ENUM('cv','correo','manual') NULL DEFAULT NULL COMMENT 'de dónde salió el email',
          telefono_origen      ENUM('cv','correo','manual') NULL DEFAULT NULL COMMENT 'de dónde salió el teléfono',
          asunto               VARCHAR(255) NULL DEFAULT NULL,
          cuerpo               MEDIUMTEXT   NULL DEFAULT NULL COMMENT 'solo texto, hasta 100 000 caracteres',
          recibido_at          DATETIME     NOT NULL COMMENT 'UTC; fecha del correo',
          estado               ENUM(${estados}) NOT NULL DEFAULT 'nuevo',
          notas                TEXT         NULL DEFAULT NULL,
          adjuntos_descartados TINYINT UNSIGNED NOT NULL DEFAULT 0,
          aviso                VARCHAR(40)  NULL DEFAULT NULL COMMENT 'correo_demasiado_grande',
          estado_por           INT UNSIGNED NULL DEFAULT NULL,
          estado_at            DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          anonimizado_at       DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          created_at           DATETIME     NOT NULL COMMENT 'UTC',
          updated_at           DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          UNIQUE KEY uq_postulante_msg (message_id_hash),
          INDEX idx_postulante_estado_fecha (estado, recibido_at),
          INDEX idx_postulante_recibido (recibido_at),
          INDEX idx_postulante_anon (anonimizado_at, recibido_at),
          CONSTRAINT fk_postulante_estado_por FOREIGN KEY (estado_por) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await query(`
        CREATE TABLE IF NOT EXISTS postulante_adjuntos (
          id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
          postulante_id  INT UNSIGNED NOT NULL,
          nombre_fichero VARCHAR(255) NOT NULL,
          tipo           ENUM('pdf','doc','docx') NOT NULL,
          tamano         INT UNSIGNED NOT NULL,
          contenido      MEDIUMBLOB   NOT NULL,
          texto          MEDIUMTEXT   NULL DEFAULT NULL COMMENT 'texto sacado del CV (≤ 50 000 car.); no sale por la API',
          created_at     DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_postulante_adj (postulante_id),
          CONSTRAINT fk_postulante_adj FOREIGN KEY (postulante_id) REFERENCES postulantes (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await query(`
        CREATE TABLE IF NOT EXISTS postulantes_buzon (
          carpeta          VARCHAR(100) NOT NULL,
          uidvalidity      BIGINT UNSIGNED NULL DEFAULT NULL,
          ultimo_uid       INT UNSIGNED NOT NULL DEFAULT 0,
          ultima_pasada_at DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          ultimo_ok_at     DATETIME     NULL DEFAULT NULL COMMENT 'UTC',
          ultimo_error     VARCHAR(300) NULL DEFAULT NULL,
          ultimo_resumen   JSON         NULL DEFAULT NULL,
          PRIMARY KEY (carpeta)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Avisos de «este dato está mal sacado»: el registro con el que se
      // ajustan las reglas de postulantes.utils.js. Se borra al anonimizar.
      await query(`
        CREATE TABLE IF NOT EXISTS postulante_correcciones (
          id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
          postulante_id  INT UNSIGNED NOT NULL,
          campo          ENUM('nombre','email','telefono','otro') NOT NULL,
          valor_extraido VARCHAR(255) NULL DEFAULT NULL COMMENT 'lo que sacó la app',
          valor_correcto VARCHAR(255) NULL DEFAULT NULL COMMENT 'lo que debía ser',
          origen         ENUM('cv','correo','manual') NULL DEFAULT NULL COMMENT 'de dónde había salido valor_extraido',
          motivo         TEXT         NOT NULL,
          revisada       TINYINT(1)   NOT NULL DEFAULT 0,
          created_by     INT UNSIGNED NULL DEFAULT NULL,
          created_at     DATETIME     NOT NULL COMMENT 'UTC',
          PRIMARY KEY (id),
          INDEX idx_postulante_corr_revisada (revisada, created_at),
          INDEX idx_postulante_corr_post (postulante_id),
          CONSTRAINT fk_postulante_corr_post FOREIGN KEY (postulante_id) REFERENCES postulantes (id) ON DELETE CASCADE,
          CONSTRAINT fk_postulante_corr_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      // Permiso: reparto solo si ningún rol lo tiene aún (no resucitar lo que
      // alguien revoque a mano) y fila explícita del superadmin (§6.4).
      for (const [nombre, descripcion] of PERMISOS_V71) {
        await query('INSERT IGNORE INTO permissions (nombre, descripcion) VALUES (?, ?)', [nombre, descripcion]);
      }
      for (const [permiso, roles] of Object.entries(REPARTO_V71)) {
        const [ya] = await query(
          `SELECT COUNT(*) AS c FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
            WHERE p.nombre = ?`, [permiso]);
        if (Number(ya[0]?.c) > 0) continue;
        await query(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.nombre = ?
            WHERE r.nombre IN (${roles.map(() => '?').join(',')})`, [permiso, ...roles]);
      }
      await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                   SELECT r.id, p.id FROM roles r, permissions p
                    WHERE r.nombre = 'superadmin' AND p.nombre = 'ver_postulantes'`);
    },
  },
  // Postulantes (§2.16): perfil (TES / enfermería / medicina) y carnet de
  // conducir sacados del CV, con su origen como nombre/email/teléfono, y los
  // dos campos nuevos en el ENUM de las correcciones. Solo añade columnas.
  {
    version: 72,
    name: 'v72_postulantes_perfil',
    description: 'Postulantes: perfil y carnet de conducir sacados del CV, y corregibles',
    async run() {
      const origen = "ENUM('cv','correo','manual') NULL DEFAULT NULL";
      await ensureColumn('postulantes', 'perfil', `ALTER TABLE postulantes
        ADD COLUMN perfil ENUM('tes','enfermeria','medicina') NULL DEFAULT NULL
        COMMENT 'NULL = sin clasificar' AFTER telefono_origen`);
      await ensureColumn('postulantes', 'perfil_origen', `ALTER TABLE postulantes
        ADD COLUMN perfil_origen ${origen} COMMENT 'de dónde salió el perfil' AFTER perfil`);
      await ensureColumn('postulantes', 'carnet', `ALTER TABLE postulantes
        ADD COLUMN carnet TINYINT(1) NULL DEFAULT NULL COMMENT '1 tiene, 0 no tiene, NULL no consta' AFTER perfil_origen`);
      await ensureColumn('postulantes', 'carnet_tipos', `ALTER TABLE postulantes
        ADD COLUMN carnet_tipos VARCHAR(60) NULL DEFAULT NULL COMMENT 'B,C1,BTP… separados por comas' AFTER carnet`);
      await ensureColumn('postulantes', 'carnet_origen', `ALTER TABLE postulantes
        ADD COLUMN carnet_origen ${origen} COMMENT 'de dónde salió el carnet' AFTER carnet_tipos`);
      await ensureIndex('postulantes', 'idx_postulante_perfil',
        'ALTER TABLE postulantes ADD INDEX idx_postulante_perfil (perfil)');
      // Ampliar un ENUM con valores nuevos al final no reescribe lo que hay.
      await query(`ALTER TABLE postulante_correcciones
        MODIFY COLUMN campo ENUM('nombre','email','telefono','otro','perfil','carnet') NOT NULL`);
    },
  },
  // Presupuestos (§2.17): cada presupuesto lleva uno de los dos logos. Solo cambia
  // la imagen; el emisor y la numeración PR por año son los mismos. Los que ya
  // existen quedan con el de VAPSS (DEFAULT).
  {
    version: 73,
    name: 'v73_presupuestos_logo',
    description: 'presupuestos.logo: logo del PDF (vapss o viana), mismo emisor y misma numeración',
    async run() {
      const logos = PRESUPUESTO_LOGOS.map(l => `'${l}'`).join(',');
      await ensureColumn('presupuestos', 'logo',
        `ALTER TABLE presupuestos ADD COLUMN logo ENUM(${logos}) NOT NULL DEFAULT '${PRESUPUESTO_LOGO_DEFECTO}' AFTER emisor`);
    },
  },
  // Trabajos de pruebas o formación (§2.7, §6.2): se hacen como uno real (fotos,
  // fichajes, cierre) para enseñar a gente nueva, pero no cuentan en el informe
  // mensual (ni horas, ni puntualidad, ni flota). Los que ya existen, reales.
  {
    version: 74,
    name: 'v74_trabajo_formacion',
    description: 'trabajos.formacion: trabajo de pruebas/formación, fuera del informe de horas',
    async run() {
      await ensureColumn('trabajos', 'formacion',
        `ALTER TABLE trabajos
           ADD COLUMN formacion TINYINT(1) NOT NULL DEFAULT 0
             COMMENT 'Pruebas/formación: no cuenta en el informe (v74)' AFTER coordinador_como_conductor`);
    },
  },
  // Teléfono de contacto del servicio o del paciente (§6.2). Va como v75 porque
  // la v74 (trabajos.formacion) estaba en curso en otra sesión: son
  // independientes, el orden entre ellas da igual.
  {
    version: 75,
    name: 'v75_trabajo_telefono_contacto',
    description: 'trabajos.telefono_contacto: teléfono de quien gestiona el evento o del paciente',
    async run() {
      await ensureColumn('trabajos', 'telefono_contacto',
        `ALTER TABLE trabajos
           ADD COLUMN telefono_contacto VARCHAR(30) NULL DEFAULT NULL
             COMMENT 'Contacto del servicio o del paciente (v75)' AFTER ubicacion_url`);
    },
  },
  // La VIR y la SVA (V.A.L.) no llevan la revisión de material (§6.1). Marca por
  // vehículo: el alias solo se mira aquí, una vez; luego manda la casilla de
  // «Editar vehículo». Si otra sesión ya cogió la v76, renumerar.
  {
    version: 76,
    name: 'v76_vehiculo_revision_material',
    description: 'vehicles.revision_material: la VIR y la SVA no llevan la revisión de material',
    async run() {
      const nueva = await ensureColumn('vehicles', 'revision_material',
        `ALTER TABLE vehicles
           ADD COLUMN revision_material TINYINT(1) NOT NULL DEFAULT 1
             COMMENT '0 = sus asignaciones no piden la revisión de material (VIR, SVA) (v76)'
             AFTER aviso_mantenimiento_km`);
      if (!nueva) return;
      const [vehiculos] = await query(`SELECT id, alias FROM vehicles WHERE deleted_at IS NULL`);
      const marcados = vehiculos.filter(v => esVirSva(v.alias));
      for (const v of marcados) await query(`UPDATE vehicles SET revision_material = 0 WHERE id = ?`, [v.id]);
      logger.info(`Revisión de material: sin revisión (VIR/SVA): ${marcados.length ? marcados.map(v => v.alias).join(', ') : 'ninguno'}`);
    },
  },
  // Continuar sin fotos (§6.1): quién y cuándo se saltó las fotos de cada
  // momento, y el permiso para hacerlo. Solo añade. Si otra sesión ya cogió la
  // v77, renumerar.
  {
    version: 77,
    name: 'v77_omitir_fotos_vehiculo',
    description: 'asignaciones_libres: fotos omitidas (quién y cuándo) y permiso omitir_fotos_vehiculo',
    async run() {
      await ensureColumn('asignaciones_libres', 'fotos_inicio_omitidas_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN fotos_inicio_omitidas_at DATETIME NULL DEFAULT NULL
             COMMENT 'UTC. Se continuó sin las fotos de inicio (v77)'`);
      await ensureColumn('asignaciones_libres', 'fotos_inicio_omitidas_por',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN fotos_inicio_omitidas_por INT UNSIGNED NULL DEFAULT NULL,
           ADD CONSTRAINT fk_al_fotos_ini_omit FOREIGN KEY (fotos_inicio_omitidas_por)
             REFERENCES users(id) ON DELETE SET NULL`);
      await ensureColumn('asignaciones_libres', 'fotos_fin_omitidas_at',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN fotos_fin_omitidas_at DATETIME NULL DEFAULT NULL
             COMMENT 'UTC. Se cerró sin las fotos de fin (v77)'`);
      await ensureColumn('asignaciones_libres', 'fotos_fin_omitidas_por',
        `ALTER TABLE asignaciones_libres
           ADD COLUMN fotos_fin_omitidas_por INT UNSIGNED NULL DEFAULT NULL,
           ADD CONSTRAINT fk_al_fotos_fin_omit FOREIGN KEY (fotos_fin_omitidas_por)
             REFERENCES users(id) ON DELETE SET NULL`);

      // Permiso: reparto solo si ningún rol lo tiene aún (no resucitar lo que
      // alguien revoque a mano) y fila explícita del superadmin (§6.4).
      for (const [nombre, descripcion] of PERMISOS_V77) {
        await query('INSERT IGNORE INTO permissions (nombre, descripcion) VALUES (?, ?)', [nombre, descripcion]);
      }
      for (const [permiso, roles] of Object.entries(REPARTO_V77)) {
        const [ya] = await query(
          `SELECT COUNT(*) AS c FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
            WHERE p.nombre = ?`, [permiso]);
        if (Number(ya[0]?.c) > 0) continue;
        await query(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.nombre = ?
            WHERE r.nombre IN (${roles.map(() => '?').join(',')})`, [permiso, ...roles]);
      }
      await query(`INSERT IGNORE INTO role_permissions (role_id, permission_id)
                   SELECT r.id, p.id FROM roles r, permissions p
                    WHERE r.nombre = 'superadmin' AND p.nombre = 'omitir_fotos_vehiculo'`);
    },
  },
  {
    version: 78,
    name: 'v78_trabajo_fotos_opcionales',
    description: 'trabajos.fotos_opcionales: sus ambulancias se pueden iniciar y cerrar sin fotos',
    async run() {
      await ensureColumn('trabajos', 'fotos_opcionales',
        `ALTER TABLE trabajos
           ADD COLUMN fotos_opcionales TINYINT(1) NOT NULL DEFAULT 0
             COMMENT 'Quien opera sus ambulancias puede continuar sin fotos (v78)' AFTER formacion`);
    },
  },
];

// Las ubicaciones de la v64, en el orden en que se crean (y se enseñan).
const AMPULARIOS = ['Ampulario 1', 'Ampulario 2', 'Ampulario críticos 1', 'Ampulario críticos 2'];

// Los 13 flags que borra la v56 (todos menos `menu_chat`).
const FLAGS_RETIRADOS = [
  'menu_dashboard', 'menu_trabajos', 'menu_mis_trabajos', 'menu_asignaciones',
  'menu_mis_asignaciones', 'menu_vehiculos', 'menu_usuarios', 'menu_alertas',
  'menu_informes', 'menu_facturas', 'menu_almacen', 'menu_reposicion', 'menu_flota',
];

// Corte de la v48: lo cerrado antes de esta fecha (UTC) se da por repuesto.
// Es el día en que el cierre empezó a preguntar «¿Has gastado material?».
const REPOSICION_PENDIENTE_DESDE = '2026-11-19T00:00:00Z';

// ============================================================
// Runner
// ============================================================

/**
 * Migraciones escritas pero que AÚN NO se aplican en ningún entorno: una
 * migración destructiva que el backend anterior aún lee va en dos tandas
 * (tanda 1, el código que deja de usarlo; tanda 2, días después, sacarla de
 * esta lista y desplegar tras repetir en PRO el COUNT de lo que borra).
 * Mientras esté aquí, ninguna migración nueva puede depender de ella.
 *
 * Vacía desde el 2026-12-08: la v54 (retirar el modelo v25) y la v56 (retirar
 * los flags decididos) salieron de aquí en su tanda 2, con PRO a 0 filas v25
 * y sin PWA anteriores a 10.1.3 en el log. MAPA_CODIGO.md §5.
 */
const PENDIENTES_DE_TANDA = new Set();
const MIGRATIONS = TODAS_LAS_MIGRACIONES.filter(m => !PENDIENTES_DE_TANDA.has(m.name));

/**
 * Ejecuta las migraciones pendientes en orden.
 * No lanza: si una falla se registra a nivel error y se detiene la cadena,
 * pero el servidor sigue en pie para poder diagnosticar (health check y logs).
 *
 * @returns {Promise<{aplicadas: string[], fallida: string|null}>}
 */
async function runMigrations(lista = MIGRATIONS) {
  const aplicadas = [];

  try {
    await ensureLedger();
  } catch (err) {
    logger.error(`Migraciones: no se pudo crear/leer schema_migrations: ${err.message}`);
    return { aplicadas, fallida: 'schema_migrations' };
  }

  for (const migration of lista) {
    try {
      if (await isApplied(migration.name)) continue;

      await migration.run();
      await markApplied(migration.name);
      aplicadas.push(migration.name);
      logger.info(`Migración aplicada: ${migration.name} — ${migration.description}`);
    } catch (err) {
      // Se detiene la cadena: las siguientes pueden depender de esta.
      logger.error(
        `Migración FALLIDA: ${migration.name} — ${err.message}. ` +
        `El esquema puede estar incompleto; revisa los logs del backend.`,
        err.stack
      );
      return { aplicadas, fallida: migration.name };
    }
  }

  if (aplicadas.length === 0) {
    logger.info('Migraciones: esquema al día, nada que aplicar');
  }
  return { aplicadas, fallida: null };
}

module.exports = {
  runMigrations, MIGRATIONS, TODAS_LAS_MIGRACIONES, PENDIENTES_DE_TANDA, ensureColumn,
  REPARTO_V55, PERMISOS_V55, REPARTO_V68, PERMISOS_V68, REPARTO_V69, PERMISOS_V69, CONDICIONES_V69, REPARTO_V71, PERMISOS_V71,
  REPARTO_V77, PERMISOS_V77,
};
