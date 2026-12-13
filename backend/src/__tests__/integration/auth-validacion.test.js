'use strict';

/**
 * Tipos raros en el cuerpo de /auth: 422 antes de llegar a la BD o a bcrypt.
 */

jest.mock('../../middleware/auth.middleware', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 1, username: 'ana', roles: [] }; next(); },
}));

const express = require('express');
const request = require('supertest');
const { query } = require('../../config/database');

const app = express();
app.use(express.json());
app.use('/auth', require('../../routes/auth.routes'));
app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));

describe('validación de tipos en /auth', () => {
  beforeEach(() => query.mockReset());

  it.each([
    ['username array',  { username: ['a', 'b'], password: 'x' }],
    ['username objeto', { username: { a: 1 }, password: 'x' }],
    ['username número', { username: 5, password: 'x' }],
    ['username vacío',  { username: '  ', password: 'x' }],
    ['password objeto', { username: 'ana', password: { a: 1 } }],
    ['password número', { username: 'ana', password: 12345 }],
    ['password array',  { username: 'ana', password: ['x'] }],
    ['sin password',    { username: 'ana' }],
  ])('login con %s → 422', async (_caso, body) => {
    const res = await request(app).post('/auth/login').send(body);
    expect(res.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([[['a']], [{ a: 1 }], [7], [''], [undefined]])('refresh con %j → 422', async (refreshToken) => {
    const res = await request(app).post('/auth/refresh').send({ refreshToken });
    expect(res.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([[['a']], [{ a: 1 }], [7]])('logout con %j → 422', async (refreshToken) => {
    const res = await request(app).post('/auth/logout').send({ refreshToken });
    expect(res.status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ refreshToken: null }], [{ refreshToken: 'tok' }]])('logout con %j sigue en 200', async (body) => {
    query.mockResolvedValue([{ affectedRows: 1 }]);
    const res = await request(app).post('/auth/logout').send(body);
    expect(res.status).toBe(200);
  });
});
