/**
 * services/buzonPostulantes.service.js
 * Lee el buzón de RRHH (rrhh@vapss.net, en Hostalia) por IMAP y guarda cada
 * correo como un postulante, con su CV adjunto en la BD (docs/MAPA_CODIGO.md
 * §2.16). Estructura copiada de buzonFacturas.service.js, que no se toca.
 *
 * Reglas:
 *   - SOLO LECTURA, siempre: el buzón se abre con `readOnly: true` (EXAMINE) y
 *     nada llama a messageFlagsAdd / messageMove / messageDelete. Los correos
 *     originales los gestiona RRHH a mano.
 *   - Solo INBOX (decisión del usuario, 2026-12-20).
 *   - Se reanuda por UID (UIDVALIDITY + último UID, en `postulantes_buzon`) y
 *     se deduplica por el hash del Message-ID (UNIQUE en `postulantes`).
 *   - Nunca se guarda el HTML del correo: solo `text` de mailparser.
 *   - Un adjunto solo entra si por sus BYTES es PDF, DOC o DOCX.
 *   - Nunca lanza: devuelve un resumen. Los logs no llevan remitente, asunto
 *     ni cuerpo (solo el UID y el código del error).
 */

'use strict';

const { ImapFlow }     = require('imapflow');
const { simpleParser } = require('mailparser');
const { query, transaction } = require('../config/database');
const { ahora, fechaEnEspana, instanteEnEspana } = require('../utils/fecha.utils');
const { haceMeses }    = require('./limpiezaRegistros.service');
const { logAudit }     = require('./auditoria.service');
const logger           = require('../utils/logger.utils');
const {
  tipoAdjunto, telefonoDe, esCorreoAutomatico, cabecerasDe, hashMessageId, recortar,
} = require('../utils/postulantes.utils');
const { elegirDatos, elegirPerfilCarnet } = require('../utils/extraccionCv.utils');
const { textoDeAdjunto } = require('./textoCv.service');
// Dependencia de mailparser (la misma versión con la que él convierte el HTML)
const { convert: htmlATexto } = require('html-to-text');

const MB = 1024 * 1024;
const MAX_ADJUNTOS = 5;
const MAX_CUERPO = 100000;
/** Meses hacia atrás de la primera importación si POSTULANTES_IMPORTAR_DESDE está vacío. */
const IMPORTAR_MESES_POR_DEFECTO = 6;

function config() {
  const e = process.env;
  const adjuntoMb = Math.min(parseInt(e.POSTULANTES_MAX_ADJUNTO_MB, 10) || 10, 15);   // MEDIUMBLOB: 16 MB
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(String(e.POSTULANTES_IMPORTAR_DESDE || '').trim())
    ? new Date(`${e.POSTULANTES_IMPORTAR_DESDE.trim()}T00:00:00Z`)
    : null;
  return {
    host:       e.POSTULANTES_IMAP_HOST || 'imap.servidor-correo.net',
    port:       parseInt(e.POSTULANTES_IMAP_PORT, 10) || 993,
    usuario:    (e.POSTULANTES_IMAP_USUARIO || '').trim(),
    contrasena: e.POSTULANTES_IMAP_CONTRASENA || '',
    carpeta:    e.POSTULANTES_IMAP_CARPETA || 'INBOX',
    maxAdjuntoBytes: adjuntoMb * MB,
    maxCorreoBytes:  30 * MB,
    porPasada:  50,
    importarDesde: desde && !Number.isNaN(desde.getTime())
      ? desde
      : haceMeses(IMPORTAR_MESES_POR_DEFECTO, ahora()),
  };
}

/** Apagado salvo POSTULANTES_BUZON_ACTIVO=1 y con usuario y contraseña. */
const configurado = () => {
  const c = config();
  return process.env.POSTULANTES_BUZON_ACTIVO === '1' && Boolean(c.usuario && c.contrasena);
};

/** Hora (0-23, Madrid) a la que se lee el buzón una vez al día. */
function horaDeLectura() {
  const h = parseInt(process.env.POSTULANTES_BUZON_HORA, 10);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 7;
}

