'use strict';

/**
 * Autorización de TODAS las rutas de la API, recorridas de verdad.
 *
 * Monta el router real (routes/index.js) con la BD simulada y llama a cada
 * ruta como dos usuarios sin ningún permiso: uno SIN ROL (la mayoría de la
 * plantilla) y un técnico. Cada ruta tiene que estar en ACCESO, con una de
 * estas clases:
 *
 *   denegada    — 403 para los dos. Lo decide un middleware de la ruta.
 *   propia      — abierta, pero el listado se filtra por el usuario: se exige
 *                 que TODAS las consultas de datos lleven su id. Así se habría
 *                 pillado SEC-10 (/vehicles devolvía la flota entera a un
 *                 usuario sin rol).
 *   controlador — la autorización depende del objeto concreto (¿es mío este
 *                 servicio?) y la decide el controlador tras cargarlo. Con la
 *                 BD vacía no se puede probar aquí: la cubren los tests
 *                 unitarios del sitio que se cita.
 *   abierta     — a propósito, para cualquier sesión (o pública); con motivo.
 *   oculta      — solo administrador y superadmin, y para el resto NO EXISTE:
 *                 el mismo 404 que una ruta inventada, ni siquiera un 403
 *                 (facturas, 2026-10-04). Se prueba también con el gestor.
 *   oculta_gestion — igual, pero abierta también al gestor: no existe para
 *                 técnicos ni sin rol (reposición de material, 2026-11-30).
 *
 * Una ruta nueva sin clasificar hace fallar el test: obliga a decidir quién
 * puede usarla ANTES de que llegue a producción.
 *
 * Escalones (2026-10-04): las `denegada` tienen además un rol mínimo en NIVEL
 * (por defecto `gestion`: gestor o más). Se prueba en los dos sentidos: el
 * escalón de abajo recibe 403 y el que debe entrar NO recibe 403. Lo segundo
 * es lo que pilla una ruta mal clasificada, que si no pasaría en silencio.
 * Y un token de «Ver como» nunca abre lo del superadmin.
 */

// imapflow y mailparser solo los usa el buzón de facturas, y son pesados: el
// controlador carga el servicio al usarlo, así que los pagaba el primer
// «GET /facturas/buzon → entra» y, con toda la batería en paralelo, a veces se
// pasaba de los 5 s de Jest. Aquí solo cuenta la autorización: el servicio es
// el real, sin sus dos dependencias de red (y así nunca conecta por IMAP).
jest.mock('imapflow', () => ({ ImapFlow: jest.fn() }));
jest.mock('mailparser', () => ({ simpleParser: jest.fn() }));

const express = require('express');
const request = require('supertest');
const { query, transaction } = require('../../config/database');
const { generateAccessToken, generateImpersonationToken } = require('../../utils/jwt.utils');
const router = require('../../routes');
const { permisosDe } = require('../helpers/permisosPorRol');

