/**
 * pages/postulantes/Postulantes.jsx
 *
 * Los CV que llegan al buzón de RRHH (rrhh@), para verlos, cambiar su estado
 * y apuntar notas (MAPA_CODIGO.md §2.16). Solo `ver_postulantes`
 * (administrador; superadmin por código): el backend da 404 a los demás.
 *
 * El backend lee el buzón una vez al día (a las 7:00) y aquí se puede pedir
 * ya con «Revisar ahora». Filtros, página y la ficha abierta van en la URL
 * (`useEstadoEnUrl`, `usePanelEnUrl`): «atrás» cierra la ficha y no se pierde
 * nada. Distingue un fallo de carga («Reintentar») de «no hay nadie».
 */

import React, { useCallback, useEffect, useState } from 'react';
import { postulantesService } from '../../services/postulantes.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { PageLoading } from '../../components/common/LoadingSpinner.jsx';
import ListaCorrecciones from '../../components/postulantes/ListaCorrecciones.jsx';
import DetallePostulante from '../../components/postulantes/DetallePostulante.jsx';
import EtiquetasPostulante from '../../components/postulantes/EtiquetasPostulante.jsx';
import { useBuscadorEnUrl, useEstadoEnUrl, usePanelEnUrl, paginaDeUrl } from '../../hooks/useNavegacion.js';
import {
  POSTULANTE_ESTADOS, POSTULANTE_ESTADO_LABELS, POSTULANTE_PERFILES, POSTULANTE_PERFIL_LABELS,
  POSTULANTE_TIPOS_CARNET, POSTULANTE_FILTROS_CARNET, POSTULANTE_FILTRO_CARNET_LABELS,
} from '../../utils/constants.js';
import { POSTULANTE_ESTADO_COLORS, FILTRO_ANONIMIZADO, FILTRO_SIN_PERFIL, haceCuanto } from '../../utils/postulantes.js';
import { formatDate } from '../../utils/dateUtils.js';
import { reportarFalloDeCarga } from '../../utils/reporteErrores.js';

/** Estado del buzón y el botón para leerlo ya. */
function EstadoBuzon({ estado, revisando, onRevisar }) {
  if (!estado) return null;
  if (!estado.configurado) {
    return <div className="card p-3 text-sm text-neutral-600">El buzón de RRHH no está conectado.</div>;
  }
  const u = estado.ultima;
  return (
    <div className="card p-3 flex flex-col sm:flex-row sm:items-center gap-2 text-sm">
      <div className="flex-1 min-w-0">
        <span className="text-neutral-600">Buzón </span>
        <span className="font-mono text-neutral-900 break-all">{estado.buzon}</span>
        <span className="text-neutral-500">
          {!u ? ' · todavía no se ha revisado'
            : u.ok ? ` · última revisión ${haceCuanto(u.at)}${u.importados ? `, ${u.importados} ${u.importados === 1 ? 'nuevo' : 'nuevos'}` : ', nada nuevo'}`
            : null}
        </span>
        {u && !u.ok && <span className="text-bad-600"> · falló {haceCuanto(u.at)}: {u.error}</span>}
        {u?.ok && u.errores > 0 && (
          <span className="text-bad-600"> · {u.errores} no se {u.errores === 1 ? 'ha' : 'han'} podido guardar</span>
        )}
      </div>
      <button className="btn-secondary self-start sm:self-auto py-1.5 text-sm" onClick={onRevisar} disabled={revisando}>
        {revisando ? 'Revisando…' : 'Revisar ahora'}
      </button>
    </div>
  );
}

/**
 * El filtro de carnet es un solo desplegable con dos claves en la URL:
 * `carnet` (con / sin / no_consta) o `carnet_tipo` (B, C1…; implica «con»).
 * Elegir una vacía la otra, para que nunca pidan cosas contradictorias.
 */
const PREFIJO_TIPO = 'tipo:';
const valorCarnet = (url) => (url.carnet_tipo ? PREFIJO_TIPO + url.carnet_tipo : url.carnet);
const cambioCarnet = (valor) => (valor.startsWith(PREFIJO_TIPO)
  ? { carnet: '', carnet_tipo: valor.slice(PREFIJO_TIPO.length), pagina: '1' }
  : { carnet: valor, carnet_tipo: '', pagina: '1' });

