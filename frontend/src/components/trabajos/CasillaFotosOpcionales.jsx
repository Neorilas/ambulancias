import React from 'react';

/**
 * Casilla «Fotos opcionales» (v78), del alta/edición y del encadenado.
 *
 * Props: checked, onChange(bool), nota (línea extra, opcional).
 */
export default function CasillaFotosOpcionales({ checked, onChange, nota }) {
  return (
    <label className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer ${
      checked ? 'border-warn-200 bg-warn-50' : 'border-neutral-200'}`}
      data-testid="marcar-fotos-opcionales">
      <input type="checkbox" className="mt-0.5" checked={checked}
        onChange={e => onChange(e.target.checked)} />
      <span className="text-sm">
        <span className="font-medium text-neutral-900">Fotos opcionales</span>
        <span className="block text-xs text-neutral-500 mt-0.5">
          Quien lleve las ambulancias podrá iniciar y finalizar sin hacer las fotos del vehículo,
          tras confirmarlo. Los km y el resto de pasos siguen siendo obligatorios.
        </span>
        {nota && <span className="block text-xs text-neutral-500 mt-1">{nota}</span>}
      </span>
    </label>
  );
}