const ACCESO = {
  // ── Públicas / cualquier sesión ─────────────────────────────
  'POST /csp-report':            ['abierta', 'la manda el navegador, sin token'],
  'POST /auth/login':            ['abierta', 'pública'],
  'POST /auth/refresh':          ['abierta', 'pública (va con el refresh token)'],
  'POST /auth/logout':           ['abierta', 'cierra la sesión propia'],
  'GET /auth/me':                ['abierta', 'los datos propios'],
  'POST /auth/impersonacion/fin': ['abierta', 'sin impersonación activa responde 400; solo audita'],
  'GET /':                       ['abierta', 'nombre y versión de la API'],
  'GET /features/active':        ['abierta', 'flags para pintar el menú'],
  'GET /push/vapid-public-key':  ['abierta', 'clave pública'],
  'POST /push/estado':           ['abierta', 'solo las suscripciones propias'],
  'POST /push/subscribe':        ['abierta', 'da de alta el dispositivo propio'],
  'DELETE /push/subscribe':      ['abierta', 'solo borra si es suya'],
  'POST /push/test':             ['abierta', 'aviso a uno mismo'],
  'GET /asignaciones/revision-material/productos': ['abierta', 'lista de material a revisar: id y nombre (v50)'],
  'POST /errores-cliente':       ['abierta', 'con sesión: errores que vio la app, atribuidos a quien los manda'],

  // ── Listados filtrados por usuario ──────────────────────────
  'GET /trabajos/':              ['propia'],
  'GET /trabajos/mis-trabajos':  ['propia'],
  'GET /trabajos/calendario':    ['propia'],
  'GET /trabajos/mi-calendario': ['propia'],
  'GET /asignaciones/':          ['propia'],

  // ── Por objeto, en el controlador o en ownership ────────────
  'GET /trabajos/:id':                                ['controlador', 'trabajos.controller (vistaParaUsuario)'],
  'POST /trabajos/:id/cerrar':                        ['controlador', 'trabajos.controller.cerrarTrabajo (su coordinador o MANAGE_TRABAJOS)'],
  'GET /vehicles/':                                   ['controlador', 'vehicles.controller.listVehicles (veFlota: sin permiso de flota, lista vacía sin consultar)'],
  'GET /asignaciones/:id':                            ['controlador', 'asignaciones.controller (rolEnAsignacion)'],
  'POST /asignaciones/:id/activar':                   ['controlador', 'asignaciones.controller (rolEnAsignacion)'],
  'POST /asignaciones/:id/llegada':                   ['controlador', 'asignaciones.controller (rolEnAsignacion)'],
  'POST /asignaciones/:id/omitir-fotos-inicio':       ['controlador', 'asignaciones.controller (puedeOmitirFotos)'],
  'POST /asignaciones/:id/revision-material':         ['controlador', 'asignaciones.controller (puedeOperar)'],
  'POST /asignaciones/:id/fin-servicio':              ['controlador', 'asignaciones.controller (rolEnAsignacion)'],
  'POST /asignaciones/:id/jornadas/:jornadaId/inicio': ['controlador', 'asignaciones.controller (cargarJornada → rolEnAsignacion)'],
  'POST /asignaciones/:id/jornadas/:jornadaId/fin':   ['controlador', 'asignaciones.controller (cargarJornada → rolEnAsignacion)'],
  'POST /asignaciones/:id/finalizar':                 ['controlador', 'asignaciones.controller (rolEnAsignacion)'],
  'GET /asignaciones/:id/gasto':                      ['controlador', 'gastoServicio.controller (puedeVerGasto: miembros, coordinador y gestión)'],
  'GET /asignaciones/:id/medicacion-disponible':      ['controlador', 'gastoServicio.controller (puedeApuntarGasto: miembros y gestión)'],
  'POST /asignaciones/:id/gasto':                     ['controlador', 'gastoServicio.controller (puedeApuntarGasto: miembros y gestión)'],
  'PUT /asignaciones/:id/gasto/tandas/:tandaId':      ['controlador', 'gastoServicio.controller (puedeApuntarGasto)'],
  'DELETE /asignaciones/:id/gasto/medicacion/:lineaId': ['controlador', 'gastoServicio.controller (puedeApuntarGasto)'],
  'DELETE /asignaciones/:id/gasto/botiquin/:lineaId':   ['controlador', 'gastoServicio.controller (puedeApuntarGasto)'],
  'POST /asignaciones/:id/incidencias':               ['controlador', 'asignaciones.controller (responsable o MANAGE_INCIDENCIAS)'],
  'POST /asignaciones/:id/evidencias':                ['controlador', 'ownership.requireAsignacionEvidenciaAccess'],
  'POST /vehicles/:id/images':                        ['controlador', 'ownership.requireVehicleUploadAccess + vehicles.controller (SEC-11)'],
  'POST /vehicles/:vehicleId/incidencias/:incId/comentarios':
                                                      ['controlador', 'vehicles.controller (autor, responsable o MANAGE_INCIDENCIAS)'],

  // ── Denegadas a quien no tiene permisos ─────────────────────
  'GET /users/roles':                  ['denegada'],
  'POST /users/roles':                 ['denegada'],
  'GET /users/':                       ['denegada'],
  'GET /users/:id':                    ['denegada'],
  'POST /users/':                      ['denegada'],
  'PUT /users/:id':                    ['denegada'],
  'POST /users/:id/reset-password':    ['denegada'],
  'DELETE /users/:id':                 ['denegada'],
  'GET /vehicles/tarjeta-transporte/proximas': ['denegada'],
  'GET /vehicles/alertas':             ['denegada'],
  'GET /vehicles/:id':                 ['denegada'],
  'GET /vehicles/:id/images':          ['denegada'],
  'GET /vehicles/:id/historial':       ['denegada'],
  'POST /vehicles/':                   ['denegada'],
  'PUT /vehicles/:id':                 ['denegada'],
  'DELETE /vehicles/:id':              ['denegada'],
  'GET /vehicles/:id/incidencias':     ['denegada'],
  'POST /vehicles/:id/incidencias':    ['denegada'],
  'PATCH /vehicles/:vehicleId/incidencias/:incId':   ['denegada'],
  'GET /vehicles/:id/revisiones':      ['denegada'],
  'POST /vehicles/:id/revisiones':     ['denegada'],
  'PUT /vehicles/:vehicleId/revisiones/:revId':      ['denegada'],
  'DELETE /vehicles/:vehicleId/revisiones/:revId':   ['denegada'],
  'POST /trabajos/':                   ['denegada'],
  'PUT /trabajos/:id':                 ['denegada'],
  'DELETE /trabajos/:id':              ['denegada'],
  'POST /trabajos/:id/volver-a-programado': ['denegada'],
  'GET /asignaciones/alarmas':         ['denegada'],
  'POST /asignaciones/':               ['denegada'],
  'PUT /asignaciones/:id':             ['denegada'],
  'DELETE /asignaciones/:id':          ['denegada'],
  'GET /admin/stats':                  ['denegada'],
  'GET /admin/roles-permisos':         ['denegada'],
  'GET /admin/accesos':                ['denegada'],
  'GET /admin/audit/users':            ['denegada'],
  'GET /admin/audit':                  ['denegada'],
  'GET /admin/errors':                 ['denegada'],
  'POST /admin/impersonar/:id':        ['denegada'],
  'GET /admin/backups':                ['denegada'],
  'POST /admin/backups/:nombre/descarga': ['denegada'],
  'GET /users/anonimizacion':          ['denegada'],
  'POST /users/anonimizacion/:id/conservar': ['denegada'],
  'GET /features/':                    ['denegada'],
  'PUT /features/:key':                ['denegada'],
  'GET /flota/ubicaciones':            ['denegada'],
  'GET /flota/recorrido/:asignacionId': ['denegada'],
  'GET /informes/mensual':             ['denegada'],
  'GET /informes/tecnico/:userId':      ['denegada'],
  'GET /facturas/':                    ['oculta'],
  'POST /facturas/':                   ['oculta'],
  'POST /facturas/leer':               ['oculta'],
  'GET /facturas/:id/descarga':        ['oculta'],
  'DELETE /facturas/:id':              ['oculta'],
  'GET /facturas/buzon':               ['oculta'],
  'POST /facturas/buzon/revisar':      ['oculta'],
  'GET /postulantes/buzon':            ['oculta'],
  'POST /postulantes/buzon/revisar':   ['oculta'],
  'GET /postulantes/':                 ['oculta'],
  'GET /postulantes/correcciones':     ['oculta'],
  'PATCH /postulantes/correcciones/:id': ['oculta'],
  'POST /postulantes/:id/correcciones': ['oculta'],
  'GET /postulantes/:id':              ['oculta'],
  'PATCH /postulantes/:id':            ['oculta'],
  'POST /postulantes/:id/anonimizar':  ['oculta'],
  'POST /postulantes/:id/reextraer':   ['oculta'],
  'GET /postulantes/:id/adjuntos/:adjuntoId/descarga': ['oculta'],
  'GET /almacen/productos':            ['oculta'],
  'POST /almacen/productos':           ['oculta'],
  'GET /almacen/productos/:id':        ['oculta'],
  'PUT /almacen/productos/:id':        ['oculta'],
  'PUT /almacen/lotes/:id':            ['oculta'],
  'POST /almacen/lotes/:id/recuento':  ['oculta'],
  'POST /almacen/productos/:id/recuento': ['oculta'],
  'GET /almacen/movimientos':          ['oculta'],
  'POST /almacen/movimientos':         ['oculta'],
  'GET /almacen/medicamentos':                     ['oculta'],
  'POST /almacen/medicamentos':                    ['oculta'],
  'PUT /almacen/medicamentos/:id':                 ['oculta'],
  'GET /almacen/medicacion/ubicaciones':           ['oculta'],
  'POST /almacen/medicacion/ubicaciones':          ['oculta'],
  'GET /almacen/medicacion/ubicaciones/:id':       ['oculta'],
  'PUT /almacen/medicacion/ubicaciones/:id':       ['oculta'],
  'DELETE /almacen/medicacion/ubicaciones/:id':    ['oculta'],
  'POST /almacen/medicacion/ubicaciones/:id/lotes': ['oculta'],
  'POST /almacen/medicacion/lotes/:id/uso':        ['oculta'],
  'POST /almacen/medicacion/lotes/:id/descarte':   ['oculta'],
  'POST /almacen/medicacion/lotes/:id/recuento':   ['oculta'],
  'POST /almacen/medicacion/lotes/:id/traslado':   ['oculta'],
  'POST /almacen/medicacion/lotes/:id/fecha':      ['oculta'],
  'POST /almacen/medicacion/reposiciones':         ['oculta'],
  'POST /almacen/medicacion/descartes/:id/cerrar': ['oculta'],
  'DELETE /almacen/medicacion/descartes/:id/cerrar': ['oculta'],
  'POST /almacen/medicacion/sembrar':              ['oculta'],
  'GET /almacen/medicacion/caducidades':           ['oculta'],
  'GET /almacen/medicacion/pendientes':            ['oculta'],
  'GET /almacen/medicacion/avisos':                ['oculta'],
  'GET /almacen/medicacion/movimientos':           ['oculta'],
  'GET /almacen/ropa/prendas':                     ['oculta'],
  'POST /almacen/ropa/prendas':                    ['oculta'],
  'PUT /almacen/ropa/prendas/:id':                 ['oculta'],
  'POST /almacen/ropa/prendas/:id/recuento':       ['oculta'],
  'GET /almacen/ropa/movimientos':                 ['oculta'],
  'POST /almacen/ropa/movimientos':                ['oculta'],
  'GET /almacen/ropa/empleados':                   ['oculta'],
  'GET /almacen/ropa/entregado':                   ['oculta'],
  'GET /presupuestos/ajustes':         ['oculta'],
  'PUT /presupuestos/ajustes':         ['oculta'],
  'GET /presupuestos/contadores':      ['oculta'],
  'PUT /presupuestos/contadores/:anio': ['oculta'],
  'GET /presupuestos/clientes':        ['oculta'],
  'GET /presupuestos/clientes/documento/:doc': ['oculta'],
  'GET /presupuestos/clientes/:id':    ['oculta'],
  'PUT /presupuestos/clientes/:id':    ['oculta'],
  'GET /presupuestos/':                ['oculta'],
  'POST /presupuestos/':               ['oculta'],
  'GET /presupuestos/:id':             ['oculta'],
  'PUT /presupuestos/:id':             ['oculta'],
  'DELETE /presupuestos/:id':          ['oculta'],
  'POST /presupuestos/:id/estado':     ['oculta'],
  'POST /presupuestos/:id/duplicar':   ['oculta'],
  'POST /presupuestos/:id/trabajos/:trabajoId':   ['oculta'],
  'DELETE /presupuestos/:id/trabajos/:trabajoId': ['oculta'],
  'GET /reposicion/':                  ['oculta_gestion'],
  'GET /reposicion/pendientes':        ['oculta_gestion'],
  'GET /reposicion/faltas':            ['oculta_gestion'],
  'POST /reposicion/faltas/:id/repuesto':   ['oculta_gestion'],
  'POST /reposicion/faltas/:id/descartado': ['oculta_gestion'],
  'DELETE /reposicion/faltas/:id/repuesto': ['oculta_gestion'],
  'GET /reposicion/botiquines':        ['oculta_gestion'],
  'POST /reposicion/botiquines/:id/repuesto':   ['oculta_gestion'],
  'POST /reposicion/botiquines/:id/descartado': ['oculta_gestion'],
  'DELETE /reposicion/botiquines/:id/repuesto': ['oculta_gestion'],
  'POST /reposicion/:id/repuesto':     ['oculta_gestion'],
  'POST /reposicion/:id/descartado':   ['oculta_gestion'],
  'DELETE /reposicion/:id/repuesto':   ['oculta_gestion'],
  'GET /botiquines/': ['oculta_gestion'],
  'POST /botiquines/': ['oculta_gestion'],
  'GET /botiquines/almacen': ['oculta_gestion'],
  'GET /botiquines/para-asignacion/:asignacionId': ['oculta_gestion'],
  'POST /botiquines/asignaciones/:asignacionId': ['oculta_gestion'],
  'DELETE /botiquines/asignaciones/:asignacionId/:botiquinId': ['oculta_gestion'],
  'GET /botiquines/:id': ['oculta_gestion'],
  'PUT /botiquines/:id': ['oculta_gestion'],
  'GET /botiquines/:id/movimientos': ['oculta_gestion'],
  'POST /botiquines/:id/carga': ['oculta_gestion'],
  'POST /botiquines/:id/devolucion': ['oculta_gestion'],
  'POST /botiquines/:id/descarte': ['oculta_gestion'],
  'POST /botiquines/:id/recuento': ['oculta_gestion'],
  // Chat: con sesión y menu_chat; el acceso por conversación lo decide chat.service (404 sin acceso)
  'GET /chat/conversaciones':          ['controlador', 'chat.service (FILTRO_CHAT / Administración)'],
  'GET /chat/no-leidos':               ['controlador', 'chat.service.noLeidos: solo lo propio'],
  'POST /chat/trabajos/:trabajoId/conversacion': ['controlador', 'chat.service.abrirDeTrabajo (miembro o Administración)'],
  'POST /chat/administracion/conversacion': ['controlador', 'chat.service.abrirAdministracion: solo la suya'],
  'GET /chat/conversaciones/:id/mensajes': ['controlador', 'chat.service.accesoConversacion'],
  'GET /chat/conversaciones/:id/participantes': ['controlador', 'chat.service.accesoConversacion'],
  'POST /chat/conversaciones/:id/mensajes': ['controlador', 'chat.service.accesoConversacion'],
  'POST /chat/conversaciones/:id/leido': ['controlador', 'chat.service.accesoConversacion'],
  'POST /chat/administracion/:userId/conversacion': ['denegada'],
  'POST /chat/difusiones':             ['denegada'],
  'GET /chat/preferencias':            ['controlador', 'chat.service.preferencias: solo lo propio; sin chat_administracion, disponible: false'],
  'PUT /chat/preferencias':            ['denegada'],
};

