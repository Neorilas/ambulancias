import React, { useState, useEffect } from 'react';
import Modal from '../common/Modal.jsx';
import CasillaFotosOpcionales from './CasillaFotosOpcionales.jsx';
import AvisoEncadenadoAtrasado from './AvisoEncadenadoAtrasado.jsx';
import ListaMiembros from '../common/ListaMiembros.jsx';
import { trabajosService } from '../../services/trabajos.service.js';
import { vehiclesService } from '../../services/vehicles.service.js';
import { usersService } from '../../services/users.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import {
  formularioInicial, ambulanciaVacia, validarTrabajo, payloadTrabajo, asociadosDeFormulario,
  coordinadoresDe, coordinaComoConductor, palabraCoordinador, esDeFormacion, tieneFotosOpcionales,
} from '../../utils/trabajos.js';
import {
  payloadEncadenado, padreSinEvento, ambulanciasEncadenables, equipoPrecargado,
  atrasoEncadenado, MSG_ENCADENADO_ATRASADO,
} from '../../utils/encadenados.js';
import { textoSolapes, textoVehiculoOcupado } from '../../utils/miembrosAsignacion.js';
import { esEnlaceGoogleMaps, enlaceBusquedaMaps, MAX_ENLACE_MAPS } from '../../utils/mapas.js';
import { MAX_TELEFONO_CONTACTO } from '../../utils/telefono.js';
import { toInputDatetime, toUtcIso, formatHora } from '../../utils/dateUtils.js';
import { TRABAJO_TIPOS, TIPO_LABELS } from '../../utils/constants.js';

/**
 * Alta de un trabajo ENCADENADO (v61, mapa §6.1): otro trabajo, de cualquier
 * tipo, que va tras otro con la misma salida de la ambulancia (una cobertura
 * de 9:00 a 13:00 y un traslado a las 13:30). Sale del botón «+ Trabajo
 * encadenado» de la ficha del trabajo padre.
 *
 * Va precargado con todo igual que el padre: tipo, coordinadores y UNA FILA POR
 * CADA ambulancia encadenable del padre, con sus conductores y su equipo (cada
 * una se puede quitar, menos la última). El equipo del trabajo lleva solo a
 * quien no va en ninguna ambulancia del padre. Cada fila con la MISMA
 * ambulancia es un tramo de su salida (sin fotos entre medias); con otra, una
 * salida propia. Los horarios del formulario son los del evento; la vuelta a
 * base (una, para todas) solo se pide si alguna sigue en la misma salida.
 */
