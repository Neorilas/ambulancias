'use strict';

/**
 * Trabajos encadenados (v61), lado asignaciones: la llegada de un tramo, lo
 * que no se puede hacer en un tramo o en una raíz con tramos, y el cierre de
 * la raíz (arrastra los tramos y avisa de los eventos sin marcar).
 * Reglas en §6.1 «Trabajos encadenados» del mapa.
 */

const { query, transaction } = require('../../../config/database');

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn() }));
jest.mock('../../../services/avisosAsignacion.service', () => ({
  avisarLlegadaEvento: jest.fn(),
  avisarFinEvento:     jest.fn(),
  avisarAsignacionFinalizada:   jest.fn(),
  avisarTrabajoPendienteCierre: jest.fn(),
}));
jest.mock('../../../middleware/upload.middleware', () => ({ deleteFile: jest.fn() }));

const {
  registrarLlegada, activarAsignacion, finalizarAsignacion, uploadEvidencia, updateAsignacion, deleteAsignacion,
} = require('../../../controllers/asignaciones.controller');
const avisos = require('../../../services/avisosAsignacion.service');
const { logAudit } = require('../../../services/auditoria.service');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');
const { IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN } = require('../../../config/constants');

const ADMIN = { id: 1, username: 'admin', roles: ['administrador'], permissions: ['manage_trabajos'] };
const TEC   = { id: 2, username: 'tec', roles: ['tecnico'], permissions: [] };
const H = 3600000;
const REV_OK = { items: [{ producto_id: 1, presente: true }] };
const COMP_OK = { basura: true, luces: true, climatizacion: true, aparcada: 'nave', enchufada: true };
const FOTOS = [...IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' })),
               ...IMAGEN_TIPOS_FIN.map(t => ({ tipo_imagen: t, momento: 'fin' }))];

const RAIZ = 10, TRAMO = 11;
function raiz(over = {}) {
  return {
    id: RAIZ, trabajo_id: 40, vehicle_id: 7, user_id: 2, estado: 'activa', tramo_de: null,
    fecha_inicio: new Date(Date.now() - 3 * H), fecha_fin: new Date(Date.now() + 3 * H),
    inicio_real_at: new Date(Date.now() - 3 * H), matricula: '7777AAA', num_tramos: 1,
    trabajo_identificador: 'TRB-0001', trabajo_nombre: 'Cobertura', trabajo_coordinador_id: 5,
    revision_material_exenta: 1, llegada_servicio_at: null, fin_servicio_at: null, ...over,
  };
}
function tramo(over = {}) {
  return {
    id: TRAMO, trabajo_id: 41, vehicle_id: 7, user_id: 2, estado: 'programada', tramo_de: RAIZ,
    fecha_inicio: new Date(Date.now() - 0.5 * H), fecha_fin: new Date(Date.now() + 0.5 * H),
    inicio_real_at: null, matricula: '7777AAA', num_tramos: 0,
    trabajo_identificador: 'TRB-0002', trabajo_nombre: 'Traslado', trabajo_coordinador_id: 5,
    revision_material_exenta: 1, llegada_servicio_at: null, fin_servicio_at: null, ...over,
  };
}

