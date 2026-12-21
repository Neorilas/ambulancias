'use strict';

/**
 * Informe mensual para administración: puntualidad, incidencias, flota,
 * calidad del registro y desglose por técnico.
 *
 * DE DÓNDE SALE UN MES
 *   - En vivo, de las asignaciones (`calcularInforme`), mientras estén todas.
 *   - Archivado, de `informe_mensual` (v28), en cuanto la retención va a
 *     purgar alguna de ese mes: `archivarMeses` lo guarda ANTES y la purga no
 *     sigue si no ha podido (retencion.service). Si hay fila archivada, manda
 *     ella: el cálculo en vivo de un mes a medio purgar daría cifras falsas.
 *
 * CRITERIOS (los que no se deducen del código)
 *   - Un servicio es del mes de su `fecha_inicio` PREVISTA, en hora española.
 *     Las canceladas y las borradas no cuentan en nada. Las de un trabajo de
 *     pruebas/formación (v74, `SQL_SIN_FORMACION`) tampoco.
 *   - Inicio tardío: `inicio_real_at` más de INICIO_TARDIO_MINUTOS después de
 *     la hora prevista. Coincide con el aviso de «sin iniciar» (30 min), pero
 *     no es lo mismo: el aviso sale también de las que nunca se inician.
 *   - Sin iniciar: nadie pulsó «Inicio de la asignación» y ya pasó el margen. En el
 *     mes en curso solo cuentan las que ya deberían haber empezado.
 *   - La llegada (v26) existe desde el 2026-09-25: antes, «no consta».
 *   - El retraso de un técnico es el de los servicios en que va de
 *     RESPONSABLE; el personal no puede iniciar (MAPA_CODIGO §6.1).
 *   - El TIEMPO de un técnico, en cambio, es el de todos sus servicios,
 *     vaya de responsable o de personal: lo echa igual. Dos sumas, en minutos:
 *     de asignación (`inicio_real_at` → `finalizado_at`, solo finalizadas) y
 *     en el evento/servicio (`llegada_servicio_at` → `fin_servicio_at`, las
 *     dos opcionales; si falta una, ese servicio no suma). Cada una va con
 *     cuántos servicios la miden, para que un total bajo se entienda; los
 *     que no suman por falta del botón de cierre salen aparte
 *     (`asignaciones_sin_finalizar`, `eventos_sin_fin`). Sirve para
 *     fiscalizar la carga de trabajo: lo abierto NO se cuenta hasta ahora.
 *   - Las horas PREVISTAS (para ver la carga del mes antes de hacerla) son
 *     las del evento, no las de salida a vuelta (decisión del usuario,
 *     2026-11-03), de todos los servicios del mes, hechos o por hacer. Ver
 *     `previstoEvento`.
 *
 * El JSON se guarda tal cual en `informe_mensual.datos`: si cambia su forma,
 * se sube VERSION_INFORME y el frontend tiene que tolerar la vieja (un campo
 * que falta se pinta como «—»).
 */

const { query } = require('../config/database');
const { INICIO_TARDIO_MINUTOS, FOTOS_INICIO_TARDE_MINUTOS, FIN_EVENTO_EXIGIDO_DESDE } = require('../config/constants');
const { ahora, instanteEnEspana, anioMesEnEspana, instanteUtc } = require('../utils/fecha.utils');
const { SQL_REVISAR_FIN_EVENTO, paramsRevisarFinEvento } = require('./revisionFinEvento.service');
const logger = require('../utils/logger.utils');

// 2: tiempo por técnico (asignación y en el evento). 3: jornadas por día (v39):
// con horario por días, las horas son la suma de las jornadas cerradas a mano.
// 4: horas previstas del evento por técnico y trabajos sin ambulancia.
const VERSION_INFORME = 5;

/**
 * Fuera del informe, las asignaciones de un trabajo de pruebas/formación
 * (v74): se hacen como un servicio real para enseñar a gente nueva, y sus horas,
 * su puntualidad y su flota no son trabajo de verdad. Va en todas las
 * consultas de asignaciones del informe (tabla, detalle por técnico) para que
 * las sumas del detalle sigan siendo las de la tabla. Una suelta no tiene
 * trabajo: cuenta siempre.
 */
const SQL_SIN_FORMACION = `NOT EXISTS (SELECT 1 FROM trabajos fm
                                          WHERE fm.id = al.trabajo_id AND fm.formacion = 1)`;
const MINUTO = 60000;
// «Inicio evento/servicio» (la llegada, v26) llegó a PRO el 25-sep a las
// 17:32: desde el 26 a las 00:00 en hora española se echa de menos. Antes, no
// existía y no se marca. Mismo formato que FIN_EVENTO_EXIGIDO_DESDE.
const LLEGADA_EXIGIDA_DESDE = '2026-09-25 22:00:00';
const RE_MES = /^(\d{4})-(0[1-9]|1[0-2])$/;

// ── Meses ────────────────────────────────────────────────────

