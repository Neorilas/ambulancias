import React from 'react';

/**
 * La casilla de una foto del asistente: la vista previa o, si falta, la cámara
 * con la instrucción. Tocarla abre la cámara.
 *
 * Props: tipo ({ label, instruccion }), hecha (pinta el borde verde), preview
 * (URL), conMarca (✓ verde cuando está hecha; la del cuentakilómetros del
 * cierre no la lleva), onClick().
 *
 * `hecha` y `preview` van aparte: en el inicio una foto puede estar hecha (ya
 * en el servidor) y su vista previa no ser la de un File.
 */
export function CasillaFoto({ tipo, hecha, preview, conMarca = true, onClick }) {
  return (
    <div
      className={`relative aspect-[4/3] rounded-xl overflow-hidden border-2 cursor-pointer transition-colors
        ${hecha ? 'border-ok-500 bg-ok-50' : 'border-dashed border-neutral-300 bg-neutral-50 hover:border-primary-400'}`}
      onClick={onClick}
    >
      {preview ? (
        <img src={preview} alt={tipo.label} className="w-full h-full object-cover" />
      ) : (
        <div className="flex flex-col items-center justify-center h-full gap-2 text-neutral-300 p-2">
          <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <span className="text-xs text-neutral-400 text-center">{tipo.instruccion}</span>
        </div>
      )}
      {conMarca && hecha && (
        <div className="absolute top-1 right-1 w-6 h-6 bg-ok-500 rounded-full flex items-center justify-center shadow" data-testid="foto-hecha">
          <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
          </svg>
        </div>
      )}
    </div>
  );
}

/**
 * La cuadrícula de casillas de una sección de fotos (inicio y cierre).
 *
 * Props: tipos (de `IMAGEN_TIPOS_*`), estaHecha(clave), previewDe(clave),
 * onAbrir(indice).
 */
export default function CasillasFoto({ tipos, estaHecha, previewDe, onAbrir }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {tipos.map((tipo, index) => (
        <div key={tipo.key} className="space-y-1">
          <p className="text-xs font-medium text-neutral-600">{tipo.label}</p>
          <CasillaFoto
            tipo={tipo}
            hecha={!!estaHecha(tipo.key)}
            preview={previewDe(tipo.key)}
            onClick={() => onAbrir(index)}
          />
        </div>
      ))}
    </div>
  );
}
