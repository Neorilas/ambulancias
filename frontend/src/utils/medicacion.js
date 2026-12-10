/**
 * utils/medicacion.js
 * Lógica pura de la medicación de ambulancias y Enfermería (MAPA_CODIGO.md
 * §2.13): orden de ubicaciones, estado de un lote, texto de la reposición de
 * un descarte y filtros. Solo la usan los componentes de Almacén (chunk lazy);
 * el Sidebar usa `services/avisosMedicacion.service.js`, que no importa esto.
 *
 * El umbral de «por caducar» NO está aquí: llega en cada respuesta de la API
 * (`dias_aviso`) para no tener dos números que cambiar.
 */

import { diasHasta, normalizar } from './almacen.js';
import { formatFechaSola } from './dateUtils.js';

// Orden de los grupos: ambulancias, ampularios y Enfermería al final.
const GRUPO_UBICACION = { ambulancia: 0, ampulario: 1, enfermeria: 2 };

/**
 * Ambulancias por nombre (UVI-1, UVI-2 … UVI-10: orden numérico), luego los
 * ampularios y Enfermería al final.
 */
export function ordenarUbicaciones(ubicaciones) {
  return [...ubicaciones].sort((a, b) => {
    const ea = GRUPO_UBICACION[a.tipo] ?? 0;
    const eb = GRUPO_UBICACION[b.tipo] ?? 0;
    if (ea !== eb) return ea - eb;
    return String(a.nombre).localeCompare(String(b.nombre), 'es', { numeric: true });
  });
}

/** «UVI-1 · 2 caducados» para el selector de ubicación. */
export function etiquetaUbicacion(u) {
  const n = u.caducados || 0;
  return n > 0 ? `${u.nombre} · ${n} ${n === 1 ? 'caducado' : 'caducados'}` : u.nombre;
}

/**
 * 'sin_fecha' | 'caducado' | 'pronto' | 'ok'. Caducado = antes de hoy (vale
 * hasta el final del día que marca); pronto = hoy hasta hoy + `dias`.
 */
export function estadoLote(caducidad, hoy, dias) {
  if (!caducidad) return 'sin_fecha';
  const d = diasHasta(caducidad, hoy);
  if (d < 0) return 'caducado';
  if (d <= dias) return 'pronto';
  return 'ok';
}

/** Color del texto de un lote según su estado. */
export function claseEstadoLote(estado) {
  if (estado === 'caducado') return 'text-bad-600 font-semibold';
  if (estado === 'pronto') return 'text-warn-700 font-semibold';
  if (estado === 'sin_fecha') return 'text-neutral-500';
  return 'text-neutral-700';
}

/** «caducó hace 3 días», «caduca en 12 días», «caduca hoy», «sin fecha». */
export function textoEstadoLote(caducidad, hoy) {
  const d = diasHasta(caducidad, hoy);
  if (d === null) return 'sin fecha';
  if (d < 0) return `caducó hace ${-d} ${-d === 1 ? 'día' : 'días'}`;
  if (d === 0) return 'caduca hoy';
  return `caduca en ${d} ${d === 1 ? 'día' : 'días'}`;
}

const diaMes = (fecha) => {
  const d = new Date(fecha);
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit' }).format(d);
};

/**
 * Cómo está un descarte respecto a su reposición (los tres estados):
 *  - repuesto: «Repuesto 5/5 el 04/12 por Luis · cad. 01/06/2027»
 *  - pendiente: «Pendiente: 2» (con lo repuesto hasta ahora, si lo hay)
 *  - cerrado:  «Cerrado sin reponer: motivo»
 * `descarte` trae `cantidad` (con signo), `repuesto`, `pendiente`,
 * `reposiciones` y `cierre`, como los devuelve el historial.
 */