/**
 * ¿Toca la pasada diaria? Sí si ya ha llegado la hora de hoy (hora de Madrid)
 * y la última pasada es anterior a ella (o no hay). Así, si el backend estaba
 * caído a las 7:00, la hace en cuanto vuelve; y una sola vez al día.
 */
function toca(ultimaPasada, instante = ahora(), hora = horaDeLectura()) {
  const [anio, mes, dia] = fechaEnEspana(instante).split('-').map(Number);
  const objetivo = instanteEnEspana(anio, mes, dia, hora);
  return instante >= objetivo && (!ultimaPasada || ultimaPasada < objetivo);
}

// ── Un correo ────────────────────────────────────────────────────────────────

/** Texto plano de un HTML de correo ('' si no hay). El HTML se recorta antes: viene de cualquiera. */
function textoDeHtml(html) {
  if (typeof html !== 'string' || !html) return '';
  try {
    return htmlATexto(html.slice(0, 2 * MAX_CUERPO * 10), {
      wordwrap: false,
      selectors: [{ selector: 'a', options: { ignoreHref: true } }, { selector: 'img', format: 'skip' }],
    });
  } catch { return ''; }
}

/**
 * Guarda un correo (el crudo, o solo el sobre si es demasiado grande) como
 * postulante, con sus adjuntos válidos, en una transacción.
 *
 * @param {Buffer|null} source  correo entero; null = solo los datos del sobre
 * @param {object} ctx { uid, uidvalidity, sobre?, aviso? }
 * @returns {Promise<{resultado: 'importado'|'ya_estaba'|'descartado'}>} descartado = sin PDF/DOC/DOCX válido
 */
async function importarCorreo(source, ctx = {}) {
  let correo = null;
  if (source) correo = await simpleParser(source);

  const de = correo?.from?.value?.[0] || ctx.sobre?.from?.[0] || {};
  const remitente = recortar(de.address, 190);
  const respondeA = correo?.replyTo?.value?.[0]?.address;
  const emailCorreo = recortar(respondeA || de.address, 190);
  const parteLocal = String(de.address || '').split('@')[0];
  const nombreCorreo = (recortar(de.name, 150) || recortar(parteLocal, 150) || 'Sin nombre').trim();
  const asunto = recortar(correo?.subject ?? ctx.sobre?.subject, 255);
  // Solo el texto. mailparser lo saca del HTML cuando el correo es SOLO HTML,
  // pero no si el HTML va junto a un adjunto (multipart/mixed): ahí se convierte
  // aquí, con el mismo html-to-text que usa mailparser (§2.16). Nunca se guarda HTML.
  const cuerpo = correo ? recortar(correo.text || textoDeHtml(correo.html), MAX_CUERPO) : null;
  // La retención (9 meses) cuenta desde aquí, así que NO vale el `Date:` del
  // correo, que pone el remitente (2099 = nunca se anonimiza; 2010 = se borra
  // al llegar): manda la fecha de llegada al servidor (INTERNALDATE) y, si no
  // la hay, la del correo pero nunca en el futuro.
  const valida = (d) => d instanceof Date && !Number.isNaN(d.getTime());
  const fechaCorreo = [correo?.date, ctx.sobre?.date].find(valida);
  const ahoraYa = ahora();
  const recibido = valida(ctx.llegada) ? new Date(Math.min(ctx.llegada.getTime(), ahoraYa.getTime()))
    : fechaCorreo ? new Date(Math.min(fechaCorreo.getTime(), ahoraYa.getTime())) : ahoraYa;
  const telefonoCorreo = telefonoDe(`${asunto || ''}\n${cuerpo || ''}`);
  const hash = hashMessageId(
    correo?.messageId ?? ctx.sobre?.messageId,
    `${recibido.toISOString()}|${remitente}|${asunto}|${ctx.size || (source ? source.length : 0)}`
  );

  const c = config();
  const adjuntos = [];
  let descartados = 0;
  for (const a of (correo?.attachments || [])) {
    const t = Buffer.isBuffer(a.content) ? tipoAdjunto(a.content, a.filename) : null;
    if (adjuntos.length >= MAX_ADJUNTOS || !t || a.content.length > c.maxAdjuntoBytes) { descartados++; continue; }
    adjuntos.push({
      nombre: String(a.filename || `cv.${t.tipo}`).slice(0, 255),
      tipo: t.tipo,
      tamano: a.content.length,
      contenido: a.content,
      // El texto del CV (PDF/DOCX); '' si no hay. Nunca lanza.
      texto: await textoDeAdjunto(a.content, t.tipo),
    });
  }

  // Sin un PDF/DOC/DOCX válido no es un CV (decisión del usuario, 2026-12-20):
  // no se guarda y la pasada lo cuenta en `descartados`. Solo cuando se ha
  // leído el correo entero: uno demasiado grande (source null) entra con el
  // sobre, porque no se sabe qué trae.
  if (source && !adjuntos.length) return { resultado: 'descartado' };

  // Cada dato, del CV primero y, si el CV no lo da, del correo (§2.16)
  const textos = adjuntos.map(a => a.texto).filter(Boolean);
  const datos = elegirDatos(textos, { nombre: nombreCorreo, email: emailCorreo, telefono: telefonoCorreo });
  const { nombre, email, telefono } = datos;
  const pc = elegirPerfilCarnet(textos, { asunto, cuerpo });

  const ahoraUtc = ahora();
  try {
    const id = await transaction(async (conn) => {
      const [r] = await conn.query(
        `INSERT INTO postulantes
           (message_id_hash, imap_uidvalidity, imap_uid, remitente, nombre, email, telefono, asunto, cuerpo,
            recibido_at, estado, adjuntos_descartados, aviso, created_at, updated_at,
            nombre_origen, email_origen, telefono_origen,
            perfil, perfil_origen, carnet, carnet_tipos, carnet_origen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'nuevo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [hash, ctx.uidvalidity ?? null, ctx.uid ?? null, remitente, nombre, email, telefono, asunto, cuerpo,
         recibido, descartados, ctx.aviso || null, ahoraUtc, ahoraUtc,
         datos.nombre_origen, datos.email_origen, datos.telefono_origen,
         pc.perfil, pc.perfil_origen, pc.carnet, pc.carnet_tipos, pc.carnet_origen]
      );
      for (const a of adjuntos) {
        await conn.query(
          `INSERT INTO postulante_adjuntos (postulante_id, nombre_fichero, tipo, tamano, contenido, created_at, texto)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [r.insertId, a.nombre, a.tipo, a.tamano, a.contenido, ahoraUtc, a.texto || null]
        );
      }
      return r.insertId;
    });
    return { resultado: 'importado', id };
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return { resultado: 'ya_estaba' };
    throw err;
  }
}

