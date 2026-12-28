'use strict';

/**
 * Reglas para sacar nombre, email y teléfono del texto de un CV
 * (utils/extraccionCv.utils.js, §2.16). Todos los CV son inventados. Cuando la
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
    ['Protección Civil\nAna Beltrán Prueba', 'Ana Beltrán Prueba'],
    ['BOMBEROS VOLUNTARIOS\nPrimeros Auxilios\nPedro Gómez', 'Pedro Gómez'],
    ['Salud Vital Prueba\nSeguridad Privada', 'Salud Vital Prueba'],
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

describe('perfilDe', () => {
  it.each([
    ['Técnico en Emergencias Sanitarias (ciclo de grado medio)', 'tes'],
    ['Experiencia como TES en una empresa de ambulancias', 'tes'],
    ['Técnico/a de transporte sanitario', 'tes'],
    ['Conductor de ambulancia durante dos años', 'tes'],
    ['Grado en Enfermería. Experiencia en transporte sanitario', 'enfermeria'],
    ['Enfermera de urgencias extrahospitalarias', 'enfermeria'],
    ['Diplomado Universitario en Enfermería (DUE)', 'enfermeria'],
    ['Licenciado en Medicina y Cirugía. Coordinación con enfermeros y técnicos', 'medicina'],
    ['Médico de urgencias en emergencias sanitarias', 'medicina'],
    ['Médica especialista en medicina familiar', 'medicina'],
  ])('%s → %s', (texto, perfil) => {
    expect(u.perfilDe(texto)).toBe(perfil);
  });

  it('auxiliar de enfermería (TCAE) no es enfermería', () => {
    expect(u.perfilDe('Técnico en cuidados auxiliares de enfermería. TCAE en residencia')).toBeNull();
    expect(u.perfilDe('Auxiliar de enfermería')).toBeNull();
  });

  it('una mención suelta no basta: sin clasificar', () => {
    expect(u.perfilDe('Servicio médico en eventos. Experiencia en transporte sanitario')).toBeNull();
    expect(u.perfilDe('')).toBeNull();
    expect(u.perfilDe(null)).toBeNull();
  });

  it('con empate gana medicina, luego enfermería', () => {
    expect(u.perfilDe('Enfermero. TES')).toBe('enfermeria');
    expect(u.perfilDe('MIR. Enfermero')).toBe('medicina');
    expect(u.perfilDe('Facultativo')).toBeNull();   // suelto no basta
  });
});

describe('perfilDeCorreo', () => {
  it('el asunto basta con la palabra suelta', () => {
    expect(u.perfilDeCorreo('Candidatura TES', '')).toBe('tes');
    expect(u.perfilDeCorreo('CV enfermera', null)).toBe('enfermeria');
    expect(u.perfilDeCorreo('Currículum médico', '')).toBe('medicina');
  });
  it('el cuerpo, con las reglas del CV', () => {
    expect(u.perfilDeCorreo('Currículum', 'Soy técnico en emergencias sanitarias')).toBe('tes');
    expect(u.perfilDeCorreo('Currículum', 'Adjunto mi CV')).toBeNull();
  });
  it('«técnico» suelto en el asunto no es TES («técnico de mantenimiento»)', () => {
    expect(u.perfilDeCorreo('CV técnico de mantenimiento', '')).toBeNull();
    expect(u.perfilDeCorreo('Técnico informático', '')).toBeNull();
    expect(u.perfilDeCorreo('Candidatura técnico en emergencias', '')).toBe('tes');
  });

  it('«auxiliar de enfermería» en el asunto no es enfermería', () => {
    expect(u.perfilDeCorreo('CV auxiliar de enfermería', '')).toBeNull();
  });
});

describe('carnetDe', () => {
  it.each([
    ['Carnet de conducir B', [1, ['B']]],
    ['Permiso de conducción: B, C1 y D desde 2015', [1, ['B', 'C1', 'D']]],
    ['CARNET DE CONDUCIR B + E, BTP. VEHICULO PROPIO', [1, ['B+E', 'BTP']]],
    ['Carné tipo B y C+E', [1, ['B', 'C+E']]],
    ['Carnet: B. C/ Mayor 3', [1, ['B']]],
    ['Permiso de conducir: sí', [1, ['B']]],
    ['Carnet de conducir y vehículo propio', [1, ['B']]],
    ['Carnet de conducir\nIdiomas: inglés C1', [1, ['B']]],
    ['Carnet de conducir. BTP', [1, ['BTP']]],
    ['Permiso de conducir A2', [1, []]],
    ['Permiso de conducir: A y B', [1, ['B']]],
    ['Carnet de conducir B. Idiomas: inglés C1', [1, ['B']]],
    ['Carnet de conducir B y C1 desde 2015. Idiomas: inglés C1', [1, ['B', 'C1']]],
    ['Licencia de conducir D1+E', [1, ['D1+E']]],
    ['Dispongo de BTP', [1, ['BTP']]],
  ])('%s', (texto, [carnet, tipos]) => {
    expect(u.carnetDe(texto)).toEqual({ carnet, tipos });
  });

  it('dice que no tiene', () => {
    expect(u.carnetDe('Sin carnet de conducir')).toEqual({ carnet: 0, tipos: [] });
    expect(u.carnetDe('Carnet de conducir: no')).toEqual({ carnet: 0, tipos: [] });
    expect(u.carnetDe('No tengo carnet de conducir')).toEqual({ carnet: 0, tipos: [] });
  });

  it('un tipo que aún se está sacando no cuenta', () => {
    expect(u.carnetDe('Carnet B ( vehículo propio )\nCarnet C ( en progreso )')).toEqual({ carnet: 1, tipos: ['B'] });
    expect(u.carnetDe('Permiso de conducir B y C1 (en trámite)')).toEqual({ carnet: 1, tipos: ['B'] });
    expect(u.carnetDe('Carnet de conducir: B. C+E sacándomelo')).toEqual({ carnet: 1, tipos: ['B'] });
    expect(u.carnetDe('Carnet de conducir: en curso')).toEqual({ carnet: null, tipos: [] });
    expect(u.carnetDe('Carnet D obteniéndolo')).toEqual({ carnet: null, tipos: [] });
    expect(u.carnetDe('Carnet B. BTP (en curso)')).toEqual({ carnet: 1, tipos: ['B'] });
    expect(u.carnetDe('Carnet de conducir B en vigor')).toEqual({ carnet: 1, tipos: ['B'] });
  });

  it('los tipos pueden ir en la línea de abajo', () => {
    expect(u.carnetDe('Carnet de conducir:\nB y C1\nIdiomas')).toEqual({ carnet: 1, tipos: ['B', 'C1'] });
  });

  it('un texto hostil (rachas de espacios o saltos) no bloquea: lineal', () => {
    const hostiles = ['carnet' + ' '.repeat(19990) + 'x', 'carnet' + '\n'.repeat(19990) + 'x',
      'permiso' + ' '.repeat(9990) + ':' + ' '.repeat(9990), 'auxiliar' + ' '.repeat(19990) + 'x',
      'tecnico/a' + ' '.repeat(19990) + 'en', 'carnet: '.repeat(2500)];
    const t0 = Date.now();
    for (const t of hostiles) { u.carnetDe(t); u.perfilDe(t); u.perfilDeCorreo(t.slice(0, 500), t); }
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('no confunde niveles de idioma ni otros carnés', () => {
    expect(u.carnetDe('Inglés B1, francés C1')).toEqual({ carnet: null, tipos: [] });
    expect(u.carnetDe('Carnet de manipulador de alimentos')).toEqual({ carnet: null, tipos: [] });
    expect(u.carnetDe('')).toEqual({ carnet: null, tipos: [] });
  });
});

describe('carnetEscrito', () => {
  it.each([
    ['B, C1', { carnet: 1, tipos: ['B', 'C1'] }],
    ['b+e y btp', { carnet: 1, tipos: ['B+E', 'BTP'] }],
    ['no tiene', { carnet: 0, tipos: [] }],
    ['Ninguno', { carnet: 0, tipos: [] }],
    ['sí', { carnet: 1, tipos: [] }],
    ['patata', null],
    ['', null],
    [null, null],
  ])('%s', (valor, esperado) => {
    expect(u.carnetEscrito(valor)).toEqual(esperado);
  });
});

describe('elegirPerfilCarnet', () => {
  it('el CV manda y los tipos de varios CV se suman', () => {
    expect(u.elegirPerfilCarnet(['Técnico en emergencias sanitarias. Carnet B', 'Carnet de conducir C1'],
      { asunto: 'CV enfermera', cuerpo: 'Carnet D' })).toEqual({
      perfil: 'tes', perfil_origen: 'cv', carnet: 1, carnet_tipos: 'B,C1', carnet_origen: 'cv',
    });
  });
  it('si el CV no da nada, el correo', () => {
    expect(u.elegirPerfilCarnet(['Experiencia en hostelería'], { asunto: 'CV médico', cuerpo: 'Tengo carnet de conducir B' }))
      .toEqual({ perfil: 'medicina', perfil_origen: 'correo', carnet: 1, carnet_tipos: 'B', carnet_origen: 'correo' });
  });
  it('sin nada: sin clasificar y sin carnet', () => {
    expect(u.elegirPerfilCarnet([], {})).toEqual({
      perfil: null, perfil_origen: null, carnet: null, carnet_tipos: null, carnet_origen: null,
    });
  });
});
