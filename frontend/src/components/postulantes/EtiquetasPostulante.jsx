/**
 * components/postulantes/EtiquetasPostulante.jsx
 * Perfil y carnet de un postulante como etiquetas (MAPA_CODIGO.md §2.16, v72):
 * el perfil por color (gris = sin clasificar) y cada tipo de carnet en gris y
 * en mono, como los datos del diseño v2. Sale en el listado y en la ficha.
 */

import React from 'react';
import { POSTULANTE_PERFIL_LABELS } from '../../utils/constants.js';
import { POSTULANTE_PERFIL_COLORS, etiquetasCarnet } from '../../utils/postulantes.js';

export default function EtiquetasPostulante({ postulante: p, sinClasificar = true }) {
  const carnets = etiquetasCarnet(p);
  if (!p?.perfil && !sinClasificar && !carnets.length) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1" aria-label="Perfil y carnet">
      {p?.perfil
        ? <span className={POSTULANTE_PERFIL_COLORS[p.perfil] || 'badge-gray'}>{POSTULANTE_PERFIL_LABELS[p.perfil] || p.perfil}</span>
        : sinClasificar && <span className="badge-gray">Sin clasificar</span>}
      {carnets.map(c => (
        <span key={c} className="badge-gray font-mono" title="Carnet de conducir">{c}</span>
      ))}
    </span>
  );
}
