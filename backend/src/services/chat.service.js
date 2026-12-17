/**
 * services/chat.service.js
 * Chat de los trabajos y con Administración (MAPA_CODIGO.md, Chat).
 *
 * Dos tipos de conversación: `trabajo` (una por trabajo, la ven quienes están
 * en él, `FILTRO_CHAT`, y Administración) y `administracion` (una por
 * empleado: él y todo Administración). Los de Administración también son
 * empleados (10.2.0): tienen su propio chat con Administración, que ven los
 * demás administradores, y reciben las difusiones. Todo `req.user` entra como `user`.
 *
 * Reglas que no se deducen del código:
 *  - Sin acceso = `null` → el controlador responde 404, no 403: todo 403 se
 *    audita y un técnico al que quitan del trabajo sondearía cada 10 s.
 *  - `previsto` no tiene chat para nadie. Cerrado (finalizado, anticipado o
 *    borrado): el personal no lo ve; Administración, en solo lectura.
 *  - Leído POR USUARIO (`chat_lecturas`), también los admins.
 *  - El empleado nunca recibe el nombre del admin: se recorta aquí.
 *  - Impersonando («Ver como»): se lee; escribir, 403; marcar leído se ignora.
 *  - Fechas: `ahora()` de Node, nunca NOW().
 */

'use strict';

const { query, transaction } = require('../config/database');
const logger = require('../utils/logger.utils');
const { ahora } = require('../utils/fecha.utils');
const {
  PERMISSIONS, CHAT_TEXTO_MAX, CHAT_PAGINA, CHAT_ARCHIVO_DIAS,
} = require('../config/constants');
const { hasPermission } = require('../middleware/roles.middleware');
const { FILTRO_CHAT, paramsChat } = require('./miembrosTrabajo.service');
const avisos = require('./avisosChat.service');
const { logAudit } = require('./auditoria.service');

const ABIERTOS = ['programado', 'activo', 'pendiente_cierre'];
const CERRADOS = ['finalizado', 'finalizado_anticipado'];
const VISTAS = ['administracion', 'trabajos', 'archivados'];
const DIA_MS = 24 * 60 * 60 * 1000;

/** Error con código HTTP que el controlador devuelve tal cual. */
class ChatError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const nombreCompleto = (r) => [r.nombre, r.apellidos].filter(Boolean).join(' ').trim();

// «Administración» en el chat = el permiso `chat_administracion` (superadmin por código)
const esAdministracion = (user) => hasPermission(user, PERMISSIONS.CHAT_ADMINISTRACION);

const trabajoCerrado = (t) => CERRADOS.includes(t.estado) || t.deleted_at != null;

/** Texto normalizado: sin caracteres de control (salvo \n), recortado, 1..2000. */
function limpiarTexto(texto) {
  if (typeof texto !== 'string') throw new ChatError(422, 'El mensaje no puede estar vacío');
  const t = texto
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    .trim();
  if (!t) throw new ChatError(422, 'El mensaje no puede estar vacío');
  if (t.length > CHAT_TEXTO_MAX) throw new ChatError(422, `El mensaje no puede pasar de ${CHAT_TEXTO_MAX} caracteres`);
  return t;
}

function seBorraEl(archivadaAt, t = ahora()) {
  return new Date(new Date(archivadaAt || t).getTime() + CHAT_ARCHIVO_DIAS * DIA_MS);
}

/**
 * Cómo ve `user` al autor de un mensaje. El recorte del nombre del admin para
 * el empleado se hace AQUÍ: si se hiciera en el front, la API lo filtraría igual.
 * `r`: { autor_id, nombre, apellidos, como_administracion }.
 */
function autorVisible(user, tipo, r) {
  const comoAdm = Number(r.como_administracion) === 1;
  const nombre = nombreCompleto(r);
  if (tipo === 'administracion') {
    if (esAdministracion(user)) {
      if (comoAdm) return nombre ? `Administración · ${nombre}` : 'Administración';
      return nombre || 'Usuario eliminado';
    }
    return comoAdm ? 'Administración' : (nombre || 'Usuario eliminado');
  }
  if (!nombre) return comoAdm ? 'Administración' : 'Usuario eliminado';
  return comoAdm ? `${nombre} (Administración)` : nombre;
}

function formatearMensaje(user, tipo, r) {
  return {
    id: r.id,
    texto: r.texto,
    autor: autorVisible(user, tipo, r),
    propio: r.autor_id != null && r.autor_id === user.id,
    como_administracion: Number(r.como_administracion) === 1,
    difusion: r.difusion_id != null,
    created_at: r.created_at,
  };
}