// Rol mínimo de las rutas `denegada` que no son de gestión (gestor o más).
const NIVEL = {
  'GET /admin/stats':                      'superadmin',
  'GET /admin/roles-permisos':             'superadmin',
  'GET /admin/accesos':                    'superadmin',
  'GET /admin/audit/users':                'superadmin',
  'GET /admin/audit':                      'superadmin',
  'GET /admin/errors':                     'superadmin',
  'POST /admin/impersonar/:id':            'superadmin',
  'GET /admin/backups':                    'superadmin',
  'POST /admin/backups/:nombre/descarga':  'superadmin',
  'GET /users/anonimizacion':              'administrador',
  'POST /users/anonimizacion/:id/conservar': 'administrador',
  'GET /features/':                        'superadmin',
  'PUT /features/:key':                    'superadmin',
  'POST /users/roles':                     'administrador',
  'POST /users/:id/reset-password':        'administrador',
  'DELETE /users/:id':                     'administrador',
  'GET /vehicles/alertas':                 'administrador',
  'DELETE /vehicles/:id':                  'administrador',
  'DELETE /vehicles/:vehicleId/revisiones/:revId': 'administrador',
  'GET /informes/mensual':                 'administrador',
  'GET /informes/tecnico/:userId':         'administrador',
  'GET /flota/ubicaciones':                'administrador',
  'GET /flota/recorrido/:asignacionId':    'administrador',   // mismo acceso: es el mismo dato
};
const nivelDe = (ruta) => NIVEL[ruta] || 'gestion';


