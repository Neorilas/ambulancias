import React, { useEffect, useRef, useState } from 'react';
import { presupuestosService } from '../../services/presupuestos.service.js';
import { useDebounce } from '../../hooks/useDebounce.js';
import { errorDocumento, normalizarDocumento, etiquetaDocumento } from '../../utils/presupuestos.js';

/**
 * Bloque «Cliente» del presupuesto. Una ficha por documento (CIF o DNI/NIE):
 *   - al salir del campo del documento se valida en vivo y se busca la ficha:
 *     «Cliente existente: …» (y se rellena) o «Cliente nuevo» (se crea al
 *     guardar el presupuesto);
 *   - también se puede buscar por nombre (a los 300 ms) y elegir una ficha.
 * El presupuesto lleva su COPIA de estos datos: editarlos aquí cambia la ficha
 * al guardar (si no está aceptado), pero no los PDF ya hechos.
 *
 * `form` y `onCambio(patch)` son los del editor; `errores`, los de validarPresupuesto.
 */

/** Los campos de la ficha → las claves `cliente_*` del formulario. */
export function formDesdeFicha(f) {
  const t = (v) => (v === null || v === undefined ? '' : String(v));
  return {
    cliente_id: f.id,
    cliente_tipo_documento: f.tipo_documento,
    cliente_documento: t(f.documento),
    cliente_documento_extranjero: !!Number(f.documento_extranjero),
    cliente_nombre: t(f.razon_social),
    cliente_direccion: t(f.direccion),
    cliente_contacto: t(f.contacto),
    cliente_cargo: t(f.cargo),
    cliente_email: t(f.email),
    cliente_telefono: t(f.telefono),
    cliente_web: t(f.web),
  };
}

