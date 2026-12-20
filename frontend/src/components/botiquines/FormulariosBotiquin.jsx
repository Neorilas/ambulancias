/**
 * components/botiquines/FormulariosBotiquin.jsx
 * Los popups de la ficha de un botiquín (v68, MAPA_CODIGO.md §2.15): alta y
 * edición, añadir material del almacén, devolverlo, descartarlo y corregir
 * una cantidad. Solo los usan pages/botiquines/*.
 *
 * Misma forma que components/almacen/FormulariosAlmacen.jsx (`isOpen`,
 * `onClose`, los datos y `onHecho(resultado)`), pero SIN importarlo: aquel
 * arrastra utils/almacen.js y este va en su propio chunk. El error del
 * backend («De ese lote solo quedan 2») se enseña dentro del popup, sin
 * cerrarlo, para poder corregir y reintentar.
 */

import React, { useEffect, useState } from 'react';
import Modal from '../common/Modal.jsx';
import { botiquinesService } from '../../services/botiquines.service.js';
import { estadoCaducidad, claseCaducidad, textoCaducidad, validarCantidad, validarRecuento } from '../../utils/botiquines.js';

function Pie({ onClose, enviando, texto, form }) {
  return (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={enviando}>Cancelar</button>
      <button type="submit" form={form} className="btn-primary" disabled={enviando}>
        {enviando ? 'Guardando…' : texto}
      </button>
    </>
  );
}

/** Estado de envío común: llama a `accion`, y si falla deja el mensaje en `fallo`. */
function useEnvio(onHecho) {
  const [enviando, setEnviando] = useState(false);
  const [fallo, setFallo] = useState('');
  const enviar = async (accion) => {
    setEnviando(true);
    setFallo('');
    try {
      onHecho(await accion());
    } catch (err) {
      setFallo(err.message);
    } finally {
      setEnviando(false);
    }
  };
  return { enviando, fallo, setFallo, enviar };
}

const Fallo = ({ texto }) => (texto ? <p role="alert" className="text-sm text-bad-600">{texto}</p> : null);

// ── Alta y edición ────────────────────────────────────────────────────────────

