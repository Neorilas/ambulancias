/**
 * components/postulantes/DetallePostulante.jsx
 * La ficha de un postulante, en un panel (MAPA_CODIGO.md §2.15): contacto
 * editable, estado, notas, el texto del correo, los CV para descargar y
 * «Anonimizar ahora».
 *
 * El cuerpo se pinta SIEMPRE como texto (`<pre>`, escapado por React): nunca
 * HTML del correo ni enlaces clicables. Los CV se descargan por el servicio
 * (con el token); aquí no hay «abrir». Si está anonimizado, todo en solo
 * lectura.
 */

import React, { useCallback, useEffect, useState } from 'react';
import Modal from '../common/Modal.jsx';
import ConfirmDialog from '../common/ConfirmDialog.jsx';
import { PageLoading } from '../common/LoadingSpinner.jsx';
import { postulantesService } from '../../services/postulantes.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import { POSTULANTE_ESTADOS, POSTULANTE_ESTADO_LABELS } from '../../utils/constants.js';
import { POSTULANTE_ESTADO_COLORS, textoAdjuntosDescartados } from '../../utils/postulantes.js';
import { fmtTamano } from '../../utils/facturas.js';
import { formatDateTime } from '../../utils/dateUtils.js';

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
        <div className="space-y-5 text-sm">
          {anonimo && (
            <p className="card p-3 text-neutral-600">
              Anonimizado el {formatDateTime(p.anonimizado_at)}: ya no quedan datos personales ni CV. Solo se conserva la fecha de recepción y el estado.
            </p>
          )}

          <section className="space-y-2" aria-label="Datos de contacto">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block">
                <span className="text-neutral-600">Nombre</span>
                <input className="input" maxLength={150} value={contacto.nombre} disabled={anonimo}
                  onChange={e => setContacto(c => ({ ...c, nombre: e.target.value }))} />
              </label>
              <label className="block">
                <span className="text-neutral-600">Email</span>
                <input className="input" type="email" maxLength={190} value={contacto.email} disabled={anonimo}
                  onChange={e => setContacto(c => ({ ...c, email: e.target.value }))} />
              </label>
              <label className="block">
                <span className="text-neutral-600">Teléfono</span>
                <input className="input" maxLength={30} value={contacto.telefono} disabled={anonimo}
                  onChange={e => setContacto(c => ({ ...c, telefono: e.target.value }))} />
              </label>
            </div>
            {!anonimo && (
              <button className="btn-secondary py-1.5" disabled={!contactoCambiado || guardando || !contacto.nombre.trim()}
                onClick={() => guardar({ nombre: contacto.nombre, email: contacto.email, telefono: contacto.telefono }, 'Contacto guardado')}>
                Guardar contacto
              </button>
            )}
            <p className="text-neutral-500">
              Recibido el {formatDateTime(p.recibido_at)}
              {p.remitente && p.remitente !== p.email ? ` · de ${p.remitente}` : ''}
            </p>
          </section>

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
            <section className="space-y-2" aria-label="Mensaje">
              <h3 className="font-medium text-neutral-900">{p.asunto || '(sin asunto)'}</h3>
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
                    <button className="btn-secondary py-1 text-sm" disabled={descargando === a.id} onClick={() => descargar(a)}>
                      {descargando === a.id ? 'Descargando…' : 'Descargar'}
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="text-neutral-500">{anonimo ? 'Borrados al anonimizar' : 'Sin adjuntos'}</p>}
            {avisoAdjuntos && <p className="text-warn-700">{avisoAdjuntos}</p>}
          </section>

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
