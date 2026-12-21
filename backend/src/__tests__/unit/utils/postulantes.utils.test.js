'use strict';

const u = require('../../../utils/postulantes.utils');

const PDF = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');
const OLE = Buffer.concat([Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]), Buffer.alloc(20)]);
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4B, 0x03, 0x04]), Buffer.alloc(20)]);

describe('postulantes.utils', () => {
  describe('tipoAdjunto: lo decidenlos bytes, no el mimetype', () => {
    it('un PDF real, con cualquier nombre', () => {
      expect(u.tipoAdjunto(PDF, 'cv.pdf')).toMatchObject({ tipo: 'pdf', mime: 'application/pdf' });
      expect(u.tipoAdjunto(PDF, 'sin_extension')).toMatchObject({ tipo: 'pdf' });
    });
    it('OLE solo es DOC si el nombre acaba en .doc; ZIP solo es DOCX si acaba en .docx', () => {
      expect(u.tipoAdjunto(OLE, 'CV.DOC')).toMatchObject({ tipo: 'doc' });
      expect(u.tipoAdjunto(OLE, 'hoja.xls')).toBeNull();
      expect(u.tipoAdjunto(ZIP, 'cv.docx')).toMatchObject({ tipo: 'docx' });
      expect(u.tipoAdjunto(ZIP, 'macros.xlsm')).toBeNull();
      expect(u.tipoAdjunto(ZIP, 'todo.zip')).toBeNull();
    });
    it('un .exe llamado cv.pdf no entra; tampoco algo que no es un Buffer', () => {
      expect(u.tipoAdjunto(Buffer.from('MZ\x90\x00 programa'), 'cv.pdf')).toBeNull();
      expect(u.tipoAdjunto('%PDF-1.4', 'cv.pdf')).toBeNull();
      expect(u.tipoAdjunto(Buffer.alloc(0), 'cv.pdf')).toBeNull();
    });
  });

  describe('telefonoDe', () => {
    it.each([
      ['Mi teléfono es +34 612 34 56 78, gracias', '+34 612 345 678'],
      ['llámame al 612345678', '+34 612 345 678'],
      ['Tel: 91 123 45 67', '+34 911 234 567'],
      ['móvil 0034 699-111-222', '+34 699 111 222'],
      ['612.345.678', '+34 612 345 678'],
      // PDF que extrae el texto con un espacio entre cada carácter
      ['T e l : + 3 4 7 1 2 3 4 5 6 7 8 a', '+34 712 345 678'],
      ['+ 3 4 6 1 2 3 4 5 6 7 8', '+34 612 345 678'],
      ['0 0 3 4 6 9 9 1 1 1 2 2 2', '+34 699 111 222'],
      ['móvil 34 612 345 678', '+34 612 345 678'],
      ['(+34) 712 34 56 78', '+34 712 345 678'],
    ])('%s', (texto, esperado) => expect(u.telefonoDe(texto)).toBe(esperado));

    it('sin teléfono, o con una cifra que no lo es, da null', () => {
      expect(u.telefonoDe('Hola, adjunto mi CV')).toBeNull();
      expect(u.telefonoDe('612345678901')).toBeNull();       // 12 dígitos
      expect(u.telefonoDe('512345678')).toBeNull();          // no empieza por 6-9
      expect(u.telefonoDe('CP 28034, 612345678')).toBe('+34 612 345 678'); // el 34 del CP no es prefijo
      expect(u.telefonoDe(null)).toBeNull();
    });
    it('una racha enorme de dígitos acaba rápido y da null', () => {
      const t0 = Date.now();
      expect(u.telefonoDe('6'.repeat(50000))).toBeNull();
      expect(Date.now() - t0).toBeLessThan(1000);
    });
    it('solo mira los primeros 20 000 caracteres', () => {
      expect(u.telefonoDe(`${' '.repeat(20000)}612345678`)).toBeNull();
    });
  });

  describe('esCorreoAutomatico', () => {
    it('Auto-Submitted distinto de no, listas, precedencia masiva y remitentes de sistema', () => {
      expect(u.esCorreoAutomatico({ 'auto-submitted': 'auto-replied' }, 'a@b.es')).toBe(true);
      expect(u.esCorreoAutomatico({ 'auto-submitted': 'no' }, 'a@b.es')).toBe(false);
      expect(u.esCorreoAutomatico({ 'list-id': '<x.y>' }, 'a@b.es')).toBe(true);
      expect(u.esCorreoAutomatico({ 'list-unsubscribe': '<mailto:x>' }, 'a@b.es')).toBe(true);
      expect(u.esCorreoAutomatico({ precedence: 'Bulk' }, 'a@b.es')).toBe(true);
      expect(u.esCorreoAutomatico({ precedence: 'normal' }, 'a@b.es')).toBe(false);
      for (const de of ['MAILER-DAEMON@x.es', 'postmaster@x.es', 'no-reply@x.es', 'noreply@x.es', 'noreply+abc@x.es']) {
        expect(u.esCorreoAutomatico({}, de)).toBe(true);
      }
      expect(u.esCorreoAutomatico({}, 'maria@x.es')).toBe(false);
    });
    it('acepta un Map y valores en lista', () => {
      expect(u.esCorreoAutomatico(new Map([['precedence', 'junk']]), 'a@b.es')).toBe(true);
      expect(u.esCorreoAutomatico({ 'auto-submitted': ['auto-generated'] }, 'a@b.es')).toBe(true);
      expect(u.esCorreoAutomatico(undefined, undefined)).toBe(false);
    });
  });

  describe('cabecerasDe', () => {
    it('saca un objeto de las cabeceras crudas, con las plegadas unidas', () => {
      const h = u.cabecerasDe(Buffer.from('Auto-Submitted: auto-generated\r\nList-Id: <a>\r\n  <b>\r\n\r\n'));
      expect(h).toEqual({ 'auto-submitted': 'auto-generated', 'list-id': '<a> <b>' });
      expect(u.cabecerasDe({ x: 1 })).toEqual({ x: 1 });
      expect(u.cabecerasDe(undefined)).toEqual({});
    });
  });

  describe('hashMessageId', () => {
    it('estable, sin <> y sin mayúsculas; sin id usa el respaldo', () => {
      const h = u.hashMessageId('<ABC@x.es>');
      expect(h).toMatch(/^[0-9a-f]{64}$/);
      expect(u.hashMessageId('abc@x.es')).toBe(h);
      expect(u.hashMessageId(undefined, 'a|b')).toBe(u.hashMessageId('', 'a|b'));
      expect(u.hashMessageId(undefined, 'a|b')).not.toBe(u.hashMessageId(undefined, 'a|c'));
    });
  });

  describe('nombreDescargaCv', () => {
    it('solo caracteres seguros, con el id y la extensión', () => {
      expect(u.nombreDescargaCv({ id: 7, nombre: 'María Peñalara "x"/..' }, { tipo: 'pdf' })).toBe('CV_Maria_Penalara_x_7.pdf');
      expect(u.nombreDescargaCv({ id: 8, nombre: '***', email: 'a@b.es' }, { tipo: 'docx' })).toBe('CV_a_b.es_8.docx');
      expect(u.nombreDescargaCv({ id: 9, nombre: '' }, { tipo: 'zip' })).toBe('CV_postulante_9.bin');
      expect(u.nombreDescargaCv({ id: 1, nombre: 'a\r\nb' }, { tipo: 'doc' })).toMatch(/^[A-Za-z0-9._-]+$/);
    });
  });

  describe('recortar', () => {
    it('recorta, y vacío es null', () => {
      expect(u.recortar('abcdef', 3)).toBe('abc');
      expect(u.recortar('  ', 3)).toBeNull();
      expect(u.recortar(undefined, 3)).toBeNull();
    });
  });
});
