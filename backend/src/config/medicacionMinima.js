/**
 * config/medicacionMinima.js
 * Dotación mínima de medicación de una UVI (hoja 2026), en el orden de la hoja.
 * Solo la usa la migración v60_medicacion para sembrar el catálogo
 * `medicamentos`; a partir de ahí manda la tabla (MAPA_CODIGO.md §2.13).
 *
 * «1 BLISTER» de la hoja = tipo `blister`, cantidad 1 (decisión 2 del usuario).
 * Nombres corregidos: URBASON 20MG, FLUMAZENILO, OMEPRAZOL (decisión 4).
 * Un mismo nombre puede salir con dos tipos (NOLOTIL inyectable y blíster):
 * son dos medicamentos.
 */

'use strict';

const DOTACION_MINIMA_UVI_2026 = [
  { nombre: 'AGUA ESTERIL', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'ADIRO', tipo_dosis: 'pastillas', minimo: 1 },
  { nombre: 'ALEUDRINA', tipo_dosis: 'inyectable', minimo: 1 },
  { nombre: 'AMIODARONA', tipo_dosis: 'inyectable', minimo: 4 },
  { nombre: 'ATROPINA', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'ADRENALINA', tipo_dosis: 'inyectable', minimo: 7 },
  { nombre: 'ATROVENT', tipo_dosis: 'nebulizacion', minimo: 5 },
  { nombre: 'ACTRAPID NEVERA', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'BUSCAPINA', tipo_dosis: 'inyectable', minimo: 8 },
  { nombre: 'BENERVA', tipo_dosis: 'inyectable', minimo: 8 },
  { nombre: 'DOBUTAMINA', tipo_dosis: 'inyectable', minimo: 1 },
  { nombre: 'DOPAMINA', tipo_dosis: 'inyectable', minimo: 1 },
  { nombre: 'DIGOXINA', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'DIAZEPAM 5MG', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'DIAZEPAM 10MG', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'ENANTIUM', tipo_dosis: 'inyectable', minimo: 8 },
  { nombre: 'ENANTIUM', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'FLUMAZENILO', tipo_dosis: 'inyectable', minimo: 4 },
  { nombre: 'GLUCOCEMIN', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'GLUCAGON NEVERA', tipo_dosis: 'inyectable', minimo: 1 },
  { nombre: 'IBUPROFENO', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'LABETALOL', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'MORFINA 10 MG', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'MIDAZOLAM', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'MANIDON', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'MEPIVACAINA O LIDOCAINA', tipo_dosis: 'inyectable', minimo: 8 },
  { nombre: 'NALOXONA', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'NORADRENALINA', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'NOLOTIL', tipo_dosis: 'inyectable', minimo: 8 },
  { nombre: 'NOLOTIL', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'NITROGLICERINA', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'OMEPRAZOL', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'PRIMPERAN', tipo_dosis: 'inyectable', minimo: 8 },
  { nombre: 'PARACETAMOL', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'PARACETAMOL SUERO', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'POLARAMINE', tipo_dosis: 'blister', minimo: 1 },
  { nombre: 'POLARAMINE', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'ROCURONIO', tipo_dosis: 'inyectable', minimo: 3 },
  { nombre: 'SUERO FISIOLOGICO MONODOSIS', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'SALBUTAMOL AEROSOL', tipo_dosis: 'nebulizacion', minimo: 1 },
  { nombre: 'SALBUTAMOL PARENTERAL', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'SEGURIL', tipo_dosis: 'inyectable', minimo: 2 },
  { nombre: 'TRINISPRAY', tipo_dosis: 'botes', minimo: 1 },
  { nombre: 'URBASON 20MG', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'URBASON 40MG', tipo_dosis: 'inyectable', minimo: 5 },
  { nombre: 'VALIUM', tipo_dosis: 'inyectable', minimo: 5 },
];

module.exports = { DOTACION_MINIMA_UVI_2026 };
