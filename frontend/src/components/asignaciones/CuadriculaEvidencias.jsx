import React from 'react';
import { formatHora, formatMinutos } from '../../utils/dateUtils.js';
import { getImageUrl } from '../../utils/imageUtils.js';

/**
 * Las fotos obligatorias de un momento (inicio o fin) en la ficha de la
 * asignación: una casilla por tipo, con su hora, y el hueco de las que faltan.
 *
 * Props: tipos (de `IMAGEN_TIPOS_*`), evidencias ({ [tipo]: evidencia }),
 * momento ('Inicio' | 'Fin', para el título de la foto ampliada),
 * marcarTardias (la etiqueta «+N min» de las subidas tarde; solo en el inicio
 * y solo cuando la ficha enseña el aviso), onAbrir({ url, titulo, fecha }).
 */
export default function CuadriculaEvidencias({ tipos, evidencias, momento, marcarTardias = false, onAbrir }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {tipos.map(tipo => {
        const ev = evidencias[tipo.key];
        return (
          <div key={tipo.key} className="relative aspect-[4/3] rounded-lg overflow-hidden border border-neutral-200 bg-neutral-50">
            {ev ? (
              <>
                <img
                  src={getImageUrl(ev.image_url)}
                  alt={tipo.label}
                  className="w-full h-full object-cover cursor-pointer"
                  onClick={() => onAbrir({
                    url:    getImageUrl(ev.image_url),
                    titulo: `${momento} · ${tipo.label}`,
                    fecha:  ev.uploaded_at,
                  })}
                />
                {marcarTardias && ev.tardia && (
                  <span className="absolute top-1 right-1 bg-warn-600 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded"
                        title={`Subida ${formatMinutos(ev.retraso_min)} después del inicio de la asignación`}>
                    +{formatMinutos(ev.retraso_min)}
                  </span>
                )}
                <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-xs py-0.5 px-1 flex items-center justify-between gap-1">
                  <span className="truncate">{tipo.label}</span>
                  <span className="font-mono text-[10px] flex-shrink-0">{formatHora(ev.uploaded_at)}</span>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center h-full gap-1 text-neutral-300">
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                </svg>
                <p className="text-xs text-center px-1 text-neutral-400">{tipo.label}</p>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
