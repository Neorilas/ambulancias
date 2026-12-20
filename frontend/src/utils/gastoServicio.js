/**
 * Material y medicación gastados durante el servicio, por tandas (v67,
 * MAPA_CODIGO.md §2.10 «Gasto durante el servicio»). Lógica pura de la
 * tarjeta, el formulario de tanda y el paso «Material utilizado» del cierre.
 *
 * Va en el bundle de todos: NO importa nada de `utils/almacen.js` ni de
 * `utils/medicacion.js` (el almacén es un chunk aparte, `globIgnores`).
 */

export const SIN_GASTO = 'Sin gasto de material';
export const MAX_TEXTO = 2000;
export const MAX_CANTIDAD = 99;

/** '2027-03-31' → 'cad. 03/2027' (lo que trae el envase); null → 'sin fecha'. Espejo del backend. */
export function textoCaducidad(caducidad) {
  if (!caducidad) return 'sin fecha';
  const [a, m] = String(caducidad).split('-');
  return `cad. ${m}/${a}`;
}

/** Solo la fecha corta, '03/2027', o 'Sin fecha'. */
export function fechaCaducidad(caducidad) {
  return caducidad ? textoCaducidad(caducidad).slice(5) : 'Sin fecha';
}

/** La medicación de todas las tandas sumada por lote, sin lo quitado. Espejo del backend. */
export function totalMedicacion(tandas) {
  const porLote = new Map();
  for (const t of tandas || []) {
    for (const l of t.medicacion || []) {
      if (l.quitada_at) continue;
      const ya = porLote.get(l.lote_id);
      if (ya) ya.cantidad += l.cantidad;
      else porLote.set(l.lote_id, { ...l });
    }
  }
  return [...porLote.values()].sort((a, b) =>
    String(a.nombre).localeCompare(String(b.nombre), 'es') || String(a.caducidad).localeCompare(String(b.caducidad)));
}

/**
 * El material de los botiquines sumado por (botiquín, lote), sin lo quitado
 * (v68). Espejo del backend. La clave es botiquín + lote: el mismo lote del
 * almacén puede estar en varios botiquines.
 */
export function totalBotiquin(tandas) {
  const porClave = new Map();
  for (const t of tandas || []) {
    if (!t.botiquin_id) continue;
    for (const l of t.botiquin || []) {
      if (l.quitada_at) continue;
      const clave = `${t.botiquin_id}:${l.lote_id}`;
      const ya = porClave.get(clave);
      if (ya) ya.cantidad += l.cantidad;
      else porClave.set(clave, { ...l, botiquin_id: t.botiquin_id, botiquin_nombre: t.botiquin_nombre });
    }
  }
  return [...porClave.values()].sort((a, b) =>
    String(a.botiquin_nombre).localeCompare(String(b.botiquin_nombre), 'es')
    || String(a.nombre).localeCompare(String(b.nombre), 'es')
    || String(a.caducidad).localeCompare(String(b.caducidad)));
}

/**
 * El texto `material_usado` que montará el cierre (backend
 * utils/gastoTexto.utils.js; lo vigila scripts/espejos.test.mjs). Solo lo de
 * la ambulancia: las tandas de botiquín (`botiquin_id`) quedan fuera.
 */
export function textoGasto(todas) {
  const tandas = (todas || []).filter(t => !t.botiquin_id);
  const lineas = tandas.map(t => (t.material || '').trim()).filter(Boolean);
  const med = totalMedicacion(tandas);
  if (med.length) {
    lineas.push('Medicación:');
    for (const l of med) lineas.push(`${l.cantidad} × ${l.nombre} (${textoCaducidad(l.caducidad)})`);
  }
  return lineas.join('\n');
}

/** Los lotes en dos desplegables: medicación y sueros. */
export function separarLotes(lotes) {
  const medicacion = [];
  const sueros = [];
  for (const l of lotes || []) (l.es_suero ? sueros : medicacion).push(l);
  return { medicacion, sueros };
}

/**
 * Lo que queda de cada lote descontando lo que espera en la cola del móvil
 * (tandas sin enviar de esta asignación): sin red, la lista es la de la
 * última carga y lo apuntado después aún no ha restado en el servidor.
 * Con `botiquinId`, los lotes son los de ese botiquín y solo se descuentan las
 * líneas de las entradas de ese botiquín (la clave es botiquín + lote: el
 * mismo lote del almacén puede estar en dos botiquines y en la ambulancia).
 */
