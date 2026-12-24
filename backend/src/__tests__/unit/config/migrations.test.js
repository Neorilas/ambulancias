'use strict';

const { query, transaction } = require('../../../config/database');
const { runMigrations, MIGRATIONS, TODAS_LAS_MIGRACIONES, PENDIENTES_DE_TANDA, REPARTO_V55, PERMISOS_V55, REPARTO_V68, REPARTO_V69, PERMISOS_V69, REPARTO_V71, PERMISOS_V71, REPARTO_V77, PERMISOS_V77 } = require('../../../config/migrations');
const { PERMISOS_POR_ROL, V4 } = require('../../helpers/permisosPorRol');

const TODAS = MIGRATIONS.map(m => m.name);

/** Las columnas de v72 (perfil y carnet de postulantes), la última: los «no repite» las dan por hechas. */
const COLUMNAS_V72 = ['postulantes.perfil', 'postulantes.perfil_origen', 'postulantes.carnet',
                      'postulantes.carnet_tipos', 'postulantes.carnet_origen',
                      // v73 (logo del presupuesto) corre detrás
                      'presupuestos.logo',
                      // v74 (trabajo de formación) y v75 (teléfono de contacto) también
                      'trabajos.formacion', 'trabajos.telefono_contacto',
                      // v78 (fotos opcionales del trabajo) también
                      'trabajos.fotos_opcionales',
                      // v76 (revisión de material por vehículo) también
                      'vehicles.revision_material',
                      // v77 (fotos omitidas) también
                      'asignaciones_libres.fotos_inicio_omitidas_at', 'asignaciones_libres.fotos_inicio_omitidas_por',
                      'asignaciones_libres.fotos_fin_omitidas_at', 'asignaciones_libres.fotos_fin_omitidas_por'];
/** Las columnas de v58 (anonimización) y v59 (descartar en Reposición), que corren detrás de todas. */
const COLUMNAS_V58 = ['users.ultimo_acceso_at', 'users.baja_at', 'users.aviso_anonimizar_at',
                      'users.conservar_hasta', 'users.anonimizado_at',
                      'asignaciones_libres.material_descartado', 'asignacion_revisiones_material.descartado',
                      'asignaciones_libres.tramo_de', 'trabajos.trabajo_padre_id',
                      'asignaciones_libres.comprobaciones_fin', 'users.avisos_chat_todos',
                      'medicacion_ubicaciones.nombre', 'trabajos.coordinador_como_conductor',
                      'medicamentos.es_suero', 'trabajos.presupuesto_id',
                      // v68 corre la última
                      'material_movimientos.botiquin_id', 'asignacion_gasto_tandas.botiquin_id',
                      ...COLUMNAS_V72];
/** Las columnas de v37, para los tests de «no repite» que la ejecutan de paso. */
const COLUMNAS_V48 = ['asignaciones_libres.gasto_material', 'asignaciones_libres.material_repuesto_at',
                      'asignaciones_libres.material_repuesto_por',
                      // v50 corre detrás; para los «no repite» va con ellas
                      'asignaciones_libres.revision_material_exenta',
                      // v51 corre detrás de la v50
                      'asignacion_revisiones_material.repuesto_at', 'asignacion_revisiones_material.repuesto_por',
                      // v58 corre detrás de todas
                      ...COLUMNAS_V58];
const COLUMNAS_V43 = ['asignaciones_libres.solo_personal',
                      // v47 y v48 corren detrás; para los «no repite» van con ellas
                      'trabajos.aviso_cierre_olvidado_at', ...COLUMNAS_V48];
const COLUMNAS_V42 = ['trabajos.evento_inicio', 'trabajos.evento_fin', ...COLUMNAS_V43];
// v57 añade columnas: los tests de «no repite» de migraciones anteriores las dan por hechas.
const COLUMNAS_V57 = ['users.ultimo_acceso_at', 'refresh_tokens.rotado_a',
                      // v63 y v64 corren detrás de todas; para los «no repite» van aquí
                      'users.avisos_chat_todos', 'medicacion_ubicaciones.nombre',
                      'trabajos.coordinador_como_conductor', 'medicamentos.es_suero', 'trabajos.presupuesto_id',
                      'material_movimientos.botiquin_id', 'asignacion_gasto_tandas.botiquin_id',
                      ...COLUMNAS_V72];
const COLUMNAS_V37 = ['vehicles.km_proximo_mantenimiento', 'vehicle_revisiones.km', 'vehicle_revisiones.km_proximo',
                      // v38, v39 y v42 corren detrás; para los «no repite» van con ellas
                      'vehicles.aviso_mantenimiento_km', 'asignaciones_libres.horario_propio', ...COLUMNAS_V42];

/**
 * Reescrituras de FILA: las de v16 enlazan valores y un id. Las migraciones
 * posteriores pueden lanzar sus propios UPDATE de limpieza (v19), que van sin
 * parámetros y no tienen nada que ver con lo que miden los tests de v16.
 */
function reescrituras(updates) {
  // v47 marca con un instante los trabajos ya pendientes de cierre: tampoco
  // es de v16.
  return updates.filter(u => u.params.length > 0 && !u.sql.includes('aviso_cierre_olvidado_at'));
}

/** Todas las migraciones hasta `nombre` incluido, en el orden real del runner. */
function hasta(nombre) {
  return TODAS.slice(0, TODAS.indexOf(nombre) + 1);
}

/**
 * Simula la BD para el runner.
 * @param {string[]} aplicadas  nombres ya presentes en schema_migrations
 * @param {string[]} columnas   columnas existentes, en formato "tabla.columna"
 * @param {string[]} indices    índices existentes, en formato "tabla.indice"
 * @param {string[]} tablas     tablas existentes (para v16)
 * @param {object}   filas      filas por tabla que devuelve el SELECT de v16
 * @param {string[]} autoActualizan  columnas con ON UPDATE CURRENT_TIMESTAMP
 * @param {number}   permisosSembrados  filas en role_permissions
 * @param {boolean}  existeUser1 si users tiene el id 1
 * @param {object}   colaciones  collation por tabla (v40); sin dato, la que pone MySQL 8 por defecto
 * @param {number}   rolDePrueba id del rol test_rol_api sin usuarios (v40); null = no está
 * @param {object}   fks        v54: nombres de FK por 'tabla.columna'
 * @param {object}   indicesDeColumna  v54: índices de solo esa columna, por 'tabla.columna'
 * @param {object}   conteos    v54: filas por 'tabla' o con valor por 'tabla.columna'
 * @param {string[]} repartidos v55: permisos que algún rol ya tiene
 * @param {object}   faltanDeV4 v55: nº de permisos de v4 que tiene cada rol (por defecto 5)
 * @param {string}   fallarEn   fragmento de SQL que debe lanzar error
 */
function mockDb({
  aplicadas = [], columnas = [], indices = [], tablas = [], filas = {},
  fks = {}, indicesDeColumna = {}, conteos = {}, repartidos = [], faltanDeV4 = {},
  autoActualizan = [],
  permisosSembrados = 0, existeUser1 = false, colaciones = {}, rolDePrueba = null, fallarEn = null,
} = {}) {
  const ejecutadas = [];
  const ledger     = [...aplicadas];
  const updates    = [];

  // clearAllMocks no drena las colas de mockResolvedValueOnce: reset explícito
  query.mockReset();
  query.mockImplementation(async (sql, params = []) => {
    ejecutadas.push(sql);

    if (fallarEn && sql.includes(fallarEn)) throw new Error('fallo SQL simulado');

    // v40 mira la collation de la tabla antes de convertirla.
    if (sql.includes('TABLE_COLLATION')) {
      return [[{ collation: colaciones[params[0]] || 'utf8mb4_0900_ai_ci' }]];
    }
    if (sql.includes("r.nombre = 'test_rol_api'")) {
      return [rolDePrueba ? [{ id: rolDePrueba }] : []];
    }

    // v54: las FK y los índices de una columna, y los conteos de comprobación.
    // Antes de las ramas genéricas de information_schema de abajo.
    if (sql.includes('information_schema.KEY_COLUMN_USAGE')) {
      return [(fks[`${params[0]}.${params[1]}`] || []).map(nombre => ({ nombre }))];
    }
    if (sql.includes('information_schema.STATISTICS') && sql.includes('GROUP BY INDEX_NAME')) {
      return [(indicesDeColumna[`${params[0]}.${params[1]}`] || []).map(nombre => ({ nombre }))];
    }
    const conteo = sql.match(/^SELECT COUNT\(\*\) AS n FROM (\w+)(?: WHERE (\w+) IS NOT NULL)?/);
    if (conteo) {
      const clave = conteo[2] ? `${conteo[1]}.${conteo[2]}` : conteo[1];
      return [[{ n: conteos[clave] || 0 }]];
    }

    // v16 pregunta primero si la tabla existe, luego qué columnas DATETIME
    // tiene, lee las filas a corregir y las reescribe una a una.
    if (sql.includes('information_schema.TABLES')) {
      return [[{ c: tablas.includes(params[0]) ? 1 : 0 }]];
    }
    if (sql.includes('information_schema.COLUMNS') && sql.includes("DATA_TYPE = 'datetime'")) {
      const tabla = params[0];
      return [columnas
        .filter(c => c.startsWith(`${tabla}.`))
        .map(c => ({
          COLUMN_NAME: c.split('.')[1],
          EXTRA: autoActualizan.includes(c)
            ? 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP' : 'DEFAULT_GENERATED',
        }))];
    }
    if (/^SELECT id, .* FROM \w+ WHERE/.test(sql)) {
      const tabla = sql.match(/FROM (\w+) WHERE/)[1];
      return [filas[tabla] || []];
    }
    if (sql.startsWith('UPDATE ')) {
      updates.push({ sql, params });
      return [{ affectedRows: 1 }];
    }

    // v8 comprueba el ENUM de tipo_imagen por COLUMN_TYPE, sin parámetros.
    if (sql.includes('information_schema.COLUMNS') && sql.includes('COLUMN_TYPE LIKE')) {
      return [[{ c: columnas.includes('vehicle_images.tipo_imagen@nuevo') ? 1 : 0 }]];
    }
    if (sql.includes('information_schema.COLUMNS')) {
      const [tabla, columna] = params;
      return [[{ c: columnas.includes(`${tabla}.${columna}`) ? 1 : 0 }]];
    }
    if (sql.includes('information_schema.STATISTICS')) {
      const [tabla, indice] = params;
      return [[{ c: indices.includes(`${tabla}.${indice}`) ? 1 : 0 }]];
    }
    // v55: ¿algún rol tiene ya este permiso? (antes que la guarda genérica de v4/v10)
    if (sql.includes('JOIN permissions p ON p.id = rp.permission_id') && sql.includes('COUNT(*) AS c')) {
      return [[{ c: repartidos.includes(params[0]) ? 1 : 0 }]];
    }
    // v55: cuántos de los 5 de v4 tienen administrador y gestor
    if (sql.includes("WHERE r.nombre IN ('administrador','gestor') GROUP BY r.id")) {
      return [['administrador', 'gestor'].map(nombre => ({ nombre, n: faltanDeV4[nombre] ?? 5 }))];
    }
    if (sql.includes('COUNT(*) AS c FROM role_permissions')) {
      return [[{ c: permisosSembrados }]];
    }
    if (sql.includes('SELECT id FROM users WHERE id = 1')) {
      return [existeUser1 ? [{ id: 1 }] : []];
    }
    if (sql.startsWith('SELECT name FROM schema_migrations')) {
      return [ledger.includes(params[0]) ? [{ name: params[0] }] : []];
    }
    if (sql.startsWith('INSERT IGNORE INTO schema_migrations')) {
      ledger.push(params[0]);
      return [{ affectedRows: 1 }];
    }
    return [[]];
  });

  // v16 hace sus UPDATE dentro de una transacción; el conn simulado reenvía
  // al mismo manejador para que `updates` los recoja igual.
  transaction.mockReset();
  transaction.mockImplementation(async (cb) => cb({
    execute: (sql, params) => query(sql, params),
    query:   (sql, params) => query(sql, params),
  }));

  return { ejecutadas, ledger, updates };
}

