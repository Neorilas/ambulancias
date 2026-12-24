'use strict';

const { query, transaction } = require('../../../config/database');
const botiquinesSrv = require('../../../services/botiquines.service');

// El solape de botiquines al mover horas (v68) tiene sus tests en
// botiquines.service.test.js; aquí solo SI se llama y qué pasa con un 409.
jest.mock('../../../services/botiquines.service', () => ({
  ...jest.requireActual('../../../services/botiquines.service'),
  botiquinOcupadoTrasMover: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../../services/auditoria.service', () => ({
  logAudit: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../../../middleware/upload.middleware', () => ({
  processAndSave: jest.fn(),
  deleteFile: jest.fn(),
}));

// Los avisos push se disparan sin await desde el controlador. Aquí solo
// interesa SI se disparan y con qué asignación; el envío tiene sus propios
// tests en services/push.service.test.js.
jest.mock('../../../services/avisosAsignacion.service', () => ({
  avisarAsignacionNueva:      jest.fn(),
  avisarCambioVehiculo:       jest.fn(),
  avisarAsignacionActivada:   jest.fn(),
  avisarFotosInicioCompletas: jest.fn(),
  avisarLlegadaEvento:        jest.fn(),
  avisarFinEvento:            jest.fn(),
  avisarAsignacionFinalizada: jest.fn(),
  avisarTrabajoPendienteCierre: jest.fn(),
  avisarFaltaMaterial:        jest.fn(),
}));

const {
  listAsignaciones, listAlarmas, getAsignacion, createAsignacion, updateAsignacion,
  deleteAsignacion, activarAsignacion, registrarLlegada, registrarFinServicio, finalizarAsignacion, uploadEvidencia,
  crearIncidenciaDesdeAsignacion,
  registrarRevisionInicio, productosRevision, omitirFotosInicio,
} = require('../../../controllers/asignaciones.controller');
const { leerMiembros, rolEnAsignacion, esCoordinador } = require('../../../services/asignaciones.service');
const avisos = require('../../../services/avisosAsignacion.service');
const { deleteFile } = require('../../../middleware/upload.middleware');
const { logAudit } = require('../../../services/auditoria.service');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');
const { IMAGEN_TIPOS_REQUERIDOS, IMAGEN_TIPOS_INICIO, IMAGEN_TIPOS_FIN } =
  require('../../../config/constants');

// Filas de getProgreso que cubren TODAS las fotos requeridas de inicio y fin,
// cada una con su `momento` (lo que getProgreso usa para calcular `completo`).
function progresoCompletoRows() {
  return [
    ...IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' })),
    ...IMAGEN_TIPOS_FIN.map(t => ({ tipo_imagen: t, momento: 'fin' })),
  ];
}

// Revisión de material (v50): la lista activa y una revisión correcta de esa lista.
const PROD_REV = [{ id: 1, nombre: 'Pulsi' }, { id: 2, nombre: 'DESA' }];
const REV_OK = { items: [{ producto_id: 1, presente: true }, { producto_id: 2, presente: true }] };
const COMP_OK = { basura: true, luces: true, climatizacion: true, aparcada: 'nave', enchufada: true };
const mockProductosRevision = () => query.mockResolvedValueOnce([PROD_REV]);
// Lo que consume guardarRevision en la transacción del cierre: cabecera + un item por producto
const mockGuardarRevision = () => {
  query.mockResolvedValueOnce([{ insertId: 90 }]);
  PROD_REV.forEach(() => query.mockResolvedValueOnce([{}]));
};

// Helper: mock getAsignacionCompleta (main + miembros + evidencias + incidencias + getProgreso)
// `miembros` (opcional) son las filas de asignacion_usuarios; por defecto el
// user_id de la asignación como único responsable, que es lo que deja v23.
//
// Las fechas por defecto salen de un instante FIJO: con new Date() en cada
// llamada, la asignación «antes» y la «después» de un update diferían en un
// milisegundo de vez en cuando, updateAsignacion veía que cambiaban las fechas
// y hacía una consulta más (buscarVehiculoOcupado) que no tenía mock. El test
// fallaba 2 de cada 3 veces sin que nada estuviera roto.
const INSTANTE_MOCK = Date.now();
function mockAsignacionCompleta({ miembros, evidencias, incidencias, revisionesRows, ...overrides } = {}) {
  const base = {
    id: 1, vehicle_id: 1, user_id: 2, estado: 'activa',
    fecha_inicio: new Date(INSTANTE_MOCK), fecha_fin: new Date(INSTANTE_MOCK + 86400000),
    km_inicio: 50000, km_fin: null,
    matricula: 'ABC1234', vehiculo_alias: 'AMB-1',
    responsable_nombre: 'Tec User', responsable_username: 'tec',
    creado_por_nombre: 'Admin U',
    // v50: por defecto exenta de la revisión de INICIO (como las ya iniciadas
    // al desplegar); los tests de la revisión la desactivan
    revision_material_exenta: 1,
    ...overrides,
  };
  query.mockResolvedValueOnce([[base]]); // main query
  query.mockResolvedValueOnce([miembros || [{ user_id: base.user_id, rol: 'responsable', orden: 0 }]]);
  query.mockResolvedValueOnce([evidencias || []]); // evidencias
  query.mockResolvedValueOnce([incidencias || []]); // incidencias
  // getAsignacionCompleta solo pide comentarios si hay incidencias.
  if (incidencias && incidencias.length) {
    query.mockResolvedValueOnce([[]]); // comentarios de esas incidencias
  }
  // v50: con revisiones guardadas (`num_revisiones_material`), revisionesDe
  // hace dos consultas más: cabeceras e items.
  if (revisionesRows) {
    query.mockResolvedValueOnce([revisionesRows.cab]);
    query.mockResolvedValueOnce([revisionesRows.items || []]);
  }
  query.mockResolvedValueOnce([[]]);     // getProgreso
}