export function BotiquinForm({ isOpen, onClose, botiquin, onHecho }) {
  const nuevo = !botiquin;
  const [nombre, setNombre] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setFallo('');
    setNombre(botiquin?.nombre || '');
    setNotas(botiquin?.notas || '');
  }, [isOpen, botiquin, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!nombre.trim()) return setFallo('Pon el nombre del botiquín');
    const datos = { nombre, notas };
    return enviar(() => (nuevo ? botiquinesService.crear(datos) : botiquinesService.guardar(botiquin.id, datos)));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title={nuevo ? 'Nuevo botiquín' : 'Editar botiquín'}
      footer={<Pie onClose={onClose} enviando={enviando} texto={nuevo ? 'Crear' : 'Guardar'} form="form-botiquin" />}>
      <form id="form-botiquin" onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <label className="label" htmlFor="botiquin-nombre">Nombre <span className="text-bad-500">*</span></label>
          <input id="botiquin-nombre" className="input" value={nombre} maxLength={100} autoFocus
            placeholder="Ej.: Kickboxing, Carreras" onChange={e => setNombre(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="botiquin-notas">Notas</label>
          <input id="botiquin-notas" className="input" value={notas} maxLength={255}
            onChange={e => setNotas(e.target.value)} />
          <p className="hint">Opcional. El material se añade después, desde la ficha.</p>
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Añadir del almacén ────────────────────────────────────────────────────────

export function CargaForm({ isOpen, onClose, botiquin, hoy, onHecho }) {
  const [buscar, setBuscar] = useState('');
  const [lotes, setLotes] = useState(null);
  const [lote, setLote] = useState(null);
  const [cantidad, setCantidad] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setBuscar(''); setLote(null); setCantidad(''); setFallo('');
  }, [isOpen, setFallo]);

  // Búsqueda reposada: no una petición por tecla
  useEffect(() => {
    if (!isOpen) return undefined;
    let vivo = true;
    const t = setTimeout(() => {
      botiquinesService.almacen(buscar.trim())
        .then(d => { if (vivo) { setLotes(d); setFallo(''); } })
        .catch(err => { if (vivo) { setLotes([]); setFallo(err.message); } });
    }, buscar ? 300 : 0);
    return () => { vivo = false; clearTimeout(t); };
  }, [isOpen, buscar, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!lote) return setFallo('Elige el producto y el lote');
    const n = validarCantidad(cantidad, lote.stock);
    if (!n) return setFallo(`Pon una cantidad entre 1 y ${lote.stock}`);
    return enviar(() => botiquinesService.cargar(botiquin.id, { lote_id: lote.lote_id, cantidad: n }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title={`Añadir al botiquín ${botiquin?.nombre || ''}`.trim()}
      footer={<Pie onClose={onClose} enviando={enviando} texto="Añadir" form="form-carga" />}>
      <form id="form-carga" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-600">El material sale del almacén y pasa al botiquín.</p>
        <div>
          <label className="label" htmlFor="carga-buscar">Buscar producto</label>
          <input id="carga-buscar" className="input" value={buscar} maxLength={100} autoFocus
            onChange={e => { setBuscar(e.target.value); setLote(null); }} />
        </div>
        {lotes === null ? (
          <p className="text-sm text-neutral-500">Cargando el almacén…</p>
        ) : lotes.length === 0 ? (
          <p className="text-sm text-neutral-500">No hay nada con existencias que coincida.</p>
        ) : (
          <ul className="border border-neutral-200 rounded-lg divide-y divide-neutral-100 max-h-56 overflow-y-auto" data-testid="lotes-almacen">
            {lotes.map(l => {
              const marcado = lote?.lote_id === l.lote_id;
              return (
                <li key={l.lote_id}>
                  <button type="button" aria-pressed={marcado} onClick={() => setLote(l)}
                    className={`w-full text-left px-3 py-2 min-h-[44px] ${marcado ? 'bg-primary-50' : 'hover:bg-neutral-50'}`}>
                    <span className="block text-sm font-medium text-neutral-900">
                      {l.nombre} <span className="font-normal text-neutral-500">· {l.presentacion}</span>
                    </span>
                    <span className="block text-xs text-neutral-500">
                      <span className={claseCaducidad(estadoCaducidad(l.caducidad, hoy))}>
                        {l.caducidad ? `cad. ${textoCaducidad(l.caducidad)}` : 'sin fecha'}
                      </span>
                      {' · '}quedan {l.stock} en el almacén
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div>
          <label className="label" htmlFor="carga-cantidad">Cantidad</label>
          <input id="carga-cantidad" className="input w-32" inputMode="numeric" value={cantidad}
            onChange={e => { setCantidad(e.target.value); setFallo(''); }} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Devolver, descartar y corregir una cantidad (sobre un lote del botiquín) ──

function CabeceraLote({ lote, hoy }) {
  return (
    <p className="text-sm text-neutral-700">
      <span className="font-semibold">{lote?.nombre}</span>
      {lote?.presentacion ? ` · ${lote.presentacion}` : ''}
      {' · '}
      <span className={claseCaducidad(estadoCaducidad(lote?.caducidad, hoy))}>
        {lote?.caducidad ? `cad. ${textoCaducidad(lote.caducidad)}` : 'sin fecha'}
      </span>
      {' · '}en el botiquín: <span className="font-mono">{lote?.cantidad}</span>
    </p>
  );
}

export function DevolucionForm({ isOpen, onClose, botiquin, lote, hoy, onHecho }) {
  const [cantidad, setCantidad] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);
  useEffect(() => { if (isOpen) { setCantidad(lote ? String(lote.cantidad) : ''); setFallo(''); } }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    const n = validarCantidad(cantidad, lote.cantidad);
    if (!n) return setFallo(`Pon una cantidad entre 1 y ${lote.cantidad}`);
    return enviar(() => botiquinesService.devolver(botiquin.id, { lote_id: lote.lote_id, cantidad: n }));
  };
  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Devolver al almacén"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Devolver" form="form-devolucion" />}>
      <form id="form-devolucion" onSubmit={submit} className="space-y-4" noValidate>
        <CabeceraLote lote={lote} hoy={hoy} />
        <div>
          <label className="label" htmlFor="devolucion-cantidad">Cantidad que vuelve</label>
          <input id="devolucion-cantidad" className="input w-32" inputMode="numeric" value={cantidad} autoFocus
            onChange={e => { setCantidad(e.target.value); setFallo(''); }} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

export function DescarteForm({ isOpen, onClose, botiquin, lote, hoy, onHecho }) {
  const [cantidad, setCantidad] = useState('');
  const [motivo, setMotivo] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);
  useEffect(() => {
    if (isOpen) { setCantidad(lote ? String(lote.cantidad) : ''); setMotivo(''); setFallo(''); }
  }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    const n = validarCantidad(cantidad, lote.cantidad);
    if (!n) return setFallo(`Pon una cantidad entre 1 y ${lote.cantidad}`);
    if (!motivo.trim()) return setFallo('Di el motivo del descarte');
    return enviar(() => botiquinesService.descartar(botiquin.id, { lote_id: lote.lote_id, cantidad: n, notas: motivo }));
  };
  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Descartar material"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Descartar" form="form-descarte" />}>
      <form id="form-descarte" onSubmit={submit} className="space-y-4" noValidate>
        <CabeceraLote lote={lote} hoy={hoy} />
        <div>
          <label className="label" htmlFor="descarte-cantidad">Cantidad</label>
          <input id="descarte-cantidad" className="input w-32" inputMode="numeric" value={cantidad} autoFocus
            onChange={e => { setCantidad(e.target.value); setFallo(''); }} />
        </div>
        <div>
          <label className="label" htmlFor="descarte-motivo">Motivo <span className="text-bad-500">*</span></label>
          <input id="descarte-motivo" className="input" value={motivo} maxLength={255} placeholder="Caducado, roto…"
            onChange={e => setMotivo(e.target.value)} />
          <p className="hint">No vuelve al almacén: se da por perdido.</p>
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

export function RecuentoForm({ isOpen, onClose, botiquin, lote, hoy, onHecho }) {
  const [real, setReal] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);
  useEffect(() => { if (isOpen) { setReal(lote ? String(lote.cantidad) : ''); setNotas(''); setFallo(''); } }, [isOpen, lote, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    const n = validarRecuento(real);
    if (n === null) return setFallo('Pon la cantidad que has contado (0 o más)');
    return enviar(() => botiquinesService.recontar(botiquin.id, { lote_id: lote.lote_id, cantidad_real: n, notas }));
  };
  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Corregir cantidad"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Corregir" form="form-recuento" />}>
      <form id="form-recuento" onSubmit={submit} className="space-y-4" noValidate>
        <CabeceraLote lote={lote} hoy={hoy} />
        <div>
          <label className="label" htmlFor="recuento-real">Cantidad que hay de verdad</label>
          <input id="recuento-real" className="input w-32" inputMode="numeric" value={real} autoFocus
            onChange={e => setReal(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="recuento-notas">Notas</label>
          <input id="recuento-notas" className="input" value={notas} maxLength={255} onChange={e => setNotas(e.target.value)} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}
