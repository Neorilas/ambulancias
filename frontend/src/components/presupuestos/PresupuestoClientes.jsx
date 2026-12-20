import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { presupuestosService } from '../../services/presupuestos.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import Modal from '../common/Modal.jsx';
import PresupuestoEstado from './PresupuestoEstado.jsx';
import { useBuscadorEnUrl, usePanelEnUrl, paginaDeUrl } from '../../hooks/useNavegacion.js';
import { reportarFalloDeCarga } from '../../utils/reporteErrores.js';
import { etiquetaDocumento, errorDocumento, fmtEuros, fmtFechaIso, numeroPresupuesto } from '../../utils/presupuestos.js';
import { formatFechaSola } from '../../utils/dateUtils.js';

/**
 * Pestaña «Clientes» de /presupuestos: una ficha por documento. La ficha se
 * abre en un panel (`?cliente=<id>`), editable, con sus presupuestos. Editar la
 * ficha NO toca ningún presupuesto (cada uno lleva su copia). Las fichas no se
 * borran a mano: lo hace la retención a los 2 meses si no tienen presupuestos.
 */

const POR_PAGINA = 20;

function FichaCliente({ id, onCerrar, onGuardado }) {
  const { notify } = useNotification();
  const navigate = useNavigate();
  const [ficha, setFicha] = useState(null);
  const [form, setForm] = useState(null);
  const [fallo, setFallo] = useState('');
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    let vivo = true;
    presupuestosService.cliente(id)
      .then(f => {
        if (!vivo) return;
        setFicha(f);
        setForm({
          tipo_documento: f.tipo_documento, documento: f.documento, documento_extranjero: !!Number(f.documento_extranjero),
          razon_social: f.razon_social || '', direccion: f.direccion || '', web: f.web || '', contacto: f.contacto || '',
          cargo: f.cargo || '', email: f.email || '', telefono: f.telefono || '', notas: f.notas || '',
        });
      })
      .catch(err => vivo && setFallo(err.message));
    return () => { vivo = false; };
  }, [id]);

  const set = (patch) => setForm(f => ({ ...f, ...patch }));

  const guardar = async (e) => {
    e.preventDefault();
    const fallo = errorDocumento(form.tipo_documento, form.documento, form.documento_extranjero);
    if (fallo) { setError(fallo); return; }
    if (!form.razon_social.trim()) { setError('Falta la razón social'); return; }
    setError('');
    setGuardando(true);
    try {
      const f = await presupuestosService.guardarCliente(id, form);
      setFicha(prev => ({ ...prev, ...f }));
      notify.success('Cliente guardado');
      onGuardado?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  const campo = (clave, etiqueta, max) => (
    <div>
      <label className="label" htmlFor={`ficha-${clave}`}>{etiqueta}</label>
      <input id={`ficha-${clave}`} className="input" maxLength={max} value={form[clave]} onChange={e => set({ [clave]: e.target.value })} />
    </div>
  );

  return (
    <Modal isOpen onClose={onCerrar} title="Ficha de cliente" size="lg">
      {fallo ? <p role="alert" className="text-sm text-bad-600">{fallo}</p> : !form ? <PageLoading /> : (
        <form onSubmit={guardar} className="space-y-3">
          <div className="grid sm:grid-cols-[11rem_1fr] gap-3">
            <div>
              <label className="label" htmlFor="ficha-tipo">Tipo</label>
              <select id="ficha-tipo" className="input" value={form.tipo_documento} onChange={e => set({ tipo_documento: e.target.value })}>
                <option value="cif">Empresa (CIF)</option>
                <option value="dni">Persona (DNI/NIE)</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ficha-documento">Documento</label>
              <input id="ficha-documento" className="input font-mono" maxLength={40} value={form.documento} onChange={e => set({ documento: e.target.value })} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm text-neutral-700">
            <input type="checkbox" checked={form.documento_extranjero} onChange={e => set({ documento_extranjero: e.target.checked })} />
            Documento de otro país
          </label>
          {campo('razon_social', form.tipo_documento === 'dni' ? 'Nombre y apellidos' : 'Razón social', 200)}
          {campo('direccion', 'Dirección', 300)}
          <div className="grid sm:grid-cols-2 gap-3">
            {campo('contacto', 'Persona de contacto', 150)}
            {campo('cargo', 'Cargo', 150)}
            {campo('email', 'Correo', 150)}
            {campo('telefono', 'Teléfono', 40)}
          </div>
          {campo('web', 'Web', 150)}
          {campo('notas', 'Notas', 500)}
          {ficha.anonimizado_at && (
            <p className="text-xs text-neutral-500">Los datos de contacto se borraron por la retención de 2 meses.</p>
          )}
          {error && <p role="alert" className="text-sm text-bad-600">{error}</p>}
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="submit" className="btn-primary" disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar cliente'}</button>
            <button type="button" className="btn-secondary" onClick={() => navigate(`/presupuestos/nuevo?cliente=${id}`)}>
              Nuevo presupuesto para este cliente
            </button>
          </div>

          <h3 className="text-sm font-semibold text-neutral-700 pt-2">Presupuestos de este cliente</h3>
          {ficha.presupuestos?.length ? (
            <ul className="divide-y divide-neutral-100 text-sm">
              {ficha.presupuestos.map(p => (
                <li key={p.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Link className="font-mono text-primary-700 hover:underline" to={`/presupuestos/${p.id}`}>{numeroPresupuesto(p.numero, p.anio)}</Link>
                  <span className="text-neutral-500">{fmtFechaIso(p.fecha)}</span>
                  <span className="truncate flex-1 min-w-0">{p.servicio || ''}</span>
                  <span className="font-mono">{fmtEuros(p.total)}</span>
                  <PresupuestoEstado estado={p.estado_efectivo} />
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-neutral-500">Todavía no tiene presupuestos.</p>}
        </form>
      )}
    </Modal>
  );
}

export default function PresupuestoClientes({ url, cambiar }) {
  const pagina = paginaDeUrl(url.pagina);
  const [texto, setTexto] = useBuscadorEnUrl(url.qc, (qc) => cambiar({ qc, pagina: '1' }));
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [version, setVersion] = useState(0);
  const [abierto, abrir, cerrar] = usePanelEnUrl('cliente');

  const cargar = useCallback(() => {
    let vivo = true;
    setFallo('');
    presupuestosService.clientes({ q: url.qc, page: pagina, limit: POR_PAGINA })
      .then(d => vivo && setDatos(d))
      .catch(err => {
        if (!vivo) return;
        reportarFalloDeCarga(err, 'La lista de clientes');
        setFallo(err.message);
      });
    return () => { vivo = false; };
  }, [url.qc, pagina, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => cargar(), [cargar]);

  const totalPaginas = datos ? Math.max(1, Math.ceil(datos.total / POR_PAGINA)) : 1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input type="search" className="input py-1.5 text-sm flex-1 min-w-[12rem] max-w-sm" placeholder="Buscar por nombre o documento…"
          value={texto} onChange={e => setTexto(e.target.value)} aria-label="Buscar cliente" />
        {datos && <span className="text-neutral-500">{datos.total} {datos.total === 1 ? 'cliente' : 'clientes'}</span>}
      </div>
      <p className="text-xs text-neutral-500">
        Los datos de la persona de contacto se borran a los 2 meses sin usar la ficha; las fichas sin presupuestos, también.
      </p>

      {fallo ? (
        <div className="card text-sm">
          <p className="text-bad-600">{fallo}</p>
          <button className="btn-secondary mt-3 py-1.5 text-sm" onClick={() => setVersion(v => v + 1)}>Reintentar</button>
        </div>
      ) : !datos ? <PageLoading /> : datos.data.length === 0 ? (
        <div className="empty">
          <p className="empty-title">{url.qc ? 'Ningún cliente con esa búsqueda' : 'Todavía no hay clientes'}</p>
          <p className="empty-hint">Las fichas se crean al guardar un presupuesto</p>
        </div>
      ) : (
        <>
          <ul className="card p-0 divide-y divide-neutral-100">
            {datos.data.map(c => (
              <li key={c.id}>
                <button type="button" className="w-full text-left px-4 py-3 hover:bg-neutral-50 flex flex-wrap items-center gap-x-4 gap-y-1"
                  onClick={() => abrir(c.id)}>
                  <span className="font-medium flex-1 min-w-[10rem]">{c.razon_social}</span>
                  <span className="font-mono text-xs text-neutral-600">{etiquetaDocumento(c.tipo_documento, c.documento)} {c.documento}</span>
                  <span className="text-sm text-neutral-500">{c.contacto || '—'}</span>
                  <span className="text-sm font-mono">{c.n_presupuestos} {Number(c.n_presupuestos) === 1 ? 'presupuesto' : 'presupuestos'}</span>
                  <span className="text-xs text-neutral-500">{c.ultimo_uso_at ? `usado el ${formatFechaSola(c.ultimo_uso_at)}` : 'sin uso'}</span>
                </button>
              </li>
            ))}
          </ul>
          {totalPaginas > 1 && (
            <div className="flex items-center justify-center gap-3 text-sm">
              <button className="btn-secondary py-1.5" disabled={pagina <= 1} onClick={() => cambiar({ pagina: String(pagina - 1) })}>Anterior</button>
              <span className="text-neutral-600">Página {pagina} de {totalPaginas}</span>
              <button className="btn-secondary py-1.5" disabled={pagina >= totalPaginas} onClick={() => cambiar({ pagina: String(pagina + 1) })}>Siguiente</button>
            </div>
          )}
        </>
      )}

      {abierto && <FichaCliente id={abierto} onCerrar={cerrar} onGuardado={() => setVersion(v => v + 1)} />}
    </div>
  );
}
