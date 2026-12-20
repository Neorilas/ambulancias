/**
 * server.js - Punto de entrada del servidor Express
 * Sistema de Gestión de Ambulancias - API REST
 */

'use strict';

require('dotenv').config();

const express  = require('express');
const helmet   = require('helmet');
const cors     = require('cors');
const morgan   = require('morgan');
const compress = require('compression');
const path     = require('path');

const { testConnection } = require('./src/config/database');
const routes            = require('./src/routes/index');
const { errorHandler, notFound } = require('./src/middleware/error.middleware');
const { tokenVersionApp } = require('./src/middleware/versionApp.middleware');
const logger            = require('./src/utils/logger.utils');

const app  = express();
const PORT = process.env.PORT || 3001;
const API  = `/api/${process.env.API_VERSION || 'v1'}`;

// Caddy actúa como proxy inverso — confiar en X-Forwarded-For
app.set('trust proxy', 1);

// ============================================================
// Middlewares de seguridad y utilidad
// ============================================================

// Cabeceras de seguridad HTTP
// En PRO el Caddy común del Hetzner AÑADE X-Frame-Options, Referrer-Policy y
// nosniff a lo que manda esta API, sin quitar las nuestras: salen duplicadas.
// Por eso aquí llevan los MISMOS valores que allí. Con valores distintos
// (helmet trae SAMEORIGIN y no-referrer) un X-Frame-Options «DENY, SAMEORIGIN»
// lo descartan los navegadores entero. Si cambia uno, cambia el otro.
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // para imágenes
  xFrameOptions:  { action: 'deny' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  contentSecurityPolicy: {
    directives: { 'frame-ancestors': ["'none'"] },
  },
}));

// CORS configurado por entorno
app.use(cors({
  origin:      process.env.CORS_ORIGIN?.split(',') || 'http://localhost:5173',
  methods:     ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-App-Version'],
  credentials: true,
  // El frontend vive en vapss.net y la API en api.vapss.net, así que toda
  // llamada con Authorization lleva antes su preflight. Sin maxAge el
  // navegador apenas lo cachea (5 s en Chrome) y en el 4G de un técnico eso
  // es un ida y vuelta de más en casi cada petición. 24 h es el techo que
  // respetan Chrome y Firefox; pedir más no da más.
  maxAge: 86400,
}));

// Compresión gzip
app.use(compress());

// Logging HTTP
// Al final de cada línea, la versión de la app que llama (X-App-Version, «-»
// si no la manda): para medir cuántas apps viejas quedan antes de subir
// APP_VERSION_MINIMA (versionApp.middleware.js).
morgan.token('version-app', tokenVersionApp);
app.use(morgan(process.env.NODE_ENV === 'production' ? ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" app=:version-app' : 'dev', {
  // El sondeo del chat sin novedades (res.locals.sinRegistroHttp, lo pone
  // chat.controller) no se registra: multiplicaría las líneas del log. Los
  // errores (>= 400) siempre salen.
  skip: (req, res) => res.locals.sinRegistroHttp === true && res.statusCode < 400,
  stream: { write: (msg) => logger.http(msg.trim()) },
}));

