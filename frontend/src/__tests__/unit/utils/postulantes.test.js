import { describe, it, expect } from 'vitest';
import { nombreDescargaCv, haceCuanto, textoAdjuntosDescartados, POSTULANTE_ESTADO_COLORS, POSTULANTE_PERFIL_COLORS, etiquetasCarnet, carnetComoTexto } from '../../../utils/postulantes.js';
import { POSTULANTE_ESTADOS, POSTULANTE_PERFILES } from '../../../utils/constants.js';

describe('utils/postulantes', () => {
  it('nombreDescargaCv: el mismo que el del backend, solo con caracteres seguros', () => {
    expect(nombreDescargaCv({ id: 7, nombre: 'María Peñalara "x"/..' }, { tipo: 'pdf' })).toBe('CV_Maria_Penalara_x_7.pdf');
    expect(nombreDescargaCv({ id: 8, nombre: '***', email: 'a@b.es' }, { tipo: 'docx' })).toBe('CV_a_b.es_8.docx');
    expect(nombreDescargaCv({ id: 9, nombre: '' }, { tipo: 'zip' })).toBe('CV_postulante_9.bin');
  });

  it('cada estado tiene su color', () => {
    expect(Object.keys(POSTULANTE_ESTADO_COLORS)).toEqual(POSTULANTE_ESTADOS);
  });

  it('haceCuanto: ahora, minutos, horas o la fecha', () => {
    const ahora = new Date('2026-12-20T12:00:00Z').getTime();
    expect(haceCuanto('2026-12-20T11:59:50Z', ahora)).toBe('ahora mismo');
    expect(haceCuanto('2026-12-20T11:55:00Z', ahora)).toBe('hace 5 min');
    expect(haceCuanto('2026-12-20T09:00:00Z', ahora)).toBe('hace 3 h');
    expect(haceCuanto('2026-12-10T09:00:00Z', ahora)).toMatch(/^10\/12/);
    expect(haceCuanto('no es una fecha', ahora)).toBe('');
  });

  it('textoAdjuntosDescartados: singular, plural y vacío', () => {
    expect(textoAdjuntosDescartados(0)).toBe('');
    expect(textoAdjuntosDescartados(1)).toBe('1 adjunto no admitido (solo PDF, DOC o DOCX de hasta 10 MB)');
    expect(textoAdjuntosDescartados(3)).toMatch(/^3 adjuntos no admitidos/);
  });

  it('cada perfil tiene su color', () => {
    expect(Object.keys(POSTULANTE_PERFIL_COLORS)).toEqual(POSTULANTE_PERFILES);
  });

  it('etiquetasCarnet y carnetComoTexto', () => {
    expect(etiquetasCarnet({ carnet: null })).toEqual([]);
    expect(etiquetasCarnet({})).toEqual([]);
    expect(etiquetasCarnet({ carnet: 0 })).toEqual(['Sin carnet']);
    expect(etiquetasCarnet({ carnet: 1, carnet_tipos: null })).toEqual(['Carnet']);
    expect(etiquetasCarnet({ carnet: 1, carnet_tipos: 'B, C1' })).toEqual(['B', 'C1']);
    expect(carnetComoTexto({ carnet: null })).toBe('');
    expect(carnetComoTexto({ carnet: 0 })).toBe('no');
    expect(carnetComoTexto({ carnet: 1 })).toBe('sí');
    expect(carnetComoTexto({ carnet: 1, carnet_tipos: 'B,BTP' })).toBe('B,BTP');
  });
});
