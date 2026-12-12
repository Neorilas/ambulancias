/**
 * Los cuatro pasos de una asignación, en el orden en que se hacen, y la
 * etiqueta de estado que se le enseña a la gente.
 *
 * Los NOMBRES de los pasos son los de los botones y no se tocan: los decidió el
 * usuario el 2026-10-03 tras varias vueltas (§6.1 del mapa, «Vocabulario»).
 * Lo que añade esto es el orden y dónde se está, para que el técnico vea qué le
 * toca sin leerse la ficha entera. Los dos del evento son OPCIONALES (decisión
 * del usuario): se marcan como tales y una asignación cerrada sin ellos los
 * enseña como «no consta», no como pendientes.
 */
import { ASIGNACION_ESTADO_COLORS, ASIGNACION_ESTADO_LABELS, IMAGEN_TIPOS_INICIO_EXTERIOR, IMAGEN_TIPOS_INICIO_MECANICA } from './constants.js';
import { resumenJornadas, accionJornada } from './jornadas.js';
import { revisionInicioPendiente } from './revisionMaterial.js';
import { eventosDeLaCadena } from './encadenados.js';

/**
 * ¿Lo único que falta de las fotos de inicio es la carrocería? Las de inicio
 * van en dos tandas (2026-11-27): primero aceite, líquidos y cuadro, que se
 * guardan solas, y después, con la ambulancia ya fuera, las cuatro caras.
 * Recibe el `progreso.inicio` (o `progreso_fotos.inicio`) del backend.
 */
export function faltaSoloCarroceria(progresoInicio) {
  const faltan = progresoInicio?.faltantes;
  if (!Array.isArray(faltan) || !faltan.length) return false;
  const exterior = IMAGEN_TIPOS_INICIO_EXTERIOR.map(t => t.key);
  return faltan.every(k => exterior.includes(k));
}

/**
 * ¿Lo que toca ahora es la revisión de material? Va después de la mecánica
 * (2026-12-12): mientras falte alguna foto de esa tanda, lo siguiente son las
 * fotos, aunque la revisión también esté pendiente. Sin progreso no se sabe qué
 * fotos faltan y manda la revisión.
 */
export function tocaRevisionMaterial(asig) {
  if (!revisionInicioPendiente(asig)) return false;
  const faltan = (asig.progreso?.inicio || asig.progreso_fotos?.inicio)?.faltantes || [];
  return !IMAGEN_TIPOS_INICIO_MECANICA.some(t => faltan.includes(t.key));
}

export const PASOS_ASIGNACION = [
  { clave: 'inicio',     titulo: 'Inicio de la asignación', donde: 'En base, con fotos', campo: 'inicio_real_at' },
  { clave: 'llegada',    titulo: 'Inicio evento/servicio',  donde: 'Al llegar al lugar', campo: 'llegada_servicio_at', opcional: true },
  { clave: 'fin_evento', titulo: 'Fin evento/servicio',     donde: 'Al irte del lugar',  campo: 'fin_servicio_at',     opcional: true },
  { clave: 'cierre',     titulo: 'Finalizar asignación',    donde: 'En base, con fotos', campo: 'finalizado_at' },
];

/**
 * Con horario por días (v39), los dos del evento se cambian por uno solo,
 * «Jornadas»: cada día se ficha «Inicio/Fin de jornada» y la barra dice
 * cuántas van de cuántas.
 */
const PASO_JORNADAS = { clave: 'jornadas', titulo: 'Jornadas', donde: 'Cada día, en el sitio' };

// Trabajos encadenados (v61): con hasta MAX_EVENTOS_EN_BARRA eventos cada uno
// es un paso («Evento 1»…); con más, uno solo, «Eventos n de m».
const MAX_EVENTOS_EN_BARRA = 3;
const PASO_EVENTOS = { clave: 'eventos', titulo: 'Eventos', donde: '' };

/**
 * La barra de un tramo encadenado: su «Inicio» y «Fin evento/servicio» y, de
 * cierre, el de la asignación de la raíz (la salida, las fotos y el cierre van
 * allí).
 */
function pasosDeTramo(asig, cerrada) {
  const raiz = asig.raiz?.trabajo_identificador || asig.raiz_identificador || `#${asig.tramo_de}`;
  const lista = [
    { clave: 'llegada',    titulo: 'Inicio evento/servicio', donde: 'Al llegar al lugar', campo: 'llegada_servicio_at' },
    { clave: 'fin_evento', titulo: 'Fin evento/servicio',    donde: 'Al irte del lugar',  campo: 'fin_servicio_at' },
    { clave: 'cierre_raiz', titulo: `Cierre en ${raiz}`,     donde: 'Con la salida',      campo: 'finalizado_at' },
  ];
  const hechos = lista.map(p => (p.clave === 'cierre_raiz' ? cerrada : !!asig[p.campo]));
  const actual = cerrada ? -1 : hechos.indexOf(false);
  return lista.map((p, i) => {
    const situacion = hechos[i] ? 'hecho' : cerrada ? 'no_consta' : i === actual ? 'actual' : 'pendiente';
    return { ...p, situacion, hora: hechos[i] ? asig[p.campo] || null : null };
  });
}

