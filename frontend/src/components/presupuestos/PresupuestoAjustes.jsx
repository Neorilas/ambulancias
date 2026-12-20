import React, { useEffect, useRef, useState } from 'react';
import { presupuestosService } from '../../services/presupuestos.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import Modal from '../common/Modal.jsx';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { faltanDatosEmpresa, fmtIban, numeroPresupuesto } from '../../utils/presupuestos.js';
import { formatDateTime } from '../../utils/dateUtils.js';
import { PRESUPUESTO_NUMERO_MAX } from '../../utils/constants.js';

/**
 * Ajustes de los presupuestos, en cuatro apartados que se guardan POR
 * SEPARADO (cada uno manda solo sus claves a PUT /presupuestos/ajustes):
 *   1. Numeración: el último número que ya existe, por año (el actual y el
 *      siguiente). Nunca por debajo de lo que la app ya ha dado (`max_usado`).
 *   2. Empresa (CIF y dirección vacíos: el PDF sale sin esas líneas).
 *   3. Pago.
 *   4. Validez y condiciones por defecto.
 * `seccion` (de la URL, `?ajustes=numeracion`) es el apartado al que se baja.
 * Lo que se cambia aquí se copia a los presupuestos NUEVOS y a los borradores
 * al guardarlos; los enviados y aceptados no cambian.
 */

const SALTO_QUE_PIDE_CONFIRMACION = 50;

function Apartado({ id, titulo, children, refSeccion }) {
  return (
    <section ref={refSeccion} aria-labelledby={`aj-${id}`} className="card space-y-3">
      <h3 id={`aj-${id}`} className="text-sm font-semibold text-neutral-800">{titulo}</h3>
      {children}
    </section>
  );
}

