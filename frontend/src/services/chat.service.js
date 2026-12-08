import api from './api.js';

/**
 * services/chat.service.js
 * Chat de los trabajos y con Administración (§2.12). Todo el contrato con la
 * API vive aquí: si el backend cambia la forma de las respuestas, se toca
 * este fichero y no las pantallas.
 */

/** Evento de ventana con el nuevo total de no leídos: el menú lo escucha para no esperar al sondeo. */
export const EVENTO_CHAT = 'chat:no-leidos';

function avisarMenu(total) {
  if (typeof total === 'number') {
    window.dispatchEvent(new CustomEvent(EVENTO_CHAT, { detail: { total } }));
  }
}

// Tras leer o escribir, el total del menú cambia: se pide y se avisa. Si falla,
// el menú se pondrá al día en su siguiente consulta.
function refrescarMenu() {
  return api.get('/chat/no-leidos')
    .then(r => avisarMenu(r.data.data.total))
    .catch(() => {});
}

export const chatService = {
  /**
   * Conversaciones visibles. `vista` solo cuenta para Administración:
   * 'administracion' (individuales) | 'trabajos' | 'archivados'.
   */
  listar(vista) {
    return api.get('/chat/conversaciones', { params: vista ? { vista } : {} })
      .then(r => r.data.data.conversaciones);
  },

  /** Total de mensajes sin leer (contador del menú). */
  noLeidos() {
    return api.get('/chat/no-leidos').then(r => r.data.data.total);
  },

  /** Abre (o crea) el chat de un trabajo → id de la conversación. */
  abrirTrabajo(trabajoId) {
    return api.post(`/chat/trabajos/${trabajoId}/conversacion`).then(r => r.data.data.id);
  },

  /** Chat con Administración: el propio, o (Administración) el de un empleado. */
  abrirAdministracion(userId) {
    const url = userId ? `/chat/administracion/${userId}/conversacion` : '/chat/administracion/conversacion';
    return api.post(url).then(r => r.data.data.id);
  },

  /**
   * `{ mensajes, hay_mas, conversacion? }`. `antes`: página anterior a ese id;
   * `despues`: solo los posteriores (sondeo). `conversacion` solo viene sin `despues`.
   */
  mensajes(id, { antes, despues } = {}) {
    const params = {};
    if (antes) params.antes = antes;
    if (despues) params.despues = despues;
    return api.get(`/chat/conversaciones/${id}/mensajes`, { params }).then(r => r.data.data);
  },

  /**
   * Quiénes están en la conversación: `[{ id, nombre, detalle, administracion, tu }]`.
   * El backend ya recorta lo que no se ve (el empleado nunca recibe nombres de admins).
   */
  participantes(id) {
    return api.get(`/chat/conversaciones/${id}/participantes`).then(r => r.data.data.participantes);
  },

  async enviar(id, texto) {
    const data = (await api.post(`/chat/conversaciones/${id}/mensajes`, { texto })).data.data;
    refrescarMenu();
    return data.mensaje;
  },

  async leido(id, hastaId) {
    await api.post(`/chat/conversaciones/${id}/leido`, { hasta_id: hastaId });
    refrescarMenu();
  },

  /** Preferencia «avisos de todos los chats» (Administración): `{ disponible, avisos_todos }`. */
  preferencias() {
    return api.get('/chat/preferencias').then(r => r.data.data);
  },

  guardarPreferencias(avisosTodos) {
    return api.put('/chat/preferencias', { avisos_todos: !!avisosTodos }).then(r => r.data.data);
  },

  /** Mensaje a todos los empleados → número de destinatarios. */
  difundir(texto) {
    return api.post('/chat/difusiones', { texto }).then(r => r.data.data.destinatarios);
  },
};
