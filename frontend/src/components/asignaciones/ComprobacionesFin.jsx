import React from 'react';
import {
  COMPROBACIONES_COMUNES, SITIOS_APARCADA, lineasComprobaciones,
} from '../../utils/comprobacionesFin.js';

/**
 * Paso «Al dejar la ambulancia» del cierre (v62). Tres casillas fijas, la
 * pregunta nave/calle y la casilla que toca según la respuesta. Toda la fila
 * es el `<label>`, como en RevisionMaterial, para que se acierte con el dedo.
 *
 * Props: valor ({ aparcada, marcadas }), onChange(valor)
 */
export default function ComprobacionesFin({ valor, onChange }) {
  const marcadas = valor.marcadas || {};
  const alternar = (key) => onChange({ ...valor, marcadas: { ...marcadas, [key]: !marcadas[key] } });
  const sitio = SITIOS_APARCADA[valor.aparcada];

  // Función y no componente: uno definido aquí dentro se remontaría en cada render
  const casilla = (c) => (
    <li key={c.key}>
      <label className="flex items-center gap-3 px-3 min-h-[48px] cursor-pointer">
        <input
          type="checkbox" className="w-5 h-5 shrink-0"
          checked={!!marcadas[c.key]} onChange={() => alternar(c.key)}
        />
        <span className="text-neutral-900">{c.label}</span>
      </label>
    </li>
  );

  return (
    <div className="space-y-5">
      <ul className="border border-neutral-200 rounded-lg divide-y divide-neutral-100 bg-white" aria-label="Comprobaciones">
        {COMPROBACIONES_COMUNES.map(casilla)}
      </ul>

      <fieldset className="space-y-2">
        <legend className="label">¿La ambulancia la has aparcado en la nave o en la calle?</legend>
        <div className="grid grid-cols-2 gap-3">
          {Object.entries(SITIOS_APARCADA).map(([key, s]) => (
            <button
              key={key} type="button" aria-pressed={valor.aparcada === key}
              onClick={() => onChange({ ...valor, aparcada: key })}
              className={valor.aparcada === key ? 'btn-primary' : 'btn-secondary'}
            >{s.label}</button>
          ))}
        </div>
      </fieldset>

      {sitio && (
        <ul className="border border-neutral-200 rounded-lg divide-y divide-neutral-100 bg-white" aria-label={sitio.label}>
          {casilla(sitio.casilla)}
        </ul>
      )}
    </div>
  );
}

/** Lo guardado en el cierre, para la ficha de la asignación. */
export function ResumenComprobacionesFin({ comprobaciones }) {
  const l = lineasComprobaciones(comprobaciones);
  if (!l) return null;
  return (
    <div className="space-y-1" data-testid="resumen-comprobaciones">
      {l.aparcada && <p className="text-sm text-neutral-700">Aparcada: <span className="font-medium">{l.aparcada.replace(/^En /, 'en ')}</span></p>}
      <ul className="text-sm space-y-0.5">
        {l.casillas.map(c => (
          <li key={c.key} className={c.hecho ? 'text-ok-700' : 'text-warn-700'}>
            {c.hecho ? '✓' : '✗'} {c.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
