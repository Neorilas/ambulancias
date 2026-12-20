import React from 'react';
import { lineaVacia, fmtEuros } from '../../utils/presupuestos.js';
import { PRESUPUESTO_MAX_LINEAS } from '../../utils/constants.js';

/**
 * Los conceptos del presupuesto: una tarjeta por línea con concepto, detalle,
 * unidades, horas e importe. EL IMPORTE NUNCA SE CALCULA: lo escribe quien
 * hace el presupuesto (unidades y horas son solo información). Los importes
 * aceptan «1.000,50», «1000,5» y «1000.50» (`leerImporte`); en rojo si no se
 * entiende.
 *
 * `errores`: lista paralela a las líneas ({ concepto, importe, unidades, horas }).
 */
export default function PresupuestoLineas({ lineas, onChange, errores = [], totales }) {
  const cambiar = (i, patch) => onChange(lineas.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const mover = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= lineas.length) return;
    const copia = [...lineas];
    [copia[i], copia[j]] = [copia[j], copia[i]];
    onChange(copia);
  };
  const quitar = (i) => onChange(lineas.length > 1 ? lineas.filter((_, j) => j !== i) : [lineaVacia()]);

  return (
    <div className="space-y-3">
      {lineas.map((l, i) => {
        const e = errores[i] || {};
        return (
          <div key={i} className="card space-y-3" data-testid={`linea-${i}`}>
            <div className="flex items-start gap-2">
              <span className="font-mono text-xs text-neutral-500 pt-2.5 w-5">{i + 1}</span>
              <div className="flex-1 min-w-0">
                <label className="label" htmlFor={`concepto-${i}`}>Concepto</label>
                <input id={`concepto-${i}`} className={`input ${e.concepto ? 'input-error' : ''}`} maxLength={200}
                  value={l.concepto} onChange={ev => cambiar(i, { concepto: ev.target.value })} />
                {e.concepto && <p className="text-xs text-bad-600 mt-1">{e.concepto}</p>}
              </div>
            </div>
            <div>
              <label className="label" htmlFor={`detalle-${i}`}>Detalle (opcional)</label>
              <textarea id={`detalle-${i}`} className="input" rows={2} maxLength={2000}
                value={l.detalle} onChange={ev => cambiar(i, { detalle: ev.target.value })} />
            </div>
            <div className="grid grid-cols-3 gap-3">
              {[['unidades', 'Uds.'], ['horas', 'Horas'], ['importe', 'Importe (€)']].map(([campo, etiqueta]) => (
                <div key={campo}>
                  <label className="label" htmlFor={`${campo}-${i}`}>{etiqueta}</label>
                  <input id={`${campo}-${i}`} inputMode="decimal" className={`input font-mono text-right ${e[campo] ? 'input-error' : ''}`}
                    value={l[campo]} onChange={ev => cambiar(i, { [campo]: ev.target.value })} />
                  {e[campo] && <p className="text-xs text-bad-600 mt-1">{e[campo]}</p>}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 justify-end text-sm">
              <button type="button" className="btn-secondary py-1 px-2" onClick={() => mover(i, -1)} disabled={i === 0} aria-label={`Subir el concepto ${i + 1}`}>Subir</button>
              <button type="button" className="btn-secondary py-1 px-2" onClick={() => mover(i, 1)} disabled={i === lineas.length - 1} aria-label={`Bajar el concepto ${i + 1}`}>Bajar</button>
              <button type="button" className="btn-secondary py-1 px-2 text-bad-600" onClick={() => quitar(i)} aria-label={`Quitar el concepto ${i + 1}`}>Quitar</button>
            </div>
          </div>
        );
      })}

      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <button type="button" className="btn-secondary self-start" onClick={() => onChange([...lineas, lineaVacia()])}
          disabled={lineas.length >= PRESUPUESTO_MAX_LINEAS}>
          + Añadir concepto
        </button>
        <dl className="text-sm grid grid-cols-[auto_auto] gap-x-6 gap-y-1 sm:min-w-[14rem]" aria-label="Totales">
          <dt className="text-neutral-500">Base imponible</dt>
          <dd className="font-mono text-right">{fmtEuros(totales.base)}</dd>
          <dt className="text-neutral-500">{totales.ivaEtiqueta}</dt>
          <dd className="font-mono text-right">{totales.iva}</dd>
          <dt className="font-semibold">Total</dt>
          <dd className="font-mono text-right font-semibold">{fmtEuros(totales.total)}</dd>
        </dl>
      </div>
    </div>
  );
}
