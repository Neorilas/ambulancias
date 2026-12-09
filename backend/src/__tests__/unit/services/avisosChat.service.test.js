'use strict';

jest.mock('../../../config/database', () => ({ query: jest.fn() }));
jest.mock('../../../services/push.service', () => ({ notificarUsuarios: jest.fn() }));
jest.mock('../../../services/miembrosTrabajo.service', () => ({ idsMiembrosTrabajo: jest.fn() }));
jest.mock('../../../utils/logger.utils', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const { query } = require('../../../config/database');
const push = require('../../../services/push.service');
const { idsMiembrosTrabajo } = require('../../../services/miembrosTrabajo.service');
const avisos = require('../../../services/avisosChat.service');

const CONV_TRABAJO = { id: 5, tipo: 'trabajo', trabajo_id: 100, empleado_id: null };
const CONV_ADM = { id: 6, tipo: 'administracion', trabajo_id: null, empleado_id: 10 };

/**
 * BD de push_at por usuario: simula el UPDATE que reclama (push_at NULL o
 * anterior al límite), un UPDATE por usuario con su affectedRows.
 */
function bdLecturas(estado = {}, { todos = [] } = {}) {
  query.mockReset();
  query.mockImplementation(async (sql, params) => {
    // Admins con «avisos de todos los chats» (v63)
    if (/avisos_chat_todos = 1/.test(sql)) return [todos.map(id => ({ id }))];
    // idsConPermiso(chat_administracion): usuarios activos con el permiso (EXISTS sobre user_roles)
    if (/FROM users u\s+WHERE u\.activo = 1 AND u\.deleted_at IS NULL AND EXISTS/.test(sql)) return [[{ id: 1 }, { id: 2 }]];
    if (/^\s*INSERT IGNORE INTO chat_lecturas/.test(sql)) {
      for (let i = 0; i < params.length; i += 3) if (!(params[i + 1] in estado)) estado[params[i + 1]] = null;
      return [{}];
    }
    if (/^\s*UPDATE chat_lecturas SET push_at/.test(sql)) {
      // Un UPDATE por usuario: [t, conv, uid, limite]; affectedRows dice si reclama
      const [t, , uid, limite] = params;
      if (estado[uid] == null || estado[uid] < limite) { estado[uid] = t; return [{ affectedRows: 1 }]; }
      return [{ affectedRows: 0 }];
    }
    return [[]];
  });
  return estado;
}

describe('avisosChat.service', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-06T10:00:00Z'));
    push.notificarUsuarios.mockReset();
    push.notificarUsuarios.mockResolvedValue({ enviados: 1 });
    idsMiembrosTrabajo.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  const enviar = (extra = {}) => avisos.avisarMensaje({
    conv: CONV_TRABAJO, trabajo: { nombre: 'Rock FM' }, mensaje: { id: 40, texto: 'quedamos a las 7' },
    autorId: 3, autorNombre: 'Ana Ruiz', comoAdministracion: false, ...extra,
  });

  it('trabajo: a los miembros menos el autor, con título, cuerpo, url y tag por conversación', async () => {
    idsMiembrosTrabajo.mockResolvedValue([3, 4, 5]);
    bdLecturas();
    await enviar();
    expect(idsMiembrosTrabajo).toHaveBeenCalledWith(100);
    const [ids, aviso] = push.notificarUsuarios.mock.calls[0];
    expect(ids.sort()).toEqual([4, 5]);
    expect(aviso).toEqual({ titulo: 'Rock FM', cuerpo: 'Ana Ruiz: quedamos a las 7', url: '/chat?c=5', tag: 'chat-5-40' });
  });

  it('tag único por mensaje: el iPhone no sustituye en silencio el aviso anterior de la conversación', async () => {
    idsMiembrosTrabajo.mockResolvedValue([4]);
    bdLecturas();
    await enviar();
    jest.setSystemTime(new Date('2026-12-06T10:06:00Z'));
    await enviar({ mensaje: { id: 55, texto: 'ya llego' } });
    expect(push.notificarUsuarios.mock.calls.map(c => c[1].tag)).toEqual(['chat-5-40', 'chat-5-55']);
  });

  it('el cuerpo se recorta a 120 caracteres', async () => {
    idsMiembrosTrabajo.mockResolvedValue([4]);
    bdLecturas();
    await enviar({ mensaje: { texto: 'x'.repeat(500) } });
    expect(push.notificarUsuarios.mock.calls[0][1].cuerpo).toHaveLength(120);
  });

  it('nunca avisa al autor, aunque sea el único miembro', async () => {
    idsMiembrosTrabajo.mockResolvedValue([3]);
    bdLecturas();
    const r = await enviar();
    expect(push.notificarUsuarios).not.toHaveBeenCalled();
    expect(r.omitido).toBe('agrupado');
  });

  it('Administración → empleado: solo al empleado, título «Administración»', async () => {
    bdLecturas();
    await avisos.avisarMensaje({ conv: CONV_ADM, mensaje: { id: 41, texto: 'ok' }, autorId: 1, autorNombre: 'Marta Sanz', comoAdministracion: true });
    const [ids, aviso] = push.notificarUsuarios.mock.calls[0];
    expect(ids).toEqual([10]);
    expect(aviso).toMatchObject({ titulo: 'Administración', cuerpo: 'ok', tag: 'chat-6-41', url: '/chat?c=6' });
  });

  it('empleado → Administración: a los usuarios con el permiso chat_administracion menos el autor, con el nombre del empleado', async () => {
    bdLecturas();
    await avisos.avisarMensaje({ conv: CONV_ADM, mensaje: { texto: 'ayuda' }, autorId: 2, autorNombre: 'Ana Ruiz', comoAdministracion: false });
    const [ids, aviso] = push.notificarUsuarios.mock.calls[0];
    expect(ids).toEqual([1]);
    expect(aviso.titulo).toBe('Ana Ruiz');
    const permisoSql = query.mock.calls.find(c => /FROM users u\s+WHERE u\.activo = 1/.test(c[0]));
    expect(permisoSql[0]).toContain("p_p.nombre = 'chat_administracion'");
    expect(permisoSql[0]).toContain("r_p.nombre = 'superadmin'");
  });

  describe('avisos de todos los chats (v63)', () => {
    it('trabajo: el admin con el flag que no es miembro recibe el mismo aviso', async () => {
      idsMiembrosTrabajo.mockResolvedValue([3, 4]);
      bdLecturas({}, { todos: [1] });
      await enviar();
      const ids = push.notificarUsuarios.mock.calls.flatMap(c => c[0]).sort();
      expect(ids).toEqual([1, 4]);
      const aviso = push.notificarUsuarios.mock.calls.find(c => c[0].includes(1))[1];
      expect(aviso).toEqual({ titulo: 'Rock FM', cuerpo: 'Ana Ruiz: quedamos a las 7', url: '/chat?c=5', tag: 'chat-5-40' });
    });

    it('trabajo: sin el permiso chat_administracion el flag no cuenta', async () => {
      idsMiembrosTrabajo.mockResolvedValue([4]);
      bdLecturas({}, { todos: [99] });
      await enviar();
      expect(push.notificarUsuarios.mock.calls.flatMap(c => c[0])).toEqual([4]);
    });

    it('trabajo: un admin con el flag que además es miembro recibe un solo aviso', async () => {
      idsMiembrosTrabajo.mockResolvedValue([1, 4]);
      bdLecturas({}, { todos: [1] });
      await enviar();
      expect(push.notificarUsuarios).toHaveBeenCalledTimes(1);
      expect(push.notificarUsuarios.mock.calls[0][0].sort()).toEqual([1, 4]);
    });

    it('el autor con el flag no se avisa a sí mismo', async () => {
      idsMiembrosTrabajo.mockResolvedValue([4]);
      bdLecturas({}, { todos: [1] });
      await enviar({ autorId: 1 });
      expect(push.notificarUsuarios.mock.calls.flatMap(c => c[0])).toEqual([4]);
    });

    it('respuesta de Administración: los otros admins con el flag reciben el aviso con el nombre de quien contesta', async () => {
      bdLecturas({}, { todos: [1, 2] });
      const r = await avisos.avisarMensaje({ conv: CONV_ADM, mensaje: { id: 41, texto: 'ok' }, autorId: 1, autorNombre: 'Marta Sanz', comoAdministracion: true });
      expect(push.notificarUsuarios).toHaveBeenCalledTimes(2);
      expect(push.notificarUsuarios.mock.calls[0]).toEqual([[10], expect.objectContaining({ titulo: 'Administración', cuerpo: 'ok' })]);
      expect(push.notificarUsuarios.mock.calls[1]).toEqual([[2], { titulo: 'Chat con Administración', cuerpo: 'Marta Sanz: ok', url: '/chat?c=6', tag: 'chat-6-41' }]);
      expect(r.enviados).toBe(2);
    });

    it('sin nadie con el flag no se pregunta por los permisos', async () => {
      idsMiembrosTrabajo.mockResolvedValue([4]);
      bdLecturas();
      await enviar();
      expect(query.mock.calls.some(c => /EXISTS/.test(c[0]))).toBe(false);
    });
  });

  it('agrupa: un segundo mensaje a los 2 min no suena, a los 6 sí, y leer reabre el aviso', async () => {
    idsMiembrosTrabajo.mockResolvedValue([4]);
    const estado = bdLecturas();
    await enviar();
    expect(push.notificarUsuarios).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-12-06T10:02:00Z'));
    await enviar();
    expect(push.notificarUsuarios).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-12-06T10:06:00Z'));
    await enviar();
    expect(push.notificarUsuarios).toHaveBeenCalledTimes(2);

    // leer = marcarLeido pone push_at a NULL: el siguiente avisa aunque no hayan pasado 5 min
    estado[4] = null;
    jest.setSystemTime(new Date('2026-12-06T10:07:00Z'));
    await enviar();
    expect(push.notificarUsuarios).toHaveBeenCalledTimes(3);
  });

  it('la condición de agrupar va en el UPDATE que reclama (no en un SELECT previo)', async () => {
    idsMiembrosTrabajo.mockResolvedValue([4]);
    bdLecturas();
    await enviar();
    const upd = query.mock.calls.find(c => /UPDATE chat_lecturas SET push_at/.test(c[0]));
    expect(upd[0]).toMatch(/push_at IS NULL OR push_at < \?/);
    expect(upd[1][0]).toEqual(new Date('2026-12-06T10:00:00Z'));
    expect(upd[1][upd[1].length - 1]).toEqual(new Date('2026-12-06T09:55:00Z'));
  });

  it('nunca lanza: si la BD o el push fallan devuelve un resumen', async () => {
    idsMiembrosTrabajo.mockRejectedValue(new Error('caída'));
    expect(await enviar()).toEqual({ enviados: 0, omitido: 'error' });
    expect(await avisos.avisarDifusion({ difusionId: 1, userIds: [1], texto: 'x' }).catch(() => 'lanzó')).not.toBe('lanzó');
  });

  it('difusión: un push a todos con su tag y sin agrupar; sin destinatarios, nada', async () => {
    await avisos.avisarDifusion({ difusionId: 9, userIds: [10, 11], texto: 'Mañana reunión' });
    expect(push.notificarUsuarios).toHaveBeenCalledWith([10, 11], {
      titulo: 'Administración', cuerpo: 'Mañana reunión', url: '/chat', tag: 'chat-dif-9',
    });
    push.notificarUsuarios.mockClear();
    expect(await avisos.avisarDifusion({ difusionId: 9, userIds: [], texto: 'x' })).toMatchObject({ omitido: 'sin-destinatarios' });
    expect(push.notificarUsuarios).not.toHaveBeenCalled();
    push.notificarUsuarios.mockRejectedValue(new Error('x'));
    expect(await avisos.avisarDifusion({ difusionId: 9, userIds: [1], texto: 'x' })).toMatchObject({ omitido: 'error' });
  });
});
