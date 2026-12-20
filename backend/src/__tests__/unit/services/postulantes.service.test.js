'use strict';

/**
 * Tests de services/postulantes.service.js: listado sin SELECT * ni cuerpo,
 * cambios, y la anonimización (a los 9 meses, de TODOS los estados).
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const s = require('../../../services/postulantes.service');

describe('postulantes.service', () => {
  let conn;
  beforeEach(() => {
    query.mockReset();
    logAudit.mockReset();
    transaction.mockReset();
    conn = { query: jest.fn().mockResolvedValue([{ affectedRows: 1 }]) };
    transaction.mockImplementation(async (cb) => cb(conn));
  });

  describe('listar', () => {
    it('nombra las columnas: ni SELECT * ni cuerpo ni contenido', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]).mockResolvedValueOnce([[{ total: 1 }]]);
      const r = await s.listar({});
      const [sql] = query.mock.calls[0];
      expect(sql).not.toMatch(/SELECT\s+\*/);
      expect(sql).not.toMatch(/cuerpo|contenido/);
      expect(sql).toContain('num_adjuntos');
      expect(sql).toContain('ORDER BY p.recibido_at DESC, p.id DESC LIMIT 20 OFFSET 0');
      expect(sql).toContain('p.anonimizado_at IS NULL');
      expect(r).toMatchObject({ total: 1, page: 1, pages: 1 });
    });

    it('filtra por estado, página y buscador con parámetros y escapando % y _', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ total: 45 }]]);
      const r = await s.listar({ q: '50%_ana', estado: 'interesante', page: '3' });
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('p.estado = ?');
      expect(sql).toContain('OFFSET 40');
      expect(params).toEqual(['interesante', '%50\\%\\_ana%', '%50\\%\\_ana%', '%50\\%\\_ana%', '%50\\%\\_ana%']);
      expect(r.pages).toBe(3);
    });

    it('«anonimizado» no es un estado del ENUM: es anonimizado_at no nulo', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ total: 0 }]]);
      await s.listar({ estado: 'anonimizado' });
      expect(query.mock.calls[0][0]).toContain('p.anonimizado_at IS NOT NULL');
      expect(query.mock.calls[0][0]).not.toContain('p.estado = ?');
    });

    it('un estado inventado se ignora', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ total: 0 }]]);
      await s.listar({ estado: 'contratado' });
      expect(query.mock.calls[0][0]).not.toContain('p.estado = ?');
    });
  });

  describe('detalle y adjunto', () => {
    it('detalle trae la ficha y los adjuntos sin su contenido; null si no existe', async () => {
      query.mockResolvedValueOnce([[{ id: 3, cuerpo: 'hola' }]]).mockResolvedValueOnce([[{ id: 9, nombre_fichero: 'cv.pdf' }]]);
      expect(await s.detalle(3)).toEqual({ id: 3, cuerpo: 'hola', adjuntos: [{ id: 9, nombre_fichero: 'cv.pdf' }] });
      expect(query.mock.calls[1][0]).not.toContain('contenido');
      query.mockReset();
      query.mockResolvedValueOnce([[]]);
      expect(await s.detalle(99)).toBeNull();
    });

    it('adjunto comprueba que es de ese postulante', async () => {
      query.mockResolvedValueOnce([[]]);
      expect(await s.adjunto(1, 77)).toBeNull();
      expect(query.mock.calls[0][0]).toContain('a.id = ? AND a.postulante_id = ?');
      expect(query.mock.calls[0][1]).toEqual([77, 1]);
    });
  });

  describe('actualizar', () => {
    it('cambia el estado (con quién y cuándo) y devuelve antes/despues', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: null }]]).mockResolvedValueOnce([{ affectedRows: 1 }]);
      const r = await s.actualizar(1, { estado: 'contactado' }, { id: 67 });
      expect(r.cambios).toEqual({ estado: { antes: 'nuevo', despues: 'contactado' } });
      const [sql, params] = query.mock.calls[1];
      expect(sql).toContain('estado = ?, estado_por = ?, estado_at = ?');
      expect(sql).toContain('AND anonimizado_at IS NULL');
      expect(params[0]).toBe('contactado');
      expect(params[1]).toBe(67);
    });

    it('de los demás campos solo devuelve el nombre, nunca el valor', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: null }]]).mockResolvedValueOnce([{ affectedRows: 1 }]);
      const r = await s.actualizar(1, { notas: 'llamar el lunes', telefono: '+34 600 000 000', email: '' }, { id: 1 });
      expect(r.cambios).toEqual({ notas: true, telefono: true, email: true });
      expect(JSON.stringify(r.cambios)).not.toContain('lunes');
      expect(query.mock.calls[1][1]).toEqual(expect.arrayContaining(['llamar el lunes', null]));
    });

    it('sin cambios no escribe; el mismo estado no cuenta', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: null }]]);
      expect(await s.actualizar(1, { estado: 'nuevo' })).toEqual({ cambios: {} });
      expect(query).toHaveBeenCalledTimes(1);
    });

    it('un anonimizado da 409; uno que no existe, null; un estado «contratado», 422', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: new Date() }]]);
      await expect(s.actualizar(1, { notas: 'x' })).rejects.toMatchObject({ status: 409 });
      query.mockResolvedValueOnce([[]]);
      expect(await s.actualizar(2, { notas: 'x' })).toBeNull();
      query.mockResolvedValueOnce([[{ id: 3, estado: 'nuevo', anonimizado_at: null }]]);
      await expect(s.actualizar(3, { estado: 'contratado' })).rejects.toMatchObject({ status: 422 });
    });

    it('si se anonimizó entre la consulta y el UPDATE, 409', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: null }]]).mockResolvedValueOnce([{ affectedRows: 0 }]);
      await expect(s.actualizar(1, { notas: 'x' })).rejects.toMatchObject({ status: 409 });
    });

    it('el nombre no puede quedar vacío', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: null }]]);
      await expect(s.actualizar(1, { nombre: '  ' })).rejects.toMatchObject({ status: 422 });
    });
  });

  describe('anonimizarUno', () => {
    it('vacía los datos personales, repite anonimizado_at IS NULL y borra los adjuntos', async () => {
      const ok = await s.anonimizarUno(5, new Date('2026-12-20T00:00:00Z'));
      expect(ok).toBe(true);
      const [sql] = conn.query.mock.calls[0];
      expect(sql).toContain("nombre = 'Anonimizado'");
      for (const c of ['remitente', 'email', 'telefono', 'asunto', 'cuerpo', 'notas']) expect(sql).toContain(`${c} = NULL`);
      expect(sql).toContain('anonimizado_at IS NULL');
      expect(sql).not.toContain('message_id_hash');   // se queda
      expect(sql).not.toContain('estado');              // sin excepciones por estado
      expect(conn.query.mock.calls[1][0]).toContain('DELETE FROM postulante_adjuntos WHERE postulante_id = ?');
    });

    it('uno ya anonimizado no se toca ni se le borra nada', async () => {
      conn.query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      expect(await s.anonimizarUno(5)).toBe(false);
      expect(conn.query).toHaveBeenCalledTimes(1);
    });
  });

  describe('anonimizarVencidos', () => {
    const AHORA = new Date('2026-12-20T12:00:00Z');

    it('corta a los 9 meses desde recibido_at, sin excepción por estado, y audita una vez sin datos personales', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }, { id: 2 }]]);
      const r = await s.anonimizarVencidos(AHORA);
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('anonimizado_at IS NULL AND recibido_at < ?');
      expect(sql).not.toMatch(/estado/);
      expect(params[0]).toEqual(new Date('2026-03-20T12:00:00Z'));
      expect(r).toEqual({ anonimizados: 2 });
      expect(logAudit).toHaveBeenCalledTimes(1);
      expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
        action: 'anonimizar_postulantes', details: { n: 2, corte: '2026-03-20T12:00:00.000Z' } }));
    });

    it('sin vencidos no audita; en tandas de 200 sigue hasta agotarlos', async () => {
      query.mockResolvedValueOnce([[]]);
      expect(await s.anonimizarVencidos(AHORA)).toEqual({ anonimizados: 0 });
      expect(logAudit).not.toHaveBeenCalled();

      query.mockReset();
      query.mockResolvedValueOnce([Array.from({ length: 200 }, (_, i) => ({ id: i + 1 }))]).mockResolvedValueOnce([[{ id: 201 }]]);
      expect((await s.anonimizarVencidos(AHORA)).anonimizados).toBe(201);
      expect(query).toHaveBeenCalledTimes(2);
    });

    it('nunca lanza: si falla la BD, lo cuenta', async () => {
      query.mockRejectedValueOnce(Object.assign(new Error('caída'), { code: 'ECONNREFUSED' }));
      expect(await s.anonimizarVencidos(AHORA)).toEqual({ anonimizados: 0, error: 'ECONNREFUSED' });
    });

    it('un registro que falla no frena a los demás', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }, { id: 2 }]]);
      transaction.mockReset();
      transaction.mockRejectedValueOnce(new Error('x')).mockImplementationOnce(async (cb) => cb(conn));
      expect(await s.anonimizarVencidos(AHORA)).toEqual({ anonimizados: 1 });
    });
  });

  it('anonimizar_postulante(s) se quedan en la auditoría tras la retención', () => {
    const { ACCIONES_QUE_SE_QUEDAN } = require('../../../services/limpiezaRegistros.service');
    expect(ACCIONES_QUE_SE_QUEDAN).toEqual(expect.arrayContaining(['anonimizar_postulantes', 'anonimizar_postulante']));
  });
});