export function textoReposicion(descarte) {
  const total = Math.abs(Number(descarte.cantidad));
  const repuesto = Number(descarte.repuesto || 0);
  if (descarte.cierre) {
    return `Cerrado sin reponer: ${descarte.cierre.motivo || 'sin motivo'}`;
  }
  const ultima = descarte.reposiciones?.[descarte.reposiciones.length - 1];
  if (repuesto >= total && ultima) {
    const quien = ultima.user ? ` por ${ultima.user}` : '';
    const cad = ultima.caducidad_nueva ? ` · cad. ${formatFechaSola(ultima.caducidad_nueva)}` : '';
    return `Repuesto ${repuesto}/${total} el ${diaMes(ultima.fecha)}${quien}${cad}`;
  }
  const falta = Number(descarte.pendiente ?? total - repuesto);
  return repuesto > 0 ? `Repuesto ${repuesto}/${total} · Pendiente: ${falta}` : `Pendiente: ${falta}`;
}

/** Los chips de la vista de una ubicación. */
export const FILTROS_MEDICACION = [
  { key: '',          label: 'Todos' },
  { key: 'caducados', label: 'Caducados' },
  { key: 'pronto',    label: 'Por caducar' },
  { key: 'sin_fecha', label: 'Sin fecha' },
  { key: 'bajo',      label: 'Bajo mínimo' },
];

/** El mínimo está sin cubrir: stock válido (sin caducados) por debajo. */
export const bajoMinimoMed = (m) => m.minimo > 0 && m.stock_valido < m.minimo;

/**
 * Los medicamentos que se ven con este texto y este chip. Busca sin tildes ni
 * mayúsculas; los chips de estado miran los lotes con existencias.
 */
export function filtrarMedicacion(medicamentos, { q = '', estado = '' } = {}, hoy, dias) {
  const palabras = normalizar(q).split(/\s+/).filter(Boolean);
  return medicamentos.filter((m) => {
    const nombre = normalizar(m.nombre);
    if (!palabras.every(w => nombre.includes(w))) return false;
    // Un estado que no es de esta vista (llega de la URL, p. ej. el de los chips del material) no filtra
    if (!FILTROS_MEDICACION.some(f => f.key && f.key === estado)) return true;
    if (estado === 'bajo') return bajoMinimoMed(m);
    const objetivo = { caducados: 'caducado', pronto: 'pronto', sin_fecha: 'sin_fecha' }[estado];
    return m.lotes.some(l => l.stock > 0 && estadoLote(l.caducidad, hoy, dias) === objetivo);
  });
}

/** Cuántos medicamentos caen en cada chip (para enseñar el contador). */
export function contarFiltros(medicamentos, hoy, dias) {
  const n = {};
  for (const f of FILTROS_MEDICACION) {
    n[f.key] = f.key ? filtrarMedicacion(medicamentos, { estado: f.key }, hoy, dias).length : medicamentos.length;
  }
  return n;
}

/** Próxima caducidad con existencias de un medicamento (las con fecha); null si no hay. */
export function proximaCaducidad(medicamento) {
  const fechas = medicamento.lotes.filter(l => l.stock > 0 && l.caducidad).map(l => l.caducidad).sort();
  return fechas[0] || null;
}

// ── Historial ─────────────────────────────────────────────────────────────────

export const FILTROS_TIPO_HISTORIAL = [
  { key: '',             label: 'Todos' },
  { key: 'descartes',    label: 'Descartes' },
  { key: 'reposiciones', label: 'Reposiciones' },
  { key: 'usos',         label: 'Usos' },
  { key: 'traslados',    label: 'Traslados' },
  { key: 'altas',        label: 'Altas' },
  { key: 'ajustes',      label: 'Ajustes' },
];

/** Los parámetros de `almacenService.medicacionMovimientos` para los filtros de la URL. */
export function paramsHistorial({ ubicacion = '', tipo = '', buscar = '', desde = '', hasta = '' } = {}) {
  const tipoValido = FILTROS_TIPO_HISTORIAL.some(t => t.key === tipo) ? tipo : '';
  return { ubicacion_id: ubicacion, tipo: tipoValido, medicamento: buscar, desde, hasta };
}

export const TIPOS_DESCARTE = ['descarte_caducidad', 'descarte_otro'];
