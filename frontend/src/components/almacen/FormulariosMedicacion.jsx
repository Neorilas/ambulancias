/**
 * components/almacen/FormulariosMedicacion.jsx
 * Los popups de la medicación de ambulancias y Enfermería (MAPA_CODIGO.md
 * §2.13): añadir, usar, descartar, poner fecha, trasladar, recuento, reponer,
 * cerrar un descarte sin reponer, catálogo, cargar la lista mínima y
 * añadir/quitar un vehículo como ubicación. Solo los usa el chunk lazy de
 * Almacén.
 *
 * Misma forma que FormulariosAlmacen: `isOpen`, `onClose`, los datos que
 * necesitan y `onHecho(resultado)` cuando el backend ha guardado. El error del
 * backend (p. ej. «De ese lote solo quedan 2») se enseña dentro del popup.
 */

import React, { useEffect, useState } from 'react';
import Modal from '../common/Modal.jsx';
import { almacenService } from '../../services/almacen.service.js';
import { Pie, Fallo, useEnvio, cantidadValida } from './FormulariosAlmacen.jsx';
import { TIPOS_DOSIS, TIPO_DOSIS_LABELS } from '../../utils/constants.js';
import { formatFechaSola } from '../../utils/dateUtils.js';
import { estadoLote, textoEstadoLote, claseEstadoLote } from '../../utils/medicacion.js';

const nombreMed = (m) => (m ? `${m.nombre} · ${TIPO_DOSIS_LABELS[m.tipo_dosis] || m.tipo_dosis}` : '');

/** Cabecera común de los popups de un lote: qué medicamento y qué lote. */
function ResumenLote({ medicamento, lote }) {
  return (
    <p className="text-sm text-neutral-700">
      <span className="font-semibold">{medicamento?.nombre}</span>
      {' · '}
      {lote?.caducidad ? `caduca ${formatFechaSola(lote.caducidad)}` : 'sin fecha'}
      {' · '}
      quedan <span className="font-mono">{lote?.stock}</span>
    </p>
  );
}

function Notas({ id, valor, onChange, placeholder = '', obligatoria = false }) {
  return (
    <div>
      <label className="label" htmlFor={id}>Notas{obligatoria && <span className="text-bad-500"> *</span>}</label>
      <input id={id} className="input" maxLength={255} value={valor} placeholder={placeholder}
        onChange={e => onChange(e.target.value)} />
    </div>
  );
}

// ── Añadir medicación a una ubicación ─────────────────────────────────────────

