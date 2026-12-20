/**
 * pages/botiquines/BotiquinDetalle.jsx
 *
 * Ficha de un botiquín (v68, MAPA_CODIGO.md §2.15): su material por lote con
 * la caducidad a la vista, las acciones sobre él (añadir del almacén,
 * devolver, descartar, corregir una cantidad), dónde está (en qué ambulancia
 * de qué trabajo) y su historial. Retirar solo se puede con el botiquín
 * vacío y fuera de cualquier asignación abierta (lo comprueba el backend).
 *
 * Reponer un botiquín tras un servicio es «+ Añadir del almacén»: la marca
 * «Repuesto» de /reposicion no toca el stock.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { botiquinesService } from '../../services/botiquines.service.js';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import ConfirmDialog from '../../components/common/ConfirmDialog.jsx';
import {
  BotiquinForm, CargaForm, DevolucionForm, DescarteForm, RecuentoForm,
} from '../../components/botiquines/FormulariosBotiquin.jsx';
import { useVolver } from '../../hooks/useNavegacion.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { formatDateTimeShort } from '../../utils/dateUtils.js';
import { reportarFalloDeCarga } from '../../utils/reporteErrores.js';
import {
  estadoCaducidad, claseCaducidad, textoCaducidad, textoDonde, estadoAsignacion, TIPO_MOVIMIENTO_BOTIQUIN,
} from '../../utils/botiquines.js';

const POR_PAGINA = 20;

function Historial({ id, version }) {
  const [pagina, setPagina] = useState(1);
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let vivo = true;
    setError(false);
    botiquinesService.movimientos(id, { page: pagina, limit: POR_PAGINA })
      .then(d => { if (vivo) setDatos(d); })
      .catch(() => { if (vivo) setError(true); });
    return () => { vivo = false; };
  }, [id, pagina, version]);

  if (error) return <p className="text-sm text-bad-600">No se pudo cargar el historial</p>;
  if (!datos) return <p className="text-sm text-neutral-500">Cargando el historial…</p>;
  if (!datos.data.length) return <p className="text-sm text-neutral-500">Todavía no hay movimientos</p>;
  const paginas = Math.max(1, Math.ceil(datos.total / POR_PAGINA));
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-neutral-100" aria-label="Historial del botiquín">
        {datos.data.map(m => {
          const t = TIPO_MOVIMIENTO_BOTIQUIN[m.tipo] || { label: m.tipo, clase: 'badge-gray' };
          return (
            <li key={m.id} className="py-2 flex items-start gap-3 text-sm">
              <span className={`${t.clase} shrink-0`}>{t.label}</span>
              <div className="min-w-0 flex-1">
                <p className="text-neutral-900">
                  {m.producto}{m.presentacion ? <span className="text-neutral-500"> · {m.presentacion}</span> : null}
                  {m.caducidad ? <span className="text-neutral-500"> · cad. {textoCaducidad(m.caducidad)}</span> : null}
                </p>
                <p className="text-xs text-neutral-500">
                  <span className="font-mono">{formatDateTimeShort(m.fecha)}</span>
                  {m.usuario ? ` · ${m.usuario}` : ''}
                  {m.trabajo_identificador ? ` · ${m.trabajo_identificador}` : ''}
                  {m.notas ? ` · ${m.notas}` : ''}
                </p>
              </div>
              <span className="font-mono font-medium shrink-0">{m.cantidad > 0 ? `+${m.cantidad}` : `−${-m.cantidad}`}</span>
            </li>
          );
        })}
      </ul>
      {paginas > 1 && (
        <div className="flex items-center justify-between text-sm">
          <button className="btn-secondary" disabled={pagina <= 1} onClick={() => setPagina(p => p - 1)}>Anteriores</button>
          <span className="text-neutral-500">Página {pagina} de {paginas}</span>
          <button className="btn-secondary" disabled={pagina >= paginas} onClick={() => setPagina(p => p + 1)}>Siguientes</button>
        </div>
      )}
    </div>
  );
}

export default function BotiquinDetalle() {
  const { id } = useParams();
  const volver = useVolver('/botiquines');
  const { notify } = useNotification();
  const [b, setB] = useState(null);
  const [error, setError] = useState('');
  const [popup, setPopup] = useState(null); // { tipo, lote? }
  const [retirando, setRetirando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [version, setVersion] = useState(0);

  const cargar = useCallback(async () => {
    setError('');
    try {
      setB(await botiquinesService.get(id));
    } catch (err) {
      setError(err.status === 404 ? 'Ese botiquín no existe' : err.message);
      reportarFalloDeCarga(err, 'Ficha del botiquín');
    }
  }, [id]);

  useEffect(() => { setB(null); cargar(); }, [cargar]);

  const hecho = (mensaje) => () => {
    setPopup(null);
    notify.success(mensaje);
    setVersion(v => v + 1);
    cargar();
  };

  const cambiarActivo = async (activo) => {
    setEnviando(true);
    try {
      await botiquinesService.guardar(b.id, { activo });
      notify.success(activo ? 'Botiquín reactivado' : 'Botiquín retirado');
      setRetirando(false);
      cargar();
    } catch (err) {
      setRetirando(false);
      notify.error(err.message);
    } finally {
      setEnviando(false);
    }
  };

  if (error) {
    return (
      <div className="space-y-4">
        <button className="btn-ghost" onClick={volver}>‹ Botiquines</button>
        <div className="card text-sm text-bad-700 flex items-center gap-3" role="alert">
          <span className="flex-1">{error}</span>
          <button className="btn-secondary" onClick={cargar}>Reintentar</button>
        </div>
      </div>
    );
  }
  if (!b) return <PageLoading />;

  const abiertas = b.asignaciones.filter(a => a.estado === 'programada' || a.estado === 'activa');
  const cerradas = b.asignaciones.filter(a => a.estado !== 'programada' && a.estado !== 'activa');
  const filaAsignacion = (a) => (
    <li key={a.asignacion_id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="font-medium text-neutral-900">{textoDonde(a)}</span>
      {a.trabajo_id && (
        <Link to={`/trabajos/${a.trabajo_id}?ver=${a.asignacion_id}`} className="text-primary-700 hover:underline">
          {a.trabajo || 'Ver trabajo'}
        </Link>
      )}
      <span className="text-xs text-neutral-500 font-mono">{formatDateTimeShort(a.fecha_inicio)}</span>
      <span className="badge-gray">{estadoAsignacion(a.estado)}</span>
      {a.pendiente_reponer && <span className="badge-yellow" data-testid="pendiente-reponer">Pendiente de reponer</span>}
    </li>
  );

  return (
    <div className="space-y-5 animate-fade-in">
      <button className="btn-ghost -ml-2" onClick={volver}>‹ Botiquines</button>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[19px] font-semibold text-neutral-900">
            {b.nombre} {!b.activo && <span className="badge-gray align-middle">Retirado</span>}
          </h1>
          {b.notas && <p className="text-sm text-neutral-600">{b.notas}</p>}
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => setPopup({ tipo: 'editar' })}>Editar</button>
          {b.activo
            ? <button className="btn-secondary" onClick={() => setRetirando(true)}>Retirar</button>
            : <button className="btn-secondary" onClick={() => cambiarActivo(true)} disabled={enviando}>Reactivar</button>}
        </div>
      </div>

      <section className="card space-y-3" aria-labelledby="bot-material">
        <div className="flex items-center justify-between gap-2">
          <h2 id="bot-material" className="font-semibold text-neutral-900">Material</h2>
          {b.activo && (
            <button className="btn-primary" onClick={() => setPopup({ tipo: 'carga' })}>+ Añadir del almacén</button>
          )}
        </div>
        {b.stock.length === 0 ? (
          <p className="text-sm text-neutral-500">Sin material. Se puede usar igual: apuntarán el gasto en texto.</p>
        ) : (
          <ul className="divide-y divide-neutral-100" data-testid="stock-botiquin">
            {b.stock.map(l => {
              const estado = estadoCaducidad(l.caducidad, b.hoy);
              return (
                <li key={l.lote_id} className="py-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-neutral-900">
                      {l.nombre}{l.presentacion ? <span className="font-normal text-neutral-500"> · {l.presentacion}</span> : null}
                    </p>
                    <p className={`text-xs ${claseCaducidad(estado)}`}>
                      {l.caducidad ? `cad. ${textoCaducidad(l.caducidad)}` : 'sin fecha'}{estado === 'caducado' ? ' · CADUCADO' : ''}
                    </p>
                  </div>
                  <span className="font-mono font-semibold w-10 text-right" aria-label={`Cantidad de ${l.nombre}`}>{l.cantidad}</span>
                  <div className="flex gap-1.5 text-sm">
                    {l.cantidad > 0 && <button className="btn-secondary btn-sm" onClick={() => setPopup({ tipo: 'devolver', lote: l })}>Devolver</button>}
                    {l.cantidad > 0 && <button className="btn-secondary btn-sm" onClick={() => setPopup({ tipo: 'descartar', lote: l })}>Descartar</button>}
                    <button className="btn-secondary btn-sm" onClick={() => setPopup({ tipo: 'recuento', lote: l })}>Corregir cantidad</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="card space-y-2" aria-labelledby="bot-donde">
        <h2 id="bot-donde" className="font-semibold text-neutral-900">Dónde está</h2>
        {abiertas.length === 0 && cerradas.length === 0 ? (
          <p className="text-sm text-neutral-500">Todavía no se ha asignado a ninguna ambulancia. Se asigna desde el trabajo, en la ambulancia que lo lleve.</p>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {abiertas.map(filaAsignacion)}
            {cerradas.map(filaAsignacion)}
          </ul>
        )}
      </section>

      <section className="card space-y-2" aria-labelledby="bot-historial">
        <h2 id="bot-historial" className="font-semibold text-neutral-900">Historial</h2>
        <Historial id={b.id} version={version} />
      </section>

      <BotiquinForm isOpen={popup?.tipo === 'editar'} onClose={() => setPopup(null)} botiquin={b} onHecho={hecho('Botiquín guardado')} />
      <CargaForm isOpen={popup?.tipo === 'carga'} onClose={() => setPopup(null)} botiquin={b} hoy={b.hoy} onHecho={hecho('Material añadido al botiquín')} />
      <DevolucionForm isOpen={popup?.tipo === 'devolver'} onClose={() => setPopup(null)} botiquin={b} lote={popup?.lote} hoy={b.hoy}
        onHecho={hecho('Material devuelto al almacén')} />
      <DescarteForm isOpen={popup?.tipo === 'descartar'} onClose={() => setPopup(null)} botiquin={b} lote={popup?.lote} hoy={b.hoy}
        onHecho={hecho('Descarte apuntado')} />
      <RecuentoForm isOpen={popup?.tipo === 'recuento'} onClose={() => setPopup(null)} botiquin={b} lote={popup?.lote} hoy={b.hoy}
        onHecho={hecho('Cantidad corregida')} />
      <ConfirmDialog isOpen={retirando} onClose={() => setRetirando(false)} onConfirm={() => cambiarActivo(false)} loading={enviando}
        title="Retirar el botiquín" message={`«${b.nombre}» dejará de salir al asignar botiquines. Se conserva su historial.`}
        confirmText="Retirar" danger />
    </div>
  );
}
