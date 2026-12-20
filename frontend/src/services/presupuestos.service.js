import api from './api.js';

/**
 * services/presupuestos.service.js
 * Presupuestos, clientes, numeración y ajustes de la empresa (v69, MAPA_CODIGO.md
 * §2.17). Solo administrador y superadmin: cualquier otro se lleva el 404 del
 * backend (routes/presupuestos.routes.js).
 */

/** El mensaje del backend, o el de por defecto. */
function conMensaje(err, porDefecto) {
  return Object.assign(new Error(err.response?.data?.message || porDefecto), { status: err.response?.status });
}

async function pedir(promesa, porDefecto) {
  try {
    const r = await promesa;
    return r.data;
  } catch (err) {
    throw conMensaje(err, porDefecto);
  }
}

const sinVacios = (params) => Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null));

export const presupuestosService = {
  /** { data, total, page, limit, anios, numeracion }. Filtros: estado, anio, cliente_id, q, page, limit. */
  list(params) {
    return pedir(api.get('/presupuestos', { params: sinVacios(params) }), 'No se pudieron cargar los presupuestos').then(d => d.data);
  },
  /** Un presupuesto con sus líneas y su estado efectivo. */
  get(id) {
    return pedir(api.get(`/presupuestos/${id}`), 'No se pudo cargar el presupuesto').then(d => d.data);
  },
  create(payload) {
    return pedir(api.post('/presupuestos', payload), 'No se pudo crear el presupuesto').then(d => d.data);
  },
  update(id, payload) {
    return pedir(api.put(`/presupuestos/${id}`, payload), 'No se pudo guardar el presupuesto').then(d => d.data);
  },
  /** estado: 'borrador' | 'enviado' | 'aceptado' | 'rechazado' */
  estado(id, estado) {
    return pedir(api.post(`/presupuestos/${id}/estado`, { estado }), 'No se pudo cambiar el estado').then(d => d.data);
  },
  duplicar(id) {
    return pedir(api.post(`/presupuestos/${id}/duplicar`), 'No se pudo duplicar el presupuesto').then(d => d.data);
  },
  remove(id) {
    return pedir(api.delete(`/presupuestos/${id}`), 'No se pudo borrar el presupuesto');
  },

  /** Vincula un trabajo que ya existe y no tiene presupuesto (409 si ya tiene). Devuelve { trabajos }. */
  vincularTrabajo(id, trabajoId) {
    return pedir(api.post(`/presupuestos/${id}/trabajos/${trabajoId}`), 'No se pudo vincular el trabajo').then(d => d.data);
  },
  /** Lo desvincula (el trabajo sigue existiendo). Devuelve { trabajos }. */
  desvincularTrabajo(id, trabajoId) {
    return pedir(api.delete(`/presupuestos/${id}/trabajos/${trabajoId}`), 'No se pudo desvincular el trabajo').then(d => d.data);
  },

  /** Ajustes de la empresa y del pago, con `faltan` (['cif', 'direccion']). */
  ajustes() {
    return pedir(api.get('/presupuestos/ajustes'), 'No se pudieron cargar los ajustes').then(d => d.data);
  },
  /** Solo viajan las claves que se cambian: cada apartado se guarda por separado. */
  guardarAjustes(cuerpo) {
    return pedir(api.put('/presupuestos/ajustes', cuerpo), 'No se pudieron guardar los ajustes').then(d => d.data);
  },
  /** El año en curso y el siguiente: [{ anio, ultimo, max_usado, configurado, siguiente, … }] */
  contadores() {
    return pedir(api.get('/presupuestos/contadores'), 'No se pudo cargar la numeración').then(d => d.data);
  },
  fijarContador(anio, ultimo) {
    return pedir(api.put(`/presupuestos/contadores/${anio}`, { ultimo }), 'No se pudo guardar la numeración').then(d => d.data);
  },

  /** { data, total, page, limit }; con limit=10 sirve para el autocompletado. */
  clientes(params) {
    return pedir(api.get('/presupuestos/clientes', { params: sinVacios(params) }), 'No se pudieron cargar los clientes').then(d => d.data);
  },
  /** La ficha con ese documento, o null si no hay. */
  async clientePorDocumento(documento) {
    try {
      const r = await api.get(`/presupuestos/clientes/documento/${encodeURIComponent(documento)}`);
      return r.data.data;
    } catch (err) {
      if (err.response?.status === 404) return null;
      throw conMensaje(err, 'No se pudo buscar el cliente');
    }
  },
  /** La ficha con sus presupuestos. */
  cliente(id) {
    return pedir(api.get(`/presupuestos/clientes/${id}`), 'No se pudo cargar el cliente').then(d => d.data);
  },
  guardarCliente(id, datos) {
    return pedir(api.put(`/presupuestos/clientes/${id}`, datos), 'No se pudo guardar el cliente').then(d => d.data);
  },
};