describe('runMigrations', () => {
  it('crea la tabla de control antes de nada', async () => {
    const { ejecutadas } = mockDb();
    await runMigrations();
    expect(ejecutadas[0]).toContain('CREATE TABLE IF NOT EXISTS schema_migrations');
  });

  it('aplica todas las migraciones en una BD sin registrar y las apunta en el ledger', async () => {
    const { ledger } = mockDb();
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(TODAS);
    expect(ledger).toEqual(expect.arrayContaining(TODAS));
  });

  it('no reaplica las migraciones ya registradas', async () => {
    const { ejecutadas } = mockDb({ aplicadas: TODAS });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual([]);
    expect(ejecutadas.some(sql => sql.includes('ALTER TABLE'))).toBe(false);
    // v10 pisaría los flags del panel de superadmin si se reaplicara
    expect(ejecutadas.some(sql => sql.includes('UPDATE app_features'))).toBe(false);
  });

  it('sobre una BD vacía crea las 7 tablas que schema.sql no trae', async () => {
    // Motivo de este test: v2..v8 se aplicaron a mano en producción y durante
    // meses no estuvieron en el runner. Una BD nueva (PRE, local) arrancaba sin
    // ellas y la API devolvía 500 en cuanto se tocaba una asignación.
    const { ejecutadas } = mockDb();
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    const sql = ejecutadas.join('\n');
    for (const tabla of [
      'vehicle_revisiones', 'vehicle_incidencias', 'audit_logs', 'error_logs',
      'permissions', 'role_permissions', 'asignaciones_libres',
    ]) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${tabla}`);
    }
  });

  it('v17 crea push_subscriptions con el endpoint como clave única', async () => {
    // El UNIQUE sobre `endpoint` es lo que hace que volver a pulsar «Activar
    // avisos» en el mismo navegador actualice la fila en vez de duplicarla.
    const { ejecutadas } = mockDb();
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    const sql = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS push_subscriptions'));
    expect(sql).toBeDefined();
    expect(sql).toMatch(/UNIQUE KEY uq_push_endpoint \(endpoint\)/);
    // Al borrar un usuario se van sus suscripciones: si no, quedarían filas
    // apuntando a nadie y el JOIN de destinatarios las arrastraría.
    expect(sql).toMatch(/ON DELETE CASCADE/);
  });

  it('v17 se aplica sobre una base que venía de v16', async () => {
    const { ejecutadas, ledger } = mockDb({ aplicadas: hasta('v16_horas_a_utc') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(TODAS.slice(TODAS.indexOf('v17_push_subscriptions')));
    expect(ledger).toContain('v17_push_subscriptions');
    expect(ejecutadas.some(q => q.includes('push_subscriptions'))).toBe(true);
  });

  it('v18 + v19 dejan la columna con el nombre nuevo sobre una base que venía de v17', async () => {
    const { ejecutadas, ledger } = mockDb({ aplicadas: hasta('v17_push_subscriptions') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(TODAS.slice(TODAS.indexOf('v18_aviso_fotos_inicio_pendientes')));
    expect(ledger).toContain('v19_aviso_sin_iniciar');
    expect(ejecutadas.some(sql =>
      sql.includes('RENAME COLUMN aviso_fotos_pendientes_at TO aviso_sin_iniciar_at')
    )).toBe(true);
  });

  it('v19 no renombra nada si la base ya tiene el nombre nuevo', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v18_aviso_fotos_inicio_pendientes'),
      columnas:  ['asignaciones_libres.aviso_sin_iniciar_at'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(sql => sql.includes('RENAME COLUMN'))).toBe(false);
  });

  it('v19 borra las marcas que dejó v18, que querían decir otra cosa', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v18_aviso_fotos_inicio_pendientes') });
    await runMigrations();

    expect(ejecutadas.some(sql =>
      sql.includes('SET aviso_sin_iniciar_at = NULL')
    )).toBe(true);
  });

  it('v20 da de alta el flag del mapa de flota APAGADO', async () => {
    // Apagado a propósito: el flag no esconde el mapa al superadmin (no puede,
    // `isFeatureEnabled` y `requireFeature` le dan paso siempre), sino que lo
    // ABRE a los administradores. Ampliar quién ve dónde está cada vehículo
    // tiene que ser un acto deliberado de alguien, no el efecto de aplicar una
    // migración al desplegar.
    const { ejecutadas } = mockDb({ aplicadas: hasta('v19_aviso_sin_iniciar') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toContain('v20_feature_flota');

    const sql = ejecutadas.find(q => q.includes("'menu_flota'"));
    expect(sql).toBeDefined();
    expect(sql).toMatch(/'menu',\s*0,\s*90/);      // enabled = 0
    // INSERT IGNORE: si el superadmin ya lo encendió, reiniciar el backend no
    // puede volver a apagárselo.
    expect(sql).toContain('INSERT IGNORE');
  });

  it('v21 añade material_usado como columna NULL-able', async () => {
    // NULL-able a propósito: lo obligatorio es el momento del cierre, no la
    // fila. Las asignaciones abiertas y las que se cerraron antes de esta
    // migración no tienen material que declarar, y un NOT NULL DEFAULT ''
    // confundiría «no se preguntó» con «no se gastó nada».
    const { ejecutadas } = mockDb({ aplicadas: hasta('v20_feature_flota') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toContain('v21_material_usado');

    const sql = ejecutadas.find(q => q.includes('ADD COLUMN material_usado'));
    expect(sql).toBeDefined();
    expect(sql).toContain('TEXT NULL DEFAULT NULL');
  });

  it('v21 no repite el ALTER si la columna ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v20_feature_flota'),
      columnas:  ['asignaciones_libres.material_usado'],
    });
    await runMigrations();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN material_usado'))).toBe(false);
  });

  it('no resiembra role_permissions si ya tiene filas', async () => {
    const { ejecutadas } = mockDb({ permisosSembrados: 12 });
    await runMigrations();
    // La v55, la v68 y la v71 (permisos nuevos) reparten aparte: se descarta su SQL
    const v55 = (sql) => sql.includes('p.nombre = ?') || sql.includes("p.nombre <> 'trabajo_de_campo'")
      || sql.includes("p.nombre = 'gestionar_botiquines'") || sql.includes("p.nombre = 'ver_postulantes'")
      || sql.includes("p.nombre = 'omitir_fotos_vehiculo'");
    expect(ejecutadas.some(sql => sql.includes('INSERT IGNORE INTO role_permissions') && !v55(sql))).toBe(false);
  });

  it('no da superadmin al usuario 1 si ese usuario todavía no existe', async () => {
    const { ejecutadas } = mockDb({ existeUser1: false });
    await runMigrations();
    expect(ejecutadas.some(sql => sql.includes('INSERT IGNORE INTO user_roles'))).toBe(false);
  });

  it('añade inicio_real_at cuando v12 está pendiente (el bug del listado)', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v11_incidencias_asignacion') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    // El ledger se quedó en v11: se esperan v12 y todas las posteriores.
    expect(aplicadas).toEqual(TODAS.slice(TODAS.indexOf('v12_inicio_real_at')));
    expect(ejecutadas.some(sql =>
      sql.includes('ALTER TABLE asignaciones_libres') && sql.includes('inicio_real_at')
    )).toBe(true);
  });

  it('no lanza el ALTER si la columna ya existe, pero marca la migración', async () => {
    const { ejecutadas, ledger } = mockDb({
      aplicadas: hasta('v11_incidencias_asignacion'),
      columnas:  ['asignaciones_libres.inicio_real_at'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    // Se mira el ADD COLUMN en concreto: sobre asignaciones_libres hay más
    // ALTERs posteriores (v18) y uno de ellos NOMBRA a inicio_real_at en su
    // cláusula AFTER, así que un `includes` a secas lo daría por este. Y v25
    // añade una columna con el mismo nombre, pero a trabajo_vehiculos.
    expect(ejecutadas.some(sql =>
      sql.includes('ADD COLUMN inicio_real_at') && sql.includes('asignaciones_libres'))).toBe(false);
    expect(ledger).toContain('v12_inicio_real_at');
  });

  it('se detiene en la migración fallida y no ejecuta las siguientes', async () => {
    const { ejecutadas, ledger } = mockDb({
      fallarEn: 'CREATE TABLE IF NOT EXISTS app_features',
    });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBe('v9_app_features');
    // Las anteriores sí se aplicaron: la cadena se corta en la que falla.
    expect(aplicadas).toEqual(hasta('v8_fotos_inicio_fin'));
    expect(ledger).not.toContain('v9_app_features');
    expect(ejecutadas.some(sql => sql.includes('ALTER TABLE asignaciones_libres'))).toBe(false);
  });

  it('informa del fallo si ni siquiera puede crear schema_migrations', async () => {
    mockDb({ fallarEn: 'CREATE TABLE IF NOT EXISTS schema_migrations' });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBe('schema_migrations');
    expect(aplicadas).toEqual([]);
  });
});

// ============================================================
// v14: deshacer el cruce alias / matrícula
// ============================================================
// El cliente dio de alta la flota escribiendo el nombre de la ambulancia en
// `matricula` y la matrícula en `alias`. La migración lo intercambia, pero
// solo cuando no hay ambigüedad: equivocarse aquí deja un vehículo sin
// identificar en todo el historial.
describe('descruce de la flota (v14 / v15)', () => {
  const v15 = MIGRATIONS.find(m => m.name === 'v15_descruzar_vehiculos_restantes');

  /**
   * Prepara el runner con una flota concreta y devuelve los UPDATE finales
   * (los de la segunda pasada, ya con el valor definitivo).
   */
  function mockFlota(vehiculos) {
    const escrituras = [];

    query.mockReset();
    query.mockImplementation(async (sql, params = []) => {
      if (sql.includes('FROM vehicles')) return [vehiculos];
      if (sql.startsWith('SELECT name FROM schema_migrations')) return [[]];
      return [[]];
    });

    transaction.mockReset();
    transaction.mockImplementation(async (cb) => cb({
      execute: async (sql, params) => {
        escrituras.push({ sql, params });
        return [{ affectedRows: 1 }];
      },
    }));

    // Solo interesan los valores definitivos, no los placeholders __V14__.
    const finales = () => escrituras
      .filter(e => e.sql.includes('alias = ?'))
      .map(e => ({ matricula: e.params[0], alias: e.params[1], id: e.params[2] }));

    return { escrituras, finales };
  }

  it('intercambia los campos cuando el alias es la matrícula y la matrícula no', async () => {
    const { finales } = mockFlota([
      { id: 7, matricula: 'Ambulancia 1', alias: '1234BCD', deleted_at: null },
    ]);
    await v15.run();

    expect(finales()).toEqual([{ id: 7, matricula: '1234BCD', alias: 'Ambulancia 1' }]);
  });

  it('libera la matrícula en una primera pasada para no chocar con uq_matricula', async () => {
    const { escrituras } = mockFlota([
      { id: 7, matricula: 'Ambulancia 1', alias: '1234BCD', deleted_at: null },
    ]);
    await v15.run();

    expect(escrituras[0].params[0]).toBe('__SWAP__7');
    expect(escrituras[1].params[0]).toBe('1234BCD');
  });

  it('normaliza la matrícula aunque la fila no esté cruzada', async () => {
    const { finales } = mockFlota([
      { id: 3, matricula: '1234 bcd', alias: 'Ambulancia 3', deleted_at: null },
    ]);
    await v15.run();

    expect(finales()).toEqual([{ id: 3, matricula: '1234BCD', alias: 'Ambulancia 3' }]);
  });

  it('no toca las filas ya correctas', async () => {
    const { escrituras } = mockFlota([
      { id: 1, matricula: '1234BCD', alias: 'Ambulancia 1', deleted_at: null },
      { id: 2, matricula: 'M1234AB', alias: 'Ambulancia 2', deleted_at: null },
    ]);
    await v15.run();

    expect(escrituras).toEqual([]);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('deja intacta la fila ambigua: ninguno de los dos parece una matrícula', async () => {
    const { escrituras } = mockFlota([
      { id: 5, matricula: 'UVI Movil', alias: 'Ambulancia 5', deleted_at: null },
    ]);
    await v15.run();

    expect(escrituras).toEqual([]);
  });

  // Caso real de producción: el vehículo 1 se borró (el borrado lógico le pone
  // el sufijo __del_<id> para liberar la matrícula) y el 11 seguía cruzado. Si
  // la fila borrada cuenta como candidata, las dos aspiran a 8588KZY y ninguna
  // se corrige, que es lo que pasó con v14.
  it('una fila borrada no bloquea el descruce de la viva', async () => {
    const { finales } = mockFlota([
      { id: 1,  matricula: '8588KCY__del_1', alias: '8588-KZY', deleted_at: '2026-09-03 08:46:04' },
      { id: 11, matricula: 'SVB-01',         alias: '8588-KZY', deleted_at: null },
    ]);
    await v15.run();

    expect(finales()).toEqual([{ id: 11, matricula: '8588KZY', alias: 'SVB-01' }]);
  });

  it('no reescribe la matrícula sufijada de una fila borrada', async () => {
    const { escrituras } = mockFlota([
      { id: 1, matricula: '8095KYG__del_1', alias: 'UVI-01', deleted_at: '2026-09-03 08:47:04' },
    ]);
    await v15.run();

    expect(escrituras).toEqual([]);
  });

  // uq_matricula cubre también las filas borradas: si una de ellas ocupa ya la
  // matrícula canónica, la viva no puede tomarla.
  it('respeta la matrícula que ya ocupa una fila borrada sin sufijo', async () => {
    const { escrituras } = mockFlota([
      { id: 1, matricula: '1234BCD',      alias: 'Antigua',      deleted_at: '2026-09-03 08:46:04' },
      { id: 2, matricula: 'Ambulancia 2', alias: '1234-BCD',     deleted_at: null },
    ]);
    await v15.run();

    expect(escrituras).toEqual([]);
  });

  it('no aplica un intercambio que dejaría dos vehículos con la misma matrícula', async () => {
    const { escrituras } = mockFlota([
      { id: 1, matricula: 'Ambulancia 1', alias: '1234BCD', deleted_at: null },
      { id: 2, matricula: 'Ambulancia 2', alias: '1234-BCD', deleted_at: null },
    ]);
    await v15.run();

    expect(escrituras).toEqual([]);
  });
});

// ============================================================
// v16 — horas escritas en hora española que hay que pasar a UTC
// ============================================================
describe('v16_horas_a_utc', () => {
  const v16 = MIGRATIONS.find(m => m.name === 'v16_horas_a_utc');

  /** Un DATETIME tal y como lo devuelve mysql2: el literal, en campos UTC. */
  const literal = (s) => new Date(`${s}Z`);

  it('reinterpreta como española la hora guardada y la reescribe en UTC', async () => {
    const { updates } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
      tablas:    ['asignaciones_libres'],
      columnas:  ['asignaciones_libres.inicio_real_at', 'asignaciones_libres.finalizado_at'],
      filas: {
        asignaciones_libres: [{
          id: 7,
          inicio_real_at: literal('2026-09-18 20:08:28'),  // verano, +02:00
          finalizado_at:  literal('2026-09-18 20:09:56'),
        }],
      },
    });
    await runMigrations();

    const [{ sql, params }] = updates;
    expect(sql).toContain('UPDATE asignaciones_libres');
    expect(params[0].toISOString()).toBe('2026-09-18T18:08:28.000Z');
    expect(params[1].toISOString()).toBe('2026-09-18T18:09:56.000Z');
    expect(params[2]).toBe(7);
  });

  it('descuenta solo una hora en invierno', async () => {
    const { updates } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
      tablas:    ['audit_logs'],
      columnas:  ['audit_logs.created_at'],
      filas: { audit_logs: [{ id: 3, created_at: literal('2026-12-01 09:30:00') }] },
    });
    await runMigrations();

    expect(updates[0].params[0].toISOString()).toBe('2026-12-01T08:30:00.000Z');
  });

  it('no toca nada si la tabla no existe en esta base de datos', async () => {
    const { updates, ledger } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(reescrituras(updates)).toEqual([]);
    expect(ledger).toContain('v16_horas_a_utc');
  });

  it('respeta los NULL de las columnas opcionales', async () => {
    const { updates } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
      tablas:    ['asignaciones_libres'],
      columnas:  ['asignaciones_libres.inicio_real_at', 'asignaciones_libres.finalizado_at'],
      filas: {
        asignaciones_libres: [{
          id: 6,
          inicio_real_at: literal('2026-09-18 11:46:38'),
          finalizado_at:  null,   // asignación todavía abierta
        }],
      },
    });
    await runMigrations();

    const { sql, params } = updates[0];
    expect(sql).toContain('inicio_real_at = ?');
    expect(sql).not.toContain('finalizado_at');   // un NULL ni se lee ni se escribe
    expect(params[0].toISOString()).toBe('2026-09-18T09:46:38.000Z');
    expect(params[1]).toBe(6);
  });
});

// El caso que se escapaba: la fila entra porque UNA de sus columnas está por
// encima del corte, pero las demás pueden estar ya bien y no hay que tocarlas.
describe('v16_horas_a_utc · filas a caballo del corte', () => {
  const literal = (s) => new Date(`${s}Z`);

  it('corrige solo la columna que está por encima del corte', async () => {
    const { updates } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
      tablas:    ['asignaciones_libres'],
      columnas:  ['asignaciones_libres.inicio_real_at', 'asignaciones_libres.finalizado_at'],
      filas: {
        asignaciones_libres: [{
          id: 9,
          inicio_real_at: literal('2026-08-20 09:00:00'),  // anterior al corte: ya está en UTC
          finalizado_at:  literal('2026-08-26 09:00:00'),  // posterior: escrito en hora española
        }],
      },
    });
    await runMigrations();

    expect(reescrituras(updates)).toHaveLength(1);
    const { sql, params } = updates[0];
    expect(sql).toContain('finalizado_at = ?');
    expect(sql).not.toContain('inicio_real_at');          // no se toca la que ya estaba bien
    expect(params[0].toISOString()).toBe('2026-08-26T07:00:00.000Z');
    expect(params[1]).toBe(9);
  });

  it('no escribe nada si todas las columnas de la fila son anteriores al corte', async () => {
    const { updates } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
      tablas:    ['asignaciones_libres'],
      columnas:  ['asignaciones_libres.inicio_real_at', 'asignaciones_libres.finalizado_at'],
      filas: {
        asignaciones_libres: [{
          id: 10,
          inicio_real_at: literal('2026-08-20 09:00:00'),
          finalizado_at:  literal('2026-08-20 10:00:00'),
        }],
      },
    });
    await runMigrations();

    expect(reescrituras(updates)).toEqual([]);
  });

  it('congela updated_at para que el ON UPDATE no lo pise con la hora actual', async () => {
    const { updates } = mockDb({
      aplicadas: hasta('v15_descruzar_vehiculos_restantes'),
      tablas:    ['vehicle_incidencias'],
      columnas:  [
        'vehicle_incidencias.created_at',
        'vehicle_incidencias.updated_at',
        'vehicle_incidencias.resuelto_at',
      ],
      autoActualizan: ['vehicle_incidencias.updated_at'],
      filas: {
        vehicle_incidencias: [{
          id: 4,
          created_at:  literal('2026-08-20 09:00:00'),   // anterior al corte
          updated_at:  literal('2026-08-20 09:00:00'),   // anterior al corte
          resuelto_at: literal('2026-09-10 12:00:00'),   // posterior
        }],
      },
    });
    await runMigrations();

    const { sql, params } = updates[0];
    expect(sql).toContain('resuelto_at = ?');
    expect(sql).toContain('updated_at = ?');              // va en el SET aunque no cambie
    expect(sql).not.toContain('created_at');
    expect(params[0].toISOString()).toBe('2026-09-10T10:00:00.000Z');  // resuelto_at corregido
    expect(params[1].toISOString()).toBe('2026-08-20T09:00:00.000Z');  // updated_at, tal cual
    expect(params[2]).toBe(4);
  });

  it('v22 da de alta el rol tes_conductor y no le siembra ningun permiso', async () => {
    // El rol entra por migracion, y no creandolo a mano desde /usuarios, para
    // que se llame igual en local, PRE y produccion: `tieneRolDeCampo` lo
    // busca por nombre. Y entra pelado: si apareciera en el reparto de v4, un
    // TES conductor se encontraria con la gestion abierta.
    const { ejecutadas } = mockDb();
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    const alta = ejecutadas.find(q =>
      q.includes('INSERT IGNORE INTO roles') && q.includes('tes_conductor'));
    expect(alta).toBeDefined();
    expect(ejecutadas.some(q =>
      q.includes('role_permissions') && q.includes('tes_conductor'))).toBe(false);
  });

  it('v23 crea asignacion_usuarios con la persona unica por asignacion y rellena los responsables', async () => {
    // La clave primaria (asignacion_id, user_id) es la que impide repetir a
    // alguien, tambien como responsable y personal a la vez. Y el relleno
    // conserva al usuario de cada asignacion existente como responsable.
    const { ejecutadas } = mockDb({
      aplicadas: TODAS.filter(n => n !== 'v23_asignacion_usuarios'),
    });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v23_asignacion_usuarios']);

    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_usuarios'));
    expect(tabla).toContain('PRIMARY KEY (asignacion_id, user_id)');
    expect(tabla).toContain("ENUM('responsable','personal')");
    expect(tabla).toContain('ON DELETE CASCADE');

    const relleno = ejecutadas.find(q => q.includes('INSERT IGNORE INTO asignacion_usuarios'));
    expect(relleno).toContain("'responsable'");
    expect(relleno).toContain('FROM asignaciones_libres');
  });

  it('v24 libera el email de los usuarios ya borrados para poder recrearlos', async () => {
    // deleteUser sufijaba username y dni al borrar pero no el email, que
    // tambien es UNIQUE (uq_email): un usuario borrado se quedaba bloqueando
    // para siempre el alta de otro con su mismo correo.
    const { ejecutadas } = mockDb({
      aplicadas: TODAS.filter(n => n !== 'v24_liberar_email_borrados'),
    });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v24_liberar_email_borrados']);

    const libera = ejecutadas.find(q => q.includes('UPDATE users SET email'));
    expect(libera).toContain("CONCAT(email, '__del_', id)");
    expect(libera).toContain('deleted_at IS NOT NULL');
    expect(libera).toContain("email NOT LIKE CONCAT('%__del_', id)");
  });

  it('v25 prepara trabajos multi-vehiculo: ciclo por vehiculo y varios responsables', async () => {
    // El trabajo deja de cerrarse de golpe: cada fila trabajo_vehiculos lleva
    // su propio estado, y los responsables pasan a una tabla N:M con el
    // principal de siempre rellenado como orden 0.
    const { ejecutadas } = mockDb({ aplicadas: TODAS.filter(n => n !== 'v25_trabajos_multivehiculo') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v25_trabajos_multivehiculo']);

    for (const col of ['descripcion', 'ubicacion']) {
      expect(ejecutadas.some(q => q.includes('ALTER TABLE trabajos ADD COLUMN ' + col))).toBe(true);
    }
    expect(ejecutadas.some(q =>
      q.includes('ALTER TABLE trabajo_vehiculos') &&
      q.includes("ENUM('programado','activo','finalizado','finalizado_anticipado')"))).toBe(true);

    // Un trabajo ya empezado o cerrado no puede quedarse con sus vehiculos en
    // «programado»: heredan el estado del trabajo.
    const herencia = ejecutadas.find(q => q.includes('SET tv.estado = t.estado'));
    expect(herencia).toBeDefined();

    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS trabajo_vehiculo_responsables'));
    expect(tabla).toContain('PRIMARY KEY (trabajo_vehiculo_id, user_id)');
    expect(tabla).toContain('ON DELETE CASCADE');

    const relleno = ejecutadas.find(q => q.includes('INSERT IGNORE INTO trabajo_vehiculo_responsables'));
    expect(relleno).toContain('responsable_user_id, 0');
  });

  it('v25 no repite columnas que ya existen', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v24_liberar_email_borrados'),
      columnas: [...COLUMNAS_V57, 'trabajos.descripcion', 'trabajos.ubicacion', 'trabajo_vehiculos.estado',
                 'trabajo_vehiculos.inicio_real_at', 'trabajo_vehiculos.finalizado_at',
                 'trabajo_vehiculos.motivo_finalizacion_anticipada',
                 // las de v34 y v42, que también corren y caen en el mismo patrón
                 'trabajos.ubicacion_url', ...COLUMNAS_V42],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ALTER TABLE trabajos ADD COLUMN'))).toBe(false);
    expect(ejecutadas.some(q => q.includes('ALTER TABLE trabajo_vehiculos'))).toBe(false);
  });

  it('v26 añade llegada_servicio_at como DATETIME NULL-able', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v25_trabajos_multivehiculo') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v26_llegada_servicio_at');
    const sql = ejecutadas.find(q => q.includes('ADD COLUMN llegada_servicio_at'));
    expect(sql).toContain('DATETIME NULL DEFAULT NULL');
  });

  it('v26 no repite el ALTER si la columna ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v25_trabajos_multivehiculo'),
      columnas:  ['asignaciones_libres.llegada_servicio_at'],
    });
    await runMigrations();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN llegada_servicio_at'))).toBe(false);
  });

  it('v27 añade el contador de purgadas a vehicles, a 0 y no nulo', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v26_llegada_servicio_at') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v27_asignaciones_purgadas');
    const sql = ejecutadas.find(q => q.includes('ADD COLUMN asignaciones_purgadas'));
    expect(sql).toContain('ALTER TABLE vehicles');
    expect(sql).toContain('INT UNSIGNED NOT NULL DEFAULT 0');
  });

  it('v28 crea informe_mensual (un mes por fila, JSON) y el flag menu_informes encendido', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v27_asignaciones_purgadas') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v28_informe_mensual');
    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS informe_mensual'));
    expect(tabla).toContain('PRIMARY KEY (mes)');
    expect(tabla).toContain('datos        JSON');
    const flag = ejecutadas.find(q => q.includes("'menu_informes'"));
    expect(flag).toContain('INSERT IGNORE INTO app_features');
    expect(flag).toMatch(/'menu', 1, 95/);
  });

  it('v29 añade fin_servicio_at como DATETIME NULL-able, tras la llegada', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v28_informe_mensual') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v29_fin_servicio_at');
    const sql = ejecutadas.find(q => q.includes('ADD COLUMN fin_servicio_at'));
    expect(sql).toContain('DATETIME NULL DEFAULT NULL');
    expect(sql).toContain('AFTER llegada_servicio_at');
  });

  it('v29 no repite el ALTER si la columna ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v28_informe_mensual'),
      columnas:  ['asignaciones_libres.fin_servicio_at'],
    });
    await runMigrations();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN fin_servicio_at'))).toBe(false);
  });

  it('v30 añade a error_logs el origen (servidor por defecto), user_agent y ocurrido_at', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v29_fin_servicio_at') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v30_errores_cliente');
    const origen = ejecutadas.find(q => q.includes('ADD COLUMN origen'));
    // Las filas que ya hay son 5xx de Express: el DEFAULT las deja bien.
    expect(origen).toContain("ENUM('servidor','cliente') NOT NULL DEFAULT 'servidor'");
    expect(ejecutadas.some(q => q.includes('ADD COLUMN user_agent VARCHAR(500)'))).toBe(true);
    expect(ejecutadas.find(q => q.includes('ADD COLUMN ocurrido_at'))).toContain('DATETIME NULL DEFAULT NULL');
  });

  it('v31 crea impersonaciones con el jti de clave y fin_at NULL-able', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v30_errores_cliente') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v31_impersonaciones');
    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS impersonaciones'));
    expect(tabla).toContain('PRIMARY KEY (jti)');
    expect(tabla).toMatch(/fin_at\s+DATETIME\s+NULL DEFAULT NULL/);
  });

  it('v32 crea facturas con el PDF en la BD, sin duplicados por proveedor+número, y el flag menu_facturas encendido', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v31_impersonaciones') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v32_facturas');
    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS facturas'));
    expect(tabla).toMatch(/contenido\s+MEDIUMBLOB\s+NOT NULL/);
    expect(tabla).toContain('UNIQUE KEY uq_factura_proveedor_numero (proveedor, numero)');
    expect(tabla).toContain("ENUM('manual','correo') NOT NULL DEFAULT 'manual'");
    expect(tabla).toContain('ON DELETE SET NULL');
    const flag = ejecutadas.find(q => q.includes("'menu_facturas'"));
    expect(flag).toContain('INSERT IGNORE INTO app_features');
    expect(flag).toMatch(/'menu', 1, 96/);
  });

  it('v33 cuelga las asignaciones del trabajo, le da coordinador y cierre, y el estado pendiente_cierre', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v32_facturas') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v33_trabajo_padre');

    // NULL-able: las asignaciones de antes se quedan sin trabajo. Y sin
    // CASCADE: borrar un trabajo no puede llevarse sus asignaciones.
    const trabajoId = ejecutadas.find(q => q.includes('ADD COLUMN trabajo_id'));
    expect(trabajoId).toContain('ALTER TABLE asignaciones_libres');
    expect(trabajoId).toContain('INT UNSIGNED NULL DEFAULT NULL');
    expect(trabajoId).toContain('REFERENCES trabajos(id) ON DELETE RESTRICT');
    expect(trabajoId).not.toContain('CASCADE');

    expect(ejecutadas.find(q => q.includes('ADD COLUMN coordinador_user_id'))).toContain('REFERENCES users(id)');
    expect(ejecutadas.find(q => q.includes('ADD COLUMN cerrado_at'))).toContain('DATETIME NULL DEFAULT NULL');
    expect(ejecutadas.find(q => q.includes('ADD COLUMN cerrado_por'))).toContain('ON DELETE SET NULL');

    const estado = ejecutadas.find(q => q.includes('ALTER TABLE trabajos MODIFY COLUMN estado'));
    expect(estado).toContain("'pendiente_cierre'");
    // Los estados de siempre siguen: los trabajos antiguos los usan
    for (const e of ['programado', 'activo', 'finalizado', 'finalizado_anticipado']) {
      expect(estado).toContain(`'${e}'`);
    }
  });

  it('v33 no repite columnas que ya existen', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v32_facturas'),
      columnas: [...COLUMNAS_V57, 'asignaciones_libres.trabajo_id', 'trabajos.coordinador_user_id',
                 'trabajos.cerrado_at', 'trabajos.cerrado_por', 'trabajos.ubicacion_url',
                 // las de v36 y v37, que también corren
                 'facturas.vehicle_id', 'facturas.revision_id', ...COLUMNAS_V37],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
  });

  it('v34 añade el enlace de Google Maps al trabajo, opcional', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v33_trabajo_padre') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v34_trabajo_ubicacion_url');
    const col = ejecutadas.find(q => q.includes('ADD COLUMN ubicacion_url'));
    expect(col).toContain('ALTER TABLE trabajos');
    expect(col).toContain('VARCHAR(500) NULL DEFAULT NULL');
  });

  it('v34 no repite la columna si ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v33_trabajo_padre'),
      columnas: [...COLUMNAS_V57, 'trabajos.ubicacion_url', 'facturas.vehicle_id', 'facturas.revision_id', ...COLUMNAS_V37],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
  });

  it('v35 crea los coordinadores del trabajo y rellena el que ya tenía como principal', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v34_trabajo_ubicacion_url') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas[0]).toBe('v35_trabajo_coordinadores');
    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS trabajo_coordinadores'));
    // La misma persona no figura dos veces como coordinador del mismo trabajo
    expect(tabla).toContain('PRIMARY KEY (trabajo_id, user_id)');
    expect(tabla).toContain('ON DELETE CASCADE');
    const relleno = ejecutadas.find(q => q.includes('INSERT IGNORE INTO trabajo_coordinadores'));
    expect(relleno).toContain('coordinador_user_id, 0');
    expect(relleno).toContain('coordinador_user_id IS NOT NULL');
  });

  it('v36 enlaza la factura al vehículo (RESTRICT) y a la revisión (SET NULL)', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v35_trabajo_coordinadores') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v36_facturas_mantenimiento', 'v37_mantenimiento_km', 'v38_aviso_mantenimiento_km', 'v39_jornadas', 'v40_limpieza_esquema', 'v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const vehiculo = ejecutadas.find(q => q.includes('ADD COLUMN vehicle_id'));
    expect(vehiculo).toContain('ALTER TABLE facturas');
    expect(vehiculo).toContain('NULL DEFAULT NULL');
    expect(vehiculo).toContain('REFERENCES vehicles(id) ON DELETE RESTRICT');
    const revision = ejecutadas.find(q => q.includes('ADD COLUMN revision_id'));
    expect(revision).toContain('REFERENCES vehicle_revisiones(id) ON DELETE SET NULL');
  });

  it('v36 no repite las columnas si ya existen', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v35_trabajo_coordinadores'),
      columnas: [...COLUMNAS_V57, 'facturas.vehicle_id', 'facturas.revision_id'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ALTER TABLE facturas'))).toBe(false);
  });

  it('v37 añade el próximo mantenimiento al vehículo y los km a la revisión', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v36_facturas_mantenimiento') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v37_mantenimiento_km', 'v38_aviso_mantenimiento_km', 'v39_jornadas', 'v40_limpieza_esquema', 'v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const veh = ejecutadas.find(q => q.includes('ADD COLUMN km_proximo_mantenimiento'));
    expect(veh).toContain('ALTER TABLE vehicles');
    expect(veh).toContain('INT UNSIGNED NULL DEFAULT NULL');
    expect(ejecutadas.find(q => q.includes('ADD COLUMN km '))).toContain('ALTER TABLE vehicle_revisiones');
    expect(ejecutadas.find(q => q.includes('ADD COLUMN km_proximo '))).toContain('ALTER TABLE vehicle_revisiones');
  });

  it('v37 rellena el siguiente múltiplo de 15.000 solo en los que tienen km y no tienen referencia', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v36_facturas_mantenimiento') });
    await runMigrations();

    const relleno = ejecutadas.find(q => q.includes('UPDATE vehicles') && q.includes('km_proximo_mantenimiento'));
    expect(relleno).toContain('(FLOOR(kilometros_actuales / 15000) + 1) * 15000');
    expect(relleno).toContain('km_proximo_mantenimiento IS NULL AND kilometros_actuales > 0');
  });

  it('v37 no repite las columnas si ya existen', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v36_facturas_mantenimiento'),
      columnas: [...COLUMNAS_V57, ...COLUMNAS_V37],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
  });

  it('v38 añade el candado del push de mantenimiento, opcional', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v37_mantenimiento_km') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v38_aviso_mantenimiento_km', 'v39_jornadas', 'v40_limpieza_esquema', 'v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const col = ejecutadas.find(q => q.includes('ADD COLUMN aviso_mantenimiento_km'));
    expect(col).toContain('ALTER TABLE vehicles');
    expect(col).toContain('INT UNSIGNED NULL DEFAULT NULL');
  });

  it('v38 no repite la columna si ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v37_mantenimiento_km'),
      columnas: [...COLUMNAS_V57, 'vehicles.aviso_mantenimiento_km', 'asignaciones_libres.horario_propio', ...COLUMNAS_V42],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
  });

  it('v39 crea el horario del trabajo y las jornadas de cada ambulancia', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v38_aviso_mantenimiento_km') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v39_jornadas', 'v40_limpieza_esquema', 'v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const plantilla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS trabajo_jornadas'));
    expect(plantilla).toContain('REFERENCES trabajos(id) ON DELETE CASCADE');
    const jornadas = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_jornadas'));
    // La retención borra la asignación y se lleva sus jornadas
    expect(jornadas).toContain('REFERENCES asignaciones_libres(id) ON DELETE CASCADE');
    expect(jornadas).toContain('cierre_auto');
    expect(jornadas).toContain('aviso_sin_iniciar_at');
    const col = ejecutadas.find(q => q.includes('ADD COLUMN horario_propio'));
    expect(col).toContain('ALTER TABLE asignaciones_libres');
    expect(col).toContain('NOT NULL DEFAULT 0');
  });

  it('v39 no repite la columna si ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v38_aviso_mantenimiento_km'),
      columnas: [...COLUMNAS_V57, 'asignaciones_libres.horario_propio', ...COLUMNAS_V42],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
  });
  it('v40 borra las vistas sin uso y el permiso access_admin con su reparto', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v39_jornadas') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v40_limpieza_esquema', 'v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    expect(ejecutadas).toContain('DROP VIEW IF EXISTS v_users_roles');
    expect(ejecutadas).toContain('DROP VIEW IF EXISTS v_trabajos_activos');
    const reparto = ejecutadas.findIndex(q => q.includes('DELETE rp FROM role_permissions'));
    const permiso = ejecutadas.findIndex(q => q.includes("DELETE FROM permissions WHERE nombre = 'access_admin'"));
    expect(reparto).toBeGreaterThan(-1);
    // El reparto antes que el permiso: no depende de que la FK tenga CASCADE
    expect(permiso).toBeGreaterThan(reparto);
  });

  it('v40 borra el rol test_rol_api solo si no lo lleva nadie', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v39_jornadas'), rolDePrueba: 8 });
    await runMigrations();

    const consulta = ejecutadas.find(q => q.includes("r.nombre = 'test_rol_api'"));
    expect(consulta).toContain('NOT EXISTS (SELECT 1 FROM user_roles');
    expect(ejecutadas).toContain('DELETE FROM role_permissions WHERE role_id = ?');
    expect(ejecutadas).toContain('DELETE FROM roles WHERE id = ?');
  });

  it('v40 no toca roles si el de prueba no está o tiene usuarios', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v39_jornadas') });
    await runMigrations();

    expect(ejecutadas.some(q => q.includes('DELETE FROM roles'))).toBe(false);
  });

  it('v40 pasa a utf8mb4_unicode_ci las dos tablas que nacieron con otra collation', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v39_jornadas') });
    await runMigrations();

    expect(ejecutadas).toContain('ALTER TABLE app_features CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    expect(ejecutadas).toContain('ALTER TABLE schema_migrations CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
  });

  it('v40 no convierte una tabla que ya tiene la collation buena', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v39_jornadas'),
      colaciones: { app_features: 'utf8mb4_unicode_ci', schema_migrations: 'utf8mb4_unicode_ci' },
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('CONVERT TO CHARACTER SET'))).toBe(false);
  });
  it('v40 sigue si no tiene permiso para borrar una vista de root, y la da por aplicada', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v39_jornadas') });
    const base = query.getMockImplementation();
    query.mockImplementation(async (sql, params) => {
      if (sql.startsWith('DROP VIEW')) {
        await base(sql, params);
        throw Object.assign(new Error('Access denied; you need SYSTEM_USER'), { errno: 1227 });
      }
      return base(sql, params);
    });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v40_limpieza_esquema', 'v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    expect(ejecutadas).toContain('DROP VIEW IF EXISTS v_trabajos_activos');
    expect(ejecutadas.some(q => q.includes("DELETE FROM permissions WHERE nombre = 'access_admin'"))).toBe(true);
  });

  it('v40 se para ante cualquier otro error al borrar una vista', async () => {
    mockDb({ aplicadas: hasta('v39_jornadas'), fallarEn: 'DROP VIEW IF EXISTS v_users_roles' });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBe('v40_limpieza_esquema');
    expect(aplicadas).toEqual([]);
  });

  it('v41 añade el estado previsto al trabajo sin perder los de siempre', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v40_limpieza_esquema') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v41_trabajo_previsto', 'v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const estado = ejecutadas.find(q => q.includes('MODIFY COLUMN estado'));
    expect(estado).toContain('ALTER TABLE trabajos');
    for (const e of ['previsto', 'programado', 'activo', 'pendiente_cierre', 'finalizado', 'finalizado_anticipado']) {
      expect(estado).toContain(`'${e}'`);
    }
    // Lo que no dice que es previsto sigue naciendo programado
    expect(estado).toContain("DEFAULT 'programado'");
  });

  it('v41 no repite el ALTER si el ENUM ya lo tiene', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v40_limpieza_esquema'),
      columnas: [...COLUMNAS_V57, 'vehicle_images.tipo_imagen@nuevo'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('MODIFY COLUMN estado'))).toBe(false);
  });

  it('v42 añade las horas del evento al trabajo, opcionales', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v41_trabajo_previsto') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v42_trabajo_evento', 'v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    for (const c of ['evento_inicio', 'evento_fin']) {
      const col = ejecutadas.find(q => q.includes(`ADD COLUMN ${c}`));
      expect(col).toContain('ALTER TABLE trabajos');
      expect(col).toContain('DATETIME NULL DEFAULT NULL');
    }
  });

  it('v42 no repite las columnas si ya existen', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v41_trabajo_previsto'),
      columnas: [...COLUMNAS_V57, ...COLUMNAS_V42],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
  });
  it('v43 añade el tipo «solo personal» y deja el vehículo opcional', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v42_trabajo_evento'),
      // El mock contesta «hay 1» si la columna está en la lista: aquí, que
      // vehicle_id sigue siendo NOT NULL
      columnas: [...COLUMNAS_V57, 'asignaciones_libres.vehicle_id'],
    });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v43_asignacion_solo_personal', 'v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const col = ejecutadas.find(q => q.includes('ADD COLUMN solo_personal'));
    expect(col).toContain('ALTER TABLE asignaciones_libres');
    expect(col).toContain('NOT NULL DEFAULT 0');
    const nula = ejecutadas.find(q => q.includes('MODIFY COLUMN vehicle_id'));
    expect(nula).toContain('INT UNSIGNED NULL DEFAULT NULL');
  });

  it('v43 no repite nada si ya está hecho', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v42_trabajo_evento'),
      columnas: [...COLUMNAS_V57, 'asignaciones_libres.solo_personal', 'trabajos.aviso_cierre_olvidado_at', ...COLUMNAS_V48],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    expect(ejecutadas.some(q => q.includes('MODIFY COLUMN vehicle_id'))).toBe(false);
  });
  it('v44 crea el almacén: productos, lotes y movimientos con signo, y el flag menu_almacen', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v43_asignacion_solo_personal') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v44_almacen', 'v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const productos = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS material_productos'));
    expect(productos).toContain("ENUM('producto','medicacion')");
    expect(productos).toContain('UNIQUE KEY uq_material_producto_origen (codigo_origen)');
    const lotes = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS material_lotes'));
    expect(lotes).toMatch(/caducidad\s+DATE\s+NULL DEFAULT NULL/);
    expect(lotes).toContain('REFERENCES material_productos (id) ON DELETE RESTRICT');
    const movs = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS material_movimientos'));
    // Con signo: el stock es la suma de los movimientos
    expect(movs).toMatch(/cantidad\s+INT\s+NOT NULL/);
    expect(movs).not.toMatch(/cantidad\s+INT UNSIGNED/);
    expect(movs).toContain("ENUM('entrada','salida_ambulancia','salida_otros','descarte','ajuste')");
    expect(movs).toContain('REFERENCES vehicles (id) ON DELETE RESTRICT');
    expect(movs).toContain('REFERENCES users (id) ON DELETE SET NULL');
    const flag = ejecutadas.find(q => q.includes("'menu_almacen'"));
    expect(flag).toContain('INSERT IGNORE INTO app_features');
    expect(flag).toMatch(/'menu', 1, 97/);
  });
  it('v45 crea asignacion_material: producto y cantidad por asignación, sin tocar el stock', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v44_almacen') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v45_asignacion_material', 'v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const tabla = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_material'));
    expect(tabla).toMatch(/cantidad\s+INT UNSIGNED NOT NULL/);
    expect(tabla).toContain('REFERENCES asignaciones_libres (id) ON DELETE CASCADE');
    expect(tabla).toContain('REFERENCES material_productos (id) ON DELETE RESTRICT');
    expect(ejecutadas.some(q => q.includes('material_movimientos') && !q.includes('botiquin'))).toBe(false);
  });
  it('v47 añade el candado del recordatorio y marca los ya pendientes para no avisarlos de golpe', async () => {
    const { ejecutadas, updates } = mockDb({ aplicadas: hasta('v45_asignacion_material') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v47_aviso_cierre_trabajo', 'v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const col = ejecutadas.find(q => q.includes('ADD COLUMN aviso_cierre_olvidado_at'));
    expect(col).toContain('ALTER TABLE trabajos');
    const marca = updates.find(u => u.sql.includes('SET aviso_cierre_olvidado_at = ?'));
    expect(marca.sql).toContain("estado = 'pendiente_cierre'");
    expect(marca.params[0]).toBeInstanceOf(Date);   // el instante lo pone Node
  });

  it('v47 no repite la columna ni la marca si ya existe', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v45_asignacion_material'),
      columnas: [...COLUMNAS_V57, 'trabajos.aviso_cierre_olvidado_at'],
    });
    await runMigrations();
    expect(ejecutadas.some(q => q.includes('aviso_cierre_olvidado_at') && !q.includes('information_schema'))).toBe(false);
  });
  it('v48 clasifica los cierres que ya había y da por repuesto lo anterior al 19-nov', async () => {
    const { ejecutadas, updates } = mockDb({ aplicadas: hasta('v47_aviso_cierre_trabajo') });
    const base = query.getMockImplementation();
    query.mockImplementation(async (sql, params) => {
      if (sql.includes('FROM asignaciones_libres al') && sql.includes('gasto_material IS NULL')) {
        return [[
          { id: 1, material_usado: '2 gasas', finalizado_at: new Date('2026-10-01T10:00:00Z'), productos: 0 },
          { id: 2, material_usado: 'Sin gastos', finalizado_at: new Date('2026-10-01T10:00:00Z'), productos: 0 },
          { id: 3, material_usado: 'Funda camilla desechable', finalizado_at: new Date('2026-11-28T13:00:00Z'), productos: 0 },
          { id: 4, material_usado: 'Sin gasto de material', finalizado_at: new Date('2026-11-29T13:00:00Z'), productos: 1 },
        ]];
      }
      return base(sql, params);
    });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v48_reposicion_material', 'v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    expect(ejecutadas.some(q => q.includes('ADD COLUMN gasto_material'))).toBe(true);
    expect(ejecutadas.some(q => q.includes('ADD INDEX idx_asig_reposicion'))).toBe(true);
    const marcas = updates.filter(u => u.sql.includes('SET gasto_material = ?'))
      .map(u => [u.params[2], u.params[0], u.params[1] instanceof Date]);
    expect(marcas).toEqual([
      [1, 1, true],    // viejo con gasto: repuesto
      [2, 0, false],   // sin gasto: nada que reponer
      [3, 1, false],   // nuevo con gasto: pendiente
      [4, 1, false],   // productos del almacén: gasto aunque el texto diga otra cosa
    ]);
    const flag = ejecutadas.find(q => q.includes("'menu_reposicion'"));
    expect(flag).toContain('INSERT IGNORE INTO app_features');
  });

  it('v48 no repite columnas ni índice si ya existen', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v47_aviso_cierre_trabajo'),
      columnas: [...COLUMNAS_V57, ...COLUMNAS_V48],
      indices: ['asignaciones_libres.idx_asig_reposicion', 'asignacion_revisiones_material.idx_rev_mat_pendiente',
        'postulantes.idx_postulante_perfil'],
    });
    await runMigrations();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN') || q.includes('ADD INDEX'))).toBe(false);
  });
  it('v49 añade Botiquín y Logística nave al tipo del trabajo sin perder los de siempre', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v48_reposicion_material') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v49_trabajo_tipos_botiquin_logistica', 'v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const tipo = ejecutadas.find(q => q.includes('MODIFY COLUMN tipo'));
    expect(tipo).toContain('ALTER TABLE trabajos');
    for (const t of ['traslado', 'cobertura_evento', 'botiquin', 'logistica_nave', 'otro']) {
      expect(tipo).toContain(`'${t}'`);
    }
    expect(tipo).toContain("DEFAULT 'traslado'");
  });

  it('v49 no repite el ALTER si el ENUM ya lo tiene', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v48_reposicion_material'),
      columnas: [...COLUMNAS_V57, 'vehicle_images.tipo_imagen@nuevo'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('MODIFY COLUMN tipo') && !q.includes('material_movimientos'))).toBe(false);
  });

  it('v50 crea las tres tablas, siembra los 15 productos y marca exentas las ya iniciadas', async () => {
    const { ejecutadas, updates } = mockDb({ aplicadas: hasta('v49_trabajo_tipos_botiquin_logistica') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v50_revision_material', 'v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const prods = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS revision_material_productos'));
    expect(prods).toContain('UNIQUE KEY uq_rev_mat_nombre');
    const cab = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_revisiones_material'));
    expect(cab).toContain('UNIQUE KEY uq_rev_mat_asig_momento (asignacion_id, momento)');
    expect(cab).toContain('REFERENCES asignaciones_libres (id) ON DELETE CASCADE');
    const items = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_revision_material_items'));
    expect(items).toContain('PRIMARY KEY (revision_id, producto_id)');
    expect(items).toContain('REFERENCES revision_material_productos (id) ON DELETE RESTRICT');
    expect(ejecutadas.filter(q => q.includes('INSERT IGNORE INTO revision_material_productos'))).toHaveLength(15);
    expect(ejecutadas.some(q => q.includes('ADD COLUMN revision_material_exenta'))).toBe(true);
    const exentas = updates.find(u => u.sql.includes('SET revision_material_exenta = 1'));
    expect(exentas.sql).toContain('inicio_real_at IS NOT NULL');
  });

  it('v50 no marca exentas ni repite la columna si ya existe (segunda pasada)', async () => {
    const { ejecutadas, updates } = mockDb({
      aplicadas: hasta('v49_trabajo_tipos_botiquin_logistica'),
      columnas: [...COLUMNAS_V57, 'asignaciones_libres.revision_material_exenta'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN revision_material_exenta'))).toBe(false);
    expect(updates.some(u => u.sql.includes('revision_material_exenta'))).toBe(false);
  });

  it('v51 añade repuesto_at, repuesto_por con su FK y el índice de pendientes', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v50_revision_material') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v51_revision_material_repuesto', 'v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    expect(ejecutadas.some(q => q.includes('ADD COLUMN repuesto_at DATETIME'))).toBe(true);
    const por = ejecutadas.find(q => q.includes('ADD COLUMN repuesto_por'));
    expect(por).toContain('FOREIGN KEY (repuesto_por)');
    expect(por).toContain('ON DELETE SET NULL');
    expect(ejecutadas.some(q => q.includes('ADD INDEX idx_rev_mat_pendiente (faltan, repuesto_at)'))).toBe(true);
  });

  it('v51 no repite columnas ni índice si ya existen (segunda pasada)', async () => {
    const { ejecutadas } = mockDb({
      aplicadas: hasta('v50_revision_material'),
      columnas: [...COLUMNAS_V57, 'asignacion_revisiones_material.repuesto_at', 'asignacion_revisiones_material.repuesto_por'],
      indices: ['asignacion_revisiones_material.idx_rev_mat_pendiente'],
    });
    const { fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(ejecutadas.some(q => q.includes('ADD COLUMN repuesto_'))).toBe(false);
    expect(ejecutadas.some(q => q.includes('idx_rev_mat_pendiente ('))).toBe(false);
  });

  it('v52 crea tareas_programadas con el nombre de la tarea como clave, idempotente', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v51_revision_material_repuesto') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v52_tareas_programadas', 'v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const tabla = ejecutadas.find(q => q.includes('tareas_programadas ('));
    expect(tabla).toContain('CREATE TABLE IF NOT EXISTS tareas_programadas');
    expect(tabla).toContain('PRIMARY KEY (nombre)');
    for (const col of ['ultima_inicio_at', 'ultima_fin_at', 'ultimo_ok_at', 'duracion_ms', 'ultimo_error', 'instancia']) {
      expect(tabla).toContain(col);
    }
    expect(tabla).not.toMatch(/CURRENT_TIMESTAMP|NOW\(\)/);
  });

  it('v53 crea las 4 tablas del chat (utf8mb4, sin columnas de leído de Administración) y enciende menu_chat', async () => {
    const { ejecutadas } = mockDb({ aplicadas: hasta('v52_tareas_programadas') });
    const { aplicadas, fallida } = await runMigrations();

    expect(fallida).toBeNull();
    expect(aplicadas).toEqual(['v53_chat', 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    const conv = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS chat_conversaciones'));
    expect(conv).toContain('UNIQUE KEY uq_chat_trabajo (trabajo_id)');
    expect(conv).toContain('UNIQUE KEY uq_chat_empleado (empleado_id)');
    expect(conv).toContain('REFERENCES trabajos (id) ON DELETE CASCADE');
    expect(conv).not.toContain('admin_leido_hasta_id');
    expect(conv).not.toContain('admin_push_at');
    const msg = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS chat_mensajes'));
    expect(msg).toContain('KEY idx_chat_msg_conv (conversacion_id, id)');
    expect(msg).toContain('REFERENCES chat_conversaciones (id) ON DELETE CASCADE');
    const lec = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS chat_lecturas'));
    expect(lec).toContain('PRIMARY KEY (conversacion_id, user_id)');
    expect(lec).toContain('push_at');
    expect(ejecutadas.some(q => q.includes('CREATE TABLE IF NOT EXISTS chat_difusiones'))).toBe(true);
    for (const q of [conv, msg, lec]) {
      expect(q).toContain('utf8mb4');
      expect(q).not.toMatch(/CURRENT_TIMESTAMP|NOW\(\)/);
    }
    const flag = ejecutadas.find(q => q.includes("'menu_chat'"));
    expect(flag).toContain('INSERT IGNORE INTO app_features');
    expect(flag).toMatch(/'menu', 1, 99/);
  });

  // ── v55: permisos en BD ───────────────────────────────────
  describe('v55_permisos_bd', () => {
    const NUEVOS = PERMISOS_V55.map(([nombre]) => nombre);
    const llamadas = () => query.mock.calls.map(([sql, params]) => ({ sql, params: params || [] }));
    // Solo los de la v55: el de la v68 (botiquines) se prueba en su propio bloque
    const repartos = () => llamadas().filter(c => c.sql.includes('INSERT IGNORE INTO role_permissions')
      && c.sql.includes('JOIN permissions p ON p.nombre = ?') && NUEVOS.includes(c.params[0]));

    it('crea los 13 permisos y reparte cada uno a sus roles', async () => {
      const { ledger } = mockDb({ aplicadas: hasta('v53_chat') });
      const { aplicadas, fallida } = await runMigrations();

      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
      expect(ledger).toContain('v55_permisos_bd');
      expect(NUEVOS).toHaveLength(13);
      const altas = llamadas().filter(c => c.sql.startsWith('INSERT IGNORE INTO permissions') && NUEVOS.includes(c.params[0]));
      expect(altas.map(c => c.params[0])).toEqual(NUEVOS);
      expect(altas.every(c => c.params[1].length > 10)).toBe(true);
      const porPermiso = Object.fromEntries(repartos().map(c => [c.params[0], c.params.slice(1)]));
      expect(porPermiso).toEqual(REPARTO_V55);
    });

    it('no reparte un permiso que ya tiene algún rol', async () => {
      mockDb({ aplicadas: hasta('v53_chat'), repartidos: ['ver_informes'] });
      await runMigrations();

      const reparto = repartos();
      expect(reparto.some(c => c.params[0] === 'ver_informes')).toBe(false);
      expect(reparto).toHaveLength(NUEVOS.length - 1);
    });

    it('da todo al superadmin menos trabajo_de_campo', async () => {
      mockDb({ aplicadas: hasta('v53_chat') });
      await runMigrations();

      const q = llamadas().find(c => c.sql.includes("r.nombre = 'superadmin'") && c.sql.includes("p.nombre <> 'trabajo_de_campo'"));
      expect(q).toBeDefined();
      expect(q.sql).toContain("p.nombre <> 'trabajo_de_campo'");
    });

    it('avisa si administrador o gestor no tienen los 5 de v4', async () => {
      const logger = require('../../../utils/logger.utils');
      const aviso = jest.spyOn(logger, 'warn').mockImplementation(() => {});
      mockDb({ aplicadas: hasta('v53_chat'), faltanDeV4: { gestor: 3 } });
      await runMigrations();

      const deV55 = aviso.mock.calls.map(c => c[0]).filter(m => /^v55/.test(m));
      expect(deV55).toHaveLength(1);
      expect(deV55[0]).toMatch(/gestor.*3\/5/);
      aviso.mockRestore();
    });

    it('REPARTO_V55 (+ los 5 de v4) es lo que el helper de tests espera por rol', () => {
      const porRol = {};
      for (const [permiso, roles] of Object.entries({ ...REPARTO_V55, ...REPARTO_V68, ...REPARTO_V71, ...REPARTO_V77 })) {
        for (const r of roles) (porRol[r] ||= []).push(permiso);
      }
      // la v69 reparte el suyo solo al administrador
      for (const [permiso, roles] of Object.entries(REPARTO_V69)) {
        for (const r of roles) (porRol[r] ||= []).push(permiso);
      }
      porRol.administrador = [...V4, ...porRol.administrador];
      porRol.gestor = [...V4, ...porRol.gestor];
      const { superadmin, ...esperados } = PERMISOS_POR_ROL;
      for (const [rol, permisos] of Object.entries(esperados)) {
        expect([...(porRol[rol] || [])].sort()).toEqual([...permisos].sort());
      }
      // El superadmin tiene todos menos trabajo_de_campo (los de la v68, v69, v71 y v77 van aparte)
      expect([...superadmin].sort()).toEqual([...V4, ...NUEVOS, 'gestionar_botiquines', ...PERMISOS_V69.map(([n]) => n), ...PERMISOS_V71.map(([n]) => n), ...PERMISOS_V77.map(([n]) => n)].filter(p => p !== 'trabajo_de_campo').sort());
    });
  });

  // Tanda 2 de la retirada del v25 (2026-12-08): la v54 ya se aplica.
  it('la v54 ya va en MIGRATIONS (tanda 2) y no queda nada pendiente de tanda', () => {
    expect(MIGRATIONS.map(m => m.name)).toContain('v54_retirar_v25');
    expect(PENDIENTES_DE_TANDA.has('v54_retirar_v25')).toBe(false);
    expect(PENDIENTES_DE_TANDA.size).toBe(0);
    expect(MIGRATIONS).toEqual(TODAS_LAS_MIGRACIONES);
  });

  // ── v54: fuera el modelo v25 ──────────────────────────────
  describe('v54_retirar_v25', () => {
    const COLUMNAS_V25 = ['trabajos.activado_por', 'trabajos.motivo_finalizacion_anticipada',
                          'vehicle_images.trabajo_id', 'vehicle_incidencias.trabajo_id'];
    const TABLAS_V25 = ['trabajo_vehiculo_responsables', 'trabajo_vehiculos'];
    const completo = (extra = {}) => mockDb({
      aplicadas: [...hasta('v53_chat'), 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos'],
      tablas: TABLAS_V25, columnas: COLUMNAS_V25,
      fks: {
        'vehicle_incidencias.trabajo_id': ['vehicle_incidencias_ibfk_2'],
        'trabajos.activado_por': ['fk_trabajos_activado_por'],
        'vehicle_images.trabajo_id': ['fk_vi_trabajo'],
      },
      indicesDeColumna: {
        'vehicle_images.trabajo_id': ['idx_vi_trabajo'],
        'trabajos.activado_por': ['fk_trabajos_activado_por'],
        'vehicle_incidencias.trabajo_id': ['vehicle_incidencias_ibfk_2'],
      },
      ...extra,
    });

    it('con todo vacío quita las tablas (la de responsables primero), y por columna FK, índice y columna', async () => {
      const { ejecutadas, ledger } = completo();
      const { aplicadas, fallida } = await runMigrations(TODAS_LAS_MIGRACIONES);

      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v54_retirar_v25', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
      expect(ledger).toContain('v54_retirar_v25');
      const ddl = ejecutadas.filter(q => /^(DROP|ALTER)/.test(q));
      const pos = (frag) => ddl.findIndex(q => q.includes(frag));
      expect(pos('DROP TABLE IF EXISTS trabajo_vehiculo_responsables')).toBeGreaterThan(-1);
      expect(pos('DROP TABLE IF EXISTS trabajo_vehiculo_responsables'))
        .toBeLessThan(pos('DROP TABLE IF EXISTS trabajo_vehiculos'));
      // Cada FK antes que su índice y que su columna
      for (const [tabla, col, fk, idx] of [
        ['vehicle_incidencias', 'trabajo_id', 'vehicle_incidencias_ibfk_2', 'vehicle_incidencias_ibfk_2'],
        ['trabajos', 'activado_por', 'fk_trabajos_activado_por', 'fk_trabajos_activado_por'],
        ['vehicle_images', 'trabajo_id', 'fk_vi_trabajo', 'idx_vi_trabajo'],
      ]) {
        const iFk  = pos(`ALTER TABLE ${tabla} DROP FOREIGN KEY \`${fk}\``);
        const iIdx = pos(`ALTER TABLE ${tabla} DROP INDEX \`${idx}\``);
        const iCol = pos(`ALTER TABLE ${tabla} DROP COLUMN ${col}`);
        expect(iFk).toBeGreaterThan(-1);
        expect(iIdx).toBeGreaterThan(iFk);
        expect(iCol).toBeGreaterThan(iIdx);
      }
      expect(pos('ALTER TABLE trabajos DROP COLUMN motivo_finalizacion_anticipada')).toBeGreaterThan(-1);
      // Primero se comprueba todo y luego se borra: ningún DDL antes del último conteo
      const ultimoConteo = ejecutadas.map(q => q.startsWith('SELECT COUNT(*) AS n')).lastIndexOf(true);
      const primerDdl = ejecutadas.findIndex(q => /^(DROP|ALTER)/.test(q));
      expect(ultimoConteo).toBeLessThan(primerDdl);
    });

    it('si quedan filas en una tabla se para antes de tocar nada y no queda apuntada', async () => {
      const { ejecutadas, ledger } = completo({ conteos: { trabajo_vehiculos: 3 } });
      const { aplicadas, fallida } = await runMigrations(TODAS_LAS_MIGRACIONES);

      expect(fallida).toBe('v54_retirar_v25');
      expect(aplicadas).toEqual([]);
      expect(ledger).not.toContain('v54_retirar_v25');
      expect(ejecutadas.some(q => /^(DROP|ALTER)/.test(q))).toBe(false);
    });

    it('si queda algún valor en una columna se para antes de tocar nada', async () => {
      const { ejecutadas, ledger } = completo({ conteos: { 'vehicle_images.trabajo_id': 1 } });
      const { fallida } = await runMigrations(TODAS_LAS_MIGRACIONES);

      expect(fallida).toBe('v54_retirar_v25');
      expect(ledger).not.toContain('v54_retirar_v25');
      expect(ejecutadas.some(q => /^(DROP|ALTER)/.test(q))).toBe(false);
    });

    it('ya retirado (sin tablas ni columnas) se apunta sin ningún DROP ni ALTER', async () => {
      const { ejecutadas, ledger } = mockDb({ aplicadas: [...hasta('v53_chat'), 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales'] });
      const { aplicadas, fallida } = await runMigrations(TODAS_LAS_MIGRACIONES);

      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v54_retirar_v25']);
      expect(ledger).toContain('v54_retirar_v25');
      expect(ejecutadas.some(q => /^(DROP|ALTER)/.test(q))).toBe(false);
    });
  });

  // ── v56: fuera los flags que ya no deciden nada (se aplica desde la tanda 2) ──
  // ── v57: sesiones robadas y último acceso ─────────────────
  describe('v57_sesiones_accesos', () => {
    it('añade users.ultimo_acceso_at y refresh_tokens.rotado_a, opcionales', async () => {
      const { ejecutadas } = mockDb({ aplicadas: [...hasta('v53_chat'), 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales'] });
      const { aplicadas, fallida } = await runMigrations();

      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v57_sesiones_accesos']);
      const acceso = ejecutadas.find(q => q.includes('ADD COLUMN ultimo_acceso_at'));
      expect(acceso).toContain('ALTER TABLE users');
      expect(acceso).toContain('DATETIME NULL DEFAULT NULL');
      const rotado = ejecutadas.find(q => q.includes('ADD COLUMN rotado_a'));
      expect(rotado).toContain('ALTER TABLE refresh_tokens');
      expect(rotado).toContain('INT UNSIGNED NULL DEFAULT NULL');
    });

    it('no repite las columnas si ya existen', async () => {
      const { ejecutadas } = mockDb({ aplicadas: [...hasta('v53_chat'), 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales'], columnas: COLUMNAS_V57 });
      const { fallida } = await runMigrations();

      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    });
  });

  describe('v56_retirar_flags_decididos', () => {
    it('ya va en MIGRATIONS (tanda 2, 2026-12-08)', () => {
      expect(MIGRATIONS.map(m => m.name)).toContain('v56_retirar_flags_decididos');
      expect(PENDIENTES_DE_TANDA.has('v56_retirar_flags_decididos')).toBe(false);
    });

    it('borra los 13 flags retirados y no toca menu_chat', async () => {
      const { ledger } = mockDb({ aplicadas: [...hasta('v53_chat'), 'v54_retirar_v25', 'v55_permisos_bd', 'v57_sesiones_accesos'] });
      const { aplicadas, fallida } = await runMigrations(TODAS_LAS_MIGRACIONES);

      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v56_retirar_flags_decididos', 'v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
      expect(ledger).toContain('v56_retirar_flags_decididos');
      const borrado = query.mock.calls.find(([sql]) => String(sql).includes('DELETE FROM app_features'));
      expect(borrado).toBeDefined();
      const claves = borrado[1];
      expect(claves).toHaveLength(13);
      expect(claves).not.toContain('menu_chat');
      expect(claves).toEqual(expect.arrayContaining(['menu_flota', 'menu_asignaciones', 'menu_mis_trabajos']));
    });
  });

  // ── v58: anonimización de empleados de baja (mapa §6.5) ──
  describe('v58_anonimizacion', () => {
    it('añade las 5 columnas DATETIME NULL a users y fecha las bajas que ya había', async () => {
      const { ejecutadas } = mockDb({ aplicadas: [...hasta('v53_chat'), 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos'] });
      const { aplicadas, fallida } = await runMigrations();

      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v58_anonimizacion', 'v59_reposicion_descartar', 'v60_medicacion', 'v61_trabajos_encadenados', 'v62_comprobaciones_fin', 'v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
      for (const col of ['ultimo_acceso_at', 'baja_at', 'aviso_anonimizar_at', 'conservar_hasta', 'anonimizado_at']) {
        expect(ejecutadas).toContain(`ALTER TABLE users ADD COLUMN ${col} DATETIME NULL`);
      }
      const relleno = ejecutadas.find(q => q.includes('SET baja_at'));
      expect(relleno).toMatch(/COALESCE\(deleted_at, updated_at\)/);
      expect(relleno).toMatch(/activo = 0 AND baja_at IS NULL/);
    });

    it('no repite las columnas si ya existen', async () => {
      const { ejecutadas } = mockDb({ aplicadas: [...hasta('v53_chat'), 'v54_retirar_v25', 'v55_permisos_bd', 'v56_retirar_flags_decididos', 'v57_sesiones_accesos'], columnas: COLUMNAS_V58 });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    });
  });

  // ── v60: medicación de ambulancias y Enfermería (mapa §2.13) ──
  describe('v60_medicacion', () => {
    // v61 corre detrás: se da por aplicada para medir solo la v60
    const TODAS_MENOS_V60 = TODAS.filter(n => n !== 'v60_medicacion');

    it('va en la lista y no en las pendientes de tanda', () => {
      expect(TODAS).toContain('v60_medicacion');
      expect(PENDIENTES_DE_TANDA.has('v60_medicacion')).toBe(false);
    });

    it('crea las cuatro tablas, con el UNIQUE de lote sobre la columna generada', async () => {
      const { ejecutadas } = mockDb({ aplicadas: TODAS_MENOS_V60 });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v60_medicacion']);
      for (const tabla of ['medicamentos', 'medicacion_ubicaciones', 'medicacion_lotes', 'medicacion_movimientos']) {
        expect(ejecutadas.some(q => q.includes(`CREATE TABLE IF NOT EXISTS ${tabla} `))).toBe(true);
      }
      const lotes = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS medicacion_lotes'));
      expect(lotes).toMatch(/cad_clave\s+DATE AS \(IFNULL\(caducidad, '9999-12-31'\)\) STORED/);
      expect(lotes).toMatch(/UNIQUE KEY uq_medicacion_lote \(ubicacion_id, medicamento_id, cad_clave\)/);
    });

    it('carga 46 medicamentos sin repetir ningún par (nombre, tipo)', async () => {
      const { ejecutadas } = mockDb({ aplicadas: TODAS_MENOS_V60 });
      const llamadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes('INSERT IGNORE INTO medicamentos')) llamadas.push(params);
        return base(sql, params);
      });
      await runMigrations();
      expect(ejecutadas.filter(q => q.includes('INSERT IGNORE INTO medicamentos'))).toHaveLength(46);
      const pares = llamadas.map(p => `${p[0]}|${p[1]}`);
      expect(new Set(pares).size).toBe(46);
      expect(llamadas.find(p => p[0] === 'ADRENALINA')[2]).toBe(7);
    });

    it('crea Enfermería sin mínimo y una ubicación por vehículo, salvo VAL y VIR', async () => {
      mockDb({ aplicadas: TODAS_MENOS_V60, filas: { vehicles: [
        { id: 1, alias: 'UVI-03' }, { id: 2, alias: 'V.A.L.' }, { id: 3, alias: 'V.I.R.-01' }, { id: 4, alias: null },
      ] } });
      const insertadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes('INSERT') && sql.includes('INTO medicacion_ubicaciones')) insertadas.push({ sql, params });
        return base(sql, params);
      });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      const enfermeria = insertadas.filter(i => i.sql.includes("'enfermeria'"));
      expect(enfermeria).toHaveLength(1);
      expect(enfermeria[0].sql).toMatch(/NULL, 1, 0/);
      const ids = insertadas.filter(i => i.sql.includes("'ambulancia'")).map(i => i.params[0]);
      expect(ids).toEqual([1, 4]);
    });

    it('no repite Enfermería si ya existe', async () => {
      mockDb({ aplicadas: TODAS_MENOS_V60 });
      const insertadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes("WHERE tipo = 'enfermeria'")) return [[{ id: 9 }]];
        if (sql.includes("'enfermeria', NULL")) insertadas.push(sql);
        return base(sql, params);
      });
      await runMigrations();
      expect(insertadas).toHaveLength(0);
    });
  });

  // ── v61: trabajos encadenados (mapa §6.1) ──
  describe('v61_trabajos_encadenados', () => {
    const TODAS_MENOS_V61 = TODAS.filter(n => n !== 'v61_trabajos_encadenados');

    it('añade tramo_de y trabajo_padre_id con índice y FK ON DELETE SET NULL', async () => {
      const { ejecutadas } = mockDb({ aplicadas: TODAS_MENOS_V61 });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v61_trabajos_encadenados']);
      const tramo = ejecutadas.find(q => q.includes('ADD COLUMN tramo_de'));
      expect(tramo).toMatch(/ADD INDEX idx_al_tramo_de \(tramo_de\)/);
      expect(tramo).toMatch(/REFERENCES asignaciones_libres \(id\) ON DELETE SET NULL/);
      const padre = ejecutadas.find(q => q.includes('ADD COLUMN trabajo_padre_id'));
      expect(padre).toMatch(/ADD INDEX idx_trabajos_padre \(trabajo_padre_id\)/);
      expect(padre).toMatch(/REFERENCES trabajos \(id\) ON DELETE SET NULL/);
    });

    it('no repite las columnas si ya existen', async () => {
      const { ejecutadas } = mockDb({ aplicadas: TODAS_MENOS_V61, columnas: ['asignaciones_libres.tramo_de', 'trabajos.trabajo_padre_id',
                      'asignaciones_libres.comprobaciones_fin'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN tramo_de') || q.includes('ADD COLUMN trabajo_padre_id'))).toBe(false);
    });
  });

  describe('v63_avisos_chat_todos', () => {
    const previas = () => [...hasta('v62_comprobaciones_fin')];

    it('añade la columna y la enciende solo para fjtamayo', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v63_avisos_chat_todos', 'v64_ampularios', 'v65_coordinador_como_conductor', 'v66_ropa', 'v67_gasto_durante_servicio', 'v68_botiquines', 'v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
      const col = ejecutadas.find(q => q.includes('ADD COLUMN avisos_chat_todos'));
      expect(col).toContain('TINYINT(1) NOT NULL DEFAULT 0');
      expect(ejecutadas).toContain("UPDATE users SET avisos_chat_todos = 1 WHERE username = 'fjtamayo'");
    });

    it('con la columna ya creada no la repite ni vuelve a encender el flag', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['users.avisos_chat_todos', 'medicacion_ubicaciones.nombre', 'trabajos.coordinador_como_conductor', 'medicamentos.es_suero', 'trabajos.presupuesto_id', 'material_movimientos.botiquin_id', 'asignacion_gasto_tandas.botiquin_id', ...COLUMNAS_V72] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('avisos_chat_todos = 1'))).toBe(false);
      expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    });
  });

  describe('v65_coordinador_como_conductor', () => {
    const previas = () => TODAS.filter(n => n !== 'v65_coordinador_como_conductor');

    it('añade la casilla al trabajo, apagada por defecto', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v65_coordinador_como_conductor']);
      const col = ejecutadas.find(q => q.includes('ADD COLUMN coordinador_como_conductor'));
      expect(col).toContain('TINYINT(1) NOT NULL DEFAULT 0');
    });

    it('con la columna ya creada no la repite', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['trabajos.coordinador_como_conductor'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    });
  });

  // ── v67: gasto durante el servicio (mapa §2.10) ──
  describe('v67_gasto_durante_servicio', () => {
    const previas = () => TODAS.filter(n => n !== 'v67_gasto_durante_servicio');

    it('crea las tablas de tandas y medicación, y marca los sueros por nombre', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v67_gasto_durante_servicio']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN es_suero'))).toContain('TINYINT(1) NOT NULL DEFAULT 0');
      expect(ejecutadas.some(q => q.includes("SET es_suero = 1 WHERE nombre LIKE '%suero%'"))).toBe(true);
      const tandas = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_gasto_tandas'));
      // La idempotencia de la cola sin red descansa en este UNIQUE
      expect(tandas).toContain('UNIQUE KEY uq_gasto_tanda_cliente (asignacion_id, cliente_id)');
      expect(tandas).toContain('ON DELETE CASCADE');
      const med = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_medicacion'));
      expect(med).toContain('movimiento_id');
      expect(med).toContain('ajuste_id');
    });

    it('con la columna ya creada no la repite', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['medicamentos.es_suero'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    });
  });

  // ── v68: botiquines (mapa §2.15) ──
  describe('v68_botiquines', () => {
    const previas = () => TODAS.filter(n => n !== 'v68_botiquines');

    it('crea las tablas, amplía el ENUM del almacén y reparte el permiso a administrador y gestor', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v68_botiquines']);
      for (const t of ['botiquines', 'asignacion_botiquines', 'botiquin_movimientos', 'asignacion_botiquin_material']) {
        expect(ejecutadas.some(q => q.includes(`CREATE TABLE IF NOT EXISTS ${t} `))).toBe(true);
      }
      expect(ejecutadas.find(q => q.includes('MODIFY COLUMN tipo')))
        .toContain("ENUM('entrada','salida_ambulancia','salida_otros','descarte','ajuste','salida_botiquin','devolucion_botiquin')");
      expect(ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS asignacion_botiquines')))
        .toContain('UNIQUE KEY uq_asig_botiquin (asignacion_id, botiquin_id)');
      expect(ejecutadas.some(q => q.includes('ADD COLUMN botiquin_id') && q.includes('material_movimientos'))).toBe(true);
      expect(ejecutadas.some(q => q.includes('ADD COLUMN botiquin_id') && q.includes('asignacion_gasto_tandas'))).toBe(true);
      const reparto = query.mock.calls.find(([sql, p]) => sql.includes('JOIN permissions p ON p.nombre = ?') && p?.[0] === 'gestionar_botiquines');
      expect(reparto[1]).toEqual(['gestionar_botiquines', 'administrador', 'gestor']);
      expect(REPARTO_V68).toEqual({ gestionar_botiquines: ['administrador', 'gestor'] });
    });

    it('con las columnas ya creadas no las repite', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['material_movimientos.botiquin_id', 'asignacion_gasto_tandas.botiquin_id'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN'))).toBe(false);
    });
  });

  // ── v69: presupuestos y clientes (mapa §2.17) ──
  describe('v69_presupuestos', () => {
    const previas = () => TODAS.filter(n => n !== 'v69_presupuestos');
    const llamadas = () => query.mock.calls.map(([sql, params]) => ({ sql, params: params || [] }));

    it('crea las 5 tablas, con la numeración y el documento únicos', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v69_presupuestos']);
      for (const t of ['presupuesto_contadores', 'clientes', 'presupuestos', 'presupuesto_lineas', 'presupuesto_ajustes']) {
        const q = ejecutadas.find(s => s.includes(`CREATE TABLE IF NOT EXISTS ${t} `));
        expect(q).toBeDefined();
        expect(q).toContain('utf8mb4_unicode_ci');
        expect(q).not.toMatch(/CURRENT_TIMESTAMP|NOW\(\)/);
      }
      const cont = ejecutadas.find(s => s.includes('CREATE TABLE IF NOT EXISTS presupuesto_contadores'));
      expect(cont).toContain('max_usado');
      expect(ejecutadas.find(s => s.includes('CREATE TABLE IF NOT EXISTS clientes'))).toContain('UNIQUE KEY uq_cliente_documento (documento)');
      const pre = ejecutadas.find(s => s.includes('CREATE TABLE IF NOT EXISTS presupuestos '));
      expect(pre).toContain('UNIQUE KEY uq_presupuesto_numero (anio, numero)');
      expect(pre).toContain('REFERENCES clientes (id) ON DELETE RESTRICT');
      expect(ejecutadas.find(s => s.includes('CREATE TABLE IF NOT EXISTS presupuesto_lineas'))).toContain('ON DELETE CASCADE');
    });

    it('siembra los ajustes (sin CIF ni dirección) con las 6 condiciones y NO siembra contador', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      await runMigrations();
      const ajustes = llamadas().find(c => c.sql.includes('INSERT IGNORE INTO presupuesto_ajustes'));
      expect(ajustes.sql).toContain('VALUES (1, ?, NULL, NULL');
      expect(ajustes.params[0]).toBe('VAP Servicios Sanitarios S.L.U.');
      expect(ajustes.params).toContain('ES68 0182 2256 3902 0157 7900');
      expect(JSON.parse(ajustes.params[9])).toHaveLength(6);
      expect(ejecutadas.some(s => s.includes('INSERT') && s.includes('presupuesto_contadores'))).toBe(false);
    });

    it('da el permiso solo al administrador (y su fila al superadmin)', async () => {
      mockDb({ aplicadas: previas() });
      await runMigrations();
      expect(llamadas().filter(c => c.sql.startsWith('INSERT IGNORE INTO permissions'))
        .map(c => c.params[0])).toEqual(PERMISOS_V69.map(([n]) => n));
      const reparto = llamadas().find(c => c.sql.includes('INSERT IGNORE INTO role_permissions') && c.sql.includes('r.nombre IN'));
      expect(reparto.params).toEqual(['administrador', 'superadmin', 'gestionar_presupuestos']);
      expect(REPARTO_V69).toEqual({ gestionar_presupuestos: ['administrador'] });
    });

    it('no resucita el permiso si algún rol ya lo tiene (alguien lo revocó a mano)', async () => {
      mockDb({ aplicadas: previas(), repartidos: ['gestionar_presupuestos'] });
      await runMigrations();
      expect(llamadas().some(c => c.sql.includes('INSERT IGNORE INTO role_permissions') && c.sql.includes('r.nombre IN'))).toBe(false);
    });

    it('una segunda pasada no vuelve a aplicarla', async () => {
      mockDb({ aplicadas: TODAS });
      const { aplicadas } = await runMigrations();
      expect(aplicadas).toEqual([]);
    });
  });

  // ── v64: ampularios (mapa §2.13) ──
  describe('v64_ampularios', () => {
    const MENOS_V64 = TODAS.filter(n => n !== 'v64_ampularios');

    it('amplía el ENUM, añade nombre y crea los cuatro ampularios sin mínimo', async () => {
      const { ejecutadas } = mockDb({ aplicadas: MENOS_V64 });
      const insertadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes("VALUES ('ampulario'")) insertadas.push(params[0]);
        return base(sql, params);
      });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v64_ampularios']);
      expect(ejecutadas.find(q => q.includes('MODIFY COLUMN tipo'))).toContain("ENUM('ambulancia','enfermeria','ampulario')");
      expect(ejecutadas.find(q => q.includes('ADD COLUMN nombre'))).toContain('VARCHAR(60) NULL');
      expect(insertadas).toEqual(['Ampulario 1', 'Ampulario 2', 'Ampulario críticos 1', 'Ampulario críticos 2']);
    });

    it('no repite un ampulario que ya existe ni la columna', async () => {
      mockDb({ aplicadas: MENOS_V64, columnas: ['medicacion_ubicaciones.nombre'] });
      const insertadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes("WHERE tipo = 'ampulario'")) return [[{ id: 5 }]];
        if (sql.includes("VALUES ('ampulario'") || sql.includes('ADD COLUMN nombre')) insertadas.push(sql);
        return base(sql, params);
      });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(insertadas).toHaveLength(0);
    });
  });

  describe('v72_postulantes_perfil', () => {
    const previas = () => TODAS.filter(n => n !== 'v72_postulantes_perfil');

    it('añade perfil y carnet con su origen, el índice y amplía el ENUM de las correcciones', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v72_postulantes_perfil']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN perfil ENUM'))).toContain("ENUM('tes','enfermeria','medicina') NULL");
      for (const c of ['perfil_origen', 'carnet_origen']) {
        expect(ejecutadas.find(q => q.includes(`ADD COLUMN ${c} `))).toContain("ENUM('cv','correo','manual') NULL");
      }
      expect(ejecutadas.find(q => q.includes('ADD COLUMN carnet '))).toContain('TINYINT(1) NULL');
      expect(ejecutadas.find(q => q.includes('ADD COLUMN carnet_tipos '))).toContain('VARCHAR(60)');
      expect(ejecutadas.some(q => q.includes('ADD INDEX idx_postulante_perfil'))).toBe(true);
      expect(ejecutadas.find(q => q.includes('MODIFY COLUMN campo')))
        .toContain("ENUM('nombre','email','telefono','otro','perfil','carnet') NOT NULL");
    });

    it('no repite columnas ni índice si ya existen', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: COLUMNAS_V72, indices: ['postulantes.idx_postulante_perfil'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN') || q.includes('ADD INDEX'))).toBe(false);
    });
  });

  // ── v76: la VIR y la SVA no llevan revisión de material (mapa §6.1) ──
  describe('v76_vehiculo_revision_material', () => {
    const previas = () => TODAS.filter(n => n !== 'v76_vehiculo_revision_material');

    it('añade vehicles.revision_material a 1 y siembra a 0 solo V.I.R.-01 y V.A.L. (no VALDEMORO)', async () => {
      const { ejecutadas, updates } = mockDb({
        aplicadas: previas(),
        filas: { vehicles: [
          { id: 1, alias: 'Ambulancia 01' }, { id: 2, alias: 'V.I.R.-01' },
          { id: 3, alias: 'V.A.L.' }, { id: 4, alias: 'VALDEMORO' }] },
      });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v76_vehiculo_revision_material']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN revision_material'))).toMatch(/TINYINT\(1\) NOT NULL DEFAULT 1/);
      const marcas = updates.filter(u => u.sql.startsWith('UPDATE vehicles SET revision_material = 0'));
      expect(marcas.map(u => u.params[0])).toEqual([2, 3]);
    });

    it('con la columna ya creada no la repite ni vuelve a sembrar', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['vehicles.revision_material'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('revision_material'))).toBe(false);
    });
  });

  // ── v75: teléfono de contacto del servicio/paciente (mapa §6.2) ──
  describe('v75_trabajo_telefono_contacto', () => {
    const previas = () => TODAS.filter(n => n !== 'v75_trabajo_telefono_contacto');

    it('añade trabajos.telefono_contacto opcional, detrás del enlace de Maps', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v75_trabajo_telefono_contacto']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN telefono_contacto')))
        .toMatch(/VARCHAR\(30\) NULL DEFAULT NULL[\s\S]*AFTER ubicacion_url/);
    });

    it('con la columna ya creada no la repite', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['trabajos.telefono_contacto'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN telefono_contacto'))).toBe(false);
    });
  });

  // ── v74: trabajo de pruebas/formación (mapa §2.7) ──
  describe('v74_trabajo_formacion', () => {
    it('añade trabajos.formacion a 0 por defecto: lo que ya hay sigue contando', async () => {
      const { ejecutadas } = mockDb({ aplicadas: TODAS.filter(n => n !== 'v74_trabajo_formacion') });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v74_trabajo_formacion']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN formacion')))
        .toContain('TINYINT(1) NOT NULL DEFAULT 0');
    });
  });

  // ── v78: fotos opcionales del trabajo (mapa §6.1) ──
  describe('v78_trabajo_fotos_opcionales', () => {
    it('añade trabajos.fotos_opcionales a 0 por defecto: lo que ya hay sigue pidiendo fotos', async () => {
      const { ejecutadas } = mockDb({ aplicadas: TODAS.filter(n => n !== 'v78_trabajo_fotos_opcionales') });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v78_trabajo_fotos_opcionales']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN fotos_opcionales')))
        .toContain('TINYINT(1) NOT NULL DEFAULT 0');
    });
  });

  // ── v73: el logo del presupuesto (mapa §2.17) ──
  describe('v73_presupuestos_logo', () => {
    const previas = () => TODAS.filter(n => n !== 'v73_presupuestos_logo');

    it('añade presupuestos.logo con VAPSS por defecto', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v73_presupuestos_logo']);
      expect(ejecutadas.find(q => q.includes('ADD COLUMN logo')))
        .toContain("ENUM('vapss','viana') NOT NULL DEFAULT 'vapss'");
    });

    it('con la columna ya creada no la repite', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['presupuestos.logo'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(q => q.includes('ADD COLUMN logo'))).toBe(false);
    });
  });

  // ── v70: el trabajo enlazado a su presupuesto (mapa §2.17, fase 2) ──
  describe('v70_trabajos_presupuesto', () => {
    const previas = () => TODAS.filter(n => n !== 'v70_trabajos_presupuesto');

    it('añade trabajos.presupuesto_id con índice y FK ON DELETE SET NULL', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v70_trabajos_presupuesto']);
      const q = ejecutadas.find(s => s.includes('ADD COLUMN presupuesto_id'));
      expect(q).toContain('INT UNSIGNED NULL DEFAULT NULL');
      expect(q).toContain('idx_trabajo_presupuesto');
      expect(q).toContain('REFERENCES presupuestos (id) ON DELETE SET NULL');
    });

    it('con la columna ya creada no la repite', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas(), columnas: ['trabajos.presupuesto_id'] });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(ejecutadas.some(s => s.includes('ADD COLUMN presupuesto_id'))).toBe(false);
    });
  });

  // ── v77: continuar sin fotos (mapa §6.1) ──
  describe('v77_omitir_fotos_vehiculo', () => {
    const previas = () => TODAS.filter(n => n !== 'v77_omitir_fotos_vehiculo');
    const llamadas = () => query.mock.calls.map(([sql, params]) => ({ sql, params: params || [] }));

    it('añade las 4 columnas, con FK a users en las dos de quién', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v77_omitir_fotos_vehiculo']);
      for (const momento of ['inicio', 'fin']) {
        expect(ejecutadas.find(q => q.includes(`ADD COLUMN fotos_${momento}_omitidas_at`))).toContain('DATETIME NULL DEFAULT NULL');
        const por = ejecutadas.find(q => q.includes(`ADD COLUMN fotos_${momento}_omitidas_por`));
        expect(por).toContain('INT UNSIGNED NULL DEFAULT NULL');
        expect(por).toContain('ON DELETE SET NULL');
      }
    });

    it('crea el permiso, lo reparte solo al administrador y da la fila al superadmin', async () => {
      mockDb({ aplicadas: previas() });
      await runMigrations();
      const alta = llamadas().find(c => c.sql.startsWith('INSERT IGNORE INTO permissions'));
      expect(alta.params[0]).toBe('omitir_fotos_vehiculo');
      const reparto = llamadas().find(c => c.sql.includes('JOIN permissions p ON p.nombre = ?'));
      expect(reparto.params).toEqual(['omitir_fotos_vehiculo', 'administrador']);
      expect(REPARTO_V77).toEqual({ omitir_fotos_vehiculo: ['administrador'] });
      expect(llamadas().some(c => c.sql.includes("r.nombre = 'superadmin'") && c.sql.includes("p.nombre = 'omitir_fotos_vehiculo'"))).toBe(true);
    });

    it('no reparte el permiso si algún rol ya lo tiene', async () => {
      mockDb({ aplicadas: previas(), repartidos: ['omitir_fotos_vehiculo'] });
      await runMigrations();
      expect(llamadas().some(c => c.sql.includes('JOIN permissions p ON p.nombre = ?'))).toBe(false);
    });
  });

  // ── v71: postulantes (mapa §2.16). Va tras la v69 y la v70 ──
  describe('v71_postulantes', () => {
    const previas = () => TODAS.filter(n => n !== 'v71_postulantes');
    const llamadas = () => query.mock.calls.map(([sql, params]) => ({ sql, params: params || [] }));

    it('va tras la v69 (presupuestos) y la v70 (su fase 2); la v72 y la v73 detrás', () => {
      expect(TODAS.slice(-10)).toEqual(['v69_presupuestos', 'v70_trabajos_presupuesto', 'v71_postulantes', 'v72_postulantes_perfil', 'v73_presupuestos_logo', 'v74_trabajo_formacion', 'v75_trabajo_telefono_contacto', 'v76_vehiculo_revision_material', 'v77_omitir_fotos_vehiculo', 'v78_trabajo_fotos_opcionales']);
    });

    it('crea las tres tablas con el UNIQUE del Message-ID, el ENUM de estados sin «contratado» y el adjunto en BLOB', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v71_postulantes']);
      const p = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS postulantes '));
      expect(p).toContain('UNIQUE KEY uq_postulante_msg (message_id_hash)');
      expect(p).toContain("ENUM('nuevo','interesante','descartado','contactado') NOT NULL DEFAULT 'nuevo'");
      expect(p).not.toContain('contratado');
      const a = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS postulante_adjuntos'));
      expect(a).toContain('MEDIUMBLOB');
      expect(a).toContain('ON DELETE CASCADE');
      expect(ejecutadas.some(q => q.includes('CREATE TABLE IF NOT EXISTS postulantes_buzon'))).toBe(true);
    });

    it('guarda de dónde sale cada dato (*_origen), el texto del CV y el origen de las correcciones', async () => {
      const { ejecutadas } = mockDb({ aplicadas: previas() });
      await runMigrations();
      const p = ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS postulantes '));
      for (const c of ['nombre_origen', 'email_origen', 'telefono_origen']) expect(p).toContain(`${c} `);
      expect(p).toContain("ENUM('cv','correo','manual') NULL");
      expect(ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS postulante_adjuntos'))).toContain('texto          MEDIUMTEXT');
      expect(ejecutadas.find(q => q.includes('CREATE TABLE IF NOT EXISTS postulante_correcciones'))).toContain("origen         ENUM('cv','correo','manual')");
    });

    it('crea el permiso, lo reparte solo al administrador y da la fila al superadmin', async () => {
      mockDb({ aplicadas: previas() });
      await runMigrations();
      const alta = llamadas().find(c => c.sql.startsWith('INSERT IGNORE INTO permissions'));
      expect(alta.params[0]).toBe('ver_postulantes');
      const reparto = llamadas().find(c => c.sql.includes('JOIN permissions p ON p.nombre = ?'));
      expect(reparto.params).toEqual(['ver_postulantes', 'administrador']);
      expect(REPARTO_V71).toEqual({ ver_postulantes: ['administrador'] });
      expect(llamadas().some(c => c.sql.includes("r.nombre = 'superadmin'") && c.sql.includes("p.nombre = 'ver_postulantes'"))).toBe(true);
    });

    it('no reparte el permiso si algún rol ya lo tiene', async () => {
      mockDb({ aplicadas: previas(), repartidos: ['ver_postulantes'] });
      await runMigrations();
      expect(llamadas().some(c => c.sql.includes('JOIN permissions p ON p.nombre = ?'))).toBe(false);
    });
  });

  // ── v64: ampularios (mapa §2.13) ──
  describe('v64_ampularios', () => {
    const MENOS_V64 = TODAS.filter(n => n !== 'v64_ampularios');

    it('amplía el ENUM, añade nombre y crea los cuatro ampularios sin mínimo', async () => {
      const { ejecutadas } = mockDb({ aplicadas: MENOS_V64 });
      const insertadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes("VALUES ('ampulario'")) insertadas.push(params[0]);
        return base(sql, params);
      });
      const { aplicadas, fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(aplicadas).toEqual(['v64_ampularios']);
      expect(ejecutadas.find(q => q.includes('MODIFY COLUMN tipo'))).toContain("ENUM('ambulancia','enfermeria','ampulario')");
      expect(ejecutadas.find(q => q.includes('ADD COLUMN nombre'))).toContain('VARCHAR(60) NULL');
      expect(insertadas).toEqual(['Ampulario 1', 'Ampulario 2', 'Ampulario críticos 1', 'Ampulario críticos 2']);
    });

    it('no repite un ampulario que ya existe ni la columna', async () => {
      mockDb({ aplicadas: MENOS_V64, columnas: ['medicacion_ubicaciones.nombre'] });
      const insertadas = [];
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.includes("WHERE tipo = 'ampulario'")) return [[{ id: 5 }]];
        if (sql.includes("VALUES ('ampulario'") || sql.includes('ADD COLUMN nombre')) insertadas.push(sql);
        return base(sql, params);
      });
      const { fallida } = await runMigrations();
      expect(fallida).toBeNull();
      expect(insertadas).toHaveLength(0);
    });
  });
});