const USUARIO_ID = 900;
const BARRA_INVERTIDA = String.fromCharCode(92);

/**
 * Prefijo de un router montado con router.use('/x', …) en Express 4: su
 * regexp.source es «^\/x\/?(?=\/|$)»; se corta entre la primera '/' y la
 * barra invertida que la sigue.
 */
function prefijoDe(capa) {
  const src = capa.regexp.source;
  const ini = src.indexOf('/') + 1;
  return '/' + src.slice(ini, src.indexOf(BARRA_INVERTIDA, ini));
}

function listarRutas(r, prefijo = '') {
  const out = [];
  for (const capa of r.stack) {
    if (capa.route) {
      for (const m of Object.keys(capa.route.methods)) out.push(`${m.toUpperCase()} ${prefijo}${capa.route.path}`);
    } else if (capa.name === 'router' && capa.handle.stack) {
      out.push(...listarRutas(capa.handle, prefijo + prefijoDe(capa)));
    }
  }
  return out;
}

const app = express();
app.use(express.json());
app.use('/api/v1', router);
const RUTAS = listarRutas(router);
const TOKEN = generateAccessToken({ id: USUARIO_ID, username: 'prueba', roles: [] });
const ES_CONSULTA_DE_SESION = /GROUP_CONCAT[\s\S]*FROM users u|FROM role_permissions rp/;

