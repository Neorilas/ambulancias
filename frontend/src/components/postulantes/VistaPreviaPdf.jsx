/**
 * components/postulantes/VistaPreviaPdf.jsx
 * Vista previa de un CV en PDF dentro de la ficha (MAPA_CODIGO.md §2.16).
 *
 * Con pdf.js pintando en <canvas>, NO con <iframe> ni <object>: la CSP no
 * tiene `frame-src` y tiene `object-src 'none'`, y Chrome de Android no pinta
 * PDF en un iframe. pdf.js se importa aquí dentro (import dinámico), así que ni
 * él ni su worker se bajan hasta que alguien pulsa «Ver CV»; el worker sale de
 * `'self'` (import `?url` de Vite). Se usa la build `legacy` por los Android
 * viejos y `isEvalSupported: false` porque la CSP no admite eval. Si algo falla
 * (PDF roto, decodificador de imagen sin wasm), se avisa aquí y la ficha sigue.
 *
 * Se abre en la página 1, al ancho de la ficha (100 %), con «−» / «+» para
 * ampliar (hasta 300 %: la letra de muchos CV es pequeña), una X de cierre y
 * «Descargar» a la vista. Ampliado, el recuadro se desplaza en los dos ejes.
 */

import React, { useEffect, useRef, useState } from 'react';
import { postulantesService } from '../../services/postulantes.service.js';

const ANCHO_POR_DEFECTO = 560;
/** Pasos del zoom, sobre el ancho de la ficha (1 = 100 %). */
export const ZOOMS = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
/** Tope de píxeles del canvas (iOS/Safari deja en blanco uno de más de ~16,7 M). */
const MAX_PIXELES = 16_000_000;

export default function VistaPreviaPdf({ postulante, adjunto, onCerrar, onDescargar, descargando = false }) {
  const contenedor = useRef(null);
  const lienzo = useRef(null);
  const documento = useRef(null);
  const tarea = useRef(null);
  const [estado, setEstado] = useState('cargando');   // cargando | listo | error
  const [pagina, setPagina] = useState(1);
  const [total, setTotal] = useState(0);
  const [intento, setIntento] = useState(0);
  const [zoom, setZoom] = useState(1);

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
        // El ancho útil del recuadro (sin su relleno) por el zoom elegido
        const ancho = Math.max(200, (contenedor.current?.clientWidth || ANCHO_POR_DEFECTO) - 16) * zoom;
        const base = pag.getViewport({ scale: 1 });
        const escala = ancho / base.width;
        // Nitidez por la densidad de pantalla, pero sin pasar de MAX_PIXELES:
        // a 300 % en una tablet el canvas saldría en blanco en Safari (≈16,7 M)
        let densidad = Math.min(window.devicePixelRatio || 1, 2);
        const pixeles = (base.width * escala * densidad) * (base.height * escala * densidad);
        if (pixeles > MAX_PIXELES) densidad *= Math.sqrt(MAX_PIXELES / pixeles);
        const viewport = pag.getViewport({ scale: escala * densidad });
        const canvas = lienzo.current;
        if (!canvas) return;
        // Cancelar el pintado anterior ANTES de cambiar el tamaño del canvas
        tarea.current?.cancel?.();
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(ancho)}px`;
        tarea.current = pag.render({ canvas, viewport });
        await tarea.current.promise;
      } catch (err) {
        // Cancelar el pintado anterior al cambiar de página no es un fallo
        if (vivo && err?.name !== 'RenderingCancelledException') setEstado('error');
      }
    })();
    return () => { vivo = false; };
  }, [estado, pagina, zoom]);

  const iZoom = ZOOMS.indexOf(zoom);

  return (
    <aside className="space-y-2" aria-label="Vista previa del CV">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 min-w-0 font-medium text-neutral-900 break-all">{adjunto.nombre_fichero}</h3>
        {estado === 'listo' && (
          <div className="flex items-center gap-1" role="group" aria-label="Tamaño">
            <button type="button" className="btn-secondary py-1 px-3 text-base leading-none" aria-label="Reducir"
              disabled={iZoom <= 0} onClick={() => setZoom(ZOOMS[iZoom - 1])}>−</button>
            <span className="w-14 text-center font-mono text-neutral-700" aria-live="polite">{Math.round(zoom * 100)} %</span>
            <button type="button" className="btn-secondary py-1 px-3 text-base leading-none" aria-label="Ampliar"
              disabled={iZoom >= ZOOMS.length - 1} onClick={() => setZoom(ZOOMS[iZoom + 1])}>+</button>
          </div>
        )}
        {onDescargar && (
          <button type="button" className="btn-primary py-1 text-sm" disabled={descargando} onClick={onDescargar}>
            {descargando ? 'Descargando…' : 'Descargar'}
          </button>
        )}
        <button type="button" onClick={onCerrar} aria-label="Cerrar vista previa" title="Cerrar vista previa"
          className="w-9 h-9 flex items-center justify-center rounded-lg border border-neutral-300 bg-superficie text-xl leading-none text-neutral-700 hover:bg-neutral-100">
          ×
        </button>
      </div>
      <div ref={contenedor} className="card p-2 overflow-auto max-h-[80vh] bg-neutral-100">
        {estado === 'cargando' && <p className="p-4 text-neutral-500">Cargando el CV…</p>}
        {estado === 'error' && (
          <div className="p-4 space-y-2">
            <p className="text-bad-600">No se pudo mostrar el CV. Puedes descargarlo.</p>
            <button className="btn-secondary py-1 text-sm" onClick={() => setIntento(n => n + 1)}>Reintentar</button>
          </div>
        )}
        {estado === 'listo' && <canvas ref={lienzo} aria-label={`Página ${pagina} de ${total}`} className={zoom <= 1 ? 'max-w-full bg-white mx-auto' : 'bg-white'} />}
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
