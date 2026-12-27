#!/usr/bin/env node
/**
 * scripts/prueba-varios-dias.js
 * Recorre de principio a fin un trabajo de varios días contra el backend real:
 * horario por días, turno partido, jornada que pasa de medianoche, olvido del
 * «Fin de jornada», alarma de jornada sin iniciar, trabajo alargado un día,
 * cierre e informe. Es un paso de /verifica.
 *
 * Uso (con el contenedor ambulancia-local-mysql levantado):
 *   cd backend && npm run prueba:varios-dias
 *
 * No toca la base local de siempre: crea una propia desde cero (de paso prueba
 * que todas las migraciones entran), arranca un backend aparte con el reloj
 * adelantable y al terminar lo borra todo. Sale con 1 si algo no cuadra.
 */

'use strict';

const path = require('path');
const fs   = require('fs');
const os   = require('os');
const net  = require('net');
const { fork, execFile } = require('child_process');

const RAIZ = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(RAIZ, '.env') });

const mysql = require('mysql2/promise');
const sharp = require('sharp');
const C = require('../src/config/constants');
const { fechaEnEspana, instanteEnEspana } = require('../src/utils/fecha.utils');

const BD       = `ambulancia_local_prueba_${process.pid}`;
const CONTENEDOR = 'ambulancia-local-mysql';
const PASSWORD = 'Local.2026';
const MIN      = 60 * 1000;

