'use strict';

/**
 * Lo que no pasa los validadores de /presupuestos no llega a la BD: 422, nunca
 * un 500 de MySQL (fecha inexistente, texto que no cabe, tipo de documento
 * fuera del ENUM). Revisión de la fase 1, 20-dic.
 */

jest.mock('../../middleware/auth.middleware', () => ({
  ...jest.requireActual('../../middleware/auth.middleware'),
  authenticate: (req, _res, next) => {
    req.user = { id: 1, username: 'ana', roles: ['administrador'], permissions: ['gestionar_presupuestos'] };
    next();
  },
}));

const express = require('express');
const request = require('supertest');
const { query } = require('../../config/database');

const app = express();
app.use(express.json());
app.use('/presupuestos', require('../../routes/presupuestos.routes'));
app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));

const PRESUPUESTO = {
  cliente_tipo_documento: 'cif',
  cliente_documento: 'GB123456789',
  cliente_documento_extranjero: true,
  cliente_nombre: 'Empresa',
  fecha: '2026-12-20',
  lineas: [{ concepto: 'Ambulancia', importe: 1000 }],
};

const FICHA = { tipo_documento: 'cif', documento: 'GB123456789', documento_extranjero: true, razon_social: 'Empresa' };

describe('validadores de /presupuestos', () => {
  beforeEach(() => query.mockReset());

  it.each([
    ['fecha que no existe', { fecha: '2026-02-31' }],
    ['servicio_fecha que no existe', { servicio_fecha: '2026-13-01' }],
    ['fecha con otro formato', { fecha: '20/12/2026' }],
    ['un logo que no existe', { logo: 'otro' }],
  ])('POST / con %s → 422', async (_caso, cambio) => {
    const res = await request(app).post('/presupuestos').send({ ...PRESUPUESTO, ...cambio });
    expect(res.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['tipo de documento fuera del ENUM', { tipo_documento: 'pasaporte' }],
    ['razón social demasiado larga', { razon_social: 'x'.repeat(201) }],
    ['razón social vacía', { razon_social: '  ' }],
    ['correo que no es correo', { email: 'no-es-correo' }],
    ['notas demasiado largas', { notas: 'x'.repeat(501) }],
    ['teléfono demasiado largo', { telefono: '6'.repeat(41) }],
  ])('PUT /clientes/:id con %s → 422', async (_caso, cambio) => {
    const res = await request(app).put('/presupuestos/clientes/1').send({ ...FICHA, ...cambio });
    expect(res.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it('una ficha correcta pasa los validadores (llega al controlador)', async () => {
    query.mockResolvedValue([[]]);
    const res = await request(app).put('/presupuestos/clientes/1').send({ ...FICHA, email: 'a@b.com' });
    expect(res.status).toBe(404);
    expect(query).toHaveBeenCalled();
  });
});
