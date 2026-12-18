/**
 * components/almacen/FormulariosRopa.jsx
 * Los popups de la pestaña Ropa (MAPA_CODIGO.md §2.14): prenda (alta y
 * edición), entrada, entrega, devolución y recuento. Misma forma que
 * FormulariosAlmacen: `isOpen`, `onClose`, los datos y `onHecho(resultado)`;
 * el error del backend se queda dentro del popup.
 */

import React, { useEffect, useState } from 'react';
import Modal from '../common/Modal.jsx';
import { almacenService } from '../../services/almacen.service.js';
import { Pie, useEnvio, Fallo, cantidadValida } from './FormulariosAlmacen.jsx';
import {
  TALLAS_ROPA, tallasConStock, validarEntrega, validarDevolucion, payloadRecuento, etiquetaEmpleado,
} from '../../utils/ropa.js';

// ── Prenda ────────────────────────────────────────────────────────────────────

export function PrendaForm({ isOpen, onClose, prenda, onHecho }) {
  const nueva = !prenda;
  const [nombre, setNombre] = useState('');
  const [retirada, setRetirada] = useState(false);
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setFallo('');
    setNombre(prenda?.nombre || '');
    setRetirada(prenda ? !prenda.activo : false);
  }, [isOpen, prenda, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!nombre.trim()) return setFallo('Pon el nombre de la prenda');
    return enviar(() => (nueva
      ? almacenService.crearPrenda({ nombre })
      : almacenService.guardarPrenda(prenda.id, { nombre, activo: !retirada })));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title={nueva ? 'Nueva prenda' : 'Editar prenda'}
      footer={<Pie onClose={onClose} enviando={enviando} texto={nueva ? 'Añadir' : 'Guardar'} form="form-prenda" />}>
      <form id="form-prenda" onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <label className="label" htmlFor="prenda-nombre">Nombre <span className="text-bad-500">*</span></label>
          <input id="prenda-nombre" className="input" value={nombre} maxLength={100} autoFocus
            onChange={e => setNombre(e.target.value)} />
        </div>
        {!nueva && (
          <label className="flex items-start gap-2 text-sm text-neutral-700">
            <input type="checkbox" className="mt-0.5" checked={retirada} onChange={e => setRetirada(e.target.checked)} />
            <span>
              Retirada
              <span className="block text-neutral-500">Ya no se usa: deja de salir en la lista, pero se conserva su historial.</span>
              {retirada && prenda.total > 0 && (
                <span className="block text-warn-700">
                  Le quedan {prenda.total}: seguirán saliendo en la lista hasta que se entreguen o se cuenten a 0
                </span>
              )}
            </span>
          </label>
        )}
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Entrada ───────────────────────────────────────────────────────────────────