// ── Guarda: solo contra el MySQL local ───────────────────────────────────────
if (process.env.APP_ENV !== 'local' || !['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST)
    || process.env.MYSQL_URL || process.env.DATABASE_URL) {
  console.error('✗  Esta prueba solo corre contra la base de datos LOCAL (mira backend/.env).');
  process.exit(1);
}

// ── Comprobaciones ───────────────────────────────────────────────────────────
let bien = 0;
const fallos = [];
function comprobar(que, ok, detalle = '') {
  if (ok) { bien++; console.log(`  ✓ ${que}`); return; }
  fallos.push(que);
  console.log(`  ✗ ${que}${detalle ? ` — ${detalle}` : ''}`);
}
const igual = (que, real, esperado) =>
  comprobar(que, JSON.stringify(real) === JSON.stringify(esperado),
    `esperaba ${JSON.stringify(esperado)} y ha salido ${JSON.stringify(real)}`);

// ── Fechas: cuatro días seguidos del mismo mes, a partir de mañana ───────────
// Del mismo mes porque el informe es mensual.
function primerDia() {
  const [a, m, d] = fechaEnEspana(new Date(Date.now() + 24 * 60 * MIN)).split('-').map(Number);
  const diasDelMes = new Date(Date.UTC(a, m, 0)).getUTCDate();
  if (d + 4 <= diasDelMes) return [a, m, d];
  return m === 12 ? [a + 1, 1, 2] : [a, m + 1, 2];
}
const [ANIO, MES, DIA] = primerDia();
/** `dia(2, '18:00')` = las 18:00, hora española, del segundo día. */
const dia = (n, hora) => {
  const [h, min] = hora.split(':').map(Number);
  return instanteEnEspana(ANIO, MES, DIA + n - 1, h, min);
};
const tramo = (inicio, fin) => ({ inicio: inicio.toISOString(), fin: fin.toISOString() });

const puertoLibre = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

const ejecutar = (script, env) => new Promise((resolve, reject) => {
  execFile(process.execPath, [path.join(__dirname, script)], { cwd: RAIZ, env, maxBuffer: 32 * 1024 * 1024 },
    (err, salida, errores) => (err ? reject(new Error(`${script}: ${(errores || salida).slice(-800)}`)) : resolve(salida)));
});

/**
 * SQL de administrador, por `docker exec`: crear la base y dar permiso sobre
 * ella al usuario de siempre. Las claves son las de docker-compose.local.yml.
 */
const comoRoot = (sql) => new Promise((resolve, reject) => {
  execFile('docker', ['exec', CONTENEDOR, 'mysql', '-uroot', '-plocal_root', '-e', sql],
    (err, _salida, errores) => (err ? reject(new Error(`MySQL local: ${errores.trim()}`)) : resolve()));
});

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ambulancia-varios-dias-'));
  const puerto = await puertoLibre();
  const env = {
    ...process.env,
    DB_NAME: BD,
    PORT: String(puerto), UPLOADS_DIR: path.join(tmp, 'uploads'), LOG_DIR: path.join(tmp, 'logs'),
    LOG_LEVEL: 'http', SEED_PASSWORD: PASSWORD,
    // Nada que salga de esta máquina: ni mapa, ni push, ni buzones
    CARTRACK_USER: '', CARTRACK_KEY: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '',
    FACTURAS_BUZON_ACTIVO: '', POSTULANTES_BUZON_ACTIVO: '',
  };
  const usuarioBd = `'${env.DB_USER}'@'%'`;
  let bd = null;
  let servidor = null;

  try {
    console.log(`\nPreparando la base ${BD}…`);
    await comoRoot(`CREATE DATABASE ${BD} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
      GRANT ALL ON ${BD}.* TO ${usuarioBd};`);
    await ejecutar('setup-db.js', env);
    await ejecutar('seed-local.js', env);
    bd = await mysql.createConnection({
      host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD,
      database: BD, timezone: '+00:00',
    });

    // ── Backend con el reloj adelantable ─────────────────────────────────────
    servidor = fork(path.join(RAIZ, 'server.js'), [], {
      cwd: RAIZ, env, silent: true, execArgv: ['-r', path.join(__dirname, 'lib', 'reloj-de-prueba.js')],
    });
    let salida = '';
    for (const flujo of [servidor.stdout, servidor.stderr]) flujo.on('data', d => { salida = (salida + d).slice(-4000); });
    let muerto = null;
    servidor.on('exit', codigo => { muerto = codigo ?? -1; });

    const pendientes = new Map();
    servidor.on('message', ({ id, error }) => {
      const p = pendientes.get(id);
      pendientes.delete(id);
      if (p) (error ? p.reject(new Error(error)) : p.resolve());
    });
    let orden = 0;
    const mandar = (mensaje) => new Promise((resolve, reject) => {
      const id = ++orden;
      pendientes.set(id, { resolve, reject });
      servidor.send({ id, ...mensaje });
    });

    const base = `http://127.0.0.1:${puerto}`;
    const limite = Date.now() + 60 * 1000;
    for (;;) {
      if (muerto !== null) throw new Error(`el backend de prueba no arranca (${muerto}):\n${salida}`);
      const vivo = await fetch(`${base}/health`).then(r => r.ok, () => false);
      if (vivo && salida.includes('Cron auto-activación')) break;
      if (Date.now() > limite) throw new Error(`el backend de prueba no contesta:\n${salida}`);
      await new Promise(r => setTimeout(r, 200));
    }

    // ── Cliente de la API ────────────────────────────────────────────────────
    let sesiones = {};
    /** Pone el reloj del backend. Los tokens duran 15 min: se vuelve a entrar. */
    const irA = async (instante) => { sesiones = {}; await mandar({ ponerHora: instante.getTime() }); };
    const pasarMinuto = () => mandar({ minuto: true });

    async function api(quien, metodo, ruta, cuerpo) {
      if (!sesiones[quien]) {
        const r = await fetch(`${base}/api/v1/auth/login`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: quien, password: PASSWORD }),
        });
        const j = await r.json();
        if (!r.ok) throw new Error(`no entra ${quien}: ${r.status} ${j.message}`);
        sesiones[quien] = j.data.accessToken;
      }
      const form = cuerpo instanceof FormData;
      const r = await fetch(`${base}/api/v1${ruta}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${sesiones[quien]}`, ...(!form && cuerpo && { 'Content-Type': 'application/json' }) },
        body: form ? cuerpo : cuerpo && JSON.stringify(cuerpo),
      });
      const j = await r.json().catch(() => ({}));
      return { estado: r.status, mensaje: j.message, datos: j.data };
    }
    /** La llamada tiene que salir bien: si no, no tiene sentido seguir. */
    async function va(quien, metodo, ruta, cuerpo) {
      const r = await api(quien, metodo, ruta, cuerpo);
      if (r.estado >= 300) throw new Error(`${metodo} ${ruta} (${quien}) → ${r.estado} ${r.mensaje}`);
      return r.datos;
    }
    async function rechaza(que, quien, metodo, ruta, cuerpo, texto, estado = 400) {
      const r = await api(quien, metodo, ruta, cuerpo);
      comprobar(que, r.estado === estado && texto.test(r.mensaje || ''), `${r.estado} ${r.mensaje}`);
    }

    const foto = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#8899aa' } }).jpeg().toBuffer();
    async function subirFotos(quien, asigId, momento, tipos) {
      for (const tipo of tipos) {
        const f = new FormData();
        f.append('tipo_imagen', tipo);
        f.append('momento', momento);
        f.append('image', new Blob([foto], { type: 'image/jpeg' }), `${tipo}.jpg`);
        await va(quien, 'POST', `/asignaciones/${asigId}/evidencias`, f);
      }
    }
    const revision = async (quien) => (await va(quien, 'GET', '/asignaciones/revision-material/productos'))
      .map(p => ({ producto_id: p.id, presente: true }));
    const ficha = (id, quien = 'admin') => va(quien, 'GET', `/asignaciones/${id}`);
    // Con `motivo_fin` siempre: hoy se pide al cerrar antes de la vuelta a base
    // aunque la última jornada haya acabado a su hora. Si eso cambia, sobra y no molesta.
    const cierre = async (quien, kmFin) => ({
      motivo_fin: 'Acabada la última jornada, se vuelve a base', km_fin: kmFin, material_usado: 'Sin gasto de material', gasto_revisado: true,
      revision_material: { items: await revision(quien) },
      comprobaciones_fin: { aparcada: 'nave', basura: true, luces: true, climatizacion: true, enchufada: true },
    });
    const jornada = (accion, asigId, j, cuerpo) => [`/asignaciones/${asigId}/jornadas/${j.id}/${accion}`, cuerpo || {}];

    const [usuarios] = await bd.query('SELECT id, username FROM users');
    const [flota] = await bd.query('SELECT id, matricula, kilometros_actuales AS km FROM vehicles');
    const usuario = Object.fromEntries(usuarios.map(u => [u.username, u.id]));
    const coche = Object.fromEntries(flota.map(v => [v.matricula, v]));

    // ── Alta ─────────────────────────────────────────────────────────────────
    // Día 1 turno partido, día 2 de 18:00 a 02:00, día 3 por la mañana.
    console.log(`\nAlta del trabajo (día 1 = ${fechaEnEspana(dia(1, '12:00'))})`);
    const horario = [
      tramo(dia(1, '09:00'), dia(1, '14:00')), tramo(dia(1, '16:00'), dia(1, '20:00')),
      tramo(dia(2, '18:00'), dia(3, '02:00')),
      tramo(dia(3, '10:00'), dia(3, '14:00')),
    ];
    const alta = {
      nombre: 'PRUEBA varios días', tipo: C.TRABAJO_TIPOS.COBERTURA_EVENTO,
      fecha_inicio: dia(1, '08:00').toISOString(), fecha_fin: dia(3, '20:00').toISOString(),
      coordinadores: [usuario.gestor], horario,
      asignaciones: [
        { vehicle_id: coche['3333CCC'].id, responsables: [usuario.tes], km_inicio: coche['3333CCC'].km },
        { vehicle_id: coche['4444DDD'].id, responsables: [usuario.enfermero], km_inicio: coche['4444DDD'].km,
          fecha_inicio: dia(2, '17:00').toISOString(), fecha_fin: dia(3, '20:00').toISOString() },
      ],
    };
    await rechaza('Un horario con tramos solapados se rechaza', 'admin', 'POST', '/trabajos',
      { ...alta, horario: [horario[0], tramo(dia(1, '13:00'), dia(1, '15:00'))] }, /se solapan/);
    await rechaza('Un tramo fuera de las fechas del trabajo se rechaza', 'admin', 'POST', '/trabajos',
      { ...alta, horario: [...horario, tramo(dia(4, '10:00'), dia(4, '14:00'))] }, /fuera de las fechas/);

    const { id: trabajoId } = await va('admin', 'POST', '/trabajos', alta);
    const verTrabajo = () => va('admin', 'GET', `/trabajos/${trabajoId}`);
    const [filas] = await bd.query(
      'SELECT id, vehicle_id FROM asignaciones_libres WHERE trabajo_id = ? ORDER BY id', [trabajoId]);
    const A = filas.find(f => f.vehicle_id === coche['3333CCC'].id).id;
    const B = filas.find(f => f.vehicle_id === coche['4444DDD'].id).id;
    let a = await ficha(A);
    igual('La ambulancia de todos los días hereda las 4 jornadas', a.jornadas.length, 4);
    igual('La que entra el día 2 hereda solo las 2 suyas', (await ficha(B)).jornadas.length, 2);
    const [manana, tarde, noche, tercera] = a.jornadas;

    // ── Día 1: turno partido ─────────────────────────────────────────────────
    console.log('\nDía 1: inicio y turno partido');
    await irA(dia(1, '07:00'));
    await rechaza('No se puede iniciar la asignación una hora antes', 'tes', 'POST', `/asignaciones/${A}/activar`, {}, /./);
    await irA(dia(1, '08:01'));
    await pasarMinuto();
    igual('La tarea de cada minuto activa la ambulancia a su hora', (await ficha(A)).estado, 'activa');
    igual('La del día 2 sigue programada', (await ficha(B)).estado, 'programada');
    igual('El trabajo pasa a activo', (await verTrabajo()).estado, 'activo');
    await rechaza('Sin «Inicio de la asignación» no hay jornada', 'tes', 'POST', ...jornada('inicio', A, manana), /Inicio de la asignación/);
    await va('tes', 'POST', `/asignaciones/${A}/activar`, {});
    await rechaza('Sin fotos de inicio no hay jornada', 'tes', 'POST', ...jornada('inicio', A, manana), /fotos de inicio/);
    await subirFotos('tes', A, 'inicio', C.IMAGEN_TIPOS_INICIO);
    await rechaza('Sin revisión de material no hay jornada', 'tes', 'POST', ...jornada('inicio', A, manana), /revisión de material/);
    await va('tes', 'POST', `/asignaciones/${A}/revision-material`, { items: await revision('tes') });
    await rechaza('La jornada no se abre antes de su media hora previa', 'tes', 'POST', ...jornada('inicio', A, manana), /se puede iniciar desde/);

    await irA(dia(1, '08:45'));
    await rechaza('Otro técnico no puede fichar la jornada', 'enfermero', 'POST', ...jornada('inicio', A, manana), /./, 403);
    await va('tes', 'POST', ...jornada('inicio', A, manana));
    await irA(dia(1, '08:50'));
    await va('tes', 'POST', ...jornada('inicio', A, manana));
    igual('Pulsar dos veces no cambia la hora de inicio',
      Math.floor(new Date((await ficha(A)).jornadas[0].inicio_real_at).getTime() / MIN), dia(1, '08:45').getTime() / MIN);
    await irA(dia(1, '13:00'));
    await rechaza('No se finaliza con una jornada abierta', 'tes', 'POST', `/asignaciones/${A}/finalizar`,
      await cierre('tes', coche['3333CCC'].km + 50), /Fin de jornada/);
    await rechaza('Acabar una hora antes pide el motivo', 'tes', 'POST', ...jornada('fin', A, manana), /motivo/);
    await va('tes', 'POST', ...jornada('fin', A, manana, { motivo_fin: 'La organización cierra la mañana antes' }));
    await irA(dia(1, '16:00'));
    await va('tes', 'POST', ...jornada('inicio', A, tarde));   // y se olvida del «Fin de jornada»

    // ── Día 2: olvido y jornada que pasa de medianoche ───────────────────────
    console.log('\nDía 2: olvido del «Fin de jornada» y noche');
    await irA(dia(2, '18:00'));
    await pasarMinuto();
    igual('La segunda ambulancia se activa el día 2', (await ficha(B)).estado, 'activa');
    await va('tes', 'POST', ...jornada('inicio', A, noche));
    a = await ficha(A);
    comprobar('La jornada olvidada se cierra sola a su hora prevista',
      a.jornadas[1].cierre_auto === true && new Date(a.jornadas[1].fin_real_at).getTime() === dia(1, '20:00').getTime(),
      JSON.stringify(a.jornadas[1]));
    await irA(dia(3, '01:50'));
    await va('tes', 'POST', ...jornada('fin', A, noche));
    const cruzada = (await ficha(A)).jornadas[2];
    comprobar('La jornada de noche se cierra pasada la medianoche, sin motivo',
      !!cruzada.fin_real_at && !cruzada.cierre_auto && !cruzada.motivo_fin, JSON.stringify(cruzada));

    // ── Se alarga un día ─────────────────────────────────────────────────────
    console.log('\nDía 3: el trabajo se alarga un día y nadie inicia la jornada');
    await irA(dia(3, '09:00'));
    await va('admin', 'PUT', `/trabajos/${trabajoId}`, {
      fecha_fin: dia(4, '20:00').toISOString(), mover_fin_ambulancias: true,
      horario: [...horario, tramo(dia(4, '10:00'), dia(4, '14:00'))],
    });
    a = await ficha(A);
    igual('Al alargar, el día nuevo llega a la primera ambulancia', a.jornadas.length, 5);
    igual('Y a la segunda', (await ficha(B)).jornadas.length, 3);
    igual('Lo ya fichado no cambia', a.jornadas.slice(0, 4).map(j => j.id), [manana, tarde, noche, tercera].map(j => j.id));
    igual('El fin de la ambulancia se mueve con el del trabajo', new Date(a.fecha_fin).getTime(), dia(4, '20:00').getTime());

    await irA(new Date(dia(3, '10:00').getTime() + (C.AVISO_SIN_INICIAR_MINUTOS + 2) * MIN));
    await pasarMinuto();
    const suena = async () => (await va('admin', 'GET', '/asignaciones/alarmas')).some(x => x.jornada_id === tercera.id);
    igual('Salta la alarma de la jornada sin iniciar', await suena(), true);
    await va('tes', 'POST', ...jornada('inicio', A, tercera));
    igual('Y se apaga al iniciarla', await suena(), false);
    await irA(dia(3, '14:00'));
    await va('tes', 'POST', ...jornada('fin', A, tercera));

    // ── Último día, cierre ───────────────────────────────────────────────────
    console.log('\nDía 4: última jornada y cierre');
    const ultima = a.jornadas[4];
    await irA(dia(4, '10:00'));
    await va('tes', 'POST', ...jornada('inicio', A, ultima));
    await irA(dia(4, '14:10'));
    await va('tes', 'POST', ...jornada('fin', A, ultima));
    await rechaza('Sin fotos de fin no se cierra', 'tes', 'POST', `/asignaciones/${A}/finalizar`,
      await cierre('tes', coche['3333CCC'].km + 320), /fotos de FIN/i);
    await subirFotos('tes', A, 'fin', C.IMAGEN_TIPOS_FIN);
    await rechaza('Otro técnico no puede cerrar la ambulancia', 'enfermero', 'POST', `/asignaciones/${A}/finalizar`,
      await cierre('enfermero', coche['3333CCC'].km + 320), /./, 403);
    await va('tes', 'POST', `/asignaciones/${A}/finalizar`, await cierre('tes', coche['3333CCC'].km + 320));
    igual('La primera ambulancia queda finalizada', (await ficha(A)).estado, 'finalizada');
    igual('El trabajo sigue activo con otra ambulancia abierta', (await verTrabajo()).estado, 'activo');
    await rechaza('Y no se puede cerrar todavía', 'gestor', 'POST', `/trabajos/${trabajoId}/cerrar`, {}, /./);

    // La segunda nunca fichó sus jornadas: se puede cerrar y el informe lo dice
    await va('enfermero', 'POST', `/asignaciones/${B}/activar`, {});
    await subirFotos('enfermero', B, 'inicio', C.IMAGEN_TIPOS_INICIO);
    await va('enfermero', 'POST', `/asignaciones/${B}/revision-material`, { items: await revision('enfermero') });
    await subirFotos('enfermero', B, 'fin', C.IMAGEN_TIPOS_FIN);
    await irA(dia(4, '20:05'));
    await va('enfermero', 'POST', `/asignaciones/${B}/finalizar`, await cierre('enfermero', coche['4444DDD'].km + 90));
    igual('Con todas finalizadas, el trabajo espera el cierre', (await verTrabajo()).estado, C.TRABAJO_ESTADOS.PENDIENTE_CIERRE);
    await va('gestor', 'POST', `/trabajos/${trabajoId}/cerrar`, {});
    igual('El coordinador lo cierra', (await verTrabajo()).estado, C.TRABAJO_ESTADOS.FINALIZADO);

    // ── Informe ──────────────────────────────────────────────────────────────
    console.log('\nInforme del mes');
    const mes = `${ANIO}-${String(MES).padStart(2, '0')}`;
    const servicio = async (quien, asigId) => (await va('admin', 'GET', `/informes/tecnico/${usuario[quien]}?mes=${mes}`))
      .servicios.find(s => s.asignacion_id === asigId);
    const deA = await servicio('tes', A);
    // 08:45–13:00 + 18:00–01:50 + (10:00 + aviso + 2 min)–14:00 + 10:00–14:10.
    // La tarde del día 1 no suma: se cerró sola.
    const esperados = 255 + 470 + (240 - C.AVISO_SIN_INICIAR_MINUTOS - 2) + 250;
    comprobar(`Las horas son la suma de las jornadas (${esperados} min), sin las noches`,
      Math.abs(deA.minutos_asignacion - esperados) <= 2, `han salido ${deA.minutos_asignacion} min`);
    const avisosA = deA.avisos.map(x => x.codigo);
    comprobar('El informe señala la jornada que se cerró sola', avisosA.includes('jornada_cerrada_sola'), avisosA.join(', '));
    const deB = await servicio('enfermero', B);
    igual('Sin ninguna jornada fichada no hay horas', deB.minutos_asignacion, null);
    igual('Y el informe cuenta las 3 sin iniciar', deB.avisos.find(x => x.codigo === 'jornada_sin_iniciar')?.cuantas, 3);

    const [[{ n }]] = await bd.query('SELECT COUNT(*) AS n FROM error_logs');
    igual('El backend no ha registrado ningún error', Number(n), 0);
  } finally {
    if (servidor && servidor.exitCode === null) {
      await new Promise(resolve => { servidor.once('exit', resolve); servidor.kill('SIGKILL'); });
    }
    if (bd) await bd.end();
    await comoRoot(`DROP DATABASE IF EXISTS ${BD}; REVOKE IF EXISTS ALL ON ${BD}.* FROM ${usuarioBd};`)
      .catch(err => console.error(`No se ha borrado ${BD}: ${err.message}`));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch(err => { fallos.push(err.message); console.error(`\n✗  ${err.message}`); }).then(() => {
  console.log(fallos.length
    ? `\n✗  Varios días: ${bien} bien y ${fallos.length} mal.\n`
    : `\n✅ Varios días: ${bien} comprobaciones, todas bien.\n`);
  process.exit(fallos.length ? 1 : 0);
});