let FILAS, TRAMOS, CADENA, FOTOS_BD;
function bd({ filas, tramos = [], cadena = [], fotos = FOTOS, updates = {} } = {}) {
  FILAS = filas; TRAMOS = tramos; CADENA = cadena; FOTOS_BD = fotos;
  query.mockImplementation(async (sql, params) => {
    if (sql.includes('trabajo_coordinador_apellidos')) return [[FILAS.find(f => f.id === Number(params[0])) || undefined].filter(Boolean)];
    if (sql.includes('WHERE al.tramo_de = ?')) return [TRAMOS];
    if (sql.includes('FOR UPDATE OF al')) return [CADENA];
    if (sql.includes('SELECT au.user_id, au.rol')) return [[{ user_id: 2, rol: 'responsable', orden: 0, username: 'tec' }]];
    if (sql.includes('FROM revision_material_productos')) return [[{ id: 1, nombre: 'Pulsi' }]];
    if (sql.includes('created_at AS uploaded_at')) return [FOTOS_BD];
    if (sql.includes('SELECT tipo_imagen, momento FROM vehicle_images')) return [FOTOS_BD];
    for (const [frag, r] of Object.entries(updates)) if (sql.includes(frag)) return [r];
    if (/^\s*(UPDATE|INSERT|DELETE)/.test(sql)) return [{ affectedRows: 1 }];
    return [[]];
  });
}
const llamadas = (frag) => query.mock.calls.filter(([sql]) => sql.includes(frag));
async function pulsar(fn, { id = TRAMO, user = TEC, body = {}, extra = {} } = {}) {
  const res = mockRes();
  await fn(mockReq({ params: { id: String(id) }, body, user, ...extra }), res, mockNext());
  return res;
}
const ev = (id, ident, llegada, fin, over = {}) => ({ id, trabajo_id: id + 30, estado: 'activa', identificador: ident,
  nombre: 'N' + ident, llegada_servicio_at: llegada ? new Date() : null, fin_servicio_at: fin ? new Date() : null, ...over });