// ============================================================
// Acceso
// ============================================================

/**
 * ¿Puede `user` ver (y escribir en) la conversación? `null` si no existe o no
 * la ve. Si la ve: { conv, trabajo, puedeEscribir, comoAdministracion,
 * empleado, cerrado, motivoSoloLectura }.
 */
async function accesoConversacion(user, conversacionId) {
  const [convs] = await query('SELECT * FROM chat_conversaciones WHERE id = ?', [conversacionId]);
  const conv = convs[0];
  if (!conv) return null;
  const admin = esAdministracion(user);

  if (conv.tipo === 'administracion') {
    if (!admin && conv.empleado_id !== user.id) return null;
    const [us] = await query(
      'SELECT id, nombre, apellidos, activo, deleted_at FROM users WHERE id = ?', [conv.empleado_id]);
    const empleado = us[0] || null;
    const activo = !!empleado && Number(empleado.activo) === 1 && empleado.deleted_at == null;
    return {
      conv, trabajo: null, empleado, cerrado: false,
      puedeEscribir: activo,
      // En SU chat un admin escribe como empleado, no como Administración
      comoAdministracion: admin && conv.empleado_id !== user.id,
      motivoSoloLectura: activo ? null : 'Este usuario está dado de baja: el chat es de solo lectura',
    };
  }

  // tipo trabajo
  const [ts] = await query(
    `SELECT t.id, t.nombre, t.estado, t.fecha_inicio, t.fecha_fin, t.deleted_at,
            (${FILTRO_CHAT}) AS es_miembro
       FROM trabajos t WHERE t.id = ?`,
    [...paramsChat(user.id), conv.trabajo_id]);
  const trabajo = ts[0];
  if (!trabajo || trabajo.estado === 'previsto') return null;
  const cerrado = trabajoCerrado(trabajo);
  const miembro = Number(trabajo.es_miembro) === 1;
  if (admin) {
    // Administración ve todos; un cerrado, en solo lectura
  } else if (cerrado || !miembro) {
    return null;
  }
  return {
    conv, trabajo, empleado: null, cerrado,
    puedeEscribir: !cerrado,
    comoAdministracion: admin && !miembro,
    motivoSoloLectura: cerrado ? 'El trabajo está cerrado: el chat es de solo lectura' : null,
  };
}

/** Get-or-create de la conversación de un trabajo. `{ id }` o `null` (404). */
async function abrirDeTrabajo(user, trabajoId) {
  const [ts] = await query(
    `SELECT t.id, t.estado, t.deleted_at, (${FILTRO_CHAT}) AS es_miembro
       FROM trabajos t WHERE t.id = ?`,
    [...paramsChat(user.id), trabajoId]);
  const t = ts[0];
  if (!t || t.estado === 'previsto') return null;
  const cerrado = trabajoCerrado(t);
  const admin = esAdministracion(user);
  if (!admin && (cerrado || Number(t.es_miembro) !== 1)) return null;

  const [existente] = await query('SELECT id FROM chat_conversaciones WHERE trabajo_id = ?', [trabajoId]);
  if (existente[0]) return { id: existente[0].id };
  if (cerrado) return null; // un cerrado no genera conversaciones vacías

  await query(
    `INSERT IGNORE INTO chat_conversaciones (tipo, trabajo_id, created_at) VALUES ('trabajo', ?, ?)`,
    [trabajoId, ahora()]);
  const [rows] = await query('SELECT id FROM chat_conversaciones WHERE trabajo_id = ?', [trabajoId]);
  return rows[0] ? { id: rows[0].id } : null;
}

/**
 * Get-or-create del chat de un empleado con Administración.
 * Cualquiera: el suyo (`empleadoId` ausente o el propio; también un admin).
 * Administración: además el de cualquier usuario, admins incluidos. `{ id }` o `null`.
 */
async function abrirAdministracion(user, empleadoId) {
  const admin = esAdministracion(user);
  let objetivo;
  if (admin && empleadoId && Number(empleadoId) !== user.id) {
    // El de cualquier usuario, también el de otro administrador
    const [us] = await query(
      'SELECT id FROM users WHERE id = ? AND deleted_at IS NULL', [empleadoId]);
    if (!us[0]) return null;
    objetivo = us[0].id;
  } else {
    if (empleadoId && Number(empleadoId) !== user.id) return null;
    objetivo = user.id;
  }
  await query(
    `INSERT IGNORE INTO chat_conversaciones (tipo, empleado_id, created_at) VALUES ('administracion', ?, ?)`,
    [objetivo, ahora()]);
  const [rows] = await query('SELECT id FROM chat_conversaciones WHERE empleado_id = ?', [objetivo]);
  return rows[0] ? { id: rows[0].id } : null;
}