// ── La pasada ────────────────────────────────────────────────────────────────

/**
 * ¿Error de la BD o de la red que se arregla solo reintentando (conexión,
 * bloqueos), y no del propio correo? Solo estos cortan la pasada: un error de
 * datos de un correo concreto (ER_DATA_TOO_LONG…) lo bloquearía cada día.
 */
const REINTENTABLES = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ER_CON_COUNT_ERROR',
  'ER_SERVER_SHUTDOWN', 'ER_QUERY_INTERRUPTED', 'ER_CLIENT_INTERACTION_TIMEOUT']);
function esFalloDeInfraestructura(err) {
  const c = String(err?.code || '');
  return REINTENTABLES.has(c) || /^(ECONN|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|PROTOCOL_)/.test(c);
}

let enCurso = null;
let ultima = null;   // el resumen de la última pasada de ESTE proceso

const resumenVacio = () => ({
  at: ahora().toISOString(), ok: false, revisados: 0, importados: 0, ya_estaban: 0,
  descartados: 0, grandes: 0, errores: 0,
});

async function leerEstadoBd(carpeta) {
  const [filas] = await query('SELECT * FROM postulantes_buzon WHERE carpeta = ?', [carpeta]);
  return filas[0] || null;
}

/** Cuándo acabó la última pasada (Date) o null: server.js decide con esto si lee al arrancar. */
async function ultimaPasadaAt() {
  try {
    const f = await leerEstadoBd(config().carpeta);
    return f?.ultima_pasada_at ? new Date(f.ultima_pasada_at) : null;
  } catch {
    return null;
  }
}