// Parseo JSON y URL-encoded con límite de tamaño
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Servir archivos estáticos (imágenes subidas), solo con URL firmada por la
// API (src/utils/firmaUploads.utils.js). Sin firma válida, el mismo 404 que un
// fichero inexistente. UPLOADS_FIRMA=aviso es la marcha atrás: sirve igual y
// deja un warn (para un apuro tras el deploy, no para quedarse).
{
  const { firmaValida } = require('./src/utils/firmaUploads.utils');
  let ultimoAviso = 0;
  app.use('/uploads', (req, res, next) => {
    let valida = false;
    try {
      valida = firmaValida(req.baseUrl + req.path, req.query.e, req.query.s);
    } catch (err) {
      // Sin JWT_ACCESS_SECRET no hay firma posible: que la marcha atrás
      // (modo aviso) siga sirviendo en vez de dar 500 a todas las fotos.
      logger.error(`Firma de /uploads: ${err.message}`);
    }
    if (valida) return next();
    if (process.env.UPLOADS_FIRMA === 'aviso') {
      if (Date.now() - ultimoAviso > 60_000) {
        ultimoAviso = Date.now();
        logger.warn('Foto de /uploads pedida sin firma válida (UPLOADS_FIRMA=aviso: se sirve igual)');
      }
      return next();
    }
    // Sin eco de la URL: la query lleva la firma y acabaría en logs.
    return res.status(404).json({ success: false, message: 'Ruta no encontrada' });
  });
}
app.use('/uploads', express.static(
  path.join(__dirname, process.env.UPLOADS_DIR || 'uploads'),
  {
    maxAge:    '1d',
    setHeaders: (res) => {
      // private: la foto es de la empresa, que no la guarde ningún proxy.
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  }
));

// ============================================================
// Rutas API
// ============================================================
app.use(API, routes);

// Health check
app.get('/health', (_req, res) => {
  res.json({
    status:  'ok',
    version: process.env.npm_package_version || '1.0.0',
    env:     process.env.NODE_ENV,
    // Qué entorno es realmente: produccion o pre. Ambos corren con
    // NODE_ENV=production, así que sin esto no se distinguen desde fuera.
    appEnv:  process.env.APP_ENV || 'produccion',
    commit:  process.env.GIT_COMMIT || null,
    ts:      new Date().toISOString(),
  });
});

// ============================================================
// Manejo de errores (debe ir al final)
// ============================================================
app.use(notFound);
app.use(errorHandler);

// ============================================================
// Arranque del servidor
// ============================================================
async function connectWithRetry(retriesLeft = 10, delayMs = 3000) {
  try {
    await testConnection();
    logger.info('Conexión a MySQL establecida correctamente');
  } catch (err) {
    logger.error(`Error conectando a MySQL (${retriesLeft} intentos restantes): ${err.message}`);
    if (retriesLeft === 0) {
      logger.error('No se pudo conectar a MySQL tras todos los intentos. Saliendo.');
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, delayMs));
    return connectWithRetry(retriesLeft - 1, delayMs);
  }
}

