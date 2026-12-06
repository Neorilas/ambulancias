/**
 * utils/chat.js — lógica pura del chat (§2.12).
 */
import { ROLES_ADMINISTRACION_CHAT } from './constants.js';
import { diaEnEspana, formatDiaCalendario, sumarDias } from './dateUtils.js';

/** Texto del contador del menú: nada con 0, «99+» por encima. */
export function contadorChat(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  return n > 99 ? '99+' : String(n);
}

/** ¿Alguno de estos roles es «Administración» en el chat? */
export function esAdministracion(roles) {
  return (roles || []).some(r => ROLES_ADMINISTRACION_CHAT.includes(r));
}

/** «Hoy», «Ayer» o dd/MM/yyyy para el día español (yyyy-MM-dd) de un mensaje. */
export function etiquetaDia(dia, hoy = diaEnEspana(new Date())) {
  if (!dia) return '';
  if (dia === hoy) return 'Hoy';
  if (dia === sumarDias(hoy, -1)) return 'Ayer';
  return formatDiaCalendario(dia, 'dd/MM/yyyy');
}

/**
 * Mensajes (ya ordenados por id) agrupados por día español:
 * `[{ dia, etiqueta, mensajes }]`.
 */
export function agruparPorDia(mensajes, hoy) {
  const grupos = [];
  for (const m of mensajes || []) {
    const dia = diaEnEspana(m.created_at);
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.dia === dia) ultimo.mensajes.push(m);
    else grupos.push({ dia, etiqueta: etiquetaDia(dia, hoy), mensajes: [m] });
  }
  return grupos;
}

/** Une dos listas de mensajes sin repetir ids y por id ascendente. */
export function unirMensajes(actuales, nuevos) {
  const porId = new Map();
  for (const m of actuales || []) porId.set(m.id, m);
  for (const m of nuevos || []) porId.set(m.id, m);
  return [...porId.values()].sort((a, b) => a.id - b.id);
}

/** Id del último mensaje (0 si no hay). */
export function ultimoId(mensajes) {
  return mensajes?.length ? mensajes[mensajes.length - 1].id : 0;
}

/** Recorta con «…» a `max` caracteres, en una sola línea (vista previa de la lista). */
export function vistaPrevia(texto, max = 80) {
  const t = String(texto ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** «Le llegará a N empleados» (con singular). */
export function textoDestinatarios(n) {
  if (!Number.isFinite(n)) return '';
  return n === 1 ? 'Le llegará a 1 empleado' : `Le llegará a ${n} empleados`;
}

/**
 * Empleados que recibirían una difusión: activos y sin rol de Administración
 * (mismo criterio que el backend; en PRO la mayoría no tiene ningún rol).
 */
export function destinatariosDifusion(usuarios) {
  return (usuarios || []).filter(u => u.activo && !esAdministracion(u.roles));
}

/** Clave estable de una fila de la lista (las que aún no tienen conversación no tienen id). */
export function claveConversacion(c) {
  if (c.conversacion_id) return `c${c.conversacion_id}`;
  return c.tipo === 'trabajo' ? `t${c.trabajo_id}` : `e${c.empleado_id ?? 'propia'}`;
}
