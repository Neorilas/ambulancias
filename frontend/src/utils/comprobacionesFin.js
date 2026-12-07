/**
 * Comprobaciones al dejar la ambulancia (v62): paso del cierre entre el
 * kilometraje y las incidencias. Espejo de
 * backend/src/services/comprobacionesFin.service.js: las claves tienen que
 * ser las mismas, o la API da 400 con todo marcado.
 */

export const COMPROBACIONES_COMUNES = [
  { key: 'basura', label: 'Basura retirada' },
  { key: 'luces', label: 'Luces de cruce y de la cabina asistencial apagadas' },
  { key: 'climatizacion', label: 'A/A o calefacción apagada' },
];

export const SITIOS_APARCADA = {
  nave:  { label: 'En la nave',  casilla: { key: 'enchufada', label: 'Enchufada' } },
  calle: { label: 'En la calle', casilla: { key: 'cortacorrientes', label: 'Cortacorrientes quitado' } },
};

export const COMPROBACIONES_VACIAS = { aparcada: null, marcadas: {} };

/** Las casillas que tocan ahora: las tres comunes y, con sitio, la suya. */
export function casillasDe(valor) {
  const sitio = SITIOS_APARCADA[valor?.aparcada];
  return sitio ? [...COMPROBACIONES_COMUNES, sitio.casilla] : COMPROBACIONES_COMUNES;
}

export function comprobacionesListas(valor) {
  if (!SITIOS_APARCADA[valor?.aparcada]) return false;
  return casillasDe(valor).every(c => valor.marcadas?.[c.key] === true);
}

/** Lo que va a /finalizar: solo las claves que aplican al sitio elegido. */
export function cuerpoComprobaciones(valor) {
  const cuerpo = { aparcada: valor.aparcada };
  for (const c of casillasDe(valor)) cuerpo[c.key] = valor.marcadas?.[c.key] === true;
  return cuerpo;
}

/** Para leer lo guardado (detalle de la asignación). */
export function lineasComprobaciones(guardado) {
  if (!guardado || typeof guardado !== 'object') return null;
  const sitio = SITIOS_APARCADA[guardado.aparcada];
  const casillas = sitio ? [...COMPROBACIONES_COMUNES, sitio.casilla] : COMPROBACIONES_COMUNES;
  return {
    aparcada: sitio ? sitio.label : null,
    casillas: casillas.map(c => ({ ...c, hecho: guardado[c.key] === true })),
  };
}
