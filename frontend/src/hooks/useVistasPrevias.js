import { useEffect, useMemo } from 'react';

function crearUrls(fotos) {
  if (Array.isArray(fotos)) return fotos.map(f => URL.createObjectURL(f));
  const mapa = {};
  for (const [clave, f] of Object.entries(fotos)) if (f) mapa[clave] = URL.createObjectURL(f);
  return mapa;
}

/**
 * Vistas previas (URL `blob:`) de fotos que aún están en memoria. Las libera al
 * cambiar las fotos y al desmontar: si no, cada foto repetida se queda ocupando
 * memoria del móvil hasta cerrar la pestaña.
 *
 * Va en el asistente (que se monta sin fotos) y no dentro de la casilla o la
 * cuadrícula, que se montan ya con ellas: `React.StrictMode` monta dos veces
 * en local, el desmontaje libera las URL y el `useMemo` no las vuelve a crear,
 * así que saldrían rotas.
 *
 * @param {File[] | Object<string, File>} fotos  estado del asistente (su
 *   identidad decide cuándo se rehacen)
 * @returns {string[] | Object<string, string>}  con la misma forma que `fotos`
 */
export default function useVistasPrevias(fotos) {
  const urls = useMemo(() => crearUrls(fotos), [fotos]);
  useEffect(() => () => Object.values(urls).forEach(u => URL.revokeObjectURL(u)), [urls]);
  return urls;
}
