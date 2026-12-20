'use strict';

/**
 * Tests de services/buzonPostulantes.service.js, con el IMAP simulado y el
 * mailparser REAL (los correos son .eml escritos aquí).
 *
 * Lo que importa: que el buzón se abra SIEMPRE en solo lectura y nunca se
 * toque un correo, que se reanude por UID filtrando `uid > ultimo`, que un
 * correo que falla no bloquee a los de detrás, que no se guarde HTML ni
 * adjuntos que no sean PDF/DOC/DOCX, y que nada de esto lance.
 */

const mockCliente = {
  connect: jest.fn(),
  getMailboxLock: jest.fn(),
  search: jest.fn(),
  fetch: jest.fn(),
  fetchOne: jest.fn(),
  logout: jest.fn(),
  on: jest.fn(),
  messageFlagsAdd: jest.fn(),
  messageFlagsSet: jest.fn(),
  messageMove: jest.fn(),
  messageDelete: jest.fn(),
  mailboxOpen: jest.fn(),
  mailbox: { uidValidity: BigInt(1234), exists: 3 },
};
const mockRelease = jest.fn();
const mockOpciones = [];

jest.mock('imapflow', () => ({
  ImapFlow: jest.fn().mockImplementation((opts) => { mockOpciones.push(opts); return mockCliente; }),
}));
jest.mock('../../../services/auditoria.service', () => ({ logAudit: jest.fn(), logError: jest.fn() }));
// El texto de los CV se simula (unpdf es ESM); su propio test está en textoCv.service.test.js
jest.mock('../../../services/textoCv.service', () => ({ textoDeAdjunto: jest.fn() }));

const { query, transaction } = require('../../../config/database');
const { logAudit } = require('../../../services/auditoria.service');
const logger = require('../../../utils/logger.utils');
const buzon = require('../../../services/buzonPostulantes.service');
const { textoDeAdjunto } = require('../../../services/textoCv.service');

const ENV = {
  POSTULANTES_IMAP_USUARIO: 'rrhh@ejemplo.test',
  POSTULANTES_IMAP_CONTRASENA: 'secreta',
  POSTULANTES_BUZON_ACTIVO: '1',
};

const PDF = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4B, 0x03, 0x04]), Buffer.alloc(30)]);

function eml({ id = '<m1@ejemplo.test>', de = 'Ana Pérez <ana@ejemplo.test>', asunto = 'Mi CV', texto = 'Hola, me llamo Ana. Tel 612 34 56 78.',
  html = null, adjuntos = [{ nombre: 'cv.pdf', contenido: PDF, mime: 'application/pdf' }], extra = '' } = {}) {
  const lim = 'LIMITE';
  const cab = [`From: ${de}`, 'To: rrhh@ejemplo.test', `Subject: ${asunto}`, `Message-ID: ${id}`,
    'Date: Mon, 14 Dec 2026 10:00:00 +0000', 'MIME-Version: 1.0', extra].filter(Boolean);
  if (!adjuntos.length && !html) return Buffer.from(`${cab.join('\r\n')}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${texto}\r\n`);
  if (!adjuntos.length && html) return Buffer.from(`${cab.join('\r\n')}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}\r\n`);
  const partes = [html ? `--${lim}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}\r\n`
    : `--${lim}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${texto}\r\n`];
  for (const a of adjuntos) {
    partes.push(`--${lim}\r\nContent-Type: ${a.mime || 'application/octet-stream'}; name="${a.nombre}"\r\n` +
      `Content-Disposition: attachment; filename="${a.nombre}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${a.contenido.toString('base64')}\r\n`);
  }
  partes.push(`--${lim}--\r\n`);
  return Buffer.from(`${cab.join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${lim}"\r\n\r\n${partes.join('')}`);
}

function iterable(mensajes) {
  return { async *[Symbol.asyncIterator]() { for (const m of mensajes) yield m; } };
}