async function startServer() {
  // Escuchar PRIMERO para que el health check de Railway responda
  // mientras se establece la conexión a la BD.
  await new Promise((resolve, reject) => {
    app.listen(PORT, (err) => {
      if (err) return reject(err);
      logger.info(`Servidor iniciado en puerto ${PORT} [${process.env.NODE_ENV}]`);
      logger.info(`API disponible en http://localhost:${PORT}${API}`);
      resolve();
    });
  });

  // Conectar a la BD con reintentos (no bloquea el health check)
  await connectWithRetry();

  // Migraciones pendientes (idempotentes, ver src/config/migrations.js).
  // El deploy ya las aplica antes de sustituir el contenedor
  // (scripts/migrar.js); aquí, si falla, solo se registra: no arrancar dejaría
  // la API caída en bucle con `restart: unless-stopped`.
  const { runMigrations } = require('./src/config/migrations');
  const { fallida } = await runMigrations();
  if (fallida) {
    logger.error(`Esquema de BD incompleto: la migración '${fallida}' no se aplicó. ` +
                 `La API puede devolver 500 hasta que se resuelva.`);
  }

  // Cron: auto-activar asignaciones programadas cuya fecha_inicio ya pasó
  const { query: dbQuery, transaction: dbTransaction } = require('./src/config/database');
  const { ahora } = require('./src/utils/fecha.utils');
  const avisosAsignacion = require('./src/services/avisosAsignacion.service');
  const estadoTrabajo = require('./src/services/estadoTrabajo.service');
  const vigilancia       = require('./src/services/vigilancia.service');
  // Todas las tareas de abajo pasan por este envoltorio: sin solape consigo
  // mismas, candado de MySQL entre contenedores y registro en
  // tareas_programadas (MAPA_CODIGO.md §2.1 «Tareas programadas»).
  const { programable } = require('./src/services/tareasProgramadas.service');
  const autoActivarPasada = async () => {
    // Cada bloque tiene su try/catch para que un fallo no impida los demás,
    // pero al final se relanza: si no, el envoltorio no lo ve y
    // tareas_programadas da la pasada por buena (ultimo_error siempre NULL).
    const fallos = [];
    try {
      // El instante lo pone Node, no MySQL: fecha_inicio está en UTC y NOW()
      // devolvía la hora del servidor, así que los programados se activaban
      // una o dos horas antes de tiempo.
      const ahoraUtc = ahora();
      // Las asignaciones ya no se activan de un UPDATE masivo: hay que avisar
      // por push de cada una, y para eso hace falta saber CUÁLES han cambiado.
      // Primero se seleccionan las candidatas con sus datos (el aviso lleva el
      // nombre de la ambulancia y el del técnico) y después se actualiza una a
      // una con el guard `estado = 'programada'`. Ese UPDATE es lo que reclama
      // la fila: si el responsable acaba de pulsar «Inicio de servicio» en ese
      // hueco, aquí afecta a 0 filas y no se manda un segundo aviso.
      const [programadas] = await dbQuery(
        `SELECT al.id, al.user_id, al.trabajo_id, t.nombre AS trabajo_nombre,
                al.solo_personal, v.alias AS vehiculo_alias, v.matricula,
                CONCAT(u.nombre,' ',u.apellidos) AS responsable_nombre
           FROM asignaciones_libres al
           -- LEFT: una asignación de solo personal (v43) también se activa a su hora
           LEFT JOIN vehicles v ON v.id = al.vehicle_id
           JOIN users u    ON u.id = al.user_id
           LEFT JOIN trabajos t ON t.id = al.trabajo_id
          WHERE al.estado = 'programada'
            AND al.fecha_inicio <= ?
            AND al.deleted_at IS NULL`,
        [ahoraUtc]
      );

      let activadas = 0;
      for (const asignacion of programadas) {
        const [res] = await dbQuery(
          `UPDATE asignaciones_libres SET estado = 'activa'
           WHERE id = ? AND estado = 'programada'`,
          [asignacion.id]
        );
        if (res.affectedRows === 0) continue;   // se adelantó el responsable
        activadas++;
        // El trabajo de esa ambulancia pasa a «activo» (estadoTrabajo.service).
        // Con su propio catch: un fallo aquí no puede dejar sin activar ni
        // sin aviso al resto de asignaciones del mismo tick.
        if (asignacion.trabajo_id) {
          try {
            // En su propia transacción: sincronizarEstadoTrabajo bloquea la fila
            // del trabajo para no cruzarse con un cierre que llegue a la vez
            await dbTransaction(conn => estadoTrabajo.sincronizarEstadoTrabajo(conn, asignacion.trabajo_id));
          } catch (err) {
            logger.error(`Cron: no se pudo sincronizar el trabajo ${asignacion.trabajo_id}: ${err.message}`);
          }
        }
        avisosAsignacion.avisarAsignacionActivada(asignacion);
      }
      if (activadas > 0) {
        logger.info(`Auto-activadas ${activadas} asignación(es) programadas`);
      }
    } catch (err) {
      logger.error('Error en cron auto-activar:', err.message);
      fallos.push(`auto-activar: ${err.message}`);
    }

    // Segunda pasada del mismo tick: asignaciones a las que se les pasó la
    // hora y nadie ha iniciado. Va DESPUÉS de activar a propósito — son las
    // mismas filas, y así el aviso mira el estado ya actualizado en vez del
    // del minuto anterior.
    //
    // Lleva su propio try/catch aunque la función ya no lance nunca: el día
    // que alguien meta ahí dentro algo que sí pueda lanzar, el rechazo no
    // tendría dueño y `unhandledRejection` se lleva por delante TODA la API
    // por un fallo de los avisos, que son lo secundario. El reparto de daños
    // no compensa dejarlo al descubierto.
    try {
      await vigilancia.revisarAsignacionesSinIniciar();
      await vigilancia.revisarJornadasSinIniciar();   // jornadas por día (v39)
    } catch (err) {
      logger.error('Error en vigilancia de asignaciones sin iniciar:', err.message);
      fallos.push(`sin iniciar: ${err.message}`);
    }

    // Tercera: mantenimiento a 500 km o menos (push a administración). Mismo
    // try/catch por lo mismo.
    try {
      await vigilancia.revisarMantenimientoKm();
    } catch (err) {
      logger.error('Error en vigilancia del mantenimiento por km:', err.message);
      fallos.push(`mantenimiento km: ${err.message}`);
    }

    // Cuarta: trabajos pendientes de cierre que nadie cierra (recordatorio a
    // sus coordinadores, una vez). Mismo try/catch por lo mismo.
    try {
      await vigilancia.revisarTrabajosSinCerrar();
    } catch (err) {
      logger.error('Error en vigilancia de trabajos sin cerrar:', err.message);
      fallos.push(`sin cerrar: ${err.message}`);
    }

    if (fallos.length) throw new Error(fallos.join(' | '));
  };
  const autoActivar = programable('auto_activar', autoActivarPasada);
  autoActivar();                       // ejecutar al arrancar para no esperar al 1er tick
  setInterval(autoActivar, 60 * 1000); // y luego cada minuto
  logger.info('Cron auto-activación de trabajos y asignaciones iniciado (cada 1 min)');
  logger.info(
    `Vigilancia de asignaciones sin iniciar: aviso a los admins a los ` +
    `${require('./src/config/constants').AVISO_SIN_INICIAR_MINUTOS} min`
  );

  // Limpieza de error_logs: siempre encendida (no depende del backup como la
  // retención de asignaciones: son logs, no datos del servicio). Al arrancar y
  // cada 6 h. La función no lanza nunca.
  const limpiezaErrores = require('./src/services/limpiezaErrores.service');
  // Sin argumentos: purgarErroresAntiguos(ahora) toma la hora por defecto.
  const purgarErroresAntiguos = programable('limpieza_errores', () => limpiezaErrores.purgarErroresAntiguos());
  purgarErroresAntiguos();
  setInterval(purgarErroresAntiguos, 6 * 60 * 60 * 1000);

  // Anonimización de empleados de baja (90 días sin entrar, aviso 7 días
  // antes; mapa §6.5). Siempre encendida. Al arrancar y cada 6 h.
  const anonimizacion = require('./src/services/anonimizacion.service');
  const pasadaAnonimizacion = programable('anonimizacion_empleados', () => anonimizacion.pasada(ahora()));
  pasadaAnonimizacion();
  setInterval(pasadaAnonimizacion, 6 * 60 * 60 * 1000);

  // Retención de registros: audit_logs a 24 meses (salvo las pruebas de
  // borrado) e impersonaciones a 12 (mapa §6.5). Siempre encendida, cada 6 h.
  const limpiezaRegistros = require('./src/services/limpiezaRegistros.service');
  const pasadaRegistros = programable('limpieza_registros', () => limpiezaRegistros.purgarRegistros(ahora()));
  pasadaRegistros();
  setInterval(pasadaRegistros, 6 * 60 * 60 * 1000);

  // Retención de presupuestos y clientes: 2 meses (mapa §2.16 y §6.5). Borra
  // borradores, rechazados y caducados; anonimiza aceptados y fichas. Siempre
  // encendida, al arrancar y cada 6 h.
  const retencionPresupuestos = require('./src/services/retencionPresupuestos.service');
  const pasadaPresupuestos = programable('retencion_presupuestos', () => retencionPresupuestos.purgarPresupuestos(ahora()));
  pasadaPresupuestos();
  setInterval(pasadaPresupuestos, 6 * 60 * 60 * 1000);

  // Chat: sella los chats de trabajos cerrados y borra los archivados hace
  // más de 7 días. Al arrancar y cada 15 min; con candado (programable).
  const chatService = require('./src/services/chat.service');
  const pasadaChat = programable('chat_archivo', () => chatService.archivarYPurgar(ahora()));
  pasadaChat();
  setInterval(pasadaChat, 15 * 60 * 1000);

  // Buzón de facturas (facturas@vapss.net): guarda solos los PDF que mandan
  // los proveedores. Apagado salvo FACTURAS_BUZON_ACTIVO=1 y con
  // FACTURAS_IMAP_USUARIO/CONTRASENA en el .env (Google no adjunta el PDF:
  // desde 2026-10-04 está apagado). Primera pasada a los 2 min (que el arranque y las migraciones vayan
  // antes) y luego cada FACTURAS_BUZON_MINUTOS. La función no lanza nunca.
  const buzonFacturas = require('./src/services/buzonFacturas.service');
  if (buzonFacturas.configurado()) {
    const cadaMin = parseInt(process.env.FACTURAS_BUZON_MINUTOS, 10) || 60;
    const pasadaBuzon = programable('buzon_facturas', () => buzonFacturas.revisarBuzon().then((r) => {
      if (r.ok && r.importadas) logger.info(`Buzón de facturas: ${r.importadas} nuevas`);
      // El servicio no lanza: devuelve ok:false. Se convierte en error solo
      // para que quede en tareas_programadas.ultimo_error.
      if (!r.ok) throw new Error(r.error || 'pasada del buzón fallida');
    }));
    setTimeout(pasadaBuzon, 2 * 60 * 1000);
    setInterval(pasadaBuzon, cadaMin * 60 * 1000);
    logger.info(`Buzón de facturas: ${buzonFacturas.config().usuario}, revisión cada ${cadaMin} min`);
  } else {
    logger.info(process.env.FACTURAS_BUZON_ACTIVO === '1'
      ? 'Buzón de facturas: apagado (FACTURAS_IMAP_USUARIO / FACTURAS_IMAP_CONTRASENA sin definir)'
      : 'Buzón de facturas: apagado (FACTURAS_BUZON_ACTIVO no es 1)');
  }

  // Postulantes (§2.16). La anonimización a los 9 meses corre SIEMPRE (aunque
  // el buzón esté apagado), al arrancar y cada 6 h. Alcanza a todos.
  const postulantes = require('./src/services/postulantes.service');
  const pasadaAnonimizarPostulantes = programable('anonimizacion_postulantes', () => postulantes.anonimizarVencidos(ahora()));
  pasadaAnonimizarPostulantes();
  setInterval(pasadaAnonimizarPostulantes, 6 * 60 * 60 * 1000);

  // Buzón de RRHH (rrhh@vapss.net): UNA lectura al día, a las
  // POSTULANTES_BUZON_HORA (7, hora de Madrid). Solo si está configurado. Al
  // arrancar NO se lee salvo que la última pasada (guardada en BD) tenga más
  // de 24 h o no exista: un deploy no dispara pasadas de más. Cada 10 min se
  // mira si toca; el botón «Revisar ahora» de la pantalla lee cuando se quiera.
  const buzonPostulantes = require('./src/services/buzonPostulantes.service');
  if (buzonPostulantes.configurado()) {
    const pasadaPostulantes = programable('buzon_postulantes', () => buzonPostulantes.revisarBuzon().then((r) => {
      if (r.ok && r.importados) logger.info(`Buzón de postulantes: ${r.importados} nuevos`);
      if (!r.ok) throw new Error(r.error || 'pasada del buzón fallida');
    }));
    setTimeout(async () => {
      const u = await buzonPostulantes.ultimaPasadaAt();
      if (!u || ahora() - u > 24 * 60 * 60 * 1000) pasadaPostulantes();
    }, 2 * 60 * 1000);
    setInterval(async () => {
      if (buzonPostulantes.toca(await buzonPostulantes.ultimaPasadaAt())) pasadaPostulantes();
    }, 10 * 60 * 1000);
    logger.info(`Buzón de postulantes: ${buzonPostulantes.config().usuario}, una lectura al día a las ${buzonPostulantes.horaDeLectura()}:00 (Madrid)`);
  } else {
    logger.info(process.env.POSTULANTES_BUZON_ACTIVO === '1'
      ? 'Buzón de postulantes: apagado (POSTULANTES_IMAP_USUARIO / POSTULANTES_IMAP_CONTRASENA sin definir)'
      : 'Buzón de postulantes: apagado (POSTULANTES_BUZON_ACTIVO no es 1)');
  }

  // Retención: borra las asignaciones cerradas hace más de N meses con sus
  // fotos. Apagada si RETENCION_ASIGNACIONES_MESES no está en el .env (ver
  // docs/BACKUPS.md §8: solo se enciende con el backup externo funcionando).
  // Va aparte del tick de cada minuto porque no corre prisa: al arrancar y
  // cada 6 h basta, y cada deploy la relanza. La función no lanza nunca.
  const { RETENCION_ASIGNACIONES_MESES } = require('./src/config/constants');
  if (RETENCION_ASIGNACIONES_MESES > 0) {
    const retencion = require('./src/services/retencion.service');
    // Sin .catch propio: si lanza, el envoltorio lo registra en el log y en
    // tareas_programadas.ultimo_error.
    const pasadaRetencion = programable('retencion_asignaciones', () => retencion.purgarAsignacionesAntiguas());
    pasadaRetencion();
    setInterval(pasadaRetencion, 6 * 60 * 60 * 1000);
    logger.info(`Retención de asignaciones: se purgan las cerradas hace más de ${RETENCION_ASIGNACIONES_MESES} meses`);
  } else {
    logger.info('Retención de asignaciones: apagada (RETENCION_ASIGNACIONES_MESES sin definir)');
  }
}

// Manejo de errores no capturados
process.on('unhandledRejection', (reason) => {
  logger.error('UnhandledRejection:', reason);
  process.exit(1);
});

process.on('uncaughtException', (err) => {
  logger.error('UncaughtException:', err);
  process.exit(1);
});

startServer();

module.exports = app; // Para tests