export function AnadirMedicacionForm({ isOpen, onClose, ubicacion, medicamentos = [], onHecho }) {
  const [medicamento, setMedicamento] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [caducidad, setCaducidad] = useState('');
  const [sinFecha, setSinFecha] = useState(false);
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setMedicamento(''); setCantidad(''); setCaducidad(''); setSinFecha(false); setNotas(''); setFallo('');
  }, [isOpen, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!medicamento) return setFallo('Elige el medicamento');
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon cuántas unidades entran');
    if (!sinFecha && !caducidad) return setFallo('Pon la caducidad, o marca «Sin fecha»');
    return enviar(() => almacenService.medicacionAlta(ubicacion.id, {
      medicamento_id: Number(medicamento), cantidad: n, caducidad: sinFecha ? null : caducidad, notas,
    }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title={`Añadir medicación · ${ubicacion?.nombre || ''}`}
      footer={<Pie onClose={onClose} enviando={enviando} texto="Añadir" form="form-med-alta" />}>
      <form id="form-med-alta" onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <label className="label" htmlFor="med-alta-medicamento">Medicamento <span className="text-bad-500">*</span></label>
          <select id="med-alta-medicamento" className="input" value={medicamento} onChange={e => setMedicamento(e.target.value)} autoFocus>
            <option value="">Elige…</option>
            {medicamentos.filter(m => m.activo).map(m => <option key={m.id} value={m.id}>{nombreMed(m)}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="med-alta-cantidad">Cantidad <span className="text-bad-500">*</span></label>
          <input id="med-alta-cantidad" className="input w-32" inputMode="numeric" value={cantidad} onChange={e => setCantidad(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="med-alta-caducidad">Caducidad <span className="text-bad-500">*</span></label>
          <input id="med-alta-caducidad" type="date" className="input w-48" value={caducidad} disabled={sinFecha}
            onChange={e => setCaducidad(e.target.value)} />
          <label className="mt-2 flex items-center gap-2 text-sm text-neutral-700">
            <input type="checkbox" checked={sinFecha} onChange={e => setSinFecha(e.target.checked)} /> Sin fecha
          </label>
          <p className="hint">Si ya hay un lote con esa caducidad, se suma a él.</p>
        </div>
        <Notas id="med-alta-notas" valor={notas} onChange={setNotas} />
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Uso ───────────────────────────────────────────────────────────────────────

export function UsoForm({ isOpen, onClose, lote, medicamento, onHecho }) {
  const [cantidad, setCantidad] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setCantidad('1'); setNotas(''); setFallo('');
  }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon cuántas unidades se han usado');
    if (n > lote.stock) return setFallo(`De ese lote solo quedan ${lote.stock}`);
    return enviar(() => almacenService.medicacionUso(lote.id, { cantidad: n, notas }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Usar medicación"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Apuntar uso" form="form-med-uso" />}>
      <form id="form-med-uso" onSubmit={submit} className="space-y-4" noValidate>
        <ResumenLote medicamento={medicamento} lote={lote} />
        <div>
          <label className="label" htmlFor="med-uso-cantidad">Cantidad <span className="text-bad-500">*</span></label>
          <input id="med-uso-cantidad" className="input w-32" inputMode="numeric" value={cantidad} autoFocus
            onChange={e => setCantidad(e.target.value)} />
        </div>
        <Notas id="med-uso-notas" valor={notas} onChange={setNotas} placeholder="Servicio, paciente…" />
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Descarte ──────────────────────────────────────────────────────────────────

export function DescarteForm({ isOpen, onClose, lote, medicamento, hoy, dias, onHecho }) {
  const [motivo, setMotivo] = useState('caducidad');
  const [cantidad, setCantidad] = useState('');
  const [notas, setNotas] = useState('');
  const [confirmar, setConfirmar] = useState(false);
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen || !lote) return;
    setMotivo(lote.caducidad ? 'caducidad' : 'otro');
    setCantidad(String(lote.stock)); setNotas(''); setConfirmar(false); setFallo('');
  }, [isOpen, lote, setFallo]);

  const aunNoCaducado = motivo === 'caducidad' && lote?.caducidad && estadoLote(lote.caducidad, hoy, dias) !== 'caducado';

  const submit = (e) => {
    e.preventDefault();
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon cuántas unidades se descartan');
    if (n > lote.stock) return setFallo(`De ese lote solo quedan ${lote.stock}`);
    if (motivo === 'caducidad' && !lote.caducidad) {
      return setFallo('Un lote sin fecha no se descarta por caducidad: ponle fecha o elige «Otro»');
    }
    if (motivo === 'otro' && !notas.trim()) return setFallo('Explica en las notas por qué se descarta');
    if (aunNoCaducado && !confirmar) {
      setFallo('');
      return setConfirmar(true);
    }
    return enviar(() => almacenService.medicacionDescarte(lote.id, { motivo, cantidad: n, notas }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Descartar medicación"
      footer={<Pie onClose={onClose} enviando={enviando} texto={confirmar ? 'Descartar igualmente' : 'Descartar'} form="form-med-descarte" />}>
      <form id="form-med-descarte" onSubmit={submit} className="space-y-4" noValidate>
        <ResumenLote medicamento={medicamento} lote={lote} />
        {lote?.caducidad && (
          <p className={`text-sm ${claseEstadoLote(estadoLote(lote.caducidad, hoy, dias))}`}>{textoEstadoLote(lote.caducidad, hoy)}</p>
        )}
        <div>
          <label className="label" htmlFor="med-descarte-motivo">Motivo</label>
          <select id="med-descarte-motivo" className="input" value={motivo}
            onChange={e => { setMotivo(e.target.value); setConfirmar(false); }}>
            <option value="caducidad">Caducidad</option>
            <option value="otro">Otro (roto, abierto…)</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="med-descarte-cantidad">Cantidad <span className="text-bad-500">*</span></label>
          <input id="med-descarte-cantidad" className="input w-32" inputMode="numeric" value={cantidad}
            onChange={e => setCantidad(e.target.value)} />
        </div>
        <Notas id="med-descarte-notas" valor={notas} onChange={setNotas} obligatoria={motivo === 'otro'} />
        {confirmar && (
          <p role="alert" className="text-sm text-warn-700">
            Este lote aún no ha caducado. Pulsa «Descartar igualmente» para confirmar.
          </p>
        )}
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Poner o cambiar la fecha de un lote ───────────────────────────────────────

export function FechaLoteForm({ isOpen, onClose, lote, medicamento, onHecho }) {
  const [caducidad, setCaducidad] = useState('');
  const [cantidad, setCantidad] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen || !lote) return;
    setCaducidad(lote.caducidad || ''); setCantidad(String(lote.stock)); setFallo('');
  }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!caducidad) return setFallo('Pon la fecha de caducidad');
    if (caducidad === lote.caducidad) return setFallo('El lote ya tiene esa fecha');
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon a cuántas unidades les pones esa fecha');
    if (n > lote.stock) return setFallo(`De ese lote solo quedan ${lote.stock}`);
    return enviar(() => almacenService.medicacionFecha(lote.id, { caducidad, cantidad: n }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title={lote?.caducidad ? 'Cambiar la fecha' : 'Poner fecha'}
      footer={<Pie onClose={onClose} enviando={enviando} texto="Guardar fecha" form="form-med-fecha" />}>
      <form id="form-med-fecha" onSubmit={submit} className="space-y-4" noValidate>
        <ResumenLote medicamento={medicamento} lote={lote} />
        <div>
          <label className="label" htmlFor="med-fecha-caducidad">Caducidad <span className="text-bad-500">*</span></label>
          <input id="med-fecha-caducidad" type="date" className="input w-48" value={caducidad} autoFocus
            onChange={e => setCaducidad(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="med-fecha-cantidad">Unidades con esa fecha</label>
          <input id="med-fecha-cantidad" className="input w-32" inputMode="numeric" value={cantidad}
            onChange={e => setCantidad(e.target.value)} />
          <p className="hint">Si pones menos que el total, el lote se parte: el resto se queda como estaba.</p>
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Traslado ──────────────────────────────────────────────────────────────────

export function TrasladoForm({ isOpen, onClose, lote, medicamento, ubicaciones = [], ubicacionActual, onHecho }) {
  const [destino, setDestino] = useState('');
  const [cantidad, setCantidad] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen || !lote) return;
    setDestino(''); setCantidad(String(lote.stock)); setFallo('');
  }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!destino) return setFallo('Elige a dónde se traslada');
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon cuántas unidades se trasladan');
    if (n > lote.stock) return setFallo(`De ese lote solo quedan ${lote.stock}`);
    return enviar(() => almacenService.medicacionTraslado(lote.id, { ubicacion_id: Number(destino), cantidad: n }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Trasladar medicación"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Trasladar" form="form-med-traslado" />}>
      <form id="form-med-traslado" onSubmit={submit} className="space-y-4" noValidate>
        <ResumenLote medicamento={medicamento} lote={lote} />
        <div>
          <label className="label" htmlFor="med-traslado-destino">Destino <span className="text-bad-500">*</span></label>
          <select id="med-traslado-destino" className="input" value={destino} onChange={e => setDestino(e.target.value)}>
            <option value="">Elige…</option>
            {ubicaciones.filter(u => u.id !== ubicacionActual?.id).map(u => <option key={u.id} value={u.id}>{u.nombre}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="med-traslado-cantidad">Cantidad <span className="text-bad-500">*</span></label>
          <input id="med-traslado-cantidad" className="input w-32" inputMode="numeric" value={cantidad}
            onChange={e => setCantidad(e.target.value)} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Recuento ──────────────────────────────────────────────────────────────────

export function RecuentoMedicacionForm({ isOpen, onClose, lote, medicamento, onHecho }) {
  const [real, setReal] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen || !lote) return;
    setReal(String(lote.stock)); setNotas(''); setFallo('');
  }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!/^\d{1,6}$/.test(real.trim())) return setFallo('Lo contado tiene que ser un número entero, 0 o más');
    return enviar(() => almacenService.medicacionRecuento(lote.id, Number(real), notas));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Recuento del lote"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Apuntar recuento" form="form-med-recuento" />}>
      <form id="form-med-recuento" onSubmit={submit} className="space-y-4" noValidate>
        <ResumenLote medicamento={medicamento} lote={lote} />
        <div>
          <label className="label" htmlFor="med-recuento-real">Contado ahora <span className="text-bad-500">*</span></label>
          <input id="med-recuento-real" className="input w-32" inputMode="numeric" value={real} autoFocus
            onChange={e => setReal(e.target.value)} />
          <p className="hint">Para quitar un lote equivocado, cuenta 0.</p>
        </div>
        <Notas id="med-recuento-notas" valor={notas} onChange={setNotas} />
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Reponer ───────────────────────────────────────────────────────────────────

export function ReponerForm({ isOpen, onClose, tarjeta, hoy, onHecho }) {
  const [cantidad, setCantidad] = useState('');
  const [caducidad, setCaducidad] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen || !tarjeta) return;
    setCantidad(String(tarjeta.sugerido || 1)); setCaducidad(''); setNotas(''); setFallo('');
  }, [isOpen, tarjeta, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon cuántas unidades se reponen');
    if (!caducidad) return setFallo('Pon la caducidad del lote nuevo');
    if (hoy && caducidad < hoy) return setFallo('Lo que se repone no puede venir ya caducado');
    return enviar(() => almacenService.reponerMedicacion({
      ubicacion_id: tarjeta.ubicacion_id, medicamento_id: tarjeta.medicamento_id, cantidad: n, caducidad, notas,
    }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Reponer medicación"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Apuntar reposición" form="form-med-reponer" />}>
      <form id="form-med-reponer" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700">
          <span className="font-semibold">{tarjeta?.ubicacion}</span> · {tarjeta?.medicamento}
        </p>
        {tarjeta?.descartes?.length > 0 && (
          <ul className="text-sm text-neutral-600 list-disc pl-5">
            {tarjeta.descartes.map(d => (
              <li key={d.id}>Cubre {d.pendiente} de los {d.descartado} descartados el {formatFechaSola(d.fecha)}</li>
            ))}
          </ul>
        )}
        {tarjeta?.bajo_minimo && (
          <p className="text-sm text-neutral-600">Bajo mínimo: {tarjeta.bajo_minimo.stock_valido} de {tarjeta.bajo_minimo.minimo}</p>
        )}
        <div>
          <label className="label" htmlFor="med-reponer-cantidad">Cantidad <span className="text-bad-500">*</span></label>
          <input id="med-reponer-cantidad" className="input w-32" inputMode="numeric" value={cantidad}
            onChange={e => setCantidad(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="med-reponer-caducidad">Caducidad del lote nuevo <span className="text-bad-500">*</span></label>
          <input id="med-reponer-caducidad" type="date" className="input w-48" value={caducidad} autoFocus
            onChange={e => setCaducidad(e.target.value)} />
        </div>
        <Notas id="med-reponer-notas" valor={notas} onChange={setNotas} />
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Cerrar un descarte sin reponer ────────────────────────────────────────────

export function CerrarDescarteForm({ isOpen, onClose, descarte, tarjeta, onHecho }) {
  const [motivo, setMotivo] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setMotivo(''); setFallo('');
  }, [isOpen, descarte, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!motivo.trim()) return setFallo('Explica por qué no se repone');
    return enviar(() => almacenService.cerrarDescarte(descarte.id, motivo));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Cerrar sin reponer"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Cerrar sin reponer" form="form-med-cerrar" />}>
      <form id="form-med-cerrar" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700">
          <span className="font-semibold">{tarjeta?.ubicacion}</span> · {tarjeta?.medicamento}
          {descarte && <> · faltan {descarte.pendiente}</>}
        </p>
        <div>
          <label className="label" htmlFor="med-cerrar-motivo">Motivo <span className="text-bad-500">*</span></label>
          <input id="med-cerrar-motivo" className="input" maxLength={255} value={motivo} autoFocus
            placeholder="Ya no se lleva, desabastecido…" onChange={e => setMotivo(e.target.value)} />
          <p className="hint">Se puede deshacer desde el historial.</p>
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Catálogo ──────────────────────────────────────────────────────────────────

/** El catálogo de medicamentos: lista, alta y edición (nombre, tipo, mínimo de UVI, activo). */
export function CatalogoMedicamentos({ isOpen, onClose, onCambio }) {
  const [lista, setLista] = useState(null);
  const [edicion, setEdicion] = useState(null); // null = nada; {} = nuevo; {id…} = editando
  const [aviso, setAviso] = useState('');
  const [enviando, setEnviando] = useState(false);

  const cargar = () => almacenService.medicamentos().then(setLista).catch(err => setAviso(err.message));
  useEffect(() => {
    if (!isOpen) return;
    setEdicion(null); setAviso(''); setLista(null);
    cargar();
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // es_suero (v67): null = sin tocar; mientras tanto, lo dice el nombre («suero»)
  const nuevo = () => setEdicion({ nombre: '', tipo_dosis: TIPOS_DOSIS[0], minimo_ambulancia: '0', activo: true, es_suero: null });
  const editar = (m) => setEdicion({ id: m.id, nombre: m.nombre, tipo_dosis: m.tipo_dosis, minimo_ambulancia: String(m.minimo_ambulancia), activo: m.activo, es_suero: !!m.es_suero });
  const esSuero = (ed) => (ed.es_suero ?? /suero/i.test(ed.nombre || ''));

  const guardar = async (e) => {
    e.preventDefault();
    if (!edicion.nombre.trim()) return setAviso('Pon el nombre del medicamento');
    if (!/^\d{1,4}$/.test(String(edicion.minimo_ambulancia).trim())) return setAviso('El mínimo tiene que ser un número entero, 0 o más');
    const datos = { nombre: edicion.nombre, tipo_dosis: edicion.tipo_dosis, minimo_ambulancia: Number(edicion.minimo_ambulancia), es_suero: esSuero(edicion) };
    setEnviando(true);
    setAviso('');
    try {
      if (edicion.id) await almacenService.guardarMedicamento(edicion.id, { ...datos, activo: edicion.activo });
      else await almacenService.crearMedicamento(datos);
      setEdicion(null);
      await cargar();
      onCambio?.();
    } catch (err) {
      setAviso(err.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg" title="Catálogo de medicamentos"
      footer={<button type="button" className="btn-secondary" onClick={onClose}>Cerrar</button>}>
      <div className="space-y-4">
        {edicion ? (
          <form onSubmit={guardar} className="space-y-4" noValidate aria-label="Medicamento">
            <div>
              <label className="label" htmlFor="cat-nombre">Nombre <span className="text-bad-500">*</span></label>
              <input id="cat-nombre" className="input" maxLength={150} value={edicion.nombre} autoFocus
                onChange={e => setEdicion({ ...edicion, nombre: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="cat-tipo">Tipo</label>
                <select id="cat-tipo" className="input" value={edicion.tipo_dosis}
                  onChange={e => setEdicion({ ...edicion, tipo_dosis: e.target.value })}>
                  {TIPOS_DOSIS.map(t => <option key={t} value={t}>{TIPO_DOSIS_LABELS[t]}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="cat-minimo">Mínimo en una UVI</label>
                <input id="cat-minimo" className="input w-28" inputMode="numeric" value={edicion.minimo_ambulancia}
                  onChange={e => setEdicion({ ...edicion, minimo_ambulancia: e.target.value })} />
                <p className="hint">0 = no está en la lista mínima.</p>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-neutral-700">
              <input type="checkbox" checked={esSuero(edicion)} onChange={e => setEdicion({ ...edicion, es_suero: e.target.checked })} />
              Suero (sale en «Sueros» al apuntar el gasto en una asignación)
            </label>
            {edicion.id && (
              <label className="flex items-center gap-2 text-sm text-neutral-700">
                <input type="checkbox" checked={!edicion.activo} onChange={e => setEdicion({ ...edicion, activo: !e.target.checked })} />
                Desactivado (ya no se usa; se conserva su historial)
              </label>
            )}
            <Fallo texto={aviso} />
            <div className="flex gap-2">
              <button type="button" className="btn-secondary" onClick={() => { setEdicion(null); setAviso(''); }} disabled={enviando}>Volver</button>
              <button type="submit" className="btn-primary" disabled={enviando}>{enviando ? 'Guardando…' : 'Guardar'}</button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-center">
              <p className="text-sm text-neutral-500">{lista ? `${lista.length} medicamentos` : 'Cargando…'}</p>
              <button type="button" className="btn-primary ml-auto py-1.5 text-sm" onClick={nuevo}>Nuevo medicamento</button>
            </div>
            <Fallo texto={aviso} />
            {lista && (
              <div className="card p-0 overflow-hidden max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="bg-neutral-50 text-neutral-600 text-xs uppercase">
                    <tr>
                      <th className="px-3 py-2 text-left">Medicamento</th>
                      <th className="px-3 py-2 text-right">Mínimo UVI</th>
                      <th className="px-3 py-2"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {lista.map(m => (
                      <tr key={m.id} className={m.activo ? '' : 'opacity-60'}>
                        <td className="px-3 py-2">{m.nombre} <span className="text-xs text-neutral-500">· {TIPO_DOSIS_LABELS[m.tipo_dosis]}{m.es_suero ? ' · Suero' : ''}{m.activo ? '' : ' · Desactivado'}</span></td>
                        <td className="px-3 py-2 text-right font-mono">{m.minimo_ambulancia || '—'}</td>
                        <td className="px-3 py-2 text-right">
                          <button type="button" className="text-primary-700 hover:underline" onClick={() => editar(m)}
                            aria-label={`Editar ${m.nombre} ${TIPO_DOSIS_LABELS[m.tipo_dosis]}`}>Editar</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// ── Cargar la lista mínima ────────────────────────────────────────────────────

/**
 * Carga la lista mínima de UVI como lotes «Sin fecha». `ubicaciones` son las
 * que se van a cargar (las activas con lista mínima y sin lotes). Con `todas`
 * pide «todas las vacías» y el backend decide; si no, solo esas ids.
 */
export function CargarListaMinimaForm({ isOpen, onClose, ubicaciones = [], todas = false, onHecho }) {
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => { if (isOpen) setFallo(''); }, [isOpen, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!ubicaciones.length) return setFallo('No hay ubicaciones que cargar');
    return enviar(() => almacenService.sembrarMedicacion(todas
      ? { todas_vacias: true }
      : { ubicacion_ids: ubicaciones.map(u => u.id) }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Cargar la lista mínima"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Cargar" form="form-med-sembrar" />}>
      <form id="form-med-sembrar" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700">
          Se apunta la dotación mínima de una UVI como lotes «Sin fecha», uno por medicamento. Después
          se pone la fecha de cada lote desde la ubicación.
        </p>
        {ubicaciones.length > 0 ? (
          <div>
            <p className="text-sm font-medium text-neutral-900">Se cargará en:</p>
            <ul className="mt-1 text-sm text-neutral-700 list-disc pl-5">
              {ubicaciones.map(u => <li key={u.id}>{u.nombre}</li>)}
            </ul>
          </div>
        ) : <p className="text-sm text-neutral-500">No hay ninguna ubicación vacía con lista mínima.</p>}
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Añadir y quitar un vehículo como ubicación ────────────────────────────────

export function AnadirUbicacionForm({ isOpen, onClose, disponibles = [], onHecho }) {
  const [vehiculo, setVehiculo] = useState('');
  const [usaMinimo, setUsaMinimo] = useState(false);
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setVehiculo(''); setUsaMinimo(false); setFallo('');
  }, [isOpen, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!vehiculo) return setFallo('Elige el vehículo');
    return enviar(() => almacenService.anadirUbicacion({ vehicle_id: Number(vehiculo), usa_minimo: usaMinimo }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Añadir vehículo a medicación"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Añadir" form="form-med-ubicacion" />}>
      <form id="form-med-ubicacion" onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <label className="label" htmlFor="med-ubic-vehiculo">Vehículo <span className="text-bad-500">*</span></label>
          <select id="med-ubic-vehiculo" className="input" value={vehiculo} onChange={e => setVehiculo(e.target.value)} autoFocus>
            <option value="">Elige…</option>
            {disponibles.map(v => <option key={v.id} value={v.id}>{v.alias ? `${v.alias} · ${v.matricula}` : v.matricula}</option>)}
          </select>
          {disponibles.length === 0 && <p className="hint">Todos los vehículos ya están en medicación.</p>}
        </div>
        <label className="flex items-start gap-2 text-sm text-neutral-700">
          <input type="checkbox" className="mt-0.5" checked={usaMinimo} onChange={e => setUsaMinimo(e.target.checked)} />
          <span>Aplica la lista mínima de UVI
            <span className="block text-neutral-500">Márcalo solo si lleva la dotación de una UVI estándar; si no, no contará faltas.</span>
          </span>
        </label>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

export function QuitarUbicacionForm({ isOpen, onClose, ubicacion, onHecho }) {
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => { if (isOpen) setFallo(''); }, [isOpen, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    return enviar(() => almacenService.quitarUbicacion(ubicacion.id));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Quitar de medicación"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Quitar" form="form-med-quitar" />}>
      <form id="form-med-quitar" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700">
          ¿Quitar <span className="font-semibold">{ubicacion?.nombre}</span> de la medicación? Su historial se conserva.
          Si todavía tiene medicación, antes hay que trasladarla o descartarla.
        </p>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}