const meta = (uid, extra = {}) => ({
  uid, size: 2000,
  envelope: { from: [{ address: 'ana@ejemplo.test', name: 'Ana' }], subject: 'Mi CV', date: new Date('2026-12-14T10:00:00Z') },
  headers: Buffer.from(''),
  ...extra,
});

/** Estado de la BD simulada: la fila de postulantes_buzon y lo insertado. */
let bd;

describe('buzonPostulantes.service', () => {
  const envAntes = { ...process.env };

  beforeEach(() => {
    Object.assign(process.env, ENV);
    delete process.env.POSTULANTES_IMPORTAR_DESDE;
    buzon._reiniciar();
    mockOpciones.length = 0;
    Object.values(mockCliente).forEach(f => { if (typeof f.mockReset === 'function') f.mockReset(); });
    mockRelease.mockReset();
    mockCliente.getMailboxLock.mockResolvedValue({ release: mockRelease });
    mockCliente.search.mockResolvedValue([]);
    mockCliente.fetch.mockReturnValue(iterable([]));
    mockCliente.fetchOne.mockResolvedValue({ source: eml() });
    mockCliente.mailbox = { uidValidity: BigInt(1234), exists: 3 };

    bd = { fila: { carpeta: 'INBOX', uidvalidity: null, ultimo_uid: 0, ultima_pasada_at: null }, inserts: [], adjuntos: [], uids: [] };
    query.mockReset();
    query.mockImplementation(async (sql, params = []) => {
      if (/SELECT \* FROM postulantes_buzon/.test(sql)) return [[bd.fila]];
      if (/UPDATE postulantes_buzon SET uidvalidity/.test(sql)) { bd.fila.uidvalidity = params[0]; bd.fila.ultimo_uid = params[1]; return [{}]; }
      if (/UPDATE postulantes_buzon SET ultimo_uid/.test(sql)) { bd.fila.ultimo_uid = params[0]; bd.uids.push(params[0]); return [{}]; }
      return [[]];
    });
    transaction.mockReset();
    let nextId = 100;
    transaction.mockImplementation(async (cb) => cb({
      query: jest.fn(async (sql, params) => {
        if (/INSERT INTO postulantes\b/.test(sql)) {
          if (bd.inserts.some(i => i[0] === params[0])) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
          bd.inserts.push(params); return [{ insertId: nextId++ }];
        }
        if (/INSERT INTO postulante_adjuntos/.test(sql)) { bd.adjuntos.push(params); return [{}]; }
        return [[]];
      }),
    }));
    logAudit.mockReset();
    logger.error.mockReset();
    textoDeAdjunto.mockReset();
    textoDeAdjunto.mockResolvedValue('');
  });

  afterAll(() => { process.env = envAntes; });

  it('apagado o sin credenciales no se conecta', async () => {
    for (const v of ['0', '', undefined]) {
      if (v === undefined) delete process.env.POSTULANTES_BUZON_ACTIVO; else process.env.POSTULANTES_BUZON_ACTIVO = v;
      expect(buzon.configurado()).toBe(false);
    }
    process.env.POSTULANTES_BUZON_ACTIVO = '1';
    process.env.POSTULANTES_IMAP_CONTRASENA = '';
    expect(buzon.configurado()).toBe(false);
    expect(await buzon.revisarBuzon()).toMatchObject({ ok: false, error: 'Buzón sin configurar' });
    expect(mockCliente.connect).not.toHaveBeenCalled();
  });

  it('SOLO LECTURA: abre con readOnly y no toca ni una bandera ni un correo', async () => {
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5)]));
    const r = await buzon.revisarBuzon();

    expect(r).toMatchObject({ ok: true, importados: 1 });
    expect(mockOpciones[0]).toMatchObject({ host: 'imap.servidor-correo.net', port: 993, secure: true,
      auth: { user: 'rrhh@ejemplo.test', pass: 'secreta' } });
    expect(mockCliente.getMailboxLock).toHaveBeenCalledWith('INBOX', { readOnly: true });
    for (const f of ['messageFlagsAdd', 'messageFlagsSet', 'messageMove', 'messageDelete', 'mailboxOpen']) {
      expect(mockCliente[f]).not.toHaveBeenCalled();
    }
    expect(mockCliente.fetchOne).toHaveBeenCalledWith(5, { source: true }, { uid: true });
    expect(mockRelease).toHaveBeenCalled();
    expect(mockCliente.logout).toHaveBeenCalled();
  });

  it('el evento error de la conexión no lanza', async () => {
    await buzon.revisarBuzon();
    expect(mockCliente.on).toHaveBeenCalledWith('error', expect.any(Function));
    expect(() => mockCliente.on.mock.calls[0][1](Object.assign(new Error('x'), { code: 'ECONNRESET' }))).not.toThrow();
  });

  it('guarda el postulante con su teléfono, el texto y el CV, y audita sin datos personales', async () => {
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5)]));
    mockCliente.fetchOne.mockResolvedValue({ source: eml({ adjuntos: [{ nombre: 'cv.pdf', contenido: PDF, mime: 'application/pdf' }] }) });
    await buzon.revisarBuzon();

    const p = bd.inserts[0];
    // hash, uidvalidity, uid, remitente, nombre, email, telefono, asunto, cuerpo, recibido
    expect(p[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(p.slice(1, 9)).toEqual(['1234', 5, 'ana@ejemplo.test', 'Ana Pérez', 'ana@ejemplo.test', '+34 612 345 678', 'Mi CV', expect.stringContaining('Hola, me llamo Ana')]);
    expect(p[9]).toEqual(new Date('2026-12-14T10:00:00Z'));
    expect(bd.adjuntos).toHaveLength(1);
    expect(bd.adjuntos[0].slice(1, 4)).toEqual(['cv.pdf', 'pdf', PDF.length]);
    expect(logAudit).toHaveBeenCalledTimes(1);
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'import_postulante', userId: null, details: { importados: 1, descartados: 0 } }));
    expect(JSON.stringify(logAudit.mock.calls)).not.toContain('ana@');
  });

  describe('datos del CV (§2.16)', () => {
    const CV = 'María Peñalara Soto\nTécnico de prueba\nmaria.cv@ejemplo.test\nTel. 699 11 22 33\n';
    const importa = async (adjuntos, texto) => {
      textoDeAdjunto.mockResolvedValue(texto);
      mockCliente.search.mockResolvedValue([5]);
      mockCliente.fetch.mockReturnValue(iterable([meta(5)]));
      mockCliente.fetchOne.mockResolvedValue({ source: eml({ adjuntos }) });
      return buzon.revisarBuzon();
    };

    it('nombre, email y teléfono salen del CV y se apunta el origen; el texto se guarda en el adjunto', async () => {
      await importa([{ nombre: 'cv.pdf', contenido: PDF, mime: 'application/pdf' }], CV);
      const p = bd.inserts[0];
      expect(p.slice(4, 7)).toEqual(['María Peñalara Soto', 'maria.cv@ejemplo.test', '+34 699 112 233']);
      expect(p.slice(-8, -5)).toEqual(['cv', 'cv', 'cv']);
      expect(bd.adjuntos[0][bd.adjuntos[0].length - 1]).toBe(CV);
      expect(textoDeAdjunto).toHaveBeenCalledWith(PDF, 'pdf');
    });

    it('lo que el CV no da se queda con el del correo, con origen «correo»', async () => {
      await importa([{ nombre: 'cv.pdf', contenido: PDF, mime: 'application/pdf' }], 'Experiencia laboral\n2019 - 2024 Trabajos varios\n');
      const p = bd.inserts[0];
      expect(p.slice(4, 7)).toEqual(['Ana Pérez', 'ana@ejemplo.test', '+34 612 345 678']);
      expect(p.slice(-8, -5)).toEqual(['correo', 'correo', 'correo']);
    });

    it('sin texto (PDF escaneado) o sin adjuntos: todo del correo y el adjunto sin texto', async () => {
      await importa([{ nombre: 'cv.pdf', contenido: PDF, mime: 'application/pdf' }], '');
      expect(bd.inserts[0].slice(-8, -5)).toEqual(['correo', 'correo', 'correo']);
      expect(bd.adjuntos[0][bd.adjuntos[0].length - 1]).toBeNull();
    });
  });

  it('un correo solo HTML guarda el texto sin etiquetas, nunca el HTML', async () => {
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5)]));
    mockCliente.fetchOne.mockResolvedValue({ source: eml({ html: '<p>Hola <b>equipo</b></p><script>alert(1)</script>' }) });
    await buzon.revisarBuzon();
    const cuerpo = bd.inserts[0][8];
    expect(cuerpo).toContain('Hola');
    expect(cuerpo).not.toMatch(/<\/?(p|b)>/);
  });

  it('adjunto no admitido (exe, zip) o demasiado grande: se descarta y el postulante entra igual', async () => {
    process.env.POSTULANTES_MAX_ADJUNTO_MB = '1';
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5)]));
    const grande = Buffer.concat([PDF, Buffer.alloc(1.2 * 1024 * 1024)]);
    mockCliente.fetchOne.mockResolvedValue({ source: eml({ adjuntos: [
      { nombre: 'cv.pdf', contenido: Buffer.from('MZ programa') },   // un .exe con nombre de PDF
      { nombre: 'datos.zip', contenido: ZIP },
      { nombre: 'enorme.pdf', contenido: grande },
      { nombre: 'bueno.pdf', contenido: PDF },
    ] }) });
    const r = await buzon.revisarBuzon();
    delete process.env.POSTULANTES_MAX_ADJUNTO_MB;

    expect(r.importados).toBe(1);
    expect(bd.adjuntos.map(a => a[1])).toEqual(['bueno.pdf']);
    expect(bd.inserts[0][10]).toBe(3);   // adjuntos_descartados
  });

  it('un correo sin un PDF/DOC/DOCX válido no es un CV: no se guarda, cuenta en descartados y avanza', async () => {
    mockCliente.search.mockResolvedValue([5, 6]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5), meta(6)]));
    mockCliente.fetchOne
      .mockResolvedValueOnce({ source: eml({ id: '<sin@x>', adjuntos: [] }) })
      .mockResolvedValueOnce({ source: eml({ id: '<malo@x>', adjuntos: [{ nombre: 'cv.pdf', contenido: Buffer.from('MZ programa') }] }) });
    const r = await buzon.revisarBuzon();
    expect(r).toMatchObject({ ok: true, importados: 0, descartados: 2 });
    expect(bd.inserts).toHaveLength(0);
    expect(bd.adjuntos).toHaveLength(0);
    expect(bd.fila.ultimo_uid).toBe(6);
    expect(logAudit).not.toHaveBeenCalled();
  });

  it('perfil y carnet: del CV y, si no, del asunto y el cuerpo, con su origen', async () => {
    mockCliente.search.mockResolvedValue([5, 6]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5), meta(6)]));
    textoDeAdjunto.mockResolvedValueOnce('Técnico en Emergencias Sanitarias\nCarnet de conducir B y C1').mockResolvedValueOnce('');
    mockCliente.fetchOne
      .mockResolvedValueOnce({ source: eml({ id: '<p1@x>' }) })
      .mockResolvedValueOnce({ source: eml({ id: '<p2@x>', asunto: 'CV enfermera', texto: 'Hola, sin carnet de conducir.' }) });
    await buzon.revisarBuzon();
    // perfil, perfil_origen, carnet, carnet_tipos, carnet_origen: las cinco últimas
    expect(bd.inserts[0].slice(-5)).toEqual(['tes', 'cv', 1, 'B,C1', 'cv']);
    expect(bd.inserts[1].slice(-5)).toEqual(['enfermeria', 'correo', 0, null, 'correo']);
  });

  it('los correos automáticos no se descargan y avanzan el UID', async () => {
    mockCliente.search.mockResolvedValue([5, 6]);
    mockCliente.fetch.mockReturnValue(iterable([
      meta(5, { headers: Buffer.from('Auto-Submitted: auto-replied\r\n') }),
      meta(6, { envelope: { from: [{ address: 'mailer-daemon@x.es' }], subject: 'Rebote' } }),
    ]));
    const r = await buzon.revisarBuzon();
    expect(r).toMatchObject({ importados: 0, descartados: 2 });
    expect(mockCliente.fetchOne).not.toHaveBeenCalled();
    expect(bd.fila.ultimo_uid).toBe(6);
    expect(logAudit).not.toHaveBeenCalled();
  });

  it('un correo demasiado grande se guarda con los datos del sobre, sin cuerpo y con aviso', async () => {
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5, { size: 31 * 1024 * 1024, envelope: {
      from: [{ address: 'ana@ejemplo.test', name: 'Ana' }], subject: 'Enorme', messageId: '<grande@x>', date: new Date('2026-12-01T00:00:00Z') } })]));
    const r = await buzon.revisarBuzon();
    expect(r).toMatchObject({ importados: 1, grandes: 1 });
    expect(mockCliente.fetchOne).not.toHaveBeenCalled();
    expect(bd.inserts[0][8]).toBeNull();           // cuerpo
    expect(bd.inserts[0][11]).toBe('correo_demasiado_grande');
  });

  it('reanuda por UID: filtra uid > ultimo aunque N:* devuelva uno viejo', async () => {
    bd.fila = { carpeta: 'INBOX', uidvalidity: '1234', ultimo_uid: 10, ultima_pasada_at: null };
    mockCliente.search.mockResolvedValue([10]);    // el «último» que devuelve N:* aunque sea anterior
    const r = await buzon.revisarBuzon();
    expect(mockCliente.search).toHaveBeenCalledWith({ uid: '11:*' }, { uid: true });
    expect(r).toMatchObject({ ok: true, revisados: 0, importados: 0 });
    expect(mockCliente.fetch).not.toHaveBeenCalled();
  });

  it('la primera vez busca desde hoy menos 6 meses, o desde POSTULANTES_IMPORTAR_DESDE', async () => {
    await buzon.revisarBuzon();
    const desde = mockCliente.search.mock.calls[0][0].since;
    const seisMeses = Date.now() - 6 * 30 * 24 * 3600 * 1000;
    expect(Math.abs(desde.getTime() - seisMeses)).toBeLessThan(5 * 24 * 3600 * 1000);

    process.env.POSTULANTES_IMPORTAR_DESDE = '2026-10-01';
    await buzon.revisarBuzon();
    expect(mockCliente.search.mock.calls[1][0].since).toEqual(new Date('2026-10-01T00:00:00Z'));
    delete process.env.POSTULANTES_IMPORTAR_DESDE;
  });

  it('un cambio de UIDVALIDITY reinicia el UID a 0', async () => {
    bd.fila = { carpeta: 'INBOX', uidvalidity: '999', ultimo_uid: 50, ultima_pasada_at: null };
    await buzon.revisarBuzon();
    expect(mockCliente.search.mock.calls[0][0]).toHaveProperty('since');
    expect(bd.fila.uidvalidity).toBe('1234');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('UIDVALIDITY'));
  });

  it('un duplicado cuenta como ya_estaban y avanza', async () => {
    mockCliente.search.mockResolvedValue([5, 6]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5), meta(6)]));
    const r = await buzon.revisarBuzon();   // mismo Message-ID en los dos
    expect(r).toMatchObject({ importados: 1, ya_estaban: 1 });
    expect(bd.fila.ultimo_uid).toBe(6);
  });

  it('un fallo a mitad no bloquea: cuenta el error, no loguea datos personales y avanza el UID', async () => {
    mockCliente.search.mockResolvedValue([5, 6, 7]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5), meta(6), meta(7)]));
    mockCliente.fetchOne
      .mockResolvedValueOnce({ source: eml({ id: '<a@x>' }) })
      .mockRejectedValueOnce(Object.assign(new Error('Ana ana@ejemplo.test Mi CV'), { code: 'ETIMEOUT' }))
      .mockResolvedValueOnce({ source: eml({ id: '<c@x>' }) });
    const r = await buzon.revisarBuzon();
    expect(r).toMatchObject({ ok: true, importados: 2, errores: 1 });
    expect(bd.fila.ultimo_uid).toBe(7);
    const log = JSON.stringify(logger.error.mock.calls);
    expect(log).toContain('uid 6');
    expect(log).not.toContain('ana@');
  });

  it('un fallo de la BD o de la conexión corta la pasada SIN avanzar el UID: ese CV se reintenta', async () => {
    mockCliente.search.mockResolvedValue([5, 6, 7]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5), meta(6), meta(7)]));
    mockCliente.fetchOne
      .mockResolvedValueOnce({ source: eml({ id: '<a@x>' }) })
      .mockRejectedValueOnce(Object.assign(new Error('Deadlock'), { code: 'ER_LOCK_DEADLOCK' }))
      .mockResolvedValueOnce({ source: eml({ id: '<c@x>' }) });
    const r = await buzon.revisarBuzon();
    expect(r).toMatchObject({ ok: false, importados: 1 });
    expect(bd.fila.ultimo_uid).toBe(5);
  });

  it('esFalloDeInfraestructura: conexión y bloqueos sí; errores de datos de un correo, no', () => {
    for (const code of ['ECONNRESET', 'PROTOCOL_CONNECTION_LOST', 'ER_LOCK_WAIT_TIMEOUT', 'ETIMEDOUT']) {
      expect(buzon.esFalloDeInfraestructura({ code })).toBe(true);
    }
    for (const code of ['ER_DATA_TOO_LONG', 'ER_TRUNCATED_WRONG_VALUE', undefined]) {
      expect(buzon.esFalloDeInfraestructura({ code })).toBe(false);
    }
  });

  it('la retención cuenta desde la llegada al servidor (INTERNALDATE), no desde el «Date:» del remitente', async () => {
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5, { internalDate: new Date('2026-12-15T08:00:00Z') })]));
    mockCliente.fetchOne.mockResolvedValue({ source: eml({ extra: '' }) });
    await buzon.revisarBuzon();
    expect(bd.inserts[0][9]).toEqual(new Date('2026-12-15T08:00:00Z'));
  });

  it('un «Date:» en el futuro sin INTERNALDATE se queda en ahora (si no, no se anonimizaría nunca)', async () => {
    const futuro = Buffer.from(eml().toString().replace('Date: Mon, 14 Dec 2026 10:00:00 +0000', 'Date: Fri, 1 Jan 2099 10:00:00 +0000'));
    mockCliente.search.mockResolvedValue([5]);
    mockCliente.fetch.mockReturnValue(iterable([meta(5, { envelope: { from: [{ address: 'ana@ejemplo.test' }], subject: 'x', date: new Date('2099-01-01T10:00:00Z') } })]));
    mockCliente.fetchOne.mockResolvedValue({ source: futuro });
    const antes = Date.now();
    await buzon.revisarBuzon();
    expect(bd.inserts[0][9].getTime()).toBeLessThanOrEqual(Date.now());
    expect(bd.inserts[0][9].getTime()).toBeGreaterThanOrEqual(antes - 1000);
  });

  it('respeta el límite de 50 por pasada y deja el resto para la siguiente', async () => {
    const todos = Array.from({ length: 70 }, (_, i) => i + 1);
    mockCliente.search.mockResolvedValue(todos);
    mockCliente.fetch.mockImplementation((uids) => iterable(uids.map(u => meta(u))));
    let n = 0;
    mockCliente.fetchOne.mockImplementation(async () => ({ source: eml({ id: `<m${++n}@x>` }) }));
    const r = await buzon.revisarBuzon();
    expect(r.importados).toBe(50);
    expect(bd.fila.ultimo_uid).toBe(50);
  });

  it('una contraseña mala no lanza y se explica sin datos', async () => {
    mockCliente.connect.mockRejectedValue(Object.assign(new Error('Command failed'), { authenticationFailed: true }));
    const r = await buzon.revisarBuzon();
    expect(r).toMatchObject({ ok: false, error: 'Usuario o contraseña del buzón incorrectos' });
    expect(mockCliente.logout).toHaveBeenCalled();
  });

  it('guarda el resultado en BD y estado() lo enseña tras un reinicio', async () => {
    await buzon.revisarBuzon();
    const guardado = query.mock.calls.find(([sql]) => /INSERT INTO postulantes_buzon \(carpeta, ultimo_uid, ultima_pasada_at/.test(sql));
    expect(guardado).toBeDefined();

    bd.fila = { carpeta: 'INBOX', ultima_pasada_at: new Date('2026-12-20T07:00:00Z'), ultimo_ok_at: new Date('2026-12-20T07:00:00Z'),
      ultimo_error: null, ultimo_resumen: '{"importados":3}' };
    buzon._reiniciar();
    expect(await buzon.estado()).toMatchObject({ configurado: true, buzon: 'rrhh@ejemplo.test', carpeta: 'INBOX',
      ultima: { ok: true, importados: 3, at: '2026-12-20T07:00:00.000Z' } });
  });

  describe('la pasada diaria', () => {
    const MADRID_7 = new Date('2026-12-20T06:00:00Z');   // 7:00 en Madrid (invierno)
    it('toca desde la hora configurada si la última pasada es anterior a la de hoy', () => {
      expect(buzon.toca(new Date('2026-12-19T06:00:30Z'), new Date('2026-12-20T05:59:00Z'), 7)).toBe(false);   // aún no son las 7
      expect(buzon.toca(new Date('2026-12-19T06:00:30Z'), MADRID_7, 7)).toBe(true);
      expect(buzon.toca(null, MADRID_7, 7)).toBe(true);
      expect(buzon.toca(new Date('2026-12-20T06:01:00Z'), new Date('2026-12-20T15:00:00Z'), 7)).toBe(false);    // ya hecha hoy
      expect(buzon.toca(new Date('2026-12-19T06:00:30Z'), new Date('2026-12-20T09:00:00Z'), 7)).toBe(true);    // se recupera si estuvo caído
    });
    it('la hora sale de POSTULANTES_BUZON_HORA, 7 por defecto', () => {
      delete process.env.POSTULANTES_BUZON_HORA;
      expect(buzon.horaDeLectura()).toBe(7);
      process.env.POSTULANTES_BUZON_HORA = '22';
      expect(buzon.horaDeLectura()).toBe(22);
      process.env.POSTULANTES_BUZON_HORA = '99';
      expect(buzon.horaDeLectura()).toBe(7);
      delete process.env.POSTULANTES_BUZON_HORA;
    });
    it('ultimaPasadaAt lee la BD y no lanza si falla', async () => {
      bd.fila.ultima_pasada_at = new Date('2026-12-20T07:00:00Z');
      expect(await buzon.ultimaPasadaAt()).toEqual(new Date('2026-12-20T07:00:00Z'));
      query.mockRejectedValue(new Error('caída'));
      expect(await buzon.ultimaPasadaAt()).toBeNull();
    });
  });
});