export function EntradaRopaForm({ isOpen, onClose, prenda, onHecho }) {
  const [talla, setTalla] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setTalla(''); setCantidad(''); setNotas(''); setFallo('');
  }, [isOpen, prenda, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    if (!talla) return setFallo('Elige la talla');
    const n = cantidadValida(cantidad);
    if (!n) return setFallo('Pon cuántas unidades entran');
    return enviar(() => almacenService.ropaMovimiento({
      tipo: 'entrada', prenda_id: prenda.id, talla, cantidad: n, notas: notas || undefined,
    }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Entrada de ropa"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Apuntar entrada" form="form-entrada-ropa" />}>
      <form id="form-entrada-ropa" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700"><span className="font-semibold">{prenda?.nombre}</span></p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor="entrada-ropa-talla">Talla <span className="text-bad-500">*</span></label>
            <select id="entrada-ropa-talla" className="input" value={talla} onChange={e => setTalla(e.target.value)}>
              <option value="">Elige talla</option>
              {TALLAS_ROPA.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="entrada-ropa-cantidad">Cantidad <span className="text-bad-500">*</span></label>
            <input id="entrada-ropa-cantidad" className="input" inputMode="numeric" value={cantidad}
              onChange={e => setCantidad(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="entrada-ropa-notas">Notas</label>
          <input id="entrada-ropa-notas" className="input" maxLength={255} value={notas} placeholder="Proveedor, albarán…"
            onChange={e => setNotas(e.target.value)} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

// ── Entrega y devolución (mismo formulario) ──────────────────────────────────

function MovimientoDestinatarioForm({ isOpen, onClose, prenda, empleados = [], onHecho, devolucion }) {
  const activos = empleados.filter(e => e.activo);
  const lista = devolucion ? empleados : activos;
  const sinLista = lista.length === 0;
  const [talla, setTalla] = useState('');
  const [cantidad, setCantidad] = useState('');
  const [modo, setModo] = useState('empleado');
  const [empleadoId, setEmpleadoId] = useState('');
  const [destino, setDestino] = useState('');
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);
  const id = devolucion ? 'devolucion-ropa' : 'entrega-ropa';

  useEffect(() => {
    if (!isOpen) return;
    setTalla(''); setCantidad(''); setEmpleadoId(''); setDestino(''); setNotas(''); setFallo('');
    setModo(sinLista ? 'otro' : 'empleado');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, prenda, setFallo]);

  const tallas = devolucion ? TALLAS_ROPA.map(t => ({ talla: t })) : tallasConStock(prenda || {});

  const submit = (e) => {
    e.preventDefault();
    const f = { prenda: prenda.id, talla, cantidad, modo, empleadoId, destino, notas };
    const r = devolucion ? validarDevolucion(f) : validarEntrega(f, prenda);
    if (r.error) return setFallo(r.error);
    return enviar(() => almacenService.ropaMovimiento(r.datos));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title={devolucion ? 'Devolución de ropa' : 'Entrega de ropa'}
      footer={<Pie onClose={onClose} enviando={enviando} texto={devolucion ? 'Apuntar devolución' : 'Apuntar entrega'} form={`form-${id}`} />}>
      <form id={`form-${id}`} onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700"><span className="font-semibold">{prenda?.nombre}</span></p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label" htmlFor={`${id}-talla`}>Talla <span className="text-bad-500">*</span></label>
            <select id={`${id}-talla`} className="input" value={talla} onChange={e => setTalla(e.target.value)}>
              <option value="">Elige talla</option>
              {tallas.map(t => (
                <option key={t.talla} value={t.talla}>{devolucion ? t.talla : `${t.talla} · quedan ${t.stock}`}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`${id}-cantidad`}>Cantidad <span className="text-bad-500">*</span></label>
            <input id={`${id}-cantidad`} className="input" inputMode="numeric" value={cantidad}
              onChange={e => setCantidad(e.target.value)} />
          </div>
        </div>
        <div>
          <span className="label">{devolucion ? 'De' : 'Para'}</span>
          <div className="flex gap-2" role="group" aria-label={devolucion ? 'Quién devuelve' : 'A quién se entrega'}>
            {[['empleado', 'Empleado'], ['otro', 'Otro']].map(([k, label]) => (
              <button key={k} type="button" aria-pressed={modo === k} onClick={() => setModo(k)}
                className={`px-3 py-1 rounded-full border text-sm ${modo === k ? 'bg-primary-600 text-white border-primary-600' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}>
                {label}
              </button>
            ))}
          </div>
          {modo === 'empleado' ? (
            <select className="input mt-2" aria-label="Empleado" value={empleadoId} onChange={e => setEmpleadoId(e.target.value)}>
              <option value="">Elige empleado</option>
              {lista.map(e => <option key={e.id} value={e.id}>{etiquetaEmpleado(e)}</option>)}
            </select>
          ) : (
            <input className="input mt-2" aria-label="Destino" maxLength={150} value={destino}
              placeholder="Personal externo, Evento X…" onChange={e => setDestino(e.target.value)} />
          )}
          {sinLista && <p className="hint">No se pudo cargar la lista de empleados: escribe el destino</p>}
        </div>
        <div>
          <label className="label" htmlFor={`${id}-notas`}>Notas</label>
          <input id={`${id}-notas`} className="input" maxLength={255} value={notas} onChange={e => setNotas(e.target.value)} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}

export function EntregaRopaForm(props) {
  return <MovimientoDestinatarioForm {...props} devolucion={false} />;
}

export function DevolucionRopaForm(props) {
  return <MovimientoDestinatarioForm {...props} devolucion />;
}

// ── Recuento ──────────────────────────────────────────────────────────────────

export function RecuentoRopaForm({ isOpen, onClose, prenda, onHecho }) {
  const [casillas, setCasillas] = useState({});
  const [notas, setNotas] = useState('');
  const { enviando, fallo, setFallo, enviar } = useEnvio(onHecho);

  useEffect(() => {
    if (!isOpen) return;
    setCasillas({}); setNotas(''); setFallo('');
  }, [isOpen, prenda, setFallo]);

  const submit = (e) => {
    e.preventDefault();
    const r = payloadRecuento(casillas);
    if (r.error) return setFallo(r.error);
    return enviar(() => almacenService.ropaRecuento(prenda.id, { tallas: r.tallas, notas: notas || undefined }));
  };

  return (
    <Modal isOpen={isOpen} onClose={enviando ? () => {} : onClose} title="Recuento de ropa"
      footer={<Pie onClose={onClose} enviando={enviando} texto="Apuntar recuento" form="form-recuento-ropa" />}>
      <form id="form-recuento-ropa" onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-neutral-700"><span className="font-semibold">{prenda?.nombre}</span></p>
        <p className="text-sm text-neutral-500">Deja en blanco las tallas que no hayas contado</p>
        <div className="grid grid-cols-4 gap-3">
          {TALLAS_ROPA.map(t => (
            <div key={t}>
              <label className="label" htmlFor={`recuento-ropa-${t}`}>{t}</label>
              <input id={`recuento-ropa-${t}`} className="input px-2" inputMode="numeric" value={casillas[t] ?? ''}
                onChange={e => setCasillas({ ...casillas, [t]: e.target.value })} />
              <span className="text-xs text-neutral-500">hay {prenda?.stock?.[t] ?? 0}</span>
            </div>
          ))}
        </div>
        <div>
          <label className="label" htmlFor="recuento-ropa-notas">Notas</label>
          <input id="recuento-ropa-notas" className="input" maxLength={255} value={notas} onChange={e => setNotas(e.target.value)} />
        </div>
        <Fallo texto={fallo} />
      </form>
    </Modal>
  );
}