/** 'YYYY-MM' del mes español que contiene `instante`. */
function mesDe(instante) {
  const { anio, mes } = anioMesEnEspana(instante);
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

/** ¿'YYYY-MM' válido? */
function esMes(txt) {
  return typeof txt === 'string' && RE_MES.test(txt);
}

/** El mes `delta` meses antes (negativo) o después de `mes`. */
function mesDesplazado(mes, delta) {
  const [a, m] = mes.split('-').map(Number);
  const total = a * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Instantes UTC de principio y fin (exclusivo) del mes español. */
function limitesMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  const siguiente = mesDesplazado(mes, 1).split('-').map(Number);
  return {
    desde: instanteEnEspana(a, m, 1),
    hasta: instanteEnEspana(siguiente[0], siguiente[1], 1),
  };
}

// ── Estadística ──────────────────────────────────────────────

function mediana(valores) {
  if (!valores.length) return null;
  const v = [...valores].sort((x, y) => x - y);
  const mitad = Math.floor(v.length / 2);
  return v.length % 2 ? v[mitad] : Math.round((v[mitad - 1] + v[mitad]) / 2);
}

function media(valores) {
  if (!valores.length) return null;
  return Math.round(valores.reduce((s, x) => s + x, 0) / valores.length);
}

const minutosEntre = (a, b) => Math.round((b.getTime() - a.getTime()) / MINUTO);

const nombreDe = (r) => [r.nombre, r.apellidos].filter(Boolean).join(' ').trim() || `Usuario ${r.user_id}`;

// ── Jornadas por día (v39) ───────────────────────────────────

/**
 * Las jornadas de unas asignaciones, por asignación. Sin ids no consulta (un
 * `IN ()` vacío es SQL inválido).
 */
async function jornadasPorAsignacion(ids) {
  const mapa = new Map();
  if (!ids.length) return mapa;
  const [filas] = await query(
    `SELECT asignacion_id, inicio, fin, inicio_real_at, fin_real_at, cierre_auto, motivo_fin
       FROM asignacion_jornadas
      WHERE asignacion_id IN (${ids.map(() => '?').join(',')})
      ORDER BY inicio`,
    ids
  );
  for (const j of filas || []) {
    if (!mapa.has(j.asignacion_id)) mapa.set(j.asignacion_id, []);
    mapa.get(j.asignacion_id).push(j);
  }
  return mapa;
}

/**
 * Lo que dicen las jornadas de un servicio (decisiones del usuario,
 * 2026-10-17): las horas son la SUMA de las jornadas cerradas a mano; la que
 * se cerró sola al iniciar la siguiente (`cierre_auto`) no suma, porque su
 * hora de fin no es real. Una jornada que terminó sin que nadie la iniciara
 * («no consta») tampoco suma y se cuenta aparte.
 */
function analizarJornadas(jornadas, limite, cerrada = false) {
  const r = { minutos: 0, medidas: 0, sin_iniciar: 0, cerradas_solas: 0, abiertas: 0, anticipadas: 0 };
  for (const j of jornadas) {
    if (j.inicio_real_at && j.fin_real_at && !Number(j.cierre_auto)) {
      r.minutos += Math.max(0, minutosEntre(j.inicio_real_at, j.fin_real_at));
      r.medidas++;
    }
    if (Number(j.cierre_auto)) r.cerradas_solas++;
    if (j.inicio_real_at && !j.fin_real_at) r.abiertas++;
    // Con la asignación ya finalizada, una sin fichar ya no llegará aunque su
    // hora sea posterior: cuenta (la pantalla la pinta «no consta»)
    if (!j.inicio_real_at && (cerrada || j.fin.getTime() <= limite.getTime())) r.sin_iniciar++;
    if (j.motivo_fin) r.anticipadas++;
  }
  return r;
}

/**
 * Minutos PREVISTOS del evento de un servicio, por este orden:
 *   1. con horario por días (v39), la suma de las jornadas previstas: el
 *      tramo entero de un congreso de tres días llevaría las noches;
 *   2. con las horas del evento del trabajo (v42, solo trabajos de un día),
 *      esas;
 *   3. si no hay ninguna de las dos (sueltas, trabajos anteriores al
 *      2026-10-23 o sin evento), la de la ambulancia: de salida a vuelta. Se
 *      marca `sin_evento` para que se cuente aparte y se vea que esas llevan
 *      el viaje, igual que hace `finEventoPrevisto` del controlador.
 */
function previstoEvento(a) {
  if (a.jornadas?.length) {
    return { minutos: a.jornadas.reduce((t, j) => t + Math.max(0, minutosEntre(j.inicio, j.fin)), 0), sin_evento: false };
  }
  if (a.evento_inicio && a.evento_fin) {
    return { minutos: Math.max(0, minutosEntre(a.evento_inicio, a.evento_fin)), sin_evento: false };
  }
  return { minutos: Math.max(0, minutosEntre(a.fecha_inicio, a.fecha_fin)), sin_evento: true };
}

// ── Cálculo ──────────────────────────────────────────────────

/**
 * Lo que dice un servicio, ya digerido: los mismos campos alimentan el
 * resumen, la fila del vehículo y la de cada técnico.
 */
function analizarServicio(a, limiteSinIniciar) {
  const inicio = a.inicio_real_at;
  const s = {
    iniciado:       Boolean(inicio),
    retraso_min:    inicio ? minutosEntre(a.fecha_inicio, inicio) : null,
    tardio:         false,
    sin_iniciar:    !inicio && a.fecha_inicio.getTime() + INICIO_TARDIO_MINUTOS * MINUTO <= limiteSinIniciar.getTime(),
    con_llegada:    Boolean(inicio && a.llegada_servicio_at),
    desplazamiento: inicio && a.llegada_servicio_at ? minutosEntre(inicio, a.llegada_servicio_at) : null,
    finalizado:     a.estado === 'finalizada' && Boolean(a.finalizado_at),
    cierre_tardio:  false,
    cierre_anticipado: false,
    minutos_servicio: null,
    minutos_en_sitio: a.llegada_servicio_at && a.fin_servicio_at
      ? Math.max(0, minutosEntre(a.llegada_servicio_at, a.fin_servicio_at)) : null,
    evento_sin_fin: Boolean(a.llegada_servicio_at && !a.fin_servicio_at),
    sin_finalizar:  Boolean(inicio && !a.finalizado_at),
    fotos_tarde:    Number(a.fotos_inicio_tarde) > 0,
    previsto:       previstoEvento(a),
  };
  s.tardio = s.retraso_min != null && s.retraso_min > INICIO_TARDIO_MINUTOS;
  // Un tramo encadenado (v61) es solo un evento dentro de la salida de otra
  // asignación (la raíz): sus horas de asignación, el desplazamiento y el
  // cierre los lleva ella. Su «inicio» ES la llegada (se sellan a la vez), y
  // `tardio` compara esa llegada con la hora prevista de su evento.
  if (a.tramo_de) {
    s.tramo = true;
    s.con_llegada = false;
    s.desplazamiento = null;
    s.sin_finalizar = false;
    return s;
  }
  if (s.finalizado) {
    const margen = minutosEntre(a.fecha_fin, a.finalizado_at);
    s.cierre_tardio     = margen > INICIO_TARDIO_MINUTOS;
    s.cierre_anticipado = margen < -INICIO_TARDIO_MINUTOS;
    if (inicio) s.minutos_servicio = Math.max(0, minutosEntre(inicio, a.finalizado_at));
  }

  // Con jornadas por día (v39) las horas no salen de los sellos de la
  // asignación (61 h en un congreso de tres días, noches incluidas) sino de
  // la suma de jornadas, y la jornada hace de «evento/servicio»: las de
  // asignación, con la asignación finalizada (lo abierto no se cuenta, como
  // siempre); las de evento, en cuanto hay alguna jornada medida.
  if (a.jornadas?.length) {
    const j = analizarJornadas(a.jornadas, limiteSinIniciar, s.finalizado);
    s.jornadas = j;
    const primera = a.jornadas.find(x => x.inicio_real_at);
    s.con_llegada    = Boolean(inicio && primera);
    s.desplazamiento = inicio && primera ? minutosEntre(inicio, primera.inicio_real_at) : null;
    s.minutos_en_sitio = j.medidas ? j.minutos : null;
    s.evento_sin_fin   = j.abiertas > 0;
    // Sin ninguna jornada medida no hay horas que dar: null, no 0, o contaría
    // como «medida» y rebajaría la suma de quien sí las tiene (revisión 2026-10-17)
    s.minutos_servicio = s.finalizado && inicio && j.medidas ? j.minutos : null;
  }
  return s;
}

/** Acumulador común a resumen, vehículo y técnico. */
function nuevoAcumulado() {
  return { servicios: 0, iniciados: 0, inicios_tardios: 0, sin_iniciar: 0, con_llegada: 0,
           con_fotos_inicio_tarde: 0, finalizados: 0, cierres_tardios: 0, cierres_anticipados: 0,
           minutos_servicio: 0,
           _retrasos: [], _desplazamientos: [] };
}

function acumular(acc, s) {
  acc.servicios++;
  if (s.iniciado)          acc.iniciados++;
  if (s.tardio)          { acc.inicios_tardios++; acc._retrasos.push(s.retraso_min); }
  if (s.sin_iniciar)       acc.sin_iniciar++;
  if (s.con_llegada)     { acc.con_llegada++; acc._desplazamientos.push(s.desplazamiento); }
  // Un tramo (v61) cuenta como servicio, con su puntualidad y su «sin
  // iniciar», pero no tiene cierre ni fotos propios: lo cierra la raíz. Si
  // sumara en `finalizados`, los porcentajes de cierres saldrían rebajados
  // (2 de 4 en vez de 2 de 2).
  if (s.tramo) return;
  if (s.fotos_tarde)       acc.con_fotos_inicio_tarde++;
  if (s.finalizado)        acc.finalizados++;
  if (s.cierre_tardio)     acc.cierres_tardios++;
  if (s.cierre_anticipado) acc.cierres_anticipados++;
  if (s.minutos_servicio != null) acc.minutos_servicio += s.minutos_servicio;
}

/** Cierra un acumulado: medianas en lugar de las listas crudas. */
function cerrar(acc) {
  const { _retrasos, _desplazamientos, minutos_servicio, ...resto } = acc;
  return {
    ...resto,
    horas_servicio: Math.round(minutos_servicio / 6) / 10,
    retraso_mediana_min: mediana(_retrasos),
    retraso_medio_min: media(_retrasos),
    desplazamiento_mediana_min: mediana(_desplazamientos),
  };
}

/**
 * Calcula el informe de un mes con lo que hay ahora en la BD.
 * @param {string} mes       'YYYY-MM'
 * @param {Date}  [instante] "ahora"; los tests lo fijan
 */
async function calcularInforme(mes, instante = ahora()) {
  const { desde, hasta } = limitesMes(mes);
  const limiteSinIniciar = instante < hasta ? instante : hasta;
  const filtro = `al.deleted_at IS NULL AND al.estado <> 'cancelada'
                  AND al.fecha_inicio >= ? AND al.fecha_inicio < ?
                  AND ${SQL_SIN_FORMACION}`;

  const [asignaciones] = await query(
    `SELECT al.id, al.vehicle_id, al.solo_personal, al.estado, al.fecha_inicio, al.fecha_fin,
            al.inicio_real_at, al.llegada_servicio_at, al.fin_servicio_at, al.finalizado_at,
            al.tramo_de, rt.identificador AS tramo_de_identificador,
            v.alias, v.matricula, t.evento_inicio, t.evento_fin,
            (SELECT COUNT(*) FROM vehicle_images ti
              WHERE ti.asignacion_id = al.id AND ti.momento = 'inicio'
                AND al.inicio_real_at IS NOT NULL
                AND ti.created_at > al.inicio_real_at + INTERVAL ? MINUTE) AS fotos_inicio_tarde
       FROM asignaciones_libres al
       -- LEFT: las de solo personal (v43) cuentan horas y puntualidad como
       -- cualquier servicio; solo se quedan fuera de la flota (abajo)
       LEFT JOIN vehicles v ON v.id = al.vehicle_id
       LEFT JOIN trabajos t ON t.id = al.trabajo_id
       LEFT JOIN asignaciones_libres rz ON rz.id = al.tramo_de
       LEFT JOIN trabajos rt ON rt.id = rz.trabajo_id
      WHERE ${filtro}`,
    [FOTOS_INICIO_TARDE_MINUTOS, desde, hasta]
  );
  const jornadas = await jornadasPorAsignacion(asignaciones.map(a => a.id));
  for (const a of asignaciones) a.jornadas = jornadas.get(a.id) || [];

  const [miembros] = await query(
    `SELECT au.asignacion_id, au.user_id, au.rol, u.nombre, u.apellidos
       FROM asignacion_usuarios au
       JOIN asignaciones_libres al ON al.id = au.asignacion_id
       JOIN users u ON u.id = au.user_id
      WHERE ${filtro}`,
    [desde, hasta]
  );

  const [flota] = await query(
    `SELECT id, alias, matricula FROM vehicles WHERE deleted_at IS NULL`
  );

  // Trabajos del mes sin ninguna ambulancia viva (los «previstos», v41, o los
  // que se quedaron sin): no tienen Equipo, así que sus horas previstas no
  // suman a nadie. Se listan para que se vea que falta gente por poner. Solo
  // los que aún se van a hacer: en uno ya cerrado no hay nada que poner.
  const [sinAmbulancia] = await query(
    `SELECT t.id, t.identificador, t.nombre, t.fecha_inicio
       FROM trabajos t
      WHERE t.deleted_at IS NULL AND t.estado IN ('previsto', 'programado', 'activo')
        AND t.formacion = 0
        AND t.fecha_inicio >= ? AND t.fecha_inicio < ?
        AND NOT EXISTS (SELECT 1 FROM asignaciones_libres al
                         WHERE al.trabajo_id = t.id AND al.deleted_at IS NULL AND al.estado <> 'cancelada')
      ORDER BY t.fecha_inicio, t.id`,
    [desde, hasta]
  );

  // Incidencias: nuevas del mes, resueltas en el mes y abiertas al cerrarlo.
  // Una «resuelto» sin fecha (anterior a que se guardara) no cuenta como abierta.
  const [incidencias] = await query(
    `SELECT id, vehicle_id, gravedad, estado, created_at, resuelto_at, responsable_user_id
       FROM vehicle_incidencias
      WHERE (created_at >= ? AND created_at < ?)
         OR (resuelto_at >= ? AND resuelto_at < ?)
         OR (created_at < ? AND estado <> 'resuelto')
         OR (created_at < ? AND resuelto_at >= ?)`,
    [desde, hasta, desde, hasta, hasta, hasta, hasta]
  );

  // ── Servicios ──
  const resumen = nuevoAcumulado();
  const porVehiculo = new Map();
  const analisis = new Map();
  for (const a of asignaciones) {
    const s = analizarServicio(a, limiteSinIniciar);
    analisis.set(a.id, s);
    acumular(resumen, s);
    if (!a.vehicle_id) continue;   // solo personal: no es de la flota
    if (!porVehiculo.has(a.vehicle_id)) {
      porVehiculo.set(a.vehicle_id, { vehicle_id: a.vehicle_id, alias: a.alias, matricula: a.matricula,
                                      acc: nuevoAcumulado(), incidencias: 0 });
    }
    acumular(porVehiculo.get(a.vehicle_id).acc, s);
  }

  // ── Técnicos ──
  const porTecnico = new Map();
  const fichaTecnico = (r) => {
    if (!porTecnico.has(r.user_id)) {
      porTecnico.set(r.user_id, { user_id: r.user_id, nombre: nombreDe(r),
                                  acc: nuevoAcumulado(), como_personal: 0, incidencias: 0,
                                  tiempo: { minutos_asignacion: 0, asignaciones_medidas: 0, asignaciones_sin_finalizar: 0,
                                            minutos_en_evento: 0, eventos_medidos: 0, eventos_sin_fin: 0,
                                            minutos_previstos: 0, servicios_previstos: 0, previstos_sin_evento: 0 } });
    }
    return porTecnico.get(r.user_id);
  };
  for (const m of miembros) {
    const s = analisis.get(m.asignacion_id);
    if (!s) continue;
    const t = fichaTecnico(m);
    if (m.rol === 'responsable') acumular(t.acc, s);
    else t.como_personal++;
    if (s.minutos_servicio != null) { t.tiempo.minutos_asignacion += s.minutos_servicio; t.tiempo.asignaciones_medidas++; }
    if (s.minutos_en_sitio != null) { t.tiempo.minutos_en_evento += s.minutos_en_sitio; t.tiempo.eventos_medidos++; }
    if (s.evento_sin_fin) t.tiempo.eventos_sin_fin++;
    if (s.sin_finalizar)  t.tiempo.asignaciones_sin_finalizar++;
    t.tiempo.minutos_previstos += s.previsto.minutos;
    t.tiempo.servicios_previstos++;
    if (s.previsto.sin_evento) t.tiempo.previstos_sin_evento++;
  }

  // ── Incidencias ──
  const inc = { nuevas: 0, graves: 0, moderadas: 0, leves: 0, resueltas: 0, abiertas_fin: 0,
                resolucion_mediana_horas: null };
  const resolucionesMin = [];
  for (const i of incidencias) {
    const creada = i.created_at;
    const nueva = creada >= desde && creada < hasta;
    if (nueva) {
      inc.nuevas++;
      if (i.gravedad === 'grave') inc.graves++;
      else if (i.gravedad === 'moderado') inc.moderadas++;
      else inc.leves++;
      const v = porVehiculo.get(i.vehicle_id);
      if (v) v.incidencias++;
      else {
        const fv = flota.find(f => f.id === i.vehicle_id);
        if (fv) porVehiculo.set(i.vehicle_id, { vehicle_id: fv.id, alias: fv.alias, matricula: fv.matricula,
                                                acc: nuevoAcumulado(), incidencias: 1 });
      }
      if (i.responsable_user_id && porTecnico.has(i.responsable_user_id)) {
        porTecnico.get(i.responsable_user_id).incidencias++;
      }
    }
    const resuelta = i.resuelto_at;
    if (resuelta && resuelta >= desde && resuelta < hasta) {
      inc.resueltas++;
      resolucionesMin.push(minutosEntre(creada, resuelta));
    }
    const abiertaAlFinal = creada < hasta &&
      (resuelta ? resuelta >= hasta : i.estado !== 'resuelto');
    if (abiertaAlFinal) inc.abiertas_fin++;
  }
  const minutosResolucion = mediana(resolucionesMin);
  inc.resolucion_mediana_horas = minutosResolucion == null ? null : Math.round(minutosResolucion / 6) / 10;

  // Sin las de solo personal (v43): un NULL contaría como un vehículo usado
  const usados = new Set(asignaciones.filter(a => a.vehicle_id).map(a => a.vehicle_id));
  const vehiculosSinUso = flota
    .filter(f => !usados.has(f.id))
    .map(f => ({ vehicle_id: f.id, alias: f.alias, matricula: f.matricula }))
    .sort((x, y) => String(x.alias).localeCompare(String(y.alias), 'es'));

  const filaVehiculo = ({ acc, ...v }) => ({ ...v, ...cerrar(acc) });
  const filaTecnico  = ({ acc, tiempo, ...t }) => ({ ...t, ...cerrar(acc), ...tiempo });

  return {
    version: VERSION_INFORME,
    mes,
    desde: desde.toISOString(),
    hasta: hasta.toISOString(),
    umbral_min: INICIO_TARDIO_MINUTOS,
    resumen: { ...cerrar(resumen), incidencias: inc, vehiculos_en_flota: flota.length,
               vehiculos_usados: usados.size },
    por_vehiculo: [...porVehiculo.values()].map(filaVehiculo)
      .sort((x, y) => y.servicios - x.servicios || String(x.alias).localeCompare(String(y.alias), 'es')),
    vehiculos_sin_uso: vehiculosSinUso,
    por_tecnico: [...porTecnico.values()].map(filaTecnico)
      .sort((x, y) => y.servicios - x.servicios || x.nombre.localeCompare(y.nombre, 'es')),
    trabajos_sin_ambulancia: sinAmbulancia.map(t => ({
      id: t.id, identificador: t.identificador, nombre: t.nombre, fecha_inicio: t.fecha_inicio.toISOString(),
    })),
  };
}

// ── Archivo ──────────────────────────────────────────────────

async function leerArchivado(mes) {
  const [rows] = await query('SELECT datos, generado_at FROM informe_mensual WHERE mes = ?', [mes]);
  if (!rows.length) return null;
  const datos = typeof rows[0].datos === 'string' ? JSON.parse(rows[0].datos) : rows[0].datos;
  return { ...datos, fuente: 'archivado', generado_at: rows[0].generado_at };
}

/**
 * El informe de un mes: el archivado si lo hay, si no en vivo.
 * El mes en curso sale marcado `en_curso`; un mes futuro, `futuro`.
 */
async function obtenerInforme(mes, instante = ahora()) {
  const actual = mesDe(instante);
  const archivado = mes <= actual ? await leerArchivado(mes) : null;
  if (archivado) return archivado;
  const vivo = await calcularInforme(mes, instante);
  return { ...vivo, fuente: 'en_vivo', en_curso: mes === actual, futuro: mes > actual };
}

// ── Detalle de un técnico ────────────────────────────────────

/**
 * Por qué las horas de un servicio no son de fiar. Las `grave` dejan el
 * servicio fuera de una suma (o la inflan); las `aviso` la dejan contar pero
 * no cuadran con lo previsto. Solo se marca lo que ya debería estar hecho:
 * una asignación en curso aún no tiene por qué haber cerrado nada.
 *   - sin_iniciar        nadie pulsó «Inicio de la asignación» (no suma nada)
 *   - sin_finalizar      iniciada, sin «Finalizar asignación» y ya pasada la
 *                        hora de fin (sus horas de asignación no suman)
 *   - sin_inicio_evento  sin «Inicio evento/servicio» (no suma al evento).
 *                        Solo desde LLEGADA_EXIGIDA_DESDE
 *   - evento_sin_fin     con inicio de evento y sin fin (no suma al evento).
 *                        Solo desde FIN_EVENTO_EXIGIDO_DESDE
 *   - fin_evento_pegado  el fin del evento se pulsó en base (MAPA §6.1, «A
 *                        revisar»): las horas de evento llevan la vuelta. Con
 *                        la misma regla de quién la ve: la saca
 *                        SQL_REVISAR_FIN_EVENTO con el id de quien pregunta
 *   - inicio_tardio / cierre_tardio / cierre_anticipado: los del informe, y
 *                        como en la tabla de Puntualidad SOLO al responsable:
 *                        esos botones los pulsa él, no el Equipo
 */
function avisosServicio(a, s, limite) {
  const avisos = [];
  const debioCerrar = s.finalizado || a.fecha_fin.getTime() + INICIO_TARDIO_MINUTOS * MINUTO <= limite.getTime();
  const desde = (corte) => a.inicio_real_at && a.inicio_real_at.getTime() >= instanteUtc(corte).getTime();

  if (s.sin_iniciar) avisos.push({ codigo: 'sin_iniciar', nivel: 'grave' });
  if (s.sin_finalizar && debioCerrar) avisos.push({ codigo: 'sin_finalizar', nivel: 'grave' });
  // Con jornadas por día (v39), las del evento no aplican: la jornada las
  // sustituye. Graves las que dejan horas sin sumar o falsas; el fin
  // anticipado de una jornada, aviso (lleva motivo).
  if (s.jornadas) {
    const j = s.jornadas;
    if (j.sin_iniciar) avisos.push({ codigo: 'jornada_sin_iniciar', nivel: 'grave', cuantas: j.sin_iniciar });
    if (j.cerradas_solas) avisos.push({ codigo: 'jornada_cerrada_sola', nivel: 'grave', cuantas: j.cerradas_solas });
    if (j.abiertas && debioCerrar) avisos.push({ codigo: 'jornada_sin_fin', nivel: 'grave', cuantas: j.abiertas });
    // El último «Fin de jornada» pulsado ya en base (misma regla y quién la ve
    // que «A revisar»: SQL_REVISAR_FIN_EVENTO con el id de quien mira)
    if (a.revisar_fin_evento === 'pegado') {
      const fines = a.jornadas.filter(x => x.fin_real_at).map(x => x.fin_real_at.getTime());
      avisos.push({ codigo: 'fin_jornada_pegado', nivel: 'grave',
                    minutos: Math.max(0, Math.floor((a.finalizado_at - Math.max(...fines)) / MINUTO)) });
    }
    if (a.rol === 'responsable' && j.anticipadas) {
      avisos.push({ codigo: 'fin_jornada_anticipado', nivel: 'aviso', cuantas: j.anticipadas });
    }
    const responsableJ = a.rol === 'responsable';
    if (responsableJ && s.tardio) avisos.push({ codigo: 'inicio_tardio', nivel: 'aviso', minutos: s.retraso_min });
    if (responsableJ && (s.cierre_tardio || s.cierre_anticipado)) {
      avisos.push({ codigo: s.cierre_tardio ? 'cierre_tardio' : 'cierre_anticipado', nivel: 'aviso',
                    minutos: Math.abs(minutosEntre(a.fecha_fin, a.finalizado_at)) });
    }
    return avisos;
  }
  // En un tramo (v61) el inicio ES la llegada: lo cubre `sin_iniciar`
  if (!a.tramo_de && s.iniciado && debioCerrar && !a.llegada_servicio_at && desde(LLEGADA_EXIGIDA_DESDE)) {
    avisos.push({ codigo: 'sin_inicio_evento', nivel: 'grave' });
  }
  if (s.evento_sin_fin && debioCerrar && desde(FIN_EVENTO_EXIGIDO_DESDE)) {
    avisos.push({ codigo: 'evento_sin_fin', nivel: 'grave' });
  }
  if (a.revisar_fin_evento === 'pegado') {
    avisos.push({ codigo: 'fin_evento_pegado', nivel: 'grave',
                  minutos: Math.max(0, Math.floor((a.finalizado_at - a.fin_servicio_at) / MINUTO)) });
  }
  const responsable = a.rol === 'responsable';
  if (responsable && s.tardio) avisos.push({ codigo: 'inicio_tardio', nivel: 'aviso', minutos: s.retraso_min });
  if (responsable && (s.cierre_tardio || s.cierre_anticipado)) {
    avisos.push({ codigo: s.cierre_tardio ? 'cierre_tardio' : 'cierre_anticipado', nivel: 'aviso',
                  minutos: Math.abs(minutosEntre(a.fecha_fin, a.finalizado_at)) });
  }
  return avisos;
}

/**
 * Los servicios de un técnico en un mes, uno por fila, con sus horas y lo que
 * no cuadra. Las horas salen de `analizarServicio`, igual que la fila del
 * técnico en `calcularInforme`: las sumas del detalle son las de la tabla.
 * Siempre en vivo: si el mes está archivado (la retención ya purgó parte),
 * el detalle puede no estar completo y se avisa con `archivado`.
 *
 * @param {string} mes      'YYYY-MM'
 * @param {number} userId   el técnico
 * @param {number} viewerId quien pregunta (la marca «A revisar» no se enseña
 *                          a quien va en la ambulancia ni la coordina)
 * @returns {Promise<object|null>} null si el usuario no existe
 */
async function detalleTecnico(mes, userId, viewerId, instante = ahora()) {
  const [usuarios] = await query('SELECT id, nombre, apellidos FROM users WHERE id = ?', [userId]);
  if (!usuarios.length) return null;

  const { desde, hasta } = limitesMes(mes);
  const limite = instante < hasta ? instante : hasta;
  const [filas] = await query(
    `SELECT al.id, al.trabajo_id, al.estado, al.fecha_inicio, al.fecha_fin,
            al.inicio_real_at, al.llegada_servicio_at, al.fin_servicio_at, al.finalizado_at,
            au.rol, al.solo_personal, v.alias, v.matricula, t.nombre AS trabajo_nombre, t.identificador AS trabajo_identificador,
            t.evento_inicio, t.evento_fin,
            al.tramo_de, rt.identificador AS tramo_de_identificador,
            ${SQL_REVISAR_FIN_EVENTO} AS revisar_fin_evento
       FROM asignacion_usuarios au
       JOIN asignaciones_libres al ON al.id = au.asignacion_id
       LEFT JOIN vehicles v ON v.id = al.vehicle_id   -- solo personal (v43)
       LEFT JOIN trabajos t ON t.id = al.trabajo_id
       LEFT JOIN asignaciones_libres rz ON rz.id = al.tramo_de
       LEFT JOIN trabajos rt ON rt.id = rz.trabajo_id
      WHERE au.user_id = ?
        AND al.deleted_at IS NULL AND al.estado <> 'cancelada'
        AND al.fecha_inicio >= ? AND al.fecha_inicio < ?
        AND ${SQL_SIN_FORMACION}
      ORDER BY al.fecha_inicio, al.id`,
    [...paramsRevisarFinEvento(viewerId), userId, desde, hasta]
  );
  const [archivo] = await query('SELECT 1 AS hay FROM informe_mensual WHERE mes = ?', [mes]);
  const jornadas = await jornadasPorAsignacion(filas.map(a => a.id));
  for (const a of filas) a.jornadas = jornadas.get(a.id) || [];

  const iso = (x) => (x ? x.toISOString() : null);
  const servicios = filas.map((a) => {
    const s = analizarServicio(a, limite);
    return {
      asignacion_id: a.id, trabajo_id: a.trabajo_id,
      trabajo: a.trabajo_id ? (a.trabajo_nombre || a.trabajo_identificador || null) : null,
      alias: a.alias, matricula: a.matricula, solo_personal: !!Number(a.solo_personal),
      rol: a.rol, estado: a.estado,
      // Trabajos encadenados (v61): la fila de un tramo va «dentro de» su raíz
      tramo_de: a.tramo_de ?? null, tramo_de_identificador: a.tramo_de_identificador ?? null,
      fecha_inicio: iso(a.fecha_inicio), fecha_fin: iso(a.fecha_fin),
      inicio_real_at: iso(a.inicio_real_at), llegada_servicio_at: iso(a.llegada_servicio_at),
      fin_servicio_at: iso(a.fin_servicio_at), finalizado_at: iso(a.finalizado_at),
      minutos_asignacion: s.minutos_servicio,
      minutos_en_evento: s.minutos_en_sitio,
      minutos_previstos: s.previsto.minutos,
      previsto_sin_evento: s.previsto.sin_evento,
      // Las jornadas por día (v39), para listarlas en el detalle y el PDF
      jornadas: a.jornadas.map(j => ({
        inicio: iso(j.inicio), fin: iso(j.fin), inicio_real_at: iso(j.inicio_real_at),
        fin_real_at: iso(j.fin_real_at), cierre_auto: !!Number(j.cierre_auto), motivo_fin: j.motivo_fin || null,
      })),
      avisos: avisosServicio(a, s, limite),
    };
  });

  return {
    mes, user_id: usuarios[0].id, nombre: nombreDe({ ...usuarios[0], user_id: usuarios[0].id }),
    umbral_min: INICIO_TARDIO_MINUTOS, archivado: archivo.length > 0, en_curso: mes === mesDe(instante),
    servicios,
  };
}

/**
 * Guarda el informe de cada mes de la lista que aún no esté archivado. Solo
 * meses ya cerrados: el en curso todavía cambia. LANZA si no puede guardar
 * alguno, a propósito — quien llama (la retención) no debe purgar entonces.
 *
 * @param {Date[]} instantes fechas de inicio de las asignaciones a purgar
 * @returns {Promise<string[]>} meses archivados en esta llamada
 */
async function archivarMeses(instantes, instante = ahora()) {
  const actual = mesDe(instante);
  const meses = [...new Set(instantes.map(mesDe))].filter(m => m < actual).sort();
  if (!meses.length) return [];

  const [ya] = await query(
    `SELECT mes FROM informe_mensual WHERE mes IN (${meses.map(() => '?').join(',')})`,
    meses
  );
  const archivados = new Set(ya.map(r => r.mes));
  const nuevos = [];
  for (const mes of meses) {
    if (archivados.has(mes)) continue;
    const datos = await calcularInforme(mes, instante);
    // INSERT IGNORE: si otra pasada lo guardó en el hueco, vale el suyo.
    await query(
      'INSERT IGNORE INTO informe_mensual (mes, version, datos, generado_at) VALUES (?, ?, ?, ?)',
      [mes, VERSION_INFORME, JSON.stringify(datos), instante]
    );
    nuevos.push(mes);
  }
  if (nuevos.length) logger.info(`Informes: archivado el informe de ${nuevos.join(', ')} antes de purgar`);
  return nuevos;
}

/**
 * El último mes (en hora española) que tiene al menos un servicio o trabajo
 * planificado. Si no hay nada en el futuro, devuelve el mes actual.
 */
async function ultimoMesConDatos(instante = ahora()) {
  const actual = mesDe(instante);
  const [rows] = await query(`
    SELECT MAX(fecha_inicio) AS ultima FROM (
      SELECT fecha_inicio FROM asignaciones_libres
       WHERE deleted_at IS NULL AND estado <> 'cancelada'
      UNION ALL
      SELECT fecha_inicio FROM trabajos
       WHERE deleted_at IS NULL
    ) sub
  `);
  if (rows[0]?.ultima) {
    const m = mesDe(rows[0].ultima);
    if (m > actual) return m;
  }
  return actual;
}

module.exports = {
  calcularInforme, obtenerInforme, archivarMeses, detalleTecnico,
  ultimoMesConDatos,
  mesDe, esMes, mesDesplazado, limitesMes, mediana,
  VERSION_INFORME,
};
