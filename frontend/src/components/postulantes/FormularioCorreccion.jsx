/**
 * components/postulantes/FormularioCorreccion.jsx
 * «Este dato está mal»: el formulario corto de la ficha (MAPA_CODIGO.md
 * §2.16). Campo ya elegido, valor correcto opcional y motivo obligatorio. Lo
 * que se apunta es el registro con el que se ajustan las reglas de extracción
 * de `postulantes.utils.js`; la app no aprende sola.
 */

import React, { useState } from 'react';
import { CAMPO_CORRECCION_LABELS } from '../../utils/postulantes.js';

export default function FormularioCorreccion({ campo, valorActual, guardando, onGuardar, onCancelar }) {
  const [correcto, setCorrecto] = useState('');
  const [motivo, setMotivo] = useState('');
  const etiqueta = CAMPO_CORRECCION_LABELS[campo];

  const enviar = (e) => {
    e.preventDefault();
    onGuardar({ campo, ...(correcto.trim() && campo !== 'otro' ? { valor_correcto: correcto.trim() } : {}), motivo: motivo.trim() });
  };

  return (
    <form className="card p-3 space-y-2" onSubmit={enviar} aria-label={`Dato mal sacado: ${etiqueta}`}>
      <h4 className="font-medium text-neutral-900">
        {campo === 'otro' ? 'Otro error en los datos' : `${etiqueta} mal sacado`}
      </h4>
      {campo !== 'otro' && (
        <p className="text-neutral-600">La app sacó: <span className="font-mono break-all">{valorActual || '(vacío)'}</span></p>
      )}
      {campo !== 'otro' && (
        <label className="block">
          <span className="text-neutral-600">Valor correcto (opcional; si lo pones, se corrige en la ficha)</span>
          <input className="input" maxLength={255} value={correcto} onChange={e => setCorrecto(e.target.value)} />
        </label>
      )}
      <label className="block">
        <span className="text-neutral-600">Por qué está mal (obligatorio)</span>
        <textarea className="input min-h-[4rem]" maxLength={1000} required value={motivo} onChange={e => setMotivo(e.target.value)} />
      </label>
      <div className="flex gap-2">
        <button type="submit" className="btn-primary py-1.5" disabled={guardando || !motivo.trim()}>Apuntar</button>
        <button type="button" className="btn-secondary py-1.5" onClick={onCancelar}>Cancelar</button>
      </div>
    </form>
  );
}
