/**
 * pages/presupuestos/PresupuestoEditor.jsx
 *
 * Crear, editar y descargar un presupuesto (`/presupuestos/nuevo?cliente=<id>`
 * y `/presupuestos/:id`). El formulario vive en `useState` por bloques; la
 * vista previa y el PDF pintan EL MISMO objeto (`documentoPresupuesto`).
 *
 * Reglas (mapa §2.17):
 *   - el número `PR n/aaaa` lo da el backend AL CREAR (también en borrador);
 *   - un aceptado queda en solo lectura (el backend también lo rechaza):
 *     para cambiarlo, se duplica;
 *   - solo se borra un borrador, y su número no se vuelve a dar;
 *   - en el primer alta de un año sin numeración se pide confirmación: si ya
 *     hay presupuestos hechos fuera de la app, hay que indicar antes el último;
 *   - cambios sin guardar: aviso del navegador al cerrar y «Volver» de la app;
 *   - de un aceptado se crea el trabajo (v70): «Crear trabajo» abre el
 *     formulario de siempre con los datos del presupuesto, y el recuadro
 *     «Trabajos» enlaza, vincula y desvincula. Deshacer la aceptación NO toca
 *     los trabajos: se avisa de cuáles son.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { presupuestosService } from '../../services/presupuestos.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import Modal from '../../components/common/Modal.jsx';
import ConfirmDialog from '../../components/common/ConfirmDialog.jsx';
import PresupuestoCliente from '../../components/presupuestos/PresupuestoCliente.jsx';
import PresupuestoLineas from '../../components/presupuestos/PresupuestoLineas.jsx';
import PresupuestoVista from '../../components/presupuestos/PresupuestoVista.jsx';
import PresupuestoEstado from '../../components/presupuestos/PresupuestoEstado.jsx';
import PresupuestoTrabajos from '../../components/presupuestos/PresupuestoTrabajos.jsx';
import TrabajoForm from '../trabajos/TrabajoForm.jsx';
import PresupuestoAjustes, { CondicionesLista } from '../../components/presupuestos/PresupuestoAjustes.jsx';
import { useEstadoEnUrl, usePanelEnUrl, useVolver } from '../../hooks/useNavegacion.js';
import { diaEnEspana } from '../../utils/dateUtils.js';
import {
  LOGOS_PRESUPUESTO, documentoPresupuesto, emisorDeAjustes, estadoEfectivo, faltanDatosEmpresa, fmtEuros, formularioInicial,
  numeroPresupuesto, payloadPresupuesto, presupuestoDesdeFormulario, sumarDiasIso, totalesFormulario,
  validarPresupuesto, fmtFechaIso, trabajoDesdePresupuesto,
} from '../../utils/presupuestos.js';
import { descargarPdfPresupuesto } from '../../utils/pdfPresupuesto.js';

const ESTADOS_ACCION = [
  { estado: 'enviado', etiqueta: 'Marcar enviado' },
  { estado: 'aceptado', etiqueta: 'Aceptado', confirmar: true },
  { estado: 'rechazado', etiqueta: 'Rechazado', confirmar: true },
  { estado: 'borrador', etiqueta: 'Volver a borrador' },
];

function Bloque({ titulo, children }) {
  return (
    <section className="card space-y-3">
      <h2 className="text-sm font-semibold text-neutral-800">{titulo}</h2>
      {children}
    </section>
  );
}

export default function PresupuestoEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const volver = useVolver('/presupuestos');
  const { notify } = useNotification();
  const [url, cambiarUrl] = useEstadoEnUrl({ vista: '', cliente: '' });
  const [ajustesAbierto, abrirAjustes, cerrarAjustes] = usePanelEnUrl('ajustes');
  const hoy = diaEnEspana(new Date());

  const [fallo, setFallo] = useState('');
  const [ajustes, setAjustes] = useState(null);
  const [presupuesto, setPresupuesto] = useState(null);
  const [numeracion, setNumeracion] = useState(null);
  const [form, setForm] = useState(null);
  const [base, setBase] = useState('');
  const [errores, setErrores] = useState({});
  const [guardando, setGuardando] = useState(false);
  const [confirmarEstado, setConfirmarEstado] = useState(null);
  // Deshacer la aceptación de un presupuesto con trabajos: el estado al que se quiere pasar
  const [confirmarDeshacer, setConfirmarDeshacer] = useState(null);
  const [creandoTrabajo, setCreandoTrabajo] = useState(false);
  const [confirmarBorrar, setConfirmarBorrar] = useState(false);
  const [confirmarAnio, setConfirmarAnio] = useState(false);
  const clienteInicial = url.cliente;

  // Carga: ajustes siempre; el presupuesto si hay id; la numeración y la ficha en el alta
  useEffect(() => {
    let vivo = true;
    setFallo('');
    setForm(null);
    setErrores({});
    (async () => {
      try {
        const [aj, pre, num, cli] = await Promise.all([
          presupuestosService.ajustes(),
          id ? presupuestosService.get(id) : null,
          id ? null : presupuestosService.contadores(),
          !id && clienteInicial ? presupuestosService.cliente(clienteInicial).catch(() => null) : null,
        ]);
        if (!vivo) return;
        const f = formularioInicial({ presupuesto: pre, ajustes: aj, cliente: cli, hoyIso: hoy });
        setAjustes(aj);
        setPresupuesto(pre);
        setNumeracion(num);
        setForm(f);
        setBase(JSON.stringify(f));
      } catch (err) {
        if (vivo) setFallo(err.message);
      }
    })();
    return () => { vivo = false; };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = !!form && JSON.stringify(form) !== base;

  // Cambios sin guardar: el navegador avisa al cerrar o recargar
  useEffect(() => {
    if (!dirty) return undefined;
    const aviso = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', aviso);
    return () => window.removeEventListener('beforeunload', aviso);
  }, [dirty]);

  const solo = presupuesto?.estado === 'aceptado';
  const trabajos = presupuesto?.trabajos || [];
  // Lo que el formulario de «Nuevo trabajo» recibe del presupuesto (v70)
  const delPresupuesto = useMemo(
    () => (solo && presupuesto ? trabajoDesdePresupuesto(presupuesto) : null), [solo, presupuesto]);
  const faltan = ajustes ? faltanDatosEmpresa(ajustes) : [];
  const set = (patch) => setForm(f => ({ ...f, ...patch }));

  const totales = useMemo(() => (form ? totalesFormulario(form) : null), [form]);
  const totalesVista = form && totales && {
    base: totales.base, total: totales.total,
    ivaEtiqueta: form.iva_exento ? 'IVA' : `IVA ${form.iva_porcentaje} %`,
    iva: form.iva_exento ? 'Exento' : fmtEuros(totales.cuota),
  };

  const documento = useMemo(() => {
    if (!form || !ajustes) return null;
    const emisor = presupuesto && presupuesto.estado !== 'borrador' ? presupuesto.emisor : emisorDeAjustes(ajustes);
    return documentoPresupuesto(
      presupuestoDesdeFormulario(form, { emisor, numero: presupuesto?.numero ?? null, anio: presupuesto?.anio ?? null }), hoy);
  }, [form, ajustes, presupuesto, hoy]);

  const validoHasta = form && /^\d{4}-\d{2}-\d{2}$/.test(form.fecha) && Number.isInteger(Number(form.validez_dias))
    ? fmtFechaIso(sumarDiasIso(form.fecha, Number(form.validez_dias))) : '';

  const anioDelPresupuesto = form ? Number(String(form.fecha).slice(0, 4)) : null;
  const sinNumeracion = !id && numeracion?.find(n => n.anio === anioDelPresupuesto && !n.configurado);

  const recargarForm = (p) => {
    const f = formularioInicial({ presupuesto: p, ajustes, hoyIso: hoy });
    // Guardar o duplicar no devuelven los trabajos: se conservan los que había
    setPresupuesto(prev => ({ ...p, trabajos: p.trabajos ?? prev?.trabajos ?? [] }));
    setForm(f);
    setBase(JSON.stringify(f));
  };

  /** Valida y guarda. Devuelve el presupuesto guardado o null (con el aviso puesto). */
  const guardar = async ({ aunSinNumeracion = false } = {}) => {
    const errs = validarPresupuesto(form);
    setErrores(errs);
    if (Object.keys(errs).length) {
      notify.error('Revisa los campos marcados en rojo');
      return null;
    }
    if (sinNumeracion && !aunSinNumeracion) {
      setConfirmarAnio(true);
      return null;
    }
    setGuardando(true);
    try {
      const payload = payloadPresupuesto(form);
      const p = id ? await presupuestosService.update(id, payload) : await presupuestosService.create(payload);
      recargarForm(p);
      notify.success(id ? 'Presupuesto guardado' : `Presupuesto ${numeroPresupuesto(p.numero, p.anio)} creado`);
      if (!id) navigate(`/presupuestos/${p.id}`, { replace: true });
      return p;
    } catch (err) {
      notify.error(err.message);
      return null;
    } finally {
      setGuardando(false);
    }
  };

  /** Lo guardado si no hay cambios; si los hay, guarda antes. */
  const guardado = async () => (id && !dirty ? presupuesto : guardar());

  const descargarPdf = async () => {
    const p = await guardado();
    if (!p) return;
    try {
      await descargarPdfPresupuesto(p, hoy);
    } catch (err) {
      notify.error(`No se pudo generar el PDF: ${err.message}`);
    }
  };

  const cambiarEstado = async (estado, { crearTrabajo = false } = {}) => {
    setConfirmarEstado(null);
    setConfirmarDeshacer(null);
    const p = await guardado();
    if (!p) return;
    try {
      const r = await presupuestosService.estado(p.id, estado);
      recargarForm(r);
      notify.success('Estado cambiado');
      if (crearTrabajo) setCreandoTrabajo(true);
    } catch (err) {
      notify.error(err.message);
    }
  };

  // Quien pulsa un estado: aceptar y rechazar piden confirmación; deshacer la
  // aceptación de un presupuesto con trabajos, el aviso de cuáles se quedan
  const pedirEstado = (a) => {
    if (presupuesto?.estado === 'aceptado' && trabajos.length) setConfirmarDeshacer(a.estado);
    else if (a.confirmar) setConfirmarEstado(a.estado);
    else cambiarEstado(a.estado);
  };

  const duplicar = async () => {
    const p = await guardado();
    if (!p) return;
    try {
      const nuevo = await presupuestosService.duplicar(p.id);
      notify.success(`Duplicado como ${numeroPresupuesto(nuevo.numero, nuevo.anio)}`);
      navigate(`/presupuestos/${nuevo.id}`);
    } catch (err) {
      notify.error(err.message);
    }
  };

  const borrar = async () => {
    setConfirmarBorrar(false);
    try {
      await presupuestosService.remove(id);
      notify.success('Presupuesto borrado');
      navigate('/presupuestos', { replace: true });
    } catch (err) {
      notify.error(err.message);
    }
  };

  const irANumeracion = () => { setConfirmarAnio(false); abrirAjustes('numeracion'); };

  // Tras tocar los ajustes (empresa, pago, numeración) desde el panel
  const recargarAjustes = () => {
    presupuestosService.ajustes().then(setAjustes).catch(() => {});
    if (!id) presupuestosService.contadores().then(setNumeracion).catch(() => {});
  };

  if (fallo) {
    return (
      <div className="space-y-3">
        <button className="btn-secondary" onClick={volver}>‹ Volver</button>
        <div className="card text-sm text-bad-600" role="alert">{fallo}</div>
      </div>
    );
  }
  if (!form || !ajustes) return <PageLoading />;

  const efectivo = presupuesto ? estadoEfectivo(presupuesto, hoy) : null;
  const numero = presupuesto ? numeroPresupuesto(presupuesto.numero, presupuesto.anio) : null;
  const previa = url.vista === 'previa';
  const err = errores;

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <button className="btn-secondary self-start" onClick={volver}>‹ Volver</button>
        <div className="flex-1 min-w-0">
          <h1 className="text-[19px] font-semibold text-neutral-900 flex flex-wrap items-center gap-2">
            {numero ? <span className="font-mono">{numero}</span> : 'Nuevo presupuesto'}
            {efectivo && <PresupuestoEstado estado={efectivo} />}
          </h1>
          {presupuesto?.estado === 'borrador' && (
            <p className="text-neutral-500 text-sm">Borrador: se puede cambiar todo hasta que se acepte</p>
          )}
        </div>
      </div>

      {faltan.length > 0 && (
        <div role="status" className="rounded-md border border-neutral-200 bg-neutral-100 text-neutral-700 px-4 py-3 text-sm flex flex-col sm:flex-row sm:items-center gap-2">
          <span className="flex-1">
            Faltan {faltan.length > 1 ? 'el CIF y la dirección' : faltan[0] === 'cif' ? 'el CIF' : 'la dirección'} de la empresa:
            el PDF saldrá sin {faltan.length > 1 ? 'ellos' : 'él'}.
          </span>
          <button className="btn-secondary py-1.5" onClick={() => abrirAjustes('empresa')}>Completar</button>
        </div>
      )}
      {solo && (
        <div role="status" className="rounded-md border border-ok-200 bg-ok-50 text-ok-600 px-4 py-3 text-sm">
          Un presupuesto aceptado no se edita: para cambiarlo, duplícalo.
        </div>
      )}

      <div className="tabs lg:hidden">
        <button className={!previa ? 'tab-active' : 'tab'} aria-pressed={!previa} onClick={() => cambiarUrl({ vista: '' })}>Editar</button>
        <button className={previa ? 'tab-active' : 'tab'} aria-pressed={previa} onClick={() => cambiarUrl({ vista: 'previa' })}>Vista previa</button>
      </div>

      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <div className={previa ? 'hidden lg:block' : ''}>
          <fieldset disabled={solo} className="space-y-4 min-w-0">
            <Bloque titulo="Logo">
              <div role="radiogroup" aria-label="Logo del presupuesto" className="flex flex-wrap gap-3">
                {Object.values(LOGOS_PRESUPUESTO).map(l => {
                  const elegido = form.logo === l.clave;
                  return (
                    <label key={l.clave}
                      className={`cursor-pointer rounded-md border-2 bg-white p-2 flex flex-col items-center gap-1 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary-300 ${elegido ? 'border-primary-600' : 'border-neutral-200 hover:border-neutral-300'}`}>
                      <input type="radio" name="pre-logo" value={l.clave} checked={elegido} className="sr-only"
                        onChange={() => set({ logo: l.clave })} />
                      <img src={`${import.meta.env.BASE_URL}${l.fichero}`} alt="" className="h-12 w-auto" />
                      <span className={`text-xs ${elegido ? 'font-semibold text-primary-700' : 'text-neutral-600'}`}>{l.etiqueta}</span>
                    </label>
                  );
                })}
              </div>
              <p className="text-xs text-neutral-500">Solo cambia la imagen: los datos de la empresa y la numeración son los mismos.</p>
            </Bloque>

            <Bloque titulo="Cliente">
              <PresupuestoCliente form={form} onCambio={set} errores={err} disabled={solo} />
            </Bloque>

            <Bloque titulo="Servicio">
              <div>
                <label className="label" htmlFor="pre-servicio">Servicio</label>
                <input id="pre-servicio" className="input" maxLength={200} value={form.servicio} onChange={e => set({ servicio: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="pre-lugar">Lugar</label>
                <input id="pre-lugar" className="input" maxLength={200} value={form.lugar} onChange={e => set({ lugar: e.target.value })} />
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="label" htmlFor="pre-sfecha">Fecha del servicio</label>
                  <input id="pre-sfecha" type="date" className={`input ${err.servicio_fecha ? 'input-error' : ''}`} value={form.servicio_fecha} onChange={e => set({ servicio_fecha: e.target.value })} />
                  {err.servicio_fecha && <p className="text-xs text-bad-600 mt-1">{err.servicio_fecha}</p>}
                </div>
                <div>
                  <label className="label" htmlFor="pre-sfin">Fecha de fin (si dura varios días)</label>
                  <input id="pre-sfin" type="date" className={`input ${err.servicio_fecha_fin ? 'input-error' : ''}`} value={form.servicio_fecha_fin} onChange={e => set({ servicio_fecha_fin: e.target.value })} />
                  {err.servicio_fecha_fin && <p className="text-xs text-bad-600 mt-1">{err.servicio_fecha_fin}</p>}
                </div>
                <div>
                  <label className="label" htmlFor="pre-horario">Horario</label>
                  <input id="pre-horario" className="input font-mono" maxLength={60} placeholder="16:30 – 21:30" value={form.servicio_horario} onChange={e => set({ servicio_horario: e.target.value })} />
                </div>
              </div>
              <p className="text-xs text-neutral-500">Escribe el horario como 16:30 – 21:30 si quieres que pase al trabajo.</p>
            </Bloque>

            <Bloque titulo="Fecha y validez">
              <div className="grid sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="label" htmlFor="pre-fecha">Fecha del presupuesto</label>
                  <input id="pre-fecha" type="date" className={`input ${err.fecha ? 'input-error' : ''}`} value={form.fecha} onChange={e => set({ fecha: e.target.value })} />
                  {err.fecha && <p className="text-xs text-bad-600 mt-1">{err.fecha}</p>}
                </div>
                <div>
                  <label className="label" htmlFor="pre-validez">Validez, en días</label>
                  <input id="pre-validez" inputMode="numeric" className={`input font-mono ${err.validez_dias ? 'input-error' : ''}`} value={form.validez_dias} onChange={e => set({ validez_dias: e.target.value })} />
                  {err.validez_dias && <p className="text-xs text-bad-600 mt-1">{err.validez_dias}</p>}
                </div>
                <p className="text-sm text-neutral-600 pb-2">{validoHasta && <>Válido hasta el <strong className="font-mono">{validoHasta}</strong></>}</p>
              </div>
              {!id && !sinNumeracion && numeracion && (
                <p className="text-xs text-neutral-500">El número se asigna al guardar.</p>
              )}
            </Bloque>

            <Bloque titulo="Descripción">
              <label className="label sr-only" htmlFor="pre-desc">Descripción del servicio</label>
              <textarea id="pre-desc" className="input" rows={4} maxLength={5000} value={form.descripcion} onChange={e => set({ descripcion: e.target.value })} />
            </Bloque>

            <Bloque titulo="Conceptos">
              <PresupuestoLineas lineas={form.lineas} onChange={(lineas) => set({ lineas })} errores={err.lineas || []} totales={totalesVista} />
              {err.total && <p role="alert" className="text-sm text-bad-600">{err.total}</p>}
            </Bloque>

            <Bloque titulo="IVA">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.iva_exento} onChange={e => set({ iva_exento: e.target.checked })} />
                Exento
              </label>
              {!form.iva_exento && (
                <div className="w-32">
                  <label className="label" htmlFor="pre-iva">IVA, %</label>
                  <input id="pre-iva" inputMode="decimal" className={`input font-mono ${err.iva_porcentaje ? 'input-error' : ''}`}
                    value={form.iva_porcentaje} onChange={e => set({ iva_porcentaje: e.target.value })} />
                  {err.iva_porcentaje && <p className="text-xs text-bad-600 mt-1">{err.iva_porcentaje}</p>}
                </div>
              )}
            </Bloque>

            <Bloque titulo="Forma de pago">
              <p className="text-xs text-neutral-500">
                El medio, el banco y el IBAN salen de los Ajustes y se copian al guardar el borrador.
              </p>
              <div>
                <label className="label" htmlFor="pre-cuando">Cuándo se paga</label>
                <input id="pre-cuando" className="input" maxLength={200} value={form.pago_cuando} onChange={e => set({ pago_cuando: e.target.value })} />
              </div>
            </Bloque>

            <Bloque titulo="Condiciones">
              <CondicionesLista condiciones={form.condiciones} onChange={(condiciones) => set({ condiciones })} disabled={solo} />
              {err.condiciones && <p role="alert" className="text-sm text-bad-600">{err.condiciones}</p>}
              <button type="button" className="btn-secondary" onClick={() => set({ condiciones: ajustes.condiciones_defecto.map(c => ({ titulo: c.titulo || '', texto: c.texto || '' })) })}>
                Restaurar las condiciones por defecto
              </button>
            </Bloque>
          </fieldset>

          <div className="card mt-4 space-y-3">
            <div className="flex flex-col sm:flex-row flex-wrap gap-2">
              {!solo && (
                <button className="btn-primary" onClick={() => guardar()} disabled={guardando || (!!id && !dirty)}>
                  {guardando ? 'Guardando…' : id ? 'Guardar cambios' : 'Crear presupuesto'}
                </button>
              )}
              <button className="btn-secondary" onClick={descargarPdf} disabled={guardando}>Descargar PDF</button>
              {id && <button className="btn-secondary" onClick={duplicar} disabled={guardando}>Duplicar</button>}
              {solo && <button className="btn-primary" onClick={() => setCreandoTrabajo(true)}>Crear trabajo</button>}
              {id && presupuesto?.estado === 'borrador' && (
                <button className="btn-secondary text-bad-600 sm:ml-auto" onClick={() => setConfirmarBorrar(true)}>Borrar</button>
              )}
            </div>
            {id && presupuesto && (
              <div className="flex flex-wrap items-center gap-2 text-sm border-t border-neutral-100 pt-3">
                <span className="text-neutral-500">Estado:</span>
                {ESTADOS_ACCION.filter(a => a.estado !== presupuesto.estado).map(a => (
                  <button key={a.estado} className="btn-secondary py-1.5" disabled={guardando}
                    onClick={() => pedirEstado(a)}>
                    {a.etiqueta}
                  </button>
                ))}
              </div>
            )}
            {dirty && <p className="text-xs text-warn-600">Hay cambios sin guardar.</p>}
          </div>

          {id && presupuesto && (
            <div className="mt-4">
              <PresupuestoTrabajos presupuestoId={presupuesto.id} trabajos={trabajos} aceptado={solo}
                onCambio={(lista) => setPresupuesto(p => ({ ...p, trabajos: lista }))} />
            </div>
          )}
        </div>

        <div className={`${previa ? '' : 'hidden lg:block'} lg:sticky lg:top-4`}>
          {!id && <p className="text-xs text-neutral-500 mb-2">PR (se asigna al guardar)</p>}
          {documento && <PresupuestoVista documento={documento} />}
        </div>
      </div>

      <ConfirmDialog isOpen={!!confirmarEstado} onClose={() => setConfirmarEstado(null)}
        onConfirm={() => cambiarEstado(confirmarEstado)}
        title={confirmarEstado === 'aceptado' ? '¿Marcar como aceptado?' : '¿Marcar como rechazado?'}
        message={confirmarEstado === 'aceptado'
          ? 'Un presupuesto aceptado ya no se edita (se puede duplicar). Siempre puedes volver a borrador.'
          : 'El presupuesto queda como rechazado. Siempre puedes volver a borrador.'}
        confirmText={confirmarEstado === 'aceptado' ? 'Marcar aceptado' : 'Marcar rechazado'}
        secondaryText={confirmarEstado === 'aceptado' ? 'Aceptar y crear el trabajo' : ''}
        onSecondary={() => cambiarEstado('aceptado', { crearTrabajo: true })} />

      <ConfirmDialog isOpen={!!confirmarDeshacer} onClose={() => setConfirmarDeshacer(null)}
        onConfirm={() => cambiarEstado(confirmarDeshacer)}
        title="Este presupuesto tiene trabajos"
        message={`Este presupuesto tiene ${trabajos.length} trabajo${trabajos.length === 1 ? '' : 's'}: ${
          trabajos.map(t => t.identificador).join(', ')}. Seguirán como están y enlazados a él; en Trabajos se verá que el presupuesto ya no está aceptado. Si no se van a hacer, bórralos desde su ficha.`}
        confirmText="Cambiar igual" />

      {creandoTrabajo && delPresupuesto && (
        <TrabajoForm inicial={delPresupuesto.inicial}
          presupuesto={{ id: presupuesto.id, referencia: delPresupuesto.referencia }}
          onClose={() => setCreandoTrabajo(false)}
          onSaved={(t) => { setCreandoTrabajo(false); navigate(`/trabajos/${t.id}`); }} />
      )}

      <ConfirmDialog isOpen={confirmarBorrar} onClose={() => setConfirmarBorrar(false)} onConfirm={borrar} danger
        title="¿Borrar el borrador?"
        message={`El número ${numero || ''} no se volverá a usar.`}
        confirmText="Borrar" />

      <Modal isOpen={confirmarAnio} onClose={() => setConfirmarAnio(false)} title={`El año ${anioDelPresupuesto} no tiene numeración`} size="sm"
        footer={(
          <>
            <button className="btn-secondary w-full sm:w-auto" onClick={irANumeracion}>Ir a Numeración</button>
            <button className="btn-primary w-full sm:w-auto" onClick={() => { setConfirmarAnio(false); guardar({ aunSinNumeracion: true }); }}>Crear igual</button>
          </>
        )}>
        <p className="text-neutral-600 text-sm">
          Será el PR 1/{anioDelPresupuesto}. Si ya hay presupuestos de {anioDelPresupuesto} hechos fuera de la app, indica antes el último número.
        </p>
      </Modal>

      <PresupuestoAjustes isOpen={!!ajustesAbierto} onClose={cerrarAjustes} seccion={ajustesAbierto || ''}
        onCambio={recargarAjustes} />
    </div>
  );
}