async function guardarResultado(carpeta, res) {
  try {
    const at = ahora();
    await query(
      `INSERT INTO postulantes_buzon (carpeta, ultimo_uid, ultima_pasada_at, ultimo_ok_at, ultimo_error, ultimo_resumen)
       VALUES (?, 0, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ultima_pasada_at = VALUES(ultima_pasada_at),
         ultimo_ok_at = IF(? IS NULL, VALUES(ultimo_ok_at), ultimo_ok_at),
         ultimo_error = VALUES(ultimo_error), ultimo_resumen = VALUES(ultimo_resumen)`,
      [carpeta, at, res.ok ? at : null, res.ok ? null : String(res.error || 'Error').slice(0, 300),
       JSON.stringify({ revisados: res.revisados, importados: res.importados, ya_estaban: res.ya_estaban,
         descartados: res.descartados, grandes: res.grandes, errores: res.errores }),
       res.ok ? null : 1]
    );
  } catch (err) {
    logger.error(`Buzón de postulantes: no se pudo guardar el resultado: ${err.code || 'error'}`);
  }
}

async function pasada() {
  const c = config();
  const res = resumenVacio();
  if (!configurado()) return { ...res, error: 'Buzón sin configurar' };

  const cliente = new ImapFlow({
    host: c.host, port: c.port, secure: true,
    auth: { user: c.usuario, pass: c.contrasena },
    logger: false,
    socketTimeout: 60000,
  });
  // Imprescindible: sin nadie escuchando, un corte de red tras conectar lanza
  // fuera del try y el uncaughtException de server.js tumba la API entera.
  cliente.on('error', (err) => logger.error(`Buzón de postulantes (conexión): ${err.code || err.message}`));

  try {
    await cliente.connect();
    // readOnly = EXAMINE: el servidor no pone \Seen al descargar el correo.
    const candado = await cliente.getMailboxLock(c.carpeta, { readOnly: true });
    try {
      const uidvalidity = String(cliente.mailbox?.uidValidity ?? '');
      await query(
        'INSERT IGNORE INTO postulantes_buzon (carpeta, ultimo_uid) VALUES (?, 0)', [c.carpeta]);
      const estado = await leerEstadoBd(c.carpeta);
      let ultimo = Number(estado?.ultimo_uid) || 0;
      if (estado?.uidvalidity !== null && estado?.uidvalidity !== undefined && String(estado.uidvalidity) !== uidvalidity) {
        logger.warn('Buzón de postulantes: ha cambiado UIDVALIDITY; se vuelve a leer desde el principio (lo ya importado no se duplica)');
        ultimo = 0;
      }
      await query('UPDATE postulantes_buzon SET uidvalidity = ?, ultimo_uid = ? WHERE carpeta = ?',
        [uidvalidity || null, ultimo, c.carpeta]);

      const encontrados = ultimo === 0
        ? await cliente.search({ since: c.importarDesde }, { uid: true })
        : await cliente.search({ uid: `${ultimo + 1}:*` }, { uid: true });
      // `N:*` devuelve el último mensaje aunque su UID sea menor que N.
      const uids = [...new Set(encontrados || [])].filter(u => u > ultimo).sort((a, b) => a - b).slice(0, c.porPasada);
      if (!uids.length) { res.ok = true; return res; }

      // Primero solo el sobre y el tamaño. Todo el fetch se agota ANTES de
      // pedir nada más: imapflow no admite otro comando dentro del bucle.
      const meta = new Map();
      for await (const m of cliente.fetch(uids, {
        envelope: true, size: true, internalDate: true,
        headers: ['auto-submitted', 'list-id', 'list-unsubscribe', 'precedence'],
      }, { uid: true })) {
        meta.set(m.uid, m);
      }

      for (const uid of uids) {
        res.revisados++;
        try {
          const m = meta.get(uid);
          if (m) {
            const de = m.envelope?.from?.[0]?.address;
            if (esCorreoAutomatico(cabecerasDe(m.headers), de)) {
              res.descartados++;
            } else {
              const sobre = {
                from: m.envelope?.from, subject: m.envelope?.subject,
                date: m.envelope?.date ? new Date(m.envelope.date) : undefined,
                messageId: m.envelope?.messageId,
              };
              const llegada = m.internalDate ? new Date(m.internalDate) : undefined;
              let r;
              if (Number(m.size) > c.maxCorreoBytes) {
                res.grandes++;
                r = await importarCorreo(null, { uid, uidvalidity, sobre, llegada, size: m.size, aviso: 'correo_demasiado_grande' });
              } else {
                const completo = await cliente.fetchOne(uid, { source: true }, { uid: true });
                if (!completo?.source) { res.descartados++; r = null; }
                else r = await importarCorreo(completo.source, { uid, uidvalidity, sobre, llegada, size: m.size });
              }
              if (r?.resultado === 'importado') res.importados++;
              else if (r?.resultado === 'ya_estaba') res.ya_estaban++;
              else if (r?.resultado === 'descartado') res.descartados++;   // sin CV adjunto
            }
          }
        } catch (err) {
          // Un fallo de la BD o de la conexión (deadlock, conexión caída…) no es
          // culpa del correo: se corta la pasada SIN avanzar el UID, y se
          // reintenta en la siguiente. Si se avanzara, ese CV no volvería a
          // leerse nunca (las búsquedas son `uid > ultimo`).
          if (esFalloDeInfraestructura(err)) throw err;
          // Un correo que falla por sí mismo (parseo) no puede bloquear los de
          // detrás: se cuenta, se registra sin datos personales y se AVANZA.
          res.errores++;
          logger.error(`Buzón de postulantes: no se pudo importar el uid ${uid}: ${err.code || 'error'}`);
        }
        await query('UPDATE postulantes_buzon SET ultimo_uid = ? WHERE carpeta = ?', [uid, c.carpeta]);
      }

      if (res.importados > 0) {
        await logAudit({
          userId: null, userInfo: 'sistema (buzón de RRHH)', action: 'import_postulante',
          entityType: 'postulante', entityId: null,
          details: { importados: res.importados, descartados: res.descartados },
        });
      }
      res.ok = true;
      return res;
    } finally {
      candado.release();
    }
  } catch (err) {
    // Sin la contraseña ni nada del correo en el mensaje: solo qué pasó.
    const motivo = err.authenticationFailed ? 'Usuario o contraseña del buzón incorrectos'
      : err.code === 'ENOTFOUND' ? `No se encuentra el servidor ${c.host}`
      : (err.responseText || err.code || 'Error al leer el buzón');
    logger.error(`Buzón de postulantes: ${String(motivo).slice(0, 200)}`);
    return { ...res, ok: false, error: String(motivo).slice(0, 300) };
  } finally {
    try { await cliente.logout(); } catch { /* ya cerrada */ }
  }
}