describe('asignaciones.controller', () => {
  // clearAllMocks NO vacía la cola de mockResolvedValueOnce; mockReset sí.
  // Sin esto, los valores encolados y no consumidos por un test se filtran al
  // siguiente y corrompen sus resultados de `query`.
  beforeEach(() => {
    jest.clearAllMocks();
    query.mockReset();
    // finalizarAsignacion cierra la asignación y pone al día el vehículo en
    // una transacción; el conn simulado reenvía a `query` para que los tests
    // sigan viendo las sentencias en query.mock.calls.
    transaction.mockReset();
    transaction.mockImplementation(async (cb) => cb({
      execute: (sql, params) => query(sql, params),
      query:   (sql, params) => query(sql, params),
    }));
  });

  // ── listAsignaciones ───────────────────────────────────
  describe('listAlarmas', () => {
    it('devuelve las alarmas sin incluir las del propio usuario', async () => {
      query.mockResolvedValueOnce([[{ id: 5, vehiculo_alias: 'AMB-1' }]]);
      query.mockResolvedValueOnce([[]]);   // jornadas sin iniciar (v39)
      const res = mockRes();
      await listAlarmas(mockReq({ user: { id: 9, roles: ['administrador'] } }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].data).toEqual([{ id: 5, vehiculo_alias: 'AMB-1' }]);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toMatch(/aviso_sin_iniciar_at IS NOT NULL/);
      expect(params[1]).toBe(9);
    });

    it('un fallo de BD va al manejador de errores', async () => {
      query.mockRejectedValueOnce(new Error('boom'));
      const next = mockNext();
      await listAlarmas(mockReq({ user: { id: 9 } }), mockRes(), next);
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });

  describe('listAsignaciones', () => {
    it('returns paginated list', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{
        id: 1, estado: 'activa', matricula: 'ABC1234',
        responsable_nombre: 'Tec User',
      }]]);

      const req = mockReq({
        query: {}, user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await listAsignaciones(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toHaveLength(1);
    });

    it('adds user_id filter for operacional (no manage_trabajos permission)', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 1, estado: 'activa', matricula: 'ABC1234', responsable_nombre: 'Tec' }]]);

      const req = mockReq({
        query: {},
        user: { id: 5, roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await listAsignaciones(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      // user_id=5 should be in the query params
      expect(query.mock.calls[0][1]).toContain(5);
    });

    it('applies estado filter when provided', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 1, estado: 'activa', matricula: 'ABC1234', responsable_nombre: 'Tec' }]]);

      const req = mockReq({
        query: { estado: 'activa' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await listAsignaciones(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls[0][1]).toContain('activa');
    });

    // El orden es funcionalidad, no adorno: arriba la próxima a activarse,
    // abajo las cerradas. Aquí solo se puede comprobar el SQL que sale, pero
    // eso ya protege de que alguien vuelva a dejar un `fecha_inicio DESC`
    // suelto y ponga el listado del revés sin enterarse.
    it('orders by proximity to activation, with finalizada/cancelada last', async () => {
      query.mockResolvedValueOnce([[{ total: 0 }]]);
      query.mockResolvedValueOnce([[]]);

      const req = mockReq({
        query: {}, user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      await listAsignaciones(req, mockRes(), mockNext());

      const sql = query.mock.calls[1][0].replace(/\s+/g, ' ');
      // Las cerradas al final
      expect(sql).toContain(
        "ORDER BY CASE WHEN al.estado IN ('finalizada','cancelada') THEN 1 ELSE 0 END ASC"
      );
      // Lo que está EN CURSO encabeza las abiertas. No sobra: activarAsignacion
      // no mira el reloj, así que una activada antes de hora conserva su
      // fecha_inicio futura y sin esto se hundía bajo las que no han empezado.
      expect(sql).toContain("CASE WHEN al.estado = 'activa' THEN 0 ELSE 1 END ASC");
      // Las abiertas, la más próxima primero
      expect(sql).toContain(
        "CASE WHEN al.estado IN ('finalizada','cancelada') THEN NULL ELSE al.fecha_inicio END ASC"
      );
      // Entre las cerradas, la que se cerró más tarde primero (una cancelada
      // no tiene finalizado_at: cae en fecha_fin)
      expect(sql).toContain('COALESCE(al.finalizado_at, al.fecha_fin) DESC');
      // Desempate estable para que la paginación no baile
      expect(sql).toContain('al.id DESC');
    });
  });

  // ── getAsignacion ──────────────────────────────────────
  describe('getAsignacion', () => {
    it('returns asignacion completa', async () => {
      mockAsignacionCompleta();

      const req = mockReq({ params: { id: '1' }, user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] } });
      const res = mockRes();
      await getAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 404 when not found', async () => {
      query.mockResolvedValueOnce([[]]); // getAsignacionCompleta returns null
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '999' }, user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    describe('fotos de inicio subidas tarde', () => {
      const ADMIN = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] };
      const INICIO = new Date('2026-09-25T06:00:00Z');
      const aLos = (min, seg = 0) => new Date(INICIO.getTime() + min * 60000 + seg * 1000);

      async function leer(overrides) {
        mockAsignacionCompleta(overrides);
        const res = mockRes();
        await getAsignacion(mockReq({ params: { id: '1' }, user: ADMIN }), res, mockNext());
        return res._json.data;
      }

      it('marca las que llegan más de 30 min después de «Inicio de la asignación»', async () => {
        const data = await leer({
          inicio_real_at: INICIO,
          evidencias: [
            { id: 1, tipo_imagen: 'frontal', momento: 'inicio', uploaded_at: aLos(5) },
            { id: 2, tipo_imagen: 'trasera', momento: 'inicio', uploaded_at: aLos(30) },
            { id: 3, tipo_imagen: 'cuentakilometros', momento: 'inicio', uploaded_at: aLos(95) },
            { id: 4, tipo_imagen: 'frontal', momento: 'fin', uploaded_at: aLos(300) },
          ],
        });
        const [a, b, c, fin] = data.evidencias;
        expect(a).toMatchObject({ retraso_min: 5, tardia: false });
        // Justo 30 min no es «más de 30»
        expect(b).toMatchObject({ retraso_min: 30, tardia: false });
        expect(c).toMatchObject({ retraso_min: 95, tardia: true });
        // Las de fin no se marcan: que lleguen tarde es lo normal
        expect(fin.tardia).toBeUndefined();
        expect(data.fotos_inicio_tarde).toEqual({ fotos: 1, max_retraso_min: 95, umbral_min: 30 });
      });

      it('30 min y unos segundos ya es tarde (mismo corte que el listado)', async () => {
        const data = await leer({
          inicio_real_at: INICIO,
          evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio', uploaded_at: aLos(30, 20) }],
        });
        expect(data.evidencias[0]).toMatchObject({ retraso_min: 30, tardia: true });
        expect(data.fotos_inicio_tarde.fotos).toBe(1);
      });

      it('sin retraso no hay resumen', async () => {
        const data = await leer({
          inicio_real_at: INICIO,
          evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio', uploaded_at: aLos(2) }],
        });
        expect(data.fotos_inicio_tarde).toBeNull();
      });

      it('sin «Inicio de la asignación» no hay referencia y no se marca', async () => {
        const data = await leer({
          inicio_real_at: null,
          evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio', uploaded_at: aLos(500) }],
        });
        expect(data.evidencias[0]).toMatchObject({ retraso_min: null, tardia: false });
        expect(data.fotos_inicio_tarde).toBeNull();
      });

      it('lee las horas de BD como UTC aunque lleguen en texto', async () => {
        const data = await leer({
          inicio_real_at: '2026-09-25 06:00:00',
          evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio', uploaded_at: '2026-09-25 06:45:00' }],
        });
        expect(data.evidencias[0]).toMatchObject({ retraso_min: 45, tardia: true });
      });
    });

    // Fin del evento pegado al cierre o sin pulsar (2026-10-11): para que lo
    // revise la oficina (admin, gestor, superadmin), nunca un coordinador ni
    // quien va en la ambulancia.
    describe('revisión del fin del evento', () => {
      const ADMIN = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos', 'revisar_fin_evento'] };
      const FIN = new Date('2026-10-11T18:00:00Z');
      const cierreA = (min, seg = 0) => new Date(FIN.getTime() + min * 60000 + seg * 1000);

      async function leer(overrides, user = ADMIN) {
        mockAsignacionCompleta({ estado: 'finalizada', fin_servicio_at: FIN, ...overrides });
        const res = mockRes();
        await getAsignacion(mockReq({ params: { id: '1' }, user }), res, mockNext());
        return res._json.data;
      }

      it('marca un cierre a 15 min o menos del fin del evento', async () => {
        expect((await leer({ finalizado_at: cierreA(4) })).revisar_fin_evento)
          .toEqual({ motivo: 'pegado', minutos: 4, umbral_min: 15 });
        // 15 justos todavía es «15 min máximo»
        expect((await leer({ finalizado_at: cierreA(15) })).revisar_fin_evento)
          .toEqual({ motivo: 'pegado', minutos: 15, umbral_min: 15 });
      });

      // Solo personal (v43): sin vuelta a base, cerrar justo tras el evento es
      // lo normal. Lo que sí sigue: el fin del evento sin pulsar.
      it('una de solo personal no se marca «pegado», pero sí «sin_fin»', async () => {
        const sinAmb = { solo_personal: 1, vehicle_id: null, matricula: null, vehiculo_alias: null };
        expect((await leer({ ...sinAmb, finalizado_at: cierreA(1) })).revisar_fin_evento).toBeNull();
        // Sin fotos no hay consulta de progreso: su respuesta encolada sobra
        query.mockReset();
        const sinFin = await leer({ ...sinAmb, fin_servicio_at: null,
          inicio_real_at: new Date('2026-10-11T08:00:00Z'), finalizado_at: cierreA(2) });
        expect(sinFin.revisar_fin_evento).toEqual({ motivo: 'sin_fin', umbral_min: 15 });
      });

      it('en SQL (listado, «A revisar» e informe), la misma regla', () => {
        const { SQL_REVISAR_FIN_EVENTO } = require('../../../services/revisionFinEvento.service');
        // Las dos ramas de «pegado» (evento y jornadas) excluyen las de solo personal
        expect(SQL_REVISAR_FIN_EVENTO.match(/al\.solo_personal = 0\s+AND al\.finalizado_at <=/g)).toHaveLength(2);
        expect(SQL_REVISAR_FIN_EVENTO.match(/THEN 'pegado'/g)).toHaveLength(2);
      });

      it('15 min y unos segundos ya no (mismo corte que el listado)', async () => {
        expect((await leer({ finalizado_at: cierreA(15, 20) })).revisar_fin_evento).toBeNull();
        expect((await leer({ finalizado_at: cierreA(50) })).revisar_fin_evento).toBeNull();
      });

      it('marca la finalizada sin «Fin evento/servicio»', async () => {
        const data = await leer({ fin_servicio_at: null, inicio_real_at: new Date('2026-10-11T08:00:00Z'), finalizado_at: cierreA(2) });
        expect(data.revisar_fin_evento).toEqual({ motivo: 'sin_fin', umbral_min: 15 });
        // Sin inicio real cuenta la hora del cierre
        expect((await leer({ fin_servicio_at: null, finalizado_at: cierreA(2) })).revisar_fin_evento)
          .toEqual({ motivo: 'sin_fin', umbral_min: 15 });
      });

      it('no exige el botón a las iniciadas antes de que existiera (3-oct, hora española)', async () => {
        const antes = await leer({ fin_servicio_at: null,
          inicio_real_at: '2026-10-02 21:59:00', finalizado_at: '2026-10-03 06:00:00' });
        expect(antes.revisar_fin_evento).toBeNull();
        const desde = await leer({ fin_servicio_at: null,
          inicio_real_at: '2026-10-02 22:00:00', finalizado_at: '2026-10-03 06:00:00' });
        expect(desde.revisar_fin_evento.motivo).toBe('sin_fin');
      });

      it('sin cerrar no hay nada que revisar', async () => {
        expect((await leer({ estado: 'activa', finalizado_at: null })).revisar_fin_evento).toBeNull();
        expect((await leer({ estado: 'activa', fin_servicio_at: null, finalizado_at: null })).revisar_fin_evento).toBeNull();
      });

      it('lee las horas de BD como UTC aunque lleguen en texto', async () => {
        const data = await leer({ fin_servicio_at: '2026-10-11 18:00:00', finalizado_at: '2026-10-11 18:09:00' });
        expect(data.revisar_fin_evento).toEqual({ motivo: 'pegado', minutos: 9, umbral_min: 15 });
      });

      it('la ven gestor y superadmin', async () => {
        for (const roles of [['gestor'], ['superadmin']]) {
          const data = await leer({ finalizado_at: cierreA(3) }, { id: 1, roles, permissions: ['manage_trabajos', 'revisar_fin_evento'] });
          expect(data.revisar_fin_evento.motivo).toBe('pegado');
        }
      });

      it('no llega a quien va en la ambulancia, aunque sea admin', async () => {
        const data = await leer({
          user_id: 2, finalizado_at: cierreA(3),
          miembros: [{ user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 1, rol: 'personal', orden: 1 }],
        });
        expect(data).not.toHaveProperty('revisar_fin_evento');
      });

      it('no llega al técnico responsable', async () => {
        const data = await leer({ user_id: 2, finalizado_at: cierreA(3) },
          { id: 2, roles: ['tecnico'], permissions: [] });
        expect(data).not.toHaveProperty('revisar_fin_evento');
      });

      it('va por el permiso revisar_fin_evento: MANAGE_TRABAJOS solo no la ve', async () => {
        const data = await leer({ finalizado_at: cierreA(3) },
          { id: 1, roles: ['tecnico'], permissions: ['manage_trabajos'] });
        expect(data).not.toHaveProperty('revisar_fin_evento');
      });
    });

    it('incluye las incidencias registradas en la asignación', async () => {
      query.mockResolvedValueOnce([[{
        id: 1, vehicle_id: 3, user_id: 9, estado: 'activa',
        matricula: '9864JSF', responsable_nombre: 'J Lopez', responsable_username: 'jlopez',
      }]]);                                // main query
      query.mockResolvedValueOnce([[{ user_id: 9, rol: 'responsable', orden: 0 }]]); // miembros
      query.mockResolvedValueOnce([[]]);   // evidencias
      query.mockResolvedValueOnce([[{     // incidencias
        id: 20, tipo: 'dano_exterior', gravedad: 'leve',
        descripcion: 'Golpe en el paragolpes', estado: 'pendiente',
        created_at: new Date(), resuelto_at: null,
        responsable_user_id: 9, responsable_nombre: 'Jose', responsable_apellidos: 'Lopez',
        reporter_id: 9, reporter_nombre: 'Jose', reporter_apellidos: 'Lopez',
        resolutor_id: null,
      }]]);
      query.mockResolvedValueOnce([[{     // comentarios de esas incidencias
        id: 5, incidencia_id: 20, comentario: 'Revisado en taller', created_at: new Date(),
        autor_id: 1, autor_nombre: 'Admin', autor_apellidos: 'User',
      }]]);
      query.mockResolvedValueOnce([[]]);   // getProgreso

      const req = mockReq({ params: { id: '1' }, user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] } });
      const res = mockRes();
      await getAsignacion(req, res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.incidencias).toHaveLength(1);
      expect(res._json.data.incidencias[0]).toMatchObject({
        id: 20,
        descripcion: 'Golpe en el paragolpes',
        responsable:   { id: 9, nombre: 'Jose', apellidos: 'Lopez' },
        reportado_por: { id: 9, nombre: 'Jose', apellidos: 'Lopez' },
        resuelto_por:  null,
      });
      // Los comentarios evitan tener que dar de alta otra incidencia para
      // aportar la versión del administrador.
      expect(res._json.data.incidencias[0].comentarios).toEqual([
        expect.objectContaining({
          id: 5,
          comentario: 'Revisado en taller',
          autor: { id: 1, nombre: 'Admin', apellidos: 'User' },
        }),
      ]);
    });

    it('returns 403 for operacional accessing another user asignacion', async () => {
      // asig.user_id = 2, req.user.id = 5, no manage permission
      mockAsignacionCompleta({ user_id: 2 });

      const req = mockReq({
        params: { id: '1' },
        user: { id: 5, roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await getAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  // ── createAsignacion ───────────────────────────────────
  describe('createAsignacion', () => {
    it('creates asignacion', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]); // vehicle exists
      query.mockResolvedValueOnce([[{ id: 2 }]]); // user exists
      query.mockResolvedValueOnce([{ insertId: 5 }]); // insert
      query.mockResolvedValueOnce([]); // DELETE miembros
      query.mockResolvedValueOnce([]); // INSERT miembros
      query.mockResolvedValueOnce([]); // UPDATE user_id principal
      mockAsignacionCompleta({ id: 5 }); // getAsignacionCompleta
      query.mockResolvedValueOnce([[]]); // solapes
      query.mockResolvedValueOnce([[]]); // ambulancia ocupada

      const req = mockReq({
        body: { vehicle_id: 1, user_id: 2, fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
        user: { id: 1 },
      });
      const res = mockRes();
      await createAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('returns 404 for missing vehicle', async () => {
      query.mockResolvedValueOnce([[]]); // not found
      const res = mockRes();
      await createAsignacion(mockReq({
        body: { vehicle_id: 999, user_id: 2, fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
        user: { id: 1 },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 404 when user not found', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]); // vehicle found
      query.mockResolvedValueOnce([[]]); // user not found
      const res = mockRes();
      await createAsignacion(mockReq({
        body: { vehicle_id: 1, user_id: 999, fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
        user: { id: 1 },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 400 when fecha_fin <= fecha_inicio', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]); // vehicle found
      query.mockResolvedValueOnce([[{ id: 2 }]]); // user found
      const res = mockRes();
      await createAsignacion(mockReq({
        body: { vehicle_id: 1, user_id: 2, fecha_inicio: '2026-04-15T20:00', fecha_fin: '2026-04-15T08:00' },
        user: { id: 1 },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });
  });

  // ── buscarSolapes en hora española ─────────────────────
  // createAsignacion pasa los textos del body (UTC sin zona). Con TZ Madrid,
  // new Date() los desplazaba 2 h y los solapes se buscaban con desfase.
  describe('solapes con el proceso en hora española', () => {
    const tzOriginal = process.env.TZ;
    beforeAll(() => { process.env.TZ = 'Europe/Madrid'; });
    afterAll(() => { process.env.TZ = tzOriginal; });

    it('busca los solapes con las horas UTC que se guardan', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]);  // vehículo
      query.mockResolvedValueOnce([[{ id: 2 }]]);  // usuarios válidos
      query.mockResolvedValue([[]]);
      transaction.mockImplementationOnce(async () => 1);
      await createAsignacion(mockReq({
        body: { vehicle_id: 1, responsables: [2], fecha_inicio: '2026-07-15T08:00', fecha_fin: '2026-07-15T16:00' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), mockRes(), mockNext());

      const sol = query.mock.calls.find(([sql]) => sql.includes('FROM asignacion_usuarios au'));
      const [fin, inicio] = sol[1].slice(-2);
      expect(fin.toISOString()).toBe('2026-07-15T16:00:00.000Z');
      expect(inicio.toISOString()).toBe('2026-07-15T08:00:00.000Z');
    });
  });

  // ── updateAsignacion ───────────────────────────────────
  describe('updateAsignacion', () => {
    it('updates asignacion fields', async () => {
      mockAsignacionCompleta({ estado: 'programada' }); // fetch existing
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'programada' }); // fetch updated
      query.mockResolvedValueOnce([[]]); // solapes

      const req = mockReq({
        params: { id: '1' },
        body: { notas: 'Updated' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await updateAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    // Las notas no van por COALESCE: tras la marca del aviso, tres COALESCE y
    // los tres de km_inicio, un parámetro es la bandera "vienen notas" y el
    // siguiente el valor.
    const paramsNotas = () => {
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      expect(upd[0]).toContain('notas        = IF(?, ?, notas)');
      return upd[1].slice(7, 9);
    };
    // [bandera «cambia el vehículo», km si cambia, km si no] de km_inicio.
    const paramsKm = () => {
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      return upd[1].slice(4, 7);
    };
    const ADMIN = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] };

    it('cambiar la hora prevista limpia la marca del aviso «sin iniciar» (y va la primera del SET)', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValueOnce([]); // UPDATE
      query.mockResolvedValueOnce([{ affectedRows: 1 }]); // vuelve a programada (hora futura)
      mockAsignacionCompleta({ estado: 'programada' });
      query.mockResolvedValueOnce([[]]); // solapes

      await updateAsignacion(mockReq({ params: { id: '1' }, body: { fecha_inicio: '2030-01-01 09:00:00' }, user: ADMIN }),
        mockRes(), mockNext());

      const [sql, params] = query.mock.calls.find(([q]) => q.includes('UPDATE asignaciones_libres SET'));
      // MySQL aplica el SET de izquierda a derecha: detrás de `fecha_inicio = …`
      // la comparación vería ya el valor nuevo y nunca limpiaría la marca.
      expect(sql.indexOf('aviso_sin_iniciar_at = IF(? <> fecha_inicio'))
        .toBeLessThan(sql.indexOf('fecha_inicio = COALESCE'));
      expect(params[0]).toBe('2030-01-01 09:00:00');
    });

    // ── Volver a programada (2026-10-16, TRB-2026-0040) ──────
    describe('volver a programada', () => {
      const FUTURA = '2030-01-01 09:00:00';
      const vuelta = () => query.mock.calls.find(([q]) => q.includes("SET estado = 'programada'"));
      const editar = async (body, existente = {}, vuelve = { affectedRows: 1 }) => {
        mockAsignacionCompleta({ estado: 'activa', ...existente });
        query.mockResolvedValueOnce([]);                       // UPDATE principal
        if (vuelve) query.mockResolvedValueOnce([vuelve]);     // UPDATE de la vuelta
        mockAsignacionCompleta({ estado: vuelve?.affectedRows ? 'programada' : 'activa' });
        query.mockResolvedValue([[]]);   // solapes y, si cambian las fechas, ambulancia ocupada
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body, user: ADMIN }), res, mockNext());
        return res;
      };

      it('mover la hora mira los botiquines de la ambulancia; si uno queda pisando otra, 409 y se deshace', async () => {
        botiquinesSrv.botiquinOcupadoTrasMover.mockResolvedValueOnce('El botiquín «Carreras» ya va: En UVI-07 · TRB-2026-0130, 21/12 08:00–13:00');
        const res = await editar({ fecha_inicio: FUTURA });
        expect(botiquinesSrv.botiquinOcupadoTrasMover).toHaveBeenCalledWith(expect.anything(), [1]);
        expect(res.status).toHaveBeenCalledWith(409);
        expect(res._json.message).toMatch(/Carreras.*ya va/);
      });

      it('una edición sin cambio de horas no mira los botiquines', async () => {
        await editar({ notas: 'otra cosa' });
        expect(botiquinesSrv.botiquinOcupadoTrasMover).not.toHaveBeenCalled();
      });

      it('una activa sin empezar vuelve sola al moverle el inicio al futuro', async () => {
        const res = await editar({ fecha_inicio: FUTURA });
        expect(res.status).toHaveBeenCalledWith(200);
        const [sql, params] = vuelta();
        // Con su propio candado: sin empezar y con la hora (ya guardada) por venir
        expect(sql).toContain("WHERE id = ? AND estado = 'activa' AND fecha_inicio > ?");
        expect(sql).toContain('inicio_real_at IS NULL');
        expect(sql).toContain('NOT EXISTS (SELECT 1 FROM vehicle_images');
        expect(sql).toContain('aviso_sin_iniciar_at = NULL');
        expect(params[0]).toBe(1);
        expect(params[1]).toBeInstanceOf(Date);
        expect(res._json.data.vuelta_a_programada).toBe(true);
        // El UPDATE principal no toca el estado: va aparte
        const [, p] = query.mock.calls.find(([q]) => q.includes('UPDATE asignaciones_libres SET'));
        expect(p[9]).toBeNull();
      });

      it('si la hora no cambia (el formulario la manda en todo PUT), editar no la devuelve', async () => {
        const futura = new Date(Date.now() + 86400000);
        futura.setUTCSeconds(0, 0);
        const res = await editar({ notas: 'otra cosa', fecha_inicio: futura.toISOString().slice(0, 16) },
          { fecha_inicio: futura }, null);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(vuelta()).toBeUndefined();
      });

      it('con la hora a menos de 2 minutos no la devuelve (el cron la reactivaría en el acto)', async () => {
        const enUnMinuto = new Date(Date.now() + 60000).toISOString().slice(0, 16);
        const res = await editar({ fecha_inicio: enUnMinuto }, {}, null);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(vuelta()).toBeUndefined();
      });

      it('el WHERE de la vuelta usa el mismo margen: ahora + 2 min', async () => {
        await editar({ fecha_inicio: FUTURA });
        const [, params] = vuelta();
        expect(params[1].getTime() - Date.now()).toBeGreaterThan(110000);
      });

      it('con el servicio empezado, mover la hora no la devuelve', async () => {
        const res = await editar({ fecha_inicio: FUTURA }, { inicio_real_at: new Date(INSTANTE_MOCK) }, null);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(vuelta()).toBeUndefined();
        expect(res._json.data.vuelta_a_programada).toBe(false);
      });

      it('con una foto subida, tampoco', async () => {
        const res = await editar({ fecha_inicio: FUTURA },
          { evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio' }] }, null);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(vuelta()).toBeUndefined();
      });

      it('moverla a otra hora ya pasada no la devuelve (el cron la volvería a activar)', async () => {
        const res = await editar({ fecha_inicio: '2020-01-01 09:00:00' }, {}, null);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(vuelta()).toBeUndefined();
      });

      it('pedida a mano con la hora pasada: 400 que dice cuál y a qué hora', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_inicio: new Date('2026-10-16T10:55:00Z') });
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body: { estado: 'programada' }, user: ADMIN }),
          res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toContain('AMB-1 (ABC1234), el 16/10 12:55');
        expect(res._json.message).toContain('hora de inicio futura');
      });

      it('pedida a mano con el servicio empezado: 400 (antes el PUT lo aceptaba sin mirar)', async () => {
        mockAsignacionCompleta({ estado: 'activa', inicio_real_at: new Date(INSTANTE_MOCK) });
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body: { estado: 'programada', fecha_inicio: FUTURA },
          user: ADMIN }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toContain('ya ha empezado');
        expect(query.mock.calls.some(([q]) => q.includes('UPDATE asignaciones_libres'))).toBe(false);
      });

      it('pedida a mano y el técnico la inicia en medio: 409', async () => {
        mockAsignacionCompleta({ estado: 'activa' });
        query.mockResolvedValueOnce([]);                     // UPDATE principal
        query.mockResolvedValueOnce([{ affectedRows: 0 }]);  // la vuelta ya no encaja
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body: { estado: 'programada', fecha_inicio: FUTURA },
          user: ADMIN }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(409);
      });

      it('con trabajo, la vuelta re-sincroniza el estado del trabajo', async () => {
        // Por SQL y no por orden: con trabajo, la ficha pide además sus coordinadores
        let vuelta_hecha = false;
        query.mockImplementation(async (sql) => {
          if (sql.startsWith('SELECT al.*')) {
            return [[{ id: 1, vehicle_id: 1, user_id: 2, trabajo_id: 40, trabajo_identificador: 'TRB-2026-0040',
              estado: vuelta_hecha ? 'programada' : 'activa', matricula: 'ABC1234', vehiculo_alias: 'AMB-1',
              fecha_inicio: new Date(INSTANTE_MOCK), fecha_fin: new Date(INSTANTE_MOCK + 86400000) }]];
          }
          if (sql.includes("SET estado = 'programada'")) { vuelta_hecha = true; return [{ affectedRows: 1 }]; }
          if (sql.includes('FROM asignaciones_libres WHERE trabajo_id')) return [[{ estado: 'programada', borrada: 0 }]];
          if (sql.includes('SELECT au.user_id')) return [[{ user_id: 2, rol: 'responsable', orden: 0 }]];
          if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }];
          return [[]];
        });
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body: { fecha_inicio: FUTURA }, user: ADMIN }),
          res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        const sync = query.mock.calls.find(([q]) => q.includes('UPDATE trabajos SET estado'));
        expect(sync[1]).toEqual(['programado', 40, 'programado']);
      });
    });

    it('sin fecha_inicio en el body la marca del aviso no se toca', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValueOnce([]);
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValueOnce([[]]);

      await updateAsignacion(mockReq({ params: { id: '1' }, body: { notas: 'x' }, user: ADMIN }),
        mockRes(), mockNext());

      const [, params] = query.mock.calls.find(([q]) => q.includes('UPDATE asignaciones_libres SET'));
      expect(params[0]).toBeNull();   // NULL <> x es NULL → IF conserva la marca
    });

    it('vaciar las notas las borra (antes un null las conservaba)', async () => {
      mockAsignacionCompleta({ estado: 'activa', notas: 'viejas' });
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'activa' }); // recarga
      query.mockResolvedValue([[]]); // solapes
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { notas: null }, user: ADMIN }),
        res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(paramsNotas()).toEqual([1, null]);
    });

    it('unas notas solo con espacios cuentan como vacías', async () => {
      mockAsignacionCompleta({ estado: 'activa', notas: 'viejas' });
      query.mockResolvedValueOnce([]);
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValue([[]]);
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { notas: '   ' }, user: ADMIN }),
        mockRes(), mockNext());
      expect(paramsNotas()).toEqual([1, null]);
    });

    it('si no vienen notas, se conservan', async () => {
      mockAsignacionCompleta({ estado: 'activa', notas: 'viejas' });
      query.mockResolvedValueOnce([]);
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValue([[]]);
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { fecha_fin: '2030-01-01T10:00:00Z' }, user: ADMIN }),
        mockRes(), mockNext());
      expect(paramsNotas()).toEqual([0, null]);
    });

    it('en una activa con las fotos de inicio subidas deja cambiar responsable, personal y notas', async () => {
      mockAsignacionCompleta({
        estado: 'activa', user_id: 2, inicio_real_at: new Date(),
        evidencias: [{ id: 9, tipo_imagen: 'delantera', momento: 'inicio' }],
      });
      query.mockResolvedValueOnce([[{ id: 1 }]]);            // el vehículo existe (es el mismo)
      query.mockResolvedValueOnce([[{ id: 3 }, { id: 4 }]]); // usuariosNoValidos: 3 y 4 existen
      query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
      query.mockResolvedValueOnce([]); // DELETE asignacion_usuarios
      query.mockResolvedValueOnce([]); // INSERT asignacion_usuarios
      query.mockResolvedValueOnce([]); // UPDATE user_id (principal)
      mockAsignacionCompleta({
        estado: 'activa', user_id: 3,
        miembros: [{ user_id: 3, rol: 'responsable', orden: 0 }, { user_id: 4, rol: 'personal', orden: 0 }],
      });
      query.mockResolvedValue([[]]); // solapes
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' },
        body: { vehicle_id: 1, responsables: [3], personal: [4], notas: 'Cambio de turno' },
        user: ADMIN,
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(paramsNotas()).toEqual([1, 'Cambio de turno']);
      const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO asignacion_usuarios'));
      expect(insert[1]).toEqual([1, 3, 'responsable', 0, 1, 4, 'personal', 0]);
    });

    it('audita la edición con el antes y el después, notas incluidas', async () => {
      const { logAudit } = require('../../../services/auditoria.service');
      mockAsignacionCompleta({ estado: 'activa', notas: 'viejas' });
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'activa', notas: null }); // recarga
      query.mockResolvedValue([[]]);
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { notas: '' }, user: ADMIN }),
        mockRes(), mockNext());

      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'update_asignacion',
        details: { vehiculo: 'ABC1234', cambios: { notas: { antes: 'viejas', despues: null } } },
      }));
    });

    it('una edición que no cambia nada no deja rastro en auditoría', async () => {
      const { logAudit } = require('../../../services/auditoria.service');
      const fijas = { estado: 'activa', notas: 'igual', fecha_inicio: new Date('2026-09-25T06:00:00Z'),
        fecha_fin: new Date('2026-09-25T14:00:00Z') };
      mockAsignacionCompleta(fijas);
      query.mockResolvedValueOnce([]);
      mockAsignacionCompleta(fijas);
      query.mockResolvedValue([[]]);
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { notas: 'igual' }, user: ADMIN }),
        mockRes(), mockNext());
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('returns 400 for finalizada', async () => {
      mockAsignacionCompleta({ estado: 'finalizada' });
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' }, body: { notas: 'X' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 404 when asignacion not found', async () => {
      query.mockResolvedValueOnce([[]]); // getAsignacionCompleta returns null
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '999' }, body: { notas: 'X' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 400 for cancelada asignacion', async () => {
      mockAsignacionCompleta({ estado: 'cancelada' });
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' }, body: { notas: 'X' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 400 for invalid estado (finalizada via update)', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' }, body: { estado: 'finalizada' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('validates vehicle_id change while programada and without evidence', async () => {
      mockAsignacionCompleta({ estado: 'programada', vehicle_id: 1 });
      query.mockResolvedValueOnce([[{ id: 2 }]]); // vehicle found
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'programada', vehicle_id: 2 });
      query.mockResolvedValueOnce([[]]); // solapes
      query.mockResolvedValueOnce([[]]); // ambulancia ocupada

      const req = mockReq({
        params: { id: '1' },
        body: { vehicle_id: 2 },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await updateAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    // Reasignar el vehículo una vez hay evidencia deja fotos del vehículo
    // viejo "completando" la tanda del nuevo (getProgreso cuenta por
    // asignación, no por vehículo) — así que el candado va por la evidencia,
    // no por el estado: una activa sin fotos sí se puede cambiar.
    describe('cambio de vehículo con la asignación activa y sin fotos', () => {
      const cambiar = async ({ body = { vehicle_id: 2 }, update = [{ affectedRows: 1 }], despues = {} } = {}) => {
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1, km_inicio: 10000, inicio_real_at: new Date() });
        query.mockResolvedValueOnce([[{ id: 2 }]]); // vehicle found
        query.mockResolvedValueOnce(update);        // UPDATE
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 2, km_inicio: null,
          matricula: 'XYZ9876', vehiculo_alias: 'AMB-2', ...despues });
        query.mockResolvedValue([[]]); // solapes
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body, user: ADMIN }), res, mockNext());
        return res;
      };

      it('lo deja cambiar', async () => {
        const res = await cambiar();
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('el UPDATE repite el candado de evidencia para la carrera con la primera foto', async () => {
        await cambiar();
        const [sql, params] = query.mock.calls.find(([q]) => q.includes('UPDATE asignaciones_libres SET'));
        expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM vehicle_images\s+WHERE asignacion_id = asignaciones_libres\.id\)/);
        expect(sql).toMatch(/NOT EXISTS \(SELECT 1 FROM vehicle_incidencias WHERE asignacion_id = asignaciones_libres\.id\)/);
        expect(params[params.length - 1]).toBe(1);
      });

      it('si entre medias se subió la primera foto, 409 y no toca los miembros', async () => {
        const res = await cambiar({
          body: { vehicle_id: 2, responsables: [2] }, update: [{ affectedRows: 0 }],
        });
        expect(res.status).toHaveBeenCalledWith(409);
        expect(query.mock.calls.some(([q]) => /(DELETE FROM|INSERT INTO) asignacion_usuarios/.test(q))).toBe(false);
        expect(avisos.avisarCambioVehiculo).not.toHaveBeenCalled();
      });

      it('descarta los km de inicio de la ambulancia anterior', async () => {
        await cambiar();
        expect(paramsKm()).toEqual([1, null, null]);
      });

      it('se queda con los km que vengan en la misma edición', async () => {
        await cambiar({ body: { vehicle_id: 2, km_inicio: 80500 } });
        expect(paramsKm()).toEqual([1, 80500, 80500]);
      });

      it('avisa del cambio a quien ya iba, con la ambulancia anterior', async () => {
        await cambiar();
        expect(avisos.avisarCambioVehiculo).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1, vehiculo_alias: 'AMB-2' }),
          [2],
          expect.objectContaining({ anterior: expect.objectContaining({ vehiculo_alias: 'AMB-1' }), cambiadoPor: 1 }),
        );
      });

      it('quien entra en la misma edición recibe el «nuevo servicio», no el cambio', async () => {
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1 });
        query.mockResolvedValueOnce([[{ id: 2 }]]);       // vehicle found
        query.mockResolvedValueOnce([[{ id: 3 }]]);       // usuariosNoValidos
        query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE
        query.mockResolvedValueOnce([]); // DELETE asignacion_usuarios
        query.mockResolvedValueOnce([]); // INSERT asignacion_usuarios
        query.mockResolvedValueOnce([]); // UPDATE user_id (principal)
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 2,
          miembros: [{ user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 3, rol: 'personal', orden: 0 }] });
        query.mockResolvedValue([[]]);
        await updateAsignacion(mockReq({ params: { id: '1' },
          body: { vehicle_id: 2, responsables: [2], personal: [3] }, user: ADMIN }), mockRes(), mockNext());
        expect(avisos.avisarCambioVehiculo).toHaveBeenCalledWith(expect.anything(), [2], expect.anything());
        expect(avisos.avisarAsignacionNueva).toHaveBeenCalledWith(expect.anything(), [3], expect.anything());
      });

      it('sin cambio de vehículo ni avisa ni toca los km', async () => {
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1 });
        query.mockResolvedValueOnce([[{ id: 1 }]]);
        query.mockResolvedValueOnce([]);
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1 });
        query.mockResolvedValue([[]]);
        await updateAsignacion(mockReq({ params: { id: '1' }, body: { vehicle_id: 1 }, user: ADMIN }),
          mockRes(), mockNext());
        expect(paramsKm()).toEqual([0, null, null]);
        expect(avisos.avisarCambioVehiculo).not.toHaveBeenCalled();
      });
    });

    it('blocks vehicle_id change on an activa once there is a photo', async () => {
      mockAsignacionCompleta({
        estado: 'activa', vehicle_id: 1,
        evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio' }],
      });
      query.mockResolvedValueOnce([[{ id: 2 }]]); // vehicle found
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { vehicle_id: 2 }, user: ADMIN }),
        res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('blocks vehicle_id change when evidence already exists, even if programada', async () => {
      mockAsignacionCompleta({
        estado: 'programada', vehicle_id: 1,
        evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio' }],
      });
      query.mockResolvedValueOnce([[{ id: 2 }]]); // vehicle found

      const req = mockReq({
        params: { id: '1' },
        body: { vehicle_id: 2 },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await updateAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('blocks vehicle_id change when there is already an incidencia, even if programada and without photos', async () => {
      mockAsignacionCompleta({
        estado: 'programada', vehicle_id: 1,
        incidencias: [{ id: 1, tipo: 'mecanico', gravedad: 'leve', descripcion: 'Ruido en el motor', estado: 'pendiente' }],
      });
      query.mockResolvedValueOnce([[{ id: 2 }]]); // vehicle found

      const req = mockReq({
        params: { id: '1' },
        body: { vehicle_id: 2 },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await updateAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('allows update without changing vehicle_id regardless of estado/evidence', async () => {
      mockAsignacionCompleta({
        estado: 'activa', vehicle_id: 1,
        evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio' }],
      });
      query.mockResolvedValueOnce([[{ id: 1 }]]); // vehicle found (same id, still validated)
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1 });
      query.mockResolvedValueOnce([[]]); // solapes

      const req = mockReq({
        params: { id: '1' },
        body: { vehicle_id: 1, notas: 'sin cambiar vehículo' },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await updateAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('validates user_id change', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValueOnce([[{ id: 3 }]]); // user found
      query.mockResolvedValueOnce([]); // UPDATE
      query.mockResolvedValueOnce([]); // DELETE miembros
      query.mockResolvedValueOnce([]); // INSERT miembros
      query.mockResolvedValueOnce([]); // UPDATE user_id principal
      mockAsignacionCompleta({ estado: 'activa', user_id: 3 });
      query.mockResolvedValueOnce([[]]); // solapes

      const req = mockReq({
        params: { id: '1' },
        body: { user_id: 3 },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      });
      const res = mockRes();
      await updateAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ── deleteAsignacion ───────────────────────────────────
  describe('deleteAsignacion', () => {
    it('soft deletes', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'programada' }]]);
      query.mockResolvedValueOnce([]); // UPDATE

      const res = mockRes();
      await deleteAsignacion(mockReq({ params: { id: '1' }, user: { id: 1 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 404 when not found', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await deleteAsignacion(mockReq({ params: { id: '999' }, user: { id: 1 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  // ── activarAsignacion ──────────────────────────────────
  describe('activarAsignacion', () => {
    it('activates programada asignacion', async () => {
      mockAsignacionCompleta({ estado: 'programada' });
      query.mockResolvedValueOnce([[]]); // ambulanciaEnOtroServicio: libre
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'activa' });

      const req = mockReq({ params: { id: '1' }, user: { id: 2, roles: ['tecnico'], permissions: [] } });
      const res = mockRes();
      await activarAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('es idempotente: sella la hora aunque ya esté activa (200)', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValueOnce([[]]); // ambulanciaEnOtroServicio: libre
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'activa' });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '1' }, user: { id: 2, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 for finalizada/cancelada', async () => {
      mockAsignacionCompleta({ estado: 'finalizada' });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '1' }, user: { id: 2, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 404 when asignacion not found', async () => {
      query.mockResolvedValueOnce([[]]); // not found
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '999' }, user: { id: 2, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 403 for operacional accessing another user asignacion', async () => {
      // asig.user_id = 2, req.user.id = 99, no manage_trabajos
      mockAsignacionCompleta({ estado: 'programada', user_id: 2 });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '1' }, user: { id: 99, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    describe('no antes de media hora de la hora prevista', () => {
      const TECNICO = { id: 2, roles: ['tecnico'], permissions: [] };
      const enMinutos = (m) => new Date(Date.now() + m * 60000);

      it('400 si faltan más de 30 min, y no toca la fila', async () => {
        mockAsignacionCompleta({ estado: 'programada', fecha_inicio: enMinutos(31) });
        const res = mockRes();
        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toMatch(/a partir del \d{2}\/\d{2} \d{2}:\d{2}/);
        expect(query.mock.calls.some(([sql]) => /UPDATE asignaciones_libres/.test(sql))).toBe(false);
      });

      it('200 dentro de la media hora previa', async () => {
        mockAsignacionCompleta({ estado: 'programada', fecha_inicio: enMinutos(29) });
        query.mockResolvedValueOnce([[]]); // ambulanciaEnOtroServicio: libre
        query.mockResolvedValueOnce([]); // UPDATE
        mockAsignacionCompleta({ estado: 'activa' });
        const res = mockRes();
        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
      });

      it('también vale para gestión', async () => {
        mockAsignacionCompleta({ estado: 'programada', fecha_inicio: enMinutos(120) });
        const res = mockRes();
        const admin = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] };
        await activarAsignacion(mockReq({ params: { id: '1' }, user: admin }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
      });

      it('con la hora real ya sellada, repetir la pulsación no da error', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_inicio: enMinutos(120), inicio_real_at: new Date() });
        query.mockResolvedValueOnce([]); // UPDATE (COALESCE, no cambia nada)
        mockAsignacionCompleta({ estado: 'activa' });
        const res = mockRes();
        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
      });
    });

    describe('no con una ambulancia que está en otro servicio', () => {
      const TECNICO = { id: 2, roles: ['tecnico'], permissions: [] };
      const huboUpdate = () => query.mock.calls.some(([sql]) => /UPDATE asignaciones_libres/.test(sql));
      const consultaOtro = () => query.mock.calls.find(([sql]) => /al\.vehicle_id = \? AND al\.id <> \?/.test(sql));

      it('400 si la ambulancia está a la misma hora en otro trabajo, y no toca la fila', async () => {
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 16, vehiculo_alias: 'AMB-5' });
        query.mockResolvedValueOnce([[{
          id: 201, inicio_real_at: null,
          trabajo_identificador: 'TRB-2026-0007', trabajo_nombre: 'PARTIDO',
        }]]);
        const res = mockRes();
        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toMatch(/AMB-5 también está asignada a la misma hora en el trabajo TRB-2026-0007/);
        expect(huboUpdate()).toBe(false);
        expect(avisos.avisarAsignacionActivada).not.toHaveBeenCalled();
        // Misma ambulancia, otra fila, viva, y solape o en marcha sin cerrar
        const [sql, params] = consultaOtro();
        expect(sql).toContain("al.estado IN ('programada','activa')");
        expect(sql).toContain('al.deleted_at IS NULL');
        // «En marcha» solo hasta su fin previsto: una olvidada sin cerrar no bloquea
        expect(sql).toContain('al.inicio_real_at IS NOT NULL AND al.finalizado_at IS NULL AND al.fecha_fin > ?');
        expect(params.slice(0, 2)).toEqual([16, 1]);
        expect(params[2]).toBeInstanceOf(Date);
        // Solape: otra.fecha_inicio < esta.fecha_fin AND otra.fecha_fin > esta.fecha_inicio
        expect(params[3]).toEqual(new Date(INSTANTE_MOCK + 86400000));
        expect(params[4]).toEqual(new Date(INSTANTE_MOCK));
      });

      it('400 si la ambulancia ya está en marcha en otra asignación, también para gestión', async () => {
        mockAsignacionCompleta({ estado: 'programada', vehiculo_alias: 'AMB-3' });
        query.mockResolvedValueOnce([[{ id: 77, inicio_real_at: new Date(), trabajo_identificador: null }]]);
        const res = mockRes();
        const admin = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] };
        await activarAsignacion(mockReq({ params: { id: '1' }, user: admin }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toMatch(/AMB-3 ya está en marcha en la asignación #77/);
        expect(huboUpdate()).toBe(false);
      });

      it('con la hora real ya sellada no se mira (repetir la pulsación sigue valiendo)', async () => {
        mockAsignacionCompleta({ estado: 'activa', inicio_real_at: new Date() });
        query.mockResolvedValueOnce([]); // UPDATE (COALESCE)
        mockAsignacionCompleta({ estado: 'activa' });
        const res = mockRes();
        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        expect(consultaOtro()).toBeUndefined();
      });
    });
  });

  // ── registrarLlegada ───────────────────────────────────
  describe('registrarLlegada', () => {
    const TECNICO = { id: 2, roles: ['tecnico'], permissions: [] };
    const inicioCompleto = IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
    // Como mockAsignacionCompleta, pero con el servicio iniciado y getProgreso
    // devolviendo las fotos de inicio (completas o ninguna).
    function mockConInicio(overrides, completo = true) {
      query.mockResolvedValueOnce([[{
        id: 1, vehicle_id: 1, user_id: 2, estado: 'activa', inicio_real_at: new Date(),
        llegada_servicio_at: null, matricula: 'ABC1234', revision_material_exenta: 1, ...overrides,
      }]]);
      query.mockResolvedValueOnce([[{ user_id: 2, rol: 'responsable', orden: 0 }]]);
      query.mockResolvedValueOnce([[]]);                                // evidencias
      query.mockResolvedValueOnce([[]]);                                // incidencias
      query.mockResolvedValueOnce([completo ? inicioCompleto : []]);   // getProgreso
    }
    const huboUpdate = () => query.mock.calls.some(([sql]) => /SET llegada_servicio_at/.test(sql));

    it('sella la hora con las fotos de inicio completas (200) y audita', async () => {
      mockConInicio({});
      query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE
      mockConInicio({ llegada_servicio_at: new Date() });

      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => /SET llegada_servicio_at/.test(sql));
      expect(upd[0]).toContain('llegada_servicio_at IS NULL');
      expect(upd[1][0]).toBeInstanceOf(Date);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'arrive_asignacion' }));
      expect(avisos.avisarLlegadaEvento).toHaveBeenCalledTimes(1);
      expect(avisos.avisarLlegadaEvento).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    });

    it('si otra pulsación se adelantó (0 filas), no audita dos veces', async () => {
      mockConInicio({});
      query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      mockConInicio({ llegada_servicio_at: new Date() });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(logAudit).not.toHaveBeenCalled();
      expect(avisos.avisarLlegadaEvento).not.toHaveBeenCalled();
    });

    it('400 si faltan fotos de inicio, y no toca la fila', async () => {
      mockConInicio({}, false);
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/fotos de inicio/);
      expect(huboUpdate()).toBe(false);
    });

    it('400 si el servicio no se ha iniciado', async () => {
      mockConInicio({ estado: 'programada', inicio_real_at: null });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(huboUpdate()).toBe(false);
    });

    it('400 con mensaje propio en una asignación ya cerrada sin llegada', async () => {
      mockConInicio({ estado: 'finalizada' });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/finalizada/);
      expect(huboUpdate()).toBe(false);
    });

    it('ya registrada: 200 sin volver a sellar', async () => {
      mockConInicio({ estado: 'finalizada', llegada_servicio_at: new Date() });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(huboUpdate()).toBe(false);
      expect(avisos.avisarLlegadaEvento).not.toHaveBeenCalled();
    });

    it('403 para el personal', async () => {
      mockAsignacionCompleta({ inicio_real_at: new Date(), miembros: [
        { user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 5, rol: 'personal', orden: 0 },
      ] });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: { id: 5, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('404 si no existe', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '9' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  // ── registrarFinServicio ───────────────────────────────
  describe('registrarFinServicio', () => {
    const TECNICO = { id: 2, roles: ['tecnico'], permissions: [] };
    const inicioCompleto = IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
    function mockConLlegada(overrides) {
      query.mockResolvedValueOnce([[{
        id: 1, vehicle_id: 1, user_id: 2, estado: 'activa', inicio_real_at: new Date(),
        llegada_servicio_at: new Date(), fin_servicio_at: null, matricula: 'ABC1234', ...overrides,
      }]]);
      query.mockResolvedValueOnce([[{ user_id: 2, rol: 'responsable', orden: 0 }]]);
      query.mockResolvedValueOnce([[]]);                // evidencias
      query.mockResolvedValueOnce([[]]);                // incidencias
      query.mockResolvedValueOnce([inicioCompleto]);    // getProgreso
    }
    const huboUpdate = () => query.mock.calls.some(([sql]) => /SET fin_servicio_at/.test(sql));

    it('sella la hora tras la llegada (200) y audita', async () => {
      mockConLlegada({});
      query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE
      mockConLlegada({ fin_servicio_at: new Date() });

      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => /SET fin_servicio_at/.test(sql));
      expect(upd[0]).toContain('fin_servicio_at IS NULL');
      expect(upd[1][0]).toBeInstanceOf(Date);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'end_service_asignacion' }));
      expect(avisos.avisarFinEvento).toHaveBeenCalledTimes(1);
      expect(avisos.avisarFinEvento).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
    });

    it('si otra pulsación se adelantó (0 filas), no audita dos veces', async () => {
      mockConLlegada({});
      query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      mockConLlegada({ fin_servicio_at: new Date() });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(logAudit).not.toHaveBeenCalled();
      expect(avisos.avisarFinEvento).not.toHaveBeenCalled();
    });

    it('400 sin llegada registrada, y no toca la fila', async () => {
      mockConLlegada({ llegada_servicio_at: null });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/Inicio evento\/servicio/);
      expect(huboUpdate()).toBe(false);
    });

    it('400 con mensaje propio en una asignación ya cerrada sin fin del evento/servicio', async () => {
      mockConLlegada({ estado: 'finalizada' });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/fin del evento\/servicio .*finalizada/);
      expect(huboUpdate()).toBe(false);
    });

    it('gestión (manage_trabajos) puede sellarlo sin ser miembro', async () => {
      mockConLlegada({});
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      mockConLlegada({ fin_servicio_at: new Date() });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' },
        user: { id: 99, roles: ['gestor'], permissions: ['manage_trabajos'] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(huboUpdate()).toBe(true);
    });

    it('400 en una asignación cancelada', async () => {
      mockConLlegada({ estado: 'cancelada' });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/cancelada/);
      expect(huboUpdate()).toBe(false);
    });

    it('ya registrado: 200 sin volver a sellar', async () => {
      mockConLlegada({ estado: 'finalizada', fin_servicio_at: new Date() });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(huboUpdate()).toBe(false);
      expect(avisos.avisarFinEvento).not.toHaveBeenCalled();
    });

    it('antes de fecha_fin: 400 sin motivo, y no toca la fila', async () => {
      mockConLlegada({ fecha_fin: new Date(Date.now() + 3600000) });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, body: { motivo_fin: '   ' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/motivo/);
      expect(res._json.errors).toEqual([expect.objectContaining({ field: 'motivo_fin' })]);
      expect(huboUpdate()).toBe(false);
    });

    it('antes de fecha_fin: 400 con un motivo corto o de una letra repetida, y no toca la fila', async () => {
      for (const motivo_fin of ['Ok  ', 'aaaaa', 'a a a a a']) {
        query.mockReset();
        mockConLlegada({ fecha_fin: new Date(Date.now() + 3600000) });
        const res = mockRes();
        await registrarFinServicio(mockReq({ params: { id: '1' }, body: { motivo_fin }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.errors).toEqual([expect.objectContaining({ field: 'motivo_fin' })]);
        expect(huboUpdate()).toBe(false);
      }
    });

    it('antes de fecha_fin con motivo: lo guarda y lo audita', async () => {
      mockConLlegada({ fecha_fin: new Date(Date.now() + 3600000) });
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      mockConLlegada({ fin_servicio_at: new Date() });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, body: { motivo_fin: ' Paciente trasladado ' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => /SET fin_servicio_at/.test(sql));
      expect(upd[1][1]).toBe('Paciente trasladado');
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        details: expect.objectContaining({ anticipado: true, motivo_fin: 'Paciente trasladado' }),
      }));
    });

    it('pasada fecha_fin: no pide motivo y guarda NULL aunque llegue uno', async () => {
      mockConLlegada({ fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      mockConLlegada({ fin_servicio_at: new Date() });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, body: { motivo_fin: 'sobra' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => /SET fin_servicio_at/.test(sql));
      expect(upd[1][1]).toBeNull();
    });

    // v42: con evento en el trabajo, la hora prevista es su fin, no la vuelta
    // a base (el partido acaba a las 12:00 y la ambulancia vuelve a las 13:00)
    describe('con evento en el trabajo', () => {
      function bdConEvento(eventoFin) {
        query.mockImplementation(async (sql) => {
          if (sql.startsWith('SELECT al.*')) {
            return [[{ id: 1, vehicle_id: 1, user_id: 2, trabajo_id: 40, estado: 'activa',
              inicio_real_at: new Date(), llegada_servicio_at: new Date(), fin_servicio_at: null,
              matricula: 'ABC1234', fecha_fin: new Date(Date.now() + 3600000),
              trabajo_fecha_fin: new Date(Date.now() + 3600000), trabajo_evento_fin: eventoFin }]];
          }
          if (sql.includes('SELECT au.user_id')) return [[{ user_id: 2, rol: 'responsable', orden: 0 }]];
          if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }];
          return [[]];
        });
      }

      it('pasado el fin del evento no pide motivo, aunque la vuelta a base sea después', async () => {
        bdConEvento(new Date(Date.now() - 60000));
        const res = mockRes();
        await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        const upd = query.mock.calls.find(([sql]) => /SET fin_servicio_at/.test(sql));
        expect(upd[1][1]).toBeNull();
      });

      it('antes del fin del evento sí lo pide', async () => {
        bdConEvento(new Date(Date.now() + 60000));
        const res = mockRes();
        await registrarFinServicio(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.errors).toEqual([expect.objectContaining({ field: 'motivo_fin' })]);
      });
    });

    it('403 para el personal', async () => {
      mockAsignacionCompleta({ inicio_real_at: new Date(), llegada_servicio_at: new Date(), miembros: [
        { user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 5, rol: 'personal', orden: 0 },
      ] });
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '1' }, user: { id: 5, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('404 si no existe', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      await registrarFinServicio(mockReq({ params: { id: '9' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });
  });

  // ── finalizarAsignacion ────────────────────────────────
  describe('finalizarAsignacion', () => {
    it('finalizes with complete evidence', async () => {
      // getAsignacionCompleta (past fecha_fin)
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      // getProgreso (called inside finalizarAsignacion) — evidencias completas
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignación
      query.mockResolvedValueOnce([]); // UPDATE km del vehículo
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const req = mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await finalizarAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      // v48: «No» no deja nada pendiente de reponer
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      expect(upd[1][3]).toBe(0);
    });

    // v67: gasto por tandas durante el servicio. El texto del cierre se monta
    // con las tandas, leídas con la asignación ya bloqueada.
    describe('con gasto apuntado durante el servicio (v67)', () => {
      const cuerpo = (extra = {}) => ({ revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, ...extra });
      const tec = { id: 2, roles: ['tecnico'], permissions: [] };

      it.each([
        ['una app vieja (sin gasto_revisado)', {}, 400, /actualizarla/],
        ['sin marcar la casilla', { gasto_revisado: false }, 409, /He revisado/],
      ])('con tandas y %s, no cierra', async (_n, extra, status, msg) => {
        mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000), num_tandas_gasto: 2 });
        const res = mockRes();
        await finalizarAsignacion(mockReq({ params: { id: '1' }, body: cuerpo(extra), user: tec }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(status);
        expect(res.json.mock.calls[0][0].message).toMatch(msg);
      });

      it('monta material_usado con las tandas y, con medicación, siempre hay gasto', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000), num_tandas_gasto: 2 });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
        query.mockResolvedValueOnce([[{ id: 10, material: 'Se hace limpieza' }, { id: 11, material: null }]]); // tandas
        query.mockResolvedValueOnce([[{ id: 1, tanda_id: 11, lote_id: 30, nombre: 'ADRENALINA', caducidad: '2027-03-31', cantidad: 1 }]]);
        query.mockResolvedValueOnce([[]]); // líneas de botiquín (v68)
        query.mockResolvedValueOnce([]); // UPDATE asignación
        query.mockResolvedValueOnce([]); // UPDATE km del vehículo
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: cuerpo({ gasto_revisado: true, material_usado: 'lo que diga la app' }), user: tec,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        const tandas = query.mock.calls.find(([sql]) => sql.includes('FROM asignacion_gasto_tandas g\n'));
        expect(tandas[0]).toContain('FOR SHARE');
        const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
        expect(upd[1][2]).toBe('Se hace limpieza\nMedicación:\n1 × ADRENALINA (cad. 03/2027)');
        expect(upd[1][3]).toBe(1);
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
          action: 'finalize_asignacion', details: expect.objectContaining({ gasto_tandas: 2 }),
        }));
      });

      it('con solo tandas de botiquín, el texto de la ambulancia queda «Sin gasto» y no hay gasto', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000), num_tandas_gasto: 1 });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
        query.mockResolvedValueOnce([[{ id: 10, material: '3 gasas', botiquin_id: 4, botiquin_nombre: 'Carreras' }]]);
        query.mockResolvedValueOnce([[]]); // medicación
        query.mockResolvedValueOnce([[{ id: 1, tanda_id: 10, lote_id: 30, nombre: 'Gasas', caducidad: null, cantidad: 3 }]]);
        query.mockResolvedValueOnce([]); // UPDATE asignación
        query.mockResolvedValueOnce([]); // UPDATE km del vehículo
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: cuerpo({ gasto_revisado: true, material_usado: 'x' }), user: tec,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
        expect(upd[1][2]).toBe('Sin gasto de material');
        expect(upd[1][3]).toBe(0);
      });

      it('si alguien apuntó una tanda justo antes del «No», 409 y no cierra', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([[]]); // bloqueo de la cadena
        query.mockResolvedValueOnce([[{ id: 12, material: 'gasas' }]]);
        query.mockResolvedValueOnce([[]]);
        query.mockResolvedValueOnce([[]]); // líneas de botiquín (v68)

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: cuerpo({ gasto_revisado: false, material_usado: 'Sin gasto de material' }), user: tec,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(409);
        expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE asignaciones_libres SET'))).toBe(false);
      });

      it('la app nueva sin tandas: el «No» de siempre', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([[]]); // bloqueo de la cadena
        query.mockResolvedValueOnce([[]]); // sin tandas
        query.mockResolvedValueOnce([]); // UPDATE asignación
        query.mockResolvedValueOnce([]); // UPDATE km
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: cuerpo({ gasto_revisado: false, material_usado: 'Sin gasto de material' }), user: tec,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
        expect(upd[1].slice(2, 4)).toEqual(['Sin gasto de material', 0]);
      });
    });

    // v62: comprobaciones al dejar la ambulancia. Se guardan en el UPDATE del
    // cierre; sin ellas (app vieja) o con alguna sin marcar, 400 y no cierra.
    it('guarda las comprobaciones al dejar la ambulancia en el cierre', async () => {
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignación
      query.mockResolvedValueOnce([]); // UPDATE km del vehículo
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' },
        body: { revision_material: REV_OK, km_fin: 50100, material_usado: 'Sin gasto de material',
          comprobaciones_fin: { basura: true, luces: true, climatizacion: true, aparcada: 'calle', cortacorrientes: true, enchufada: true } },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      expect(upd[0]).toContain('comprobaciones_fin');
      // En la calle no se guarda «enchufada», aunque llegue
      expect(JSON.parse(upd[1][4])).toEqual({ aparcada: 'calle', basura: true, luces: true, climatizacion: true, cortacorrientes: true });
    });

    it.each([
      ['sin comprobaciones (app vieja)', undefined, /actualizarla/],
      ['sin decir nave o calle', { basura: true, luces: true, climatizacion: true }, /nave o en la calle/],
      ['con una sin marcar', { basura: true, luces: false, climatizacion: true, aparcada: 'nave', enchufada: true }, /Marca todas/],
      ['en la nave sin enchufar', { basura: true, luces: true, climatizacion: true, aparcada: 'nave', cortacorrientes: true }, /Marca todas/],
    ])('400 %s, sin cerrar nada', async (_n, comprobaciones_fin, msg) => {
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' },
        body: { revision_material: REV_OK, km_fin: 50100, material_usado: 'Sin gasto de material', comprobaciones_fin },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].message).toMatch(msg);
      expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE asignaciones_libres SET'))).toBe(false);
    });

    // v45: productos del almacén elegidos en el cierre. Se apuntan enlazados
    // a la asignación y el texto de siempre se monta con sus nombres.
    it('apunta los productos del almacén y monta material_usado con sus nombres', async () => {
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([[
        { id: 3, nombre: 'Mascarilla FFP2', presentacion: 'Unidad' },
        { id: 8, nombre: 'Guantes M', presentacion: 'Caja' },
      ]]);                                               // cargarProductos
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE asignación
      query.mockResolvedValueOnce([]);                    // INSERT producto 3
      query.mockResolvedValueOnce([]);                    // INSERT producto 8
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' },
        body: { revision_material: REV_OK,
          comprobaciones_fin: COMP_OK, material_usado: ' 1 manta térmica ',
          material_items: [{ producto_id: 3, cantidad: 1 }, { producto_id: 8, cantidad: 1 }, { producto_id: 3, cantidad: 1 }],
        },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      expect(upd[1][2]).toBe('2 × Mascarilla FFP2\n1 × Guantes M (Caja)\n1 manta térmica');
      expect(upd[0]).toContain('gasto_material = ?');
      expect(upd[1][3]).toBe(1);   // v48: queda pendiente de reponer
      const inserts = query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO asignacion_material'));
      expect(inserts.map(([, p]) => [p[0], p[1], p[2]])).toEqual([[1, 3, 2], [1, 8, 1]]);
      // No toca el stock del almacén
      expect(query.mock.calls.some(([sql]) => sql.includes('material_movimientos'))).toBe(false);
    });

    it('con productos elegidos el texto a mano es opcional', async () => {
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([[{ id: 3, nombre: 'Suero 500 ml', presentacion: '' }]]);
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      query.mockResolvedValueOnce([]);
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_items: [{ producto_id: 3, cantidad: 4 }] },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      expect(upd[1][2]).toBe('4 × Suero 500 ml');
    });

    it('400 si un producto elegido no existe, sin cerrar nada', async () => {
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([[]]);   // cargarProductos: no está
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, material_items: [{ producto_id: 99, cantidad: 1 }] },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/ya no existe en el almacén/);
      expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE asignaciones_libres SET'))).toBe(false);
    });

    it.each([
      [[{ producto_id: 3, cantidad: 0 }]],
      [[{ producto_id: 'x', cantidad: 1 }]],
      ['no es lista'],
    ])('400 con material_items mal formado: %j', async (items) => {
      mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'algo', material_items: items },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    // El kilometraje de la flota solo avanza por aquí: el producto se usa por
    // asignaciones, no por trabajos.
    it('sube los km del vehículo y la fecha de último servicio al cerrar', async () => {
      mockAsignacionCompleta({
        estado: 'activa', vehicle_id: 7, km_inicio: 50000,
        fecha_fin: new Date(Date.now() - 3600000),
      });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
      query.mockResolvedValueOnce([]); // UPDATE vehicles
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: '2 mascarillas' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), mockRes(), mockNext());

      const updVehiculo = query.mock.calls.find(([sql]) => sql.includes('UPDATE vehicles'));
      expect(updVehiculo).toBeDefined();
      // No deja retroceder el cuentakilómetros
      expect(updVehiculo[0]).toContain('kilometros_actuales < ?');
      const [km, fecha, vehicleId, guard] = updVehiculo[1];
      expect(km).toBe(50100);
      expect(fecha).toMatch(/^\d{4}-\d{2}-\d{2}$/);   // día español, columna DATE
      expect(vehicleId).toBe(7);
      expect(guard).toBe(50100);
    });

    it('no toca el vehículo si el técnico no anotó los km', async () => {
      mockAsignacionCompleta({
        estado: 'activa', vehicle_id: 7, km_inicio: 50000,
        fecha_fin: new Date(Date.now() - 3600000),
      });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' },   // sin km_fin
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE vehicles'))).toBe(false);
    });

    it('returns 400 for already finalizada', async () => {
      mockAsignacionCompleta({ estado: 'finalizada' });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100 },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 404 when asignacion not found', async () => {
      query.mockResolvedValueOnce([[]]); // not found
      const res = mockRes();
      await finalizarAsignacion(mockReq({ params: { id: '999' }, body: { revision_material: REV_OK, km_fin: 50000 }, user: { id: 2, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 403 for operacional accessing another user asignacion', async () => {
      // asig.user_id = 2, req.user.id = 99, no manage_trabajos
      mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50000 },
        user: { id: 99, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 400 for cancelada asignacion', async () => {
      mockAsignacionCompleta({ estado: 'cancelada', user_id: 2 });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50000 },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    // El motivo de fin anticipado se pide en «Fin evento/servicio»; aquí solo
    // si ese botón se olvidó.
    function mockCierreOk(overrides) {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, fecha_fin: new Date(Date.now() + 86400000), ...overrides });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
      query.mockResolvedValueOnce([]); // UPDATE vehicles
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });
    }
    const updCierre = () => query.mock.calls.find(([sql]) => /estado\s*=\s*'finalizada'/.test(sql));
    const TEC = { id: 2, roles: ['tecnico'], permissions: [] };

    it('antes de fecha_fin y sin «Fin evento/servicio»: 400 sin motivo', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, fecha_fin: new Date(Date.now() + 86400000) });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/motivo/);
    });

    it('con evento en el trabajo ya acabado no pide motivo, aunque la vuelta a base sea después', async () => {
      query.mockImplementation(async (sql) => {
        if (sql.startsWith('SELECT al.*')) {
          return [[{ id: 1, vehicle_id: 1, user_id: 2, trabajo_id: 40, estado: 'activa',
            inicio_real_at: new Date(), matricula: 'ABC1234', km_inicio: 50000, revision_material_exenta: 1,
            fecha_fin: new Date(Date.now() + 3600000), trabajo_evento_fin: new Date(Date.now() - 60000) }]];
        }
        if (sql.includes('SELECT au.user_id')) return [[{ user_id: 2, rol: 'responsable', orden: 0 }]];
        if (sql.includes('FROM vehicle_images WHERE asignacion_id')) return [progresoCompletoRows()];
        if (sql.includes('FROM revision_material_productos')) return [PROD_REV];
        if (sql.startsWith('UPDATE')) return [{ affectedRows: 1 }];
        return [[]];
      });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(updCierre()[1][1]).toBeNull();
    });

    it('antes de fecha_fin y sin «Fin evento/servicio»: guarda el motivo', async () => {
      mockCierreOk();
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', motivo_fin: ' Avería ' }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(updCierre()[0]).toContain('COALESCE(?, motivo_fin)');
      expect(updCierre()[1][1]).toBe('Avería');
    });

    it('antes de fecha_fin: 400 con un motivo de una letra repetida', async () => {
      mockCierreOk();
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', motivo_fin: 'xxxxx' }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/motivo válido/);
      expect(res._json.errors).toEqual([expect.objectContaining({ field: 'motivo_fin' })]);
    });

    it('fin del evento sellado tras fecha_fin y fecha_fin ampliada luego: lo pide', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, fecha_fin: new Date(Date.now() + 86400000),
        fin_servicio_at: new Date(), motivo_fin: null });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.errors).toEqual([expect.objectContaining({ field: 'motivo_fin' })]);
    });

    it('con el motivo ya dejado en «Fin evento/servicio» no lo pide y lo conserva', async () => {
      mockCierreOk({ fin_servicio_at: new Date(), motivo_fin: 'Paciente trasladado' });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(updCierre()[1][1]).toBeNull();   // NULL → COALESCE deja el que había
    });

    it('returns 400 when km_fin < km_inicio', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, km_inicio: 50000, fecha_fin: new Date(Date.now() - 3600000) });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 49000, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, // less than km_inicio
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    // El vehículo puede haber avanzado por otra asignación desde que empezó
    // ésta: el mínimo real no es solo km_inicio, es también el km actual del
    // vehículo. Bajarlo a propósito solo se puede desde la ficha del vehículo.
    it('returns 400 when km_fin < vehiculo_km_actual, aunque supere km_inicio', async () => {
      mockAsignacionCompleta({
        estado: 'activa', user_id: 2, km_inicio: 40000, vehiculo_km_actual: 50000,
        fecha_fin: new Date(Date.now() - 3600000),
      });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 45000, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].message).toMatch(/km actuales del vehículo/);
    });

    // Hallazgo B2 (13-dic): una cifra de más dejaba el contador disparado
    describe('salto de km al finalizar', () => {
      const cerrar = async (km_fin, extra = {}, asig = {}) => {
        mockAsignacionCompleta({
          estado: 'activa', vehicle_id: 7, km_inicio: null, vehiculo_km_actual: 41900,
          fecha_fin: new Date(Date.now() - 3600000), ...asig,
        });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([[]]); // cadena de encadenados
        query.mockResolvedValueOnce([]);   // UPDATE asignaciones_libres
        query.mockResolvedValueOnce([]);   // UPDATE vehicles
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });
        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' },
          body: { revision_material: REV_OK, km_fin, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', ...extra },
          user: { id: 2, roles: ['tecnico'], permissions: [] },
        }), res, mockNext());
        return res;
      };
      const escribe = () => query.mock.calls.some(([sql]) => /UPDATE (asignaciones_libres|vehicles)/.test(sql));

      it('un cero de más se rechaza, también confirmado y sin escribir nada', async () => {
        const res = await cerrar(419000, { km_confirmado: true });
        expect(res.status).toHaveBeenCalledWith(400);
        const cuerpo = res.json.mock.calls[0][0];
        expect(cuerpo.errors[0].field).toBe('km_fin');
        expect(cuerpo.message).toMatch(/377\.100 km más.*ficha del vehículo/);
        expect(escribe()).toBe(false);
      });

      it('un salto grande pero posible pide confirmación', async () => {
        const res = await cerrar(43900);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json.mock.calls[0][0].errors).toEqual([
          { field: 'km_confirmado', msg: 'Has puesto 43.900 km: son 2.000 km más que la última lectura (41.900 km).' },
        ]);
        expect(escribe()).toBe(false);
      });

      it('confirmado, se cierra; y un salto normal no pregunta', async () => {
        expect((await cerrar(43900, { km_confirmado: true })).status).toHaveBeenCalledWith(200);
        query.mockReset();
        expect((await cerrar(42900)).status).toHaveBeenCalledWith(200);
      });

      it('manda la lectura mayor: km de inicio o km actuales del vehículo', async () => {
        const res = await cerrar(52000, {}, { km_inicio: 51500 });
        expect(res.status).toHaveBeenCalledWith(200);
      });
    });

    it('permite finalizar con km_fin igual al km actual del vehículo', async () => {
      mockAsignacionCompleta({
        estado: 'activa', vehicle_id: 7, km_inicio: 40000, vehiculo_km_actual: 50000,
        fecha_fin: new Date(Date.now() - 3600000),
      });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
      query.mockResolvedValueOnce([]); // UPDATE vehicles
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50000, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('rechaza el cierre sin material utilizado', async () => {
      // El campo es obligatorio SIEMPRE, no solo en los cierres anticipados:
      // «no se gastó nada» es un dato que hay que escribir, no un silencio.
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, fecha_fin: new Date(Date.now() - 3600000) });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100 },   // sin material_usado
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain('Sin gasto de material');
    });

    it('rechaza el material en blanco', async () => {
      // Un textarea con espacios no es una declaración de material.
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, fecha_fin: new Date(Date.now() - 3600000) });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: '   ' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('guarda el material utilizado, ya recortado', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, fecha_fin: new Date(Date.now() - 3600000) });
      query.mockResolvedValueOnce([progresoCompletoRows()]);
      mockProductosRevision();
      query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
      query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
      mockGuardarRevision();
      mockAsignacionCompleta({ estado: 'finalizada' });

      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: '  1 collarin cervical  ' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      const upd = query.mock.calls.find(([sql]) => sql.includes('UPDATE asignaciones_libres SET'));
      expect(upd[0]).toContain('material_usado = ?');
      expect(upd[1]).toContain('1 collarin cervical');
    });

    it('returns 400 when evidence not complete', async () => {
      // fecha_fin past
      mockAsignacionCompleta({ estado: 'activa', user_id: 2, km_inicio: 10000, fecha_fin: new Date(Date.now() - 3600000) });
      // getProgreso returns incomplete (no images uploaded)
      query.mockResolvedValueOnce([[]]); // empty getProgreso
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    // La barrera de las fotos es ESTA, no el frontend: vale contra cualquiera
    // que llame a la API directamente, también un admin o un superadmin, y
    // con que falte una sola foto (§3.6 del mapa: el atajo de local no pasa
    // por aquí, sube fotos de verdad).
    describe('sin todas las fotos no se cierra, sea quien sea', () => {
      const QUIENES = {
        técnico:    { id: 2, roles: ['tecnico'], permissions: [] },
        admin:      { id: 9, roles: ['administrador'], permissions: ['manage_trabajos'] },
        superadmin: { id: 1, roles: ['superadmin'], permissions: [] },
      };
      const inicio = IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
      const fin    = IMAGEN_TIPOS_FIN.map(t => ({ tipo_imagen: t, momento: 'fin' }));
      const CASOS = {
        'falta UNA de fin':    [...inicio, ...fin.slice(1)],
        'falta UNA de inicio': [...inicio.slice(1), ...fin],
        'las de fin subidas como «inicio»': [...inicio, ...fin.map(f => ({ ...f, momento: 'inicio' }))],
      };

      for (const [quien, user] of Object.entries(QUIENES)) {
        for (const [caso, filas] of Object.entries(CASOS)) {
          it(`${quien}: ${caso} → 400 y no escribe nada`, async () => {
            mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
            query.mockResolvedValueOnce([filas]); // getProgreso
            const res = mockRes();
            await finalizarAsignacion(mockReq({
              params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user,
            }), res, mockNext());

            expect(res.status).toHaveBeenCalledWith(400);
            expect(transaction).not.toHaveBeenCalled();
            expect(query.mock.calls.some(([sql]) => /UPDATE asignaciones_libres/.test(sql))).toBe(false);
            expect(avisos.avisarAsignacionFinalizada).not.toHaveBeenCalled();
          });
        }
      }
    });

    it('el PUT tampoco deja poner «finalizada» a mano', () => {
      const src = require('fs').readFileSync(
        require('path').join(__dirname, '../../../routes/asignaciones.routes.js'), 'utf8');
      const reglaEstado = src.match(/body\('estado'\)[^\n]*/g) || [];
      expect(reglaEstado.length).toBeGreaterThan(0);
      reglaEstado.forEach(r => expect(r).not.toMatch(/finalizada/));
    });
  });

  // ── uploadEvidencia ────────────────────────────────────
  describe('uploadEvidencia', () => {
    it('uploads evidence (new image)', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      query.mockResolvedValueOnce([[]]); // no existing image
      query.mockResolvedValueOnce([{ insertId: 50 }]); // INSERT
      query.mockResolvedValueOnce([allTiposRow()]); // getProgreso

      const req = mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal' },
        processedFile: { url: '/uploads/img.jpg' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await uploadEvidencia(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns 400 when no file', async () => {
      mockAsignacionCompleta({ estado: 'activa' });
      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('returns 404 when asignacion not found', async () => {
      query.mockResolvedValueOnce([[]]); // not found
      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '999' }, body: { tipo_imagen: 'frontal' },
        processedFile: { url: '/uploads/img.jpg' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('returns 403 for operacional accessing another user asignacion', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal' },
        processedFile: { url: '/uploads/img.jpg' },
        user: { id: 99, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('returns 400 when asignacion already finalizada', async () => {
      mockAsignacionCompleta({ estado: 'finalizada', user_id: 2 });
      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal' },
        processedFile: { url: '/uploads/img.jpg' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('overwrites existing image (UPDATE path + deleteFile called)', async () => {
      const { deleteFile } = require('../../../middleware/upload.middleware');

      mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
      // existing image found
      query.mockResolvedValueOnce([[{ id: 50, image_url: '/uploads/old.jpg' }]]);
      query.mockResolvedValueOnce([]); // UPDATE
      // getProgreso
      query.mockResolvedValueOnce([IMAGEN_TIPOS_REQUERIDOS.map(t => ({ tipo_imagen: t }))]);

      const req = mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal' },
        processedFile: { url: '/uploads/new.jpg' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await uploadEvidencia(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(deleteFile).toHaveBeenCalledWith('/uploads/old.jpg');
    });

    it('sella la hora al insertar, en lugar de dejarla a la BD', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
      // Con momento='inicio' el controlador mide el progreso ANTES de guardar,
      // para saber si esta foto es la que completa la tanda (aviso push).
      query.mockResolvedValueOnce([[]]);                // getProgreso previo
      query.mockResolvedValueOnce([[]]);                // no hay foto previa
      query.mockResolvedValueOnce([{ insertId: 50 }]);  // INSERT
      query.mockResolvedValueOnce([allTiposRow()]);     // getProgreso

      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal', momento: 'inicio' },
        processedFile: { url: '/uploads/img.jpg' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      const insert = query.mock.calls.find(c => /INSERT INTO vehicle_images/.test(c[0]));
      expect(insert[0]).toMatch(/created_at/);
      expect(insert[1][insert[1].length - 1]).toBeInstanceOf(Date);
      expect(res.json.mock.calls[0][0].data.uploaded_at).toBeInstanceOf(Date);
    });

    it('al rehacer una foto pone la hora al día (no deja la de la primera)', async () => {
      mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
      query.mockResolvedValueOnce([[]]);            // getProgreso previo (momento='inicio')
      query.mockResolvedValueOnce([[{ id: 50, image_url: '/uploads/old.jpg' }]]);
      query.mockResolvedValueOnce([]);              // UPDATE
      query.mockResolvedValueOnce([allTiposRow()]); // getProgreso

      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal', momento: 'inicio' },
        processedFile: { url: '/uploads/new.jpg' },
        user: { id: 2, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());

      const update = query.mock.calls.find(c => /UPDATE vehicle_images/.test(c[0]));
      expect(update[0]).toMatch(/created_at = \?/);
      // [image_url, uploaded_by, created_at, id]
      expect(update[1][2]).toBeInstanceOf(Date);
      expect(update[1][3]).toBe(50);
    });
  });

  // ── crearIncidenciaDesdeAsignacion ─────────────────────
  describe('crearIncidenciaDesdeAsignacion', () => {
    it('vincula la incidencia al técnico responsable de esa asignación', async () => {
      mockAsignacionCompleta({ id: 7, vehicle_id: 3, user_id: 9, matricula: '9864JSF' });
      query.mockResolvedValueOnce([{ insertId: 55 }]);          // INSERT
      query.mockResolvedValueOnce([[{ id: 55, descripcion: 'Rayón' }]]); // SELECT created

      const req = mockReq({
        params: { id: '7' },
        body: { tipo: 'dano_exterior', gravedad: 'leve', descripcion: 'Rayón' },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: ['manage_incidencias'] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());

      expect(res.status).toHaveBeenCalledWith(201);
      // El INSERT recibe asignacion_id=7 y responsable_user_id=9 (user_id de la asignación)
      const insertCall = query.mock.calls.find(c => /INSERT INTO vehicle_incidencias/.test(c[0]));
      expect(insertCall).toBeDefined();
      expect(insertCall[1]).toEqual([3, 7, 1, 9, 'dano_exterior', 'leve', 'Rayón']);
    });

    it('devuelve 404 si la asignación no existe', async () => {
      query.mockResolvedValueOnce([[]]); // getAsignacionCompleta → vacío
      const req = mockReq({
        params: { id: '99' }, body: { descripcion: 'X' },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: ['manage_incidencias'] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('permite al responsable (sin manage_incidencias) registrar en su propia asignación', async () => {
      mockAsignacionCompleta({ id: 7, vehicle_id: 3, user_id: 9, matricula: '9864JSF' });
      query.mockResolvedValueOnce([{ insertId: 56 }]);              // INSERT
      query.mockResolvedValueOnce([[{ id: 56, descripcion: 'Golpe' }]]); // SELECT created

      const req = mockReq({
        params: { id: '7' },
        body: { descripcion: 'Golpe' },
        user: { id: 9, username: 'tec', roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('devuelve 403 si no es responsable ni tiene manage_incidencias', async () => {
      mockAsignacionCompleta({ id: 7, user_id: 9 });
      const req = mockReq({
        params: { id: '7' }, body: { descripcion: 'X' },
        user: { id: 3, username: 'otro', roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('un gestor puede atribuir la incidencia a otro empleado', async () => {
      mockAsignacionCompleta({ id: 7, vehicle_id: 3, user_id: 9, matricula: '9864JSF' });
      query.mockResolvedValueOnce([[{ id: 42, username: 'otro_tec' }]]); // empleado destino
      query.mockResolvedValueOnce([{ insertId: 60 }]);                   // INSERT
      query.mockResolvedValueOnce([[{ id: 60, descripcion: 'Rayón' }]]); // SELECT created

      const req = mockReq({
        params: { id: '7' },
        body: { descripcion: 'Rayón', responsable_user_id: 42 },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: ['manage_incidencias'] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());

      expect(res.status).toHaveBeenCalledWith(201);
      const insertCall = query.mock.calls.find(c => /INSERT INTO vehicle_incidencias/.test(c[0]));
      expect(insertCall[1]).toEqual([3, 7, 1, 42, 'dano_exterior', 'leve', 'Rayón']);
    });

    it('devuelve 400 si el empleado destino no existe', async () => {
      mockAsignacionCompleta({ id: 7, vehicle_id: 3, user_id: 9 });
      query.mockResolvedValueOnce([[]]); // empleado inexistente

      const req = mockReq({
        params: { id: '7' },
        body: { descripcion: 'Rayón', responsable_user_id: 999 },
        user: { id: 1, username: 'admin', roles: ['administrador'], permissions: ['manage_incidencias'] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('el técnico no puede atribuir su incidencia a otro empleado', async () => {
      mockAsignacionCompleta({ id: 7, vehicle_id: 3, user_id: 9 });

      const req = mockReq({
        params: { id: '7' },
        body: { descripcion: 'Golpe', responsable_user_id: 42 },
        user: { id: 9, username: 'tec', roles: ['tecnico'], permissions: [] },
      });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(req, res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });
  });

  // ── Avisos push a los administradores ──────────────────
  //
  // Un aviso de más es peor que uno de menos: hace sonar el teléfono de todos
  // los admins por algo de lo que ya se había avisado. Por eso casi todos
  // estos tests comprueban que NO se avisa.
  describe('avisos push', () => {
    const TECNICO = { id: 2, roles: ['tecnico'], permissions: [] };

    describe('al activar', () => {
      it('avisa cuando la asignación estaba programada', async () => {
        mockAsignacionCompleta({ estado: 'programada', id: 1 });
        query.mockResolvedValueOnce([]); // UPDATE
        mockAsignacionCompleta({ estado: 'activa' });

        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), mockRes(), mockNext());

        expect(avisos.avisarAsignacionActivada).toHaveBeenCalledTimes(1);
        expect(avisos.avisarAsignacionActivada).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1, estado: 'programada' })
        );
      });

      it('NO vuelve a avisar si ya estaba activa (el endpoint es idempotente)', async () => {
        mockAsignacionCompleta({ estado: 'activa' });
        query.mockResolvedValueOnce([]); // UPDATE
        mockAsignacionCompleta({ estado: 'activa' });

        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), mockRes(), mockNext());

        expect(avisos.avisarAsignacionActivada).not.toHaveBeenCalled();
      });

      it('no avisa de una asignación que no se puede activar', async () => {
        mockAsignacionCompleta({ estado: 'finalizada' });

        const res = mockRes();
        await activarAsignacion(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());

        expect(res.status).toHaveBeenCalledWith(400);
        expect(avisos.avisarAsignacionActivada).not.toHaveBeenCalled();
      });

      it('no avisa cuando la petición se rechaza por permisos', async () => {
        mockAsignacionCompleta({ estado: 'programada', user_id: 2 });

        const res = mockRes();
        await activarAsignacion(
          mockReq({ params: { id: '1' }, user: { id: 99, roles: ['tecnico'], permissions: [] } }),
          res, mockNext()
        );

        expect(res.status).toHaveBeenCalledWith(403);
        expect(avisos.avisarAsignacionActivada).not.toHaveBeenCalled();
      });
    });

    describe('al completar las fotos de inicio', () => {
      /** Prepara uploadEvidencia con el progreso de antes y el de después. */
      function prepararSubida({ antes, despues, hayPrevia = false }) {
        mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
        query.mockResolvedValueOnce([antes]);   // getProgreso previo
        query.mockResolvedValueOnce(hayPrevia
          ? [[{ id: 50, image_url: '/uploads/old.jpg' }]]
          : [[]]);                              // ¿había foto de este tipo?
        query.mockResolvedValueOnce([{ insertId: 50 }]); // INSERT o UPDATE
        query.mockResolvedValueOnce([despues]); // getProgreso final
      }

      const filasInicio = (tipos) => tipos.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
      const TODAS           = IMAGEN_TIPOS_INICIO;
      const TODAS_MENOS_UNA = IMAGEN_TIPOS_INICIO.slice(0, -1);

      it('avisa justo cuando la última foto completa la tanda', async () => {
        prepararSubida({ antes: filasInicio(TODAS_MENOS_UNA), despues: filasInicio(TODAS) });

        const res = mockRes();
        await uploadEvidencia(mockReq({
          params: { id: '1' },
          body: { tipo_imagen: TODAS[TODAS.length - 1], momento: 'inicio' },
          processedFile: { url: '/uploads/img.jpg' },
          user: TECNICO,
        }), res, mockNext());

        expect(res.status).toHaveBeenCalledWith(200);
        expect(avisos.avisarFotosInicioCompletas).toHaveBeenCalledTimes(1);
      });

      it('no avisa mientras falten fotos', async () => {
        prepararSubida({ antes: [], despues: filasInicio(TODAS_MENOS_UNA) });

        await uploadEvidencia(mockReq({
          params: { id: '1' }, body: { tipo_imagen: 'frontal', momento: 'inicio' },
          processedFile: { url: '/uploads/img.jpg' }, user: TECNICO,
        }), mockRes(), mockNext());

        expect(avisos.avisarFotosInicioCompletas).not.toHaveBeenCalled();
      });

      it('rehacer una foto con la tanda ya completa NO vuelve a avisar', async () => {
        prepararSubida({
          antes: filasInicio(TODAS), despues: filasInicio(TODAS), hayPrevia: true,
        });

        await uploadEvidencia(mockReq({
          params: { id: '1' }, body: { tipo_imagen: 'frontal', momento: 'inicio' },
          processedFile: { url: '/uploads/nueva.jpg' }, user: TECNICO,
        }), mockRes(), mockNext());

        expect(avisos.avisarFotosInicioCompletas).not.toHaveBeenCalled();
      });

      it('las fotos de fin no disparan este aviso: ya lo hace el cierre', async () => {
        mockAsignacionCompleta({ estado: 'activa', user_id: 2 });
        query.mockResolvedValueOnce([[]]);                     // ¿había foto previa?
        query.mockResolvedValueOnce([{ insertId: 51 }]);       // INSERT
        query.mockResolvedValueOnce([progresoCompletoRows()]); // getProgreso

        await uploadEvidencia(mockReq({
          params: { id: '1' }, body: { tipo_imagen: 'frontal', momento: 'fin' },
          processedFile: { url: '/uploads/img.jpg' }, user: TECNICO,
        }), mockRes(), mockNext());

        expect(avisos.avisarFotosInicioCompletas).not.toHaveBeenCalled();
      });
    });

    describe('al finalizar', () => {
      it('avisa una vez, con los km anotados', async () => {
        mockAsignacionCompleta({
          estado: 'activa', id: 4, fecha_fin: new Date(Date.now() - 3600000),
        });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
        query.mockResolvedValueOnce([]); // UPDATE vehicles
        mockAsignacionCompleta({ estado: 'finalizada' });

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '4' }, body: { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TECNICO,
        }), res, mockNext());

        expect(res.status).toHaveBeenCalledWith(200);
        expect(avisos.avisarAsignacionFinalizada).toHaveBeenCalledTimes(1);
        expect(avisos.avisarAsignacionFinalizada).toHaveBeenCalledWith(
          expect.objectContaining({ id: 4 }),
          { km_fin: 50100 }
        );
      });

      it('no avisa si el cierre se rechaza por faltar fotos', async () => {
        mockAsignacionCompleta({ estado: 'activa', fecha_fin: new Date(Date.now() - 3600000) });
        query.mockResolvedValueOnce([[]]); // getProgreso: nada subido

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: { revision_material: REV_OK, km_fin: 100 }, user: TECNICO,
        }), res, mockNext());

        expect(res.status).toHaveBeenCalledWith(400);
        expect(avisos.avisarAsignacionFinalizada).not.toHaveBeenCalled();
      });

      it('no avisa de una asignación ya finalizada', async () => {
        mockAsignacionCompleta({ estado: 'finalizada' });

        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: { revision_material: REV_OK,}, user: TECNICO,
        }), res, mockNext());

        expect(res.status).toHaveBeenCalledWith(400);
        expect(avisos.avisarAsignacionFinalizada).not.toHaveBeenCalled();
      });
    });
  });

  // ── Continuar sin fotos (v77) ──────────────────────────
  describe('continuar sin fotos', () => {
    const permisos = ['omitir_fotos_vehiculo', 'manage_trabajos'];
    const ADMIN   = { id: 2, roles: ['administrador'], permissions: permisos };
    const AJENO   = { id: 1, roles: ['administrador'], permissions: permisos };
    const GESTOR  = { id: 2, roles: ['gestor'], permissions: ['manage_trabajos'] };
    const TECNICO = { id: 2, roles: ['tecnico'], permissions: [] };
    const iniciada = { inicio_real_at: new Date() };
    const omitida  = { ...iniciada, fotos_inicio_omitidas_at: new Date() };
    const sentencia = (patron) => query.mock.calls.find(([sql]) => patron.test(sql));
    const omitir = async (user) => {
      const res = mockRes();
      await omitirFotosInicio(mockReq({ params: { id: '1' }, user }), res, mockNext());
      return res;
    };

    it('admin que va en la asignación: 200, sella quién y audita', async () => {
      mockAsignacionCompleta(iniciada);
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      mockAsignacionCompleta(omitida);

      const res = await omitir(ADMIN);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentencia(/SET fotos_inicio_omitidas_at = \?/)[1][1]).toBe(2);
      expect(res._json.data.progreso.inicio).toEqual({
        completado: 0, total: IMAGEN_TIPOS_INICIO.length, faltantes: [], completo: true, omitidas: true,
      });
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'omitir_fotos_inicio' }));
    });

    it.each([['gestor', GESTOR], ['técnico responsable', TECNICO], ['admin que no va', AJENO]])(
      '%s: 403 sin escribir', async (_quien, user) => {
        mockAsignacionCompleta(iniciada);
        const res = await omitir(user);
        expect(res.status).toHaveBeenCalledWith(403);
        expect(sentencia(/UPDATE/)).toBeUndefined();
      });

    it('400 sin haber pulsado «Inicio de la asignación»', async () => {
      mockAsignacionCompleta({ inicio_real_at: null });
      const res = await omitir(ADMIN);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(sentencia(/UPDATE/)).toBeUndefined();
    });

    it('repetida: 200 sin escribir ni auditar', async () => {
      mockAsignacionCompleta(omitida);
      const res = await omitir(ADMIN);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(sentencia(/UPDATE/)).toBeUndefined();
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('con el inicio omitido, «Inicio evento/servicio» pasa', async () => {
      mockAsignacionCompleta(omitida);
      query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      mockAsignacionCompleta(omitida);
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TECNICO }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    describe('al finalizar', () => {
      const soloInicio = IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
      const cuerpo = { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK,
        material_usado: 'Sin gasto de material' };
      const finalizar = async (user, body, filas = soloInicio) => {
        mockAsignacionCompleta({ id: 4, fecha_fin: new Date(Date.now() - 3600000) });
        query.mockResolvedValueOnce([filas]);
        mockProductosRevision();
        query.mockResolvedValueOnce([[]]); // bloqueo de la cadena de encadenados (v61)
        query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE asignaciones_libres
        query.mockResolvedValueOnce([{}]);                  // UPDATE vehicles
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });
        const res = mockRes();
        await finalizarAsignacion(mockReq({ params: { id: '4' }, body, user }), res, mockNext());
        return res;
      };
      const cierre = () => sentencia(/estado\s+= 'finalizada'/);

      it('admin con omitir_fotos_fin: 200, columnas selladas y el aviso lo sabe', async () => {
        const res = await finalizar(ADMIN, { ...cuerpo, omitir_fotos_fin: true });
        expect(res.status).toHaveBeenCalledWith(200);
        const [sql, params] = cierre();
        expect(sql).toContain('fotos_fin_omitidas_por = ?');
        expect(params.slice(-3)).toEqual([expect.any(Date), 2, 4]);
        expect(avisos.avisarAsignacionFinalizada).toHaveBeenCalledWith(expect.anything(),
          { km_fin: 50100, sinFotosFin: true });
      });

      it('técnico con el campo: 403 sin escribir', async () => {
        const res = await finalizar(TECNICO, { ...cuerpo, omitir_fotos_fin: true });
        expect(res.status).toHaveBeenCalledWith(403);
        expect(cierre()).toBeUndefined();
      });

      it('admin sin el campo: 400', async () => {
        const res = await finalizar(ADMIN, cuerpo);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(cierre()).toBeUndefined();
      });

      it('con todas las fotos y el campo no se marca omisión', async () => {
        const res = await finalizar(ADMIN, { ...cuerpo, omitir_fotos_fin: true }, progresoCompletoRows());
        expect(res.status).toHaveBeenCalledWith(200);
        expect(cierre()[1].slice(-3)).toEqual([null, null, 4]);
      });
    });

    it('cambiar de vehículo borra la omisión de la ambulancia anterior', async () => {
      mockAsignacionCompleta(omitida);
      query.mockResolvedValueOnce([[{ id: 9 }]]);         // el vehículo nuevo existe
      query.mockResolvedValue([{ affectedRows: 1 }]);
      await updateAsignacion(mockReq({ params: { id: '1' }, body: { vehicle_id: 9 }, user: ADMIN }),
        mockRes(), mockNext());
      expect(sentencia(/SET fotos_inicio_omitidas_at = NULL/)).toBeDefined();
    });
  });

  // ── Varios responsables y personal (v23) ───────────────
  // PROVISIONAL el `personal`: se retira cuando exista Trabajos (MAPA §7).
  describe('responsables y personal', () => {
    // Asignación con dos responsables (2 y 3) y una persona de personal (7).
    const EQUIPO = [
      { user_id: 2, rol: 'responsable', orden: 0, nombre: 'Ana',  apellidos: 'Ruiz', username: 'aruiz' },
      { user_id: 3, rol: 'responsable', orden: 1, nombre: 'Luis', apellidos: 'Gil',  username: 'lgil' },
      { user_id: 7, rol: 'personal',    orden: 0, nombre: 'Eva',  apellidos: 'Paz',  username: 'epaz' },
    ];
    const personal = { id: 7, roles: ['tecnico'], permissions: [] };

    describe('leerMiembros', () => {
      it('acepta el formato nuevo', () => {
        expect(leerMiembros({ responsables: [2, 3], personal: [7] }))
          .toEqual({ responsables: [2, 3], personal: [7] });
      });
      it('el user_id suelto del frontend anterior cuenta como único responsable', () => {
        expect(leerMiembros({ user_id: 2 })).toEqual({ responsables: [2], personal: undefined });
      });
      it('rechaza repetir a alguien, también entre responsables y personal', () => {
        expect(leerMiembros({ responsables: [2, 2] }).error).toMatch(/dos veces/);
        expect(leerMiembros({ responsables: [2], personal: [2] }).error).toMatch(/dos veces/);
      });
      it('rechaza una lista de responsables vacía', () => {
        expect(leerMiembros({ responsables: [] }).error).toMatch(/al menos un responsable/);
      });
      it('el personal puede ir vacío', () => {
        expect(leerMiembros({ responsables: [2], personal: [] }).error).toBeUndefined();
      });
    });

    describe('rolEnAsignacion', () => {
      const asig = { user_id: 2, responsables: [{ id: 2 }, { id: 3 }], personal: [{ id: 7 }] };
      it('distingue responsable, personal y ajeno', () => {
        expect(rolEnAsignacion(asig, 3)).toBe('responsable');
        expect(rolEnAsignacion(asig, 7)).toBe('personal');
        expect(rolEnAsignacion(asig, 99)).toBeNull();
      });
      it('sin filas de miembros, el responsable principal sigue valiendo', () => {
        expect(rolEnAsignacion({ user_id: 2, responsables: [], personal: [] }, 2)).toBe('responsable');
      });
    });

    it('getAsignacion devuelve las dos listas', async () => {
      mockAsignacionCompleta({ miembros: EQUIPO });
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '1' }, user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] } }), res, mockNext());
      expect(res._json.data.responsables.map(r => r.id)).toEqual([2, 3]);
      expect(res._json.data.personal).toEqual([{ id: 7, nombre: 'Eva', apellidos: 'Paz', username: 'epaz' }]);
    });

    it('el personal PUEDE ver la asignación', async () => {
      mockAsignacionCompleta({ miembros: EQUIPO });
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '1' }, user: personal }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('el personal NO puede activarla', async () => {
      mockAsignacionCompleta({ estado: 'programada', miembros: EQUIPO });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '1' }, user: personal }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(query.mock.calls.some(([sql]) => /UPDATE asignaciones_libres SET estado/.test(sql))).toBe(false);
      expect(avisos.avisarAsignacionActivada).not.toHaveBeenCalled();
    });

    it('el personal NO puede finalizarla', async () => {
      mockAsignacionCompleta({ miembros: EQUIPO });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '1' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: personal,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('el personal NO puede subir evidencias', async () => {
      mockAsignacionCompleta({ miembros: EQUIPO });
      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '1' }, body: { tipo_imagen: 'frontal' },
        processedFile: { url: '/uploads/img.jpg' }, user: personal,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('el personal NO puede registrar incidencias', async () => {
      mockAsignacionCompleta({ miembros: EQUIPO });
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(mockReq({
        params: { id: '1' }, body: { descripcion: 'Golpe' }, user: personal,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('el segundo responsable sí puede activarla', async () => {
      mockAsignacionCompleta({ estado: 'programada', miembros: EQUIPO });
      query.mockResolvedValueOnce([[]]); // ambulanciaEnOtroServicio: libre
      query.mockResolvedValueOnce([]); // UPDATE
      mockAsignacionCompleta({ estado: 'activa', miembros: EQUIPO });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '1' }, user: { id: 3, roles: ['tecnico'], permissions: [] } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('el listado del operacional filtra por pertenencia, no por user_id', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 1, mi_rol: 'personal' }]]);
      const res = mockRes();
      await listAsignaciones(mockReq({ query: {}, user: personal }), res, mockNext());
      expect(query.mock.calls[0][0]).toContain('FROM asignacion_usuarios au');
      // al.user_id queda solo como respaldo, junto a la pertenencia
      expect(query.mock.calls[0][1]).toEqual([7, 7]);
      expect(res._json.data[0].mi_rol).toBe('personal');
    });

    it('el listado cuenta las fotos de inicio tardías con el umbral, en su sitio', async () => {
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 1, fotos_inicio_tarde: 2 }]]);
      await listAsignaciones(mockReq({ query: {}, user: personal }), mockRes(), mockNext());
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('AS fotos_inicio_tarde');
      // Los ? del SELECT van antes que los del WHERE: mi_rol y luego el umbral
      expect(params.slice(0, 4)).toEqual([7, 30, 7, 7]);
    });

    it('el listado no manda la marca de revisión del fin del evento al operacional', async () => {
      query.mockResolvedValueOnce([[{ total: 0 }]]);
      query.mockResolvedValueOnce([[]]);
      await listAsignaciones(mockReq({ query: { revisar: 'fin_evento' }, user: personal }), mockRes(), mockNext());
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('NULL AS revisar_fin_evento');
      expect(sql).not.toContain('trabajo_coordinadores rc');
      // Ni filtro: mi_rol, umbral de fotos y los dos de pertenencia
      expect(params.slice(0, 4)).toEqual([7, 30, 7, 7]);
      expect(query.mock.calls[0][1]).toEqual([7, 7]);
    });

    it('el listado de la oficina marca y filtra las de fin del evento a revisar', async () => {
      const gestor = { id: 3, roles: ['gestor'], permissions: ['manage_trabajos', 'revisar_fin_evento'] };
      query.mockResolvedValueOnce([[{ total: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 1, revisar_fin_evento: 'pegado' }]]);
      const res = mockRes();
      await listAsignaciones(mockReq({ query: { revisar: 'fin_evento' }, user: gestor }), res, mockNext());
      const [sqlCount, paramsCount] = query.mock.calls[0];
      const [sql, params] = query.mock.calls[1];
      // Mismos cortes que la ficha, y fuera quien va o coordina
      expect(sql).toContain('al.finalizado_at <= al.fin_servicio_at + INTERVAL ? MINUTE');
      expect(sql).toContain("COALESCE(al.inicio_real_at, al.finalizado_at) >= ? THEN 'sin_fin'");
      expect(sql).toContain('FROM trabajo_coordinadores rc');
      expect(sql).toMatch(/END AS revisar_fin_evento/);
      // SELECT: mi_rol, fotos, tres veces el usuario, corte y umbral; luego el WHERE
      // v39: el umbral de las jornadas va antes del corte de fecha
      const revisar = [3, 3, 3, 15, '2026-10-02 22:00:00', 15];
      expect(params.slice(0, 8)).toEqual([3, 30, ...revisar]);
      expect(params.slice(8, 14)).toEqual(revisar);
      expect(sqlCount).toContain('IS NOT NULL');
      expect(paramsCount).toEqual(revisar);
      expect(res._json.data[0].revisar_fin_evento).toBe('pegado');
    });

    it('crea con varios responsables y personal; el principal es el primero', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]);                     // vehículo
      query.mockResolvedValueOnce([[{ id: 2 }, { id: 3 }, { id: 7 }]]); // usuarios
      query.mockResolvedValueOnce([{ insertId: 5 }]);                 // INSERT asignación
      query.mockResolvedValueOnce([]);                                // DELETE miembros
      query.mockResolvedValueOnce([]);                                // INSERT miembros
      query.mockResolvedValueOnce([]);                                // UPDATE principal
      mockAsignacionCompleta({ id: 5, miembros: EQUIPO });
      query.mockResolvedValueOnce([[]]);                              // solapes
      query.mockResolvedValueOnce([[]]); // ambulancia ocupada

      const res = mockRes();
      await createAsignacion(mockReq({
        body: { vehicle_id: 1, responsables: [2, 3], personal: [7],
                fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
        user: { id: 1 },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(201);
      const insertAsig = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO asignaciones_libres'));
      expect(insertAsig[1][1]).toBe(2);
      const insertMiembros = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO asignacion_usuarios'));
      expect(insertMiembros[1]).toEqual([5, 2, 'responsable', 0, 5, 3, 'responsable', 1, 5, 7, 'personal', 0]);
      // Aviso de «nuevo servicio» a todo el equipo; quien crea se excluye allí.
      expect(avisos.avisarAsignacionNueva).toHaveBeenCalledTimes(1);
      expect(avisos.avisarAsignacionNueva).toHaveBeenCalledWith(
        expect.objectContaining({ id: 5 }), [2, 3, 7], { asignadoPor: 1 });
    });

    describe('aviso de nuevo servicio al editar', () => {
      const ADMIN = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] };
      // Antes: responsable 2, personal 7. Después: los que diga `despues`.
      const editar = async (body, despues, { estadoDespues = 'programada' } = {}) => {
        mockAsignacionCompleta({ estado: 'programada', miembros: [
          { user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 7, rol: 'personal', orden: 0 },
        ] });
        query.mockResolvedValueOnce([[...despues.map(m => ({ id: m.user_id }))]]); // usuariosNoValidos
        query.mockResolvedValueOnce([]); // UPDATE asignaciones_libres
        query.mockResolvedValueOnce([]); // DELETE miembros
        query.mockResolvedValueOnce([]); // INSERT miembros
        query.mockResolvedValueOnce([]); // UPDATE principal
        mockAsignacionCompleta({ estado: estadoDespues, miembros: despues });
        query.mockResolvedValue([[]]);   // solapes
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body, user: ADMIN }), res, mockNext());
        return res;
      };

      it('solo a quien entra; quien ya iba (aunque cambie de papel) no', async () => {
        const res = await editar({ responsables: [2, 7], personal: [9] }, [
          { user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 7, rol: 'responsable', orden: 1 },
          { user_id: 9, rol: 'personal', orden: 0 },
        ]);
        expect(res.status).toHaveBeenCalledWith(200);
        expect(avisos.avisarAsignacionNueva).toHaveBeenCalledWith(
          expect.objectContaining({ id: 1 }), [9], { asignadoPor: 1 });
      });

      it('si solo sale gente, no avisa a nadie', async () => {
        await editar({ responsables: [2], personal: [] }, [{ user_id: 2, rol: 'responsable', orden: 0 }]);
        expect(avisos.avisarAsignacionNueva).not.toHaveBeenCalled();
      });

      it('una edición que la cancela no avisa aunque entre alguien', async () => {
        await editar({ responsables: [9], estado: 'cancelada' },
          [{ user_id: 9, rol: 'responsable', orden: 0 }], { estadoDespues: 'cancelada' });
        expect(avisos.avisarAsignacionNueva).not.toHaveBeenCalled();
      });

      it('sin tocar los miembros no avisa', async () => {
        mockAsignacionCompleta({ estado: 'programada' });
        query.mockResolvedValueOnce([]); // UPDATE
        mockAsignacionCompleta({ estado: 'programada' });
        query.mockResolvedValue([[]]);
        await updateAsignacion(mockReq({ params: { id: '1' }, body: { notas: 'x' }, user: ADMIN }),
          mockRes(), mockNext());
        expect(avisos.avisarAsignacionNueva).not.toHaveBeenCalled();
      });
    });

    it('rechaza a la misma persona dos veces sin tocar la BD', async () => {
      const res = mockRes();
      await createAsignacion(mockReq({
        body: { vehicle_id: 1, responsables: [2], personal: [2],
                fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
        user: { id: 1 },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(query).not.toHaveBeenCalled();
    });

    it('un solape de fechas se AVISA pero no bloquea', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]);
      query.mockResolvedValueOnce([[{ id: 2 }]]);
      query.mockResolvedValueOnce([{ insertId: 5 }]);
      query.mockResolvedValueOnce([]);
      query.mockResolvedValueOnce([]);
      query.mockResolvedValueOnce([]);
      mockAsignacionCompleta({ id: 5 });
      query.mockResolvedValueOnce([[{ user_id: 2, nombre: 'Ana Ruiz', asignacion_id: 4, matricula: 'XYZ' }]]);
      query.mockResolvedValueOnce([[]]); // ambulancia ocupada

      const res = mockRes();
      await createAsignacion(mockReq({
        body: { vehicle_id: 1, responsables: [2],
                fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
        user: { id: 1 },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res._json.data.solapes).toEqual([expect.objectContaining({ user_id: 2, asignacion_id: 4 })]);
      const [sqlSolape] = query.mock.calls.find(([q]) => q.includes('JOIN asignaciones_libres al ON au.asignacion_id'));
      expect(sqlSolape).toContain("al.estado IN ('programada','activa')");
      expect(sqlSolape).toContain('al.id <> ?');
    });

    // La ambulancia también puede estar ya cogida: otra asignación abierta en
    // esas fechas. Aviso, no bloqueo.
    describe('ambulancia ya ocupada en esas fechas', () => {
      const OCUPADA = [
        { origen: 'asignacion', id: 4, nombre: null, fecha_inicio: '2026-04-15T06:00:00Z', fecha_fin: '2026-04-15T14:00:00Z' },
      ];
      const sqlOcupada = () => query.mock.calls.find(([q]) => q.includes("SELECT 'asignacion' AS origen"));

      it('al crear se AVISA y no bloquea; mira las asignaciones abiertas', async () => {
        query.mockResolvedValueOnce([[{ id: 1 }]]);
        query.mockResolvedValueOnce([[{ id: 2 }]]);
        query.mockResolvedValueOnce([{ insertId: 5 }]);
        query.mockResolvedValueOnce([]);
        query.mockResolvedValueOnce([]);
        query.mockResolvedValueOnce([]);
        mockAsignacionCompleta({ id: 5 });
        query.mockResolvedValueOnce([[]]);      // solapes
        query.mockResolvedValueOnce([OCUPADA]); // ambulancia ocupada

        const res = mockRes();
        await createAsignacion(mockReq({
          body: { vehicle_id: 1, responsables: [2],
                  fecha_inicio: '2026-04-15T08:00', fecha_fin: '2026-04-15T20:00' },
          user: { id: 1 },
        }), res, mockNext());

        expect(res.status).toHaveBeenCalledWith(201);
        expect(res._json.data.vehiculo_ocupado).toEqual(OCUPADA);
        const [sql, params] = sqlOcupada();
        expect(sql).toContain("al.estado IN ('programada','activa')");
        expect(sql).not.toContain('trabajo_vehiculos');
        // [vehículo, excluir esta asignación, fin, inicio]
        expect(params[0]).toBe(1);
        expect(params[1]).toBe(5);
        expect(params).toHaveLength(4);
      });

      const ADMIN = { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] };
      const editar = async (body, despues = {}) => {
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1,
          fecha_inicio: new Date('2026-04-15T06:00:00Z'), fecha_fin: new Date('2026-04-15T18:00:00Z') });
        if (body.vehicle_id) query.mockResolvedValueOnce([[{ id: body.vehicle_id }]]); // vehículo existe
        query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE
        mockAsignacionCompleta({ estado: 'activa', vehicle_id: 1,
          fecha_inicio: new Date('2026-04-15T06:00:00Z'), fecha_fin: new Date('2026-04-15T18:00:00Z'), ...despues });
        query.mockResolvedValueOnce([[]]);      // solapes
        query.mockResolvedValueOnce([OCUPADA]); // ambulancia ocupada (si se pregunta)
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '1' }, body, user: ADMIN }), res, mockNext());
        return res;
      };

      it('al cambiar la ambulancia se mira la nueva', async () => {
        const res = await editar({ vehicle_id: 2 }, { vehicle_id: 2 });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res._json.data.vehiculo_ocupado).toEqual(OCUPADA);
        expect(sqlOcupada()[1][0]).toBe(2);
      });

      it('al mover las fechas también se mira', async () => {
        const res = await editar({ fecha_fin: '2026-04-15T22:00:00Z' },
          { fecha_fin: new Date('2026-04-15T22:00:00Z') });
        expect(res._json.data.vehiculo_ocupado).toEqual(OCUPADA);
      });

      it('una edición que no toca ni ambulancia ni fechas no repite el aviso', async () => {
        const res = await editar({ notas: 'x' });
        expect(res._json.data.vehiculo_ocupado).toEqual([]);
        expect(sqlOcupada()).toBeUndefined();
      });
    });

    it('editar con el user_id del frontend anterior conserva el personal', async () => {
      mockAsignacionCompleta({ estado: 'programada', miembros: EQUIPO });
      query.mockResolvedValueOnce([[{ id: 9 }]]); // usuario nuevo válido
      query.mockResolvedValueOnce([]);            // UPDATE
      query.mockResolvedValueOnce([]);            // DELETE miembros
      query.mockResolvedValueOnce([]);            // INSERT miembros
      query.mockResolvedValueOnce([]);            // UPDATE principal
      mockAsignacionCompleta({ estado: 'programada', user_id: 9 });
      query.mockResolvedValueOnce([[]]);          // solapes

      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' }, body: { user_id: 9 },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      // Con el formato viejo solo cambia el principal: el segundo responsable
      // (3) y el personal (7) se conservan.
      const insertMiembros = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO asignacion_usuarios'));
      expect(insertMiembros[1]).toEqual([1, 9, 'responsable', 0, 1, 3, 'responsable', 1, 1, 7, 'personal', 0]);
    });

    it('la incidencia de un responsable secundario queda a su nombre, no al del principal', async () => {
      mockAsignacionCompleta({ miembros: EQUIPO });
      query.mockResolvedValueOnce([{ insertId: 30 }]);
      query.mockResolvedValueOnce([[{ id: 30 }]]);
      const res = mockRes();
      await crearIncidenciaDesdeAsignacion(mockReq({
        params: { id: '1' }, body: { descripcion: 'Golpe' },
        user: { id: 3, username: 'lgil', roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
      const insert = query.mock.calls.find(([sql]) => sql.includes('INSERT INTO vehicle_incidencias'));
      expect(insert[1][3]).toBe(3);   // responsable_user_id
    });

    it('al editar, quien ya iba en la asignación no se revalida aunque esté de baja', async () => {
      mockAsignacionCompleta({ estado: 'programada', miembros: EQUIPO });
      query.mockResolvedValueOnce([]); // UPDATE
      query.mockResolvedValueOnce([]); // DELETE
      query.mockResolvedValueOnce([]); // INSERT
      query.mockResolvedValueOnce([]); // UPDATE principal
      mockAsignacionCompleta({ estado: 'programada', miembros: EQUIPO });
      query.mockResolvedValueOnce([[]]);

      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' }, body: { responsables: [3, 2], personal: [7] },
        user: { id: 1, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(query.mock.calls.some(([sql]) => sql.includes('FROM users'))).toBe(false);
    });
  });
});

function allTiposRow() {
  return [{ tipo_imagen: 'frontal' }];
}

// ── El trabajo como padre (v33) ───────────────────────────
// Mock por SQL y no por orden de llamada: cada caso de aquí añade consultas
// (cargar el trabajo, D5, D6, sincronizar el padre) que a los demás les dan
// igual, y con la cola de mockResolvedValueOnce cualquiera de ellas
// desplazaría todas las siguientes.
describe('asignación dentro de un trabajo (v33)', () => {
  const ADMIN = { id: 1, username: 'admin', roles: ['administrador'], permissions: ['manage_trabajos', 'revisar_fin_evento'] };
  const COORD = { id: 5, username: 'coord', roles: [], permissions: [] };
  const AJENO = { id: 99, username: 'nadie', roles: ['tecnico'], permissions: [] };
  const T0    = Date.now();

  /** Fila de getAsignacionCompleta con las columnas trabajo_* del LEFT JOIN. */
  function fila(over = {}) {
    return {
      id: 10, trabajo_id: 40, vehicle_id: 7, user_id: 2, estado: 'programada',
      fecha_inicio: new Date(T0), fecha_fin: new Date(T0 + 86400000), km_inicio: null,
      matricula: '7777AAA', vehiculo_alias: 'UVI-1', responsable_username: 'tec',
      trabajo_identificador: 'TRB-2026-0001', trabajo_nombre: 'Maratón',
      trabajo_descripcion: 'Cobertura', trabajo_ubicacion: 'Retiro', trabajo_estado: 'activo',
      trabajo_fecha_inicio: new Date(T0 - 3600000), trabajo_fecha_fin: new Date(T0 + 2 * 86400000),
      trabajo_coordinador_id: 5, trabajo_coordinador_nombre: 'Carla', trabajo_coordinador_apellidos: 'Ruiz',
      revision_material_exenta: 1,
      ...over,
    };
  }

  const TRABAJO_40 = { id: 40, nombre: 'Maratón', estado: 'activo',
    fecha_inicio: new Date('2026-11-01T07:00:00Z'), fecha_fin: new Date('2026-11-01T22:00:00Z'),
    identificador: 'TRB-2026-0001', coordinador_user_id: 5 };

  /**
   * `reglas`: [fragmento, resultado | fn(params, sql)], gana la primera que
   * encaje. Las de getAsignacionCompleta y las de por defecto van detrás para
   * que un caso las pueda pisar. Lo que no encaja devuelve vacío.
   */
  function bd(reglas = [], { asig = fila(), evidencias = [], estadosTrabajo = ['programada'] } = {}) {
    const porDefecto = [
      ['trabajo_coordinador_apellidos', [[asig]]],
      ['FROM trabajo_coordinadores tc\n     JOIN users u', [[{ id: 5, nombre: 'Carla', apellidos: 'Ruiz' },
                                                     { id: 6, nombre: 'Pablo', apellidos: 'Gil' }]]],
      ['SELECT au.user_id, au.rol, au.orden', [[{ user_id: asig.user_id, rol: 'responsable', orden: 0, nombre: 'Tec', username: 'tec' }]]],
      ['FROM revision_material_productos', [PROD_REV]],
      ['created_at AS uploaded_at', [evidencias]],
      ['SELECT tipo_imagen, momento FROM vehicle_images WHERE asignacion_id', [evidencias]],
      ['AS borrada FROM asignaciones_libres WHERE trabajo_id', [estadosTrabajo.map(estado => ({ estado, borrada: 0 }))]],
      ['SELECT id, identificador, nombre, coordinador_user_id FROM trabajos', [[TRABAJO_40]]],
      ['t.fecha_fin\n     FROM trabajos t WHERE t.id = ?', (params) => [[{ ...TRABAJO_40, id: params[0] }]]],
      ['SELECT id FROM vehicles WHERE id = ?', (params) => [[{ id: Number(params[0]) }]]],
      ['SELECT id FROM users', (params) => [params.map(id => ({ id }))]],
      ['INSERT INTO asignaciones_libres', [{ insertId: 10 }]],
    ];
    query.mockImplementation(async (sql, params = []) => {
      for (const [frag, res] of [...reglas, ...porDefecto]) {
        if (sql.includes(frag)) return typeof res === 'function' ? res(params, sql) : res;
      }
      if (/^\s*(UPDATE|INSERT|DELETE)/.test(sql)) return [{ affectedRows: 1 }];
      return [[]];
    });
  }
  const llamadas = (frag) => query.mock.calls.filter(([sql]) => sql.includes(frag));
  const vaciarAvisos = () => new Promise(r => setImmediate(r));

  beforeEach(() => {
    jest.clearAllMocks();
    query.mockReset();
    transaction.mockReset();
    transaction.mockImplementation(async (cb) => cb({
      execute: (sql, params) => query(sql, params),
      query:   (sql, params) => query(sql, params),
    }));
  });

  describe('fotos opcionales del trabajo (v78)', () => {
    const TEC     = { id: 2,  roles: ['tecnico'], permissions: [] };
    const PERSONA = { id: 7,  roles: ['tecnico'], permissions: [] };
    const GESTOR  = { id: 99, roles: ['gestor'],  permissions: ['manage_trabajos'] };
    const EQUIPO  = ['SELECT au.user_id, au.rol, au.orden', [[
      { user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 7, rol: 'personal', orden: 1 },
    ]]];
    const marcado = (over = {}) => fila({ trabajo_fotos_opcionales: 1, estado: 'activa',
      inicio_real_at: new Date(), ...over });
    const omitir = async (user, asig) => {
      // La segunda lectura de la ficha ya ve la omisión guardada
      let guardada = false;
      bd([EQUIPO,
        ['SET fotos_inicio_omitidas_at = ?', () => { guardada = true; return [{ affectedRows: 1 }]; }],
        ['trabajo_coordinador_apellidos', () => [[guardada ? { ...asig, fotos_inicio_omitidas_at: new Date() } : asig]]],
      ], { asig });
      const res = mockRes();
      await omitirFotosInicio(mockReq({ params: { id: '10' }, user }), res, mockNext());
      return res;
    };

    it.each([['técnico responsable', TEC], ['gestor que no va', GESTOR]])(
      '%s: 200 al omitir el inicio', async (_quien, user) => {
        const res = await omitir(user, marcado());
        expect(res.status).toHaveBeenCalledWith(200);
        expect(llamadas('SET fotos_inicio_omitidas_at = ?')).toHaveLength(1);
      });

    it.each([['«personal»', PERSONA], ['coordinador que no va', COORD]])(
      '%s: 403 sin escribir', async (_quien, user) => {
        const res = await omitir(user, marcado());
        expect(res.status).toHaveBeenCalledWith(403);
        expect(llamadas('UPDATE')).toHaveLength(0);
      });

    it('un tramo no, aunque su trabajo esté marcado: las fotos son de la salida', async () => {
      const res = await omitir(TEC, marcado({ tramo_de: 9 }));
      expect(res.status).toHaveBeenCalledWith(403);
    });

    describe('al finalizar', () => {
      const fotosInicio = IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
      const cuerpo = { revision_material: REV_OK, km_fin: 50100, comprobaciones_fin: COMP_OK,
        material_usado: 'Sin gasto de material' };
      const finalizar = async (body) => {
        bd([EQUIPO], { asig: marcado({ fecha_fin: new Date(T0 - 3600000), km_inicio: 50000 }),
          evidencias: fotosInicio });
        const res = mockRes();
        await finalizarAsignacion(mockReq({ params: { id: '10' }, body, user: TEC }), res, mockNext());
        return res;
      };

      it('el técnico con omitir_fotos_fin cierra y se sellan las columnas', async () => {
        const res = await finalizar({ ...cuerpo, omitir_fotos_fin: true });
        expect(res.status).toHaveBeenCalledWith(200);
        const [[sql, params]] = llamadas('fotos_fin_omitidas_por = ?');
        expect(sql).toContain('finalizada');
        expect(params.slice(-3)).toEqual([expect.any(Date), 2, 10]);
      });

      it('sin el campo, 400 sin cerrar', async () => {
        const res = await finalizar(cuerpo);
        expect(res.status).toHaveBeenCalledWith(400);
        expect(llamadas('fotos_fin_omitidas_por = ?')).toHaveLength(0);
      });
    });

    it('la ficha dice a cada uno si puede y trae la marca como booleano', async () => {
      const ver = async (user) => {
        bd([EQUIPO], { asig: marcado() });
        const res = mockRes();
        await getAsignacion(mockReq({ params: { id: '10' }, user }), res, mockNext());
        return res._json.data;
      };
      const delTecnico = await ver(TEC);
      expect(delTecnico.puede_omitir_fotos).toBe(true);
      expect(delTecnico.trabajo.fotos_opcionales).toBe(true);
      expect(delTecnico).not.toHaveProperty('trabajo_fotos_opcionales');
      expect((await ver(PERSONA)).puede_omitir_fotos).toBe(false);
    });

    it('también va en la respuesta de una acción: la pantalla pisa la ficha con ella', async () => {
      bd([EQUIPO], { asig: marcado({ fotos_inicio_omitidas_at: new Date() }) });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '10' }, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.puede_omitir_fotos).toBe(true);
    });
  });

  describe('ver', () => {
    it('la marca de fin del evento pegado al cierre no llega a un coordinador, aunque gestione', async () => {
      const fin = new Date('2026-10-11T18:00:00Z');
      bd([], { asig: fila({ estado: 'finalizada', fin_servicio_at: fin, finalizado_at: new Date(fin.getTime() + 5 * 60000) }) });
      const coordGestor = { id: 6, roles: ['gestor'], permissions: ['manage_trabajos', 'revisar_fin_evento'] };
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: coordGestor }), res, mockNext());
      expect(res._json.data).not.toHaveProperty('revisar_fin_evento');
      // Y a gestión ajena al trabajo sí
      const res2 = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res2, mockNext());
      expect(res2._json.data.revisar_fin_evento).toEqual({ motivo: 'pegado', minutos: 5, umbral_min: 15 });
    });

    it('la ficha trae el trabajo como objeto, sin las columnas sueltas del JOIN', async () => {
      bd();
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());

      const asig = res._json.data;
      expect(asig.trabajo).toEqual(expect.objectContaining({
        id: 40, nombre: 'Maratón', descripcion: 'Cobertura', ubicacion: 'Retiro',
        coordinador: { id: 5, nombre: 'Carla', apellidos: 'Ruiz' },
        coordinadores: [{ id: 5, nombre: 'Carla', apellidos: 'Ruiz' }, { id: 6, nombre: 'Pablo', apellidos: 'Gil' }],
      }));
      expect(asig).not.toHaveProperty('trabajo_nombre');
      expect(asig.trabajo_id).toBe(40);
    });

    it('v75: el teléfono de contacto del trabajo llega a la tarjeta de la ambulancia, y sin él null', async () => {
      bd([], { asig: fila({ trabajo_telefono_contacto: '600 12 34 56' }) });
      let res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());
      expect(res._json.data.trabajo.telefono_contacto).toBe('600 12 34 56');
      expect(res._json.data).not.toHaveProperty('trabajo_telefono_contacto');

      bd();
      res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());
      expect(res._json.data.trabajo.telefono_contacto).toBeNull();
    });

    it('una asignación del modelo antiguo sale con trabajo null', async () => {
      bd([], { asig: fila({ trabajo_id: null, trabajo_nombre: null, trabajo_coordinador_id: null }) });
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());
      expect(res._json.data.trabajo).toBeNull();
    });

    it('el coordinador del trabajo la ve aunque no vaya en ella (D2); un ajeno no', async () => {
      bd();
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: COORD }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);

      const res2 = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: AJENO }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(403);
    });

    it('cualquier coordinador del trabajo la ve, no solo el principal (v35)', async () => {
      bd();
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: { ...COORD, id: 6 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('ser coordinador no deja operarla: activar sigue pidiendo ser responsable', async () => {
      bd();
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '10' }, user: COORD }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
      expect(esCoordinador({ trabajo: { coordinadores: [{ id: 5 }, { id: 6 }] } }, 6)).toBe(true);
      // Lo que manda es la lista, no el principal suelto
      expect(esCoordinador({ trabajo: { coordinador: { id: 5 }, coordinadores: [] } }, 5)).toBe(false);
      expect(esCoordinador({ trabajo: null }, 5)).toBe(false);
    });

    it('el listado filtra por trabajo, o por las que no tienen', async () => {
      bd([['COUNT(*) AS total', [[{ total: 0 }]]]]);
      await listAsignaciones(mockReq({ query: { trabajo_id: '40' }, user: ADMIN }), mockRes(), mockNext());
      const [sqlCount, paramsCount] = llamadas('COUNT(*) AS total')[0];
      expect(sqlCount).toContain('al.trabajo_id = ?');
      expect(paramsCount).toContain(40);

      query.mockClear();
      await listAsignaciones(mockReq({ query: { trabajo_id: 'sin' }, user: ADMIN }), mockRes(), mockNext());
      expect(llamadas('COUNT(*) AS total')[0][0]).toContain('al.trabajo_id IS NULL');
    });
  });

  describe('crear dentro de un trabajo', () => {
    const CUERPO = { trabajo_id: 40, vehicle_id: 7, responsables: [2],
                     fecha_inicio: '2026-11-01 08:00:00', fecha_fin: '2026-11-01 20:00:00' };
    const crear = async (body = CUERPO) => {
      const res = mockRes();
      await createAsignacion(mockReq({ body, user: ADMIN }), res, mockNext());
      return res;
    };

    it('guarda el trabajo_id y sincroniza el estado del trabajo en la misma transacción', async () => {
      bd();
      const res = await crear();

      expect(res.status).toHaveBeenCalledWith(201);
      const [, params] = llamadas('INSERT INTO asignaciones_libres')[0];
      // trabajo_id, y detrás horario_propio (v39): sin horario, sigue al del trabajo
      expect(params.slice(-2)).toEqual([40, 0]);
      expect(llamadas('UPDATE trabajos SET estado')).toHaveLength(1);
      expect(res._json.data.fuera_del_trabajo).toBe(false);
    });

    it('fechas fuera de las del trabajo: se guarda igual, con aviso (D4)', async () => {
      bd();
      const res = await crear({ ...CUERPO, fecha_fin: '2026-11-02 01:00:00' });
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res._json.data.fuera_del_trabajo).toBe(true);
    });

    it('la misma ambulancia no va dos veces en el trabajo (D5)', async () => {
      bd([['WHERE trabajo_id = ? AND vehicle_id = ?', [[{ id: 3 }]]]]);
      const res = await crear();
      expect(res.status).toHaveBeenCalledWith(400);
      expect(llamadas('INSERT INTO asignaciones_libres')).toHaveLength(0);
    });

    it('trabajo inexistente → 404; cerrado → 400; en ninguno se inserta', async () => {
      bd([['t.fecha_fin\n     FROM trabajos t WHERE t.id = ?', [[]]]]);
      expect((await crear()).status).toHaveBeenCalledWith(404);

      bd([['t.fecha_fin\n     FROM trabajos t WHERE t.id = ?', [[{ ...TRABAJO_40, estado: 'finalizado' }]]]]);
      expect((await crear()).status).toHaveBeenCalledWith(400);
      expect(llamadas('INSERT INTO asignaciones_libres')).toHaveLength(0);
    });

    it('sin trabajo_id (frontend anterior) no mira trabajos ni sincroniza nada', async () => {
      bd();
      const { trabajo_id, ...suelta } = CUERPO;
      const res = await crear(suelta);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(llamadas('FROM trabajos t WHERE t.id = ?')).toHaveLength(0);
      expect(llamadas('UPDATE trabajos')).toHaveLength(0);
    });
  });

  describe('conductor de la ambulancia de un trabajo', () => {
    const CUERPO = { trabajo_id: 40, vehicle_id: 7, responsables: [2],
                     fecha_inicio: '2026-11-01 08:00:00', fecha_fin: '2026-11-01 20:00:00' };
    const equipoIns = () => llamadas('INSERT IGNORE INTO trabajo_usuarios').map(([, p]) => p);
    const editar = async (body, asig = fila()) => {
      bd([], { asig });
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body, user: ADMIN }), res, mockNext());
      return res;
    };

    it('crear con trabajo y dos conductores los mete a los dos en el equipo del trabajo', async () => {
      bd();
      const res = mockRes();
      await createAsignacion(mockReq({ body: { ...CUERPO, responsables: [2, 3] }, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
      expect(equipoIns()).toEqual(expect.arrayContaining([[40, 2], [40, 3]]));
    });

    it('crear con trabajo y un conductor lo mete en el equipo del trabajo', async () => {
      bd();
      const res = mockRes();
      await createAsignacion(mockReq({ body: CUERPO, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(201);
      expect(equipoIns()).toContainEqual([40, 2]);
    });

    it('crear solo personal con dos responsables no da ese 400', async () => {
      bd();
      const { vehicle_id, ...sinVeh } = CUERPO;
      const res = mockRes();
      await createAsignacion(mockReq({ body: { ...sinVeh, solo_personal: true, responsables: [2, 3] }, user: ADMIN }),
        res, mockNext());
      expect(res.status).not.toHaveBeenCalledWith(400);
    });

    it('editar con responsables [2, 3] en una de trabajo → 200 y entran los dos en el equipo', async () => {
      expect((await editar({ responsables: [2, 3] })).status).toHaveBeenCalledWith(200);
      expect(equipoIns()).toEqual(expect.arrayContaining([[40, 2], [40, 3]]));
    });

    it('editar con responsables [3] → 200 y el conductor entra en el equipo', async () => {
      const res = await editar({ responsables: [3] });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(equipoIns()).toContainEqual([40, 3]);
    });

    it('formato viejo (user_id suelto) no se valida aunque la antigua lleve varios', async () => {
      bd([['SELECT au.user_id, au.rol, au.orden', [[
        { user_id: 2, rol: 'responsable', orden: 0, nombre: 'A', username: 'a' },
        { user_id: 3, rol: 'responsable', orden: 1, nombre: 'B', username: 'b' }]]]]);
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { user_id: 2, notas: 'x' }, user: ADMIN }),
        res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('una libre (sin trabajo) sigue admitiendo varios responsables', async () => {
      const res = await editar({ responsables: [2, 3] }, fila({ trabajo_id: null, trabajo_nombre: null, trabajo_coordinador_id: null }));
      expect(res.status).toHaveBeenCalledWith(200);
      expect(equipoIns()).toHaveLength(0);
    });
  });

  describe('editar, cancelar y borrar', () => {
    const editar = async (body, asig = fila()) => {
      bd([], { asig });
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body, user: ADMIN }), res, mockNext());
      return res;
    };

    it('la última ambulancia se puede cancelar: el trabajo se queda sin ninguna y vuelve a programado', async () => {
      bd([], { estadosTrabajo: ['cancelada'] });
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { estado: 'cancelada' }, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('UPDATE trabajos SET estado')[0][1][0]).toBe('programado');
    });

    it('cancelar la última que faltaba deja el trabajo pendiente de cierre y avisa al coordinador', async () => {
      bd([], { estadosTrabajo: ['finalizada', 'cancelada'] });
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { estado: 'cancelada' }, user: ADMIN }), res, mockNext());
      await vaciarAvisos();

      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('UPDATE trabajos SET estado')[0][1][0]).toBe('pendiente_cierre');
      expect(avisos.avisarTrabajoPendienteCierre).toHaveBeenCalledWith(expect.objectContaining({ id: 40 }));
    });

    it('editar notas no toca el estado del trabajo', async () => {
      const res = await editar({ notas: 'Llevar camilla' });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('UPDATE trabajos')).toHaveLength(0);
    });

    it('pasar a otro trabajo: se guarda y se sincronizan los dos', async () => {
      const res = await editar({ trabajo_id: 41 });
      expect(res.status).toHaveBeenCalledWith(200);
      const [sql, params] = llamadas('UPDATE asignaciones_libres SET')[0];
      expect(sql).toContain('trabajo_id   = COALESCE(?, trabajo_id)');
      expect(params).toContain(41);
      // El WHERE repite el candado de la evidencia, como con el vehículo
      expect(params[params.length - 1]).toBe(1);
      expect(llamadas('UPDATE trabajos SET estado').map(([, p]) => p[1]).sort()).toEqual([40, 41]);
      // Cada sincronización bloquea antes la fila de su trabajo
      expect(llamadas('FROM trabajos WHERE id = ? FOR UPDATE').map(([, p]) => p[0]).sort()).toEqual([40, 41]);
    });

    it('a otro trabajo, solo sin empezar y sin evidencia', async () => {
      expect((await editar({ trabajo_id: 41 }, fila({ estado: 'activa' }))).status).toHaveBeenCalledWith(400);

      bd([], { evidencias: [{ id: 1, tipo_imagen: 'frontal', momento: 'inicio' }] });
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { trabajo_id: 41 }, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('no se puede dejar sin trabajo: una asignación siempre va en uno', async () => {
      expect((await editar({ trabajo_id: null })).status).toHaveBeenCalledWith(400);
    });

    it('cambiar a una ambulancia que ya va en el trabajo → 400 (D5)', async () => {
      bd([['WHERE trabajo_id = ? AND vehicle_id = ?', [[{ id: 3 }]]]]);
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { vehicle_id: 8 }, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      const [, params] = llamadas('WHERE trabajo_id = ? AND vehicle_id = ?')[0];
      expect(params).toEqual([40, 8, 10]);
    });

    it('borrar, aunque sea la última, resincroniza el trabajo', async () => {
      bd([['SELECT id, estado, trabajo_id FROM asignaciones_libres', [[{ id: 10, estado: 'programada', trabajo_id: 40 }]]]],
         { estadosTrabajo: [] });
      const res = mockRes();
      await deleteAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('UPDATE trabajos SET estado')).toHaveLength(0);   // sin ninguna fila: no se toca
    });
  });

  describe('ciclo de vida', () => {
    it('activar la primera ambulancia pone el trabajo en marcha', async () => {
      bd([], { estadosTrabajo: ['activa', 'programada'] });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('UPDATE trabajos SET estado')[0][1][0]).toBe('activo');
    });

    it('finalizar la última: el trabajo queda pendiente de cierre y se avisa al coordinador (D3)', async () => {
      bd([], {
        asig: fila({ estado: 'activa', motivo_fin: 'Acabó antes la carrera' }),
        evidencias: progresoCompletoRows(),
        estadosTrabajo: ['finalizada', 'finalizada'],
      });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '10' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: ADMIN,
      }), res, mockNext());
      await vaciarAvisos();

      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('UPDATE trabajos SET estado')[0][1][0]).toBe('pendiente_cierre');
      expect(avisos.avisarTrabajoPendienteCierre).toHaveBeenCalledTimes(1);
    });

    it('finalizar sin ser la última: el trabajo sigue activo y no se avisa', async () => {
      bd([], {
        asig: fila({ estado: 'activa', motivo_fin: 'Acabó antes la carrera' }),
        evidencias: progresoCompletoRows(),
        estadosTrabajo: ['finalizada', 'activa'],
      });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '10' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: ADMIN,
      }), res, mockNext());
      await vaciarAvisos();

      expect(res.status).toHaveBeenCalledWith(200);
      expect(avisos.avisarTrabajoPendienteCierre).not.toHaveBeenCalled();
    });
  });

  // ── Solo personal (v43): un grupo sin ambulancia dentro del trabajo ──
  describe('solo personal (v43)', () => {
    const personalFila = (over = {}) => fila({
      vehicle_id: null, solo_personal: 1, matricula: null, vehiculo_alias: null, ...over });
    const CUERPO = { trabajo_id: 40, solo_personal: true, responsables: [2], personal: [3],
                     fecha_inicio: '2026-11-01 08:00:00', fecha_fin: '2026-11-01 20:00:00' };
    const crear = async (body) => {
      const res = mockRes();
      await createAsignacion(mockReq({ body, user: ADMIN }), res, mockNext());
      return res;
    };

    it('se crea sin vehículo ni km, sin mirar la flota ni D5', async () => {
      bd([], { asig: personalFila() });
      const res = await crear(CUERPO);

      expect(res.status).toHaveBeenCalledWith(201);
      const [, params] = llamadas('INSERT INTO asignaciones_libres')[0];
      expect(params[0]).toBeNull();              // vehicle_id
      expect(params[5]).toBeNull();              // km_inicio
      expect(params.slice(-3)).toEqual([1, 40, 0]); // solo_personal, trabajo_id, horario_propio
      expect(llamadas('SELECT id FROM vehicles')).toHaveLength(0);
      expect(llamadas('WHERE trabajo_id = ? AND vehicle_id = ?')).toHaveLength(0);
      expect(res._json.data.vehiculo_ocupado).toEqual([]);
      expect(res._json.data.solo_personal).toBe(true);
      expect(res._json.data.progreso.inicio).toEqual({ completado: 0, total: 0, faltantes: [], completo: true });
    });

    it.each([
      ['con vehículo', { vehicle_id: 7 }, 'no lleva ambulancia'],
      ['con km', { km_inicio: 1000 }, 'no lleva km'],
      ['fuera de un trabajo', { trabajo_id: undefined }, 'tiene que ir en un trabajo'],
    ])('400 %s', async (_c, extra, texto) => {
      bd();
      const res = await crear({ ...CUERPO, ...extra });
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toContain(texto);
      expect(llamadas('INSERT INTO asignaciones_libres')).toHaveLength(0);
    });

    it('una ambulancia sin vehicle_id sigue siendo 400', async () => {
      bd();
      const { solo_personal, ...sinTipo } = CUERPO;
      const res = await crear(sinTipo);
      expect(res.status).toHaveBeenCalledWith(400);
    });

    it('el coordinador la inicia (en una ambulancia no puede) y no se mira ninguna ambulancia ocupada', async () => {
      bd([], { asig: personalFila() });
      const res = mockRes();
      await activarAsignacion(mockReq({ params: { id: '10' }, user: COORD }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('al.finalizado_at IS NULL AND al.fecha_fin > ?')).toHaveLength(0);

      // Cualquier coordinador, no solo el principal; un ajeno, no
      const res2 = mockRes();
      await activarAsignacion(mockReq({ params: { id: '10' }, user: AJENO }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(403);
    });

    it('la llegada no pide fotos de inicio', async () => {
      bd([], { asig: personalFila({ estado: 'activa', inicio_real_at: new Date(T0) }) });
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '10' }, user: { ...COORD, id: 6 } }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas('SET llegada_servicio_at')).toHaveLength(1);
      expect(llamadas('SELECT tipo_imagen, momento FROM vehicle_images')).toHaveLength(0);
    });

    it('el coordinador la finaliza sin fotos ni km, y no toca ningún vehículo', async () => {
      bd([], {
        asig: personalFila({ estado: 'activa', inicio_real_at: new Date(T0), motivo_fin: 'Acabó antes la carrera' }),
        estadosTrabajo: ['finalizada'],
      });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '10' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: COORD,
      }), res, mockNext());

      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas("SET\n             estado         = 'finalizada'")).toHaveLength(1);
      expect(llamadas('UPDATE vehicles')).toHaveLength(0);
    });

    it('al finalizar, unos km son 400', async () => {
      bd([], { asig: personalFila({ estado: 'activa', motivo_fin: 'Acabó antes la carrera' }) });
      const res = mockRes();
      await finalizarAsignacion(mockReq({
        params: { id: '10' }, body: { revision_material: REV_OK, comprobaciones_fin: COMP_OK, material_usado: 'Nada', km_fin: 1200 }, user: ADMIN,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(llamadas('UPDATE asignaciones_libres')).toHaveLength(0);
    });

    it('fotos: 400 y se borra la imagen que ya guardó el middleware; incidencias: 400', async () => {
      bd([], { asig: personalFila({ estado: 'activa' }) });
      const res = mockRes();
      await uploadEvidencia(mockReq({
        params: { id: '10' }, body: { tipo_imagen: 'frontal', momento: 'inicio' }, user: ADMIN,
        processedFile: { url: '/uploads/x.jpg' },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(deleteFile).toHaveBeenCalledWith('/uploads/x.jpg');
      expect(llamadas('INSERT INTO vehicle_images')).toHaveLength(0);

      const res2 = mockRes();
      await crearIncidenciaDesdeAsignacion(mockReq({
        params: { id: '10' }, body: { descripcion: 'Golpe' }, user: { ...ADMIN, permissions: ['manage_incidencias'] },
      }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(400);
      expect(llamadas('INSERT INTO vehicle_incidencias')).toHaveLength(0);
    });

    it('editar: ni ponerle vehículo ni cambiar el tipo', async () => {
      bd([], { asig: personalFila() });
      const res = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { vehicle_id: 7 }, user: ADMIN }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);

      const res2 = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { solo_personal: false }, user: ADMIN }), res2, mockNext());
      expect(res2.status).toHaveBeenCalledWith(400);

      // Y una ambulancia no pasa a solo personal
      bd();
      const res3 = mockRes();
      await updateAsignacion(mockReq({ params: { id: '10' }, body: { solo_personal: true }, user: ADMIN }), res3, mockNext());
      expect(res3.status).toHaveBeenCalledWith(400);
      expect(llamadas('UPDATE asignaciones_libres')).toHaveLength(0);
    });

    it('editar fechas y equipo de una de solo personal funciona y no busca ambulancia ocupada', async () => {
      bd([], { asig: personalFila() });
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '10' }, body: { notas: 'Puesto 2', fecha_fin: new Date(T0 + 2 * 86400000).toISOString().slice(0, 16) },
        user: ADMIN,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(llamadas("SELECT 'asignacion' AS origen")).toHaveLength(0);
    });
  });

  describe('jornadas por día (v39)', () => {
    const PLANTILLA = [
      { id: 1, inicio: new Date(T0 + 3600000), fin: new Date(T0 + 5 * 3600000) },
      { id: 2, inicio: new Date(T0 + 86400000 + 3600000), fin: new Date(T0 + 86400000 + 5 * 3600000) },
    ];
    const plantilla = ['FROM trabajo_jornadas', [PLANTILLA]];
    const insertadas = () => llamadas('INSERT INTO asignacion_jornadas');
    const iso = (ms) => new Date(T0 + ms).toISOString().slice(0, 16);

    it('la ficha trae las jornadas y si el horario es propio', async () => {
      bd([['FROM asignacion_jornadas j', [[{ id: 3, inicio: new Date(T0), fin: new Date(T0 + 3600000), cierre_auto: 1 }]]]],
        { asig: fila({ horario_propio: 1 }) });
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());
      expect(res._json.data.horario_propio).toBe(true);
      expect(res._json.data.jornadas).toEqual([expect.objectContaining({ id: 3, cierre_auto: true })]);
    });

    it('sin trabajo no hay jornadas ni se consultan', async () => {
      bd([], { asig: fila({ trabajo_id: null, trabajo_nombre: null, trabajo_coordinador_id: null }) });
      const res = mockRes();
      await getAsignacion(mockReq({ params: { id: '10' }, user: ADMIN }), res, mockNext());
      expect(res._json.data.jornadas).toEqual([]);
      expect(llamadas('asignacion_jornadas')).toHaveLength(0);
    });

    describe('crear', () => {
      const CUERPO = { trabajo_id: 40, vehicle_id: 7, responsables: [2],
                       fecha_inicio: new Date(T0).toISOString().slice(0, 19).replace('T', ' '),
                       fecha_fin: new Date(T0 + 2 * 86400000).toISOString().slice(0, 19).replace('T', ' ') };
      const crear = async (body) => {
        const res = mockRes();
        await createAsignacion(mockReq({ body, user: ADMIN }), res, mockNext());
        return res;
      };

      it('sin horario hereda el del trabajo', async () => {
        bd([plantilla]);
        const res = await crear(CUERPO);
        expect(res.status).toHaveBeenCalledWith(201);
        expect(insertadas()).toHaveLength(2);
        expect(llamadas('INSERT INTO asignaciones_libres')[0][1].slice(-1)).toEqual([0]);
        // La plantilla se lee tras el bloqueo del trabajo (su foto no puede
        // ser anterior a la de sincronizarEstadoTrabajo)
        const sqls = query.mock.calls.map(([q]) => q);
        expect(sqls.findIndex(q => q.includes('FROM trabajo_jornadas')))
          .toBeGreaterThan(sqls.findIndex(q => q.includes('FROM trabajos WHERE id = ? FOR UPDATE')));
      });

      it('con horario lleva el suyo y queda marcado como propio', async () => {
        bd([plantilla]);
        const res = await crear({ ...CUERPO, horario: [{ inicio: iso(7200000), fin: iso(3 * 3600000) }] });
        expect(res.status).toHaveBeenCalledWith(201);
        expect(insertadas()).toHaveLength(1);
        expect(llamadas('INSERT INTO asignaciones_libres')[0][1].slice(-1)).toEqual([1]);
        expect(llamadas('FROM trabajo_jornadas')).toHaveLength(0);
      });

      it('400 con horario y sin trabajo; 400 si se sale de sus fechas', async () => {
        bd();
        const { trabajo_id, ...suelta } = CUERPO;
        const res = await crear({ ...suelta, horario: [] });
        expect(res.status).toHaveBeenCalledWith(400);

        const res2 = await crear({ ...CUERPO, horario: [{ inicio: iso(-7200000), fin: iso(-3600000) }] });
        expect(res2.status).toHaveBeenCalledWith(400);
        expect(llamadas('INSERT INTO asignaciones_libres')).toHaveLength(0);
      });
    });

    describe('editar', () => {
      const editar = async (body, asig = fila()) => {
        bd([plantilla], { asig });
        const res = mockRes();
        await updateAsignacion(mockReq({ params: { id: '10' }, body, user: ADMIN }), res, mockNext());
        return res;
      };

      it('mandar un horario lo hace propio', async () => {
        const res = await editar({ horario: [{ inicio: iso(7200000), fin: iso(3 * 3600000) }] });
        expect(res.status).toHaveBeenCalledWith(200);
        expect(llamadas('SET horario_propio = ?')[0][1]).toEqual([1, 10]);
        expect(insertadas()).toHaveLength(1);
      });

      it('«igual que el trabajo» vuelve a heredar', async () => {
        const res = await editar({ horario_propio: false },
          fila({ horario_propio: 1, fecha_fin: new Date(T0 + 2 * 86400000) }));
        expect(res.status).toHaveBeenCalledWith(200);
        expect(llamadas('SET horario_propio = ?')[0][1]).toEqual([0, 10]);
        expect(insertadas()).toHaveLength(2);
      });

      it('si sigue al trabajo y cambian sus fechas, se recalculan sus jornadas', async () => {
        const nuevoFin = new Date(T0 + 86400000 / 2).toISOString().slice(0, 16);
        const res = await editar({ fecha_fin: nuevoFin });
        expect(res.status).toHaveBeenCalledWith(200);
        // ya no va el segundo día: solo hereda el primero
        expect(insertadas()).toHaveLength(1);
      });

      it('editar solo las notas no toca las jornadas; con horario propio, cambiar fechas tampoco', async () => {
        await editar({ notas: 'Camilla' });
        expect(llamadas('DELETE FROM asignacion_jornadas')).toHaveLength(0);

        const fin = new Date(T0 + 86400000 / 2).toISOString().slice(0, 16);
        await editar({ fecha_fin: fin }, fila({ horario_propio: 1 }));
        expect(llamadas('DELETE FROM asignacion_jornadas')).toHaveLength(0);
      });
    });
  });
  // ── Revisión de material (v50) ─────────────────────────
  describe('revisión de material (v50)', () => {
    const TEC = { id: 2, roles: ['tecnico'], permissions: [] };
    const ya = { id: 1, momento: 'inicio', faltan: 0, nota: null, created_at: new Date(), user_id: 2, user_nombre: 'T', user_apellidos: 'U' };
    const REV_FALTA = { items: [{ producto_id: 1, presente: true }, { producto_id: 2, presente: false }], nota: 'Se quedó en la base' };
    const iniciada = (over = {}) => ({ estado: 'activa', inicio_real_at: new Date(), revision_material_exenta: 0, ...over });
    const huboInsertCabecera = () => query.mock.calls.some(([sql]) => sql.includes('INSERT INTO asignacion_revisiones_material'));

    it('GET productos: la lista activa', async () => {
      query.mockResolvedValueOnce([PROD_REV]);
      const res = mockRes();
      await productosRevision(mockReq({ user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data).toEqual(PROD_REV);
    });

    it('inicio todo presente: guarda, audita y no avisa', async () => {
      mockAsignacionCompleta(iniciada());
      mockProductosRevision();
      mockGuardarRevision();
      mockAsignacionCompleta(iniciada({ num_revisiones_material: 1, revisionesRows: { cab: [ya] } }));
      const res = mockRes();
      await registrarRevisionInicio(mockReq({ params: { id: '1' }, body: REV_OK, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(huboInsertCabecera()).toBe(true);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'revision_material_inicio' }));
      expect(avisos.avisarFaltaMaterial).not.toHaveBeenCalled();
    });

    it('inicio con faltas: audita con los nombres y avisa a administración', async () => {
      mockAsignacionCompleta(iniciada());
      mockProductosRevision();
      mockGuardarRevision();
      mockAsignacionCompleta(iniciada({ num_revisiones_material: 1, revisionesRows: { cab: [{ ...ya, faltan: 1 }] } }));
      const res = mockRes();
      await registrarRevisionInicio(mockReq({ params: { id: '1' }, body: REV_FALTA, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'revision_material_inicio', details: expect.objectContaining({ faltan: ['DESA'] }),
      }));
      expect(avisos.avisarFaltaMaterial).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'inicio', ['DESA'], 'Se quedó en la base');
    });

    it('con faltas y sin nota: 400 y nada escrito', async () => {
      mockAsignacionCompleta(iniciada());
      mockProductosRevision();
      const res = mockRes();
      await registrarRevisionInicio(mockReq({
        params: { id: '1' }, body: { items: REV_FALTA.items }, user: TEC,
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(huboInsertCabecera()).toBe(false);
    });

    it('segundo envío: 200 con ya_registrada, sin escribir, auditar ni avisar', async () => {
      mockAsignacionCompleta(iniciada({ num_revisiones_material: 1, revisionesRows: { cab: [ya] } }));
      const res = mockRes();
      await registrarRevisionInicio(mockReq({ params: { id: '1' }, body: REV_OK, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.ya_registrada).toBe(true);
      expect(huboInsertCabecera()).toBe(false);
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('doble toque en carrera (ER_DUP_ENTRY): mismo 200 idempotente', async () => {
      mockAsignacionCompleta(iniciada());
      mockProductosRevision();
      transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }));
      mockAsignacionCompleta(iniciada({ num_revisiones_material: 1, revisionesRows: { cab: [ya] } }));
      const res = mockRes();
      await registrarRevisionInicio(mockReq({ params: { id: '1' }, body: REV_OK, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res._json.data.ya_registrada).toBe(true);
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('sin «Inicio de la asignación»: 400', async () => {
      mockAsignacionCompleta({ estado: 'programada', inicio_real_at: null, revision_material_exenta: 0 });
      const res = mockRes();
      await registrarRevisionInicio(mockReq({ params: { id: '1' }, body: REV_OK, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/Inicio de la asignación/);
    });

    it('el personal del equipo no la hace: 403', async () => {
      mockAsignacionCompleta(iniciada({ miembros: [
        { user_id: 2, rol: 'responsable', orden: 0 }, { user_id: 5, rol: 'personal', orden: 1 },
      ] }));
      const res = mockRes();
      await registrarRevisionInicio(mockReq({
        params: { id: '1' }, body: REV_OK, user: { id: 5, roles: ['tecnico'], permissions: [] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(403);
    });

    it('solo personal: 400, no lleva revisión', async () => {
      mockAsignacionCompleta(iniciada({ solo_personal: 1, vehicle_id: null }));
      const res = mockRes();
      await registrarRevisionInicio(mockReq({ params: { id: '1' }, body: REV_OK, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/no lleva revisión/);
    });

    it('«Inicio evento/servicio» con la revisión de inicio pendiente: 400 sin sellar', async () => {
      const inicioCompleto = IMAGEN_TIPOS_INICIO.map(t => ({ tipo_imagen: t, momento: 'inicio' }));
      query.mockResolvedValueOnce([[{ id: 1, vehicle_id: 1, user_id: 2, estado: 'activa', inicio_real_at: new Date(),
        llegada_servicio_at: null, matricula: 'ABC1234', revision_material_exenta: 0 }]]);
      query.mockResolvedValueOnce([[{ user_id: 2, rol: 'responsable', orden: 0 }]]);
      query.mockResolvedValueOnce([[]]);
      query.mockResolvedValueOnce([[]]);
      query.mockResolvedValueOnce([inicioCompleto]);
      const res = mockRes();
      await registrarLlegada(mockReq({ params: { id: '1' }, user: TEC }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/revisión de material de inicio/);
      expect(query.mock.calls.some(([sql]) => /SET llegada_servicio_at/.test(sql))).toBe(false);
    });

    describe('al finalizar', () => {
      const cierre = (over = {}) => mockAsignacionCompleta({
        estado: 'activa', fecha_fin: new Date(Date.now() - 3600000), ...over,
      });
      const finalizar = (body) => finalizarAsignacion(
        mockReq({ params: { id: '1' }, body: { comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', ...body }, user: TEC }),
        mockRes(), mockNext());

      it('sin la revisión de inicio: 400', async () => {
        cierre({ revision_material_exenta: 0 });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: { comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', revision_material: REV_OK }, user: TEC,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toMatch(/INICIO/);
        expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE asignaciones_libres SET'))).toBe(false);
      });

      it('sin revision_material en el cuerpo: 400 que manda actualizar la app', async () => {
        cierre();
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: { comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TEC,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res._json.message).toMatch(/vuelve a abrir la app/);
      });

      it('con faltas y sin nota: 400 y nada escrito', async () => {
        cierre();
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: { comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material', revision_material: { items: REV_FALTA.items } }, user: TEC,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(400);
        expect(query.mock.calls.some(([sql]) => sql.includes('UPDATE asignaciones_libres SET'))).toBe(false);
        expect(huboInsertCabecera()).toBe(false);
      });

      it('correcto: inserta cabecera e items después del UPDATE del cierre', async () => {
        cierre();
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([{ affectedRows: 1 }]);
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });
        await finalizar({ revision_material: { ...REV_OK, nota: ' Todo bien ' } });
        const sqls = query.mock.calls.map(([sql]) => sql);
        const iUpd = sqls.findIndex(q => q.includes('UPDATE asignaciones_libres SET'));
        const iRev = sqls.findIndex(q => q.includes('INSERT INTO asignacion_revisiones_material'));
        expect(iUpd).toBeGreaterThan(-1);
        expect(iRev).toBeGreaterThan(iUpd);
        expect(query.mock.calls[iRev][1].slice(0, 5)).toEqual([1, 'fin', 0, 'Todo bien', 2]);
        expect(sqls.filter(q => q.includes('INSERT INTO asignacion_revision_material_items'))).toHaveLength(2);
        expect(avisos.avisarFaltaMaterial).not.toHaveBeenCalled();
      });

      it('falta algo y la de inicio estaba completa: avisa una vez', async () => {
        cierre({ num_revisiones_material: 1, revisionesRows: { cab: [{ ...ya, faltan: 0 }] } });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([{ affectedRows: 1 }]);
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });
        await finalizar({ revision_material: REV_FALTA });
        expect(avisos.avisarFaltaMaterial).toHaveBeenCalledTimes(1);
        expect(avisos.avisarFaltaMaterial).toHaveBeenCalledWith(expect.anything(), 'fin', ['DESA'], 'Se quedó en la base');
      });

      it('falta algo y la de inicio ya tenía faltas: NO hay segundo aviso, pero se guarda y se audita', async () => {
        cierre({ num_revisiones_material: 1, revisionesRows: { cab: [{ ...ya, faltan: 1 }] } });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([{ affectedRows: 1 }]);
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });
        await finalizar({ revision_material: REV_FALTA });
        expect(avisos.avisarFaltaMaterial).not.toHaveBeenCalled();
        expect(huboInsertCabecera()).toBe(true);
        expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
          action: 'finalize_asignacion',
          details: expect.objectContaining({ revision_material: { faltan: ['DESA'], nota: 'Se quedó en la base' } }),
        }));
      });

      it('falta algo y la falta de inicio ya se repuso: avisa (es un problema nuevo)', async () => {
        cierre({ num_revisiones_material: 1, revisionesRows: { cab: [{ ...ya, faltan: 1, repuesto_at: new Date('2026-12-06T10:00:00Z') }] } });
        query.mockResolvedValueOnce([progresoCompletoRows()]);
        mockProductosRevision();
        query.mockResolvedValueOnce([{ affectedRows: 1 }]);
        mockGuardarRevision();
        mockAsignacionCompleta({ estado: 'finalizada' });
        await finalizar({ revision_material: REV_FALTA });
        expect(avisos.avisarFaltaMaterial).toHaveBeenCalledTimes(1);
      });

      it('solo personal: cierra sin revisión', async () => {
        cierre({ solo_personal: 1, vehicle_id: null });
        query.mockResolvedValueOnce([[]]);   // getProgreso: sin fotos
        query.mockResolvedValueOnce([{ affectedRows: 1 }]);
        mockAsignacionCompleta({ estado: 'finalizada' });
        const res = mockRes();
        await finalizarAsignacion(mockReq({
          params: { id: '1' }, body: { comprobaciones_fin: COMP_OK, material_usado: 'Sin gasto de material' }, user: TEC,
        }), res, mockNext());
        expect(res.status).toHaveBeenCalledWith(200);
        expect(huboInsertCabecera()).toBe(false);
      });
    });

    it('cambiar de vehículo con la revisión de inicio guardada: 400', async () => {
      mockAsignacionCompleta(iniciada({ num_revisiones_material: 1, revisionesRows: { cab: [ya] } }));
      query.mockResolvedValueOnce([[{ id: 9, deleted_at: null }]]);   // el vehículo nuevo
      const res = mockRes();
      await updateAsignacion(mockReq({
        params: { id: '1' }, body: { vehicle_id: 9 }, user: { id: 9, roles: ['administrador'], permissions: ['manage_trabajos'] },
      }), res, mockNext());
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res._json.message).toMatch(/evidencia o incidencias/);
    });
  });
});
