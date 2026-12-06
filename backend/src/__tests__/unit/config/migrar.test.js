'use strict';

/**
 * scripts/migrar.js: el paso previo del deploy. Lo que importa es el código de
 * salida (≠ 0 para el deploy antes de sustituir el contenedor) y que el pool se
 * cierre siempre, o el proceso no termina y el deploy se cuelga.
 */

jest.mock('../../../config/migrations', () => ({ runMigrations: jest.fn() }));

const db = require('../../../config/database');
const { runMigrations } = require('../../../config/migrations');
const { migrar } = require('../../../../scripts/migrar');

describe('scripts/migrar.js', () => {
  beforeEach(() => {
    // mockReset y no clearAllMocks: clearAllMocks no vacía las colas de *Once.
    db.testConnection.mockReset().mockResolvedValue(true);
    runMigrations.mockReset();
    db.pool.end = jest.fn().mockResolvedValue();
  });

  it('sale con 0 si no hay nada pendiente', async () => {
    runMigrations.mockResolvedValue({ aplicadas: [], fallida: null });
    await expect(migrar({ esperaMs: 0 })).resolves.toBe(0);
    expect(db.pool.end).toHaveBeenCalledTimes(1);
  });

  it('sale con 0 si aplica migraciones sin fallos', async () => {
    runMigrations.mockResolvedValue({ aplicadas: ['v52_x'], fallida: null });
    await expect(migrar({ esperaMs: 0 })).resolves.toBe(0);
  });

  it('sale con 1 si una migración falla, y cierra el pool', async () => {
    runMigrations.mockResolvedValue({ aplicadas: ['v52_x'], fallida: 'v53_y' });
    await expect(migrar({ esperaMs: 0 })).resolves.toBe(1);
    expect(db.pool.end).toHaveBeenCalledTimes(1);
  });

  it('espera a MySQL y migra cuando responde', async () => {
    db.testConnection
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockRejectedValueOnce(new Error('ECONNREFUSED'));
    runMigrations.mockResolvedValue({ aplicadas: [], fallida: null });
    await expect(migrar({ intentos: 3, esperaMs: 0 })).resolves.toBe(0);
    expect(db.testConnection).toHaveBeenCalledTimes(3);
  });

  it('sale con 1 sin migrar si MySQL no responde nunca', async () => {
    db.testConnection.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(migrar({ intentos: 2, esperaMs: 0 })).resolves.toBe(1);
    expect(db.testConnection).toHaveBeenCalledTimes(2);
    expect(runMigrations).not.toHaveBeenCalled();
    expect(db.pool.end).toHaveBeenCalledTimes(1);
  });

  it('cierra el pool aunque el runner lance', async () => {
    runMigrations.mockRejectedValue(new Error('inesperado'));
    await expect(migrar({ esperaMs: 0 })).rejects.toThrow('inesperado');
    expect(db.pool.end).toHaveBeenCalledTimes(1);
  });
});