/** Una pasada; si ya hay una en marcha (cron y botón a la vez), espera a esa. Nunca lanza. */
async function revisarBuzon() {
  if (!enCurso) {
    enCurso = pasada()
      .catch((err) => ({ ...resumenVacio(), error: err.code || 'Error en la pasada' }))
      .then(async (r) => {
        ultima = r;
        // Una pasada sin configurar no se apunta: no ha leído nada.
        if (r.error !== 'Buzón sin configurar') await guardarResultado(config().carpeta, r);
        return r;
      })
      .finally(() => { enCurso = null; });
  }
  return enCurso;
}

/** Estado para la pantalla: si está configurado y cómo fue la última pasada (también tras un reinicio). */
async function estado() {
  const c = config();
  let ultimaBd = null;
  try {
    const f = await leerEstadoBd(c.carpeta);
    if (f?.ultima_pasada_at) {
      let resumen = f.ultimo_resumen;
      if (typeof resumen === 'string') { try { resumen = JSON.parse(resumen); } catch { resumen = null; } }
      ultimaBd = {
        at: new Date(f.ultima_pasada_at).toISOString(),
        ok: !f.ultimo_error,
        ultimo_ok_at: f.ultimo_ok_at ? new Date(f.ultimo_ok_at).toISOString() : null,
        error: f.ultimo_error || null,
        ...(resumen || {}),
      };
    }
  } catch { /* sin tabla o sin BD: se enseña lo de memoria */ }
  return { configurado: configurado(), buzon: c.usuario || null, carpeta: c.carpeta, ultima: ultimaBd || ultima };
}

module.exports = {
  revisarBuzon, estado, configurado, config, horaDeLectura, toca, ultimaPasadaAt, importarCorreo, esFalloDeInfraestructura,
  _reiniciar: () => { enCurso = null; ultima = null; },
};
