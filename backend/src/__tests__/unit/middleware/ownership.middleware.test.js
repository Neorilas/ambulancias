'use strict';

const { query } = require('../../../config/database');
const {
  requireAsignacionEvidenciaAccess,
} = require('../../../middleware/ownership.middleware');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const gestor   = { id: 10, username: 'gestor',  roles: ['gestor'],   permissions: ['manage_vehicles', 'manage_trabajos'] };
const tecnico  = { id: 20, username: 'tecnico', roles: ['tecnico'],  permissions: ['trabajo_de_campo'] };

describe('ownership.middleware', () => {
  beforeEach(() => { query.mockReset(); });

  describe('requireAsignacionEvidenciaAccess', () => {
    it('deja pasar a quien gestiona sin consultar la BD', async () => {
      const next = mockNext();
      await requireAsignacionEvidenciaAccess(mockReq({ params: { id: '3' }, user: gestor }), mockRes(), next);
      expect(next).toHaveBeenCalledWith();
      expect(query).not.toHaveBeenCalled();
    });

    it('deja pasar a un responsable de la asignación', async () => {
      query.mockResolvedValueOnce([[{ ok: 1 }]]);
      const next = mockNext();
      await requireAsignacionEvidenciaAccess(mockReq({ params: { id: '3' }, user: tecnico }), mockRes(), next);
      expect(next).toHaveBeenCalledWith();
      expect(query.mock.calls[0][0]).toContain("au.rol = 'responsable'");
    });

    it('403 al personal o a un ajeno, antes de guardar la foto', async () => {
      query.mockResolvedValueOnce([[]]);
      const res = mockRes();
      const next = mockNext();
      await requireAsignacionEvidenciaAccess(mockReq({ params: { id: '3' }, user: tecnico }), res, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    });

    it('un error de BD va a next(err)', async () => {
      query.mockRejectedValueOnce(new Error('db'));
      const next = mockNext();
      await requireAsignacionEvidenciaAccess(mockReq({ params: { id: '3' }, user: tecnico }), mockRes(), next);
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });
  });
});
