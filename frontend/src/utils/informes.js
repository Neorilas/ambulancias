/**
 * utils/informes.js
 * Cuentas de la pantalla de informes. El backend manda recuentos, no
 * porcentajes: así un mes archivado y uno en vivo se comparan igual, y el
 * denominador de cada tasa se decide en un solo sitio (aquí).
 */

import { formatDate, formatHora, diaEnEspana } from './dateUtils.js';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** 'YYYY-MM' → 'septiembre de 2026'. */
export function nombreMes(mes) {
  if (!mes) return '';
  const [a, m] = mes.split('-').map(Number);
  return `${MESES[m - 1]} de ${a}`;
}

/** Tanto por ciento (número, 1 decimal) o null si no hay denominador. */
export function pct(n, total) {
  if (n == null || !total) return null;
  return Math.round((n / total) * 1000) / 10;
}

/** Incidencias por cada 100 servicios. */
export function por100(n, servicios) {
  return pct(n, servicios);
}

/**
 * Las métricas del resumen: cómo se sacan de un resumen y si subir es bueno.
 * `tipo`: 'pct' se compara en puntos; 'num' y 'min' en diferencia absoluta.
 * `mejorSiBaja`: el color de la variación (menos retrasos = bien).
 */
export const METRICAS = {
  inicios_tardios:   { valor: r => pct(r.inicios_tardios, r.iniciados),        tipo: 'pct', mejorSiBaja: true },
  retraso_mediana:   { valor: r => r.retraso_mediana_min,                      tipo: 'min', mejorSiBaja: true },
  sin_iniciar:       { valor: r => r.sin_iniciar,                              tipo: 'num', mejorSiBaja: true },
  desplazamiento:    { valor: r => r.desplazamiento_mediana_min,               tipo: 'min', mejorSiBaja: true },
  cierres_tardios:   { valor: r => pct(r.cierres_tardios, r.finalizados),      tipo: 'pct', mejorSiBaja: true },
  cierres_anticipados: { valor: r => pct(r.cierres_anticipados, r.finalizados), tipo: 'pct', mejorSiBaja: true },
  inc_nuevas:        { valor: r => r.incidencias?.nuevas,                      tipo: 'num', mejorSiBaja: true },
  inc_por100:        { valor: r => por100(r.incidencias?.nuevas, r.servicios), tipo: 'num', mejorSiBaja: true },
  inc_graves:        { valor: r => r.incidencias?.graves,                      tipo: 'num', mejorSiBaja: true },
  inc_abiertas:      { valor: r => r.incidencias?.abiertas_fin,                tipo: 'num', mejorSiBaja: true },
  inc_resolucion:    { valor: r => r.incidencias?.resolucion_mediana_horas,    tipo: 'num', mejorSiBaja: true },
  con_llegada:       { valor: r => pct(r.con_llegada, r.iniciados),            tipo: 'pct', mejorSiBaja: false },
  fotos_tarde:       { valor: r => pct(r.con_fotos_inicio_tarde, r.iniciados), tipo: 'pct', mejorSiBaja: true },
};

/** Valor de una métrica en un resumen, o null si no se puede calcular. */
export function valorMetrica(clave, resumen) {
  if (!resumen) return null;
  const v = METRICAS[clave].valor(resumen);
  return v == null || Number.isNaN(v) ? null : v;
}

/**
 * Variación de una métrica frente a otro resumen.
 * Devuelve null si falta alguno de los dos valores, o
 * `{ diff, texto, sentido }` con sentido 'mejor' | 'peor' | 'igual'.
 */
export function variacion(clave, actual, previo) {
  // Un mes sin un solo servicio no es «cero incidencias», es «no hay con qué
  // comparar» (antes de usar la app, o un mes vacío): «+2» engañaría.
  if (!previo?.servicios) return null;
  const a = valorMetrica(clave, actual);
  const b = valorMetrica(clave, previo);
  if (a == null || b == null) return null;
  const { tipo, mejorSiBaja } = METRICAS[clave];
  const diff = Math.round((a - b) * 10) / 10;
  if (diff === 0) return { diff, texto: '=', sentido: 'igual' };
  const signo = diff > 0 ? '+' : '−';
  const abs = Math.abs(diff).toLocaleString('es-ES');
  const unidad = tipo === 'pct' ? ' pt' : tipo === 'min' ? ' min' : '';
  const sube = diff > 0;
  return { diff, texto: `${signo}${abs}${unidad}`, sentido: sube === mejorSiBaja ? 'peor' : 'mejor' };
}

