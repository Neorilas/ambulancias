'use strict';

jest.mock('../../../config/database', () => ({ query: jest.fn(), transaction: jest.fn() }));
jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn() }));
jest.mock('../../../services/avisosChat.service', () => ({
  avisarMensaje: jest.fn().mockResolvedValue({}),
  avisarDifusion: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../../utils/logger.utils', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const avisos = require('../../../services/avisosChat.service');
const chat = require('../../../services/chat.service');
const { permisosDe } = require('../../helpers/permisosPorRol');

const TECNICO = { id: 10, username: 'ana', nombre: 'Ana', apellidos: 'Ruiz', roles: ['tecnico'] };
const SINROL  = { id: 11, username: 'luis', nombre: 'Luis', apellidos: 'Gil', roles: [] };
const ADMIN   = { id: 1, username: 'admin', nombre: 'Marta', apellidos: 'Sanz', roles: ['administrador'], permissions: permisosDe(['administrador']) };
const GESTOR  = { id: 2, username: 'gestor', nombre: 'Gema', apellidos: 'Paz', roles: ['gestor'], permissions: permisosDe(['gestor']) };

const convTrabajo = { id: 5, tipo: 'trabajo', trabajo_id: 100, empleado_id: null, ultimo_mensaje_id: 9, archivada_at: null };
const convAdm = { id: 6, tipo: 'administracion', trabajo_id: null, empleado_id: 10, ultimo_mensaje_id: 4, archivada_at: null };

/** BD simulada por tipo de consulta. `cfg` fija lo que devuelve cada una. */
function bd(cfg = {}) {
  query.mockReset();
  query.mockImplementation(async (sql, params = []) => {
    if (cfg.extra) { const r = cfg.extra(sql, params); if (r) return r; }
    if (/FROM chat_conversaciones WHERE id = \?/.test(sql)) return [[cfg.conv].filter(Boolean)];
    if (/FROM trabajos t WHERE t\.id = \?/.test(sql) && /es_miembro/.test(sql)) return [[cfg.trabajo].filter(Boolean)];
    if (/FROM users WHERE id = \?/.test(sql) && /activo/.test(sql)) return [[cfg.empleado].filter(Boolean)];
    if (/^\s*INSERT INTO chat_mensajes/.test(sql)) return [{ insertId: 77 }];
    if (/FROM chat_mensajes m LEFT JOIN users u/.test(sql)) return [cfg.filas || []];
    return [[]];
  });
}

const trabajo = (o = {}) => ({ id: 100, nombre: 'Rock FM', estado: 'activo', deleted_at: null, es_miembro: 1, ...o });
const sqls = () => query.mock.calls.map(c => c[0]);

describe('chat.service', () => {
  beforeEach(() => { jest.clearAllMocks(); transaction.mockReset(); });

  describe('preferencias: avisos de todos los chats (v63)', () => {
    it('a quien no es Administración no le existe', async () => {
      bd();
      expect(await chat.preferencias(TECNICO)).toEqual({ disponible: false, avisos_todos: false });
      expect(query).not.toHaveBeenCalled();
    });

    it('Administración lee su valor de users.avisos_chat_todos', async () => {
      bd({ extra: (sql) => (/SELECT avisos_chat_todos FROM users/.test(sql) ? [[{ avisos_chat_todos: 1 }]] : null) });
      expect(await chat.preferencias(GESTOR)).toEqual({ disponible: true, avisos_todos: true });
    });

    it('guardar actualiza solo la fila del propio usuario', async () => {
      bd();
      expect(await chat.guardarPreferencias(ADMIN, false)).toEqual({ disponible: true, avisos_todos: false });
      expect(query).toHaveBeenCalledWith('UPDATE users SET avisos_chat_todos = ? WHERE id = ?', [0, 1]);
    });

    it('guardar: 403 impersonando o sin ser Administración, sin tocar la BD', async () => {
      bd();
      await expect(chat.guardarPreferencias({ ...ADMIN, impersonadoPor: 99 }, true)).rejects.toMatchObject({ status: 403 });
      await expect(chat.guardarPreferencias(TECNICO, true)).rejects.toMatchObject({ status: 403 });
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe('limpiarTexto', () => {
    it('recorta, quita control menos \\n y valida 1..2000', () => {
      expect(chat.limpiarTexto('  hola\u0007 \r\nmundo \u0000 ')).toBe('hola \nmundo');
      expect(() => chat.limpiarTexto('   ')).toThrow(/vacío/);
      expect(() => chat.limpiarTexto(5)).toThrow(/vacío/);
      expect(() => chat.limpiarTexto('a'.repeat(2001))).toThrow(/2000/);
      expect(chat.limpiarTexto('😀'.repeat(10))).toBe('😀'.repeat(10));
    });
  });

  describe('autorVisible: el empleado nunca ve el nombre del admin', () => {
    const r = { autor_id: 1, nombre: 'Marta', apellidos: 'Sanz', como_administracion: 1 };
    it('en administracion', () => {
      expect(chat.autorVisible(TECNICO, 'administracion', r)).toBe('Administración');
      expect(chat.autorVisible(ADMIN, 'administracion', r)).toBe('Administración · Marta Sanz');
      expect(chat.autorVisible(TECNICO, 'administracion', { ...r, como_administracion: 0, autor_id: 10, nombre: 'Ana', apellidos: 'Ruiz' })).toBe('Ana Ruiz');
      expect(chat.autorVisible(ADMIN, 'administracion', { autor_id: null, como_administracion: 0 })).toBe('Usuario eliminado');
    });
    it('en trabajo, nombre y (Administración)', () => {
      expect(chat.autorVisible(TECNICO, 'trabajo', r)).toBe('Marta Sanz (Administración)');
      expect(chat.autorVisible(TECNICO, 'trabajo', { ...r, como_administracion: 0 })).toBe('Marta Sanz');
      expect(chat.autorVisible(TECNICO, 'trabajo', { autor_id: null, como_administracion: 0 })).toBe('Usuario eliminado');
      expect(chat.autorVisible(TECNICO, 'trabajo', { autor_id: null, como_administracion: 1 })).toBe('Administración');
    });
  });

  describe('accesoConversacion', () => {
    it('no existe → null', async () => {
      bd();
      expect(await chat.accesoConversacion(TECNICO, 5)).toBeNull();
    });

    it('trabajo: miembro con el trabajo abierto → ve y escribe', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo() });
      const a = await chat.accesoConversacion(TECNICO, 5);
      expect(a).toMatchObject({ puedeEscribir: true, cerrado: false, comoAdministracion: false });
    });

    it('trabajo: el técnico de una asignación cancelada/terminada (no miembro) → null', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo({ es_miembro: 0 }) });
      expect(await chat.accesoConversacion(TECNICO, 5)).toBeNull();
    });

    it('trabajo previsto: no tiene chat ni para Administración', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo({ estado: 'previsto' }) });
      expect(await chat.accesoConversacion(ADMIN, 5)).toBeNull();
    });

    it('trabajo finalizado: el personal no lo ve; Administración, en solo lectura', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo({ estado: 'finalizado' }) });
      expect(await chat.accesoConversacion(TECNICO, 5)).toBeNull();
      const a = await chat.accesoConversacion(ADMIN, 5);
      expect(a).toMatchObject({ puedeEscribir: false, cerrado: true });
      expect(a.motivoSoloLectura).toMatch(/cerrado/);
    });

    it('trabajo borrado cuenta como cerrado', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo({ deleted_at: new Date() }) });
      expect((await chat.accesoConversacion(GESTOR, 5)).cerrado).toBe(true);
    });

    it('Administración no miembro escribe como Administración; miembro, como persona', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo({ es_miembro: 0 }) });
      expect((await chat.accesoConversacion(ADMIN, 5)).comoAdministracion).toBe(true);
      bd({ conv: convTrabajo, trabajo: trabajo({ es_miembro: 1 }) });
      expect((await chat.accesoConversacion(ADMIN, 5)).comoAdministracion).toBe(false);
    });

    it('administracion de un admin: él escribe como empleado; otro admin, como Administración', async () => {
      const marta = { id: 1, nombre: 'Marta', apellidos: 'Sanz', activo: 1, deleted_at: null };
      bd({ conv: { ...convAdm, empleado_id: 1 }, empleado: marta });
      expect(await chat.accesoConversacion(ADMIN, 6)).toMatchObject({ puedeEscribir: true, comoAdministracion: false });
      expect(await chat.accesoConversacion(GESTOR, 6)).toMatchObject({ puedeEscribir: true, comoAdministracion: true });
      expect(await chat.accesoConversacion(TECNICO, 6)).toBeNull();
    });

    it('administracion: solo su dueño y Administración; baja = solo lectura', async () => {
      const activo = { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 1, deleted_at: null };
      bd({ conv: convAdm, empleado: activo });
      expect(await chat.accesoConversacion(SINROL, 6)).toBeNull();
      expect(await chat.accesoConversacion(TECNICO, 6)).toMatchObject({ puedeEscribir: true, comoAdministracion: false });
      expect(await chat.accesoConversacion(ADMIN, 6)).toMatchObject({ puedeEscribir: true, comoAdministracion: true });
      bd({ conv: convAdm, empleado: { ...activo, activo: 0 } });
      const baja = await chat.accesoConversacion(ADMIN, 6);
      expect(baja.puedeEscribir).toBe(false);
      expect(baja.motivoSoloLectura).toMatch(/baja/);
    });
  });

  describe('abrirDeTrabajo', () => {
    const conRespuestas = (t, existente) => bd({
      extra: (sql) => {
        if (/FROM trabajos t WHERE t\.id = \?/.test(sql)) return [[t].filter(Boolean)];
        if (/SELECT id FROM chat_conversaciones WHERE trabajo_id/.test(sql)) {
          return existente === 'tras-insert'
            ? [[query.mock.calls.some(c => /INSERT IGNORE INTO chat_conversaciones/.test(c[0])) ? { id: 9 } : undefined].filter(Boolean)]
            : [[existente].filter(Boolean)];
        }
        return null;
      },
    });

    it('no existe, previsto o no miembro → null', async () => {
      conRespuestas(null);
      expect(await chat.abrirDeTrabajo(TECNICO, 100)).toBeNull();
      conRespuestas(trabajo({ estado: 'previsto' }));
      expect(await chat.abrirDeTrabajo(ADMIN, 100)).toBeNull();
      conRespuestas(trabajo({ es_miembro: 0 }));
      expect(await chat.abrirDeTrabajo(TECNICO, 100)).toBeNull();
      conRespuestas(trabajo({ estado: 'finalizado' }), { id: 5 });
      expect(await chat.abrirDeTrabajo(TECNICO, 100)).toBeNull();
    });

    it('crea al vuelo con INSERT IGNORE y devuelve el id', async () => {
      conRespuestas(trabajo(), 'tras-insert');
      expect(await chat.abrirDeTrabajo(TECNICO, 100)).toEqual({ id: 9 });
      const ins = query.mock.calls.find(c => /INSERT IGNORE INTO chat_conversaciones/.test(c[0]));
      expect(ins[1][1]).toBeInstanceOf(Date);
    });

    it('si ya existe, no inserta; un cerrado sin conversación no genera filas', async () => {
      conRespuestas(trabajo(), { id: 5 });
      expect(await chat.abrirDeTrabajo(TECNICO, 100)).toEqual({ id: 5 });
      expect(sqls().some(s => /INSERT/.test(s))).toBe(false);
      conRespuestas(trabajo({ estado: 'finalizado' }), undefined);
      expect(await chat.abrirDeTrabajo(ADMIN, 100)).toBeNull();
      expect(sqls().some(s => /INSERT/.test(s))).toBe(false);
    });
  });

  describe('abrirAdministracion', () => {
    const conRespuestas = ({ usuario, esAdmin, id = 20 } = {}) => bd({
      extra: (sql) => {
        if (/FROM users WHERE id = \? AND deleted_at IS NULL/.test(sql)) return [[usuario].filter(Boolean)];
        if (/FROM users u WHERE u\.id = \? AND EXISTS \(SELECT 1 FROM user_roles ur_p/.test(sql)) return [[esAdmin ? { 1: 1 } : undefined].filter(Boolean)];
        if (/SELECT id FROM chat_conversaciones WHERE empleado_id/.test(sql)) return [[{ id }]];
        return null;
      },
    });

    it('el empleado abre la suya y no la de otro', async () => {
      conRespuestas();
      expect(await chat.abrirAdministracion(TECNICO)).toEqual({ id: 20 });
      expect(await chat.abrirAdministracion(TECNICO, 10)).toEqual({ id: 20 });
      expect(await chat.abrirAdministracion(TECNICO, 99)).toBeNull();
    });

    it('Administración abre el de un empleado y también el de otro admin; no uno que no existe', async () => {
      conRespuestas({ usuario: { id: 11 } });
      expect(await chat.abrirAdministracion(ADMIN, 11)).toEqual({ id: 20 });
      conRespuestas({ usuario: { id: 2 } });
      expect(await chat.abrirAdministracion(ADMIN, 2)).toEqual({ id: 20 });
      expect(sqls().some(s => /FROM user_roles/.test(s))).toBe(false);
      const ins = query.mock.calls.find(c => /INSERT IGNORE INTO chat_conversaciones/.test(c[0]));
      expect(ins[1][0]).toBe(2);
      conRespuestas({ usuario: undefined });
      expect(await chat.abrirAdministracion(ADMIN, 99)).toBeNull();
    });

    it('un admin también tiene el suyo: sin id o con el propio', async () => {
      conRespuestas();
      expect(await chat.abrirAdministracion(ADMIN)).toEqual({ id: 20 });
      expect(query.mock.calls.find(c => /INSERT IGNORE INTO chat_conversaciones/.test(c[0]))[1][0]).toBe(1);
      conRespuestas();
      expect(await chat.abrirAdministracion(ADMIN, 1)).toEqual({ id: 20 });
      expect(query.mock.calls.find(c => /INSERT IGNORE INTO chat_conversaciones/.test(c[0]))[1][0]).toBe(1);
    });
  });

  describe('mensajes', () => {
    const fila = (id, extra = {}) => ({ id, texto: `m${id}`, autor_id: 1, como_administracion: 1, created_at: new Date(), nombre: 'Marta', apellidos: 'Sanz', ...extra });

    it('sin acceso → null', async () => {
      bd();
      expect(await chat.mensajes(TECNICO, 5)).toBeNull();
    });

    it('primera página: ASC, hay_mas y cabecera; al empleado, sin el nombre del admin', async () => {
      const filas = Array.from({ length: 51 }, (_, i) => fila(60 - i)); // 60..10 (DESC)
      bd({ conv: convAdm, empleado: { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 1, deleted_at: null }, filas });
      const r = await chat.mensajes(TECNICO, 6);
      expect(r.hay_mas).toBe(true);
      expect(r.mensajes).toHaveLength(50);
      expect(r.mensajes[0].id).toBeLessThan(r.mensajes[49].id);
      expect(r.mensajes[0]).toEqual(expect.objectContaining({ autor: 'Administración', propio: false, como_administracion: true }));
      expect(JSON.stringify(r)).not.toMatch(/Marta|Sanz/);
      expect(r.conversacion).toEqual({ id: 6, tipo: 'administracion', titulo: 'Administración', puede_escribir: true, solo_lectura: false, motivo_solo_lectura: null, se_borra_at: null, empleado_activo: true });
    });

    it('Administración ve «Administración · nombre» y como título el empleado', async () => {
      bd({ conv: convAdm, empleado: { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 1, deleted_at: null }, filas: [fila(3)] });
      const r = await chat.mensajes(ADMIN, 6);
      expect(r.mensajes[0]).toMatchObject({ autor: 'Administración · Marta Sanz', propio: true });
      expect(r.conversacion.titulo).toBe('Ana Ruiz');
      expect(r.hay_mas).toBe(false);
    });

    it('con despues: orden ASC, sin cabecera, y pide id > despues', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo(), filas: [fila(10), fila(11)] });
      const r = await chat.mensajes(TECNICO, 5, { despues: 9 });
      expect(r.conversacion).toBeUndefined();
      expect(r.mensajes.map(m => m.id)).toEqual([10, 11]);
      const c = query.mock.calls.find(c => /FROM chat_mensajes m LEFT JOIN/.test(c[0]));
      expect(c[0]).toContain('m.id > ?');
      expect(c[1]).toEqual([5, 9, 51]);
    });

    it('con antes: pide id < antes; cerrado enseña se_borra_at a 7 días de archivada_at', async () => {
      const archivada = new Date('2026-12-01T10:00:00Z');
      bd({ conv: { ...convTrabajo, archivada_at: archivada }, trabajo: trabajo({ estado: 'finalizado' }), filas: [fila(4), fila(3)] });
      const r = await chat.mensajes(ADMIN, 5, { antes: 5 });
      expect(r.mensajes.map(m => m.id)).toEqual([3, 4]);
      expect(r.conversacion).toMatchObject({ titulo: 'Rock FM', puede_escribir: false, solo_lectura: true });
      expect(r.conversacion.se_borra_at).toEqual(new Date('2026-12-08T10:00:00Z'));
      expect(query.mock.calls.find(c => /FROM chat_mensajes m LEFT JOIN/.test(c[0]))[0]).toContain('m.id < ?');
    });
  });

  describe('participantes', () => {
    const conMiembros = (cfg, filas, admins = []) => bd({
      ...cfg,
      extra: (sql) => {
        if (/FROM trabajo_coordinadores tco/.test(sql) && /UNION ALL/.test(sql)) return [filas];
        if (/como_administracion = 1/.test(sql) && /DISTINCT u\.id/.test(sql)) return [admins];
        return null;
      },
    });

    it('sin acceso (no miembro, previsto) → null, sin consultar miembros', async () => {
      conMiembros({ conv: convTrabajo, trabajo: trabajo({ es_miembro: 0 }) }, [{ id: 99 }]);
      expect(await chat.participantes(TECNICO, 5)).toBeNull();
      expect(sqls().some(q => /UNION ALL/.test(q))).toBe(false);
      conMiembros({ conv: convTrabajo, trabajo: trabajo({ estado: 'previsto' }) }, []);
      expect(await chat.participantes(ADMIN, 5)).toBeNull();
      bd({ conv: convAdm });
      expect(await chat.participantes(SINROL, 6)).toBeNull();
    });

    it('trabajo con la casilla «Conductor» (v65): el coordinador sale como Conductor', async () => {
      conMiembros({ conv: convTrabajo, trabajo: trabajo() }, [
        { id: 10, nombre: 'Ana', apellidos: 'Ruiz', coordinador: 2, ambulancia: null },
      ]);
      const p = await chat.participantes(TECNICO, 5);
      expect(p[0].detalle).toBe('Conductor');
    });

    it('trabajo: una fila por persona con Coordinador y ambulancias, y «Administración» al final', async () => {
      conMiembros({ conv: convTrabajo, trabajo: trabajo() }, [
        { id: 10, nombre: 'Ana', apellidos: 'Ruiz', coordinador: 0, ambulancia: 'SVB-1' },
        { id: 10, nombre: 'Ana', apellidos: 'Ruiz', coordinador: 1, ambulancia: null },
        { id: 10, nombre: 'Ana', apellidos: 'Ruiz', coordinador: 0, ambulancia: 'SVB-1' },
        { id: 12, nombre: 'Pepe', apellidos: 'Sol', coordinador: 0, ambulancia: null },
      ]);
      const p = await chat.participantes(TECNICO, 5);
      expect(p).toEqual([
        { id: 10, nombre: 'Ana Ruiz', detalle: 'Coordinador · SVB-1', administracion: false, tu: true },
        { id: 12, nombre: 'Pepe Sol', detalle: null, administracion: false, tu: false },
        { id: null, nombre: 'Administración', detalle: null, administracion: true, tu: false },
      ]);
      const q = query.mock.calls.find(c => /UNION ALL/.test(c[0]));
      expect(q[1]).toEqual([100, 100, 100]);
      expect(q[0]).not.toMatch(/trabajo_vehiculos/); // v54 borra el modelo v25
      expect(q[0]).toMatch(/estado IN \('programada','activa'\)/);
      expect(q[0]).toMatch(/u\.activo = 1 AND u\.deleted_at IS NULL/);
    });

    it('administracion, el empleado: solo «Administración» y él, nunca nombres de admins', async () => {
      const emp = { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 1, deleted_at: null };
      conMiembros({ conv: convAdm, empleado: emp }, [], [{ id: 1, nombre: 'Marta', apellidos: 'Sanz' }]);
      const p = await chat.participantes(TECNICO, 6);
      expect(p).toEqual([
        { id: null, nombre: 'Administración', detalle: null, administracion: true, tu: false },
        { id: 10, nombre: 'Ana Ruiz', detalle: null, administracion: false, tu: true },
      ]);
      expect(JSON.stringify(p)).not.toMatch(/Marta/);
      expect(sqls().some(q => /como_administracion = 1/.test(q))).toBe(false);
    });

    it('administracion, un admin: el empleado, «Administración» y los admins que han escrito', async () => {
      const emp = { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 0, deleted_at: null };
      conMiembros({ conv: convAdm, empleado: emp }, [], [
        { id: 1, nombre: 'Marta', apellidos: 'Sanz' }, { id: 2, nombre: 'Gema', apellidos: 'Paz' },
      ]);
      const p = await chat.participantes(ADMIN, 6);
      expect(p.map(x => [x.nombre, x.detalle, x.tu])).toEqual([
        ['Ana Ruiz', 'Empleado · dado de baja', false],
        ['Administración', null, false],
        ['Marta Sanz', 'Administración · ha escrito', true],
        ['Gema Paz', 'Administración · ha escrito', false],
      ]);
    });
  });

  describe('enviar', () => {
    it('impersonando rechaza con 403 sin tocar la BD', async () => {
      bd();
      await expect(chat.enviar({ ...TECNICO, impersonadoPor: { id: 1 } }, 5, 'hola')).rejects.toMatchObject({ status: 403 });
      expect(query).not.toHaveBeenCalled();
    });

    it('texto vacío → 422; sin acceso → null', async () => {
      bd();
      await expect(chat.enviar(TECNICO, 5, '  ')).rejects.toMatchObject({ status: 422 });
      expect(await chat.enviar(TECNICO, 5, 'hola')).toBeNull();
    });

    it('trabajo finalizado → 409 (Administración lo ve pero no escribe)', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo({ estado: 'finalizado' }) });
      await expect(chat.enviar(ADMIN, 5, 'hola')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('cerrado') });
    });

    it('empleado de baja → 409', async () => {
      bd({ conv: convAdm, empleado: { id: 10, activo: 0, deleted_at: null } });
      await expect(chat.enviar(ADMIN, 6, 'hola')).rejects.toMatchObject({ status: 409 });
    });

    it('inserta con fecha de Node, avanza último mensaje y lectura propia, lanza el push sin esperar y devuelve el mensaje', async () => {
      bd({ conv: convAdm, empleado: { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 1, deleted_at: null } });
      const m = await chat.enviar(ADMIN, 6, ' hola ');
      expect(m).toMatchObject({ id: 77, texto: 'hola', autor: 'Administración · Marta Sanz', propio: true, como_administracion: true });
      const ins = query.mock.calls.find(c => /^\s*INSERT INTO chat_mensajes/.test(c[0]));
      expect(ins[1]).toEqual([6, 1, 1, 'hola', expect.any(Date)]);
      expect(sqls().some(s => /UPDATE chat_conversaciones SET ultimo_mensaje_id/.test(s))).toBe(true);
      expect(sqls().some(s => /INSERT INTO chat_lecturas[\s\S]*GREATEST/.test(s))).toBe(true);
      expect(sqls().join(' ')).not.toMatch(/NOW\(\)/);
      expect(avisos.avisarMensaje).toHaveBeenCalledWith(expect.objectContaining({ autorId: 1, comoAdministracion: true, autorNombre: 'Marta Sanz' }));
    });

    it('el empleado que escribe a Administración no es «como administración»', async () => {
      bd({ conv: convAdm, empleado: { id: 10, nombre: 'Ana', apellidos: 'Ruiz', activo: 1, deleted_at: null } });
      const m = await chat.enviar(TECNICO, 6, 'ayuda');
      expect(m).toMatchObject({ autor: 'Ana Ruiz', como_administracion: false });
      expect(avisos.avisarMensaje).toHaveBeenCalledWith(expect.objectContaining({ comoAdministracion: false }));
    });
  });

  describe('marcarLeido', () => {
    it('impersonando no toca nada', async () => {
      bd();
      expect(await chat.marcarLeido({ ...TECNICO, impersonadoPor: { id: 1 } }, 5, 9)).toEqual({ ignorado: true });
      expect(query).not.toHaveBeenCalled();
    });

    it('sin acceso → null', async () => {
      bd();
      expect(await chat.marcarLeido(TECNICO, 5, 9)).toBeNull();
    });

    it('acota a ultimo_mensaje_id, usa GREATEST y reabre el push (push_at = NULL)', async () => {
      bd({ conv: convTrabajo, trabajo: trabajo() });
      await chat.marcarLeido(TECNICO, 5, 500);
      const c = query.mock.calls.find(c => /INSERT INTO chat_lecturas/.test(c[0]));
      expect(c[0]).toMatch(/GREATEST/);
      expect(c[0]).toMatch(/push_at = NULL/);
      expect(c[1].slice(0, 3)).toEqual([5, 10, 9]);
      // sin hasta_id: hasta el último
      query.mockClear();
      await chat.marcarLeido(TECNICO, 5);
      expect(query.mock.calls.find(c => /INSERT INTO chat_lecturas/.test(c[0]))[1][2]).toBe(9);
    });

    it('conversación sin mensajes: no escribe', async () => {
      bd({ conv: { ...convTrabajo, ultimo_mensaje_id: null }, trabajo: trabajo() });
      await chat.marcarLeido(TECNICO, 5, 3);
      expect(sqls().some(s => /INSERT INTO chat_lecturas/.test(s))).toBe(false);
    });
  });

  describe('noLeidos', () => {
    const cuentas = (a, b) => {
      query.mockReset();
      query.mockResolvedValueOnce([[{ n: a }]]).mockResolvedValueOnce([[{ n: b }]]);
    };

    it('personal: su chat con Administración + trabajos abiertos que ve (FILTRO_CHAT)', async () => {
      cuentas(2, 3);
      expect(await chat.noLeidos(TECNICO)).toEqual({ total: 5 });
      const [s1, p1] = query.mock.calls[0];
      expect(s1).toContain('c.empleado_id = ?');
      expect(s1).not.toContain('como_administracion = 0');
      expect(p1).toEqual([10, 10, 10]);
      const [s2, p2] = query.mock.calls[1];
      expect(s2).toContain("alc.estado IN ('programada','activa')");
      expect(p2).toEqual([10, 'programado', 'activo', 'pendiente_cierre', 10, 10, 10, 10]);
    });

    it('Administración: solo mensajes de empleados (como_administracion = 0) con SU lectura', async () => {
      cuentas(1, 0);
      expect(await chat.noLeidos(ADMIN)).toEqual({ total: 1 });
      const [s1, p1] = query.mock.calls[0];
      // De los ajenos, lo que escriben los empleados; del suyo, también lo de otros admins
      expect(s1).toContain('(m.como_administracion = 0 OR c.empleado_id = ?)');
      expect(p1).toEqual([1, 1, 1]);
    });

    it('sin filas → 0', async () => {
      query.mockReset();
      query.mockResolvedValue([[]]);
      expect(await chat.noLeidos(TECNICO)).toEqual({ total: 0 });
    });
  });

  describe('listar', () => {
    const ult = { ult_texto: 'x'.repeat(200), ult_autor_id: 1, ult_como_administracion: 1, ult_created_at: new Date(), ult_nombre: 'Marta', ult_apellidos: 'Sanz' };

    it('personal: Administración arriba aunque no exista + sus trabajos', async () => {
      query.mockReset();
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[
        { trabajo_id: 100, nombre: 'Rock FM', fecha_inicio: 'a', fecha_fin: 'b', estado: 'activo', conversacion_id: 5, no_leidos: 2, ...ult },
        { trabajo_id: 101, nombre: 'Boda', fecha_inicio: 'a', fecha_fin: 'b', estado: 'programado', conversacion_id: null, no_leidos: 0 },
      ]]);
      const l = await chat.listar(TECNICO, { vista: 'archivados' }); // vista no cuenta para el personal
      expect(l[0]).toEqual({ conversacion_id: null, tipo: 'administracion', empleado_id: 10, titulo: 'Administración', ultimo_mensaje: null, no_leidos: 0 });
      expect(l[1]).toMatchObject({ tipo: 'trabajo', trabajo_id: 100, titulo: 'Rock FM', no_leidos: 2, conversacion_id: 5 });
      expect(l[1].ultimo_mensaje.autor).toBe('Marta Sanz (Administración)');
      expect(l[1].ultimo_mensaje.texto.length).toBeLessThanOrEqual(120);
      expect(l[2]).toMatchObject({ trabajo_id: 101, conversacion_id: null, ultimo_mensaje: null });
      expect(query.mock.calls[1][0]).toContain("alc.estado IN ('programada','activa')");
      expect(query.mock.calls[1][0]).toContain('t.deleted_at IS NULL');
    });

    it('personal con chat existente: título Administración y último mensaje sin nombre del admin', async () => {
      query.mockReset();
      query.mockResolvedValueOnce([[{ conversacion_id: 6, no_leidos: 1, ...ult }]]).mockResolvedValueOnce([[]]);
      const l = await chat.listar(TECNICO);
      expect(l[0]).toMatchObject({ conversacion_id: 6, no_leidos: 1 });
      expect(l[0].ultimo_mensaje.autor).toBe('Administración');
    });

    it('Administración · individuales (por defecto), con el suyo fijo arriba aunque no exista', async () => {
      query.mockReset();
      query.mockResolvedValue([[{ conversacion_id: 6, empleado_id: 10, emp_nombre: 'Ana', emp_apellidos: 'Ruiz', emp_activo: 0, emp_deleted_at: null, no_leidos: 3, ...ult }]]);
      const l = await chat.listar(ADMIN, {});
      expect(l).toEqual([
        { conversacion_id: null, tipo: 'administracion', empleado_id: 1, titulo: 'Administración (tu chat)', ultimo_mensaje: null, no_leidos: 0, empleado_activo: true },
        expect.objectContaining({ tipo: 'administracion', empleado_id: 10, titulo: 'Ana Ruiz', no_leidos: 3, empleado_activo: false }),
      ]);
      expect(l[1].ultimo_mensaje.autor).toBe('Administración · Marta Sanz');
      expect(query.mock.calls[0][0]).toContain('(nm.como_administracion = 0 OR c.empleado_id = ?)');
      expect(query.mock.calls[0][1]).toEqual([1, 1, 1]);
    });

    it('Administración · individuales: el suyo, si existe, se saca de su sitio y va arriba', async () => {
      query.mockReset();
      query.mockResolvedValue([[
        { conversacion_id: 6, empleado_id: 10, emp_nombre: 'Ana', emp_apellidos: 'Ruiz', emp_activo: 1, emp_deleted_at: null, no_leidos: 0 },
        { conversacion_id: 8, empleado_id: 1, emp_nombre: 'Marta', emp_apellidos: 'Sanz', emp_activo: 1, emp_deleted_at: null, no_leidos: 2 },
      ]]);
      const l = await chat.listar(ADMIN, {});
      expect(l.map(c => [c.conversacion_id, c.titulo, c.no_leidos])).toEqual([[8, 'Administración (tu chat)', 2], [6, 'Ana Ruiz', 0]]);
    });

    it('Administración · trabajos: todos los abiertos con es_miembro', async () => {
      query.mockReset();
      query.mockResolvedValue([[{ trabajo_id: 100, nombre: 'Rock FM', estado: 'activo', conversacion_id: null, no_leidos: 0, es_miembro: 0 }]]);
      const l = await chat.listar(GESTOR, { vista: 'trabajos' });
      expect(l[0]).toMatchObject({ trabajo_id: 100, es_miembro: false });
      expect(query.mock.calls[0][0]).not.toMatch(/AND \(\s*EXISTS[\s\S]*ORDER/);
    });

    it('Administración · archivados: cerrados con conversación y se_borra_at (7 días tras archivada_at)', async () => {
      query.mockReset();
      query.mockResolvedValue([[{ trabajo_id: 100, nombre: 'Rock FM', estado: 'finalizado', conversacion_id: 5, no_leidos: 0, archivada_at: new Date('2026-12-01T00:00:00Z') }]]);
      const l = await chat.listar(ADMIN, { vista: 'archivados' });
      expect(l[0].se_borra_at).toEqual(new Date('2026-12-08T00:00:00Z'));
      expect(query.mock.calls[0][0]).toContain('JOIN chat_conversaciones c ON c.trabajo_id = t.id');
      expect(query.mock.calls[0][1]).toEqual([1, 1, 'finalizado', 'finalizado_anticipado']);
    });

    it('una vista desconocida cae en individuales', async () => {
      query.mockReset();
      query.mockResolvedValue([[]]);
      expect((await chat.listar(ADMIN, { vista: 'zzz' })).map(c => c.titulo)).toEqual(['Administración (tu chat)']);
      expect(query.mock.calls[0][0]).toContain("c.tipo = 'administracion'");
    });
  });

  describe('difundir', () => {
    function conTransaccion(afectadas) {
      const conn = { query: jest.fn(async (sql) => {
        if (/^\s*INSERT INTO chat_difusiones/.test(sql)) return [{ insertId: 33 }];
        if (/^\s*INSERT INTO chat_mensajes/.test(sql)) return [{ affectedRows: afectadas }];
        return [{ affectedRows: 1 }];
      }) };
      transaction.mockImplementation(async (fn) => fn(conn));
      return conn;
    }

    it('solo Administración; impersonando no; texto válido', async () => {
      await expect(chat.difundir(TECNICO, 'hola')).rejects.toMatchObject({ status: 403 });
      await expect(chat.difundir({ ...ADMIN, impersonadoPor: { id: 9 } }, 'hola')).rejects.toMatchObject({ status: 403 });
      await expect(chat.difundir(ADMIN, ' ')).rejects.toMatchObject({ status: 422 });
      expect(transaction).not.toHaveBeenCalled();
    });

    it('una copia por usuario activo menos el autor (admins incluidos), en transacción; audita y avisa fuera', async () => {
      const conn = conTransaccion(4);
      query.mockReset();
      query.mockResolvedValue([[{ empleado_id: 10 }, { empleado_id: 11 }]]);
      const r = await chat.difundir(ADMIN, 'Mañana reunión');
      expect(r).toEqual({ destinatarios: 4 });
      const todas = conn.query.mock.calls.map(c => c[0]).join('\n');
      expect(todas).toContain('INSERT IGNORE INTO chat_conversaciones');
      expect(todas).not.toContain('user_roles');
      expect(todas).toContain('u.activo = 1 AND u.deleted_at IS NULL AND u.id <> ?');
      const crea = conn.query.mock.calls.find(c => /INSERT IGNORE INTO chat_conversaciones/.test(c[0]));
      expect(crea[1]).toEqual([expect.any(Date), 1]);
      expect(todas).toContain('UPDATE chat_conversaciones c JOIN chat_mensajes m');
      expect(todas).not.toMatch(/NOW\(\)/);
      const insMsg = conn.query.mock.calls.find(c => /^\s*INSERT INTO chat_mensajes/.test(c[0]));
      expect(insMsg[0]).toContain('como_administracion, difusion_id');
      expect(insMsg[1]).toEqual([1, 33, 'Mañana reunión', expect.any(Date), 1]);
      expect(conn.query.mock.calls.some(c => /UPDATE chat_difusiones SET destinatarios/.test(c[0]) && c[1][0] === 4)).toBe(true);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'chat_difusion', entityId: 33, details: { destinatarios: 4 } }));
      await new Promise(r2 => setImmediate(r2));
      expect(avisos.avisarDifusion).toHaveBeenCalledWith({ difusionId: 33, userIds: [10, 11], texto: 'Mañana reunión' });
    });

    it('un fallo al listar para el push no rompe la difusión', async () => {
      conTransaccion(1);
      query.mockReset();
      query.mockRejectedValue(new Error('caída'));
      expect(await chat.difundir(GESTOR, 'hola')).toEqual({ destinatarios: 1 });
      await new Promise(r2 => setImmediate(r2));
    });
  });

  describe('archivarYPurgar', () => {
    afterEach(() => jest.useRealTimers());

    it('sella, reabre y borra solo chats de trabajo archivados hace más de 7 días, por tandas', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-12-10T12:00:00Z'));
      query.mockReset();
      query
        .mockResolvedValueOnce([{ affectedRows: 2 }])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([{ affectedRows: 500 }])
        .mockResolvedValueOnce([{ affectedRows: 30 }]);
      const r = await chat.archivarYPurgar(new Date());
      expect(r).toEqual({ archivadas: 2, reabiertas: 1, borradas: 530 });
      const [sella, reabre, borra1] = query.mock.calls;
      expect(sella[0]).toContain('SET c.archivada_at = ?');
      expect(sella[1][0]).toEqual(new Date('2026-12-10T12:00:00Z'));
      expect(reabre[0]).toContain('SET c.archivada_at = NULL');
      expect(borra1[0]).toContain("tipo = 'trabajo'");
      expect(borra1[0]).toContain('LIMIT 500');
      expect(borra1[1][0]).toEqual(new Date('2026-12-03T12:00:00Z'));
      expect(query).toHaveBeenCalledTimes(4);
    });

    it('sin nada que borrar no registra y usa la hora por defecto', async () => {
      query.mockReset();
      query.mockResolvedValue([{ affectedRows: 0 }]);
      expect(await chat.archivarYPurgar()).toEqual({ archivadas: 0, reabiertas: 0, borradas: 0 });
    });
  });
});