let rolesActuales = '';
let permisosActuales = [];
let flotaEncendida = false;

/** BD vacía, salvo el usuario de la sesión (con los roles y permisos del caso). */
function bdVacia() {
  query.mockReset();
  query.mockImplementation(async (sql, params = []) => {
    // Solo la fila de la sesión: si un controlador carga a OTRO usuario (el
    // objeto de la ruta, id 1), no existe y no se confunde con el de la sesión.
    if (/GROUP_CONCAT[\s\S]*FROM users u/.test(sql)) {
      if (!params.includes(USUARIO_ID)) return [[]];
      return [[{ id: USUARIO_ID, username: 'prueba', nombre: 'P', apellidos: 'P',
        activo: 1, deleted_at: null, roles: rolesActuales }]];
    }
    if (/FROM role_permissions rp/.test(sql)) return [permisosActuales.map(nombre => ({ nombre }))];
    // Quien está detrás de un token de «Ver como»: superadmin activo, sesión abierta
    if (/JOIN impersonaciones i/.test(sql)) return [[{ id: 1, username: 'super' }]];
    if (/FROM app_features WHERE feature_key/.test(sql)) return [[{ enabled: flotaEncendida ? 1 : 0 }]];
    if (/COUNT\(/i.test(sql)) return [[{ total: 0 }]];
    return [[]];
  });
  transaction.mockReset();
  transaction.mockImplementation(async (fn) =>
    fn({ execute: jest.fn().mockResolvedValue([[]]), query: jest.fn().mockResolvedValue([[]]) }));
}

function llamar(ruta, token = TOKEN) {
  const [metodo, patron] = ruta.split(' ');
  const url = '/api/v1' + patron.replace(/:[a-zA-Z]+/g, '1');
  return request(app)[metodo.toLowerCase()](url).set('Authorization', `Bearer ${token}`).send({});
}

describe('autorización de todas las rutas', () => {
  it('encuentra las rutas (si esto da 0, se ha roto la forma de listarlas)', () => {
    expect(RUTAS.length).toBeGreaterThan(50);
  });

  it('todas las rutas están clasificadas en ACCESO, y en ACCESO no sobra ninguna', () => {
    const sinClasificar = RUTAS.filter((r) => !ACCESO[r]);
    const sobran        = Object.keys(ACCESO).filter((r) => !RUTAS.includes(r));
    expect({ sinClasificar, sobran }).toEqual({ sinClasificar: [], sobran: [] });
  });

  it('NIVEL solo nombra rutas denegadas que existen', () => {
    const malas = Object.keys(NIVEL).filter((r) => ACCESO[r]?.[0] !== 'denegada');
    expect(malas).toEqual([]);
  });

  // ── Ocultas: para quien no es administración, no existen ───
  const ocultas = RUTAS.filter((r) => ACCESO[r]?.[0] === 'oculta');

  it('hay rutas ocultas (si esto da 0, se ha roto la clasificación)', () => {
    expect(ocultas.length).toBeGreaterThan(0);
  });

  describe.each([
    ['sin rol', '', []],
    ['técnico sin permisos', 'tecnico', []],
    ['gestor', 'gestor', permisosDe(['gestor'])],
  ])('ocultas para %s', (_nombre, roles, permisos) => {
    beforeEach(() => { rolesActuales = roles; permisosActuales = permisos; flotaEncendida = false; bdVacia(); });

    it.each(ocultas)('%s → el mismo 404 que una ruta que no existe', async (ruta) => {
      const [metodo, patron] = ruta.split(' ');
      const res = await llamar(ruta);
      expect(res.status).toBe(404);
      // El texto exacto de notFound (error.middleware) para cualquier ruta inventada
      expect(res.body).toEqual({
        success: false,
        message: `Ruta no encontrada: ${metodo} /api/v1${patron.replace(/:[a-zA-Z]+/g, '1')}`,
      });
    });
  });

  // Ocultas salvo para gestión (gestor o más)
  const ocultasGestion = RUTAS.filter((r) => ACCESO[r]?.[0] === 'oculta_gestion');

  it('hay rutas ocultas salvo para gestión', () => {
    expect(ocultasGestion.length).toBeGreaterThan(0);
  });

  describe.each([['sin rol', ''], ['técnico sin permisos', 'tecnico']])('ocultas de gestión para %s', (_nombre, roles) => {
    beforeEach(() => { rolesActuales = roles; permisosActuales = permisosDe(roles.split(',')); flotaEncendida = false; bdVacia(); });
    it.each(ocultasGestion)('%s → el mismo 404 que una ruta que no existe', async (ruta) => {
      const [metodo, patron] = ruta.split(' ');
      const res = await llamar(ruta);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        success: false,
        message: `Ruta no encontrada: ${metodo} /api/v1${patron.replace(/:[a-zA-Z]+/g, '1')}`,
      });
    });
  });

  describe.each([['gestor', 'gestor'], ['administrador', 'administrador'], ['superadmin', 'superadmin']])('ocultas de gestión para %s', (_n, roles) => {
    beforeEach(() => { rolesActuales = roles; permisosActuales = permisosDe([roles]); flotaEncendida = false; bdVacia(); });
    it.each(ocultasGestion)('%s → entra', async (ruta) => {
      const res = await llamar(ruta);
      expect([401, 403]).not.toContain(res.status);
      expect(res.body.message || '').not.toMatch(/^Ruta no encontrada/);
    });
  });

  describe.each([['administrador', 'administrador'], ['superadmin', 'superadmin']])('ocultas para %s', (_n, roles) => {
    beforeEach(() => { rolesActuales = roles; permisosActuales = permisosDe([roles]); flotaEncendida = false; bdVacia(); });
    // «Entra» = ni 401/403 ni el 404 de ruta oculta (un 404 de «Factura no
    // encontrado», con la BD vacía, sí es haber entrado).
    it.each(ocultas)('%s → entra', async (ruta) => {
      const res = await llamar(ruta);
      expect([401, 403]).not.toContain(res.status);
      expect(res.body.message || '').not.toMatch(/^Ruta no encontrada/);
    });
  });

  describe.each([['sin rol', ''], ['técnico sin permisos', 'tecnico']])('%s', (_nombre, roles) => {
    beforeEach(() => { rolesActuales = roles; permisosActuales = permisosDe(roles.split(',')); flotaEncendida = false; bdVacia(); });

    const denegadas = RUTAS.filter((r) => ACCESO[r]?.[0] === 'denegada');
    it.each(denegadas)('%s → 403', async (ruta) => {
      const res = await llamar(ruta);
      expect(res.status).toBe(403);
    });

    const propias = RUTAS.filter((r) => ACCESO[r]?.[0] === 'propia');
    it.each(propias)('%s → solo lo suyo', async (ruta) => {
      const res = await llamar(ruta);
      if (res.status !== 200) console.log('DBG', ruta, JSON.stringify(res.body));
      expect(res.status).toBe(200);
      const deDatos = query.mock.calls.filter(([sql]) => !ES_CONSULTA_DE_SESION.test(sql));
      expect(deDatos.length).toBeGreaterThan(0);
      const sinFiltrar = deDatos.filter(([, params]) => !(params || []).includes(USUARIO_ID));
      expect(sinFiltrar.map(([sql]) => sql.replace(/\s+/g, ' ').slice(0, 120))).toEqual([]);
    });
  });

  // ── Escalones: gestor < administrador < superadmin ─────────
  const denegadas = RUTAS.filter((r) => ACCESO[r]?.[0] === 'denegada');
  const deNivel = (...niveles) => denegadas.filter((r) => niveles.includes(nivelDe(r)));
  // «Entra» = la autorización deja pasar: ni 401 ni 403. No se exige < 500:
  // con esta BD falsa (cualquier COUNT devuelve una fila inventada) algún
  // controlador revienta después de autorizar, p. ej. finalizeTrabajo con un
  // trabajo que no existe, y eso no dice nada del control de acceso.
  const entra = (res) => {
    expect([401, 403]).not.toContain(res.status);
  };


  describe('gestor', () => {
    beforeEach(() => {
      rolesActuales = 'gestor'; permisosActuales = permisosDe(['gestor']); flotaEncendida = true; bdVacia();
    });

    it.each(deNivel('administrador', 'superadmin'))('%s → 403', async (ruta) => {
      expect((await llamar(ruta)).status).toBe(403);
    });

    it.each(deNivel('gestion'))('%s → entra', async (ruta) => {
      entra(await llamar(ruta));
    });
  });

  describe('administrador', () => {
    beforeEach(() => {
      rolesActuales = 'administrador'; permisosActuales = permisosDe(['administrador']); flotaEncendida = true; bdVacia();
    });

    it.each(deNivel('superadmin'))('%s → 403', async (ruta) => {
      expect((await llamar(ruta)).status).toBe(403);
    });

    it.each(deNivel('gestion', 'administrador'))('%s → entra', async (ruta) => {
      entra(await llamar(ruta));
    });

    it('GET /flota/ubicaciones: el administrador entra por rol, sin flag', async () => {
      flotaEncendida = false;
      entra(await llamar('GET /flota/ubicaciones'));
    });
  });

  describe('superadmin', () => {
    beforeEach(() => {
      rolesActuales = 'superadmin'; permisosActuales = permisosDe(['superadmin']); flotaEncendida = false; bdVacia();
    });

    // Sentido positivo de lo de superadmin: una ruta de gestión puesta por
    // error tras requireSuperAdmin la pillan los de arriba; esto pilla una de
    // superadmin que no deje entrar ni al superadmin.
    it.each(deNivel('superadmin'))('%s → entra', async (ruta) => {
      entra(await llamar(ruta));
    });
  });

  describe('«Ver como»: token de superadmin impersonando a un administrador', () => {
    const tokenImp = () => generateImpersonationToken({ id: USUARIO_ID, username: 'prueba', roles: ['administrador'] }, 1);
    beforeEach(() => {
      rolesActuales = 'administrador'; permisosActuales = permisosDe(['administrador']); flotaEncendida = false; bdVacia();
    });

    it.each(deNivel('superadmin'))('%s → 403', async (ruta) => {
      expect((await llamar(ruta, tokenImp())).status).toBe(403);
    });
  });
});

