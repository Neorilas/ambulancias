'use strict';

/**
 * Tests de services/tareasProgramadas.service.js — envoltorio de las tareas
 * programadas: sin solape, candado de MySQL por conexión y registro.
 */

const { pool, query } = require('../../../config/database');
const logger = require('../../../utils/logger.utils');
const { ejecutarTarea, programable, _enMarcha } = require('../../../services/tareasProgramadas.service');

/** Conexión dedicada simulada; `candado` = lo que devuelve GET_LOCK. */
function conexion({ candado = 1, fallaGet = false, fallaRelease = false } = {}) {
  const conn = {
    query: jest.fn(async (sql) => {
      if (sql.includes('GET_LOCK')) {
        if (fallaGet) throw new Error('conexión caída');
        return [[{ ok: candado }]];
      }
      if (sql.includes('RELEASE_LOCK')) {
        if (fallaRelease) throw new Error('conexión caída al soltar');
        return [[{ ok: 1 }]];
      }
      throw new Error(`SQL inesperado en la conexión dedicada: ${sql}`);
    }),
    release: jest.fn(),
    destroy: jest.fn(),
  };
  return conn;
}

const sqlsConn = conn => conn.query.mock.calls.map(c => c[0]);

describe('tareasProgramadas.service', () => {
  beforeEach(() => {
    // clearAllMocks no drena las colas de mockResolvedValueOnce: reset explícito
    query.mockReset();
    pool.getConnection.mockReset();
    jest.clearAllMocks();
    query.mockResolvedValue([{ affectedRows: 1 }]);
    _enMarcha.clear();
  });

  it('con el candado: ejecuta, registra inicio y fin y suelta en LA MISMA conexión', async () => {
    const conn = conexion();
    pool.getConnection.mockResolvedValue(conn);
    const fn = jest.fn().mockResolvedValue(undefined);

    const res = await ejecutarTarea('auto_activar', fn);

    expect(res).toEqual({ ejecutada: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(pool.getConnection).toHaveBeenCalledTimes(1);
    const sqls = sqlsConn(conn);
    expect(sqls[0]).toMatch(/GET_LOCK\(CONCAT\(IFNULL\(DATABASE\(\), ''\), ':', \?\), 0\)/);
    expect(conn.query.mock.calls[0][1]).toEqual(['tarea:auto_activar']);
    expect(sqls[1]).toMatch(/RELEASE_LOCK/);
    expect(conn.query.mock.calls[1][1]).toEqual(['tarea:auto_activar']);
    expect(conn.release).toHaveBeenCalledTimes(1);
    expect(conn.destroy).not.toHaveBeenCalled();
    // El candado nunca va por query() suelto (otra conexión del pool)
    expect(query.mock.calls.some(([sql]) => /GET_LOCK|RELEASE_LOCK/.test(sql))).toBe(false);

    const [sqlIni, paramsIni] = query.mock.calls[0];
    expect(sqlIni).toMatch(/INSERT INTO tareas_programadas/);
    expect(sqlIni).toMatch(/ON DUPLICATE KEY UPDATE/);
    expect(paramsIni[0]).toBe('auto_activar');
    expect(paramsIni[1]).toBeInstanceOf(Date);
    const [sqlFin, paramsFin] = query.mock.calls[1];
    expect(sqlFin).toMatch(/UPDATE tareas_programadas/);
    expect(paramsFin[0]).toBeInstanceOf(Date);           // fin
    expect(paramsFin[1]).toBeGreaterThanOrEqual(0);      // duración
    expect(paramsFin[2]).toBeNull();                     // sin error
    expect(paramsFin[5]).toBe('auto_activar');
    // Fechas desde Node, nunca NOW()
    expect(query.mock.calls.some(([sql]) => /NOW\(\)|CURRENT_TIMESTAMP/.test(sql))).toBe(false);
  });

  it('sin el candado (lo tiene otro proceso): no ejecuta, no registra y devuelve la conexión', async () => {
    const conn = conexion({ candado: 0 });
    pool.getConnection.mockResolvedValue(conn);
    const fn = jest.fn();

    const res = await ejecutarTarea('auto_activar', fn);

    expect(res).toEqual({ ejecutada: false, motivo: 'candado' });
    expect(fn).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(sqlsConn(conn).some(s => s.includes('RELEASE_LOCK'))).toBe(false);
    expect(conn.release).toHaveBeenCalledTimes(1);
    expect(_enMarcha.size).toBe(0);
  });

  it('GET_LOCK devuelve NULL (error de MySQL): tampoco ejecuta', async () => {
    const conn = conexion({ candado: null });
    pool.getConnection.mockResolvedValue(conn);
    const fn = jest.fn();

    const res = await ejecutarTarea('retencion_asignaciones', fn);

    expect(res.ejecutada).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it('sin solape en el mismo proceso: la segunda pasada se salta mientras la primera sigue', async () => {
    pool.getConnection.mockImplementation(async () => conexion());
    let terminar;
    const lenta = jest.fn(() => new Promise((r) => { terminar = r; }));

    const primera = ejecutarTarea('limpieza_errores', lenta);
    // Deja avanzar la primera hasta que esté dentro de fn
    await new Promise(r => setImmediate(r));
    const segunda = await ejecutarTarea('limpieza_errores', lenta);

    expect(segunda).toEqual({ ejecutada: false, motivo: 'en_marcha' });
    expect(lenta).toHaveBeenCalledTimes(1);
    expect(pool.getConnection).toHaveBeenCalledTimes(1);

    terminar();
    expect(await primera).toEqual({ ejecutada: true });
    // Acabada la primera, la siguiente ya corre
    const tercera = await ejecutarTarea('limpieza_errores', jest.fn());
    expect(tercera).toEqual({ ejecutada: true });
  });

  it('tareas distintas no se bloquean entre sí', async () => {
    pool.getConnection.mockImplementation(async () => conexion());
    let terminar;
    const lenta = () => new Promise((r) => { terminar = r; });

    const a = ejecutarTarea('retencion_asignaciones', lenta);
    await new Promise(r => setImmediate(r));
    const b = await ejecutarTarea('auto_activar', jest.fn());

    expect(b).toEqual({ ejecutada: true });
    terminar();
    await a;
  });

  it('si la pasada lanza: no lanza, registra el error, suelta el candado y libera la tarea', async () => {
    const conn = conexion();
    pool.getConnection.mockResolvedValue(conn);

    const res = await ejecutarTarea('buzon_facturas', async () => { throw new Error('IMAP caído'); });

    expect(res).toEqual({ ejecutada: true, error: 'IMAP caído' });
    expect(sqlsConn(conn).some(s => s.includes('RELEASE_LOCK'))).toBe(true);
    expect(conn.release).toHaveBeenCalledTimes(1);
    const [, paramsFin] = query.mock.calls[1];
    expect(paramsFin[2]).toBe('IMAP caído');
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('IMAP caído'));
    expect(_enMarcha.size).toBe(0);
  });

  it('no consigue conexión para el candado: se salta la pasada sin lanzar', async () => {
    pool.getConnection.mockRejectedValue(new Error('pool agotado'));
    const fn = jest.fn();

    const res = await ejecutarTarea('auto_activar', fn);

    expect(res).toEqual({ ejecutada: false, motivo: 'sin_conexion' });
    expect(fn).not.toHaveBeenCalled();
    expect(_enMarcha.size).toBe(0);
  });

  it('falla el GET_LOCK: devuelve la conexión al pool y no ejecuta', async () => {
    const conn = conexion({ fallaGet: true });
    pool.getConnection.mockResolvedValue(conn);
    const fn = jest.fn();

    const res = await ejecutarTarea('auto_activar', fn);

    expect(res.motivo).toBe('sin_conexion');
    expect(fn).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  it('si no se puede soltar el candado, la conexión se destruye en vez de volver al pool', async () => {
    const conn = conexion({ fallaRelease: true });
    pool.getConnection.mockResolvedValue(conn);

    const res = await ejecutarTarea('auto_activar', jest.fn());

    expect(res).toEqual({ ejecutada: true });
    expect(conn.destroy).toHaveBeenCalledTimes(1);
    expect(conn.release).not.toHaveBeenCalled();
    expect(_enMarcha.size).toBe(0);
  });

  it('si el registro falla (tabla sin crear), la tarea corre igual', async () => {
    pool.getConnection.mockResolvedValue(conexion());
    query.mockRejectedValue(new Error("Table 'tareas_programadas' doesn't exist"));
    const fn = jest.fn();

    const res = await ejecutarTarea('auto_activar', fn);

    expect(res).toEqual({ ejecutada: true });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('programable devuelve una función sin argumentos que pasa por el envoltorio', async () => {
    pool.getConnection.mockResolvedValue(conexion());
    const fn = jest.fn();
    const tick = programable('auto_activar', fn);

    await expect(tick()).resolves.toEqual({ ejecutada: true });
    expect(fn).toHaveBeenCalledWith();
  });
});
