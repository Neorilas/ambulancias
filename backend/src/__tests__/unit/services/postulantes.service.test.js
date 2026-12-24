'use strict';

/**
 * Tests de services/postulantes.service.js: listado sin SELECT * ni cuerpo,
 * cambios, y la anonimización (a los 9 meses, de TODOS los estados).
 */

jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));

jest.mock('../../../services/textoCv.service', () => ({ textoDeAdjunto: jest.fn() }));

const { textoDeAdjunto } = require('../../../services/textoCv.service');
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

    it('filtra por perfil, también «sin» (sin clasificar), e ignora uno inventado', async () => {
      query.mockResolvedValue([[{ total: 0 }]]);
      await s.listar({ perfil: 'tes' });
      expect(query.mock.calls[0][0]).toContain('p.perfil = ?');
      expect(query.mock.calls[0][1]).toEqual(['tes']);
      expect(query.mock.calls[0][0]).toContain('p.carnet_tipos');
      query.mockClear();
      await s.listar({ perfil: 'sin' });
      expect(query.mock.calls[0][0]).toContain('p.perfil IS NULL');
      query.mockClear();
      await s.listar({ perfil: 'fontanero' });
      expect(query.mock.calls[0][0]).not.toContain('p.perfil =');
    });

    it('filtra por carnet: con (1), sin (0) y no consta (NULL)', async () => {
      query.mockResolvedValue([[{ total: 0 }]]);
      for (const [carnet, sql] of [['con', 'p.carnet = 1'], ['sin', 'p.carnet = 0'], ['no_consta', 'p.carnet IS NULL']]) {
        query.mockClear();
        await s.listar({ carnet });
        expect(query.mock.calls[0][0]).toContain(sql);
        expect(query.mock.calls[0][1]).toEqual([]);
      }
      query.mockClear();
      await s.listar({ carnet: 'quizas' });
      expect(query.mock.calls[0][0]).not.toMatch(/p\.carnet (=|IS)/);
    });

    it('el tipo de carnet va exacto con FIND_IN_SET y parámetro, implica carnet = 1 y se combina con el resto', async () => {
      query.mockResolvedValue([[{ total: 0 }]]);
      await s.listar({ q: 'ana', estado: 'nuevo', perfil: 'tes', carnetTipo: 'C' });
      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain('p.carnet = 1 AND FIND_IN_SET(?, p.carnet_tipos) > 0');
      expect(sql).not.toContain("'C'");
      expect(sql).not.toMatch(/carnet_tipos LIKE/);
      expect(params).toEqual(['nuevo', 'tes', 'C', '%ana%', '%ana%', '%ana%', '%ana%']);
      expect(query.mock.calls[1][1]).toEqual(params);
      query.mockClear();
      await s.listar({ carnetTipo: 'Z' });
      expect(query.mock.calls[0][0]).not.toContain('FIND_IN_SET');
    });

    it('un estado inventado se ignora', async () => {
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ total: 0 }]]);
      await s.listar({ estado: 'contratado' });
      expect(query.mock.calls[0][0]).not.toContain('p.estado = ?');
    });
  });

  describe('detalle y adjunto', () => {
    it('detalle trae la ficha y los adjuntos sin su contenido; null si no existe', async () => {
      query.mockResolvedValueOnce([[{ id: 3, cuerpo: 'hola' }]]).mockResolvedValueOnce([[{ id: 9, nombre_fichero: 'cv.pdf' }]])
        .mockResolvedValueOnce([[{ id: 2, campo: 'nombre' }]]);
      expect(await s.detalle(3)).toEqual({
        id: 3, cuerpo: 'hola', adjuntos: [{ id: 9, nombre_fichero: 'cv.pdf' }], correcciones: [{ id: 2, campo: 'nombre' }],
      });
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
      expect(conn.query.mock.calls[2][0]).toContain('DELETE FROM postulante_correcciones WHERE postulante_id = ?');
    });

    it('uno ya anonimizado no se toca ni se le borra nada', async () => {
      conn.query.mockResolvedValueOnce([{ affectedRows: 0 }]);
      expect(await s.anonimizarUno(5)).toBe(false);
      expect(conn.query).toHaveBeenCalledTimes(1);
    });
  });

  describe('origen de los datos y reextraer (§2.16)', () => {
    it('un dato que cambia una persona (PATCH) queda con origen «manual»', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', anonimizado_at: null }]]).mockResolvedValueOnce([{ affectedRows: 1 }]);
      await s.actualizar(1, { telefono: '+34 600 000 000', notas: 'x' }, { id: 1 });
      const sql = query.mock.calls[1][0];
      expect(sql).toContain("telefono_origen = 'manual'");
      expect(sql).not.toContain('nombre_origen');
    });

    it('si el valor que llega es el que ya había, el origen no cambia (la pantalla manda los tres datos)', async () => {
      query.mockResolvedValueOnce([[{ id: 1, estado: 'nuevo', nombre: 'Ana', email: 'a@x.es', telefono: null, anonimizado_at: null }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]);
      await s.actualizar(1, { nombre: 'Ana', email: 'a@x.es', telefono: '+34 600 000 000' }, { id: 1 });
      const sql = query.mock.calls[1][0];
      expect(sql).toContain("telefono_origen = 'manual'");
      expect(sql).not.toContain('nombre_origen');
      expect(sql).not.toContain('email_origen');
    });

    it('una corrección con valor guarda el origen que tenía el dato y lo deja «manual»', async () => {
      conn.query.mockResolvedValueOnce([[{ id: 4, nombre: 'Ana', email: 'a@x.es', telefono: null, email_origen: 'cv', anonimizado_at: null }]]);
      await s.corregir(4, { campo: 'email', valor_correcto: 'b@x.es', motivo: 'otro correo' }, { id: 7 });
      expect(conn.query.mock.calls[1][1].slice(-1)).toEqual(['cv']);
      expect(conn.query.mock.calls[2][0]).toContain("email_origen = 'manual'");
    });

    describe('reextraer', () => {
      const ficha = (extra = {}) => ({ id: 3, nombre: 'Remitente', email: 'r@x.es', telefono: null,
        nombre_origen: 'correo', email_origen: 'correo', telefono_origen: null, anonimizado_at: null, ...extra });
      const CV = 'Lucía Prueba Ortega\nlucia@ejemplo.test\n611 22 33 44\n';

      beforeEach(() => { textoDeAdjunto.mockReset(); });

      it('vuelve a sacar los datos del texto del CV, con origen «cv», y guarda el texto', async () => {
        query.mockResolvedValueOnce([[ficha()]]).mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue(CV);
        const r = await s.reextraer(3);
        expect(r.cambios).toEqual({ nombre: true, email: true, telefono: true });
        expect(conn.query.mock.calls[0]).toEqual(['UPDATE postulante_adjuntos SET texto = ? WHERE id = ?', [CV, 9]]);
        const [sql, params] = conn.query.mock.calls[1];
        expect(sql).toContain("nombre_origen = IF(nombre_origen = 'manual', nombre_origen, 'cv')");
        // Si alguien lo corrige a mano mientras se lee el PDF, el UPDATE no lo pisa
        expect(sql).toContain("nombre = IF(nombre_origen = 'manual', nombre, ?)");
        expect(sql).toContain('AND anonimizado_at IS NULL');
        expect(params).toEqual(['Lucía Prueba Ortega', 'lucia@ejemplo.test', '+34 611 223 344', expect.any(Date), 3]);
      });

      it('NO pisa lo que cambió una persona (origen «manual»)', async () => {
        query.mockResolvedValueOnce([[ficha({ nombre_origen: 'manual', email_origen: 'manual' })]])
          .mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue(CV);
        const r = await s.reextraer(3);
        expect(r.cambios).toEqual({ telefono: true });
        const sql = conn.query.mock.calls[1][0];
        expect(sql).not.toContain('nombre =');
        expect(sql).not.toContain('email =');
        expect(sql).toContain('telefono = IF(');
      });

      it('si el CV no da un dato, se deja el que había (no baja al correo ni se borra)', async () => {
        query.mockResolvedValueOnce([[ficha()]]).mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue('');
        const r = await s.reextraer(3);
        expect(r.cambios).toEqual({});
        expect(conn.query).toHaveBeenCalledTimes(1);   // solo el texto del adjunto: ni un UPDATE de postulantes
      });

      it('recalcula perfil y carnet: del CV y, si no, del asunto y el cuerpo', async () => {
        query.mockResolvedValueOnce([[ficha({ asunto: 'CV enfermera', cuerpo: 'Tengo carnet de conducir B' })]])
          .mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue('');
        const r = await s.reextraer(3);
        expect(r.cambios).toEqual({ perfil: true, carnet: true });
        const [sql, params] = conn.query.mock.calls[1];
        expect(sql).toContain("perfil = IF(perfil_origen = 'manual', perfil, ?), perfil_origen = IF(perfil_origen = 'manual', perfil_origen, ?)");
        expect(sql).toMatch(/carnet_tipos = IF\(carnet_origen = 'manual'.*carnet_origen = IF\(/);
        expect(params.slice(0, 5)).toEqual(['enfermeria', 'correo', 1, 'B', 'correo']);
      });

      it('perfil y carnet manuales no se pisan; lo que ya está igual no se reescribe', async () => {
        query.mockResolvedValueOnce([[ficha({ perfil: 'medicina', perfil_origen: 'manual', carnet: 0, carnet_tipos: null, carnet_origen: 'manual' })]])
          .mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue('Técnico en emergencias sanitarias. Carnet de conducir B');
        expect((await s.reextraer(3)).cambios).toEqual({});
        expect(conn.query).toHaveBeenCalledTimes(1);

        conn.query.mockClear();
        query.mockResolvedValueOnce([[ficha({ perfil: 'tes', perfil_origen: 'cv', carnet: 1, carnet_tipos: 'B', carnet_origen: 'cv' })]])
          .mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        expect((await s.reextraer(3)).cambios).toEqual({});
        expect(conn.query).toHaveBeenCalledTimes(1);
      });

      it('si el CV no da texto esta vez, no baja a «correo» ni borra lo que salió del CV', async () => {
        query.mockResolvedValueOnce([[ficha({ perfil: 'tes', perfil_origen: 'cv', carnet: 1, carnet_tipos: 'B', carnet_origen: 'cv',
          asunto: 'CV enfermera', cuerpo: 'sin carnet de conducir' })]])
          .mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue('');
        expect((await s.reextraer(3)).cambios).toEqual({});
        expect(conn.query).toHaveBeenCalledTimes(1);
      });

      it('si una regla cambia, el perfil puede quedar sin clasificar', async () => {
        query.mockResolvedValueOnce([[ficha({ perfil: 'tes', perfil_origen: 'cv' })]])
          .mockResolvedValueOnce([[{ id: 9, tipo: 'pdf', contenido: Buffer.from('%PDF-') }]]);
        textoDeAdjunto.mockResolvedValue('Experiencia en hostelería');
        expect((await s.reextraer(3)).cambios).toEqual({ perfil: true });
        expect(conn.query.mock.calls[1][1].slice(0, 2)).toEqual([null, null]);
      });

      it('404 si no existe y 409 si está anonimizado', async () => {
        query.mockResolvedValueOnce([[]]);
        expect(await s.reextraer(3)).toBeNull();
        query.mockResolvedValueOnce([[ficha({ anonimizado_at: new Date() })]]);
        await expect(s.reextraer(3)).rejects.toMatchObject({ status: 409 });
      });
    });
  });

  describe('correcciones', () => {
    const ficha = { id: 4, nombre: 'Ana', email: 'a@x.es', telefono: '+34 600 000 000', anonimizado_at: null };

    it('apunta el valor extraído y aplica el correcto en la misma transacción', async () => {
      conn.query.mockResolvedValueOnce([[ficha]]);
      const r = await s.corregir(4, { campo: 'telefono', valor_correcto: ' +34 611 111 111 ', motivo: ' era el del trabajo ' }, { id: 7 });
      expect(r).toEqual({ campo: 'telefono', aplicada: true });
      const [sqlIns, parIns] = conn.query.mock.calls[1];
      expect(sqlIns).toContain('INSERT INTO postulante_correcciones');
      expect(parIns.slice(0, 6)).toEqual([4, 'telefono', '+34 600 000 000', '+34 611 111 111', 'era el del trabajo', 7]);
      expect(conn.query.mock.calls[2][0]).toContain('UPDATE postulantes SET telefono = ?');
    });

    it('sin valor correcto, o con campo «otro», solo apunta', async () => {
      conn.query.mockResolvedValueOnce([[ficha]]);
      expect(await s.corregir(4, { campo: 'nombre', motivo: 'mal' })).toEqual({ campo: 'nombre', aplicada: false });
      expect(conn.query).toHaveBeenCalledTimes(2);
      conn.query.mockClear();
      conn.query.mockResolvedValueOnce([[ficha]]);
      expect(await s.corregir(4, { campo: 'otro', valor_correcto: 'x', motivo: 'mal' })).toEqual({ campo: 'otro', aplicada: false });
      expect(conn.query.mock.calls[1][1][2]).toBeNull();
      expect(conn.query).toHaveBeenCalledTimes(2);
    });

    it('valida campo, motivo, email y largo; 404 si no existe; 409 si está anonimizado', async () => {
      await expect(s.corregir(4, { campo: 'x', motivo: 'm' })).rejects.toMatchObject({ status: 422 });
      await expect(s.corregir(4, { campo: 'nombre', motivo: '  ' })).rejects.toMatchObject({ status: 422 });
      await expect(s.corregir(4, { campo: 'nombre', motivo: 'a'.repeat(1001) })).rejects.toMatchObject({ status: 422 });
      await expect(s.corregir(4, { campo: 'email', valor_correcto: 'no-es-email', motivo: 'm' })).rejects.toMatchObject({ status: 422 });
      await expect(s.corregir(4, { campo: 'telefono', valor_correcto: '1'.repeat(31), motivo: 'm' })).rejects.toMatchObject({ status: 422 });
      await expect(s.corregir(4, { campo: 'nombre', valor_correcto: 'a'.repeat(256), motivo: 'm' })).rejects.toMatchObject({ status: 422 });
      expect(transaction).not.toHaveBeenCalled();
      conn.query.mockResolvedValueOnce([[]]);
      expect(await s.corregir(4, { campo: 'nombre', motivo: 'm' })).toBeNull();
      conn.query.mockResolvedValueOnce([[{ ...ficha, anonimizado_at: new Date() }]]);
      await expect(s.corregir(4, { campo: 'nombre', motivo: 'm' })).rejects.toMatchObject({ status: 409 });
    });

    it('perfil: guarda el extraído con su origen y aplica el correcto (o «sin» = sin clasificar)', async () => {
      conn.query.mockResolvedValueOnce([[{ ...ficha, perfil: 'tes', perfil_origen: 'cv' }]]);
      expect(await s.corregir(4, { campo: 'perfil', valor_correcto: 'enfermeria', motivo: 'es enfermera' }, { id: 7 }))
        .toEqual({ campo: 'perfil', aplicada: true });
      const parIns = conn.query.mock.calls[1][1];
      expect(parIns.slice(1, 3)).toEqual(['perfil', 'tes']);
      expect(parIns[parIns.length - 1]).toBe('cv');
      expect(conn.query.mock.calls[2][0]).toContain("perfil = ?, perfil_origen = 'manual'");
      expect(conn.query.mock.calls[2][1][0]).toBe('enfermeria');

      conn.query.mockClear();
      conn.query.mockResolvedValueOnce([[{ ...ficha, perfil: 'tes' }]]);
      await s.corregir(4, { campo: 'perfil', valor_correcto: 'sin', motivo: 'no es sanitario' });
      expect(conn.query.mock.calls[2][1][0]).toBeNull();
      await expect(s.corregir(4, { campo: 'perfil', valor_correcto: 'fontanero', motivo: 'm' })).rejects.toMatchObject({ status: 422 });
    });

    it('carnet: el extraído como texto y el correcto, entendido («B, C1», «no»)', async () => {
      conn.query.mockResolvedValueOnce([[{ ...ficha, carnet: 1, carnet_tipos: 'B', carnet_origen: 'cv' }]]);
      await s.corregir(4, { campo: 'carnet', valor_correcto: 'b y c1', motivo: 'también C1' });
      expect(conn.query.mock.calls[1][1].slice(1, 4)).toEqual(['carnet', 'B', 'b y c1']);
      expect(conn.query.mock.calls[2][0]).toContain("carnet = ?, carnet_tipos = ?, carnet_origen = 'manual'");
      expect(conn.query.mock.calls[2][1].slice(0, 2)).toEqual([1, 'B,C1']);

      conn.query.mockClear();
      conn.query.mockResolvedValueOnce([[{ ...ficha, carnet: 0, carnet_tipos: null }]]);
      await s.corregir(4, { campo: 'carnet', valor_correcto: 'no tiene', motivo: 'm' });
      expect(conn.query.mock.calls[1][1][2]).toBe('no');
      expect(conn.query.mock.calls[2][1].slice(0, 2)).toEqual([0, null]);

      conn.query.mockClear();
      conn.query.mockResolvedValueOnce([[{ ...ficha, carnet: 1, carnet_tipos: null }]]);
      await s.corregir(4, { campo: 'carnet', motivo: 'no lo dice' });
      expect(conn.query.mock.calls[1][1][2]).toBe('sí');
      await expect(s.corregir(4, { campo: 'carnet', valor_correcto: 'patata', motivo: 'm' })).rejects.toMatchObject({ status: 422 });
    });

    it('listarCorrecciones filtra por revisada y devuelve los pendientes', async () => {
      query.mockResolvedValueOnce([[{ id: 1 }]]).mockResolvedValueOnce([[{ total: 41 }]]).mockResolvedValueOnce([[{ n: 3 }]]);
      const r = await s.listarCorrecciones({ revisada: '0', page: '2' });
      expect(query.mock.calls[0][0]).toContain('c.revisada = ?');
      expect(query.mock.calls[0][1]).toEqual([0]);
      expect(r).toMatchObject({ total: 41, page: 2, pages: 3, pendientes: 3 });
      query.mockReset();
      query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[{ n: 0 }]]);
      await s.listarCorrecciones();
      expect(query.mock.calls[0][0]).not.toContain('c.revisada = ?');
    });

    it('marcarCorreccion actualiza o devuelve null', async () => {
      query.mockResolvedValueOnce([[]]);
      expect(await s.marcarCorreccion(9, true)).toBeNull();
      query.mockResolvedValueOnce([[{ id: 9 }]]).mockResolvedValueOnce([{}]);
      expect(await s.marcarCorreccion(9, true)).toEqual({ id: 9, revisada: true });
      expect(query.mock.calls[2][1]).toEqual([1, 9]);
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
