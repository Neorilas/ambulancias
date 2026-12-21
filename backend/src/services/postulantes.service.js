/**
 * services/postulantes.service.js
 * Listado, detalle, cambios y anonimización de los postulantes (los CV que
 * llegan a rrhh@; docs/MAPA_CODIGO.md §2.16).
 *
 * El listado nombra las columnas una a una: nunca `SELECT *` ni el cuerpo ni
 * los adjuntos (son MEDIUMBLOB). La retención es de 9 meses desde que llegó
 * el correo (`recibido_at`) y alcanza a TODOS los postulantes, sea cual sea su
 * estado (decisión del usuario, 2026-12-20).
 */

'use strict';

const { query, transaction } = require('../config/database');
const { ahora } = require('../utils/fecha.utils');
const logger = require('../utils/logger.utils');
const { logAudit } = require('./auditoria.service');
const { haceMeses } = require('./limpiezaRegistros.service');
const {
  POSTULANTE_ESTADOS, POSTULANTE_PERFILES, POSTULANTE_TIPOS_CARNET, POSTULANTES_RETENCION_MESES,
} = require('../config/constants');
const { datosDeCv, elegirPerfilCarnet, carnetEscrito } = require('../utils/extraccionCv.utils');
const { textoDeAdjunto } = require('./textoCv.service');

const POR_PAGINA = 20;
const TANDA = 200;
const TANDAS_MAX = 50;

const COLUMNAS = `p.id, p.nombre, p.email, p.telefono, p.asunto, p.recibido_at, p.estado,
  p.anonimizado_at, p.adjuntos_descartados, p.aviso, p.perfil, p.carnet, p.carnet_tipos,
  (SELECT COUNT(*) FROM postulante_adjuntos a WHERE a.postulante_id = p.id) AS num_adjuntos`;

/** Un error con código HTTP, que el controlador traduce. */
function fallo(status, message) {
  return Object.assign(new Error(message), { status });
}

const escaparLike = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Página de postulantes, el más reciente primero. `estado` puede ser uno de
 * POSTULANTE_ESTADOS o 'anonimizado' (que no es un valor del ENUM: es
 * `anonimizado_at IS NOT NULL`). Sin `estado`, los anonimizados no salen.
 * `perfil`: uno de POSTULANTE_PERFILES o 'sin' (sin clasificar).
 * `carnet`: 'con' (1), 'sin' (0) o 'no_consta' (NULL). `carnetTipo`: uno de
 * POSTULANTE_TIPOS_CARNET, exacto dentro de `carnet_tipos` con FIND_IN_SET
 * («C» no encaja con «C1» ni «C+E»); implica carnet = 1. Lo que no esté en la
 * lista se ignora aquí: el controlador ya lo ha rechazado con 400.
 */
async function listar({ q, estado, perfil, carnet, carnetTipo, page } = {}) {
  const pagina = Math.max(1, parseInt(page, 10) || 1);
  const donde = [];
  const params = [];
  if (estado === 'anonimizado') donde.push('p.anonimizado_at IS NOT NULL');
  else {
    donde.push('p.anonimizado_at IS NULL');
    if (estado && POSTULANTE_ESTADOS.includes(estado)) { donde.push('p.estado = ?'); params.push(estado); }
  }
  if (perfil === 'sin') donde.push('p.perfil IS NULL');
  else if (POSTULANTE_PERFILES.includes(perfil)) { donde.push('p.perfil = ?'); params.push(perfil); }
  if (carnet === 'con') donde.push('p.carnet = 1');
  else if (carnet === 'sin') donde.push('p.carnet = 0');
  else if (carnet === 'no_consta') donde.push('p.carnet IS NULL');
  if (POSTULANTE_TIPOS_CARNET.includes(carnetTipo)) {
    donde.push('p.carnet = 1 AND FIND_IN_SET(?, p.carnet_tipos) > 0');
    params.push(carnetTipo);
  }
  const texto = String(q || '').trim().slice(0, 100);
  if (texto) {
    const like = `%${escaparLike(texto)}%`;
    donde.push('(p.nombre LIKE ? OR p.email LIKE ? OR p.telefono LIKE ? OR p.asunto LIKE ?)');
    params.push(like, like, like, like);
  }
  const where = `WHERE ${donde.join(' AND ')}`;
  const [filas] = await query(
    `SELECT ${COLUMNAS} FROM postulantes p ${where}
      ORDER BY p.recibido_at DESC, p.id DESC LIMIT ${POR_PAGINA} OFFSET ${(pagina - 1) * POR_PAGINA}`,
    params
  );
  const [cuenta] = await query(`SELECT COUNT(*) AS total FROM postulantes p ${where}`, params);
  const total = Number(cuenta[0]?.total) || 0;
  return { items: filas, total, page: pagina, pages: Math.max(1, Math.ceil(total / POR_PAGINA)) };
}