// ============================================================
// Listas
// ============================================================

/** SQL del contador de no leídos de la conversación `c` para el usuario `?`. */
const SQL_NO_LEIDOS = `(SELECT COUNT(*) FROM chat_mensajes nm
                         WHERE nm.conversacion_id = c.id
                           AND nm.id > COALESCE(cl.ultimo_leido_id, 0)
                           AND (nm.autor_id IS NULL OR nm.autor_id <> ?)`;

const SQL_ULTIMO = `lm.texto AS ult_texto, lm.autor_id AS ult_autor_id,
                    lm.como_administracion AS ult_como_administracion, lm.created_at AS ult_created_at,
                    la.nombre AS ult_nombre, la.apellidos AS ult_apellidos`;
const JOIN_ULTIMO = `LEFT JOIN chat_mensajes lm ON lm.id = c.ultimo_mensaje_id
                     LEFT JOIN users la ON la.id = lm.autor_id`;

function ultimoMensaje(user, tipo, r) {
  if (r.ult_texto == null) return null;
  const texto = r.ult_texto.length > 120 ? `${r.ult_texto.slice(0, 119)}…` : r.ult_texto;
  return {
    texto,
    autor: autorVisible(user, tipo, {
      autor_id: r.ult_autor_id, nombre: r.ult_nombre, apellidos: r.ult_apellidos,
      como_administracion: r.ult_como_administracion,
    }),
    created_at: r.ult_created_at,
  };
}

/** Un trabajo en la lista. */
function filaTrabajo(user, r, extra = {}) {
  return {
    conversacion_id: r.conversacion_id ?? null,
    tipo: 'trabajo',
    trabajo_id: r.trabajo_id,
    titulo: r.nombre,
    fecha_inicio: r.fecha_inicio,
    fecha_fin: r.fecha_fin,
    estado: r.estado,
    ultimo_mensaje: ultimoMensaje(user, 'trabajo', r),
    no_leidos: Number(r.no_leidos) || 0,
    ...extra,
  };
}

const COLS_TRABAJO = `t.id AS trabajo_id, t.nombre, t.fecha_inicio, t.fecha_fin, t.estado,
                      c.id AS conversacion_id, c.ultimo_mensaje_at, c.archivada_at`;
const JOINS_TRABAJO = `LEFT JOIN chat_conversaciones c ON c.trabajo_id = t.id
                       LEFT JOIN chat_lecturas cl ON cl.conversacion_id = c.id AND cl.user_id = ?
                       ${JOIN_ULTIMO}`;

/**
 * Lista de conversaciones. Personal: su chat con Administración (siempre
 * arriba, aunque aún no exista) + sus trabajos abiertos. Administración,
 * según `vista`: 'administracion' (individuales), 'trabajos' (abiertos),
 * 'archivados' (cerrados, solo lectura, con `se_borra_at`).
 */
