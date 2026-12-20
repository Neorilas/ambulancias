'use strict';

/**
 * Reglas para sacar nombre, email y teléfono del texto de un CV
 * (utils/extraccionCv.utils.js, §2.15). Todos los CV son inventados. Cuando la
 * revisión semanal de `postulante_correcciones` ajuste una regla, el caso que
 * falló entra aquí.
 */

const u = require('../../../utils/extraccionCv.utils');

describe('emailDe', () => {
  it.each([
    ['Contacto: lucia.prueba@ejemplo.test | Madrid', 'lucia.prueba@ejemplo.test'],
    ['LUCIA.Prueba@Ejemplo.TEST.', 'lucia.prueba@ejemplo.test'],
    ['email: a_b+cv@mail.ejemplo.es tel 600', 'a_b+cv@mail.ejemplo.es'],
    ['sin correo aquí', null],
    ['', null],
    [null, null],
  ])('%j -> %j', (texto, esperado) => expect(u.emailDe(texto)).toBe(esperado));

  it('descarta la propia empresa y los portales, y coge el siguiente', () => {
    expect(u.emailDe('rrhh@vapss.net\nofertas@mail.infojobs.net\nluis@ejemplo.test')).toBe('luis@ejemplo.test');
    expect(u.emailDe('rrhh@vapss.net')).toBeNull();
  });

  it('descarta noreply y similares', () => {
    expect(u.emailDe('no-reply@ejemplo.test noreply+x@ejemplo.test luis@ejemplo.test')).toBe('luis@ejemplo.test');
    expect(u.emailDe('mailer-daemon@ejemplo.test')).toBeNull();
  });
});

describe('nombreDe', () => {
  it.each([
    ['María Peñalara Soto\nDirección: Calle Ejemplo 1\n600 11 22 33', 'María Peñalara Soto'],
    ['CURRICULUM VITAE\nDatos personales\nJOSÉ LUIS DE LA FUENTE\nluis@ejemplo.test', 'José Luis de la Fuente'],
    ['Currículum Vitae\n\nNombre: Carmen Ruiz Prueba\nTeléfono: 600 11 22 33', 'Carmen Ruiz Prueba'],
    ['CV\nPedro Gómez\nTécnico en Emergencias Sanitarias', 'Pedro Gómez'],
    ['Técnico de Emergencias Sanitarias\nAna Beltrán', 'Ana Beltrán'],
    ['Nombre y apellidos: Álvaro Núñez-Prueba', 'Álvaro Núñez-Prueba'],
  ])('%j -> %j', (texto, esperado) => expect(u.nombreDe(texto)).toBe(esperado));

  it.each([
    ['Curriculum Vitae\nExperiencia Laboral\nFormación Académica'],
    ['luis@ejemplo.test\n600 11 22 33\nhttps://www.ejemplo.test/luis'],
    ['Esta es una línea larga que describe muchas cosas sobre mí mismo'],
    ['Madrid'],
    ['12/03/1990\nCalle Ejemplo 12'],
    [''],
    [null],
  ])('sin candidato claro (%j) devuelve null', (texto) => expect(u.nombreDe(texto)).toBeNull());

  it('solo mira las primeras 15 líneas', () => {
    const relleno = Array.from({ length: 15 }, (_, i) => `linea ${i}`).join('\n');
    expect(u.nombreDe(`${relleno}\nPedro Gómez`)).toBeNull();
  });

  it('una línea de 2-5 palabras exige mayúscula inicial (menos «de/del/la…» en medio)', () => {
    expect(u.nombreDeLinea('luis gómez')).toBeNull();
    expect(u.nombreDeLinea('Luis de Prueba')).toBe('Luis de Prueba');
    expect(u.nombreDeLinea('de Luis')).toBeNull();
    expect(u.nombreDeLinea('Uno Dos Tres Cuatro Cinco Seis')).toBeNull();
  });
});

describe('datosDeCv y elegirDatos', () => {
  const CV = 'Lucía Prueba Ortega\nlucia@ejemplo.test\n+34 611 222 333\n';

  it('datosDeCv saca los tres', () => {
    expect(u.datosDeCv(CV)).toEqual({ nombre: 'Lucía Prueba Ortega', email: 'lucia@ejemplo.test', telefono: '+34 611 222 333' });
  });

  it('el CV manda y el correo es el respaldo, campo a campo', () => {
    const correo = { nombre: 'RRHH Ejemplo', email: 'rrhh-externo@ejemplo.test', telefono: '+34 600 000 000' };
    expect(u.elegirDatos([CV], correo)).toEqual({
      nombre: 'Lucía Prueba Ortega', email: 'lucia@ejemplo.test', telefono: '+34 611 222 333',
      nombre_origen: 'cv', email_origen: 'cv', telefono_origen: 'cv',
    });
    expect(u.elegirDatos(['Experiencia\nlucia@ejemplo.test'], correo)).toMatchObject({
      nombre: 'RRHH Ejemplo', nombre_origen: 'correo', email: 'lucia@ejemplo.test', email_origen: 'cv',
      telefono: '+34 600 000 000', telefono_origen: 'correo',
    });
  });

  it('con varios textos, el primero que da el dato manda', () => {
    const r = u.elegirDatos(['Carta de presentación\nSin datos', CV, 'Otra Persona Distinta\notro@ejemplo.test'], {});
    expect(r).toMatchObject({ nombre: 'Lucía Prueba Ortega', email: 'lucia@ejemplo.test' });
  });

  it('sin CV ni correo, null y sin origen', () => {
    expect(u.elegirDatos([], {})).toEqual({
      nombre: null, email: null, telefono: null, nombre_origen: null, email_origen: null, telefono_origen: null,
    });
  });
});