/** La ficha con el cuerpo y la lista de adjuntos (sin su contenido), o null. */
async function detalle(id) {
  const [filas] = await query(
    `SELECT p.id, p.nombre, p.remitente, p.email, p.telefono, p.nombre_origen, p.email_origen, p.telefono_origen,
            p.perfil, p.perfil_origen, p.carnet, p.carnet_tipos, p.carnet_origen, p.asunto, p.cuerpo, p.recibido_at, p.estado,
            p.notas, p.adjuntos_descartados, p.aviso, p.estado_por, p.estado_at, p.anonimizado_at
       FROM postulantes p WHERE p.id = ?`, [id]);
  if (!filas[0]) return null;
  const [adjuntos] = await query(
    'SELECT id, nombre_fichero, tipo, tamano FROM postulante_adjuntos WHERE postulante_id = ? ORDER BY id', [id]);
  const [correcciones] = await query(
    `SELECT c.id, c.campo, c.valor_extraido, c.valor_correcto, c.origen, c.motivo, c.revisada, c.created_at,
            u.username AS creada_por
       FROM postulante_correcciones c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.postulante_id = ? ORDER BY c.id DESC`, [id]);
  return { ...filas[0], adjuntos, correcciones };
}

const CAMPOS_EDITABLES = ['nombre', 'email', 'telefono', 'notas'];
/** Columna donde se apunta de dónde salió cada dato de contacto. */
const ORIGENES = { nombre: 'nombre_origen', email: 'email_origen', telefono: 'telefono_origen' };

/**
 * Cambia solo los campos que vengan. Un anonimizado no se toca (409).
 * Devuelve lo que cambió para la auditoría: el estado con antes/despues y, de
 * los demás, solo el NOMBRE del campo (nunca valores personales).
 * @returns {Promise<{cambios: object}|null>} null si no existe
 */
async function actualizar(id, datos = {}, usuario = null) {
  const [filas] = await query('SELECT id, estado, nombre, email, telefono, anonimizado_at FROM postulantes WHERE id = ?', [id]);
  const actual = filas[0];
  if (!actual) return null;
  if (actual.anonimizado_at) throw fallo(409, 'El postulante está anonimizado y no se puede modificar');

  const sets = [];
  const params = [];
  const cambios = {};
  if (datos.estado !== undefined && datos.estado !== actual.estado) {
    if (!POSTULANTE_ESTADOS.includes(datos.estado)) throw fallo(422, 'Estado no válido');
    sets.push('estado = ?', 'estado_por = ?', 'estado_at = ?');
    params.push(datos.estado, usuario?.id ?? null, ahora());
    cambios.estado = { antes: actual.estado, despues: datos.estado };
  }
  for (const campo of CAMPOS_EDITABLES) {
    if (datos[campo] === undefined) continue;
    const valor = datos[campo] === null || String(datos[campo]).trim() === '' ? null : String(datos[campo]).trim();
    if (campo === 'nombre' && valor === null) throw fallo(422, 'El nombre no puede estar vacío');
    sets.push(`${campo} = ?`);
    params.push(valor);
    // Lo cambia una persona: la reextracción ya no lo pisa (§2.16). Solo si el
    // valor cambia de verdad: la pantalla manda los tres datos aunque se toque uno.
    if (ORIGENES[campo] && (actual[campo] ?? null) !== valor) sets.push(`${ORIGENES[campo]} = 'manual'`);
    cambios[campo] = true;
  }
  if (!sets.length) return { cambios: {} };
  sets.push('updated_at = ?');
  params.push(ahora(), id);
  // Repite la condición: si se anonimizó entre la consulta y el UPDATE, no escribe.
  const [r] = await query(`UPDATE postulantes SET ${sets.join(', ')} WHERE id = ? AND anonimizado_at IS NULL`, params);
  if (r && r.affectedRows === 0) throw fallo(409, 'El postulante está anonimizado y no se puede modificar');
  return { cambios };
}