export function quedanConCola(lotes, pendientes, botiquinId = null) {
  const enCola = new Map();
  for (const p of pendientes || []) {
    if (p.estado === 'rechazada') continue;
    if (botiquinId) {
      if (p.botiquin_id !== botiquinId) continue;
      for (const l of p.botiquin || []) enCola.set(l.lote_id, (enCola.get(l.lote_id) || 0) + l.cantidad);
    } else {
      if (p.botiquin_id) continue;
      for (const l of p.medicacion || []) enCola.set(l.lote_id, (enCola.get(l.lote_id) || 0) + l.cantidad);
    }
  }
  return (lotes || []).map(l => ({ ...l, quedan: Math.max(0, l.quedan - (enCola.get(l.lote_id) || 0)) }));
}

/** El aviso ámbar de la fila marcada: comprobar la caducidad, o avisar si el lote no la tiene. */
export function avisoCaducidad(lote) {
  if (!lote?.caducidad) return 'Este lote no tiene caducidad apuntada: avisa a la oficina.';
  return `Comprueba que la caducidad del que has administrado es ${fechaCaducidad(lote.caducidad)}. Si no coincide, márcalo en su fila.`;
}

/**
 * Las líneas elegidas en el formulario ({ [lote_id]: cantidad }) con los
 * datos del lote, en el orden de la lista. Sin las que están a 0.
 */
export function lineasElegidas(seleccion, lotes) {
  return (lotes || [])
    .filter(l => (seleccion?.[l.lote_id] || 0) > 0)
    .map(l => ({
      lote_id: l.lote_id, medicamento_id: l.medicamento_id, nombre: l.nombre, tipo_dosis: l.tipo_dosis,
      es_suero: !!l.es_suero, caducidad: l.caducidad || null, cantidad: seleccion[l.lote_id],
      // Lotes de un botiquín (v68): producto del almacén
      ...(l.producto_id ? { producto_id: l.producto_id, presentacion: l.presentacion } : {}),
    }));
}

/** ¿Se puede guardar la tanda? Con texto o con alguna medicación. */
export function tandaValida(material, lineas) {
  return !!String(material || '').trim() || (lineas || []).length > 0;
}

/** Hora de una tanda en España, «10:15». */
export function horaTanda(instante) {
  if (!instante) return '';
  const d = new Date(instante);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
}

/** «19/12 a las 18:22», para «Revisado y cerrado por X el …». */
export function diaYHora(instante) {
  if (!instante) return '';
  const d = new Date(instante);
  if (Number.isNaN(d.getTime())) return '';
  const dia = d.toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Madrid' });
  return `${dia} a las ${horaTanda(d)}`;
}

/** El total de medicación y sueros de varias ambulancias (resumen del trabajo cerrado). */
export function totalPorMedicamento(gastos) {
  const porMed = new Map();
  for (const g of gastos || []) {
    for (const l of totalMedicacion(g?.tandas || [])) {
      const clave = `${l.nombre}|${l.tipo_dosis || ''}`;
      const ya = porMed.get(clave);
      if (ya) ya.cantidad += l.cantidad;
      else porMed.set(clave, { nombre: l.nombre, tipo_dosis: l.tipo_dosis, es_suero: !!l.es_suero, cantidad: l.cantidad });
    }
  }
  return [...porMed.values()].sort((a, b) => b.cantidad - a.cantidad || a.nombre.localeCompare(b.nombre, 'es'));
}

/** Los textos de todas las tandas juntos, para el bloque del coordinador. */
export function textosJuntos(tandas) {
  return (tandas || []).map(t => (t.material || '').trim()).filter(Boolean).join(' · ');
}

/** Lo que va a /finalizar: la casilla, y el texto de siempre si no se apuntó nada. */
export function cuerpoGastoCierre({ hayTandas, revisado, sinGasto }) {
  if (hayTandas) return { gasto_revisado: !!revisado };
  return { gasto_revisado: false, material_usado: sinGasto ? SIN_GASTO : '' };
}
