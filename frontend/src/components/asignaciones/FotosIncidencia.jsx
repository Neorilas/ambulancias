import React from 'react';

/**
 * Las fotos (opcionales) de una incidencia en los asistentes de inicio y de
 * cierre: «Añadir foto», miniaturas y quitar. Los File y sus vistas previas
 * los guarda el asistente (`useVistasPrevias`).
 *
 * Props: previews (URL[]), instruccion (lo que dice la cámara; cambia entre
 * inicio y cierre), onAbrirCamara(tipos), onQuitar(indice).
 */
export default function FotosIncidencia({ previews, instruccion, onAbrirCamara, onQuitar }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label className="label mb-0">Fotos de la incidencia</label>
        <button
          onClick={() => onAbrirCamara([{ key: 'danos', label: 'Daños / Incidencias', instruccion, landscape: false, multiple: true }])}
          className="btn-secondary text-xs"
        >
          Añadir foto
        </button>
      </div>
      {previews.length === 0 ? (
        <p className="text-xs text-neutral-400">Aún no has añadido fotos (opcional).</p>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {previews.map((src, i) => (
            <div key={i} className="relative aspect-square rounded-lg overflow-hidden border border-neutral-200">
              <img src={src} alt={`Incidencia ${i + 1}`} className="w-full h-full object-cover" />
              <button
                onClick={() => onQuitar(i)}
                className="absolute top-0.5 right-0.5 w-5 h-5 bg-black/60 text-white rounded-full text-xs flex items-center justify-center"
              >✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