// ── Matriz rol × ruta: nadie gana ni pierde acceso con la v55 ─────────────
// Se escribió contra el código de ANTES (roles por nombre) y tiene que seguir
// pasando con los permisos de BD. Único cambio de expectativas permitido: el
// superadmin sin rol administrador.
describe('matriz rol × ruta: nadie gana ni pierde (v55)', () => {
  const PERFILES = ['', 'tecnico', 'enfermero', 'medico', 'tes_conductor', 'rol_inventado', 'gestor',
    'gestor,tecnico', 'administrador', 'administrador,tecnico', 'administrador,superadmin', 'superadmin'];
  const nombrePerfil = (p) => p || 'sin rol';
  const clase = (r) => ACCESO[r]?.[0];
  const RUTAS_MATRIZ = RUTAS.filter((r) => ['denegada', 'oculta', 'oculta_gestion'].includes(clase(r)));

  // Rutas que, con el código anterior, daban 403 al superadmin sin rol administrador
  // (requireAdminOrGestor / requireAdmin no lo incluían).
  const HOY_SUPERADMIN_PURO_403 = [
    'GET /vehicles/tarjeta-transporte/proximas', 'GET /vehicles/:id/historial', 'POST /vehicles/',
    'PUT /vehicles/:id', 'DELETE /vehicles/:id', 'GET /vehicles/:id/incidencias',
    'POST /vehicles/:id/incidencias', 'PATCH /vehicles/:vehicleId/incidencias/:incId',
    'GET /vehicles/:id/revisiones', 'POST /vehicles/:id/revisiones',
    'PUT /vehicles/:vehicleId/revisiones/:revId', 'DELETE /vehicles/:vehicleId/revisiones/:revId',
    'POST /trabajos/', 'PUT /trabajos/:id', 'DELETE /trabajos/:id',
  ];

  it('la lista de excepciones del superadmin puro tiene 15 rutas y todas existen', () => {
    expect(HOY_SUPERADMIN_PURO_403).toHaveLength(15);
    expect(HOY_SUPERADMIN_PURO_403.filter((r) => !RUTAS.includes(r))).toEqual([]);
  });

  /** true = entra; false = 403 (denegada) o 404 de ruta inexistente (ocultas). */
  function esperado(perfil, ruta) {
    const roles = perfil.split(',');
    const sup = roles.includes('superadmin');
    const adm = roles.includes('administrador');
    const ges = roles.includes('gestor');
    const c = clase(ruta);
    if (c === 'oculta') return adm || sup;
    if (c === 'oculta_gestion') return adm || ges || sup;
    const nivel = nivelDe(ruta);
    if (nivel === 'superadmin') return sup;
    // Gana a propósito: el superadmin se salta todo por código (decisión 2026-12).
    // Antes (requireAdminOrGestor / requireAdmin) estas 15 rutas le daban 403.
    if (nivel === 'administrador') return adm || sup;
    return adm || ges || sup;
  }

  describe('un rol creado desde la app, sin permisos', () => {
    beforeEach(() => { rolesActuales = 'rol_inventado'; permisosActuales = []; flotaEncendida = true; bdVacia(); });

    it.each(RUTAS_MATRIZ)('un rol sin permisos no ve nada de gestión: %s', async (ruta) => {
      const res = await llamar(ruta);
      if (clase(ruta) === 'denegada') {
        expect(res.status).toBe(403);
      } else {
        expect(res.status).toBe(404);
        expect(res.body.message).toMatch(/^Ruta no encontrada/);
      }
    });
  });

  describe.each(PERFILES)('perfil «%s»', (perfil) => {
    beforeEach(() => {
      rolesActuales = perfil; permisosActuales = permisosDe(perfil.split(',')); flotaEncendida = true; bdVacia();
    });

    it.each(RUTAS_MATRIZ)('%s', async (ruta) => {
      const res = await llamar(ruta);
      const entro = ![401, 403].includes(res.status) && !/^Ruta no encontrada/.test(res.body?.message || '');
      expect({ ruta, entro }).toEqual({ ruta, entro: esperado(perfil, ruta) });
    });
  });
});
