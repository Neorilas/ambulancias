'use strict';

/**
 * Una cifra enorme en `km_fin` no llega a la BD: 422, nunca un 500 por
 * desbordar el INT UNSIGNED de la columna (hallazgo B2, 13-dic).
 */

jest.mock('../../middleware/auth.middleware', () => ({
  ...jest.requireActual('../../middleware/auth.middleware'),
  authenticate: (req, _res, next) => { req.user = { id: 1, username: 'ana', roles: [], permissions: [] }; next(); },
}));

const express = require('express');
const request = require('supertest');
const { query } = require('../../config/database');

const app = express();
app.use(express.json());
app.use('/asignaciones', require('../../routes/asignaciones.routes'));
app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));

describe('POST /asignaciones/:id/finalizar — validación de km', () => {
  beforeEach(() => query.mockReset());

  it.each([
    ['km_fin por encima del máximo', { km_fin: 10000000 }],
    ['km_fin que no cabe en la columna', { km_fin: 99999999999 }],
    ['km_confirmado que no es booleano', { km_fin: 100, km_confirmado: 'true' }],
  ])('%s → 422', async (_caso, body) => {
    const res = await request(app).post('/asignaciones/1/finalizar').send(body);
    expect(res.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it('el máximo exacto pasa el validador', async () => {
    query.mockResolvedValue([[]]);
    const res = await request(app).post('/asignaciones/1/finalizar').send({ km_fin: 9999999 });
    expect(res.status).toBe(404);
  });
});