/** El contenido de un adjunto, comprobando que es de ese postulante. null si no. */
async function adjunto(postulanteId, adjuntoId) {
  const [filas] = await query(
    `SELECT a.id, a.nombre_fichero, a.tipo, a.tamano, a.contenido, p.id AS postulante_id, p.nombre, p.email
       FROM postulante_adjuntos a JOIN postulantes p ON p.id = a.postulante_id
      WHERE a.id = ? AND a.postulante_id = ?`, [adjuntoId, postulanteId]);
  return filas[0] || null;
}

const CAMPOS_CORREGIBLES = ['nombre', 'email', 'telefono', 'perfil', 'carnet', 'otro'];
/** Columna de origen de perfil y carnet (además de las de ORIGENES). */
const ORIGEN_DE = { ...ORIGENES, perfil: 'perfil_origen', carnet: 'carnet_origen' };
/** Cómo se enseña y se guarda en `valor_extraido` el carnet actual: «B,C1», «sí», «no» o null. */
const carnetComoTexto = (carnet, tipos) => (carnet === null || carnet === undefined ? null
  : Number(carnet) === 0 ? 'no' : (tipos || 'sí'));
const LIMITES_CAMPO = { nombre: 150, email: 190, telefono: 30 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const recortar = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);

/**
 * Apunta que un dato está mal sacado y por qué. Si trae el valor correcto y el
 * campo es nombre/email/teléfono, lo aplica al postulante en la misma
 * transacción. `valor_extraido` es lo que había en ese momento.
 * @returns {Promise<{campo: string, aplicada: boolean}|null>} null si no existe
 */
