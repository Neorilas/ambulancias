import api from './api.js';

/**
 * services/avisosMedicacion.service.js
 * Los números del menú y de las pestañas de Almacén para la medicación
 * (MAPA_CODIGO.md §2.13): caducados, por caducar, sin fecha y pendientes de
 * reponer. Solo administración; para el resto el backend da 404.
 *
 * Va aparte de almacen.service.js A PROPÓSITO: lo importa el Sidebar, que está
 * en el bundle común, y el resto de la medicación vive en el chunk lazy de
 * Almacén. No puede importar nada de almacen.service.js ni de utils/medicacion.js.
 */

/** Evento de ventana tras cada escritura de medicación: el menú vuelve a preguntar. */
export const EVENTO_MEDICACION = 'medicacion:avisos';

export function avisarMedicacion() {
  window.dispatchEvent(new CustomEvent(EVENTO_MEDICACION));
}

export const avisosMedicacionService = {
  /** { caducados, por_caducar, sin_fecha, pendientes_reponer, dias_aviso } */
  avisos() {
    return api.get('/almacen/medicacion/avisos').then(r => r.data.data);
  },
};
