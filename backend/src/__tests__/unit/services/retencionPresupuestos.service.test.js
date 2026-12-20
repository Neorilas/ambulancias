'use strict';

/**
 * Retención de presupuestos y clientes (mapa §2.16 y §6.5): 2 meses.
 *
 * Con la BD simulada se comprueba QUÉ se pide a MySQL (qué estados se borran,
 * qué se anonimiza, con qué límite y por tandas); que el SQL haga lo que dice
 * lo prueba el recorrido en MySQL real de /verifica.
 */

const { query } = require('../../../config/database');
const logger = require('../../../utils/logger.utils');
const { purgarPresupuestos, haceMeses, limiteFecha, TANDA } = require('../../../services/retencionPresupuestos.service');

const AHORA = new Date('2026-12-20T10:00:00Z');

/** `respuestas`: affectedRows por fragmento de SQL, en el orden en que se piden (lista por fragmento). */
function montar(respuestas = {}) {
  const llamadas = [];
  query.mockReset();
  query.mockImplementation(async (sql, params) => {
    llamadas.push({ sql, params });
    for (const [fragmento, lista] of Object.entries(respuestas)) {
      if (sql.includes(fragmento)) return [{ affectedRows: lista.length ? lista.shift() : 0 }];
    }
    return [{ affectedRows: 0 }];
  });
  return llamadas;
}
const buscar = (llamadas, fragmento) => llamadas.filter(c => c.sql.includes(fragmento));

describe('fechas límite', () => {
  it('hoy menos 2 meses, también a final de mes', () => {
    expect(limiteFecha(2, new Date('2026-12-20T10:00:00Z'))).toBe('2026-10-20');
    expect(limiteFecha(2, new Date('2026-03-31T10:00:00Z'))).toBe('2026-01-31');
    expect(limiteFecha(2, new Date('2026-04-30T10:00:00Z'))).toBe('2026-02-28');
    expect(limiteFecha(2, new Date('2026-01-15T10:00:00Z'))).toBe('2025-11-15');
  });

  it('usa el día de España: a las 00:30 de allí ya es otro día', () => {
    // 2026-12-20 23:30 UTC = 21/12 00:30 en España
    expect(limiteFecha(2, new Date('2026-12-20T23:30:00Z'))).toBe('2026-10-21');
  });

  it('haceMeses en UTC: el 31 cae al último día del mes más corto', () => {
    expect(haceMeses(2, new Date('2026-12-31T00:00:00Z')).toISOString().slice(0, 10)).toBe('2026-10-31');
    expect(haceMeses(2, new Date('2026-04-30T00:00:00Z')).toISOString().slice(0, 10)).toBe('2026-02-28');
  });
});

