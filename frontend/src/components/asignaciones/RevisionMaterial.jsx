import React, { useCallback, useEffect, useState } from 'react';
import { asignacionesService } from '../../services/asignaciones.service.js';
import { faltanDe, errorNotaRevision } from '../../utils/revisionMaterial.js';
import { formatDateTime } from '../../utils/dateUtils.js';

/**
 * Revisión de material de la ambulancia (v50, MAPA_CODIGO.md §6.1).
 * Se usa al iniciar (paso «Revisión de material» de InicioAsignacion) y al
 * finalizar (FinalizacionAsignacion).
 *
 * Una casilla por equipo, y toda la fila es el `<label>` (objetivo táctil de
 * 44 px mínimo). A propósito NO hay «Marcar todos»: invitaría a marcar sin
 * mirar. Si queda alguno sin marcar la nota es obligatoria; con todo marcado
 * es «Observaciones (opcional)».
 *
 * Controlado: el estado (`valor`: `{ marcados, nota }`) vive en el asistente
 * para que no se pierda al ir y volver entre pasos. La lista de equipos se
 * carga aquí con estado cargando | ok | error (y «Reintentar»): una lista
 * vacía por un fallo de red no se pinta como «no hay nada que revisar».
 *
 * Props:
 *   valor         { marcados: { [producto_id]: boolean }, nota: string }
 *   onChange      (nuevoValor) => void
 *   onProductos   (productos) => void   lista cargada, para validar y enviar
 *   mostrarError  si hay que enseñar ya el error de la nota (tras intentar seguir)
 */
export default function RevisionMaterial({ valor, onChange, onProductos, mostrarError = false }) {
  const [estado, setEstado] = useState('cargando');
  const [productos, setProductos] = useState([]);

  const cargar = useCallback(() => {
    setEstado('cargando');
    asignacionesService.productosRevision()
      .then(lista => {
        setProductos(lista);
        setEstado('ok');
        onProductos?.(lista);
      })
      .catch(() => setEstado('error'));
    // onProductos es un setter del padre: no debe relanzar la carga
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  if (estado === 'cargando') return <p className="text-sm text-neutral-500">Cargando la lista de material…</p>;
  if (estado === 'error') {
    return (
      <div className="card bg-warn-50 border-warn-200 border-2 space-y-2" role="alert">
        <p className="text-sm text-warn-700">No se ha podido cargar la lista de material.</p>
        <button type="button" className="btn-primary min-h-[44px]" onClick={cargar}>Reintentar</button>
      </div>
    );
  }

  const marcados = valor.marcados || {};
  const sinMarcar = faltanDe(valor, productos);
  const nMarcados = productos.length - sinMarcar.length;
  const alternar = (id) => onChange({ ...valor, marcados: { ...marcados, [id]: !marcados[id] } });
  const errorNota = mostrarError ? errorNotaRevision(valor, productos) : null;

  return (
    <div className="space-y-4">
      <ul className="border border-neutral-200 rounded-lg divide-y divide-neutral-100 bg-white" aria-label="Material de la ambulancia">
        {productos.map(p => (
          <li key={p.id}>
            <label className="flex items-center gap-3 px-3 min-h-[48px] cursor-pointer">
              <input
                type="checkbox" className="w-5 h-5 shrink-0"
                checked={!!marcados[p.id]} onChange={() => alternar(p.id)}
              />
              <span className="text-neutral-900">{p.nombre}</span>
            </label>
          </li>
        ))}
      </ul>

      <p className="data text-sm text-neutral-600" data-testid="contador-material">
        {nMarcados} de {productos.length} marcados
      </p>

      {sinMarcar.length > 0 && (
        <p className="text-sm text-warn-700 bg-warn-50 border border-warn-200 rounded-lg px-3 py-2" data-testid="aviso-faltan">
          No has marcado: {sinMarcar.map(p => p.nombre).join(', ')}.
        </p>
      )}

      <div>
        <label htmlFor="revision-nota" className="label">
          {sinMarcar.length > 0
            ? <>¿Qué ha pasado con el material que falta? <span className="text-bad-500">*</span></>
            : 'Observaciones (opcional)'}
        </label>
        <textarea
          id="revision-nota" className="input resize-none" rows={3} maxLength={2000}
          value={valor.nota || ''} onChange={e => onChange({ ...valor, nota: e.target.value })}
        />
        {errorNota && <p className="text-sm text-bad-600 mt-1" role="alert">{errorNota}</p>}
      </div>
    </div>
  );
}

/**
 * Lo ya guardado (solo lectura), para la ficha de la asignación y para el
 * asistente cuando la revisión ya está en el servidor.
 * `revision`: `{ faltan, nota, created_at, user, repuesto_at, repuesto_por, descartado, items: [{ nombre, presente }] }` o null.
 * Con faltas dice si ya se repuso (v51), se descartó (v59) o sigue pendiente; la revisión en sí no cambia.
 */
export function ResumenRevisionMaterial({ revision, titulo }) {
  if (!revision) return null;
  const faltan = (revision.items || []).filter(i => !i.presente);
  const quien = revision.user ? `${revision.user.nombre} ${revision.user.apellidos || ''}`.trim() : null;
  const repuestoPor = revision.repuesto_por
    ? `${revision.repuesto_por.nombre} ${revision.repuesto_por.apellidos || ''}`.trim() : null;
  return (
    <div className="space-y-1" data-testid="resumen-revision">
      {titulo && <p className="text-xs font-semibold uppercase text-neutral-500">{titulo}</p>}
      {faltan.length === 0 ? (
        <p className="text-sm text-ok-700 font-medium">Todo presente</p>
      ) : (
        <div className="text-sm text-warn-700 bg-warn-50 border border-warn-200 rounded-lg px-3 py-2">
          <p className="font-medium">Faltaba: {faltan.map(i => i.nombre).join(', ')}</p>
        </div>
      )}
      {faltan.length > 0 && (revision.repuesto_at ? (
        <p className={`text-sm font-medium ${revision.descartado ? 'text-neutral-600' : 'text-ok-700'}`}>
          {revision.descartado ? 'Descartado' : 'Repuesto'}{repuestoPor ? ` por ${repuestoPor}` : ''} el {formatDateTime(revision.repuesto_at)}
        </p>
      ) : (
        <p className="text-sm text-warn-700 font-medium">Pendiente de reponer</p>
      ))}
      {revision.nota && <p className="text-sm text-neutral-700 italic">«{revision.nota}»</p>}
      <p className="text-xs text-neutral-500">
        {quien ? `${quien} · ` : ''}{formatDateTime(revision.created_at)}
      </p>
    </div>
  );
}