export default function TrabajoEncadenadoForm({ trabajo, onSaved, onClose }) {
  const { notify } = useNotification();
  const [vehicles, setVehicles] = useState([]);
  const [users,    setUsers]    = useState([]);
  const [saving,   setSaving]   = useState(false);
  const [errors,   setErrors]   = useState({});
  const [vuelta,   setVuelta]   = useState(null);   // null = la de por defecto
  // Lo que se va a retrasar al guardar (vuelta a base y fin del padre): se
  // enseña antes de mandar, con «Volver» / «Guardar igual»
  const [aviso,    setAviso]    = useState(null);

  const origen = ambulanciasEncadenables(trabajo);
  const [form, setForm] = useState(() => {
    const base = formularioInicial(null);
    return {
      ...base,
      tipo: trabajo.tipo || base.tipo,
      coordinadores: coordinadoresDe(trabajo).length ? coordinadoresDe(trabajo).map(c => c.id) : [''],
      // v65: hereda del anterior cómo se llama a su coordinador
      coordinador_como_conductor: coordinaComoConductor(trabajo),
      // v74: el que va tras uno de formación también lo es
      formacion: esDeFormacion(trabajo),
      // v78: se hereda igual; solo cuenta en las ambulancias con salida propia
      fotos_opcionales: tieneFotosOpcionales(trabajo),
      usuarios: equipoPrecargado(trabajo),
      asignaciones: origen.map(a => ({
        ...ambulanciaVacia(),
        clave: a.id,
        vehicle_id: String(a.vehicle_id),
        responsables: (a.responsables || []).length ? a.responsables.map(r => r.id) : [''],
        personal: (a.personal || []).map(p => p.id),
      })),
    };
  });
  // Las que siguen en la misma salida: su vehículo es el de una del padre
  const sigueEnSalida = (amb) => origen.some(a => String(a.vehicle_id) === String(amb.vehicle_id));
  const algunaMisma = form.asignaciones.some(sigueEnSalida);

  useEffect(() => {
    vehiclesService.list({ limit: 100 }).then(r => setVehicles(r.data || [])).catch(console.error);
    usersService.list({ limit: 300 }).then(r => setUsers(r.data || [])).catch(console.error);
  }, []);

  const set = (campo) => (e) => {
    setForm(f => ({ ...f, [campo]: e.target.value }));
    setErrors(er => ({ ...er, [campo]: '' }));
  };
  const setAmb = (i, campo, valor) => {
    setForm(f => ({ ...f, asignaciones: f.asignaciones.map((a, j) => (j === i ? { ...a, [campo]: valor } : a)) }));
    setErrors(er => ({ ...er, asignaciones: '' }));
  };
  const quitarAmb = (i) => {
    setForm(f => (f.asignaciones.length <= 1 ? f : { ...f, asignaciones: f.asignaciones.filter((_, j) => j !== i) }));
  };

  // La vuelta a base por defecto: el mayor entre la más tardía de las que siguen
  // en la misma salida y una hora después de acabar este evento
  const vueltaPorDefecto = () => {
    const vueltas = form.asignaciones.filter(sigueEnSalida).flatMap(amb =>
      origen.filter(a => String(a.vehicle_id) === String(amb.vehicle_id)).map(a => new Date(a.fecha_fin).getTime()));
    const mayorActual = vueltas.length ? Math.max(...vueltas) : null;
    if (!form.fecha_fin) return mayorActual ? toInputDatetime(new Date(mayorActual)) : '';
    const finMasHora = new Date(`${toUtcIso(form.fecha_fin)}Z`).getTime() + 3600000;
    return toInputDatetime(new Date(Math.max(finMasHora, mayorActual ?? 0)));
  };
  const vueltaEfectiva = vuelta ?? vueltaPorDefecto();

  // Avisos (no bloquean)
  const finEventoPadre = trabajo.evento_fin ? toInputDatetime(trabajo.evento_fin) : null;
  const empiezaAntes = algunaMisma && !!finEventoPadre && !!form.fecha_inicio && form.fecha_inicio < finEventoPadre;
  const sinEventoPadre = algunaMisma && padreSinEvento(trabajo);
  const busquedaMaps = !esEnlaceGoogleMaps(form.ubicacion_url) ? enlaceBusquedaMaps(form.ubicacion) : null;
  const delEquipo = asociadosDeFormulario(form);
  // Una persona no puede ir en dos ambulancias a la vez
  const ocupados = form.asignaciones.flatMap(a => [...a.responsables, ...a.personal]);
  const haySalidaPropia = form.asignaciones.some(a => !sigueEnSalida(a));

  // Lo que el backend va a retrasar: la vuelta a base de cada salida que
  // sigue (si la elegida es posterior) y el fin del padre, para envolver a los dos
  const atrasoAlGuardar = () => {
    if (!algunaMisma) return null;
    const raices = form.asignaciones.filter(sigueEnSalida).map(amb => {
      const a = origen.find(o => String(o.vehicle_id) === String(amb.vehicle_id));
      return { nombre: a.vehiculo_alias || a.matricula, finActual: toInputDatetime(a.fecha_fin), finNuevo: vueltaEfectiva };
    });
    return atrasoEncadenado({ raices, fin: form.fecha_fin, padreFin: toInputDatetime(trabajo.fecha_fin) });
  };

  const handleSubmit = async (ev, { confirmado = false } = {}) => {
    ev?.preventDefault?.();
    const e = validarTrabajo(form, { alta: true });
    if (algunaMisma && !e.fecha_fin && vueltaEfectiva < form.fecha_fin) {
      e.vuelta = 'La vuelta a base no puede ser anterior al fin del evento';
    }
    setErrors(e);
    if (Object.keys(e).length) return;
    const atraso = confirmado ? null : atrasoAlGuardar();
    if (atraso) { setAviso(atraso); return; }
    setSaving(true);
    try {
      // Sin salida propia la casilla no se ve: no se guarda marcada a escondidas,
      // o una ambulancia añadida después nacería con las fotos opcionales
      const visto = { ...form, fotos_opcionales: haySalidaPropia && form.fotos_opcionales };
      const payload = payloadEncadenado(payloadTrabajo(visto, { alta: true }), {
        padreId: trabajo.id, ambulancias: origen, vuelta: vueltaEfectiva,
      });
      const guardado = await trabajosService.create(payload);
      notify.success(algunaMisma ? 'Trabajo encadenado creado' : 'Trabajo enlazado creado');
      for (const a of guardado?.avisos_alta || []) {
        const solapes = textoSolapes(a.solapes);
        if (solapes) notify.warning(solapes, 10000);
        const ocupada = textoVehiculoOcupado(a.vehiculo_ocupado);
        if (ocupada) notify.warning(ocupada, 10000);
        for (const texto of a.avisos_encadenado || []) {
          // El del retraso ya se ha visto antes de guardar
          if (!(confirmado && texto === MSG_ENCADENADO_ATRASADO)) notify.warning(texto, 10000);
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
      title={`Trabajo encadenado tras ${trabajo.identificador}`}
      size="lg"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Cancelar</button>
          <button className="btn-primary" onClick={handleSubmit} disabled={saving}>
            {saving ? 'Guardando...' : 'Crear trabajo encadenado'}
          </button>
        </>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5" data-testid="form-encadenado">
        <p className="text-sm text-neutral-600">
          Otro trabajo tras «{trabajo.nombre}». Todo viene igual que el trabajo anterior; cámbialo si no es así.
        </p>

        <div>
          <label className="label">Título <span className="text-bad-500">*</span></label>
          <input type="text" className={`input ${errors.nombre ? 'input-error' : ''}`}
            value={form.nombre} onChange={set('nombre')} placeholder="Ej.: Traslado al hospital" />
          {errors.nombre && <p className="field-error">{errors.nombre}</p>}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Tipo</label>
            <select className="input" value={form.tipo} onChange={set('tipo')}>
              {Object.values(TRABAJO_TIPOS).map(tipo => (
                <option key={tipo} value={tipo}>{TIPO_LABELS[tipo]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Ubicación</label>
            <input type="text" className={`input ${errors.ubicacion ? 'input-error' : ''}`}
              value={form.ubicacion} onChange={set('ubicacion')} maxLength={255}
              placeholder="Nombre del sitio o dirección" />
            {errors.ubicacion && <p className="field-error">{errors.ubicacion}</p>}
          </div>
        </div>

        <div>
          <label className="label">Enlace de Google Maps</label>
          <input type="url" inputMode="url" autoComplete="off"
            className={`input ${errors.ubicacion_url ? 'input-error' : ''}`}
            value={form.ubicacion_url} onChange={set('ubicacion_url')} maxLength={MAX_ENLACE_MAPS}
            placeholder="https://maps.app.goo.gl/…" />
          {errors.ubicacion_url && <p className="field-error">{errors.ubicacion_url}</p>}
          {busquedaMaps && !errors.ubicacion_url && (
            <p className="text-xs text-warn-700 mt-1" data-testid="aviso-ubicacion-imprecisa">
              Sin enlace, se verá una búsqueda con el texto de la ubicación.{' '}
              <a href={busquedaMaps} target="_blank" rel="noopener noreferrer" className="font-medium underline">
                Comprobar en Google Maps
              </a>
            </p>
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
              Opcional. De quien gestiona el evento o del paciente del traslado.
            </p>
          )}
        </div>

        <div>
          <label className="label">Descripción</label>
          <textarea className="input min-h-20 resize-y" value={form.descripcion} onChange={set('descripcion')} />
        </div>

        {haySalidaPropia && (
          <CasillaFotosOpcionales checked={!!form.fotos_opcionales}
            onChange={v => setForm(f => ({ ...f, fotos_opcionales: v }))}
            nota={algunaMisma
              ? `Las ambulancias que siguen en la misma salida que ${trabajo.identificador} van según lo que diga ese trabajo.`
              : undefined} />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Inicio previsto del evento <span className="text-bad-500">*</span></label>
            <input type="datetime-local" className={`input ${errors.fecha_inicio ? 'input-error' : ''}`}
              value={form.fecha_inicio} onChange={set('fecha_inicio')} />
            {errors.fecha_inicio && <p className="field-error">{errors.fecha_inicio}</p>}
          </div>
          <div>
            <label className="label">Fin previsto del evento <span className="text-bad-500">*</span></label>
            <input type="datetime-local" className={`input ${errors.fecha_fin ? 'input-error' : ''}`}
              value={form.fecha_fin} onChange={set('fecha_fin')} />
            {errors.fecha_fin && <p className="field-error">{errors.fecha_fin}</p>}
          </div>
        </div>
        {empiezaAntes && (
          <p className="text-xs text-warn-700" data-testid="aviso-antes-del-evento">
            Empieza antes de que acabe el evento anterior ({formatHora(trabajo.evento_fin)}): solo se puede
            tener un evento abierto a la vez.
          </p>
        )}
        {sinEventoPadre && (
          <p className="text-xs text-warn-700" data-testid="aviso-padre-sin-evento">
            El trabajo anterior no tiene horas de evento: sus horas previstas se solaparán con este.
            Ponle el evento desde «Editar».
          </p>
        )}

        <div>
          <label className="flex items-center gap-2 mb-2 cursor-pointer text-sm text-neutral-700"
            data-testid="coordinador-como-conductor">
            <input type="checkbox" checked={!!form.coordinador_como_conductor}
              onChange={e => setForm(f => ({ ...f, coordinador_como_conductor: e.target.checked }))} />
            Llamarlo «Conductor» en vez de «Coordinador»
          </label>
          <label className="label">{palabraCoordinador(form, { plural: true, mayuscula: true })} <span className="text-bad-500">*</span></label>
          <ListaMiembros users={users} lista={form.coordinadores} ocupados={form.coordinadores}
            onChange={lista => { setForm(f => ({ ...f, coordinadores: lista })); setErrors(er => ({ ...er, coordinadores: '' })); }}
            minimo={1} textoAnadir={`Añadir otro ${palabraCoordinador(form)}`} error={!!errors.coordinadores} />
          {errors.coordinadores && <p className="field-error">{errors.coordinadores}</p>}
        </div>

        <div>
          <label className="label">Equipo del trabajo</label>
          <ListaMiembros users={users} lista={form.usuarios} ocupados={form.usuarios}
            onChange={lista => setForm(f => ({ ...f, usuarios: lista }))}
            minimo={0} textoAnadir="Añadir al equipo del trabajo" />
        </div>

        {form.asignaciones.map((amb, i) => {
          const misma = sigueEnSalida(amb);
          const padreAmb = origen.find(a => String(a.vehicle_id) === String(amb.vehicle_id));
          return (
            <div key={amb.clave ?? i} className="p-3 bg-neutral-50 rounded-lg border border-neutral-200 space-y-3"
              data-testid={`fila-ambulancia-${i}`}>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="label text-xs">Ambulancia</label>
                  <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={() => quitarAmb(i)}
                    disabled={form.asignaciones.length <= 1}
                    title={form.asignaciones.length <= 1 ? 'Tiene que quedar al menos una ambulancia' : undefined}>
                    Quitar
                  </button>
                </div>
                <select className="input text-sm" value={amb.vehicle_id} aria-label="Ambulancia"
                  onChange={e => setAmb(i, 'vehicle_id', e.target.value)}>
                  {vehicles.length === 0 && <option value={amb.vehicle_id}>{padreAmb?.vehiculo_alias || padreAmb?.matricula || amb.vehicle_id}</option>}
                  {vehicles.map(v => <option key={v.id} value={v.id}>{v.alias} ({v.matricula})</option>)}
                </select>
                <p className="text-xs text-neutral-500 mt-1" data-testid={`texto-ambulancia-${i}`}>
                  {misma
                    ? 'Va en la misma salida: sin fotos entre medias. El cierre es el de la salida.'
                    : 'Salida propia: será un trabajo enlazado con su propia salida y vuelta.'}
                </p>
              </div>
              <div>
                <label className="label text-xs">Conductores <span className="text-bad-500">*</span></label>
                <ListaMiembros users={users} lista={amb.responsables} ocupados={ocupados}
                  onChange={lista => setAmb(i, 'responsables', lista)} minimo={1}
                  textoAnadir="Añadir otro conductor" error={!!errors.asignaciones} destacados={delEquipo} />
                {errors.asignaciones && <p className="field-error">{errors.asignaciones}</p>}
              </div>
              <div>
                <label className="label text-xs">Equipo de la ambulancia (opcional)</label>
                <ListaMiembros users={users} lista={amb.personal} ocupados={ocupados}
                  onChange={lista => setAmb(i, 'personal', lista)} minimo={0}
                  textoAnadir="Añadir al equipo" destacados={delEquipo} />
              </div>
            </div>
          );
        })}
        {haySalidaPropia && algunaMisma && (
          <p className="text-xs text-neutral-500">
            Las ambulancias que quitas, o que cambias por otra, no se encadenan: cierran su salida como siempre.
          </p>
        )}
        {algunaMisma && (
          <div>
            <label className="label text-xs">Vuelta a base prevista</label>
            <input type="datetime-local" className={`input text-sm ${errors.vuelta ? 'input-error' : ''}`}
              aria-label="Vuelta a base prevista" value={vueltaEfectiva}
              onChange={e => { setVuelta(e.target.value); setErrors(er => ({ ...er, vuelta: '' })); }} />
            {errors.vuelta && <p className="field-error">{errors.vuelta}</p>}
            <p className="text-xs text-neutral-500 mt-1">
              Vale para todas las ambulancias que siguen en la misma salida. Si es posterior a la vuelta actual de una, se la retrasa.
            </p>
          </div>
        )}
      </form>
    </Modal>
    {/* Fuera del Modal del formulario: dentro, el `fixed` quedaría preso del panel animado */}
    <AvisoEncadenadoAtrasado atraso={aviso} padre={trabajo.identificador} guardando={saving}
      onVolver={() => setAviso(null)} onGuardar={() => handleSubmit(null, { confirmado: true })} />
    </>
  );
}
