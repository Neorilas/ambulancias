import React, { useState, useEffect } from 'react';
import Modal from '../../components/common/Modal.jsx';
import AvisoEncadenadoAtrasado from '../../components/trabajos/AvisoEncadenadoAtrasado.jsx';
import { atrasoEncadenado, MSG_ENCADENADO_ATRASADO } from '../../utils/encadenados.js';
import ListaMiembros from '../../components/common/ListaMiembros.jsx';
import CasillaFotosOpcionales from '../../components/trabajos/CasillaFotosOpcionales.jsx';
import HorarioJornadas from '../../components/trabajos/HorarioJornadas.jsx';
import { trabajosService } from '../../services/trabajos.service.js';
import { vehiclesService } from '../../services/vehicles.service.js';
import { usersService } from '../../services/users.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import {
  formularioInicial, ambulanciaVacia, validarTrabajo, payloadTrabajo, asociadosDeFormulario,
  ambulanciasQueAcabanConElTrabajo, pideEvento, conductoresDelTrabajo, nombresDe,
  palabraCoordinador,
} from '../../utils/trabajos.js';
import { textoSolapes, textoVehiculoOcupado } from '../../utils/miembrosAsignacion.js';
import { inicioYaPasado, AVISO_INICIO_PASADO, AVISO_INICIO_PASADO_PERSONAL, toInputDatetime } from '../../utils/dateUtils.js';
import { esEnlaceGoogleMaps, enlaceBusquedaMaps, MAX_ENLACE_MAPS } from '../../utils/mapas.js';
import { MAX_TELEFONO_CONTACTO } from '../../utils/telefono.js';
import { cruzaDias, horarioDentro, etiquetaDia, textoTramos } from '../../utils/jornadas.js';
import { TRABAJO_TIPOS, TIPO_LABELS } from '../../utils/constants.js';

/**
 * «Del presupuesto PR …» (v70): lo que dice el presupuesto, como referencia para
 * poner la salida y la vuelta a base, y lo contratado.
 */
function RecuadroPresupuesto({ referencia: r }) {
  return (
    <div className="rounded-lg border border-primary-200 bg-primary-50 px-3 py-2.5 text-sm space-y-1.5"
      data-testid="recuadro-presupuesto">
      <p className="font-medium text-neutral-900">Del presupuesto {r.numero}</p>
      <p className="text-neutral-700">
        {r.fechas ? `Servicio: ${r.fechas}` : 'Servicio sin fecha'}
        {r.horario ? ` · ${r.horario}` : ''}
      </p>
      {r.varios_dias && (
        <p className="text-xs text-warn-700" data-testid="aviso-varios-dias">
          Es de varios días: pon la salida del primer día y la vuelta del último, y se abrirá el horario por días.
        </p>
      )}
      <p className="text-xs text-neutral-500">
        Pon la salida y la vuelta a base de la ambulancia: no son las horas del servicio.
      </p>
      {r.conceptos?.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-neutral-700 space-y-0.5">
          {r.conceptos.map((c, i) => <li key={i}>{c}</li>)}
        </ul>
      )}
    </div>
  );
}

/**
 * Alta y edición de un trabajo (v33, el trabajo padre).
 *
 * Se rellena el trabajo, quién lo coordina (1..N, v35) y su EQUIPO (la gente asignada al
 * trabajo, vaya o no en una ambulancia). En el ALTA se pueden poner ya las
 * ambulancias que se sepan, o ninguna (2026-10-10): cada una es una
 * asignación, con sus responsables y su equipo, elegidos del equipo del
 * trabajo (salen primero) o de fuera. Al EDITAR, las ambulancias se añaden y
 * se cambian una a una desde la ficha del trabajo, que es donde se ve su estado.
 *
 * PREVISTO (v41): un trabajo que entra a semanas vista se puede dar de alta
 * sin coordinador ni ambulancias. Pasa a programado solo, cuando tiene
 * coordinador y al menos una ambulancia (lo decide el backend).
 *
 * DESDE UN PRESUPUESTO (v70, solo en el alta): `inicial` trae los valores ya
 * puestos (`trabajoDesdePresupuesto`) y `presupuesto` ({ id, referencia }) el
 * recuadro «Del presupuesto» y el enlace que se guarda. La salida y la vuelta
 * a base se dejan en blanco A PROPÓSITO: el servicio del presupuesto no es la
 * salida de la ambulancia, y se piden a mano.
 */
