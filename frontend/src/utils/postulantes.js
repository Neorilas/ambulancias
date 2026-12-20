/**
 * utils/postulantes.js
 * Lo que comparten la pantalla de Postulantes y su detalle (MAPA_CODIGO.md
 * §2.15). Sin imports: lo vigila scripts/espejos.test.mjs.
 */

/** Color del badge de cada estado (clases de index.css). */
export const POSTULANTE_ESTADO_COLORS = {
  nuevo:       'badge-blue',
  interesante: 'badge-green',
  descartado:  'badge-gray',
  contactado:  'badge-yellow',
};

/** Lo que hay en el filtro de estado, además de «Todos». */
export const FILTRO_ANONIMIZADO = 'anonimizado';

/** El mismo nombre que pone el backend (`nombreDescargaCv`), para que la descarga se llame igual. */
export function nombreDescargaCv(p, a) {
  const limpio = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[_.]+|[_.]+$/g, '').slice(0, 60);
  const quien = limpio(p?.nombre) || limpio(p?.email) || 'postulante';
  const ext = ['pdf', 'doc', 'docx'].includes(a?.tipo) ? a.tipo : 'bin';
  return `CV_${quien}_${p?.id}.${ext}`;
}

/** «hace 5 min», «hace 2 h», o la fecha si es de otro día. */
export function haceCuanto(iso, ahora = Date.now()) {
  const min = Math.round((ahora - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(min)) return '';
  if (min < 1) return 'ahora mismo';
  if (min < 60) return `hace ${min} min`;
  if (min < 24 * 60) return `hace ${Math.round(min / 60)} h`;
  return new Date(iso).toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** Texto del aviso de adjuntos que no entraron. */
export function textoAdjuntosDescartados(n) {
  if (!n) return '';
  return `${n} ${n === 1 ? 'adjunto no admitido' : 'adjuntos no admitidos'} (solo PDF, DOC o DOCX de hasta 10 MB)`;
}

/** Cómo se llama cada campo en los avisos de datos mal sacados. */
export const CAMPO_CORRECCION_LABELS = {
  nombre: 'Nombre', email: 'Email', telefono: 'Teléfono', otro: 'Otro dato',
};

/** De dónde salió un dato de contacto (columnas `*_origen`, MAPA_CODIGO.md §2.15). */
export const ORIGEN_DATO_LABELS = {
  cv: 'del CV', correo: 'del correo', manual: 'corregido a mano',
};