describe('trabajos encadenados · asignaciones (v61)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    query.mockReset();
    transaction.mockReset();
    transaction.mockImplementation(async (cb) => cb({ execute: (sql, p) => query(sql, p) }));
  });

  describe('lo que no se hace en un tramo', () => {
    it('activar → 400 que dice qué pulsar', async () => {
      bd({ filas: [tramo(), raiz()], tramos: [tramo()] });
      const res = await pulsar(activarAsignacion);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Inicio evento/servicio');
      expect(res._json.message).toContain('TRB-0001');
    });

    it('finalizar → 400: se cierra en la raíz', async () => {
      bd({ filas: [tramo({ estado: 'activa' }), raiz()] });
      const res = await pulsar(finalizarAsignacion, { body: { comprobaciones_fin: COMP_OK, material_usado: 'x' } });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Se cierra en la asignación de la ambulancia');
    });

    it('subir fotos → 400 y borra la imagen ya guardada', async () => {
      bd({ filas: [tramo({ estado: 'activa' }), raiz()] });
      const { deleteFile } = require('../../../middleware/upload.middleware');
      const res = await pulsar(uploadEvidencia, { extra: { processedFile: { url: '/uploads/x.jpg' } } });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Las fotos van en la asignación de la ambulancia');
      expect(deleteFile).toHaveBeenCalledWith('/uploads/x.jpg');
    });
  });

  describe('«Inicio evento/servicio» de un tramo', () => {
    it('la raíz sin iniciar → 400', async () => {
      bd({ filas: [tramo(), raiz({ inicio_real_at: null, estado: 'programada' })] });
      const res = await pulsar(registrarLlegada);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Primero hay que pulsar «Inicio de la asignación» en TRB-0001');
    });

    it('sin las fotos de inicio de la raíz → 400', async () => {
      bd({ filas: [tramo(), raiz()], fotos: [] });
      const res = await pulsar(registrarLlegada);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('fotos de inicio');
    });

    it('con otro evento abierto en la cadena → 400 «Primero finaliza el evento anterior»', async () => {
      bd({ filas: [tramo(), raiz()], cadena: [ev(RAIZ, 'TRB-0001', true, false), ev(TRAMO, 'TRB-0002', false, false)] });
      const res = await pulsar(registrarLlegada);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Primero finaliza el evento anterior');
      expect(res._json.message).toContain('TRB-0001');
      expect(llamadas('SET llegada_servicio_at')).toHaveLength(0);
    });

    it('sella llegada e inicio_real_at a la vez, lo activa y sincroniza su trabajo', async () => {
      bd({ filas: [tramo(), raiz()], cadena: [ev(RAIZ, 'TRB-0001', true, true), ev(TRAMO, 'TRB-0002', false, false, { estado: 'programada' })] });
      const res = await pulsar(registrarLlegada);
      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = llamadas('SET llegada_servicio_at = ?, inicio_real_at = COALESCE')[0];
      expect(sql).toContain("estado = 'activa'");
      expect(sql).toContain('llegada_servicio_at IS NULL');
      expect(params[0]).toBe(params[1]);
      expect(params[2]).toBe(TRAMO);
      // el bloqueo de la cadena va antes que el UPDATE y que el del trabajo
      const sqls = query.mock.calls.map(([q]) => q);
      expect(sqls.findIndex(q => q.includes('FOR UPDATE OF al')))
        .toBeLessThan(sqls.findIndex(q => q.includes('SET llegada_servicio_at')));
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'arrive_asignacion', entityId: TRAMO }));
      expect(avisos.avisarLlegadaEvento).toHaveBeenCalled();
    });

    it('ya sellada: 200 sin tocar nada', async () => {
      bd({ filas: [tramo({ estado: 'activa', llegada_servicio_at: new Date() }), raiz()] });
      const res = await pulsar(registrarLlegada);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('SET llegada_servicio_at')).toHaveLength(0);
    });

    it('con la raíz en horario por días → 400', async () => {
      bd({ filas: [tramo(), raiz()] });
      query.mockImplementation(((orig) => async (sql, params) => {
        if (sql.includes('FROM asignacion_jornadas j')) return [[{ id: 1, asignacion_id: RAIZ, inicio: new Date(), fin: new Date() }]];
        return orig(sql, params);
      })(query.getMockImplementation()));
      const res = await pulsar(registrarLlegada);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('ficha por jornadas');
    });

    it('la raíz con tramos también respeta «un evento abierto a la vez»', async () => {
      bd({ filas: [raiz()], tramos: [tramo({ estado: 'activa' })],
           cadena: [ev(RAIZ, 'TRB-0001', false, false), ev(TRAMO, 'TRB-0002', true, false)] });
      const res = await pulsar(registrarLlegada, { id: RAIZ });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('TRB-0002');
    });

    it('la raíz con tramos sella solo su llegada', async () => {
      bd({ filas: [raiz()], tramos: [tramo()], cadena: [ev(RAIZ, 'TRB-0001', false, false), ev(TRAMO, 'TRB-0002', false, false)] });
      const res = await pulsar(registrarLlegada, { id: RAIZ });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('SET llegada_servicio_at = ? WHERE id = ?')).toHaveLength(1);
    });
  });

  describe('«Finalizar asignación» de la raíz', () => {
    const body = { revision_material: REV_OK, km_fin: 1000, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', motivo_fin: 'Se acaba antes' };
    const cierraConTodo = async (cadena) => {
      bd({ filas: [raiz(), tramo({ estado: 'activa', llegada_servicio_at: new Date() })], tramos: [tramo()], cadena });
      return pulsar(finalizarAsignacion, { id: RAIZ, body });
    };

    it('con un tramo sin inicio y otro con inicio sin fin: cierra igual, arrastra los tramos y avisa', async () => {
      const res = await cierraConTodo([
        ev(RAIZ, 'TRB-0001', true, true),
        ev(TRAMO, 'TRB-0002', false, false, { estado: 'programada' }),
        ev(12, 'TRB-0003', true, false),
      ]);
      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = llamadas("WHERE tramo_de = ? AND deleted_at IS NULL AND estado IN ('programada','activa')")[0];
      expect(sql).toContain("gasto_material = 0");
      expect(params).toEqual([expect.any(Date), 2, 'Declarado en el cierre de la asignación de TRB-0001', RAIZ]);
      const incompletos = [
        { trabajo: 'TRB-0002', nombre: 'NTRB-0002', falta: 'inicio' },
        { trabajo: 'TRB-0003', nombre: 'NTRB-0003', falta: 'fin' },
      ];
      expect(avisos.avisarAsignacionFinalizada).toHaveBeenCalledWith(
        expect.objectContaining({ id: RAIZ }), { km_fin: 1000, eventosIncompletos: incompletos });
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'finalize_asignacion', details: expect.objectContaining({ eventos_incompletos: incompletos }) }));
    });

    it('con todo marcado: el push de siempre, sin eventosIncompletos', async () => {
      const res = await cierraConTodo([ev(RAIZ, 'TRB-0001', true, true), ev(TRAMO, 'TRB-0002', true, true)]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(avisos.avisarAsignacionFinalizada).toHaveBeenCalledWith(expect.anything(), { km_fin: 1000 });
    });

    it('un tramo cancelado no cuenta; el bloqueo de la cadena va antes del cierre y los trabajos se sincronizan por id', async () => {
      const res = await cierraConTodo([
        ev(RAIZ, 'TRB-0001', true, true), ev(TRAMO, 'TRB-0002', true, true), ev(12, 'TRB-0003', false, false, { estado: 'cancelada' }),
      ]);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(avisos.avisarAsignacionFinalizada).toHaveBeenCalledWith(expect.anything(), { km_fin: 1000 });
      const sqls = query.mock.calls.map(([q]) => q);
      const bloqueo = sqls.findIndex(q => q.includes('FOR UPDATE OF al'));
      const cierre = sqls.findIndex(q => q.includes("estado         = 'finalizada'"));
      const tramos = sqls.findIndex(q => q.includes('WHERE tramo_de = ?'));
      const locks = query.mock.calls.filter(([q]) => q.startsWith('SELECT id, estado FROM trabajos WHERE id = ? FOR UPDATE')).map(([, p]) => p[0]);
      expect(bloqueo).toBeLessThan(cierre);
      expect(tramos).toBeGreaterThan(cierre);
      expect(locks[0]).toBeLessThan(locks[locks.length - 1]);
    });
  });

  describe('raíz con tramos y tramo: editar y borrar', () => {
    const editar = (id, body, filas, tramos) => { bd({ filas, tramos: tramos.map(t => ({ ...t, identificador: t.trabajo_identificador })), fotos: [] }); return pulsar(updateAsignacion, { id, user: ADMIN, body }); };

    it('cancelar una raíz con tramos vivos → 400 con sus identificadores', async () => {
      const res = await editar(RAIZ, { estado: 'cancelada' }, [raiz()], [tramo()]);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Cancela antes TRB-0002');
    });

    it('cambiar el vehículo de una raíz con tramos → 400', async () => {
      query.mockReset();
      bd({ filas: [raiz()], tramos: [{ ...tramo(), identificador: 'TRB-0002' }], fotos: [] });
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.startsWith('SELECT id FROM vehicles')) return [[{ id: 9 }]];
        return base(sql, params);
      });
      const res = await pulsar(updateAsignacion, { id: RAIZ, user: ADMIN, body: { vehicle_id: 9 } });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('lleva trabajos encadenados');
    });

    it('cancelar un tramo con llegada → 400; sin ella se puede', async () => {
      let res = await editar(TRAMO, { estado: 'cancelada' }, [tramo({ estado: 'activa', llegada_servicio_at: new Date() }), raiz()], []);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Inicio evento/servicio');
      res = await editar(TRAMO, { estado: 'cancelada' }, [tramo(), raiz()], []);
      expect(res.status).not.toHaveBeenCalledWith(400);
    });

    it('cambiar el trabajo de un tramo → 400', async () => {
      const res = await editar(TRAMO, { trabajo_id: 99 }, [tramo(), raiz()], []);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('borrar una raíz con tramos vivos → 400', async () => {
      bd({ filas: [raiz()], tramos: [{ ...tramo(), identificador: 'TRB-0002' }] });
      const base = query.getMockImplementation();
      query.mockImplementation(async (sql, params) => {
        if (sql.startsWith('SELECT id, estado, trabajo_id FROM asignaciones_libres')) return [[{ id: RAIZ, estado: 'programada', trabajo_id: 40 }]];
        return base(sql, params);
      });
      const res = await pulsar(deleteAsignacion, { id: RAIZ, user: ADMIN });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('TRB-0002');
    });
  });
});