/** Número para pintar: «—» si no hay dato. */
export function fmt(v, sufijo = '') {
  if (v == null || Number.isNaN(v)) return '—';
  return `${Number(v).toLocaleString('es-ES')}${sufijo}`;
}

/** Minutos → «1 h 35 min» / «20 min». */
export function fmtMin(min) {
  if (min == null) return '—';
  if (Math.abs(min) < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// ── Detalle de un técnico (GET /informes/tecnico/:id) ─────────

/**
 * Qué dice cada aviso de un servicio del detalle. El backend manda el código
 * y los minutos (`detalleTecnico` en informes.service); el texto se decide
 * aquí para que la pantalla y el PDF digan lo mismo. `grave`: esas horas no
 * suman o no son reales; `aviso`: suman, pero no cuadran con lo previsto.
 */
const TEXTO_AVISO = {
  sin_iniciar:       () => 'Sin iniciar: no suma horas',
  sin_finalizar:     () => 'Sin finalizar: no suma horas de asignación',
  sin_inicio_evento: () => 'Sin inicio de evento: no suma horas de evento',
  evento_sin_fin:    () => 'Evento sin fin: no suma horas de evento',
  fin_evento_pegado: (m) => `Fin de evento pulsado ${m} min antes de finalizar: horas de evento infladas`,
  inicio_tardio:     (m) => `Inicio ${fmtMin(m)} tarde`,
  cierre_tardio:     (m) => `Cierre ${fmtMin(m)} después de lo previsto`,
  cierre_anticipado: (m) => `Cierre ${fmtMin(m)} antes de lo previsto`,
  // Jornadas por día (v39): `n` es cuántas jornadas del servicio lo tienen
  jornada_sin_iniciar:    (m, n) => `${jornadas(n)} sin iniciar: no suma${n > 1 ? 'n' : ''} horas`,
  jornada_cerrada_sola:   (m, n) => `${jornadas(n)} sin «Fin de jornada» (se cerró sola): no suma${n > 1 ? 'n' : ''} horas`,
  jornada_sin_fin:        (m, n) => `${jornadas(n)} sin terminar: no suma${n > 1 ? 'n' : ''} horas`,
  fin_jornada_anticipado: (m, n) => `${jornadas(n)} terminada${n > 1 ? 's' : ''} antes de lo previsto (con motivo)`,
  fin_jornada_pegado:     (m) => `Último fin de jornada pulsado ${m} min antes de finalizar: horas infladas`,
};
const jornadas = (n) => (n > 1 ? `${n} jornadas` : '1 jornada');

/** Texto de un aviso; uno que no se conozca (backend más nuevo) sale con su código. */
export function textoAviso(aviso) {
  const f = TEXTO_AVISO[aviso?.codigo];
  return f ? f(aviso.minutos, aviso.cuantas ?? 1) : String(aviso?.codigo ?? '');
}

/** ¿Las horas de este servicio no son de fiar? (algún aviso `grave`) */
export const horasDudosas = (servicio) => (servicio.avisos || []).some(a => a.nivel === 'grave');

/**
 * Totales del detalle: las sumas son las mismas que la fila del técnico en
 * la tabla (lo que no está cerrado no suma).
 */
export function totalesDetalle(servicios = []) {
  const t = { servicios: servicios.length, minutos_asignacion: 0, minutos_en_evento: 0,
              minutos_previstos: 0, con_horas_dudosas: 0, con_avisos: 0 };
  let conAsignacion = false;
  let conEvento = false;
  let conPrevistos = false;
  for (const s of servicios) {
    // Previstas (VERSION_INFORME 4): todo lo programado, hecho o no
    t.minutos_previstos += s.minutos_previstos ?? 0;
    conPrevistos ||= s.minutos_previstos != null;
    t.minutos_asignacion += s.minutos_asignacion ?? 0;
    t.minutos_en_evento  += s.minutos_en_evento ?? 0;
    conAsignacion ||= s.minutos_asignacion != null;
    conEvento     ||= s.minutos_en_evento != null;
    if (horasDudosas(s)) t.con_horas_dudosas++;
    if (s.avisos?.length) t.con_avisos++;
  }
  // Sin ningún servicio medido, «—» y no «0 min»: un 0 parecería un dato
  if (!conAsignacion) t.minutos_asignacion = null;
  if (!conEvento) t.minutos_en_evento = null;
  if (!conPrevistos) t.minutos_previstos = null;
  return t;
}

/**
 * Un tramo de dos horas, en hora española: «08:05 – 16:00», con el día en la
 * segunda si cae en otro («22:00 – 06/10 02:00»), y «sin …» si falta una.
 */
export function tramo(desde, hasta, { sinDesde = 'sin inicio', sinHasta = 'sin fin' } = {}) {
  if (!desde && !hasta) return '—';
  const a = desde ? formatHora(desde) : sinDesde;
  if (!hasta) return `${a} – ${sinHasta}`;
  const otroDia = desde && diaEnEspana(desde) !== diaEnEspana(hasta);
  return `${a} – ${otroDia ? formatDate(hasta, 'dd/MM HH:mm') : formatHora(hasta)}`;
}

/**
 * La columna de evento/servicio de un servicio: un tramo, o con jornadas por
 * día (v39) una línea por jornada («21/10 10:02 – 14:01», «22/10 no consta»,
 * «… (se cerró sola)»). Lo usan la pantalla y el PDF.
 */
export function tramosEvento(s, ahora = new Date()) {
  // Un trabajo encadenado (v61) que nadie marcó: no hay horas de evento que dar
  if (s?.tramo_de && !s.llegada_servicio_at && !s.fin_servicio_at) return ['no consta'];
  if (!s?.jornadas?.length) return [tramo(s?.llegada_servicio_at, s?.fin_servicio_at)];
  return s.jornadas.map((j) => {
    const dia = formatDate(j.inicio, 'dd/MM');
    // En el mes en curso, la que aún no ha terminado no «falta»: está por venir
    // Con su hora prevista: en un turno partido, los dos tramos del día se distinguen
    // Con la asignación ya finalizada, una que no se fichó ya no llegará
    if (!j.inicio_real_at) {
      const porVenir = s.estado !== 'finalizada' && new Date(j.fin) > ahora;
      return `${dia} ${formatHora(j.inicio)}–${formatHora(j.fin)} ${porVenir ? 'pendiente' : 'no consta'}`;
    }
    return `${dia} ${tramo(j.inicio_real_at, j.fin_real_at)}${j.cierre_auto ? ' (se cerró sola)' : ''}`;
  });
}

export const ROL_SERVICIO = { responsable: 'Responsable', personal: 'Equipo' };

/**
 * La columna «Asignación» de un servicio. Un trabajo encadenado (v61, VERSION
 * 5; con la 4 no hay `tramo_de`) no tiene asignación propia: va dentro de la
 * salida de otro trabajo y las horas de asignación las lleva ése.
 */
export function textoAsignacion(s) {
  if (s?.tramo_de) return `dentro de ${s.tramo_de_identificador || `#${s.tramo_de}`}`;
  return tramo(s?.inicio_real_at, s?.finalizado_at, { sinHasta: 'sin finalizar' });
}

/**
 * Los servicios con cada trabajo encadenado justo debajo de su raíz (si la
 * raíz está en la lista; si no, donde le toque por fecha).
 */
export function ordenarServicios(servicios = []) {
  const ids = new Set(servicios.map(s => s.asignacion_id));
  const hijos = new Map();
  for (const s of servicios) {
    if (s.tramo_de && ids.has(s.tramo_de)) {
      hijos.set(s.tramo_de, [...(hijos.get(s.tramo_de) || []), s]);
    }
  }
  const salida = [];
  for (const s of servicios) {
    if (s.tramo_de && ids.has(s.tramo_de)) continue;
    salida.push(s, ...(hijos.get(s.asignacion_id) || []));
  }
  return salida;
}
