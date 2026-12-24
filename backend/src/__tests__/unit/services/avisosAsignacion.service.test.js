'use strict';

/**
 * Tests de services/avisosAsignacion.service.js
 *
 * Aquí solo se comprueba QUÉ se le pide a push.service: el texto, el tag y a
 * quién se excluye. El envío en sí tiene sus propios tests.
 */

jest.mock('../../../services/push.service', () => ({
  notificarAdmins:   jest.fn(),
  notificarUsuarios: jest.fn(),
}));

const push   = require('../../../services/push.service');
const avisos = require('../../../services/avisosAsignacion.service');

const ASIGNACION = {
  id: 12,
  user_id: 7,
  vehiculo_alias: 'Alfa 1',
  matricula: '9864JSF',
  responsable_nombre: 'Juan López',
};

// Una jornada (v39): el 21/10 de 10:00 a 20:00 en hora española
const JORNADA = { id: 300, inicio: new Date('2026-10-21T08:00:00Z'), fin: new Date('2026-10-21T18:00:00Z') };

describe('avisosAsignacion.service', () => {
  describe('jornadas por día (v39)', () => {
    beforeEach(() => {
      push.notificarAdmins.mockReset();
      push.notificarAdmins.mockResolvedValue({ enviados: 1, borrados: 0, fallidos: 0 });
    });

    it('nombran el día y la hora de la jornada y llevan un tag por jornada', async () => {
      await avisos.avisarInicioJornada(ASIGNACION, JORNADA);
      await avisos.avisarFinJornada(ASIGNACION, JORNADA);
      const [ini, fin] = push.notificarAdmins.mock.calls.map(c => c[0]);
      expect(ini.titulo).toContain('inicio de jornada');
      expect(ini.cuerpo).toContain('jornada del 21/10 10:00');
      expect(fin.titulo).toContain('fin de jornada');
      expect([ini.tag, fin.tag]).toEqual(['asig-12-jornada-300-inicio', 'asig-12-jornada-300-fin']);
    });

    it('la jornada sin iniciar va urgente, con su propio tag', async () => {
      await avisos.avisarJornadaSinIniciar(ASIGNACION, JORNADA, { minutos: 30 });
      const [aviso] = push.notificarAdmins.mock.calls[0];
      expect(aviso).toMatchObject({ prioridad: 'alta', tag: 'asig-12-jornada-300-sin-iniciar', excluirUserId: 7 });
      expect(aviso.titulo).toContain('URGENTE');
      expect(aviso.cuerpo).toContain('jornada del 21/10 10:00');
      expect(aviso.cuerpo).toContain('30 min');
    });
  });

  beforeEach(() => {
    push.notificarAdmins.mockReset();
    push.notificarAdmins.mockResolvedValue({ enviados: 1, borrados: 0, fallidos: 0 });
  });

  describe('a quién se avisa', () => {
    it.each([
      ['activada',   () => avisos.avisarAsignacionActivada(ASIGNACION)],
      ['fotos',      () => avisos.avisarFotosInicioCompletas(ASIGNACION)],
      ['llegada',    () => avisos.avisarLlegadaEvento(ASIGNACION)],
      ['fin evento', () => avisos.avisarFinEvento(ASIGNACION)],
      ['inicio de jornada', () => avisos.avisarInicioJornada(ASIGNACION, JORNADA)],
      ['fin de jornada', () => avisos.avisarFinJornada(ASIGNACION, JORNADA)],
      ['sin iniciar', () => avisos.avisarAsignacionSinIniciar(ASIGNACION, { minutos: 30 })],
      ['finalizada', () => avisos.avisarAsignacionFinalizada(ASIGNACION, { km_fin: 1000 })],
    ])('el aviso de %s excluye al responsable de la asignación', async (_nombre, disparar) => {
      await disparar();
      expect(push.notificarAdmins).toHaveBeenCalledWith(
        expect.objectContaining({ excluirUserId: 7 })
      );
    });

    it('cada evento lleva su propio tag para no pisarse entre ellos', async () => {
      await avisos.avisarAsignacionActivada(ASIGNACION);
      await avisos.avisarFotosInicioCompletas(ASIGNACION);
      await avisos.avisarLlegadaEvento(ASIGNACION);
      await avisos.avisarFinEvento(ASIGNACION);
      await avisos.avisarAsignacionSinIniciar(ASIGNACION, { minutos: 30 });
      await avisos.avisarAsignacionFinalizada(ASIGNACION);

      const tags = push.notificarAdmins.mock.calls.map(c => c[0].tag);
      expect(tags).toEqual([
        'asig-12-activada',
        'asig-12-fotos-inicio',
        'asig-12-llegada',
        'asig-12-fin-evento',
        'asig-12-sin-iniciar',
        'asig-12-finalizada',
      ]);
      expect(new Set(tags).size).toBe(6);
    });

    it('el aviso abre la asignación concreta, no el listado a secas', async () => {
      await avisos.avisarAsignacionActivada(ASIGNACION);
      expect(push.notificarAdmins.mock.calls[0][0].url).toBe('/asignaciones?id=12');
    });
  });

  describe('cómo se nombra al vehículo', () => {
    it('manda el alias: el personal identifica la ambulancia por su nombre', () => {
      expect(avisos.etiquetaVehiculo(ASIGNACION)).toBe('Alfa 1');
    });

    it('sin alias cae a la matrícula', () => {
      expect(avisos.etiquetaVehiculo({ matricula: '9864JSF' })).toBe('9864JSF');
    });

    it('sin ninguno de los dos no deja el aviso con un hueco', () => {
      expect(avisos.etiquetaVehiculo({})).toBe('Vehículo sin identificar');
    });
  });

  describe('texto del aviso de finalización', () => {
    it('con las fotos de fin omitidas dice «sin fotos de fin»', async () => {
      await avisos.avisarAsignacionFinalizada(ASIGNACION, { km_fin: 1000, sinFotosFin: true });
      const { cuerpo } = push.notificarAdmins.mock.calls[0][0];
      expect(cuerpo).toContain('sin fotos de fin');
      expect(cuerpo).not.toContain('con fotos');
    });

    it('incluye los km cuando el técnico los ha anotado', async () => {
      await avisos.avisarAsignacionFinalizada(ASIGNACION, { km_fin: 125430 });
      const { titulo, cuerpo } = push.notificarAdmins.mock.calls[0][0];
      expect(titulo).toContain('Alfa 1');
      expect(cuerpo).toContain('Juan López');
      expect(cuerpo).toMatch(/125\.430 km/);
    });

    it.each([
      ['null',      null],
      ['undefined', undefined],
      ['vacío',     ''],
    ])('no inventa «0 km» cuando km_fin viene %s', async (_caso, km_fin) => {
      await avisos.avisarAsignacionFinalizada(ASIGNACION, { km_fin });
      expect(push.notificarAdmins.mock.calls[0][0].cuerpo).not.toMatch(/km/);
    });

    it('sin segundo argumento tampoco falla', async () => {
      await avisos.avisarAsignacionFinalizada(ASIGNACION);
      expect(push.notificarAdmins).toHaveBeenCalled();
    });

    it('con eventos sin marcar (v61) añade qué falta y cambia el título, con el mismo tag', async () => {
      await avisos.avisarAsignacionFinalizada(ASIGNACION, { km_fin: 1000, eventosIncompletos: [
        { trabajo: 'TRB-0123', nombre: 'A', falta: 'inicio' },
        { trabajo: 'TRB-0124', nombre: 'B', falta: 'fin' },
      ] });
      const { titulo, cuerpo, tag } = push.notificarAdmins.mock.calls[0][0];
      expect(titulo).toBe('Alfa 1 · asignación finalizada con eventos sin marcar');
      expect(cuerpo).toContain('Sin evento completo en TRB-0123 (falta «Inicio evento/servicio»), TRB-0124 (falta «Fin evento/servicio»).');
      expect(tag).toBe('asig-12-finalizada');
    });

    it('sin eventos incompletos el texto es el de siempre', async () => {
      await avisos.avisarAsignacionFinalizada(ASIGNACION, { eventosIncompletos: [] });
      const { titulo, cuerpo } = push.notificarAdmins.mock.calls[0][0];
      expect(titulo).toBe('Alfa 1 · asignación finalizada');
      expect(cuerpo).not.toMatch(/Sin evento completo/);
    });
  });

  describe('texto de los avisos del evento', () => {
    it('la llegada dice el vehículo y el responsable', async () => {
      await avisos.avisarLlegadaEvento(ASIGNACION);
      const { titulo, cuerpo, url } = push.notificarAdmins.mock.calls[0][0];
      expect(titulo).toBe('Alfa 1 · inicio evento/servicio');
      expect(cuerpo).toBe('Juan López ha llegado al evento/servicio.');
      expect(url).toBe('/asignaciones?id=12');
    });

    it('el fin del evento/servicio no se confunde con el cierre de la asignación', async () => {
      await avisos.avisarFinEvento(ASIGNACION);
      await avisos.avisarAsignacionFinalizada(ASIGNACION);
      const [fin, cierre] = push.notificarAdmins.mock.calls.map(c => c[0]);
      expect(fin.titulo).toBe('Alfa 1 · fin evento/servicio');
      expect(fin.cuerpo).toBe('Juan López ha terminado en el evento/servicio y vuelve a base.');
      expect(fin.titulo).not.toBe(cierre.titulo);
    });
  });

  describe('texto del aviso de asignación sin iniciar', () => {
    it('dice el vehículo, el responsable y cuánto se ha pasado de la hora', async () => {
      await avisos.avisarAsignacionSinIniciar(ASIGNACION, { minutos: 30 });
      const { titulo, cuerpo } = push.notificarAdmins.mock.calls[0][0];
      expect(titulo).toBe('URGENTE · Alfa 1 sin iniciar');
      expect(cuerpo).toBe(
        'Juan López no ha iniciado la asignación y ya han pasado 30 min de la hora prevista.'
      );
    });
  });

  describe('prioridad', () => {
    it('solo el de «sin iniciar» va como urgente', async () => {
      await avisos.avisarAsignacionActivada(ASIGNACION);
      await avisos.avisarFotosInicioCompletas(ASIGNACION);
      await avisos.avisarAsignacionSinIniciar(ASIGNACION, { minutos: 15 });
      await avisos.avisarAsignacionFinalizada(ASIGNACION);

      const prioridades = push.notificarAdmins.mock.calls.map(c => c[0].prioridad);
      expect(prioridades).toEqual([undefined, undefined, 'alta', undefined]);
    });
  });

  describe('robustez', () => {
    it('un fallo del servicio de push no se propaga', async () => {
      push.notificarAdmins.mockRejectedValueOnce(new Error('se cayó todo'));
      await expect(avisos.avisarAsignacionActivada(ASIGNACION))
        .resolves.toMatchObject({ enviados: 0, omitido: 'error' });
    });

    it('sin nombre del responsable el aviso sigue siendo legible', async () => {
      await avisos.avisarAsignacionActivada({ id: 1, user_id: 2, matricula: 'X' });
      expect(push.notificarAdmins.mock.calls[0][0].cuerpo).toContain('Sin responsable');
    });
  });

  // ── Nuevo servicio: a los miembros, no a los admins ─────
  describe('avisarAsignacionNueva', () => {
    // 2026-09-26 06:00 UTC = 08:00 en España (horario de verano).
    const EQUIPO = {
      ...ASIGNACION,
      fecha_inicio: new Date('2026-09-26T06:00:00Z'),
      responsables: [{ id: 7, nombre: 'Juan', apellidos: 'López' }, { id: 8, nombre: 'Ana', apellidos: 'Ruiz' }],
      personal:     [{ id: 9, nombre: 'Luis', apellidos: 'Gil' }],
    };

    beforeEach(() => {
      push.notificarUsuarios.mockReset();
      push.notificarUsuarios.mockResolvedValue({ enviados: 1, borrados: 0, fallidos: 0 });
    });

    it('avisa a responsables y personal por separado, cada uno con su texto', async () => {
      await avisos.avisarAsignacionNueva(EQUIPO, [7, 8, 9], { asignadoPor: 1 });

      expect(push.notificarAdmins).not.toHaveBeenCalled();
      expect(push.notificarUsuarios).toHaveBeenCalledTimes(2);
      const [[resp, avisoResp], [pers, avisoPers]] = push.notificarUsuarios.mock.calls;
      expect(resp).toEqual([7, 8]);
      expect(avisoResp).toMatchObject({
        titulo: 'Alfa 1 · nuevo servicio',
        cuerpo: 'Te han asignado un servicio como responsable. Empieza el 26/09 08:00.',
        url:    '/mis-asignaciones',
        tag:    'asig-12-asignada',
      });
      expect(pers).toEqual([9]);
      expect(avisoPers.cuerpo).toBe('Te han asignado un servicio con Juan López y Ana Ruiz. Empieza el 26/09 08:00.');
    });

    it('solo a los que se le pasan (los que entran al editar)', async () => {
      await avisos.avisarAsignacionNueva(EQUIPO, [9]);
      expect(push.notificarUsuarios).toHaveBeenCalledTimes(1);
      expect(push.notificarUsuarios.mock.calls[0][0]).toEqual([9]);
    });

    it('no avisa a quien la asigna aunque se ponga a sí mismo', async () => {
      await avisos.avisarAsignacionNueva(EQUIPO, [7, 8], { asignadoPor: 7 });
      expect(push.notificarUsuarios.mock.calls[0][0]).toEqual([8]);
    });

    it('nadie a quien avisar: no llama al servicio', async () => {
      await avisos.avisarAsignacionNueva(EQUIPO, [7], { asignadoPor: 7 });
      await avisos.avisarAsignacionNueva(EQUIPO, []);
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
    });

    it('sin filas de miembros, el responsable principal cuenta como responsable', async () => {
      await avisos.avisarAsignacionNueva({ ...ASIGNACION, responsables: [], personal: [] }, [7]);
      expect(push.notificarUsuarios.mock.calls[0][0]).toEqual([7]);
      expect(push.notificarUsuarios.mock.calls[0][1].cuerpo).toMatch(/como responsable\.$/);
    });

    it('en una ambulancia de un trabajo el aviso dice «como conductor»', async () => {
      await avisos.avisarAsignacionNueva({ ...ASIGNACION, trabajo_id: 40, responsables: [], personal: [] }, [7]);
      expect(push.notificarUsuarios.mock.calls[0][1].cuerpo).toMatch(/como conductor/);
    });

    it('una fecha imposible no lanza: el controlador ya ha guardado', async () => {
      const rota = { ...EQUIPO, fecha_inicio: 'no-es-fecha' };
      expect(() => avisos.avisarAsignacionNueva(rota, [7])).not.toThrow();
      await expect(avisos.avisarAsignacionNueva(rota, [7])).resolves.toEqual([]);
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
    });

    it('un fallo del servicio de push no se propaga', async () => {
      push.notificarUsuarios.mockRejectedValueOnce(new Error('se cayó'));
      await expect(avisos.avisarAsignacionNueva(EQUIPO, [7])).resolves.toBeDefined();
    });
  });

  // ── Cambio de vehículo: confirma al equipo la llamada del técnico ─────
  describe('avisarCambioVehiculo', () => {
    const NUEVA    = { ...ASIGNACION, vehiculo_alias: 'Alfa 2', matricula: '1111AAA' };
    const ANTERIOR = { ...ASIGNACION };

    beforeEach(() => {
      push.notificarUsuarios.mockReset();
      push.notificarUsuarios.mockResolvedValue({ enviados: 1, borrados: 0, fallidos: 0 });
    });

    it('a los miembros, nombrando la nueva y la anterior, con el tag del «nuevo servicio»', async () => {
      await avisos.avisarCambioVehiculo(NUEVA, [7, 9], { anterior: ANTERIOR, cambiadoPor: 1 });
      expect(push.notificarAdmins).not.toHaveBeenCalled();
      expect(push.notificarUsuarios).toHaveBeenCalledWith([7, 9], {
        titulo: 'Alfa 2 · cambio de vehículo',
        cuerpo: 'Tu asignación pasa a Alfa 2 (antes Alfa 1). Las fotos de inicio se hacen a esta.',
        url:    '/mis-asignaciones',
        // El mismo tag sustituye en la bandeja el «nuevo servicio» con la ambulancia vieja.
        tag:    'asig-12-asignada',
      });
    });

    it('no avisa a quien hizo el cambio; si no queda nadie, no llama', async () => {
      await avisos.avisarCambioVehiculo(NUEVA, [7, 9], { cambiadoPor: 7 });
      expect(push.notificarUsuarios.mock.calls[0][0]).toEqual([9]);
      push.notificarUsuarios.mockClear();
      await avisos.avisarCambioVehiculo(NUEVA, [7], { cambiadoPor: 7 });
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
    });

    it('un fallo del servicio de push no se propaga', async () => {
      push.notificarUsuarios.mockRejectedValueOnce(new Error('se cayó'));
      await expect(avisos.avisarCambioVehiculo(NUEVA, [7])).resolves.toBeDefined();
    });
  });

  // D10 del plan del trabajo padre: todo aviso de una ambulancia de un
  // trabajo abre el trabajo, con esa ambulancia señalada, y nombra el trabajo.
  describe('asignación dentro de un trabajo (v33)', () => {
    const EN_TRABAJO = { ...ASIGNACION, trabajo_id: 40, trabajo_nombre: 'Maratón' };
    const COMPLETA   = { ...ASIGNACION, trabajo_id: 40, trabajo: { id: 40, nombre: 'Maratón' },
                         responsables: [{ id: 7, nombre: 'Juan', apellidos: 'López' }], personal: [{ id: 8 }] };

    beforeEach(() => {
      push.notificarUsuarios.mockReset();
      push.notificarUsuarios.mockResolvedValue({ enviados: 1 });
    });

    it.each([
      ['activada',    () => avisos.avisarAsignacionActivada(EN_TRABAJO)],
      ['fotos',       () => avisos.avisarFotosInicioCompletas(EN_TRABAJO)],
      ['llegada',     () => avisos.avisarLlegadaEvento(EN_TRABAJO)],
      ['fin evento',  () => avisos.avisarFinEvento(EN_TRABAJO)],
      ['sin iniciar', () => avisos.avisarAsignacionSinIniciar(EN_TRABAJO, { minutos: 30 })],
      ['finalizada',  () => avisos.avisarAsignacionFinalizada(EN_TRABAJO)],
    ])('el aviso de %s a gestión abre el trabajo y lo nombra', async (_n, disparar) => {
      await disparar();
      const [aviso] = push.notificarAdmins.mock.calls[0];
      expect(aviso.url).toBe('/trabajos/40?asignacion=12');
      expect(aviso.cuerpo).toContain('en «Maratón»');
    });

    it('el «nuevo servicio» y el cambio de vehículo llevan al técnico al trabajo, no a /mis-asignaciones', async () => {
      await avisos.avisarAsignacionNueva(COMPLETA, [7, 8]);
      await avisos.avisarCambioVehiculo(COMPLETA, [7]);
      const urls = push.notificarUsuarios.mock.calls.map(c => c[1].url);
      expect(urls).toEqual(['/trabajos/40?asignacion=12', '/trabajos/40?asignacion=12', '/trabajos/40?asignacion=12']);
      expect(push.notificarUsuarios.mock.calls[0][1].cuerpo).toContain('en «Maratón»');
    });

    it('sin trabajo, los enlaces de siempre y sin «en …» en el texto', async () => {
      await avisos.avisarAsignacionActivada(ASIGNACION);
      expect(push.notificarAdmins.mock.calls[0][0].url).toBe('/asignaciones?id=12');
      expect(push.notificarAdmins.mock.calls[0][0].cuerpo).not.toContain('«');
      expect(avisos.urlParaMiembros(ASIGNACION)).toBe('/mis-asignaciones');
    });

    it('pendiente de cierre: solo a sus coordinadores (todos), con la ficha del trabajo', async () => {
      await avisos.avisarTrabajoPendienteCierre({ id: 40, nombre: 'Maratón', coordinador_user_id: 5, coordinadores_ids: [5, 6] });
      expect(push.notificarAdmins).not.toHaveBeenCalled();
      expect(push.notificarUsuarios).toHaveBeenCalledWith([5, 6], expect.objectContaining({
        url: '/trabajos/40', tag: 'trab-40-pendiente-cierre',
      }));
      expect(push.notificarUsuarios.mock.calls[0][1].titulo).toContain('Maratón');
    });

    it('pendiente de cierre de un trabajo sin coordinador (anterior a v33): a gestión', async () => {
      await avisos.avisarTrabajoPendienteCierre({ id: 41, nombre: 'Viejo', coordinador_user_id: null, coordinadores_ids: [] });
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
      expect(push.notificarAdmins).toHaveBeenCalledWith(expect.objectContaining({ url: '/trabajos/41' }));
    });

    it('un fallo del servicio de push no se propaga', async () => {
      push.notificarUsuarios.mockRejectedValueOnce(new Error('se cayó'));
      await expect(avisos.avisarTrabajoPendienteCierre({ id: 40, nombre: 'M', coordinadores_ids: [5] }))
        .resolves.toBeDefined();
    });
  });

  // 2026-11-22: recordatorio del cron si nadie cierra el trabajo
  describe('avisarTrabajoSinCerrar', () => {
    beforeEach(() => {
      push.notificarUsuarios.mockReset();
      push.notificarUsuarios.mockResolvedValue({ enviados: 1 });
      push.notificarAdmins.mockReset();
      push.notificarAdmins.mockResolvedValue({ enviados: 1 });
    });

    it('a sus coordinadores, con el mismo tag que «listo para cerrar» para sustituirlo', async () => {
      await avisos.avisarTrabajoSinCerrar({ id: 40, nombre: 'Maratón', coordinadores_ids: [5, 6] }, { minutos: 30 });
      expect(push.notificarAdmins).not.toHaveBeenCalled();
      expect(push.notificarUsuarios).toHaveBeenCalledWith([5, 6], expect.objectContaining({
        url: '/trabajos/40', tag: 'trab-40-pendiente-cierre',
      }));
      const aviso = push.notificarUsuarios.mock.calls[0][1];
      expect(aviso.titulo).toBe('Maratón · sigue sin cerrar');
      expect(aviso.cuerpo).toContain('30 min');
    });

    it('sin coordinadores, a gestión', async () => {
      await avisos.avisarTrabajoSinCerrar({ id: 41, nombre: 'Viejo', coordinadores_ids: [] }, { minutos: 30 });
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
      expect(push.notificarAdmins).toHaveBeenCalledWith(expect.objectContaining({ url: '/trabajos/41' }));
    });
  });

  // 2026-10-10: la gente asignada al trabajo, vaya o no en una ambulancia
  describe('avisarEquipoTrabajo', () => {
    beforeEach(() => {
      push.notificarUsuarios.mockReset();
      push.notificarUsuarios.mockResolvedValue({ enviados: 1 });
    });

    it('a quien entra, menos a quien lo hace, abriendo la ficha del trabajo', async () => {
      await avisos.avisarEquipoTrabajo(
        { id: 40, nombre: 'Maratón', fecha_inicio: '2026-11-01 07:00:00' }, [5, 6, 6, 9], { asignadoPor: 9 });
      expect(push.notificarUsuarios).toHaveBeenCalledWith([5, 6], expect.objectContaining({
        url: '/trabajos/40', tag: 'trab-40-equipo',
      }));
      const [, aviso] = push.notificarUsuarios.mock.calls[0];
      expect(aviso.titulo).toBe('Maratón · nuevo trabajo');
      // El texto del body es UTC sin zona: 07:00 UTC son las 08:00 en España
      expect(aviso.cuerpo).toContain('08:00');
    });

    it('sin nadie a quien avisar no llama; un fallo de push no se propaga', async () => {
      await avisos.avisarEquipoTrabajo({ id: 40, nombre: 'M' }, [9], { asignadoPor: 9 });
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
      push.notificarUsuarios.mockRejectedValueOnce(new Error('se cayó'));
      await expect(avisos.avisarEquipoTrabajo({ id: 40, nombre: 'M' }, [5])).resolves.toBeDefined();
    });
  });

  // 2026-10-11: el coordinador no se enteraba hasta el «listo para cerrar»
  describe('avisarCoordinadorTrabajo', () => {
    beforeEach(() => {
      push.notificarUsuarios.mockReset();
      push.notificarUsuarios.mockResolvedValue({ enviados: 1 });
    });

    it('al coordinador, con su propio tag, abriendo la ficha del trabajo', async () => {
      await avisos.avisarCoordinadorTrabajo(
        { id: 40, nombre: 'Maratón', fecha_inicio: '2026-11-01 07:00:00' }, '50', { asignadoPor: 9 });
      expect(push.notificarUsuarios).toHaveBeenCalledWith([50], expect.objectContaining({
        url: '/trabajos/40', tag: 'trab-40-coordinador',
      }));
      const [, aviso] = push.notificarUsuarios.mock.calls[0];
      expect(aviso.titulo).toBe('Maratón · eres coordinador');
      expect(aviso.cuerpo).toContain('08:00');
    });

    it('con la casilla «Conductor» (v65) dice conductor, mismo tag', async () => {
      await avisos.avisarCoordinadorTrabajo(
        { id: 40, nombre: 'Maratón', coordinador_como_conductor: 1 }, [50], { asignadoPor: 9 });
      const [, aviso] = push.notificarUsuarios.mock.calls[0];
      expect(aviso.titulo).toBe('Maratón · eres conductor');
      expect(aviso.cuerpo).toContain('Te han puesto de conductor del trabajo');
      expect(aviso.cuerpo).not.toContain('coordinador');
      expect(aviso.tag).toBe('trab-40-coordinador');
    });

    it('a varios de una vez (v35), sin repetir y sin quien los pone', async () => {
      await avisos.avisarCoordinadorTrabajo({ id: 40, nombre: 'Maratón' }, [50, '51', 50, 9], { asignadoPor: 9 });
      expect(push.notificarUsuarios).toHaveBeenCalledTimes(1);
      expect(push.notificarUsuarios.mock.calls[0][0]).toEqual([50, 51]);
    });

    it.each([
      ['quien lo pone se nombra a sí mismo', 9],
      ['sin coordinador', null],
      ['id inválido', 'abc'],
      ['lista vacía', []],
    ])('no avisa: %s', async (_caso, coordinador) => {
      await avisos.avisarCoordinadorTrabajo({ id: 40, nombre: 'M' }, coordinador, { asignadoPor: 9 });
      expect(push.notificarUsuarios).not.toHaveBeenCalled();
    });

    it('un fallo de push no se propaga, ni uno al componer el texto', async () => {
      push.notificarUsuarios.mockRejectedValueOnce(new Error('se cayó'));
      await expect(avisos.avisarCoordinadorTrabajo({ id: 40, nombre: 'M' }, 5)).resolves.toBeDefined();
      await expect(avisos.avisarCoordinadorTrabajo(null, 5)).resolves.toBeNull();
    });
  });

  describe('falta material (v50)', () => {
    beforeEach(() => {
      push.notificarAdmins.mockReset();
      push.notificarAdmins.mockResolvedValue({ enviados: 1, borrados: 0, fallidos: 0 });
    });

    it('dice qué falta y cuándo, con tag por asignación y momento', async () => {
      await avisos.avisarFaltaMaterial(ASIGNACION, 'inicio', ['DESA', 'Pulsi'], 'Se quedó en la base');
      await avisos.avisarFaltaMaterial(ASIGNACION, 'fin', ['DESA'], '');
      const [ini, fin] = push.notificarAdmins.mock.calls.map(c => c[0]);
      expect(ini.titulo).toBe('Falta material en Alfa 1');
      expect(ini.cuerpo).toBe('Al iniciar: DESA, Pulsi. Se quedó en la base');
      expect(fin.cuerpo).toBe('Al finalizar: DESA.');
      expect([ini.tag, fin.tag]).toEqual(['falta-material-12-inicio', 'falta-material-12-fin']);
      expect(ini).toMatchObject({ excluirUserId: 7, url: '/asignaciones?id=12' });
    });

    it('recorta el cuerpo a unos 180 caracteres', async () => {
      await avisos.avisarFaltaMaterial(ASIGNACION, 'inicio', ['DESA'], 'x'.repeat(500));
      expect(push.notificarAdmins.mock.calls[0][0].cuerpo.length).toBeLessThanOrEqual(180);
    });
  });
});
