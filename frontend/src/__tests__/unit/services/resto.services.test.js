// Funciones de servicios que los demás ficheros de esta carpeta no cubrían.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import api from '../../../services/api';
import { asignacionesService } from '../../../services/asignaciones.service';
import { vehiclesService } from '../../../services/vehicles.service';
import { facturasService } from '../../../services/facturas.service';
import { adminService } from '../../../services/admin.service';
import { usersService } from '../../../services/users.service';
import { authService } from '../../../services/auth.service';
import { flotaService } from '../../../services/flota.service';
import { trabajosService } from '../../../services/trabajos.service';
import { SUBIDA_FOTO_TIMEOUT_MS } from '../../../utils/subidaFotos.js';

vi.mock('../../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const ok = (data) => ({ data: { data } });

beforeEach(() => vi.resetAllMocks());

describe('asignaciones.service (resto)', () => {
  it.each([
    ['gasto', [3], 'get', '/asignaciones/3/gasto', undefined],
    ['medicacionDisponible', [3], 'get', '/asignaciones/3/medicacion-disponible', undefined],
    ['corregirTandaGasto', [3, 5, 'gasas'], 'put', '/asignaciones/3/gasto/tandas/5', [{ material: 'gasas' }]],
    ['quitarMedicacionGasto', [3, 9], 'delete', '/asignaciones/3/gasto/medicacion/9', undefined],
    ['productosRevision', [], 'get', '/asignaciones/revision-material/productos', undefined],
    ['registrarRevisionInicio', [3, { a: 1 }], 'post', '/asignaciones/3/revision-material', [{ a: 1 }]],
    ['registrarLlegada', [3], 'post', '/asignaciones/3/llegada', []],
    ['iniciarJornada', [3, 8], 'post', '/asignaciones/3/jornadas/8/inicio', []],
    ['crearIncidencia', [3, { t: 'x' }], 'post', '/asignaciones/3/incidencias', [{ t: 'x' }]],
  ])('%s', async (fn, args, metodo, url, resto) => {
    api[metodo].mockResolvedValue(ok('R'));
    expect(await asignacionesService[fn](...args)).toBe('R');
    if (resto === undefined) expect(api[metodo]).toHaveBeenCalledWith(url);
    else expect(api[metodo]).toHaveBeenCalledWith(url, ...resto);
  });

  it('registrarFinServicio manda null sin motivo y el motivo si lo hay', async () => {
    api.post.mockResolvedValue(ok('R'));
    await asignacionesService.registrarFinServicio(3);
    expect(api.post).toHaveBeenLastCalledWith('/asignaciones/3/fin-servicio', { motivo_fin: null });
    await asignacionesService.registrarFinServicio(3, 'acabó antes');
    expect(api.post).toHaveBeenLastCalledWith('/asignaciones/3/fin-servicio', { motivo_fin: 'acabó antes' });
  });

  it('finalizarJornada manda null sin motivo y el motivo si lo hay', async () => {
    api.post.mockResolvedValue(ok('R'));
    await asignacionesService.finalizarJornada(3, 8);
    expect(api.post).toHaveBeenLastCalledWith('/asignaciones/3/jornadas/8/fin', { motivo_fin: null });
    await asignacionesService.finalizarJornada(3, 8, 'cansancio');
    expect(api.post).toHaveBeenLastCalledWith('/asignaciones/3/jornadas/8/fin', { motivo_fin: 'cansancio' });
  });
});

describe('vehicles.service (resto)', () => {
  it('addIncidenciaComentario manda el comentario', async () => {
    api.post.mockResolvedValue(ok('R'));
    expect(await vehiclesService.addIncidenciaComentario(1, 2, 'hola')).toBe('R');
    expect(api.post).toHaveBeenCalledWith('/vehicles/1/incidencias/2/comentarios', { comentario: 'hola' });
  });

  it('listTarjetaTransporteProximas y listAlertas: 60 días por defecto', async () => {
    api.get.mockResolvedValue(ok([]));
    await vehiclesService.listTarjetaTransporteProximas();
    expect(api.get).toHaveBeenLastCalledWith('/vehicles/tarjeta-transporte/proximas', { params: { dias: 60 } });
    await vehiclesService.listTarjetaTransporteProximas(10);
    expect(api.get).toHaveBeenLastCalledWith('/vehicles/tarjeta-transporte/proximas', { params: { dias: 10 } });
    await vehiclesService.listAlertas();
    expect(api.get).toHaveBeenLastCalledWith('/vehicles/alertas', { params: { dias: 60 } });
    await vehiclesService.listAlertas(5);
    expect(api.get).toHaveBeenLastCalledWith('/vehicles/alertas', { params: { dias: 5 } });
  });
});

describe('facturas.service (resto)', () => {
  it('leer manda el fichero en un FormData con el timeout de subida', async () => {
    api.post.mockResolvedValue(ok({ con_texto: true }));
    const fichero = new File(['x'], 'f.pdf', { type: 'application/pdf' });
    expect(await facturasService.leer(fichero)).toEqual({ con_texto: true });
    const [url, fd, cfg] = api.post.mock.calls[0];
    expect(url).toBe('/facturas/leer');
    expect(fd.get('fichero')).toBe(fichero);
    expect(cfg).toEqual({ headers: { 'Content-Type': undefined }, timeout: SUBIDA_FOTO_TIMEOUT_MS });
  });

  it('leer con error: usa el mensaje del servidor, el del Blob o el de por defecto', async () => {
    const f = new File(['x'], 'f.pdf');
    api.post.mockRejectedValueOnce({ response: { status: 422, data: { message: 'ilegible' } } });
    await expect(facturasService.leer(f)).rejects.toMatchObject({ message: 'ilegible', status: 422 });

    api.post.mockRejectedValueOnce({ response: { status: 400,
      data: { text: () => Promise.resolve(JSON.stringify({ message: 'del blob' })) } } });
    await expect(facturasService.leer(f)).rejects.toThrow('del blob');

    api.post.mockRejectedValueOnce({ response: { status: 400, data: { text: () => Promise.resolve('no json') } } });
    await expect(facturasService.leer(f)).rejects.toThrow('No se pudo leer la factura');
  });
});

describe('admin.service (resto)', () => {
  it('listAuditUsers, listBackups e impersonar', async () => {
    api.get.mockResolvedValue(ok('R'));
    api.post.mockResolvedValue(ok('T'));
    expect(await adminService.listAuditUsers()).toBe('R');
    expect(api.get).toHaveBeenLastCalledWith('/admin/audit/users');
    expect(await adminService.listBackups()).toBe('R');
    expect(api.get).toHaveBeenLastCalledWith('/admin/backups');
    expect(await adminService.impersonar(9)).toBe('T');
    expect(api.post).toHaveBeenCalledWith('/admin/impersonar/9');
  });
});

describe('users, auth, flota y trabajos (resto)', () => {
  it('users.resetPassword: datos vacíos por defecto', async () => {
    api.post.mockResolvedValue(ok('R'));
    expect(await usersService.resetPassword(4)).toBe('R');
    expect(api.post).toHaveBeenLastCalledWith('/users/4/reset-password', {});
    await usersService.resetPassword(4, { password: 'x' });
    expect(api.post).toHaveBeenLastCalledWith('/users/4/reset-password', { password: 'x' });
  });

  it('auth.finImpersonacion llama y se traga el error', async () => {
    api.post.mockResolvedValueOnce({});
    await authService.finImpersonacion();
    expect(api.post).toHaveBeenCalledWith('/auth/impersonacion/fin');
    api.post.mockRejectedValueOnce(new Error('401'));
    await expect(authService.finImpersonacion()).resolves.toBeUndefined();
  });

  it('flota.getRecorrido', async () => {
    api.get.mockResolvedValue(ok({ estado: 'ok' }));
    expect(await flotaService.getRecorrido(12)).toEqual({ estado: 'ok' });
    expect(api.get).toHaveBeenCalledWith('/flota/recorrido/12');
  });

  it('trabajos.volverAProgramado', async () => {
    api.post.mockResolvedValue(ok({ estado: 'programado' }));
    expect(await trabajosService.volverAProgramado(5)).toEqual({ estado: 'programado' });
    expect(api.post).toHaveBeenCalledWith('/trabajos/5/volver-a-programado');
  });
});
