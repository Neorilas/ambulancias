import React from 'react';
import { PRESUPUESTO_ESTADO_LABELS } from '../../utils/constants.js';

/**
 * Estado de un presupuesto como etiqueta de color: el estado por color, sin
 * emoji (diseño v2). `estado` es el EFECTIVO: un enviado con la validez
 * pasada llega como «caducado» (utils/presupuestos.js → estadoEfectivo).
 */
const CLASE = {
  borrador: 'badge-gray',
  enviado: 'badge-blue',
  aceptado: 'badge-green',
  rechazado: 'badge-red',
  caducado: 'badge-yellow',
};

export default function PresupuestoEstado({ estado }) {
  return <span className={CLASE[estado] || 'badge-gray'}>{PRESUPUESTO_ESTADO_LABELS[estado] || estado}</span>;
}
