'use strict';

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn(), logAccesoSensible: jest.fn() }));
jest.mock('../../../services/postulantes.service', () => ({
  listar: jest.fn(), detalle: jest.fn(), actualizar: jest.fn(), adjunto: jest.fn(), anonimizarUno: jest.fn(),
  corregir: jest.fn(), listarCorrecciones: jest.fn(), marcarCorreccion: jest.fn(), reextraer: jest.fn(),
}));
jest.mock('../../../services/buzonPostulantes.service', () => ({
  estado: jest.fn(), configurado: jest.fn(), revisarBuzon: jest.fn(),
}));

const { logAudit, logAccesoSensible } = require('../../../services/auditoria.service');
const servicio = require('../../../services/postulantes.service');
const buzon = require('../../../services/buzonPostulantes.service');
const ctrl = require('../../../controllers/postulantes.controller');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const ADMIN = { id: 67, username: 'fjtamayo', roles: ['administrador'] };

describe('postulantes.controller', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  describe('reextraer', () => {
    it('audita solo los campos que cambiaron y devuelve la ficha', async () => {
      servicio.reextraer.mockResolvedValue({ cambios: { nombre: true, email: true } });
      servicio.detalle.mockResolvedValue({ id: 4 });
      const res = mockRes();
      await ctrl.reextraerPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(200);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'reextraer_postulante', entityId: 4, details: { campos: ['nombre', 'email'] } }));
    });

    it('404, 409 del servicio e id no válido', async () => {
      servicio.reextraer.mockResolvedValueOnce(null);
      let res = mockRes();
      await ctrl.reextraerPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(404);
      servicio.reextraer.mockRejectedValueOnce(Object.assign(new Error('anonimizado'), { status: 409 }));
      res = mockRes();
      await ctrl.reextraerPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(409);
      res = mockRes();
      await ctrl.reextraerPostulante(mockReq({ user: ADMIN, params: { id: 'x' } }), res, mockNext());
      expect(res.statusCode).toBe(400);
      expect(logAudit).not.toHaveBeenCalled();
    });
  });

  describe('correcciones', () => {
    it('createCorreccion audita solo el campo y devuelve la ficha', async () => {
      servicio.corregir.mockResolvedValue({ campo: 'email', aplicada: true });
      servicio.detalle.mockResolvedValue({ id: 4 });
      const res = mockRes();
      await ctrl.createCorreccion(mockReq({ user: ADMIN, params: { id: '4' }, body: { campo: 'email', valor_correcto: 'a@x.es', motivo: 'mal' } }), res, mockNext());
      expect(res.statusCode).toBe(201);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'corregir_postulante', entityId: 4, details: { campo: 'email' } }));
    });

    it('createCorreccion: 404, 409 del servicio y id no válido', async () => {
      servicio.corregir.mockResolvedValueOnce(null);
      let res = mockRes();
      await ctrl.createCorreccion(mockReq({ user: ADMIN, params: { id: '4' }, body: {} }), res, mockNext());
      expect(res.statusCode).toBe(404);
      servicio.corregir.mockRejectedValueOnce(Object.assign(new Error('anonimizado'), { status: 409 }));
      res = mockRes();
      await ctrl.createCorreccion(mockReq({ user: ADMIN, params: { id: '4' }, body: {} }), res, mockNext());
      expect(res.statusCode).toBe(409);
      res = mockRes();
      await ctrl.createCorreccion(mockReq({ user: ADMIN, params: { id: 'x' }, body: {} }), res, mockNext());
      expect(res.statusCode).toBe(400);
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('listCorrecciones y updateCorreccion', async () => {
      servicio.listarCorrecciones.mockResolvedValue({ items: [], pendientes: 0 });
      let res = mockRes();
      await ctrl.listCorrecciones(mockReq({ user: ADMIN, query: { revisada: '0', page: '1' } }), res, mockNext());
      expect(servicio.listarCorrecciones).toHaveBeenCalledWith({ revisada: '0', page: '1' });
      servicio.marcarCorreccion.mockResolvedValueOnce({ id: 3, revisada: true });
      res = mockRes();
      await ctrl.updateCorreccion(mockReq({ user: ADMIN, params: { id: '3' }, body: { revisada: true } }), res, mockNext());
      expect(servicio.marcarCorreccion).toHaveBeenCalledWith(3, true);
      servicio.marcarCorreccion.mockResolvedValueOnce(null);
      res = mockRes();
      await ctrl.updateCorreccion(mockReq({ user: ADMIN, params: { id: '3' }, body: { revisada: true } }), res, mockNext());
      expect(res.statusCode).toBe(404);
      res = mockRes();
      await ctrl.updateCorreccion(mockReq({ user: ADMIN, params: { id: '0' }, body: {} }), res, mockNext());
      expect(res.statusCode).toBe(400);
    });
  });

  describe('downloadAdjunto', () => {
    const adjunto = { id: 9, tipo: 'pdf', nombre: 'María Peñalara', email: 'm@x.es', contenido: Buffer.from('%PDF-1.4') };

    it('descarga con cabeceras seguras y la deja en la auditoría', async () => {
      servicio.adjunto.mockResolvedValue(adjunto);
      const res = mockRes();
      await ctrl.downloadAdjunto(mockReq({ user: ADMIN, params: { id: '4', adjuntoId: '9' } }), res, mockNext());

      expect(servicio.adjunto).toHaveBeenCalledWith(4, 9);
      const h = res.set.mock.calls[0][0];
      expect(h).toMatchObject({
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="CV_Maria_Penalara_4.pdf"',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      expect(res.send).toHaveBeenCalledWith(adjunto.contenido);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'descargar_cv', entityId: 4, userId: 67 }));
    });

    it('con ?vista=1 se audita como ver_cv', async () => {
      servicio.adjunto.mockResolvedValue(adjunto);
      await ctrl.downloadAdjunto(mockReq({ user: ADMIN, params: { id: '4', adjuntoId: '9' }, query: { vista: '1' } }), mockRes(), mockNext());
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'ver_cv', entityId: 4 }));
    });

    it('un adjunto de otro postulante (o que no existe) da 404 y no audita', async () => {
      servicio.adjunto.mockResolvedValue(null);
      const res = mockRes();
      await ctrl.downloadAdjunto(mockReq({ user: ADMIN, params: { id: '4', adjuntoId: '9' } }), res, mockNext());
      expect(res.statusCode).toBe(404);
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('ids no válidos dan 400', async () => {
      const res = mockRes();
      await ctrl.downloadAdjunto(mockReq({ user: ADMIN, params: { id: 'x', adjuntoId: '9' } }), res, mockNext());
      expect(res.statusCode).toBe(400);
      expect(servicio.adjunto).not.toHaveBeenCalled();
    });
  });

  describe('getPostulante', () => {
    it('devuelve la ficha y registra el acceso', async () => {
      servicio.detalle.mockResolvedValue({ id: 4, nombre: 'Ana' });
      const res = mockRes();
      await ctrl.getPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(200);
      expect(logAccesoSensible).toHaveBeenCalledWith(expect.anything(), { action: 'ver_postulante', entityType: 'postulante', entityId: 4 });
    });
    it('404 si no existe; 400 si el id no es válido', async () => {
      servicio.detalle.mockResolvedValue(null);
      let res = mockRes();
      await ctrl.getPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(404);
      res = mockRes();
      await ctrl.getPostulante(mockReq({ user: ADMIN, params: { id: '0' } }), res, mockNext());
      expect(res.statusCode).toBe(400);
    });
  });

  describe('updatePostulante', () => {
    it('audita solo si algo cambió, sin valores personales', async () => {
      servicio.actualizar.mockResolvedValue({ cambios: { estado: { antes: 'nuevo', despues: 'contactado' }, notas: true } });
      servicio.detalle.mockResolvedValue({ id: 4 });
      const res = mockRes();
      await ctrl.updatePostulante(mockReq({ user: ADMIN, params: { id: '4' }, body: { estado: 'contactado', notas: 'secreto' } }), res, mockNext());
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'update_postulante', details: { cambios: { estado: { antes: 'nuevo', despues: 'contactado' }, notas: 'modificado' } } }));
      expect(JSON.stringify(logAudit.mock.calls)).not.toContain('secreto');

      logAudit.mockClear();
      servicio.actualizar.mockResolvedValue({ cambios: {} });
      await ctrl.updatePostulante(mockReq({ user: ADMIN, params: { id: '4' }, body: {} }), mockRes(), mockNext());
      expect(logAudit).not.toHaveBeenCalled();
    });

    it('traduce el 409 de un anonimizado y el 404', async () => {
      servicio.actualizar.mockRejectedValue(Object.assign(new Error('anonimizado'), { status: 409 }));
      let res = mockRes();
      await ctrl.updatePostulante(mockReq({ user: ADMIN, params: { id: '4' }, body: { notas: 'x' } }), res, mockNext());
      expect(res.statusCode).toBe(409);
      servicio.actualizar.mockResolvedValue(null);
      res = mockRes();
      await ctrl.updatePostulante(mockReq({ user: ADMIN, params: { id: '4' }, body: {} }), res, mockNext());
      expect(res.statusCode).toBe(404);
    });

    it('un error inesperado va al manejador', async () => {
      const boom = new Error('boom');
      servicio.actualizar.mockRejectedValue(boom);
      const next = mockNext();
      await ctrl.updatePostulante(mockReq({ user: ADMIN, params: { id: '4' }, body: {} }), mockRes(), next);
      expect(next).toHaveBeenCalledWith(boom);
    });
  });

  describe('anonimizarPostulante', () => {
    it('anonimiza y lo deja en la auditoría', async () => {
      servicio.detalle.mockResolvedValue({ id: 4, anonimizado_at: null });
      const res = mockRes();
      await ctrl.anonimizarPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(servicio.anonimizarUno).toHaveBeenCalledWith(4);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'anonimizar_postulante', entityId: 4 }));
    });
    it('409 si ya lo estaba; 404 si no existe', async () => {
      servicio.detalle.mockResolvedValue({ id: 4, anonimizado_at: new Date() });
      let res = mockRes();
      await ctrl.anonimizarPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(409);
      expect(servicio.anonimizarUno).not.toHaveBeenCalled();
      servicio.detalle.mockResolvedValue(null);
      res = mockRes();
      await ctrl.anonimizarPostulante(mockReq({ user: ADMIN, params: { id: '4' } }), res, mockNext());
      expect(res.statusCode).toBe(404);
    });
  });

  describe('listado y buzón', () => {
    it('listPostulantes pasa q, estado y página', async () => {
      servicio.listar.mockResolvedValue({ items: [], total: 0 });
      await ctrl.listPostulantes(mockReq({ user: ADMIN, query: { q: 'ana', estado: 'nuevo', page: '2' } }), mockRes(), mockNext());
      expect(servicio.listar).toHaveBeenCalledWith({ q: 'ana', estado: 'nuevo', page: '2' });
    });

    it('listPostulantes pasa el filtro de carnet y el tipo, combinables con perfil y estado', async () => {
      servicio.listar.mockResolvedValue({ items: [], total: 0 });
      const res = mockRes();
      await ctrl.listPostulantes(mockReq({ user: ADMIN, query: { perfil: 'tes', estado: 'nuevo', carnet: 'con', carnet_tipo: 'C+E' } }), res, mockNext());
      expect(res.statusCode).toBe(200);
      expect(servicio.listar).toHaveBeenCalledWith({ estado: 'nuevo', perfil: 'tes', carnet: 'con', carnetTipo: 'C+E' });
      servicio.listar.mockClear();
      await ctrl.listPostulantes(mockReq({ user: ADMIN, query: { carnet: 'no_consta', carnet_tipo: '' } }), mockRes(), mockNext());
      expect(servicio.listar).toHaveBeenCalledWith({ carnet: 'no_consta' });
    });

    it.each([
      [{ carnet: 'si' }, 'Filtro de carnet no válido'],
      [{ carnet: ['con', 'sin'] }, 'Filtro de carnet no válido'],
      [{ carnet_tipo: 'A' }, 'Tipo de carnet no válido'],
      [{ carnet_tipo: 'c1' }, 'Tipo de carnet no válido'],
      [{ carnet_tipo: "B') OR 1=1 -- " }, 'Tipo de carnet no válido'],
    ])('listPostulantes rechaza con 400 un filtro de carnet fuera de la lista (%j)', async (consulta, mensaje) => {
      const res = mockRes();
      await ctrl.listPostulantes(mockReq({ user: ADMIN, query: consulta }), res, mockNext());
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res._json)).toContain(mensaje);
      expect(servicio.listar).not.toHaveBeenCalled();
    });

    it('revisar sin configurar da 409 y no lee; configurado, lee y devuelve el estado', async () => {
      buzon.configurado.mockReturnValue(false);
      let res = mockRes();
      await ctrl.revisarBuzon(mockReq({ user: ADMIN }), res, mockNext());
      expect(res.statusCode).toBe(409);
      expect(buzon.revisarBuzon).not.toHaveBeenCalled();

      buzon.configurado.mockReturnValue(true);
      buzon.estado.mockResolvedValue({ configurado: true, buzon: 'rrhh@x.es', carpeta: 'INBOX', ultima: { ok: true } });
      res = mockRes();
      await ctrl.revisarBuzon(mockReq({ user: ADMIN }), res, mockNext());
      expect(buzon.revisarBuzon).toHaveBeenCalled();
      expect(res._json.data).toEqual({ configurado: true, buzon: 'rrhh@x.es', carpeta: 'INBOX', ultima: { ok: true } });
    });

    it('getBuzon enseña el estado', async () => {
      buzon.estado.mockResolvedValue({ configurado: false, buzon: null, carpeta: 'INBOX', ultima: null });
      const res = mockRes();
      await ctrl.getBuzon(mockReq({ user: ADMIN }), res, mockNext());
      expect(res._json.data.configurado).toBe(false);
    });
  });
});