async function listar(user, { vista } = {}) {
  const uid = user.id;
  if (!esAdministracion(user)) {
    const [adm] = await query(
      `SELECT c.id AS conversacion_id, c.ultimo_mensaje_at, ${SQL_ULTIMO},
              ${SQL_NO_LEIDOS}) AS no_leidos
         FROM chat_conversaciones c
         LEFT JOIN chat_lecturas cl ON cl.conversacion_id = c.id AND cl.user_id = ?
         ${JOIN_ULTIMO}
        WHERE c.empleado_id = ?`,
      [uid, uid, uid]);
    const a = adm[0];
    const fijo = {
      conversacion_id: a?.conversacion_id ?? null,
      tipo: 'administracion',
      empleado_id: uid,
      titulo: 'Administración',
      ultimo_mensaje: a ? ultimoMensaje(user, 'administracion', a) : null,
      no_leidos: Number(a?.no_leidos) || 0,
    };
    const [rows] = await query(
      `SELECT ${COLS_TRABAJO}, ${SQL_ULTIMO}, ${SQL_NO_LEIDOS}) AS no_leidos
         FROM trabajos t
         ${JOINS_TRABAJO}
        WHERE t.deleted_at IS NULL AND t.estado IN (${ABIERTOS.map(() => '?').join(',')})
          AND ${FILTRO_CHAT}
        ORDER BY (no_leidos > 0) DESC, c.ultimo_mensaje_at DESC, t.fecha_inicio ASC`,
      [uid, uid, ...ABIERTOS, ...paramsChat(uid)]);
    return [fijo, ...rows.map(r => filaTrabajo(user, r))];
  }

  const v = VISTAS.includes(vista) ? vista : 'administracion';
  if (v === 'administracion') {
    const [rows] = await query(
      `SELECT c.id AS conversacion_id, c.empleado_id, c.ultimo_mensaje_at, ${SQL_ULTIMO},
              e.nombre AS emp_nombre, e.apellidos AS emp_apellidos, e.activo AS emp_activo, e.deleted_at AS emp_deleted_at,
              (SELECT COUNT(*) FROM chat_mensajes nm
                WHERE nm.conversacion_id = c.id
                  AND (nm.como_administracion = 0 OR c.empleado_id = ?)
                  AND nm.id > COALESCE(cl.ultimo_leido_id, 0)
                  AND (nm.autor_id IS NULL OR nm.autor_id <> ?)) AS no_leidos
         FROM chat_conversaciones c
         JOIN users e ON e.id = c.empleado_id
         LEFT JOIN chat_lecturas cl ON cl.conversacion_id = c.id AND cl.user_id = ?
         ${JOIN_ULTIMO}
        WHERE c.tipo = 'administracion'
        ORDER BY (no_leidos > 0) DESC, c.ultimo_mensaje_at DESC, e.apellidos ASC, e.nombre ASC`,
      [uid, uid, uid]);
    const lista = rows.map(r => ({
      conversacion_id: r.conversacion_id,
      tipo: 'administracion',
      empleado_id: r.empleado_id,
      titulo: nombreCompleto({ nombre: r.emp_nombre, apellidos: r.emp_apellidos }),
      ultimo_mensaje: ultimoMensaje(user, 'administracion', r),
      no_leidos: Number(r.no_leidos) || 0,
      empleado_activo: Number(r.emp_activo) === 1 && r.emp_deleted_at == null,
    }));
    // Su propio chat con Administración, fijo arriba (aunque aún no exista)
    const i = lista.findIndex(c => c.empleado_id === uid);
    const propio = i >= 0 ? lista.splice(i, 1)[0] : {
      conversacion_id: null, tipo: 'administracion', empleado_id: uid,
      ultimo_mensaje: null, no_leidos: 0, empleado_activo: true,
    };
    return [{ ...propio, titulo: 'Administración (tu chat)' }, ...lista];
  }

  if (v === 'trabajos') {
    const [rows] = await query(
      `SELECT ${COLS_TRABAJO}, ${SQL_ULTIMO}, ${SQL_NO_LEIDOS}) AS no_leidos,
              ${FILTRO_CHAT} AS es_miembro
         FROM trabajos t
         ${JOINS_TRABAJO}
        WHERE t.deleted_at IS NULL AND t.estado IN (${ABIERTOS.map(() => '?').join(',')})
        ORDER BY (no_leidos > 0) DESC, c.ultimo_mensaje_at DESC, t.fecha_inicio ASC`,
      [uid, ...paramsChat(uid), uid, ...ABIERTOS]);
    return rows.map(r => filaTrabajo(user, r, { es_miembro: Number(r.es_miembro) === 1 }));
  }

  // archivados: solo los que llegaron a tener conversación
  const t = ahora();
  const [rows] = await query(
    `SELECT ${COLS_TRABAJO}, ${SQL_ULTIMO}, ${SQL_NO_LEIDOS}) AS no_leidos
       FROM trabajos t
       JOIN chat_conversaciones c ON c.trabajo_id = t.id
       LEFT JOIN chat_lecturas cl ON cl.conversacion_id = c.id AND cl.user_id = ?
       ${JOIN_ULTIMO}
      WHERE (t.estado IN (${CERRADOS.map(() => '?').join(',')}) OR t.deleted_at IS NOT NULL)
      ORDER BY c.ultimo_mensaje_at DESC, t.fecha_inicio DESC`,
    [uid, uid, ...CERRADOS]);
  return rows.map(r => filaTrabajo(user, r, { se_borra_at: seBorraEl(r.archivada_at, t) }));
}

// ============================================================
// Mensajes
// ============================================================

/**
 * Mensajes de una conversación. Sin parámetros: los últimos CHAT_PAGINA;
 * `antes`: los anteriores a ese id; `despues`: los posteriores (sondeo).
 * Siempre en orden id ASC. `conversacion` (cabecera) solo sin `despues`.
 */
