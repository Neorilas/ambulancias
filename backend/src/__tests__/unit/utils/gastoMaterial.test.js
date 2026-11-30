'use strict';

/**
 * Tests de utils/gastoMaterial.js: ¿un cierre gastó material?
 *
 * Los textos son respuestas reales del campo «Material utilizado» de los
 * cierres (PRO, 2026-11-30), tal como las escribió el personal, faltas
 * incluidas. Ante la duda el criterio es «gasto»: un aviso de más cuesta un
 * clic; uno de menos, una ambulancia sin material.
 */

const { huboGastoMaterial, trozos } = require('../../../utils/gastoMaterial');

describe('huboGastoMaterial', () => {
  it.each([
    'Sin gasto de material', // el «No» del cierre desde la v7.2.1
    'Sin gasto de material.',
    'Sin gasto de materia.',
    'Sin gasto', 'Sin gastos', 'Sin gastos material', 'Sin gastos de material',
    'Sin material', 'SIN MATERIAL', 'Sin material gastado',
    'Nada', 'No', '.', '-', 'To ok', 'O material',
    'Ningún gasto',
    'No se usa material', 'No hemos usado nada', 'No se ha utilizado nada',
    'Material gastado 0',
    'No sé ha hecho ninguna asistencia. No hay que reponer',
    'Ni guna asistencia no hay que reponer',
    '0 asistencias / 0 traslados. No material utilizado',
    '1 translado, 0 material',
    '0 material \n0 asistencias',
    '0 asistencia.\n\n0 material.',
    '0 material \n* vehículo repostado',
    'No se gasta material, 0 traslados',
    'Sin gastos, 1 translado',
    'Sin gastos, se hace revisión y se deja la hoja en el casillero',
    'Sin gastos de material.\nSe realiza limpieza, desinfección y revisión de material fungible',
    '0 pacientes', '0 atenciones', 'No asistencias', '1 translado',
    '0 asistencia.\n\n0 material.\n\nNo se abrebre el botiquín rojo se queda en la UVI 1 + hoja',
  ])('sin gasto: %j', (texto) => {
    expect(huboGastoMaterial(texto)).toBe(false);
  });

  it.each([
    '10 gasas',
    '1 pastilla polaramine',
    '1 × Paracetamol 1g (Pastillas)',
    'Una lanceta y 1 tira de gluco, 1 nolotil del botiquin',
    'Funda camilla desechable',
    'Gasas no estériles; Suero fisiológico; Clorexhidrina acuosa.',
    'Oxigeno de la bala',
    'Grapadora',
    // Un recuento sin gasto delante no tapa el material de debajo
    '32 asistencias\nMaterial:\nPASTILLERO:\n1 Paracetamol 11/2029',
    '1 asistencia leve\n\nMaterial :\n1 apósito pequeño UVI 1\nGasas y suero limpieza',
    'DIA 12\n0 asistencias \n0 material \n\nDIA 13\n1 asistencia leve\nMaterial :\n1 lanceta y tira',
    // «Sin gastos» pero falta algo: que lo vea administración
    'Sin gastos, reviso medicación y falta paracetamol suero',
    'Material sin reponer',
    // Empieza como un comentario sin material, pero sigue con gasto
    'Se hace limpieza y se gastó 1 suero',
    'Revisión del botiquín: falta 1 suero y gasas',
    'Se realiza la desinfección con 2 botes de alcohol',
    'No se abre el botiquín pero se gastaron guantes',
    // «No hay material» suele decir que falta
    'Se acabó el oxígeno y no hay material',
    // No dice qué se gastó: ante la duda, gasto
    'Escrito por chat.',
    'Enviado por privado',
  ])('con gasto: %j', (texto) => {
    expect(huboGastoMaterial(texto)).toBe(true);
  });

  it('con productos del almacén siempre hay gasto, diga lo que diga el texto', () => {
    expect(huboGastoMaterial('Sin gasto de material', 1)).toBe(true);
    expect(huboGastoMaterial('', 2)).toBe(true);
  });

  it('sin texto ni productos, sin gasto', () => {
    expect(huboGastoMaterial(null)).toBe(false);
    expect(huboGastoMaterial('   ')).toBe(false);
  });

  it('parte por líneas, puntos, comas y punto y coma, sin tildes ni mayúsculas', () => {
    expect(trozos('Gasas; Suero.\nCLORHEXIDINA, Apósito')).toEqual(['gasas', 'suero', 'clorhexidina', 'aposito']);
  });
});