function FilaNumeracion({ fila, onGuardado }) {
  const { notify } = useNotification();
  const [valor, setValor] = useState(fila.ultimo === null ? '' : String(fila.ultimo));
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [confirmar, setConfirmar] = useState(false);

  const ultimo = valor.trim() === '' ? NaN : Number(valor);
  const valido = Number.isInteger(ultimo) && ultimo >= fila.max_usado && ultimo <= PRESUPUESTO_NUMERO_MAX;
  const salto = Number.isInteger(ultimo) ? Math.abs(ultimo - (fila.ultimo ?? 0)) : 0;

  const guardar = async () => {
    setConfirmar(false);
    setError('');
    setGuardando(true);
    try {
      const r = await presupuestosService.fijarContador(fila.anio, ultimo);
      notify.success(`El siguiente será ${numeroPresupuesto(r.siguiente, fila.anio)}`);
      onGuardado(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  const alPulsar = () => (salto > SALTO_QUE_PIDE_CONFIRMACION ? setConfirmar(true) : guardar());

  return (
    <div className="space-y-2">
      <label className="label" htmlFor={`ultimo-${fila.anio}`}>Último presupuesto de {fila.anio}</label>
      <div className="flex flex-wrap items-center gap-3">
        <input id={`ultimo-${fila.anio}`} type="number" inputMode="numeric" className="input w-32 font-mono" min={fila.max_usado}
          max={PRESUPUESTO_NUMERO_MAX} value={valor} onChange={e => setValor(e.target.value)} />
        <button type="button" className="btn-primary py-1.5" disabled={!valido || guardando} onClick={alPulsar}>
          {guardando ? 'Guardando…' : 'Guardar'}
        </button>
        {valido && (
          <p className="text-sm text-neutral-600">El siguiente será <strong className="font-mono">{numeroPresupuesto(ultimo + 1, fila.anio)}</strong></p>
        )}
      </div>
      <p className="text-xs text-neutral-500">
        Pon el número del último presupuesto que ya se ha mandado. La app seguirá desde el siguiente.
      </p>
      {fila.max_usado > 0 && (
        <p className="text-xs text-neutral-500">La app ya ha dado hasta el {numeroPresupuesto(fila.max_usado, fila.anio)}: no puede ser menor.</p>
      )}
      {error && <p role="alert" className="text-sm text-bad-600">{error}</p>}
      {fila.configurado && fila.updated_at && (
        <p className="text-xs text-neutral-500">
          Último cambio: {fila.updated_by_nombre || 'automático'}, el {formatDateTime(fila.updated_at)}
        </p>
      )}
      <ConfirmDialog isOpen={confirmar} onClose={() => setConfirmar(false)} onConfirm={guardar}
        title="¿Cambiar tanto la numeración?"
        message={`Vas a pasar del ${fila.ultimo ?? 0} al ${ultimo}: ${salto} números de diferencia. ¿Es correcto?`}
        confirmText="Sí, guardar" />
    </div>
  );
}

function CampoTexto({ etiqueta, clave, valores, set, max, type = 'text' }) {
  return (
    <div>
      <label className="label" htmlFor={`aj-c-${clave}`}>{etiqueta}</label>
      <input id={`aj-c-${clave}`} type={type} className="input" maxLength={max} value={valores[clave] ?? ''}
        onChange={e => set({ [clave]: e.target.value })} />
    </div>
  );
}

/** Un apartado con su estado y su botón «Guardar»: manda solo `claves`. */
function Guardable({ claves, ajustes, onGuardado, children, extra }) {
  const { notify } = useNotification();
  const [valores, setValores] = useState(() => Object.fromEntries(claves.map(c => [c, ajustes[c] ?? ''])));
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const set = (patch) => setValores(v => ({ ...v, ...patch }));

  const guardar = async () => {
    setError('');
    setGuardando(true);
    try {
      const cuerpo = Object.fromEntries(claves.map(c => [c, extra?.preparar ? extra.preparar(c, valores[c]) : valores[c]]));
      const nuevo = await presupuestosService.guardarAjustes(cuerpo);
      notify.success('Guardado');
      onGuardado(nuevo);
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  return (
    <>
      {children({ valores, set })}
      {error && <p role="alert" className="text-sm text-bad-600">{error}</p>}
      <button type="button" className="btn-primary py-1.5" disabled={guardando} onClick={guardar}>{guardando ? 'Guardando…' : 'Guardar'}</button>
    </>
  );
}

/** Condiciones por defecto: añadir, quitar y reordenar. */
export function CondicionesLista({ condiciones, onChange, disabled = false }) {
  const cambiar = (i, patch) => onChange(condiciones.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const mover = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= condiciones.length) return;
    const copia = [...condiciones];
    [copia[i], copia[j]] = [copia[j], copia[i]];
    onChange(copia);
  };
  return (
    <div className="space-y-3">
      {condiciones.map((c, i) => (
        <div key={i} className="grid sm:grid-cols-[12rem_1fr] gap-2 items-start">
          <input className="input" maxLength={60} placeholder="Título" aria-label={`Título de la condición ${i + 1}`}
            value={c.titulo} disabled={disabled} onChange={e => cambiar(i, { titulo: e.target.value })} />
          <div className="space-y-1">
            <textarea className="input" rows={2} maxLength={500} placeholder="Texto" aria-label={`Texto de la condición ${i + 1}`}
              value={c.texto} disabled={disabled} onChange={e => cambiar(i, { texto: e.target.value })} />
            <div className="flex gap-2 justify-end text-sm">
              <button type="button" className="btn-secondary py-1 px-2" disabled={disabled || i === 0} onClick={() => mover(i, -1)} aria-label={`Subir la condición ${i + 1}`}>Subir</button>
              <button type="button" className="btn-secondary py-1 px-2" disabled={disabled || i === condiciones.length - 1} onClick={() => mover(i, 1)} aria-label={`Bajar la condición ${i + 1}`}>Bajar</button>
              <button type="button" className="btn-secondary py-1 px-2 text-bad-600" disabled={disabled} onClick={() => onChange(condiciones.filter((_, j) => j !== i))} aria-label={`Quitar la condición ${i + 1}`}>Quitar</button>
            </div>
          </div>
        </div>
      ))}
      <button type="button" className="btn-secondary" disabled={disabled || condiciones.length >= 20}
        onClick={() => onChange([...condiciones, { titulo: '', texto: '' }])}>
        + Añadir condición
      </button>
      <p className="text-xs text-neutral-500">Puedes escribir {'{validez_dias}'} y {'{numero}'}: se sustituyen al pintar el presupuesto.</p>
    </div>
  );
}

export default function PresupuestoAjustes({ isOpen, onClose, seccion = '', onCambio }) {
  const [ajustes, setAjustes] = useState(null);
  const [contadores, setContadores] = useState(null);
  const [fallo, setFallo] = useState('');
  const numeracionRef = useRef(null);
  const empresaRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    let vivo = true;
    setFallo('');
    Promise.all([presupuestosService.ajustes(), presupuestosService.contadores()])
      .then(([a, c]) => { if (vivo) { setAjustes(a); setContadores(c); } })
      .catch(err => vivo && setFallo(err.message));
    return () => { vivo = false; };
  }, [isOpen]);

  useEffect(() => {
    if (!ajustes) return;
    const destino = seccion === 'numeracion' ? numeracionRef.current : seccion === 'empresa' ? empresaRef.current : null;
    destino?.scrollIntoView?.({ block: 'start' });
  }, [ajustes, seccion]);

  const guardadoAjustes = (nuevo) => { setAjustes(nuevo); onCambio?.(nuevo); };
  const guardadoContador = (fila) => {
    setContadores(cs => cs.map(c => (c.anio === fila.anio ? { ...c, ...fila } : c)));
    onCambio?.();
  };
  const faltan = ajustes ? faltanDatosEmpresa(ajustes) : [];

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Ajustes de presupuestos" size="lg">
      {fallo ? <p role="alert" className="text-sm text-bad-600">{fallo}</p> : !ajustes ? <PageLoading /> : (
        <div className="space-y-4">
          <Apartado id="numeracion" titulo="Numeración" refSeccion={numeracionRef}>
            {contadores.map(f => <FilaNumeracion key={f.anio} fila={f} onGuardado={guardadoContador} />)}
          </Apartado>

          <Apartado id="empresa" titulo="Empresa" refSeccion={empresaRef}>
            {faltan.length > 0 && (
              <p className="text-sm rounded-md bg-neutral-100 px-3 py-2 text-neutral-700">
                Faltan {faltan.includes('cif') && faltan.includes('direccion') ? 'el CIF y la dirección' : faltan.includes('cif') ? 'el CIF' : 'la dirección'} de
                la empresa: los PDF saldrán sin {faltan.length > 1 ? 'ellos' : 'él'}.
              </p>
            )}
            <Guardable claves={['empresa_nombre', 'empresa_cif', 'empresa_direccion', 'empresa_email', 'empresa_telefono', 'empresa_web']}
              ajustes={ajustes} onGuardado={guardadoAjustes}>
              {({ valores, set }) => (
                <div className="grid sm:grid-cols-2 gap-3">
                  <CampoTexto etiqueta="Nombre de la empresa" clave="empresa_nombre" valores={valores} set={set} max={200} />
                  <CampoTexto etiqueta="CIF de la empresa" clave="empresa_cif" valores={valores} set={set} max={20} />
                  <CampoTexto etiqueta="Dirección fiscal" clave="empresa_direccion" valores={valores} set={set} max={300} />
                  <CampoTexto etiqueta="Correo" clave="empresa_email" valores={valores} set={set} max={150} />
                  <CampoTexto etiqueta="Teléfono" clave="empresa_telefono" valores={valores} set={set} max={40} />
                  <CampoTexto etiqueta="Web" clave="empresa_web" valores={valores} set={set} max={150} />
                </div>
              )}
            </Guardable>
          </Apartado>

          <Apartado id="pago" titulo="Pago">
            <Guardable claves={['pago_medio', 'pago_banco', 'pago_iban', 'pago_titular', 'pago_cuando']}
              ajustes={{ ...ajustes, pago_iban: fmtIban(ajustes.pago_iban) }} onGuardado={guardadoAjustes}>
              {({ valores, set }) => (
                <>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <CampoTexto etiqueta="Medio de pago" clave="pago_medio" valores={valores} set={set} max={100} />
                    <CampoTexto etiqueta="Banco" clave="pago_banco" valores={valores} set={set} max={100} />
                    <CampoTexto etiqueta="IBAN" clave="pago_iban" valores={valores} set={set} max={42} />
                    <CampoTexto etiqueta="Titular" clave="pago_titular" valores={valores} set={set} max={200} />
                  </div>
                  <CampoTexto etiqueta="Cuándo se paga" clave="pago_cuando" valores={valores} set={set} max={200} />
                </>
              )}
            </Guardable>
            <p className="text-xs text-neutral-500">Se copia en los presupuestos nuevos y en los borradores al guardarlos.</p>
          </Apartado>

          <Apartado id="condiciones" titulo="Validez y condiciones por defecto">
            <Guardable claves={['validez_dias', 'condiciones_defecto']} ajustes={ajustes} onGuardado={guardadoAjustes}
              extra={{ preparar: (c, v) => (c === 'validez_dias' ? Number(v) : v) }}>
              {({ valores, set }) => (
                <>
                  <div>
                    <label className="label" htmlFor="aj-validez">Validez, en días</label>
                    <input id="aj-validez" type="number" min={1} max={365} className="input w-28 font-mono" value={valores.validez_dias}
                      onChange={e => set({ validez_dias: e.target.value })} />
                  </div>
                  <CondicionesLista condiciones={valores.condiciones_defecto} onChange={(c) => set({ condiciones_defecto: c })} />
                </>
              )}
            </Guardable>
          </Apartado>
        </div>
      )}
    </Modal>
  );
}