async function mensajes(user, conversacionId, { antes, despues } = {}) {
  const acc = await accesoConversacion(user, conversacionId);
  if (!acc) return null;

  const tope = CHAT_PAGINA + 1; // uno de más para saber si hay más
  let sql = `SELECT m.id, m.texto, m.autor_id, m.como_administracion, m.difusion_id, m.created_at, u.nombre, u.apellidos
               FROM chat_mensajes m LEFT JOIN users u ON u.id = m.autor_id
              WHERE m.conversacion_id = ?`;
  const params = [conversacionId];
  if (despues) {
    sql += ' AND m.id > ? ORDER BY m.id ASC LIMIT ?';
    params.push(Number(despues), tope);
  } else {
    if (antes) { sql += ' AND m.id < ?'; params.push(Number(antes)); }
    sql += ' ORDER BY m.id DESC LIMIT ?';
    params.push(tope);
  }
  const [rows] = await query(sql, params);
  const hayMas = rows.length > CHAT_PAGINA;
  let lista = hayMas ? rows.slice(0, CHAT_PAGINA) : rows;
  if (!despues) lista = [...lista].reverse();

  const out = {
    mensajes: lista.map(r => formatearMensaje(user, acc.conv.tipo, r)),
    hay_mas: hayMas,
  };
  if (!despues) {
    const trabajo = acc.trabajo;
    out.conversacion = {
      id: acc.conv.id,
      tipo: acc.conv.tipo,
      titulo: acc.conv.tipo === 'trabajo'
        ? trabajo.nombre
        : (esAdministracion(user) && acc.conv.empleado_id !== user.id
          ? nombreCompleto(acc.empleado || {}) : 'Administración'),
      puede_escribir: acc.puedeEscribir,
      solo_lectura: !acc.puedeEscribir,
      motivo_solo_lectura: acc.motivoSoloLectura || null,
      se_borra_at: acc.cerrado ? seBorraEl(acc.conv.archivada_at) : null,
    };
    if (acc.conv.tipo === 'administracion' && acc.empleado) {
      out.conversacion.empleado_activo = acc.puedeEscribir;
    }
  }
  return out;
}

// ============================================================
// Participantes
// ============================================================

const ADMINISTRACION = { id: null, nombre: 'Administración', detalle: null, administracion: true, tu: false };

/**
 * Quiénes están en una conversación (la cabecera «N participantes»). `null`
 * si no la ve (404), con la misma puerta que los mensajes.
 *  - Trabajo: los miembros ACTUALES por la misma regla que da acceso
 *    (`FILTRO_CHAT`, aquí desplegada como en `idsMiembrosTrabajo`), con su
 *    ambulancia o «Coordinador», más el rótulo genérico «Administración»
 *    (ve todos los chats de trabajo; sus nombres ya salen en sus mensajes).
 *    Quien ya no tiene acceso no sale.
 *  - Administración, visto por el empleado: «Administración» y él. NUNCA los
 *    nombres de los admins (decisión del usuario), igual que `autorVisible`.
 *  - Administración, visto por un admin: el empleado, «Administración» y los
 *    admins que han escrito.
 * Cada uno: { id, nombre, detalle, administracion, tu }.
 */
async function participantes(user, conversacionId) {
  const acc = await accesoConversacion(user, conversacionId);
  if (!acc) return null;
  const persona = (id, nombre, detalle) => ({
    id, nombre: nombre || 'Usuario eliminado', detalle: detalle || null, administracion: false, tu: id === user.id,
  });

  if (acc.conv.tipo === 'administracion') {
    const emp = acc.empleado;
    if (!esAdministracion(user)) {
      return [ADMINISTRACION, persona(user.id, nombreCompleto(emp || user), null)];
    }
    const [admins] = await query(
      `SELECT DISTINCT u.id, u.nombre, u.apellidos
         FROM chat_mensajes m JOIN users u ON u.id = m.autor_id
        WHERE m.conversacion_id = ? AND m.como_administracion = 1
        ORDER BY u.apellidos, u.nombre`,
      [conversacionId]);
    return [
      persona(emp?.id ?? null, emp ? nombreCompleto(emp) : null, acc.puedeEscribir ? 'Empleado' : 'Empleado · dado de baja'),
      ADMINISTRACION,
      ...admins.map(a => persona(a.id, nombreCompleto(a), 'Administración · ha escrito')),
    ];
  }

  const tid = acc.conv.trabajo_id;
  const [rows] = await query(
    `SELECT u.id, u.nombre, u.apellidos, m.coordinador, m.ambulancia
       FROM (
         -- 2 = coordinador que se enseña como «Conductor» (v65)
         SELECT tco.user_id, IF(tt.coordinador_como_conductor = 1, 2, 1) AS coordinador, NULL AS ambulancia
           FROM trabajo_coordinadores tco JOIN trabajos tt ON tt.id = tco.trabajo_id
          WHERE tco.trabajo_id = ?
         UNION ALL
         SELECT aup.user_id, 0, COALESCE(v.alias, v.matricula)
           FROM asignaciones_libres alp
           JOIN asignacion_usuarios aup ON aup.asignacion_id = alp.id
           LEFT JOIN vehicles v ON v.id = alp.vehicle_id
          WHERE alp.trabajo_id = ? AND alp.deleted_at IS NULL
            AND alp.estado IN ('programada','activa')
         UNION ALL
         SELECT tu.user_id, 0, NULL FROM trabajo_usuarios tu WHERE tu.trabajo_id = ?
       ) m
       JOIN users u ON u.id = m.user_id AND u.activo = 1 AND u.deleted_at IS NULL
      ORDER BY u.apellidos, u.nombre, u.id`,
    [tid, tid, tid]);

  // Una fila por persona: «Coordinador» delante y luego sus ambulancias.
  const porId = new Map();
  for (const r of rows) {
    if (!porId.has(r.id)) porId.set(r.id, { r, coordinador: null, ambulancias: new Set() });
    const p = porId.get(r.id);
    if (Number(r.coordinador) >= 1) p.coordinador = Number(r.coordinador) === 2 ? 'Conductor' : 'Coordinador';
    if (r.ambulancia) p.ambulancias.add(r.ambulancia);
  }
  const personas = [...porId.values()].map(({ r, coordinador, ambulancias }) => {
    const detalle = [coordinador, ...ambulancias].filter(Boolean).join(' · ');
    return persona(r.id, nombreCompleto(r), detalle);
  });
  return [...personas, ADMINISTRACION];
}

