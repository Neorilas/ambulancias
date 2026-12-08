'use strict';

jest.mock('../../../services/chat.service', () => {
  class ChatError extends Error { constructor(s, m) { super(m); this.status = s; } }
  return {
    ChatError,
    listar: jest.fn(), noLeidos: jest.fn(), abrirDeTrabajo: jest.fn(), abrirAdministracion: jest.fn(),
    mensajes: jest.fn(), participantes: jest.fn(), enviar: jest.fn(), marcarLeido: jest.fn(), difundir: jest.fn(),
    preferencias: jest.fn(), guardarPreferencias: jest.fn(),
  };
});
jest.mock('../../../utils/logger.utils', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const chat = require('../../../services/chat.service');
const ctrl = require('../../../controllers/chat.controller');

const USER = { id: 10, roles: ['tecnico'] };
function res() {
  const r = { locals: {} };
  r.status = jest.fn().mockReturnValue(r);
  r.json = jest.fn().mockReturnValue(r);
  r.end = jest.fn().mockReturnValue(r);
  return r;
}
const req = (o = {}) => ({ user: USER, params: {}, query: {}, body: {}, ...o });

describe('chat.controller', () => {
  beforeEach(() => jest.clearAllMocks());

  it('listarConversaciones → { conversaciones }', async () => {
    chat.listar.mockResolvedValue([{ tipo: 'administracion' }]);
    const r = res();
    await ctrl.listarConversaciones(req({ query: { vista: 'trabajos' } }), r);
    expect(chat.listar).toHaveBeenCalledWith(USER, { vista: 'trabajos' });
    expect(r.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, data: { conversaciones: [{ tipo: 'administracion' }] } }));
  });

  it('noLeidos → { total } y no se registra en morgan', async () => {
    chat.noLeidos.mockResolvedValue({ total: 4 });
    const r = res();
    await ctrl.noLeidos(req(), r);
    expect(r.json.mock.calls[0][0].data).toEqual({ total: 4 });
    expect(r.locals.sinRegistroHttp).toBe(true);
  });

  it('abrirTrabajo / abrirAdministracion → { id } o 404', async () => {
    chat.abrirDeTrabajo.mockResolvedValueOnce({ id: 5 }).mockResolvedValueOnce(null);
    let r = res();
    await ctrl.abrirTrabajo(req({ params: { trabajoId: '100' } }), r);
    expect(chat.abrirDeTrabajo).toHaveBeenCalledWith(USER, 100);
    expect(r.json.mock.calls[0][0].data).toEqual({ id: 5 });
    r = res();
    await ctrl.abrirTrabajo(req({ params: { trabajoId: '100' } }), r);
    expect(r.status).toHaveBeenCalledWith(404);

    chat.abrirAdministracion.mockResolvedValueOnce({ id: 6 }).mockResolvedValueOnce(null);
    r = res();
    await ctrl.abrirAdministracion(req({ params: { userId: '11' } }), r);
    expect(chat.abrirAdministracion).toHaveBeenCalledWith(USER, 11);
    expect(r.json.mock.calls[0][0].data).toEqual({ id: 6 });
    r = res();
    await ctrl.abrirAdministracion(req(), r);
    expect(chat.abrirAdministracion).toHaveBeenLastCalledWith(USER, undefined);
    expect(r.status).toHaveBeenCalledWith(404);
  });

  it('participantes → { participantes } o 404 sin acceso', async () => {
    chat.participantes.mockResolvedValueOnce([{ nombre: 'Administración' }]).mockResolvedValueOnce(null);
    let r = res();
    await ctrl.participantes(req({ params: { id: '5' } }), r);
    expect(chat.participantes).toHaveBeenCalledWith(USER, 5);
    expect(r.json.mock.calls[0][0].data).toEqual({ participantes: [{ nombre: 'Administración' }] });
    r = res();
    await ctrl.participantes(req({ params: { id: '5' } }), r);
    expect(r.status).toHaveBeenCalledWith(404);
  });

  describe('mensajes', () => {
    it('sin acceso → 404', async () => {
      chat.mensajes.mockResolvedValue(null);
      const r = res();
      await ctrl.mensajes(req({ params: { id: '5' } }), r);
      expect(r.status).toHaveBeenCalledWith(404);
      expect(r.locals.sinRegistroHttp).toBeUndefined();
    });

    it('con despues y lista vacía no se registra; con novedades o sin despues, sí', async () => {
      chat.mensajes.mockResolvedValue({ mensajes: [], hay_mas: false });
      let r = res();
      await ctrl.mensajes(req({ params: { id: '5' }, query: { despues: '9' } }), r);
      expect(chat.mensajes).toHaveBeenCalledWith(USER, 5, { antes: undefined, despues: 9 });
      expect(r.locals.sinRegistroHttp).toBe(true);

      chat.mensajes.mockResolvedValue({ mensajes: [{ id: 10 }], hay_mas: false });
      r = res();
      await ctrl.mensajes(req({ params: { id: '5' }, query: { despues: '9' } }), r);
      expect(r.locals.sinRegistroHttp).toBeUndefined();

      chat.mensajes.mockResolvedValue({ mensajes: [], hay_mas: false });
      r = res();
      await ctrl.mensajes(req({ params: { id: '5' }, query: { antes: '9' } }), r);
      expect(r.locals.sinRegistroHttp).toBeUndefined();
    });
  });

  describe('enviar', () => {
    it('201 con { mensaje }', async () => {
      chat.enviar.mockResolvedValue({ id: 1 });
      const r = res();
      await ctrl.enviar(req({ params: { id: '5' }, body: { texto: 'hola' } }), r);
      expect(chat.enviar).toHaveBeenCalledWith(USER, 5, 'hola');
      expect(r.status).toHaveBeenCalledWith(201);
      expect(r.json.mock.calls[0][0].data).toEqual({ mensaje: { id: 1 } });
    });

    it('404 sin acceso; 409 solo lectura; 403 impersonando; 422 texto', async () => {
      chat.enviar.mockResolvedValueOnce(null);
      let r = res();
      await ctrl.enviar(req({ params: { id: '5' }, body: { texto: 'x' } }), r);
      expect(r.status).toHaveBeenCalledWith(404);
      for (const codigo of [409, 403, 422]) {
        chat.enviar.mockRejectedValueOnce(new chat.ChatError(codigo, 'no'));
        r = res();
        await ctrl.enviar(req({ params: { id: '5' }, body: { texto: 'x' } }), r);
        expect(r.status).toHaveBeenCalledWith(codigo);
      }
    });

    it('un error inesperado es 500 sin filtrar el mensaje', async () => {
      chat.enviar.mockRejectedValueOnce(new Error('secreto SQL'));
      const r = res();
      await ctrl.enviar(req({ params: { id: '5' }, body: { texto: 'x' } }), r);
      expect(r.status).toHaveBeenCalledWith(500);
      expect(JSON.stringify(r.json.mock.calls[0][0])).not.toContain('secreto');
    });
  });

  it('leido → 204 sin cuerpo (también si se ignora impersonando); 404 sin acceso', async () => {
    chat.marcarLeido.mockResolvedValueOnce({ ignorado: true }).mockResolvedValueOnce(null);
    let r = res();
    await ctrl.leido(req({ params: { id: '5' }, body: { hasta_id: 9 } }), r);
    expect(chat.marcarLeido).toHaveBeenCalledWith(USER, 5, 9);
    expect(r.status).toHaveBeenCalledWith(204);
    expect(r.end).toHaveBeenCalled();
    r = res();
    await ctrl.leido(req({ params: { id: '5' } }), r);
    expect(r.status).toHaveBeenCalledWith(404);
  });

  it('difundir → { destinatarios }; errores con su código', async () => {
    chat.difundir.mockResolvedValueOnce({ destinatarios: 7 }).mockRejectedValueOnce(new chat.ChatError(403, 'no'));
    let r = res();
    await ctrl.difundir(req({ body: { texto: 'hola' } }), r);
    expect(r.json.mock.calls[0][0].data).toEqual({ destinatarios: 7 });
    r = res();
    await ctrl.difundir(req({ body: { texto: 'hola' } }), r);
    expect(r.status).toHaveBeenCalledWith(403);
  });

  it('preferencias: ver y cambiar devuelven lo del servicio; ChatError con su código', async () => {
    chat.preferencias.mockResolvedValue({ disponible: true, avisos_todos: true });
    let r = res();
    await ctrl.verPreferencias(req(), r);
    expect(r.json.mock.calls[0][0].data).toEqual({ disponible: true, avisos_todos: true });

    chat.guardarPreferencias.mockResolvedValueOnce({ disponible: true, avisos_todos: false })
      .mockRejectedValueOnce(new chat.ChatError(403, 'no'));
    r = res();
    await ctrl.cambiarPreferencias(req({ body: { avisos_todos: false } }), r);
    expect(chat.guardarPreferencias).toHaveBeenCalledWith(USER, false);
    expect(r.json.mock.calls[0][0].data).toEqual({ disponible: true, avisos_todos: false });
    r = res();
    await ctrl.cambiarPreferencias(req({ body: { avisos_todos: true } }), r);
    expect(r.status).toHaveBeenCalledWith(403);

    chat.preferencias.mockRejectedValue(new Error('boom'));
    r = res();
    await ctrl.verPreferencias(req(), r);
    expect(r.status).toHaveBeenCalledWith(500);
  });

  it('fallos inesperados en cualquier handler → 500', async () => {
    const boom = new Error('x');
    chat.listar.mockRejectedValue(boom); chat.noLeidos.mockRejectedValue(boom);
    chat.abrirDeTrabajo.mockRejectedValue(boom); chat.abrirAdministracion.mockRejectedValue(boom);
    chat.mensajes.mockRejectedValue(boom); chat.marcarLeido.mockRejectedValue(boom); chat.difundir.mockRejectedValue(boom);
    for (const fn of ['listarConversaciones', 'noLeidos', 'abrirTrabajo', 'abrirAdministracion', 'mensajes', 'leido', 'difundir']) {
      const r = res();
      await ctrl[fn](req({ params: { id: '1', trabajoId: '1' } }), r);
      expect(r.status).toHaveBeenCalledWith(500);
    }
  });
});
