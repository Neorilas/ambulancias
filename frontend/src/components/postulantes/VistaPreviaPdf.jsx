/**
 * components/postulantes/VistaPreviaPdf.jsx
 * Vista previa de un CV en PDF dentro de la ficha (MAPA_CODIGO.md §2.15).
 *
 * Con pdf.js pintando en <canvas>, NO con <iframe> ni <object>: la CSP no
 * tiene `frame-src` y tiene `object-src 'none'`, y Chrome de Android no pinta
 * PDF en un iframe. pdf.js se importa aquí dentro (import dinámico), así que ni
 * él ni su worker se bajan hasta que alguien pulsa «Ver CV»; el worker sale de
 * `'self'` (import `?url` de Vite). Se usa la build `legacy` por los Android
 * viejos y `isEvalSupported: false` porque la CSP no admite eval. Si algo falla
 * (PDF roto, decodificador de imagen sin wasm), se avisa aquí y la ficha sigue.
 */

import React, { useEffect, useRef, useState } from 'react';
import { postulantesService } from '../../services/postulantes.service.js';

const ANCHO_POR_DEFECTO = 560;

export default function VistaPreviaPdf({ postulante, adjunto, onCerrar }) {
  const contenedor = useRef(null);
  const lienzo = useRef(null);
  const documento = useRef(null);
  const tarea = useRef(null);
  const [estado, setEstado] = useState('cargando');   // cargando | listo | error
  const [pagina, setPagina] = useState(1);
  const [total, setTotal] = useState(0);
  const [intento, setIntento] = useState(0);

  // Carga el PDF una vez por adjunto
  useEffect(() => {
    let vivo = true;
    setEstado('cargando');
    setPagina(1);
    (async () => {
      try {
        const bytes = await postulantesService.vistaCv(postulante, adjunto);
        const [pdfjs, worker] = await Promise.all([
          import('pdfjs-dist/legacy/build/pdf.mjs'),
          import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
        ]);
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
        if (!vivo) { doc.destroy?.(); return; }
        documento.current = doc;
        setTotal(doc.numPages);
        setEstado('listo');
      } catch {
        if (vivo) setEstado('error');
      }
    })();
    return () => {
      vivo = false;
      tarea.current?.cancel?.();
      documento.current?.destroy?.();
      documento.current = null;
    };
  }, [postulante.id, adjunto.id, intento]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Pinta la página pedida, ajustada al ancho del contenedor
  useEffect(() => {
    if (estado !== 'listo' || !documento.current) return undefined;
    let vivo = true;
    (async () => {
      try {
        const pag = await documento.current.getPage(pagina);
        if (!vivo) return;
        const ancho = contenedor.current?.clientWidth || ANCHO_POR_DEFECTO;
        const base = pag.getViewport({ scale: 1 });
        const escala = ancho / base.width;
        const viewport = pag.getViewport({ scale: escala * Math.min(window.devicePixelRatio || 1, 2) });
        const canvas = lienzo.current;
        if (!canvas) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(ancho)}px`;
        tarea.current?.cancel?.();
        tarea.current = pag.render({ canvas, viewport });
        await tarea.current.promise;
      } catch (err) {
        // Cancelar el pintado anterior al cambiar de página no es un fallo
        if (vivo && err?.name !== 'RenderingCancelledException') setEstado('error');
      }
    })();
    return () => { vivo = false; };
  }, [estado, pagina]);

  return (
    <aside className="space-y-2" aria-label="Vista previa del CV">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 min-w-0 font-medium text-neutral-900 break-all">{adjunto.nombre_fichero}</h3>
        <button className="btn-secondary py-1 text-sm" onClick={onCerrar}>Cerrar vista previa</button>
      </div>
      <div ref={contenedor} className="card p-2 overflow-auto max-h-[70vh] bg-neutral-100">
        {estado === 'cargando' && <p className="p-4 text-neutral-500">Cargando el CV…</p>}
        {estado === 'error' && (
          <div className="p-4 space-y-2">
            <p className="text-bad-600">No se pudo mostrar el CV. Puedes descargarlo.</p>
            <button className="btn-secondary py-1 text-sm" onClick={() => setIntento(n => n + 1)}>Reintentar</button>
          </div>
        )}
        {estado === 'listo' && <canvas ref={lienzo} aria-label={`Página ${pagina} de ${total}`} className="max-w-full bg-white" />}
      </div>
      {estado === 'listo' && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <button className="btn-secondary py-1.5" disabled={pagina <= 1} onClick={() => setPagina(p => p - 1)}>Anterior</button>
          <span className="text-neutral-600">Página {pagina} de {total}</span>
          <button className="btn-secondary py-1.5" disabled={pagina >= total} onClick={() => setPagina(p => p + 1)}>Siguiente</button>
        </div>
      )}
    </aside>
  );
}
