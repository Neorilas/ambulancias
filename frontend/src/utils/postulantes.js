/**
 * utils/postulantes.js
 * Lo que comparten la pantalla de Postulantes y su detalle (MAPA_CODIGO.md
 * §2.16). Sin imports: lo vigila scripts/espejos.test.mjs.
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
  nombre: 'Nombre', email: 'Email', telefono: 'Teléfono', perfil: 'Perfil', carnet: 'Carnet de conducir', otro: 'Otro dato',
};

/** Color de la etiqueta de cada perfil (v72); sin clasificar va en gris. */
export const POSTULANTE_PERFIL_COLORS = {
  tes:        'badge-blue',
  enfermeria: 'badge-green',
  medicina:   'badge-yellow',
};

/** Lo que hay en el filtro de perfil, además de los perfiles: los que no se pudieron clasificar. */
export const FILTRO_SIN_PERFIL = 'sin';

/**
 * Las etiquetas de carnet de un postulante: una por tipo («B», «C1»…),
 * «Carnet» si lo tiene sin decir cuál, «Sin carnet» si dice que no y nada
 * si el CV no habla del carnet.
 */
export function etiquetasCarnet(p) {
  if (p?.carnet === null || p?.carnet === undefined) return [];
  if (Number(p.carnet) === 0) return ['Sin carnet'];
  const tipos = String(p.carnet_tipos || '').split(',').map(t => t.trim()).filter(Boolean);
  return tipos.length ? tipos : ['Carnet'];
}

/** El carnet como texto para «La app sacó…» (igual que `valor_extraido` en el backend). */
export function carnetComoTexto(p) {
  if (p?.carnet === null || p?.carnet === undefined) return '';
  return Number(p.carnet) === 0 ? 'no' : (p.carnet_tipos || 'sí');
}

/** De dónde salió un dato de contacto (columnas `*_origen`, MAPA_CODIGO.md §2.16). */
export const ORIGEN_DATO_LABELS = {
  cv: 'del CV', correo: 'del correo', manual: 'corregido a mano',
};
