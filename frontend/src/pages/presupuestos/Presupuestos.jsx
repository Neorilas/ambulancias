/**
 * pages/presupuestos/Presupuestos.jsx
 *
 * Presupuestos y clientes (v69, MAPA_CODIGO.md §2.16), en dos pestañas
 * (`?vista=presupuestos|clientes`). Solo `gestionar_presupuestos`
 * (administrador; superadmin): para el resto la ruta no existe (404).
 *
 * Filtros, página y pestaña van en la URL (`useEstadoEnUrl`): se salta a un
 * presupuesto o a una ficha y «atrás» vuelve igual. Los ajustes se abren en un
 * panel con `?ajustes=<apartado>` (`usePanelEnUrl`).
 *
 * Dos franjas arriba: ámbar si el año en curso no tiene numeración (hay que
 * indicar el último número que ya existe) y gris si faltan el CIF o la
 * dirección de la empresa (los PDF saldrán sin esas líneas).
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { presupuestosService } from '../../services/presupuestos.service.js';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import PresupuestoEstado from '../../components/presupuestos/PresupuestoEstado.jsx';
import PresupuestoClientes from '../../components/presupuestos/PresupuestoClientes.jsx';
import PresupuestoAjustes from '../../components/presupuestos/PresupuestoAjustes.jsx';
import { useBuscadorEnUrl, useEstadoEnUrl, usePanelEnUrl, paginaDeUrl } from '../../hooks/useNavegacion.js';
import { reportarFalloDeCarga } from '../../utils/reporteErrores.js';
import { diaEnEspana } from '../../utils/dateUtils.js';
import { avisoNumeracion, faltanDatosEmpresa, fmtEuros, fmtFechaIso, numeroPresupuesto } from '../../utils/presupuestos.js';
import { PRESUPUESTO_ESTADO_LABELS, PRESUPUESTO_ESTADOS } from '../../utils/constants.js';

const POR_PAGINA = 20;
const VISTAS = [{ key: 'presupuestos', label: 'Presupuestos' }, { key: 'clientes', label: 'Clientes' }];
const FILTROS_ESTADO = [...PRESUPUESTO_ESTADOS, 'caducado'];

function textoFaltan(faltan) {
  if (faltan.includes('cif') && faltan.includes('direccion')) return 'el CIF y la dirección';
  return faltan.includes('cif') ? 'el CIF' : 'la dirección';
}

export default function Presupuestos() {
  const navigate = useNavigate();
  const [url, cambiar] = useEstadoEnUrl({ vista: 'presupuestos', q: '', estado: '', anio: '', pagina: '1', qc: '' });
  const vista = VISTAS.some(v => v.key === url.vista) ? url.vista : 'presupuestos';
  const pagina = paginaDeUrl(url.pagina);
  const [texto, setTexto] = useBuscadorEnUrl(url.q, (q) => cambiar({ q, pagina: '1' }));
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState('');
  const [version, setVersion] = useState(0);
  const [empresa, setEmpresa] = useState(null);
  const [ajustesAbierto, abrirAjustes, cerrarAjustes] = usePanelEnUrl('ajustes', { alCerrar: () => setVersion(v => v + 1) });
  const hoy = diaEnEspana(new Date());

  // Los datos de la empresa (para la franja gris): se piden aparte y se refrescan al cerrar los ajustes
  useEffect(() => {
    let vivo = true;
    presupuestosService.ajustes().then(a => vivo && setEmpresa(a)).catch(() => {});
    return () => { vivo = false; };
  }, [version]);

  const cargar = useCallback(() => {
    if (vista !== 'presupuestos') return undefined;
    let vivo = true;
    setFallo('');
    presupuestosService.list({ q: url.q, estado: url.estado, anio: url.anio, page: pagina, limit: POR_PAGINA })
      .then(d => vivo && setDatos(d))
      .catch(err => {
        if (!vivo) return;
        reportarFalloDeCarga(err, 'La lista de presupuestos');
        setFallo(err.message);
      });
    return () => { vivo = false; };
  }, [vista, url.q, url.estado, url.anio, pagina, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => cargar(), [cargar]);

  const faltan = empresa ? faltanDatosEmpresa(empresa) : [];
  const sinNumeracion = datos ? avisoNumeracion(datos.numeracion, hoy) : false;
  const totalPaginas = datos ? Math.max(1, Math.ceil(datos.total / POR_PAGINA)) : 1;

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="text-[19px] font-semibold text-neutral-900">Presupuestos</h1>
          <p className="text-neutral-500 text-sm">Presupuestos para clientes, con su PDF, y las fichas de cliente</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn-secondary" onClick={() => abrirAjustes('general')}>Ajustes</button>
          <button className="btn-primary" onClick={() => navigate('/presupuestos/nuevo')}>Nuevo presupuesto</button>
        </div>
      </div>

      {sinNumeracion && (
        <div role="status" className="rounded-md border border-warn-200 bg-warn-50 text-warn-600 px-4 py-3 text-sm flex flex-col sm:flex-row sm:items-center gap-2">
          <span className="flex-1">
            El año {hoy.slice(0, 4)} todavía no tiene numeración. Indica el último presupuesto que ya existe para que la app siga desde ahí.
          </span>
          <button className="btn-secondary py-1.5" onClick={() => abrirAjustes('numeracion')}>Indicar el último número</button>
        </div>
      )}
      {faltan.length > 0 && (
        <div role="status" className="rounded-md border border-neutral-200 bg-neutral-100 text-neutral-700 px-4 py-3 text-sm flex flex-col sm:flex-row sm:items-center gap-2">
          <span className="flex-1">Faltan {textoFaltan(faltan)} de la empresa: los PDF saldrán sin {faltan.length > 1 ? 'ellos' : 'él'}.</span>
          <button className="btn-secondary py-1.5" onClick={() => abrirAjustes('empresa')}>Completar</button>
        </div>
      )}

      <div className="tabs">
        {VISTAS.map(v => (
          <button key={v.key} onClick={() => cambiar({ vista: v.key })} aria-pressed={vista === v.key}
            className={vista === v.key ? 'tab-active' : 'tab'}>
            {v.label}
          </button>
        ))}
      </div>

      {vista === 'clientes' ? <PresupuestoClientes url={url} cambiar={cambiar} /> : (
        <>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <input type="search" className="input py-1.5 text-sm flex-1 min-w-[12rem] max-w-sm" placeholder="Buscar por número, cliente, servicio…"
              value={texto} onChange={e => setTexto(e.target.value)} aria-label="Buscar presupuesto" />
            <select className="input py-1.5 text-sm w-auto" value={url.estado} aria-label="Estado"
              onChange={e => cambiar({ estado: e.target.value, pagina: '1' })}>
              <option value="">Todos los estados</option>
              {FILTROS_ESTADO.map(e => <option key={e} value={e}>{PRESUPUESTO_ESTADO_LABELS[e]}</option>)}
            </select>
            <select className="input py-1.5 text-sm w-auto" value={url.anio} aria-label="Año"
              onChange={e => cambiar({ anio: e.target.value, pagina: '1' })}>
              <option value="">Todos los años</option>
              {(datos?.anios || []).map(a => <option key={a} value={a}>{a}</option>)}
            </select>
            {datos && <span className="text-neutral-500">{datos.total} {datos.total === 1 ? 'presupuesto' : 'presupuestos'}</span>}
          </div>

          {fallo ? (
            <div className="card text-sm">
              <p className="text-bad-600">{fallo}</p>
              <button className="btn-secondary mt-3 py-1.5 text-sm" onClick={() => setVersion(v => v + 1)}>Reintentar</button>
            </div>
          ) : !datos ? <PageLoading /> : datos.data.length === 0 ? (
            <div className="empty">
              <p className="empty-title">{url.q || url.estado || url.anio ? 'Ningún presupuesto con estos filtros' : 'Todavía no hay presupuestos'}</p>
              <p className="empty-hint">Crea el primero con «Nuevo presupuesto»</p>
            </div>
          ) : (
            <>
              {/* Móvil: tarjetas */}
              <ul className="space-y-2 md:hidden">
                {datos.data.map(p => (
                  <li key={p.id}>
                    <Link to={`/presupuestos/${p.id}`} className="card block space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold">{numeroPresupuesto(p.numero, p.anio)}</span>
                        <PresupuestoEstado estado={p.estado_efectivo} />
                      </div>
                      <p className="font-medium">{p.cliente_nombre}</p>
                      {p.servicio && <p className="text-sm text-neutral-600 truncate">{p.servicio}</p>}
                      <div className="flex justify-between text-sm text-neutral-500">
                        <span>{fmtFechaIso(p.fecha)}</span>
                        <span className="font-mono text-neutral-800">{fmtEuros(p.total)}</span>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              {/* Escritorio: tabla */}
              <div className="card p-0 overflow-hidden hidden md:block">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-neutral-50 text-neutral-600 text-xs uppercase">
                      <tr>
                        <th className="px-3 py-2.5 text-left">Número</th>
                        <th className="px-3 py-2.5 text-left">Fecha</th>
                        <th className="px-3 py-2.5 text-left">Cliente</th>
                        <th className="px-3 py-2.5 text-left">Servicio</th>
                        <th className="px-3 py-2.5 text-right">Total</th>
                        <th className="px-3 py-2.5 text-left whitespace-nowrap">Válido hasta</th>
                        <th className="px-3 py-2.5 text-left">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {datos.data.map(p => (
                        <tr key={p.id} className="hover:bg-neutral-50">
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap">
                            <Link className="text-primary-700 hover:underline" to={`/presupuestos/${p.id}`}>{numeroPresupuesto(p.numero, p.anio)}</Link>
                          </td>
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap">{fmtFechaIso(p.fecha)}</td>
                          <td className="px-3 py-2.5">{p.cliente_nombre}</td>
                          <td className="px-3 py-2.5 text-neutral-600 max-w-[16rem] truncate">{p.servicio || '—'}</td>
                          <td className="px-3 py-2.5 font-mono text-right whitespace-nowrap">{fmtEuros(p.total)}</td>
                          <td className="px-3 py-2.5 font-mono whitespace-nowrap">{fmtFechaIso(p.valido_hasta)}</td>
                          <td className="px-3 py-2.5"><PresupuestoEstado estado={p.estado_efectivo} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              {totalPaginas > 1 && (
                <div className="flex items-center justify-center gap-3 text-sm">
                  <button className="btn-secondary py-1.5" disabled={pagina <= 1} onClick={() => cambiar({ pagina: String(pagina - 1) })}>Anterior</button>
                  <span className="text-neutral-600">Página {pagina} de {totalPaginas}</span>
                  <button className="btn-secondary py-1.5" disabled={pagina >= totalPaginas} onClick={() => cambiar({ pagina: String(pagina + 1) })}>Siguiente</button>
                </div>
              )}
            </>
          )}
        </>
      )}

      <PresupuestoAjustes isOpen={!!ajustesAbierto} onClose={cerrarAjustes} seccion={ajustesAbierto || ''}
        onCambio={() => setVersion(v => v + 1)} />
    </div>
  );
}
