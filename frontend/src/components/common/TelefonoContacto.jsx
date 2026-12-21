import React from 'react';
import { enlaceTelefono } from '../../utils/telefono.js';

/**
 * Teléfono de contacto del trabajo (v75): el de quien gestiona el evento o el
 * del paciente del traslado. Lo ve toda la gente del trabajo; en el móvil el
 * botón abre la llamada. Sin teléfono (o con uno viejo que no valga), nada.
 */
export default function TelefonoContacto({ telefono, className = '' }) {
  const href = enlaceTelefono(telefono);
  if (!href) return null;
  return (
    <a href={href} className={`btn-secondary btn-sm inline-flex ${className}`}
      data-testid="telefono-contacto">
      Llamar · <span className="font-mono ml-1">{telefono.trim()}</span>
    </a>
  );
}