/** La barra de una raíz con tramos: Inicio · eventos · Finalizar. */
function pasosDeCadena(asig, ahora, cerrada) {
  const eventos = eventosDeLaCadena(asig);
  const hechosEv = eventos.filter(e => e.fin).length;
  const inicioHecho = cerrada || (!!asig.inicio_real_at && inicioCompleto(asig));
  const lista = [PASOS_ASIGNACION[0],
    ...(eventos.length <= MAX_EVENTOS_EN_BARRA
      ? eventos.map((e, i) => ({ clave: `evento_${e.id}`, titulo: `Evento ${i + 1}`, donde: e.identificador || '', fin: e.fin }))
      : [{ ...PASO_EVENTOS, donde: `${hechosEv} de ${eventos.length}` }]),
    PASOS_ASIGNACION[3]];
  const hechos = lista.map(p => {
    if (p.clave === 'cierre') return cerrada;
    if (p.clave === 'inicio') return inicioHecho;
    if (p.clave === 'eventos') return hechosEv === eventos.length;
    return !!p.fin;
  });
  const actual = cerrada ? -1 : hechos.indexOf(false);
  return lista.map((p, i) => {
    const situacion = hechos[i] ? 'hecho' : cerrada ? 'no_consta' : i === actual ? 'actual' : 'pendiente';
    const paso = { ...p, situacion,
      hora: hechos[i] ? (p.clave === 'eventos' ? null : p.fin || asig[p.campo] || null) : null };
    delete paso.fin;
    if (p.clave === 'inicio' && situacion === 'actual' && asig.inicio_real_at) {
      paso.aviso = tocaRevisionMaterial(asig)
        ? 'Falta la revisión de material'
        : faltaSoloCarroceria(asig.progreso?.inicio) ? 'Faltan fotos de la carrocería' : 'Faltan fotos';
    }
    return paso;
  });
}

// ¿Están las fotos de inicio? La ficha trae `progreso` y la de un trabajo
// `progreso_fotos`; sin ninguno de los dos no se sabe y no se le pone pega.
function fotosInicioCompletas(asig) {
  const p = asig.progreso?.inicio || asig.progreso_fotos?.inicio;
  return p ? !!p.completo : true;
}

// El inicio solo está hecho con las fotos Y la revisión de material (v50). La
// ficha trae `revision_material.inicio_pendiente`; la de un trabajo, también.
function inicioCompleto(asig) {
  return fotosInicioCompletas(asig) && !revisionInicioPendiente(asig);
}

/**
 * Cada paso con su `situacion`: 'hecho' | 'actual' | 'pendiente' | 'no_consta',
 * la `hora` a la que se hizo y, si toca, un `aviso` («Faltan fotos»).
 * Una cancelada no tiene pasos (null).
 */
export function pasosAsignacion(asig, ahora = new Date()) {
  if (!asig || asig.estado === 'cancelada') return null;
  const cerrada = asig.estado === 'finalizada';
  if (asig.tramo_de) return pasosDeTramo(asig, cerrada);
  if ((asig.tramos || []).length && !(asig.jornadas || []).length) return pasosDeCadena(asig, ahora, cerrada);
  const jornadas = resumenJornadas(asig);
  const lista = jornadas.total
    ? [PASOS_ASIGNACION[0], PASO_JORNADAS, PASOS_ASIGNACION[3]]
    : PASOS_ASIGNACION;

  const hechos = lista.map(p => {
    if (p.clave === 'cierre') return cerrada;
    if (p.clave === 'inicio') return cerrada || (!!asig.inicio_real_at && inicioCompleto(asig));
    // Las jornadas, hechas cuando ya no queda ninguna por fichar y alguna se fichó
    if (p.clave === 'jornadas') {
      const quedan = Array.isArray(asig.jornadas)
        ? !!accionJornada(asig.jornadas, ahora).principal
        : jornadas.enCurso || jornadas.hechas < jornadas.total;
      return jornadas.hechas > 0 && (cerrada || !quedan);
    }
    return !!asig[p.campo];
  });
  const actual = cerrada ? -1 : hechos.indexOf(false);

  // Solo personal (v43): sin ambulancia, inicio y cierre no llevan fotos
  const sinFotos = { inicio: 'Al empezar', cierre: 'Al terminar' };
  return lista.map((p, i) => {
    let situacion;
    if (hechos[i]) situacion = 'hecho';
    else if (cerrada) situacion = 'no_consta';
    else situacion = i === actual ? 'actual' : 'pendiente';

    const paso = { ...p, situacion, hora: hechos[i] ? asig[p.campo] || null : null };
    if (asig.solo_personal && sinFotos[p.clave]) paso.donde = sinFotos[p.clave];
    // Pulsó «Inicio de la asignación» pero le faltan fotos: sigue en este paso
    if (p.clave === 'inicio' && situacion === 'actual' && asig.inicio_real_at) {
      paso.aviso = tocaRevisionMaterial(asig)
        ? 'Falta la revisión de material'
        : faltaSoloCarroceria(asig.progreso?.inicio || asig.progreso_fotos?.inicio)
          ? 'Faltan fotos de la carrocería'
          : 'Faltan fotos';
    }
    if (p.clave === 'jornadas' && situacion !== 'no_consta') {
      paso.donde = `${jornadas.hechas} de ${jornadas.total}`;
    }
    return paso;
  });
}

/**
 * La etiqueta de estado de una asignación. `activa` en BD solo quiere decir
 * que ya pasó la hora prevista (el cron la activa sola), así que una «Activa»
 * pegada a un «Sin iniciar» se contradecía. Activa se parte en «Sin iniciar»
 * (nadie pulsó «Inicio de la asignación») y «En curso»; el resto, como siempre.
 */
export function estadoVisible(a) {
  if (a?.estado === 'activa') {
    return a.inicio_real_at
      ? { texto: 'En curso',    clase: 'badge-blue' }
      : { texto: 'Sin iniciar', clase: 'badge-red' };
  }
  return {
    texto: ASIGNACION_ESTADO_LABELS[a?.estado] || a?.estado || '',
    clase: ASIGNACION_ESTADO_COLORS[a?.estado] || 'badge-gray',
  };
}
