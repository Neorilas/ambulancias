'use strict';

/**
 * Topes de las fotos (UPLOAD.FOTO_*): con sharp DE VERDAD, para que la
 * cabecera que se lee sea la real. Las imágenes de prueba son pequeñas en
 * bytes; las «enormes» lo son solo en la cabecera (ancho × alto), que es lo
 * que se rechaza antes de decodificar.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-limites-'));
process.env.UPLOADS_DIR = DIR;

const sharp = require('sharp');
const { UPLOAD } = require('../../../config/constants');
const express = require('express');
const request = require('supertest');
const { processAndSave, processAndSaveMultiple, subirImagen } = require('../../../middleware/upload.middleware');
const { errorHandler } = require('../../../middleware/error.middleware');
const { mockReq, mockRes, mockNext } = require('../../helpers/mockReqRes');

const imagen = (width, height, formato = 'jpeg') =>
  sharp({ create: { width, height, channels: 3, background: '#c00' } })[formato]().toBuffer();

const ficherosEn = (sub) => {
  const d = path.join(DIR, sub);
  return fs.existsSync(d) ? fs.readdirSync(d) : [];
};

async function subir(buffer, sub) {
  const req = mockReq({ file: { buffer, mimetype: 'image/jpeg' } });
  const next = mockNext();
  await processAndSave(sub)(req, mockRes(), next);
  return { req, err: next.mock.calls[0][0] };
}

afterAll(() => fs.rmSync(DIR, { recursive: true, force: true }));

describe('topes de las fotos', () => {
  it('una foto como las de la app (1280×1707) se guarda reducida', async () => {
    const { req, err } = await subir(await imagen(1280, 1707), 'ok');
    expect(err).toBeUndefined();
    const meta = await sharp(req.processedFile.path).metadata();
    expect(meta.width).toBe(UPLOAD.RESIZE_WIDTH);
    expect(meta.format).toBe('jpeg');
  });

  it('rechaza con 400 una foto con el lado mayor por encima del tope, sin guardar nada', async () => {
    const { err } = await subir(await imagen(UPLOAD.FOTO_MAX_LADO + 1, 10, 'png'), 'lado');
    expect(err).toMatchObject({ status: 400, fotoRechazada: true });
    expect(err.message).toMatch(/demasiado grande/);
    expect(ficherosEn('lado')).toHaveLength(0);
  });

  it('rechaza con 400 una foto que pasa de los píxeles aunque ningún lado pase', async () => {
    const lado = UPLOAD.FOTO_MAX_LADO;
    const alto = Math.floor(UPLOAD.FOTO_MAX_PIXELES / lado) + 1;
    expect(alto).toBeLessThanOrEqual(lado); // si no, el caso no prueba lo que dice
    const { err } = await subir(await imagen(lado, alto, 'png'), 'pixeles');
    expect(err).toMatchObject({ status: 400, fotoRechazada: true });
    expect(ficherosEn('pixeles')).toHaveLength(0);
  });

  it('lo que no es una imagen da 400 y no 500', async () => {
    const { err } = await subir(Buffer.from('<script>alert(1)</script>'), 'html');
    expect(err).toMatchObject({ status: 400, fotoRechazada: true });
    expect(err.message).toMatch(/no es una imagen/);
  });

  it('en la subida múltiple, si una se rechaza no quedan guardadas las anteriores', async () => {
    const req = mockReq({ files: [
      { buffer: await imagen(800, 600), fieldname: 'a' },
      { buffer: await imagen(UPLOAD.FOTO_MAX_LADO + 1, 10, 'png'), fieldname: 'b' },
    ] });
    const next = mockNext();
    await processAndSaveMultiple('multi')(req, mockRes(), next);
    expect(next.mock.calls[0][0]).toMatchObject({ status: 400 });
    expect(ficherosEn('multi')).toHaveLength(0);
  });

  it('no decodifica más de FOTOS_EN_PARALELO a la vez y las demás acaban entrando', async () => {
    const original = sharp.prototype.toFile;
    let enCurso = 0;
    let maximo = 0;
    const espy = jest.spyOn(sharp.prototype, 'toFile').mockImplementation(async function (...args) {
      enCurso++;
      maximo = Math.max(maximo, enCurso);
      await new Promise(r => setTimeout(r, 20));
      try { return await original.apply(this, args); } finally { enCurso--; }
    });
    const buf = await imagen(640, 480);
    const resultados = await Promise.all(Array.from({ length: 6 }, () => subir(buf, 'turnos')));
    espy.mockRestore();
    expect(resultados.every(r => r.err === undefined)).toBe(true);
    expect(maximo).toBeLessThanOrEqual(UPLOAD.FOTOS_EN_PARALELO);
    expect(ficherosEn('turnos')).toHaveLength(6);
  });

  it('una foto que pesa de más da 400 diciendo el tope', async () => {
    const app = express();
    app.post('/f', subirImagen('image'), (_req, res) => res.json({ ok: true }));
    app.use(errorHandler);
    const res = await request(app).post('/f')
      .attach('image', Buffer.alloc(UPLOAD.FOTO_MAX_BYTES + 1024, 1), { filename: 'a.jpg', contentType: 'image/jpeg' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/pesa más de \d+(\.\d)? MB/);
  });
});
