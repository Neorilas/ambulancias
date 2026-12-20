/**
 * components/postulantes/DetallePostulante.jsx
 * La ficha de un postulante, en un panel (MAPA_CODIGO.md §2.16): contacto
 * editable, estado, notas, el texto del correo, los CV para descargar y
 * «Anonimizar ahora».
 *
 * La vista previa del CV (solo PDF) se abre ARRIBA de la ficha y a todo su
 * ancho (VistaPreviaPdf, pdf.js en canvas, con zoom): al lado se leía mal.
 * «No es correcto» apunta un dato mal sacado (FormularioCorreccion), también
 * el perfil y el carnet (v72). El texto del correo se titula «Carta de
 * presentación»: es lo que el candidato escribe al mandar el CV.
 *
 * El cuerpo se pinta SIEMPRE como texto (`<pre>`, escapado por React): nunca
 * HTML del correo ni enlaces clicables. Los CV se descargan por el servicio
 * (con el token); aquí no hay «abrir». Si está anonimizado, todo en solo
 * lectura.
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Modal from '../common/Modal.jsx';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import VistaPreviaPdf from './VistaPreviaPdf.jsx';
import FormularioCorreccion from './FormularioCorreccion.jsx';
import EtiquetasPostulante from './EtiquetasPostulante.jsx';
import { postulantesService } from '../../services/postulantes.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { POSTULANTE_ESTADOS, POSTULANTE_ESTADO_LABELS, POSTULANTE_PERFIL_LABELS } from '../../utils/constants.js';
import { POSTULANTE_ESTADO_COLORS, CAMPO_CORRECCION_LABELS, ORIGEN_DATO_LABELS, textoAdjuntosDescartados, carnetComoTexto } from '../../utils/postulantes.js';
import { fmtTamano } from '../../utils/facturas.js';
import { formatDateTime } from '../../utils/dateUtils.js';

const CAMPOS_CONTACTO = [
  ['nombre', 'Nombre', { maxLength: 150, type: 'text' }],
  ['email', 'Email', { maxLength: 190, type: 'email' }],
  ['telefono', 'Teléfono', { maxLength: 30, type: 'text' }],
];

const TIPO_ADJUNTO = { pdf: 'PDF', doc: 'DOC', docx: 'DOCX' };

export default function DetallePostulante({ id, onCerrar, onCambio }) {
  const { notify } = useNotification();
  const [p, setP] = useState(null);
  const [fallo, setFallo] = useState('');
  const [contacto, setContacto] = useState({ nombre: '', email: '', telefono: '' });
  const [notas, setNotas] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [descargando, setDescargando] = useState(null);
  const [vista, setVista] = useState(null);             // adjunto PDF que se está viendo
  const [corrigiendo, setCorrigiendo] = useState(null); // campo del formulario «No es correcto»
  const arriba = useRef(null);

  // Al abrir la vista previa, se sube a ella: va arriba de la ficha
  useEffect(() => { if (vista) arriba.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); }, [vista]);

  const aplicar = useCallback((ficha) => {
    setP(ficha);
    setContacto({ nombre: ficha.nombre || '', email: ficha.email || '', telefono: ficha.telefono || '' });
    setNotas(ficha.notas || '');
  }, []);

  const cargar = useCallback(() => {
    setFallo('');
    return postulantesService.obtener(id).then(aplicar).catch(err => setFallo(err.response?.status === 404 ? 'No existe este postulante' : 'No se pudo cargar el postulante'));
  }, [id, aplicar]);

  useEffect(() => { cargar(); }, [cargar]);

  const guardar = async (datos, mensaje) => {
    setGuardando(true);
    try {
      aplicar(await postulantesService.actualizar(id, datos));
      notify.success(mensaje);
      onCambio?.();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setGuardando(false);
    }
  };

  const descargar = async (a) => {
    setDescargando(a.id);
    try {
      await postulantesService.descargarCv(p, a);
    } catch (err) {
      notify.error(err.message);
    } finally {
      setDescargando(null);
    }
  };

  const corregir = async (datos) => {
    setGuardando(true);
    try {
      aplicar(await postulantesService.corregir(id, datos));
      setCorrigiendo(null);
      notify.success('Gracias, queda apuntado para revisar la extracción');
      onCambio?.();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setGuardando(false);
    }
  };

  const reextraer = async () => {
    setGuardando(true);
    try {
      aplicar(await postulantesService.reextraer(id));
      notify.success('Datos vueltos a sacar del CV');
      onCambio?.();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setGuardando(false);
    }
  };

  const anonimizar = async () => {
    setGuardando(true);
    try {
      aplicar(await postulantesService.anonimizar(id));
      notify.success('Postulante anonimizado');
      onCambio?.();
    } catch (err) {
      notify.error(err.message);
    } finally {
      setGuardando(false);
      setConfirmando(false);
    }
  };

  const anonimo = Boolean(p?.anonimizado_at);
  const contactoCambiado = p && (contacto.nombre !== (p.nombre || '') || contacto.email !== (p.email || '') || contacto.telefono !== (p.telefono || ''));
  const avisoAdjuntos = p ? textoAdjuntosDescartados(p.adjuntos_descartados) : '';

  return (
    <Modal isOpen onClose={onCerrar} size="xl" title={p ? p.nombre : 'Postulante'}>
      {fallo ? (
        <div className="space-y-3">
          <p className="text-sm text-bad-600">{fallo}</p>
          <button className="btn-secondary" onClick={cargar}>Reintentar</button>
        </div>
      ) : !p ? <PageLoading /> : (
        <div className="space-y-5 text-sm" ref={arriba}>
         {vista && (
           <VistaPreviaPdf key={vista.id} postulante={p} adjunto={vista} onCerrar={() => setVista(null)}
             onDescargar={() => descargar(vista)} descargando={descargando === vista.id} />
         )}
         <div className="space-y-5 min-w-0">
          {anonimo && (
            <p className="card p-3 text-neutral-600">
              Anonimizado el {formatDateTime(p.anonimizado_at)}: ya no quedan datos personales ni CV. Solo se conserva la fecha de recepción y el estado.
            </p>
          )}

          <section className="space-y-2" aria-label="Datos de contacto">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {CAMPOS_CONTACTO.map(([campo, etiqueta, extra]) => (
                <div key={campo}>
                  <label className="block">
                    <span className="text-neutral-600">{etiqueta}</span>
                    <input className="input" maxLength={extra.maxLength} type={extra.type} value={contacto[campo]} disabled={anonimo}
                      onChange={e => setContacto(c => ({ ...c, [campo]: e.target.value }))} />
                  </label>
                  {!anonimo && p[`${campo}_origen`] && (
                    <p className="text-xs text-neutral-500">{ORIGEN_DATO_LABELS[p[`${campo}_origen`]]}</p>
                  )}
                  {!anonimo && (
                    <button type="button" className="text-xs text-bad-600 underline" onClick={() => setCorrigiendo(campo)}>No es correcto</button>
                  )}
                </div>
              ))}
            </div>
            {!anonimo && (
              <button className="btn-secondary py-1.5" disabled={!contactoCambiado || guardando || !contacto.nombre.trim()}
                onClick={() => guardar({ nombre: contacto.nombre, email: contacto.email, telefono: contacto.telefono }, 'Contacto guardado')}>
                Guardar contacto
              </button>
            )}
            {!anonimo && (
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <button type="button" className="text-xs text-neutral-600 underline" onClick={() => setCorrigiendo('otro')}>Otro error en los datos</button>
                {p.adjuntos?.length > 0 && (
                  <button type="button" className="text-xs text-neutral-600 underline" disabled={guardando} onClick={reextraer}>
                    Volver a sacar los datos
                  </button>
                )}
              </div>
            )}
            {corrigiendo && (
              <FormularioCorreccion campo={corrigiendo} guardando={guardando}
                valorActual={corrigiendo === 'perfil' ? (POSTULANTE_PERFIL_LABELS[p.perfil] || 'Sin clasificar')
                  : corrigiendo === 'carnet' ? carnetComoTexto(p) : p[corrigiendo]}
                onGuardar={corregir} onCancelar={() => setCorrigiendo(null)} />
            )}
            <p className="text-neutral-500">
              Recibido el {formatDateTime(p.recibido_at)}
              {p.remitente && p.remitente !== p.email ? ` · de ${p.remitente}` : ''}
            </p>
          </section>

          {!anonimo && (
            <section className="space-y-1" aria-label="Perfil y carnet de conducir">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div>
                  <span className="text-neutral-600">Perfil </span>
                  <EtiquetasPostulante postulante={{ perfil: p.perfil }} />
                  {p.perfil_origen && <span className="text-xs text-neutral-500"> · {ORIGEN_DATO_LABELS[p.perfil_origen]}</span>}
                  {' '}<button type="button" className="text-xs text-bad-600 underline" onClick={() => setCorrigiendo('perfil')}>No es correcto</button>
                </div>
                <div>
                  <span className="text-neutral-600">Carnet de conducir </span>
                  {p.carnet === null || p.carnet === undefined
                    ? <span className="text-neutral-500">no consta</span>
                    : <EtiquetasPostulante postulante={{ carnet: p.carnet, carnet_tipos: p.carnet_tipos }} sinClasificar={false} />}
                  {p.carnet_origen && <span className="text-xs text-neutral-500"> · {ORIGEN_DATO_LABELS[p.carnet_origen]}</span>}
                  {' '}<button type="button" className="text-xs text-bad-600 underline" onClick={() => setCorrigiendo('carnet')}>No es correcto</button>
                </div>
              </div>
            </section>
          )}

          <section className="flex flex-wrap items-center gap-3" aria-label="Estado del postulante">
            <label className="flex items-center gap-2">
              <span className="text-neutral-600">Estado</span>
              <select className="input py-1.5 w-auto" value={p.estado} disabled={anonimo || guardando}
                onChange={e => guardar({ estado: e.target.value }, 'Estado cambiado')}>
                {POSTULANTE_ESTADOS.map(e => <option key={e} value={e}>{POSTULANTE_ESTADO_LABELS[e]}</option>)}
              </select>
            </label>
            <span className={POSTULANTE_ESTADO_COLORS[p.estado] || 'badge-gray'}>{POSTULANTE_ESTADO_LABELS[p.estado] || p.estado}</span>
          </section>

          {!anonimo && (
            <section className="space-y-2" aria-label="Carta de presentación">
              <h3 className="font-medium text-neutral-900">Carta de presentación</h3>
              <p className="text-neutral-500">Asunto: <span className="text-neutral-700">{p.asunto || '(sin asunto)'}</span></p>
              {p.aviso === 'correo_demasiado_grande' && (
                <p className="text-warn-700">Correo demasiado grande: ábrelo en el buzón.</p>
              )}
              {p.cuerpo
                ? <pre className="whitespace-pre-wrap break-words card p-3 max-h-72 overflow-auto font-sans">{p.cuerpo}</pre>
                : <p className="text-neutral-500">Sin texto</p>}
            </section>
          )}

          <section className="space-y-2" aria-label="CV adjuntos">
            <h3 className="font-medium text-neutral-900">CV adjuntos</h3>
            {p.adjuntos?.length ? (
              <ul className="space-y-1">
                {p.adjuntos.map(a => (
                  <li key={a.id} className="flex items-center gap-3">
                    <span className="flex-1 min-w-0 break-all">
                      {a.nombre_fichero} <span className="text-neutral-500">· {TIPO_ADJUNTO[a.tipo] || a.tipo} · {fmtTamano(a.tamano)}</span>
                    </span>
                    {a.tipo === 'pdf'
                      ? <button className="btn-secondary py-1 text-sm" onClick={() => setVista(vista?.id === a.id ? null : a)}>
                          {vista?.id === a.id ? 'Ocultar CV' : 'Ver CV'}
                        </button>
                      : <span className="text-neutral-500 text-xs">Sin vista previa: descárgalo</span>}
                    <button className="btn-secondary py-1 text-sm" disabled={descargando === a.id} onClick={() => descargar(a)}>
                      {descargando === a.id ? 'Descargando…' : 'Descargar'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-neutral-500">{anonimo ? 'Borrados al anonimizar' : 'Sin adjuntos'}</p>}
            {avisoAdjuntos && <p className="text-warn-700">{avisoAdjuntos}</p>}
          </section>

          {p.correcciones?.length > 0 && (
            <section className="space-y-2" aria-label="Datos mal sacados">
              <h3 className="font-medium text-neutral-900">Datos mal sacados</h3>
              <ul className="space-y-1">
                {p.correcciones.map(c => (
                  <li key={c.id} className="card p-2">
                    <span className="text-neutral-600">{CAMPO_CORRECCION_LABELS[c.campo] || c.campo}</span>
                    {c.campo !== 'otro' && <> · sacó <span className="font-mono break-all">{c.valor_extraido || '(vacío)'}</span>{c.valor_correcto && <>, debía ser <span className="font-mono break-all">{c.valor_correcto}</span></>}</>}
                    <span className="text-neutral-500"> · {formatDateTime(c.created_at)} · {c.revisada ? 'revisado' : 'pendiente de revisar'}</span>
                    <p className="whitespace-pre-wrap break-words">{c.motivo}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="space-y-2" aria-label="Notas del postulante">
            <label className="block">
              <span className="text-neutral-600">Notas</span>
              <textarea className="input min-h-[5rem]" maxLength={5000} value={notas} disabled={anonimo}
                onChange={e => setNotas(e.target.value)} />
            </label>
            {!anonimo && (
              <button className="btn-secondary py-1.5" disabled={notas === (p.notas || '') || guardando}
                onClick={() => guardar({ notas }, 'Notas guardadas')}>
                Guardar notas
              </button>
            )}
          </section>

          {!anonimo && (
            <div className="pt-3 border-t border-neutral-200">
              <button className="btn-danger py-1.5" disabled={guardando} onClick={() => setConfirmando(true)}>Anonimizar ahora</button>
              <p className="text-neutral-500 mt-1">Borra sus datos y sus CV de la app. A los 9 meses se hace solo.</p>
            </div>
          )}
         </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={confirmando}
        onClose={() => setConfirmando(false)}
        onConfirm={anonimizar}
        loading={guardando}
        danger
        title="Anonimizar postulante"
        message="Se borrarán su nombre, contacto, mensaje, notas y CV. No se puede deshacer."
        confirmText="Anonimizar"
      />
    </Modal>
  );
}
