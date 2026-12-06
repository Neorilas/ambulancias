import { describe, it, expect } from 'vitest';
import {
  contadorChat, esAdministracion, etiquetaDia, agruparPorDia, unirMensajes, ultimoId,
  vistaPrevia, textoDestinatarios, destinatariosDifusion, candidatosChat, claveConversacion,
} from '../../../utils/chat.js';

describe('utils/chat', () => {
  it('contadorChat: nada con 0, «99+» por encima', () => {
    expect(contadorChat(0)).toBe('');
    expect(contadorChat(undefined)).toBe('');
    expect(contadorChat(7)).toBe('7');
    expect(contadorChat(99)).toBe('99');
    expect(contadorChat(100)).toBe('99+');
  });

  it('esAdministracion: administrador, gestor y superadmin; el resto no', () => {
    expect(esAdministracion(['gestor'])).toBe(true);
    expect(esAdministracion(['tecnico', 'administrador'])).toBe(true);
    expect(esAdministracion(['superadmin'])).toBe(true);
    expect(esAdministracion(['tecnico', 'medico'])).toBe(false);
    expect(esAdministracion([])).toBe(false);
    expect(esAdministracion(undefined)).toBe(false);
  });

  it('etiquetaDia: Hoy, Ayer o la fecha', () => {
    expect(etiquetaDia('2026-12-06', '2026-12-06')).toBe('Hoy');
    expect(etiquetaDia('2026-12-05', '2026-12-06')).toBe('Ayer');
    expect(etiquetaDia('2026-12-01', '2026-12-06')).toBe('01/12/2026');
    expect(etiquetaDia('', '2026-12-06')).toBe('');
  });

  it('agruparPorDia: por día español, no por el UTC (23:30 UTC ya es el día siguiente en España)', () => {
    const ms = [
      { id: 1, created_at: '2026-12-04T10:00:00Z' },
      { id: 2, created_at: '2026-12-04T22:59:00Z' },   // 23:59 en España: sigue el 4
      { id: 3, created_at: '2026-12-04T23:30:00Z' },   // 00:30 del 5 en España
      { id: 4, created_at: '2026-12-06T09:00:00Z' },
    ];
    const g = agruparPorDia(ms, '2026-12-06');
    expect(g.map(x => x.dia)).toEqual(['2026-12-04', '2026-12-05', '2026-12-06']);
    expect(g.map(x => x.etiqueta)).toEqual(['04/12/2026', 'Ayer', 'Hoy']);
    expect(g[0].mensajes.map(m => m.id)).toEqual([1, 2]);
    expect(agruparPorDia(null)).toEqual([]);
  });

  it('unirMensajes: sin repetir y por id', () => {
    const r = unirMensajes([{ id: 3 }, { id: 5 }], [{ id: 4 }, { id: 5, texto: 'nuevo' }, { id: 1 }]);
    expect(r.map(m => m.id)).toEqual([1, 3, 4, 5]);
    expect(r[3].texto).toBe('nuevo');
  });

  it('ultimoId', () => {
    expect(ultimoId([{ id: 2 }, { id: 9 }])).toBe(9);
    expect(ultimoId([])).toBe(0);
    expect(ultimoId(undefined)).toBe(0);
  });

  it('vistaPrevia: una línea y recortada', () => {
    expect(vistaPrevia('hola\n\n  qué   tal')).toBe('hola qué tal');
    const v = vistaPrevia('a'.repeat(100), 10);
    expect(v).toHaveLength(10);
    expect(v.endsWith('…')).toBe(true);
    expect(vistaPrevia(null)).toBe('');
  });

  it('textoDestinatarios: singular y plural', () => {
    expect(textoDestinatarios(1)).toBe('Le llegará a 1 persona');
    expect(textoDestinatarios(92)).toBe('Le llegará a 92 personas');
    expect(textoDestinatarios(null)).toBe('');
  });

  const us = [
    { id: 1, activo: true, roles: [] },
    { id: 2, activo: true, roles: ['tecnico'] },
    { id: 3, activo: false, roles: ['tecnico'] },
    { id: 4, activo: true, roles: ['gestor'] },
    { id: 5, activo: true, roles: ['tecnico', 'administrador'] },
    { id: 6, activo: true },
  ];

  it('destinatariosDifusion: todos los activos (también Administración) menos quien la manda', () => {
    expect(destinatariosDifusion(us, 4).map(u => u.id)).toEqual([1, 2, 5, 6]);
  });

  it('candidatosChat: activos menos uno mismo, marcando a los de Administración', () => {
    const c = candidatosChat(us, 5);
    expect(c.map(u => [u.id, u.administracion])).toEqual([[1, false], [2, false], [4, true], [6, false]]);
  });

  it('claveConversacion: distingue las que aún no existen', () => {
    expect(claveConversacion({ conversacion_id: 4 })).toBe('c4');
    expect(claveConversacion({ tipo: 'trabajo', trabajo_id: 9, conversacion_id: null })).toBe('t9');
    expect(claveConversacion({ tipo: 'administracion', empleado_id: 3, conversacion_id: null })).toBe('e3');
    expect(claveConversacion({ tipo: 'administracion', conversacion_id: null })).toBe('epropia');
  });
});