async function corregir(id, datos = {}, usuario = null) {
  const campo = datos.campo;
  if (!CAMPOS_CORREGIBLES.includes(campo)) throw fallo(422, 'Campo no válido');
  const motivo = String(datos.motivo ?? '').trim();
  if (!motivo) throw fallo(422, 'Explica por qué el dato está mal');
  if (motivo.length > 1000) throw fallo(422, 'El motivo es demasiado largo');
  const correcto = recortar(datos.valor_correcto, 1000);
  if (correcto && correcto.length > 255) throw fallo(422, 'El valor correcto es demasiado largo');
  const aplicar = Boolean(correcto) && campo !== 'otro';
  // Lo que se escribe en el postulante: columna -> valor
  let nuevos = null;
  if (aplicar && campo === 'perfil') {
    // 'sin' = sin clasificar (NULL), también corregible a mano
    if (correcto !== 'sin' && !POSTULANTE_PERFILES.includes(correcto)) throw fallo(422, 'Perfil no válido');
    nuevos = { perfil: correcto === 'sin' ? null : correcto };
  } else if (aplicar && campo === 'carnet') {
    const c = carnetEscrito(correcto);
    if (!c) throw fallo(422, 'Carnet no válido: escribe los tipos (B, C1, BTP…), «sí» o «no»');
    nuevos = { carnet: c.carnet, carnet_tipos: c.tipos.length ? c.tipos.join(',') : null };
  } else if (aplicar) {
    if (correcto.length > LIMITES_CAMPO[campo]) throw fallo(422, 'El valor correcto es demasiado largo');
    if (campo === 'email' && !EMAIL_RE.test(correcto)) throw fallo(422, 'Email no válido');
    nuevos = { [campo]: correcto };
  }
  return transaction(async (conn) => {
    const [filas] = await conn.query(
      `SELECT id, nombre, email, telefono, nombre_origen, email_origen, telefono_origen,
              perfil, perfil_origen, carnet, carnet_tipos, carnet_origen, anonimizado_at
         FROM postulantes WHERE id = ? FOR UPDATE`, [id]);
    const actual = filas[0];
    if (!actual) return null;
    if (actual.anonimizado_at) throw fallo(409, 'El postulante está anonimizado y no se puede modificar');
    const extraido = campo === 'otro' ? null
      : campo === 'carnet' ? carnetComoTexto(actual.carnet, actual.carnet_tipos)
      : recortar(actual[campo], 255);
    // De dónde había salido el dato: así la revisión sabe qué regla falló
    const origen = campo === 'otro' ? null : (actual[ORIGEN_DE[campo]] || null);
    const instante = ahora();
    await conn.query(
      `INSERT INTO postulante_correcciones (postulante_id, campo, valor_extraido, valor_correcto, motivo, created_by, created_at, origen)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, campo, extraido, correcto, motivo, usuario?.id ?? null, instante, origen]);
    if (nuevos) {
      const cols = Object.keys(nuevos);
      await conn.query(
        `UPDATE postulantes SET ${cols.map(c => `${c} = ?`).join(', ')}, ${ORIGEN_DE[campo]} = 'manual', updated_at = ? WHERE id = ?`,
        [...cols.map(c => nuevos[c]), instante, id]);
    }
    return { campo, aplicada: aplicar };
  });
}

/**
 * Los avisos de todos los postulantes, el más reciente primero. `revisada`
 * ('0' | '1' | undefined = todas). Devuelve también `pendientes` (sin revisar,
 * sea cual sea el filtro) para el contador de la pantalla.
 */
async function listarCorrecciones({ revisada, page } = {}) {
  const pagina = Math.max(1, parseInt(page, 10) || 1);
  const donde = [];
  const params = [];
  if (revisada === '0' || revisada === '1' || revisada === 0 || revisada === 1) {
    donde.push('c.revisada = ?'); params.push(Number(revisada));
  }
  const where = donde.length ? `WHERE ${donde.join(' AND ')}` : '';
  const [filas] = await query(
    `SELECT c.id, c.postulante_id, p.nombre AS postulante_nombre, c.campo, c.valor_extraido, c.valor_correcto,
            c.motivo, c.revisada, c.created_at, u.username AS creada_por
       FROM postulante_correcciones c
       JOIN postulantes p ON p.id = c.postulante_id
       LEFT JOIN users u ON u.id = c.created_by
       ${where}
      ORDER BY c.created_at DESC, c.id DESC LIMIT ${POR_PAGINA} OFFSET ${(pagina - 1) * POR_PAGINA}`, params);
  const [cuenta] = await query(`SELECT COUNT(*) AS total FROM postulante_correcciones c ${where}`, params);
  const [pend] = await query('SELECT COUNT(*) AS n FROM postulante_correcciones WHERE revisada = 0');
  const total = Number(cuenta[0]?.total) || 0;
  return {
    items: filas, total, page: pagina, pages: Math.max(1, Math.ceil(total / POR_PAGINA)),
    pendientes: Number(pend[0]?.n) || 0,
  };
}

/** Marca (o desmarca) un aviso como revisado. null si no existe. */
async function marcarCorreccion(id, revisada) {
  const [filas] = await query('SELECT id FROM postulante_correcciones WHERE id = ?', [id]);
  if (!filas[0]) return null;
  await query('UPDATE postulante_correcciones SET revisada = ? WHERE id = ?', [revisada ? 1 : 0, id]);
  return { id, revisada: Boolean(revisada) };
}

/**
 * Vuelve a sacar nombre, email y teléfono del texto de los CV guardados (sirve
 * para los ya importados y para probar tras ajustar las reglas). NO pisa los
 * datos con origen `manual` (los cambió una persona) y, si el CV no da un
 * dato, deja el que había (no baja del CV al correo). Perfil y carnet, en
 * cambio, se recalculan enteros (CV y, si no, asunto + cuerpo, como al
 * importar): no tienen otra fuente que las reglas, y si una regla cambia
 * deben poder quedar «sin clasificar». Tampoco pisan lo `manual`. Vuelve a
 * guardar el `texto` de cada adjunto. null si no existe.
 * @returns {Promise<{cambios: object}|null>} `cambios`: campo -> true, solo los que cambiaron
 */
/**
 * `col = IF(origen = 'manual', col, ?)`: si alguien lo corrige a mano mientras
 * se lee el PDF (lento), el UPDATE no lo pisa. MySQL asigna de izquierda a
 * derecha, así que la columna de origen va SIEMPRE la última de su grupo.
 */
const siNoManual = (col, origen) => `${col} = IF(${origen} = 'manual', ${col}, ?)`;

async function reextraer(id) {
  const [filas] = await query(
    `SELECT id, nombre, email, telefono, nombre_origen, email_origen, telefono_origen,
            perfil, perfil_origen, carnet, carnet_tipos, carnet_origen, asunto, cuerpo, anonimizado_at
       FROM postulantes WHERE id = ?`, [id]);
  const actual = filas[0];
  if (!actual) return null;
  if (actual.anonimizado_at) throw fallo(409, 'El postulante está anonimizado y no se puede modificar');
  const [adjuntos] = await query(
    'SELECT id, tipo, contenido FROM postulante_adjuntos WHERE postulante_id = ? ORDER BY id', [id]);

  // El texto se saca fuera de la transacción: un PDF lento no retiene la conexión
  const textos = [];
  for (const a of adjuntos) {
    const contenido = Buffer.isBuffer(a.contenido) ? a.contenido : Buffer.from(a.contenido || []);
    textos.push({ id: a.id, texto: await textoDeAdjunto(contenido, a.tipo) });
  }
  const deCv = textos.map(t => datosDeCv(t.texto));
  const sets = [];
  const params = [];
  const cambios = {};
  for (const [campo, col] of Object.entries(ORIGENES)) {
    if (actual[col] === 'manual') continue;
    const nuevo = deCv.map(d => d[campo]).find(Boolean);
    if (!nuevo) continue;
    if (nuevo !== actual[campo] || actual[col] !== 'cv') {
      sets.push(siNoManual(campo, col), `${col} = IF(${col} = 'manual', ${col}, 'cv')`);
      params.push(nuevo);
      if (nuevo !== actual[campo]) cambios[campo] = true;
    }
  }
  const conTexto = textos.map(t => t.texto).filter(Boolean);
  const pc = elegirPerfilCarnet(conTexto, { asunto: actual.asunto, cuerpo: actual.cuerpo });
  // Sin texto (PDF que no se pudo leer esta vez, lento, escaneado) no se baja
  // un perfil o carnet que salió del CV al correo o a nada (revisión).
  const quedaDelCv = (origen) => !conTexto.length && origen === 'cv';
  if (actual.perfil_origen !== 'manual' && !quedaDelCv(actual.perfil_origen) && (pc.perfil !== (actual.perfil ?? null) || pc.perfil_origen !== (actual.perfil_origen ?? null))) {
    sets.push(siNoManual('perfil', 'perfil_origen'), siNoManual('perfil_origen', 'perfil_origen'));
    params.push(pc.perfil);
    params.push(pc.perfil_origen);
    if (pc.perfil !== (actual.perfil ?? null)) cambios.perfil = true;
  }
  const carnetAntes = actual.carnet === null || actual.carnet === undefined ? null : Number(actual.carnet);
  if (actual.carnet_origen !== 'manual' && !quedaDelCv(actual.carnet_origen) && (pc.carnet !== carnetAntes || pc.carnet_tipos !== (actual.carnet_tipos ?? null)
      || pc.carnet_origen !== (actual.carnet_origen ?? null))) {
    sets.push(siNoManual('carnet', 'carnet_origen'), siNoManual('carnet_tipos', 'carnet_origen'),
      siNoManual('carnet_origen', 'carnet_origen'));
    params.push(pc.carnet, pc.carnet_tipos, pc.carnet_origen);
    if (pc.carnet !== carnetAntes || pc.carnet_tipos !== (actual.carnet_tipos ?? null)) cambios.carnet = true;
  }
  const instante = ahora();
  await transaction(async (conn) => {
    for (const t of textos) {
      await conn.query('UPDATE postulante_adjuntos SET texto = ? WHERE id = ?', [t.texto || null, t.id]);
    }
    if (sets.length) {
      // Repite la condición: si se anonimizó entre la consulta y el UPDATE, no escribe.
      const [r] = await conn.query(
        `UPDATE postulantes SET ${sets.join(', ')}, updated_at = ? WHERE id = ? AND anonimizado_at IS NULL`,
        [...params, instante, id]);
      if (r && r.affectedRows === 0) throw fallo(409, 'El postulante está anonimizado y no se puede modificar');
    }
  });
  return { cambios };
}

/**
 * Anonimiza uno: borra sus adjuntos y deja solo id, fecha, estado y el hash
 * del Message-ID (sin él, un cambio de UIDVALIDITY lo volvería a importar).
 * @returns {Promise<boolean>} true si lo anonimizó ahora
 */
async function anonimizarUno(id, instante = ahora()) {
  return transaction(async (conn) => {
    const [r] = await conn.query(
      `UPDATE postulantes
          SET nombre = 'Anonimizado', remitente = NULL, email = NULL, telefono = NULL, asunto = NULL,
              cuerpo = NULL, notas = NULL, nombre_origen = NULL, email_origen = NULL, telefono_origen = NULL,
              perfil = NULL, perfil_origen = NULL, carnet = NULL, carnet_tipos = NULL, carnet_origen = NULL,
              anonimizado_at = ?, updated_at = ?
        WHERE id = ? AND anonimizado_at IS NULL`,
      [instante, instante, id]);
    if (!r || r.affectedRows === 0) return false;
    await conn.query('DELETE FROM postulante_adjuntos WHERE postulante_id = ?', [id]);
    // Valores y motivo de los avisos pueden llevar datos personales: se van con él.
    await conn.query('DELETE FROM postulante_correcciones WHERE postulante_id = ?', [id]);
    return true;
  });
}

/**
 * Anonimiza todo postulante recibido hace más de 9 meses, sea cual sea su
 * estado. Por tandas y uno a uno. Un solo `logAudit` con el recuento. Nunca lanza.
 */
async function anonimizarVencidos(instante = ahora()) {
  try {
    const corte = haceMeses(POSTULANTES_RETENCION_MESES, instante);
    let n = 0;
    for (let i = 0; i < TANDAS_MAX; i++) {
      const [filas] = await query(
        `SELECT id FROM postulantes WHERE anonimizado_at IS NULL AND recibido_at < ?
          ORDER BY id LIMIT ${TANDA}`, [corte]);
      for (const f of filas) {
        try { if (await anonimizarUno(f.id, instante)) n++; }
        catch (err) { logger.error(`Anonimización de postulantes: fallo en un registro: ${err.code || 'error'}`); }
      }
      if (filas.length < TANDA) break;
    }
    if (n > 0) {
      logger.info(`Anonimización de postulantes: ${n} anonimizados`);
      await logAudit({
        userId: null, userInfo: 'sistema (retención de postulantes)', action: 'anonimizar_postulantes',
        entityType: 'postulante', entityId: null, details: { n, corte: corte.toISOString() },
      });
    }
    return { anonimizados: n };
  } catch (err) {
    logger.error(`Anonimización de postulantes: ${err.code || 'error'}`);
    return { anonimizados: 0, error: err.code || 'error' };
  }
}

module.exports = {
  listar, detalle, actualizar, adjunto, corregir, reextraer, listarCorrecciones, marcarCorreccion, anonimizarUno, anonimizarVencidos,
  POR_PAGINA, TANDA,
};