export default function PresupuestoCliente({ form, onCambio, errores = {}, disabled = false }) {
  const [docTocado, setDocTocado] = useState(false);
  const [estado, setEstado] = useState(null); // { existe: bool, nombre } tras buscar por documento
  const [buscando, setBuscando] = useState('');
  const [resultados, setResultados] = useState(null);
  const [falloBusqueda, setFalloBusqueda] = useState('');
  const ultimoDoc = useRef(normalizarDocumento(form.cliente_documento));
  const consulta = useDebounce(buscando.trim(), 300);

  const esPersona = form.cliente_tipo_documento === 'dni';
  const errDoc = errorDocumento(form.cliente_tipo_documento, form.cliente_documento, form.cliente_documento_extranjero);
  const verErrDoc = (docTocado && errDoc) || errores.cliente_documento;

  useEffect(() => {
    if (consulta.length < 2) { setResultados(null); return undefined; }
    let vivo = true;
    setFalloBusqueda('');
    presupuestosService.clientes({ q: consulta, limit: 10 })
      .then(r => vivo && setResultados(r.data))
      .catch(err => vivo && setFalloBusqueda(err.message));
    return () => { vivo = false; };
  }, [consulta]);

  const elegir = (ficha) => {
    ultimoDoc.current = normalizarDocumento(ficha.documento);
    onCambio(formDesdeFicha(ficha));
    setEstado({ existe: true, nombre: ficha.razon_social });
    setBuscando('');
    setResultados(null);
  };

  const alSalirDelDocumento = async () => {
    setDocTocado(true);
    const doc = normalizarDocumento(form.cliente_documento);
    if (errDoc || !doc || doc === ultimoDoc.current) return;
    ultimoDoc.current = doc;
    try {
      const ficha = await presupuestosService.clientePorDocumento(doc);
      if (ficha) elegir(ficha);
      else { onCambio({ cliente_id: null }); setEstado({ existe: false }); }
    } catch (err) {
      setFalloBusqueda(err.message);
    }
  };

  const campo = (clave, etiqueta, extra = {}) => (
    <div className={extra.className}>
      <label className="label" htmlFor={`cli-${clave}`}>{etiqueta}</label>
      <input id={`cli-${clave}`} className={`input ${errores[clave] ? 'input-error' : ''}`} maxLength={extra.max}
        type={extra.type || 'text'} value={form[clave]} onChange={e => onCambio({ [clave]: e.target.value })} />
      {errores[clave] && <p className="text-xs text-bad-600 mt-1">{errores[clave]}</p>}
    </div>
  );

  return (
    <div className="space-y-3">
      {!disabled && (
        <div className="relative">
          <label className="label" htmlFor="cli-buscar">Buscar cliente por nombre</label>
          <input id="cli-buscar" type="search" className="input" placeholder="Escribe al menos 2 letras…"
            value={buscando} onChange={e => setBuscando(e.target.value)} autoComplete="off" />
          {falloBusqueda && <p role="alert" className="text-xs text-bad-600 mt-1">{falloBusqueda}</p>}
          {resultados && (
            <ul className="absolute z-10 left-0 right-0 mt-1 bg-white border border-neutral-200 rounded-md shadow-lg max-h-60 overflow-auto" role="listbox">
              {resultados.length === 0 && <li className="px-3 py-2 text-sm text-neutral-500">Ninguna ficha con ese nombre</li>}
              {resultados.map(f => (
                <li key={f.id}>
                  <button type="button" role="option" aria-selected="false" className="w-full text-left px-3 py-2 text-sm hover:bg-neutral-50"
                    onClick={() => elegir(f)}>
                    <span className="font-medium">{f.razon_social}</span>{' '}
                    <span className="font-mono text-xs text-neutral-500">{etiquetaDocumento(f.tipo_documento, f.documento)} {f.documento}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="grid sm:grid-cols-[11rem_1fr] gap-3">
        <div>
          <label className="label" htmlFor="cli-tipo">Tipo</label>
          <select id="cli-tipo" className="input" value={form.cliente_tipo_documento}
            onChange={e => onCambio({ cliente_tipo_documento: e.target.value })}>
            <option value="cif">Empresa (CIF)</option>
            <option value="dni">Persona (DNI/NIE)</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="cli-documento">{esPersona ? 'DNI o NIE' : 'CIF'}</label>
          <input id="cli-documento" className={`input font-mono ${verErrDoc ? 'input-error' : ''}`} maxLength={40}
            value={form.cliente_documento} autoComplete="off"
            onChange={e => onCambio({ cliente_documento: e.target.value, cliente_id: null })}
            onBlur={alSalirDelDocumento} />
          {verErrDoc && <p role="alert" className="text-xs text-bad-600 mt-1">{verErrDoc}</p>}
          {!verErrDoc && estado?.existe && <p className="text-xs text-ok-600 mt-1">Cliente existente: {estado.nombre}</p>}
          {!verErrDoc && estado && !estado.existe && (
            <p className="text-xs text-neutral-500 mt-1">Cliente nuevo: se creará su ficha al guardar</p>
          )}
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm text-neutral-700">
        <input type="checkbox" checked={form.cliente_documento_extranjero}
          onChange={e => onCambio({ cliente_documento_extranjero: e.target.checked })} />
        Documento de otro país
      </label>

      {campo('cliente_nombre', esPersona ? 'Nombre y apellidos' : 'Razón social', { max: 200 })}
      {campo('cliente_direccion', 'Dirección (opcional)', { max: 300 })}
      <div className="grid sm:grid-cols-2 gap-3">
        {campo('cliente_contacto', 'Persona de contacto (opcional)', { max: 150 })}
        {campo('cliente_cargo', 'Cargo (opcional)', { max: 150 })}
        {campo('cliente_email', 'Correo (opcional)', { max: 150, type: 'email' })}
        {campo('cliente_telefono', 'Teléfono (opcional)', { max: 40 })}
      </div>
      {campo('cliente_web', 'Web (opcional)', { max: 150 })}
      <p className="text-xs text-neutral-500">
        Los datos de la persona de contacto se borran a los 2 meses sin usar la ficha.
      </p>
    </div>
  );
}