/**
 * Escribe un mensaje. Lanza ChatError (403 impersonando, 409 solo lectura,
 * 422 texto inválido); `null` si no ve la conversación (404).
 */
async function enviar(user, conversacionId, texto) {
  if (user.impersonadoPor) {
    throw new ChatError(403, 'No se puede escribir en el chat mientras ves la app como otro usuario');
  }
  const limpio = limpiarTexto(texto);
  const acc = await accesoConversacion(user, conversacionId);
  if (!acc) return null;
  if (!acc.puedeEscribir) throw new ChatError(409, acc.motivoSoloLectura);

  const t = ahora();
  const como = acc.comoAdministracion ? 1 : 0;
  const [ins] = await query(
    `INSERT INTO chat_mensajes (conversacion_id, autor_id, como_administracion, texto, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [conversacionId, user.id, como, limpio, t]);
  const id = ins.insertId;
  await query(
    // Con dos envíos cruzados, el UPDATE del más viejo puede llegar el último:
    // ultimo_mensaje_id nunca retrocede.
    `UPDATE chat_conversaciones SET ultimo_mensaje_id = ?, ultimo_mensaje_at = ?
      WHERE id = ? AND (ultimo_mensaje_id IS NULL OR ultimo_mensaje_id < ?)`,
    [id, t, conversacionId, id]);
  // Escribir es haber leído lo anterior
  await query(
    `INSERT INTO chat_lecturas (conversacion_id, user_id, ultimo_leido_id, push_at, updated_at)
     VALUES (?, ?, ?, NULL, ?)
     ON DUPLICATE KEY UPDATE ultimo_leido_id = GREATEST(ultimo_leido_id, VALUES(ultimo_leido_id)),
                             updated_at = VALUES(updated_at)`,
    [conversacionId, user.id, id, t]);

  const fila = {
    id, texto: limpio, autor_id: user.id, como_administracion: como, created_at: t,
    nombre: user.nombre, apellidos: user.apellidos,
  };
  // Sin await: el push no retrasa la respuesta ni puede romperla
  avisos.avisarMensaje({
    conv: acc.conv, trabajo: acc.trabajo, mensaje: { id, texto: limpio }, autorId: user.id,
    autorNombre: nombreCompleto(user), comoAdministracion: !!como,
  });
  return formatearMensaje(user, acc.conv.tipo, fila);
}

/**
 * Marca como leído hasta `hastaId` (acotado al último mensaje). Impersonando
 * no hace nada (que mirar como el técnico no le borre sus no leídos).
 * @returns {null|{ignorado:boolean}} null = no ve la conversación
 */
async function marcarLeido(user, conversacionId, hastaId) {
  if (user.impersonadoPor) return { ignorado: true };
  const acc = await accesoConversacion(user, conversacionId);
  if (!acc) return null;
  const ultimo = Number(acc.conv.ultimo_mensaje_id) || 0;
  const hasta = Math.min(Number(hastaId) > 0 ? Number(hastaId) : ultimo, ultimo);
  if (hasta <= 0) return { ignorado: false };
  // push_at = NULL: leer reabre el siguiente aviso (agrupación)
  await query(
    `INSERT INTO chat_lecturas (conversacion_id, user_id, ultimo_leido_id, push_at, updated_at)
     VALUES (?, ?, ?, NULL, ?)
     ON DUPLICATE KEY UPDATE ultimo_leido_id = GREATEST(ultimo_leido_id, VALUES(ultimo_leido_id)),
                             push_at = NULL, updated_at = VALUES(updated_at)`,
    [conversacionId, user.id, hasta, ahora()]);
  return { ignorado: false };
}

/** Contador del menú: `{ total }` (criterio en MAPA, Chat → No leídos). */
async function noLeidos(user) {
  const uid = user.id;
  const admin = esAdministracion(user);
  const [individuales] = await query(
    `SELECT COUNT(*) AS n
       FROM chat_mensajes m
       JOIN chat_conversaciones c ON c.id = m.conversacion_id AND c.tipo = 'administracion'
       LEFT JOIN chat_lecturas cl ON cl.conversacion_id = c.id AND cl.user_id = ?
      WHERE m.id > COALESCE(cl.ultimo_leido_id, 0)
        AND (m.autor_id IS NULL OR m.autor_id <> ?)
        ${admin ? 'AND (m.como_administracion = 0 OR c.empleado_id = ?)' : 'AND c.empleado_id = ?'}`,
    [uid, uid, uid]);
  const [deTrabajos] = await query(
    `SELECT COUNT(*) AS n
       FROM chat_mensajes m
       JOIN chat_conversaciones c ON c.id = m.conversacion_id AND c.tipo = 'trabajo'
       JOIN trabajos t ON t.id = c.trabajo_id
       LEFT JOIN chat_lecturas cl ON cl.conversacion_id = c.id AND cl.user_id = ?
      WHERE t.deleted_at IS NULL AND t.estado IN (${ABIERTOS.map(() => '?').join(',')})
        AND ${FILTRO_CHAT}
        AND m.id > COALESCE(cl.ultimo_leido_id, 0)
        AND (m.autor_id IS NULL OR m.autor_id <> ?)`,
    [uid, ...ABIERTOS, ...paramsChat(uid), uid]);
  return { total: (Number(individuales[0]?.n) || 0) + (Number(deTrabajos[0]?.n) || 0) };
}

// ============================================================
// Difusión
// ============================================================

/**
 * «Mensaje a todos»: una copia en el chat individual con Administración de
 * cada usuario activo menos el autor, administradores incluidos (10.2.0:
 * antes solo a los que no eran de Administración). `{ destinatarios }`.
 */
async function difundir(user, texto) {
  if (user.impersonadoPor) {
    throw new ChatError(403, 'No se puede escribir en el chat mientras ves la app como otro usuario');
  }
  if (!esAdministracion(user)) throw new ChatError(403, 'Solo Administración puede mandar un mensaje a todos');
  const limpio = limpiarTexto(texto);
  const t = ahora();

  const { difusionId, destinatarios } = await transaction(async (conn) => {
    const [dif] = await conn.query(
      'INSERT INTO chat_difusiones (autor_id, texto, destinatarios, created_at) VALUES (?, ?, 0, ?)',
      [user.id, limpio, t]);
    const difusionId = dif.insertId;
    await conn.query(
      `INSERT IGNORE INTO chat_conversaciones (tipo, empleado_id, created_at)
       SELECT 'administracion', u.id, ? FROM users u
        WHERE u.activo = 1 AND u.deleted_at IS NULL AND u.id <> ?`,
      [t, user.id]);
    const [msgs] = await conn.query(
      `INSERT INTO chat_mensajes (conversacion_id, autor_id, como_administracion, difusion_id, texto, created_at)
       SELECT c.id, ?, 1, ?, ?, ?
         FROM chat_conversaciones c JOIN users u ON u.id = c.empleado_id
        WHERE c.tipo = 'administracion' AND u.activo = 1 AND u.deleted_at IS NULL AND u.id <> ?`,
      [user.id, difusionId, limpio, t, user.id]);
    await conn.query(
      `UPDATE chat_conversaciones c JOIN chat_mensajes m ON m.conversacion_id = c.id AND m.difusion_id = ?
          SET c.ultimo_mensaje_id = m.id, c.ultimo_mensaje_at = ?
        WHERE c.ultimo_mensaje_id IS NULL OR c.ultimo_mensaje_id < m.id`,
      [difusionId, t]);
    await conn.query('UPDATE chat_difusiones SET destinatarios = ? WHERE id = ?', [msgs.affectedRows, difusionId]);
    return { difusionId, destinatarios: msgs.affectedRows };
  });

  // Fuera de la transacción: audit y push (sin await)
  logAudit({
    userId: user.id, userInfo: user.username, action: 'chat_difusion',
    entityType: 'chat_difusion', entityId: difusionId, details: { destinatarios },
  });
  query(
    `SELECT c.empleado_id FROM chat_mensajes m JOIN chat_conversaciones c ON c.id = m.conversacion_id
      WHERE m.difusion_id = ?`, [difusionId])
    .then(([rows]) => avisos.avisarDifusion({ difusionId, userIds: rows.map(r => r.empleado_id), texto: limpio }))
    .catch((err) => logger.error(`Aviso de difusión no enviado: ${err?.message || err}`));

  return { destinatarios };
}

// ============================================================
// Archivo y borrado (tarea programada `chat_archivo`)
// ============================================================

/**
 * 1) sella `archivada_at` en los chats de trabajos cerrados; 2) la quita si el
 * trabajo volviera a estar abierto; 3) borra (CASCADE a mensajes y lecturas)
 * los archivados hace más de CHAT_ARCHIVO_DIAS días, por tandas de 500.
 * Solo borra chats de TRABAJO. Los mensajes individuales de más de 6 meses los
 * borra `limpiezaRegistros.service` (difusiones incluidas).
 */
async function archivarYPurgar(t = ahora()) {
  const [sella] = await query(
    `UPDATE chat_conversaciones c JOIN trabajos t ON t.id = c.trabajo_id
        SET c.archivada_at = ?
      WHERE c.tipo = 'trabajo' AND c.archivada_at IS NULL
        AND (t.estado IN (${CERRADOS.map(() => '?').join(',')}) OR t.deleted_at IS NOT NULL)`,
    [t, ...CERRADOS]);
  const [reabre] = await query(
    `UPDATE chat_conversaciones c JOIN trabajos t ON t.id = c.trabajo_id
        SET c.archivada_at = NULL
      WHERE c.tipo = 'trabajo' AND c.archivada_at IS NOT NULL
        AND t.estado NOT IN (${CERRADOS.map(() => '?').join(',')}) AND t.deleted_at IS NULL`,
    CERRADOS);

  const limite = new Date(t.getTime() - CHAT_ARCHIVO_DIAS * DIA_MS);
  let borradas = 0;
  for (let i = 0; i < 200; i++) { // tope de seguridad: 100.000 conversaciones por pasada
    const [del] = await query(
      `DELETE FROM chat_conversaciones WHERE tipo = 'trabajo' AND archivada_at < ? LIMIT 500`,
      [limite]);
    borradas += del.affectedRows || 0;
    if ((del.affectedRows || 0) < 500) break;
  }
  const res = { archivadas: sella.affectedRows || 0, reabiertas: reabre.affectedRows || 0, borradas };
  if (borradas) logger.info(`Chat: ${borradas} conversación(es) de trabajos cerrados borradas (más de ${CHAT_ARCHIVO_DIAS} días)`);
  return res;
}

/**
 * Preferencia «avisos de todos los chats» del propio usuario (v63). Solo
 * Administración la tiene: a los demás les llega el push de sus chats y nada
 * más, así que para ellos no existe (`disponible: false`).
 */
async function preferencias(user) {
  if (!esAdministracion(user)) return { disponible: false, avisos_todos: false };
  const [rows] = await query('SELECT avisos_chat_todos FROM users WHERE id = ?', [user.id]);
  return { disponible: true, avisos_todos: !!rows[0]?.avisos_chat_todos };
}

/** Cambia la preferencia. 403 impersonando (es del superadmin, no del otro). */
async function guardarPreferencias(user, avisosTodos) {
  if (user.impersonadoPor) {
    throw new ChatError(403, 'No se cambian los avisos mientras ves la app como otro usuario');
  }
  if (!esAdministracion(user)) throw new ChatError(403, 'Solo para Administración');
  await query('UPDATE users SET avisos_chat_todos = ? WHERE id = ?', [avisosTodos ? 1 : 0, user.id]);
  return { disponible: true, avisos_todos: !!avisosTodos };
}

module.exports = {
  ChatError, preferencias, guardarPreferencias,
  esAdministracion, limpiarTexto, autorVisible,
  accesoConversacion, abrirDeTrabajo, abrirAdministracion,
  listar, mensajes, participantes, enviar, marcarLeido, noLeidos, difundir, archivarYPurgar,
};