export default function Postulantes() {
  const { notify } = useNotification();
  const [url, cambiar] = useEstadoEnUrl({ q: '', estado: '', perfil: '', carnet: '', carnet_tipo: '', pagina: '1', vista: '' });
  const pagina = paginaDeUrl(url.pagina);
  const [texto, setTexto] = useBuscadorEnUrl(url.q, (q) => cambiar({ q, pagina: '1' }));
  const [abierto, abrir, cerrar] = usePanelEnUrl('ver');
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState(false);
  const [version, setVersion] = useState(0);
  const [buzon, setBuzon] = useState(null);
  const [revisando, setRevisando] = useState(false);
  const [pendientes, setPendientes] = useState(0);
  const enCorrecciones = url.vista === 'correcciones';

  const cargar = useCallback(async () => {
    setFallo(false);
    try {
      setDatos(await postulantesService.listar({
        ...(url.q ? { q: url.q } : {}), ...(url.estado ? { estado: url.estado } : {}),
        ...(url.perfil ? { perfil: url.perfil } : {}),
        ...(url.carnet ? { carnet: url.carnet } : {}), ...(url.carnet_tipo ? { carnet_tipo: url.carnet_tipo } : {}),
        page: pagina,
      }));
    } catch (err) {
      setDatos(null);
      setFallo(true);
      reportarFalloDeCarga(err, 'Postulantes');
      notify.error('No se pudieron cargar los postulantes');
    }
  }, [url.q, url.estado, url.perfil, url.carnet, url.carnet_tipo, pagina, notify]);

  useEffect(() => { cargar(); }, [cargar, version]);

  // El estado del buzón es un extra: si falla, la pantalla funciona igual.
  useEffect(() => { postulantesService.buzon().then(setBuzon).catch(() => {}); }, []);

  // El contador de avisos pendientes es un extra, como el del buzón
  useEffect(() => {
    postulantesService.listarCorrecciones({ revisada: '0' }).then(d => setPendientes(d.pendientes)).catch(() => {});
  }, [version]);

  const revisar = async () => {
    setRevisando(true);
    try {
      const estado = await postulantesService.revisarBuzon();
      setBuzon(estado);
      if (estado.ultima?.ok) {
        const n = estado.ultima.importados;
        notify.success(n ? `${n} ${n === 1 ? 'postulante nuevo' : 'postulantes nuevos'} del buzón` : 'No hay postulantes nuevos en el buzón');
        if (n) setVersion(v => v + 1);
      } else {
        notify.error(estado.ultima?.error || 'No se pudo revisar el buzón');
      }
    } catch (err) {
      notify.error(err.message);
    } finally {
      setRevisando(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-neutral-900">Postulantes</h1>
        {datos && <span className="text-sm text-neutral-500">{datos.total} {datos.total === 1 ? 'postulante' : 'postulantes'}</span>}
      </div>

      <EstadoBuzon estado={buzon} revisando={revisando} onRevisar={revisar} />

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary py-1.5 text-sm"
          onClick={() => cambiar({ vista: enCorrecciones ? '' : 'correcciones' })}>
          {enCorrecciones ? 'Volver a los postulantes' : `Datos mal sacados (${pendientes} ${pendientes === 1 ? 'pendiente' : 'pendientes'})`}
        </button>
      </div>

      {enCorrecciones ? (
        <ListaCorrecciones onAbrir={abrir} onPendientes={setPendientes} />
      ) : (<>
      <div className="flex flex-col sm:flex-row gap-2">
        <input type="search" className="input flex-1" maxLength={100} placeholder="Buscar por nombre, email, teléfono o asunto…"
          aria-label="Buscar postulantes" value={texto} onChange={e => setTexto(e.target.value)} />
        <select className="input w-full sm:w-auto" aria-label="Filtrar por estado" value={url.estado}
          onChange={e => cambiar({ estado: e.target.value, pagina: '1' })}>
          <option value="">Todos</option>
          {POSTULANTE_ESTADOS.map(e => <option key={e} value={e}>{POSTULANTE_ESTADO_LABELS[e]}</option>)}
          <option value={FILTRO_ANONIMIZADO}>Anonimizados</option>
        </select>
        <select className="input w-full sm:w-auto" aria-label="Filtrar por perfil" value={url.perfil}
          onChange={e => cambiar({ perfil: e.target.value, pagina: '1' })}>
          <option value="">Todos los perfiles</option>
          {POSTULANTE_PERFILES.map(pf => <option key={pf} value={pf}>{POSTULANTE_PERFIL_LABELS[pf]}</option>)}
          <option value={FILTRO_SIN_PERFIL}>Sin clasificar</option>
        </select>
        <select className="input w-full sm:w-auto" aria-label="Filtrar por carnet" value={valorCarnet(url)}
          onChange={e => cambiar(cambioCarnet(e.target.value))}>
          <option value="">Todos los carnets</option>
          {POSTULANTE_FILTROS_CARNET.map(c => <option key={c} value={c}>{POSTULANTE_FILTRO_CARNET_LABELS[c]}</option>)}
          <optgroup label="Por tipo">
            {POSTULANTE_TIPOS_CARNET.map(t => <option key={t} value={PREFIJO_TIPO + t}>Carnet {t}</option>)}
          </optgroup>
        </select>
      </div>

      {fallo ? (
        <div className="card p-4 text-sm space-y-2">
          <p className="text-bad-600">No se pudieron cargar los postulantes.</p>
          <button className="btn-secondary" onClick={cargar}>Reintentar</button>
        </div>
      ) : !datos ? <PageLoading /> : datos.items.length === 0 ? (
        <div className="card p-6 text-center text-sm text-neutral-500">
          {url.q || url.estado || url.perfil || url.carnet || url.carnet_tipo ? 'Ningún postulante con ese filtro' : 'Todavía no hay postulantes'}
        </div>
      ) : (
        <>
          <ul className="space-y-2">
            {datos.items.map(p => (
              <li key={p.id}>
                <button type="button" className="card w-full text-left p-3 hover:bg-neutral-50 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-4"
                  onClick={() => abrir(p.id)}>
                  <span className="flex-1 min-w-0">
                    <span className="font-medium text-neutral-900">{p.nombre}</span>
                    {p.num_adjuntos > 0 && <span className="ml-2 text-xs font-mono text-neutral-500" title="Tiene CV adjunto">CV</span>}
                    {!p.anonimizado_at && (
                      <span className="ml-2 align-middle"><EtiquetasPostulante postulante={p} sinClasificar={false} /></span>
                    )}
                    <span className="block text-sm text-neutral-500 truncate">
                      {[p.email, p.telefono, p.asunto].filter(Boolean).join(' · ') || '—'}
                    </span>
                  </span>
                  <span className="text-sm text-neutral-500">{formatDate(p.recibido_at)}</span>
                  {p.anonimizado_at
                    ? <span className="badge-gray">Anonimizado</span>
                    : <span className={POSTULANTE_ESTADO_COLORS[p.estado] || 'badge-gray'}>{POSTULANTE_ESTADO_LABELS[p.estado] || p.estado}</span>}
                </button>
              </li>
            ))}
          </ul>
          {datos.pages > 1 && (
            <div className="flex items-center justify-center gap-3 text-sm">
              <button className="btn-secondary py-1.5" disabled={pagina <= 1} onClick={() => cambiar({ pagina: String(pagina - 1) })}>Anterior</button>
              <span className="text-neutral-600">Página {datos.page} de {datos.pages}</span>
              <button className="btn-secondary py-1.5" disabled={pagina >= datos.pages} onClick={() => cambiar({ pagina: String(pagina + 1) })}>Siguiente</button>
            </div>
          )}
        </>
      )}

      </>)}

      {abierto && (
        <DetallePostulante id={abierto} onCerrar={cerrar} onCambio={() => setVersion(v => v + 1)} />
      )}
    </div>
  );
}