describe('purgarPresupuestos', () => {
  beforeEach(() => { logger.info.mockClear(); logger.error.mockClear(); });

  it('borra borradores y enviados con la validez pasada y rechazados (la última de validez y rechazo)', async () => {
    const llamadas = montar({ 'DELETE FROM presupuestos': [3] });
    const r = await purgarPresupuestos(AHORA);
    expect(r.borrados).toBe(3);
    const borrado = buscar(llamadas, 'DELETE FROM presupuestos')[0];
    expect(borrado.sql).toContain("estado IN ('borrador', 'enviado') AND valido_hasta < ?");
    expect(borrado.sql).toContain("estado = 'rechazado' AND GREATEST(valido_hasta, COALESCE(DATE(cerrado_at), valido_hasta)) < ?");
    expect(borrado.params).toEqual(['2026-10-20', '2026-10-20']);
    // Nunca borra un aceptado
    expect(borrado.sql).not.toContain('aceptado');
  });

  it('borra por tandas de 500 mientras borre', async () => {
    const llamadas = montar({ 'DELETE FROM presupuestos': [TANDA, TANDA, 120] });
    const r = await purgarPresupuestos(AHORA);
    expect(r.borrados).toBe(2 * TANDA + 120);
    const borrados = buscar(llamadas, 'DELETE FROM presupuestos');
    expect(borrados).toHaveLength(3);
    expect(borrados[0].sql).toMatch(/LIMIT 500$/);
  });

  it('el aceptado se anonimiza (contacto, cargo, email y teléfono) y nunca se borra; el ya anonimizado no se vuelve a tocar', async () => {
    const llamadas = montar({ 'UPDATE presupuestos': [2] });
    const r = await purgarPresupuestos(AHORA);
    expect(r.anonimizados).toBe(2);
    const upd = buscar(llamadas, 'UPDATE presupuestos')[0];
    expect(upd.sql).toContain('cliente_contacto = NULL, cliente_cargo = NULL, cliente_email = NULL, cliente_telefono = NULL');
    expect(upd.sql).toContain("estado = 'aceptado' AND anonimizado_at IS NULL");
    expect(upd.sql).toContain('GREATEST(valido_hasta, COALESCE(servicio_fecha_fin, servicio_fecha, valido_hasta)) < ?');
    expect(upd.params).toEqual([AHORA, '2026-10-20']);
  });

  it('la ficha sin presupuestos se borra y la que tiene se anonimiza, con el instante límite en UTC', async () => {
    const llamadas = montar({ 'DELETE FROM clientes': [4], 'UPDATE clientes': [5] });
    const r = await purgarPresupuestos(AHORA);
    expect(r.clientes_borrados).toBe(4);
    expect(r.clientes_anonimizados).toBe(5);
    const borrar = buscar(llamadas, 'DELETE FROM clientes')[0];
    expect(borrar.sql).toContain('NOT EXISTS (SELECT 1 FROM presupuestos p WHERE p.cliente_id = clientes.id)');
    expect(borrar.sql).toContain('COALESCE(ultimo_uso_at, created_at) < ?');
    expect(borrar.params[0].toISOString()).toBe('2026-10-20T10:00:00.000Z');
    const anonimizar = buscar(llamadas, 'UPDATE clientes')[0];
    expect(anonimizar.sql).toContain('contacto = NULL, cargo = NULL, email = NULL, telefono = NULL');
    expect(anonimizar.sql).toContain('EXISTS (SELECT 1 FROM presupuestos p WHERE p.cliente_id = clientes.id)');
    expect(anonimizar.sql).toContain('anonimizado_at IS NULL');
    expect(anonimizar.params[1].toISOString()).toBe('2026-10-20T10:00:00.000Z');
    // Razón social, documento, dirección y web se quedan
    expect(anonimizar.sql).not.toMatch(/razon_social\s*=|documento\s*=|direccion\s*=|web\s*=/);
  });

  it('la ficha usada hace poco queda intacta: el límite va en la consulta, no hay nada más que borrar', async () => {
    const llamadas = montar();
    const r = await purgarPresupuestos(AHORA);
    expect(r).toEqual({ borrados: 0, anonimizados: 0, clientes_borrados: 0, clientes_anonimizados: 0 });
    expect(logger.info).not.toHaveBeenCalled();
    expect(buscar(llamadas, 'clientes').every(c => c.sql.includes('< ?'))).toBe(true);
  });

  it('deja una línea en el log, con recuentos y sin datos personales', async () => {
    montar({ 'DELETE FROM presupuestos': [1], 'UPDATE presupuestos': [2] });
    await purgarPresupuestos(AHORA);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info.mock.calls[0][0]).toMatch(/1 borrados, 2 aceptados anonimizados/);
  });

  it('no lanza nunca: un fallo de la BD queda en el log y devuelve ceros', async () => {
    query.mockReset();
    query.mockRejectedValue(new Error('se cayó la BD'));
    const r = await purgarPresupuestos(AHORA);
    expect(r).toMatchObject({ borrados: 0, anonimizados: 0, error: 'se cayó la BD' });
    expect(logger.error).toHaveBeenCalled();
  });

  it('sin argumentos usa la hora actual', async () => {
    montar();
    await expect(purgarPresupuestos()).resolves.toMatchObject({ borrados: 0 });
  });
});