export default function TrabajoForm({ trabajo, onSaved, onClose, inicial, presupuesto }) {
  const isEdit = !!trabajo;
  const alta   = !isEdit;
  const { notify } = useNotification();

  const [vehicles, setVehicles] = useState([]);
  const [users,    setUsers]    = useState([]);
  const [saving,   setSaving]   = useState(false);
  const [errors,   setErrors]   = useState({});
  const [form,     setForm]     = useState(() => formularioInicial(trabajo, inicial));
  // Al cambiarle el fin a un trabajo, sus ambulancias abiertas que acababan
  // con él se mueven con él salvo que se desmarque (2026-10-19: alargado un
  // día, el día nuevo no llegaba a ninguna ambulancia)
  const [moverFin, setMoverFin] = useState(true);
  const acabanConEl = isEdit ? ambulanciasQueAcabanConElTrabajo(trabajo) : [];
  const cambiaFin = isEdit && !!form.fecha_fin && form.fecha_fin !== toInputDatetime(trabajo.fecha_fin);
  const ofrecerMoverFin = cambiaFin && acabanConEl.length > 0;
  // Encadenado (v61): alargar sus tramos más allá de la vuelta a base de su
  // salida la retrasa, y también el fin del padre. Se avisa antes de guardar.
  const [aviso, setAviso] = useState(null);
  const atrasoAlGuardar = () => {
    if (!trabajo?.trabajo_padre || !ofrecerMoverFin || !moverFin) return null;
    const vistas = new Set();
    const raices = acabanConEl.filter(a => a.tramo_de && a.raiz_fecha_fin && !vistas.has(a.tramo_de)
      && vistas.add(a.tramo_de))
      .map(a => ({ nombre: a.vehiculo_alias || a.matricula, finActual: toInputDatetime(a.raiz_fecha_fin),
                   finNuevo: form.fecha_fin }));
    return atrasoEncadenado({ raices, fin: form.fecha_fin,
      padreFin: toInputDatetime(trabajo.trabajo_padre.fecha_fin) });
  };

  useEffect(() => {
    vehiclesService.list({ limit: 100 }).then(r => setVehicles(r.data || [])).catch(console.error);
    usersService.list({ limit: 300 }).then(r => setUsers(r.data || [])).catch(console.error);
  }, []);

  const set = (field) => (e) => {
    setForm(f => ({ ...f, [field]: e.target.value }));
    // Las dos horas del evento comparten un solo error (`evento`)
    setErrors(er => ({ ...er, [field.startsWith('evento_') ? 'evento' : field]: '' }));
  };

  const setPrevisto = (e) => {
    setForm(f => ({ ...f, previsto: e.target.checked }));
    setErrors(er => ({ ...er, coordinadores: '' }));
  };

  const setCoordinadores = (lista) => {
    setForm(f => ({ ...f, coordinadores: lista }));
    setErrors(er => ({ ...er, coordinadores: '' }));
  };

  const setAmbulancia = (i, campo, valor) => {
    setForm(f => {
      const lista = [...f.asignaciones];
      lista[i] = { ...lista[i], [campo]: valor };
      return { ...f, asignaciones: lista };
    });
    setErrors(er => ({ ...er, asignaciones: '' }));
  };

  const setEquipo = (lista) => setForm(f => ({ ...f, usuarios: lista }));

  const setHorario = (horario) => {
    setForm(f => ({ ...f, horario }));
    setErrors(er => ({ ...er, horario: '' }));
  };
  // El horario por días (v39) se ofrece cuando el trabajo ocupa más de un
  // día, o si ya tiene uno (para poder quitarlo)
  const conHorario = cruzaDias(form.fecha_inicio, form.fecha_fin) || form.horario.length > 0;
  // Lo que hereda una ambulancia que sigue al trabajo: los días que tocan sus fechas
  const fechasDe = (amb) => [amb.fecha_inicio || form.fecha_inicio, amb.fecha_fin || form.fecha_fin];
  const heredado = (amb) => horarioDentro(form.horario, ...fechasDe(amb));
  // «Horario propio»: arranca con una copia de lo que heredaba, para retocarla
  const setHorarioPropio = (i, propio) => {
    setForm(f => {
      const lista = [...f.asignaciones];
      const amb = lista[i];
      lista[i] = { ...amb, horario_propio: propio,
        horario: propio ? horarioDentro(f.horario, amb.fecha_inicio || f.fecha_inicio, amb.fecha_fin || f.fecha_fin) : [] };
      return { ...f, asignaciones: lista };
    });
    setErrors(er => ({ ...er, asignaciones: '' }));
  };

  // Sin enlace de Maps, quien vaya verá una búsqueda con el texto de la
  // ubicación, que puede no llevar al sitio exacto: se avisa y se deja
  // comprobar adónde lleva antes de guardar.
  const busquedaMaps = !esEnlaceGoogleMaps(form.ubicacion_url) ? enlaceBusquedaMaps(form.ubicacion) : null;
  // Al elegir quién va en cada ambulancia, arriba la gente ya asociada al
  // trabajo (equipo, coordinador, quien va en otra ambulancia) y debajo el resto
  const delEquipo = asociadosDeFormulario(form);

  const anadirAmbulancia = (soloPersonal = false) =>
    setForm(f => ({ ...f, asignaciones: [...f.asignaciones, ambulanciaVacia({ soloPersonal })] }));
  const quitarAmbulancia = (i) =>
    setForm(f => ({ ...f, asignaciones: f.asignaciones.filter((_, j) => j !== i) }));

  // Una ambulancia solo puede ir una vez (D5): cada selector ofrece las que no
  // estén ya elegidas en otra fila, más la suya para poder mostrarla.
  const vehiculosLibres = (propio) => {
    const usados = new Set(form.asignaciones.map(a => String(a.vehicle_id)).filter(Boolean));
    return vehicles.filter(v => String(v.id) === String(propio) || !usados.has(String(v.id)));
  };

  const handleSubmit = async (ev, { confirmado = false } = {}) => {
    ev?.preventDefault?.();
    const e = validarTrabajo(form, { alta });
    setErrors(e);
    if (Object.keys(e).length) return;
    const atraso = confirmado ? null : atrasoAlGuardar();
    if (atraso) { setAviso(atraso); return; }
    setSaving(true);
    try {
      const payload = {
        ...payloadTrabajo(form, { alta, presupuestoId: alta ? presupuesto?.id : null }),
        ...(ofrecerMoverFin && moverFin ? { mover_fin_ambulancias: true } : {}),
      };
      const guardado = isEdit
        ? await trabajosService.update(trabajo.id, payload)
        : await trabajosService.create(payload);

      notify.success(isEdit ? 'Trabajo actualizado' : 'Trabajo creado');
      const quedan = guardado?.ambulancias_no_alargadas || [];
      if (quedan.length) {
        notify.warning(`No se ha cambiado el fin de ${quedan.map(a => a.nombre).join(', ')}: empieza${
          quedan.length > 1 ? 'n' : ''} después del fin nuevo o ya tiene${quedan.length > 1 ? 'n' : ''
        } jornadas fichadas más tarde. Revísal${quedan.length > 1 ? 'as' : 'a'} a mano.`, 12000);
      }
      const alargadas = guardado?.ambulancias_alargadas || 0;
      if (alargadas) {
        notify.info(alargadas === 1 ? 'Su ambulancia termina ahora con el trabajo'
          : `Sus ${alargadas} ambulancias terminan ahora con el trabajo`, 8000);
      }
      // El retraso de la salida y del padre, si no se ha podido avisar antes
      for (const texto of guardado?.avisos_encadenado || []) {
        if (!(confirmado && texto === MSG_ENCADENADO_ATRASADO)) notify.warning(texto, 12000);
      }
      // Avisos por ambulancia, como al crear una asignación: lo guardado,
      // guardado está; solo se cuenta.
      for (const a of guardado?.avisos_alta || []) {
        const solapes = textoSolapes(a.solapes);
        if (solapes) notify.warning(solapes, 10000);
        const ocupada = textoVehiculoOcupado(a.vehiculo_ocupado);
        if (ocupada) notify.warning(ocupada, 10000);
        if (a.fuera_del_trabajo) {
          notify.warning('Aviso: las horas de una ambulancia se salen de las del trabajo', 10000);
        }
      }
      onSaved(guardado);
    } catch (err) {
      notify.error(err.response?.data?.message || 'Error al guardar');
    } finally {
      setSaving(false);
      setAviso(null);
    }
  };

  return (
    <>
    <Modal
      isOpen
      // Con el aviso abierto, Escape (que llega a los dos) solo cierra el aviso
      onClose={aviso ? () => setAviso(null) : onClose}
      title={isEdit ? 'Editar trabajo' : 'Nuevo trabajo'}
      size="lg"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Cancelar</button>
          <button className="btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? 'Guardando...' : (isEdit ? 'Actualizar' : 'Crear trabajo')}
          </button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {alta && presupuesto?.referencia && <RecuadroPresupuesto referencia={presupuesto.referencia} />}

        {/* Previsto (v41): en el alta lo elige quien lo crea; al editar uno
            previsto, se recuerda qué le falta para pasar a programado */}
        {alta ? (
          <label className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer ${
            form.previsto ? 'border-bad-200 bg-bad-50' : 'border-neutral-200'}`}
            data-testid="marcar-previsto">
            <input type="checkbox" className="mt-0.5" checked={form.previsto} onChange={setPrevisto} />
            <span className="text-sm">
              <span className="font-medium text-neutral-900">Trabajo previsto</span>
              <span className="block text-xs text-neutral-500 mt-0.5">
                Entra con tiempo y aún no se sabe qué ambulancias ni quién lo coordina. Se puede
                crear sin ellos; pasa a programado solo en cuanto tenga {palabraCoordinador(form)} y al menos
                una ambulancia.
              </span>
            </span>
          </label>
        ) : form.previsto && (
          <div className="rounded-lg border border-bad-200 bg-bad-50 px-3 py-2.5 text-xs text-bad-700"
            data-testid="aviso-previsto">
            Trabajo previsto: pasa a programado en cuanto tenga {palabraCoordinador(form)} y al menos una
            ambulancia. Las ambulancias se añaden desde la ficha del trabajo.
          </div>
        )}

        {/* Pruebas/formación (v74): al crear y al editar (por si se olvidó) */}
        <label className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer ${
          form.formacion ? 'border-warn-200 bg-warn-50' : 'border-neutral-200'}`}
          data-testid="marcar-formacion">
          <input type="checkbox" className="mt-0.5" checked={!!form.formacion}
            onChange={e => setForm(f => ({ ...f, formacion: e.target.checked }))} />
          <span className="text-sm">
            <span className="font-medium text-neutral-900">Trabajo de pruebas / formación</span>
            <span className="block text-xs text-neutral-500 mt-0.5">
              Para formar a gente nueva. Se hace como uno normal, pero sus horas no cuentan
              en los informes.
            </span>
          </span>
        </label>

        <CasillaFotosOpcionales checked={!!form.fotos_opcionales}
          onChange={v => setForm(f => ({ ...f, fotos_opcionales: v }))}
          nota={trabajo?.trabajo_padre
            ? `Las ambulancias que siguen en la misma salida que ${trabajo.trabajo_padre.identificador} van según lo que diga ese trabajo.`
            : undefined} />

        {/* Título */}
        <div>
          <label className="label">Título <span className="text-bad-500">*</span></label>
          <input type="text" className={`input ${errors.nombre ? 'input-error' : ''}`}
            value={form.nombre} onChange={set('nombre')} placeholder="Ej.: Cobertura maratón de Madrid" />
          {errors.nombre && <p className="field-error">{errors.nombre}</p>}
        </div>

        {/* Descripción */}
        <div>
          <label className="label">Descripción</label>
          <textarea className="input min-h-20 resize-y" value={form.descripcion}
            onChange={set('descripcion')}
            placeholder="Qué hay que hacer, punto de encuentro, contacto…" />
          <p className="text-xs text-neutral-500 mt-1">La ve todo el que vaya en cualquiera de las ambulancias.</p>
        </div>

        {/* Ubicación y tipo */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Ubicación</label>
            <input type="text" className={`input ${errors.ubicacion ? 'input-error' : ''}`}
              value={form.ubicacion} onChange={set('ubicacion')} maxLength={255}
              placeholder="Nombre del sitio o dirección" />
            {errors.ubicacion && <p className="field-error">{errors.ubicacion}</p>}
          </div>
          <div>
            <label className="label">Tipo</label>
            <select className="input" value={form.tipo} onChange={set('tipo')}>
              {Object.values(TRABAJO_TIPOS).map(tipo => (
                <option key={tipo} value={tipo}>{TIPO_LABELS[tipo]}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Enlace de Google Maps (v34): el punto exacto */}
        <div>
          <label className="label">Enlace de Google Maps</label>
          <input type="url" inputMode="url" autoComplete="off"
            className={`input ${errors.ubicacion_url ? 'input-error' : ''}`}
            value={form.ubicacion_url} onChange={set('ubicacion_url')} maxLength={MAX_ENLACE_MAPS}
            placeholder="https://maps.app.goo.gl/…" />
          {errors.ubicacion_url ? (
            <p className="field-error">{errors.ubicacion_url}</p>
          ) : (
            <p className="text-xs text-neutral-500 mt-1">
              Opcional. En Google Maps, busca el sitio, pulsa «Compartir», copia el enlace y pégalo aquí.
            </p>
          )}
          {busquedaMaps && (
            <div className="mt-2 rounded-lg border border-warn-200 bg-warn-50 px-3 py-2 text-xs text-warn-700"
              data-testid="aviso-ubicacion-imprecisa">
              Sin enlace, quien vaya en el trabajo verá «Buscar en Google Maps» con el texto de la
              ubicación, y la búsqueda puede no llevar al sitio exacto. Revisa adónde lleva o pega el
              enlace.{' '}
              <a href={busquedaMaps} target="_blank" rel="noopener noreferrer"
                className="font-medium underline whitespace-nowrap">
                Comprobar en Google Maps
              </a>
            </div>
          )}
        </div>

        {/* Teléfono de contacto del servicio/paciente (v75): lo ve toda la gente del trabajo */}
        <div>
          <label className="label">Teléfono de contacto del servicio/paciente</label>
          <input type="tel" inputMode="tel" autoComplete="off"
            className={`input ${errors.telefono_contacto ? 'input-error' : ''}`}
            value={form.telefono_contacto} onChange={set('telefono_contacto')} maxLength={MAX_TELEFONO_CONTACTO}
            placeholder="600 12 34 56" data-testid="input-telefono-contacto" />
          {errors.telefono_contacto ? (
            <p className="field-error">{errors.telefono_contacto}</p>
          ) : (
            <p className="text-xs text-neutral-500 mt-1">
              Opcional. De quien gestiona el evento o del paciente del traslado. Lo ve toda la gente del trabajo.
            </p>
          )}
        </div>

        {/* Fechas: el trabajo va de la salida de base a la vuelta (v42) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Inicio: salida de base <span className="text-bad-500">*</span></label>
            <input type="datetime-local" className={`input ${errors.fecha_inicio ? 'input-error' : ''}`}
              value={form.fecha_inicio} onChange={set('fecha_inicio')} />
            {errors.fecha_inicio && <p className="field-error">{errors.fecha_inicio}</p>}
          </div>
          <div>
            <label className="label">Fin: vuelta a base <span className="text-bad-500">*</span></label>
            <input type="datetime-local" className={`input ${errors.fecha_fin ? 'input-error' : ''}`}
              value={form.fecha_fin} onChange={set('fecha_fin')} />
            {errors.fecha_fin && <p className="field-error">{errors.fecha_fin}</p>}
          </div>
        </div>
        {/* Horas del evento (v42), dentro del trabajo y opcionales. En uno de
            varios días no se piden: el horario por días hace de evento */}
        {pideEvento(form) && (
          <div data-testid="evento-trabajo">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="label" htmlFor="evento-desde">Inicio del evento</label>
                <input id="evento-desde" type="time" className={`input ${errors.evento ? 'input-error' : ''}`}
                  value={form.evento_desde} onChange={set('evento_desde')} />
              </div>
              <div>
                <label className="label" htmlFor="evento-hasta">Fin del evento</label>
                <input id="evento-hasta" type="time" className={`input ${errors.evento ? 'input-error' : ''}`}
                  value={form.evento_hasta} onChange={set('evento_hasta')} />
              </div>
            </div>
            {errors.evento ? (
              <p className="field-error">{errors.evento}</p>
            ) : (
              <p className="text-xs text-neutral-500 mt-1">
                Opcional. Lo contratado (el partido, la carrera…), dentro de la salida y la vuelta a base.
                El técnico solo tendrá que explicar por qué termina antes si acaba antes de este fin.
              </p>
            )}
          </div>
        )}
        {ofrecerMoverFin && (
          <label className="flex items-start gap-2.5 rounded-lg border border-neutral-200 px-3 py-2.5 cursor-pointer"
            data-testid="mover-fin-ambulancias">
            <input type="checkbox" className="mt-0.5" checked={moverFin}
              aria-label={`Cambiar también el fin de ${acabanConEl.length === 1 ? 'su ambulancia' : `sus ${acabanConEl.length} ambulancias`}`}
              onChange={e => setMoverFin(e.target.checked)} />
            <span className="text-sm">
              <span className="font-medium text-neutral-900">
                Cambiar también el fin de {acabanConEl.length === 1 ? 'su ambulancia'
                  : `sus ${acabanConEl.length} ambulancias`}
              </span>
              <span className="block text-xs text-neutral-500 mt-0.5">
                {acabanConEl.map(a => (a.solo_personal ? 'Solo personal' : a.vehiculo_alias || a.matricula)).join(', ')}
                {acabanConEl.length === 1 ? ' acababa' : ' acababan'} con el trabajo
                {acabanConEl.some(a => a.estado === 'activa') ? ' (aunque esté en curso)' : ''}.
                {form.fecha_fin > toInputDatetime(trabajo.fecha_fin)
                  ? ' Con el fin nuevo reciben el horario de los días que añadas, también con horario propio.'
                  : ' La que empiece después del fin nuevo o ya haya fichado más tarde se queda como está.'}
                {' '}Lo ya fichado no se toca.
              </span>
            </span>
          </label>
        )}

        {/* Horario por días (v39): lo heredan las ambulancias, y en cada día
            su responsable pulsa «Inicio de jornada» y «Fin de jornada» */}
        {conHorario && (
          <div>
            <label className="label">Horario por días</label>
            <p className="text-xs text-neutral-500 mb-2">
              Cada día, un conductor de cada ambulancia pulsa «Inicio de jornada» y «Fin de jornada».
              Las fotos de inicio se hacen una vez, el primer día en base, y las de fin al volver el
              último. Todas las ambulancias siguen este horario salvo que se les ponga uno propio.
            </p>
            <HorarioJornadas value={form.horario} onChange={setHorario}
              fechaInicio={form.fecha_inicio} fechaFin={form.fecha_fin} error={errors.horario}
              horasSugeridas={presupuesto && inicial?.evento_desde && inicial?.evento_hasta
                ? { desde: inicial.evento_desde, hasta: inicial.evento_hasta } : undefined} />
          </div>
        )}

        {/* Coordinadores (D1: cualquier usuario activo; no hace falta que vaya).
            Uno o varios (v35), todos con las mismas funciones */}
        <div>
          {/* v65: misma función, otra palabra («Conductor») para quien la lleve */}
          <label className="flex items-center gap-2 mb-2 cursor-pointer text-sm text-neutral-700"
            data-testid="coordinador-como-conductor">
            <input type="checkbox" checked={!!form.coordinador_como_conductor}
              onChange={e => setForm(f => ({ ...f, coordinador_como_conductor: e.target.checked }))} />
            Llamarlo «Conductor» en vez de «Coordinador»
          </label>
          <label className="label">
            {palabraCoordinador(form, { plural: true, mayuscula: true })} {form.previsto
              ? <span className="text-neutral-400 font-normal">(cuando se sepa)</span>
              : <span className="text-bad-500">*</span>}
          </label>
          <ListaMiembros
            users={users}
            lista={form.coordinadores}
            ocupados={form.coordinadores}
            onChange={setCoordinadores}
            minimo={1}
            textoAnadir={`Añadir otro ${palabraCoordinador(form)}`}
            error={!!errors.coordinadores}
          />
          <p className="text-xs text-neutral-500 mt-1">
            Ven todas las ambulancias del trabajo y cualquiera de ellos lo cierra cuando
            todas han terminado. No hace falta que vayan en ninguna.
            {form.coordinador_como_conductor && ' En la app se les llama «Conductor».'}
          </p>
          {errors.coordinadores && <p className="field-error">{errors.coordinadores}</p>}
        </div>

        {/* Equipo del trabajo: la gente asignada, vaya o no en una ambulancia */}
        <div>
          <label className="label">Equipo del trabajo</label>
          <p className="text-xs text-neutral-500 mb-2">
            La gente asignada al trabajo: ven la ficha y quién va en cada ambulancia.
            Al elegir los conductores o el equipo de una ambulancia salen los primeros,
            aunque se puede elegir a cualquiera. Los conductores entran solos.
          </p>
          {isEdit && conductoresDelTrabajo(trabajo).length > 0 && (
            <p className="text-xs text-neutral-600 mb-2" data-testid="conductores-equipo">
              Conductores (entran solos): {nombresDe(conductoresDelTrabajo(trabajo))}
            </p>
          )}
          <ListaMiembros
            users={users}
            lista={form.usuarios}
            ocupados={form.usuarios}
            onChange={setEquipo}
            minimo={0}
            textoAnadir="Añadir al equipo del trabajo"
          />
        </div>

        {/* Ambulancias: solo en el alta, y opcionales */}
        {alta && (
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="label mb-0">Ambulancias y personal</label>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => anadirAmbulancia(false)} className="btn-secondary text-xs px-2 py-1">
                  + Añadir ambulancia
                </button>
                <button type="button" onClick={() => anadirAmbulancia(true)} className="btn-secondary text-xs px-2 py-1"
                  data-testid="anadir-solo-personal">
                  + Solo personal
                </button>
              </div>
            </div>
            <p className="text-xs text-neutral-500 mb-2">
              Las que ya se sepan; si no, se añaden después desde la ficha del trabajo.
              Los conductores (uno o varios) inician, documentan y finalizan su ambulancia y
              entran solos en el equipo del trabajo; su equipo va con ellos y la ve, pero no la opera. «Solo
              personal» es un grupo sin ambulancia, con sus responsables, que también
              puede iniciar y finalizar el {palabraCoordinador(form)}.
            </p>
            {errors.asignaciones && <p className="field-error mb-2">{errors.asignaciones}</p>}
            <div className="space-y-3">
              {form.asignaciones.map((amb, i) => {
                const ocupados = [...amb.responsables, ...amb.personal];
                return (
                  <div key={i} className="p-3 bg-neutral-50 rounded-lg border border-neutral-200 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-neutral-600">
                        {amb.solo_personal ? `Solo personal (sin ambulancia) · ${i + 1}` : `Ambulancia ${i + 1}`}
                      </span>
                      <button type="button" onClick={() => quitarAmbulancia(i)}
                        className="text-bad-500 hover:text-bad-600 text-xs">Quitar</button>
                    </div>
                    {!amb.solo_personal && (
                    <div>
                      <label className="label text-xs">Vehículo</label>
                      <select className="input text-sm" value={amb.vehicle_id}
                        onChange={e => setAmbulancia(i, 'vehicle_id', e.target.value)}>
                        <option value="">Seleccionar...</option>
                        {vehiculosLibres(amb.vehicle_id).map(v => (
                          <option key={v.id} value={v.id}>{v.alias} ({v.matricula})</option>
                        ))}
                      </select>
                    </div>
                    )}
                    <div>
                      <label className="label text-xs">
                        {amb.solo_personal ? 'Responsables' : 'Conductores'} <span className="text-bad-500">*</span>
                      </label>
                      <ListaMiembros
                        users={users}
                        lista={amb.responsables}
                        ocupados={ocupados}
                        onChange={lista => setAmbulancia(i, 'responsables', lista)}
                        minimo={1}
                        textoAnadir={amb.solo_personal ? 'Añadir otro responsable' : 'Añadir otro conductor'}
                        error={!!errors.asignaciones}
                        destacados={delEquipo}
                      />
                      {!amb.solo_personal && (
                        <p className="text-xs text-neutral-500 mt-1">
                          Cualquiera de ellos inicia, hace las fotos, las jornadas y finaliza la
                          ambulancia. Entran solos en el equipo del trabajo. El trabajo lo cierra el {palabraCoordinador(form)}.
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="label text-xs">Equipo (opcional)</label>
                      <ListaMiembros
                        users={users}
                        lista={amb.personal}
                        ocupados={ocupados}
                        onChange={lista => setAmbulancia(i, 'personal', lista)}
                        minimo={0}
                        textoAnadir="Añadir al equipo"
                        destacados={delEquipo}
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label className="label text-xs">Inicio (si no es el del trabajo)</label>
                        <input type="datetime-local" className="input text-sm" value={amb.fecha_inicio}
                          onChange={e => setAmbulancia(i, 'fecha_inicio', e.target.value)} />
                      </div>
                      <div>
                        <label className="label text-xs">Fin (si no es el del trabajo)</label>
                        <input type="datetime-local" className="input text-sm" value={amb.fecha_fin}
                          onChange={e => setAmbulancia(i, 'fecha_fin', e.target.value)} />
                      </div>
                    </div>
                    {/* En blanco es la del trabajo: es la que guardará el backend */}
                    {inicioYaPasado(amb.fecha_inicio || form.fecha_inicio) && (
                      <p className="text-xs text-warn-700" data-testid="aviso-inicio-pasado">
                        {amb.solo_personal ? AVISO_INICIO_PASADO_PERSONAL : AVISO_INICIO_PASADO}
                      </p>
                    )}
                    {(form.horario.length > 0 || amb.horario_propio || cruzaDias(...fechasDe(amb))) && (
                      <div data-testid={`horario-ambulancia-${i}`}>
                        <label className="label text-xs">
                          Horario por días de {amb.solo_personal ? 'este grupo' : 'esta ambulancia'}
                        </label>
                        <div className="flex flex-wrap gap-4 text-sm mb-2">
                          <label className="flex items-center gap-1.5">
                            <input type="radio" checked={!amb.horario_propio}
                              onChange={() => setHorarioPropio(i, false)} />
                            Igual que el trabajo
                          </label>
                          <label className="flex items-center gap-1.5">
                            <input type="radio" checked={!!amb.horario_propio}
                              onChange={() => setHorarioPropio(i, true)} />
                            Horario propio
                          </label>
                        </div>
                        {amb.horario_propio ? (
                          <HorarioJornadas value={amb.horario}
                            onChange={h => setAmbulancia(i, 'horario', h)}
                            fechaInicio={fechasDe(amb)[0]} fechaFin={fechasDe(amb)[1]} />
                        ) : heredado(amb).length ? (
                          <ul className="text-xs text-neutral-600 space-y-0.5">
                            {heredado(amb).map(d => (
                              <li key={d.dia}>{etiquetaDia(d.dia)}: {textoTramos(d.tramos)}</li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-xs text-neutral-500">
                            El trabajo no tiene horario por días en las fechas de {amb.solo_personal ? 'este grupo' : 'esta ambulancia'}.
                          </p>
                        )}
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {!amb.solo_personal && (
                      <div>
                        <label className="label text-xs">Km inicio</label>
                        <input type="text" inputMode="numeric" className="input text-sm"
                          value={amb.km_inicio} placeholder="Opcional"
                          onChange={e => setAmbulancia(i, 'km_inicio', e.target.value)} />
                      </div>
                      )}
                      <div className={amb.solo_personal ? 'sm:col-span-3' : 'sm:col-span-2'}>
                        <label className="label text-xs">{amb.solo_personal ? 'Notas para este grupo' : 'Notas para esta ambulancia'}</label>
                        <input type="text" className="input text-sm" value={amb.notas} maxLength={1000}
                          placeholder="Opcional"
                          onChange={e => setAmbulancia(i, 'notas', e.target.value)} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </form>
    </Modal>
    {/* Fuera del Modal del formulario: dentro, el `fixed` quedaría preso del panel animado */}
    <AvisoEncadenadoAtrasado atraso={aviso} padre={trabajo?.trabajo_padre?.identificador} guardando={saving}
      onVolver={() => setAviso(null)} onGuardar={() => handleSubmit(null, { confirmado: true })} />
    </>
  );
}
