import React, { useState, useEffect, useCallback, useRef } from 'react';
import { compressImage, blobToFile } from '../../utils/imageCompress.js';
import { IMAGEN_TIPOS_FIN } from '../../utils/constants.js';
import { useCameraStream } from './useCameraStream.js';
import PhotoSilhouette from './PhotoSilhouette.jsx';
import PasosDesbloqueoCamara from '../common/PasosDesbloqueoCamara.jsx';
import { navegadorActual } from '../../utils/permisos.js';
import { analizarFoto } from './analizarFoto.js';
import { precargarDetector } from './detectorVehiculo.js';
import { TIPOS_CON_ENCUADRE } from '../../utils/encuadreVehiculo.js';

/**
 * CameraCapture
 *
 * Orquesta el flujo de captura de fotos por pasos.
 * La lógica de stream, orientación y captura está en useCameraStream.
 * El encuadre visual está en PhotoSilhouette.
 *
 * Props:
 *   tipos                  → lista de tipos a capturar (default IMAGEN_TIPOS_FIN)
 *   onComplete(entries[])  → { tipo, label, preview, file } por cada foto
 *   onCancel()
 *   initialIndex           → índice por el que empezar (default 0)
 *
 * Revisión de la foto (analizarFoto): al hacerla se mira si está borrosa,
 * movida, oscura o —en las exteriores— si la ambulancia sale cortada o lejos.
 * NUNCA bloquea: con avisos, el técnico elige entre repetir o «Usar
 * igualmente», y los botones están activos también mientras se revisa. Un
 * análisis que se equivoca no puede dejar un servicio sin cerrar.
 */

/**
 * Icono interior del botón de captura.
 * Cambia entre retrato y apaisado según la orientación actual del dispositivo,
 * pero el botón en sí siempre permanece en la misma posición.
 */
function OrientationIcon({ isLandscape }) {
  return isLandscape ? (
    /* Móvil apaisado */
    <svg width="42" height="30" viewBox="0 0 42 30" fill="none" className="text-primary-600">
      <rect x="1.5" y="4.5" width="39" height="21" rx="4" stroke="currentColor" strokeWidth="2.5"/>
      <circle cx="21" cy="15" r="5.5" stroke="currentColor" strokeWidth="2"/>
      <circle cx="21" cy="15" r="2.5" fill="currentColor"/>
      <rect x="35.5" y="11" width="3" height="5" rx="1.5" fill="currentColor"/>
    </svg>
  ) : (
    /* Móvil en vertical */
    <svg width="28" height="42" viewBox="0 0 28 42" fill="none" className="text-primary-600">
      <rect x="4.5" y="1.5" width="19" height="39" rx="4" stroke="currentColor" strokeWidth="2.5"/>
      <circle cx="14" cy="21" r="5.5" stroke="currentColor" strokeWidth="2"/>
      <circle cx="14" cy="21" r="2.5" fill="currentColor"/>
      <rect x="11" y="35.5" width="6" height="3" rx="1.5" fill="currentColor"/>
    </svg>
  );
}

/**
 * Resultado de la revisión bajo la foto. Mientras se revisa, una línea
 * discreta; con avisos, el recuadro con qué pasa y cómo arreglarlo. Nunca
 * sustituye a los botones: solo informa.
 */
function RevisionFoto({ avisos }) {
  if (avisos === null) {
    return <p className="text-white/60 text-xs text-center" role="status">Revisando la foto…</p>;
  }
  if (!avisos.length) return null;
  return (
    <div className="rounded-lg bg-warn-50 border border-warn-200 px-4 py-3 text-left" role="alert">
      <p className="text-warn-700 text-sm font-semibold mb-1">Esta foto podría salir mejor</p>
      <ul className="space-y-1.5">
        {avisos.map(a => (
          <li key={a.codigo} className="text-sm text-gray-800">
            <span className="font-medium">{a.titulo}.</span>{' '}
            <span className="text-gray-600">{a.consejo}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-500 mt-2">Puedes repetirla o usarla igualmente.</p>
    </div>
  );
}

// back() que ha programado el último desmontaje y aún no se ha hecho (ver el
// efecto del botón «atrás»).
let atrasPendiente = null;

export default function CameraCapture({ tipos = IMAGEN_TIPOS_FIN, onComplete, onCancel, initialIndex = 0 }) {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [captured,     setCaptured]     = useState([]);   // { tipo, label, preview, file }[]
  const [preview,      setPreview]      = useState(null); // { blob, previewUrl }
  const [compressing,  setCompressing]  = useState(false);
  // null = revisando · [] = sin avisos · [...] = avisos para el técnico
  const [avisos,       setAvisos]       = useState(null);
  const analisisRef = useRef(0);   // descarta el resultado de una foto ya repetida

  const currentTipo = tipos[currentIndex];
  const addedCount  = captured.filter(c => c.tipo === currentTipo.key).length;

  const capturedRef = useRef(captured);
  capturedRef.current = captured;

  // Refs siempre actualizadas para usar dentro del handler de "atrás" nativo
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const previewRef = useRef(preview);
  previewRef.current = preview;

  const { videoRef, canvasRef, cameraReady, error, errorTipo, reintentar, isLandscape, areaVideo, toggleCamera, captureBlob,
          flash, flashDisponible, toggleFlash, ancho, anchoDisponible, toggleAncho } =
    useCameraStream({
      wantLandscape: currentTipo.landscape,
      pause: !!preview,
      granAngular: TIPOS_CON_ENCUADRE.includes(currentTipo.key),
    });

  // El detector de encuadre tarda en cargar la primera vez: se empieza a
  // bajar al abrir la cámara, mientras el técnico encuadra.
  useEffect(() => {
    if (tipos.some(t => TIPOS_CON_ENCUADRE.includes(t.key))) precargarDetector();
  }, [tipos]);

  // ── Capturar ─────────────────────────────────────────────────
  const capture = useCallback(async () => {
    if (!cameraReady) return;
    try {
      const blob = await captureBlob();
      setPreview({ blob, previewUrl: URL.createObjectURL(blob) });
      setAvisos(null);
      const id = ++analisisRef.current;
      const vigente = () => id === analisisRef.current;
      analizarFoto(blob, currentTipo.key, {
        onCalidad: (a) => { if (vigente() && a.length) setAvisos(a); },
      })
        .then((a) => { if (vigente()) setAvisos(a); })
        .catch(() => { if (vigente()) setAvisos([]); });
    } catch { /* cámara no lista */ }
  }, [cameraReady, captureBlob, currentTipo.key]);

  const hayAvisos = !!avisos?.length;

  // ── Guardar foto y opcionalmente avanzar ─────────────────────
  const savePhoto = useCallback(async (andAdvance) => {
    if (!preview) return;
    setCompressing(true);
    try {
      const compressed = await compressImage(preview.blob, { maxWidth: 1280, quality: 0.80 });
      const suffix     = addedCount > 0 ? `_${addedCount + 1}` : '';
      const file       = blobToFile(compressed, `${currentTipo.key}${suffix}.jpg`);
      const entry      = { tipo: currentTipo.key, label: currentTipo.label, preview: preview.previewUrl, file };
      const newCaptured = [...captured, entry];
      setCaptured(newCaptured);
      setPreview(null);
      analisisRef.current++;
      setAvisos(null);

      if (andAdvance) {
        if (currentIndex + 1 >= tipos.length) {
          onComplete(newCaptured);
        } else {
          setCurrentIndex(prev => prev + 1);
        }
      }
    } finally {
      setCompressing(false);
    }
  }, [preview, currentTipo, captured, addedCount, currentIndex, onComplete, tipos]);

  // ── Solo en local (`npm run dev`): rellenar lo que falta con fotos de prueba ──
  // `import.meta.env.DEV` es `false` en cualquier `vite build`: el botón no
  // existe en PRE ni en producción. Ver fotosDePrueba.js.
  const saltarFotos = useCallback(async () => {
    if (!import.meta.env.DEV) return;
    // import dinámico dentro de la rama DEV: así el módulo tampoco entra en el build
    const { generarFotosDePrueba } = await import('./fotosDePrueba.js');
    const pendientes = tipos.slice(currentIndex)
      .filter(t => !captured.some(c => c.tipo === t.key));
    onComplete([...captured, ...await generarFotosDePrueba(pendientes)]);
  }, [tipos, currentIndex, captured, onComplete]);

  const botonSaltar = import.meta.env.DEV && (
    <button
      onClick={saltarFotos}
      className="px-3 py-1.5 rounded-md bg-warn-500 text-black text-xs font-semibold"
      title="Solo en local: sube una imagen generada por cada foto que falta"
    >
      Saltar fotos (local)
    </button>
  );

  // ── Repetir ──────────────────────────────────────────────────
  const retake = useCallback(() => {
    if (preview?.previewUrl) URL.revokeObjectURL(preview.previewUrl);
    setPreview(null);
    analisisRef.current++;
    setAvisos(null);
  }, [preview]);

  const retakeRef = useRef(retake);
  retakeRef.current = retake;

  // ── Botón "atrás" nativo del teléfono ────────────────────────
  // Sin esto, pulsar "atrás" mientras la cámara está abierta saca de la
  // aplicación. Empujamos una entrada en el historial al montar y, cuando
  // el usuario pulsa "atrás" (popstate), cerramos la cámara o volvemos del
  // preview al visor en lugar de abandonar la app.
  useEffect(() => {
    // Un desmontaje seguido de un montaje en el mismo tick (StrictMode en
    // `npm run dev`) reaprovecha la entrada en vez de quitarla y poner otra:
    // el back() llegaba después del segundo pushState, disparaba popstate y
    // la cámara se cerraba nada más abrirse.
    if (atrasPendiente) {
      clearTimeout(atrasPendiente);
      atrasPendiente = null;
    } else {
      window.history.pushState({ cameraCapture: true }, '');
    }
    let cancelled = false;
    const onPop = () => {
      if (previewRef.current) {
        // En previsualización → volver al visor, no salir
        retakeRef.current();
        window.history.pushState({ cameraCapture: true }, '');
      } else {
        cancelled = true;
        onCancelRef.current();
      }
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      // Si la cámara se cierra por botón (no por "atrás"), retiramos la
      // entrada extra que añadimos para no dejar un "atrás" muerto.
      if (!cancelled) {
        atrasPendiente = setTimeout(() => { atrasPendiente = null; window.history.back(); }, 0);
      }
    };
  }, []);

  // ── Cleanup ObjectURLs al desmontar ──────────────────────────
  useEffect(() => {
    return () => {
      capturedRef.current.forEach(c => { if (c.preview) URL.revokeObjectURL(c.preview); });
    };
  }, []);

  // ── Teclado: espacio → capturar ──────────────────────────────
  useEffect(() => {
    const h = (e) => { if (e.key === ' ' && !preview) { e.preventDefault(); capture(); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [capture, preview]);

  return (
    <div className="fixed inset-0 bg-black z-50 flex flex-col">
      <canvas ref={canvasRef} className="hidden"/>

      {/* ── Previsualización ─────────────────────────────────── */}
      {preview && (
        <div
          className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-black overflow-y-auto"
          style={{
            paddingTop:    'var(--safe-top)',
            paddingBottom: 'var(--safe-bottom)',
            paddingLeft:   'var(--safe-left)',
            paddingRight:  'var(--safe-right)',
          }}
        >
          <img
            src={preview.previewUrl}
            alt="Previsualización"
            className={`${hayAvisos ? 'max-h-[48dvh]' : 'max-h-[68dvh]'} object-contain`}
          />
          <div className="p-5 w-full flex flex-col gap-3">
            <RevisionFoto avisos={avisos} />
            <p className="text-white text-center font-medium">
              {currentTipo.label}
              {currentTipo.multiple && addedCount > 0 && (
                <span className="ml-2 text-ok-500 text-sm">
                  ({addedCount} foto{addedCount !== 1 ? 's' : ''} añadida{addedCount !== 1 ? 's' : ''})
                </span>
              )}
            </p>

            {currentTipo.multiple ? (
              <div className="flex gap-2">
                <button onClick={retake} className="flex-1 btn-secondary text-sm py-2" disabled={compressing}>
                  Repetir
                </button>
                <button onClick={() => savePhoto(false)} className="flex-1 btn-secondary text-sm py-2" disabled={compressing}>
                  {compressing ? '…' : '+ Añadir'}
                </button>
                <button onClick={() => savePhoto(true)} className="flex-1 btn-primary text-sm py-2" disabled={compressing}>
                  {compressing ? 'Procesando…' : hayAvisos ? 'Continuar igualmente' : 'Continuar'}
                </button>
              </div>
            ) : (
              <div className="flex gap-3">
                <button onClick={retake} className={`flex-1 ${hayAvisos ? 'btn-primary' : 'btn-secondary'}`} disabled={compressing}>
                  Repetir
                </button>
                <button onClick={() => savePhoto(true)} className={`flex-1 ${hayAvisos ? 'btn-secondary' : 'btn-primary'}`} disabled={compressing}>
                  {compressing ? 'Procesando…' : hayAvisos ? 'Usar igualmente' : 'Usar foto'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Visor de cámara ──────────────────────────────────── */}
      <div className="flex-1 relative overflow-hidden">
        {error ? (
          // Bloqueada: los pasos aquí mismo, sin mandar al perfil. Se está en
          // mitad del inicio o del fin de un servicio y salir perdería el
          // flujo (mapa §3.5, «Permiso de cámara»).
          <div className="absolute inset-0 overflow-y-auto">
            <div className="min-h-full flex flex-col items-center justify-center p-6 text-center max-w-md mx-auto">
              <p className="micro mb-4">Cámara</p>
              <p className="text-white text-sm leading-relaxed">{error}</p>
              {errorTipo === 'permiso' && (
                <div className="mt-5 w-full">
                  <PasosDesbloqueoCamara navegador={navegadorActual()} oscuro />
                </div>
              )}
              <div className="flex flex-wrap justify-center gap-2 mt-6">
                {errorTipo !== 'sin-camara' && (
                  <button onClick={reintentar} className="btn-primary">Reintentar</button>
                )}
                <button onClick={onCancel} className="btn-secondary">Cancelar</button>
              </div>
              {errorTipo === 'permiso' && (
                <p className="text-white/60 text-[12px] mt-3">
                  Si ya lo has cambiado y sigue saliendo esto,{' '}
                  <button type="button" onClick={() => window.location.reload()} className="underline text-white/80">
                    recarga la página
                  </button>.
                </p>
              )}
              {botonSaltar && <div className="mt-4">{botonSaltar}</div>}
            </div>
          </div>
        ) : (
          <>
            {/* Video — siempre montado. Nunca recorta los lados: cover siempre
                hacía que en vertical pareciera que la cámara tenía zoom. Solo
                llena la pantalla cuando eso recorta arriba y abajo (en
                horizontal); si no, contain (§3.5 del mapa) */}
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full ${areaVideo?.cubre ? 'object-cover' : 'object-contain'}`}
            />

            {/* Silueta guía de encuadre */}
            {cameraReady && !preview && (
              <PhotoSilhouette
                tipoKey={currentTipo.key}
                wantLandscape={currentTipo.landscape}
                isLandscape={isLandscape}
                area={areaVideo}
                instruccion={currentTipo.instruccion}
              />
            )}

            {/* Controles superpuestos */}
            {!preview && (
              <>
                {/*
                  ── Cabecera: barra superior + miniaturas ──────────────
                  paddingTop respeta el notch / Dynamic Island de iPhone.
                  Todo el contenido se coloca bajo el hardware de cámara.
                */}
                <div
                  className="absolute top-0 left-0 right-0 z-10"
                  style={{ paddingTop: 'var(--safe-top)' }}
                >
                  {/* Barra superior */}
                  <div className="flex items-center justify-between pt-3 pb-2 pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]">
                    <button onClick={onCancel} className="p-2 rounded-full bg-black/40 text-white">✕</button>

                    <div className="text-white text-center">
                      <p className="font-bold">{currentTipo.label}</p>
                      <p className="text-xs opacity-75">{currentIndex + 1} / {tipos.length}</p>
                      {currentTipo.multiple && addedCount > 0 && (
                        <p className="text-xs text-ok-500 mt-0.5">
                          {addedCount} foto{addedCount !== 1 ? 's' : ''} guardada{addedCount !== 1 ? 's' : ''}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Gran angular: sale encendido en las exteriores
                          cuando el móvil lo ofrece (§3.5 del mapa) */}
                      {anchoDisponible && (
                        <button
                          type="button"
                          onClick={toggleAncho}
                          aria-pressed={ancho}
                          aria-label={ancho ? 'Gran angular puesto: pasar a la lente normal' : 'Pasar a gran angular'}
                          className={`px-3 py-2.5 rounded-md text-xs font-medium font-mono ${
                            ancho ? 'bg-warn-500 text-black' : 'bg-black/40 text-white'}`}
                        >
                          0,5×
                        </button>
                      )}
                      {flashDisponible && (
                        <button
                          type="button"
                          onClick={toggleFlash}
                          aria-pressed={flash}
                          className={`px-3 py-2.5 rounded-md text-xs font-medium ${
                            flash ? 'bg-warn-500 text-black' : 'bg-black/40 text-white'}`}
                        >
                          Flash
                        </button>
                      )}
                      <button onClick={toggleCamera} className="px-2.5 py-1.5 rounded-md bg-black/40 text-white text-xs font-medium">Girar</button>
                    </div>
                  </div>

                  {botonSaltar && <div className="flex justify-center pb-2">{botonSaltar}</div>}

                  {/* Miniaturas de progreso */}
                  <div className="flex justify-center gap-2 px-4 pb-2">
                    {tipos.map((tipo, i) => {
                      const done = captured.find(c => c.tipo === tipo.key);
                      return (
                        <div
                          key={tipo.key}
                          className={`w-8 h-8 rounded border-2 overflow-hidden
                            ${i === currentIndex
                              ? 'border-primary-500 ring-2 ring-primary-300'
                              : done ? 'border-ok-500' : 'border-white/30'}`}
                        >
                          {done
                            ? <img src={done.preview} alt={tipo.label} className="w-full h-full object-cover"/>
                            : <div className={`w-full h-full ${i === currentIndex ? 'bg-primary-500/30' : 'bg-white/10'}`}/>
                          }
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Aviso: girar el móvil para laterales (debajo del header) */}
                {cameraReady && !preview && currentTipo.landscape && !isLandscape && (
                  <div
                    className="absolute left-0 right-0 flex justify-center z-10 px-4"
                    style={{ top: 'calc(var(--safe-top) + 7rem)' }}
                  >
                    <div className="bg-warn-500 text-black text-sm font-semibold
                                    px-4 py-2 rounded-full shadow-lg">
                      Gira el móvil para esta foto
                    </div>
                  </div>
                )}

                {/*
                  ── Botón de captura ───────────────────────────────────
                  Vertical   → centrado en la parte inferior (safe-area-inset-bottom).
                  Apaisado   → pegado a la derecha, donde está la "botonera"
                               física del teléfono (safe-area-inset-right).
                  El icono interior indica la orientación actual pero el
                  botón siempre está en la misma zona táctil del dispositivo.
                */}
                <div
                  className={
                    isLandscape
                      ? 'absolute right-0 top-0 bottom-0 flex flex-col justify-center'
                      : 'absolute bottom-0 left-0 right-0 flex justify-center'
                  }
                  style={
                    isLandscape
                      ? { paddingRight: 'max(1.5rem, calc(var(--safe-right) + 1rem))' }
                      : { paddingBottom: 'max(1.75rem, calc(var(--safe-bottom) + 1rem))' }
                  }
                >
                  <button
                    onClick={capture}
                    disabled={!cameraReady}
                    className="w-20 h-20 rounded-full bg-white border-4 border-primary-500
                               flex items-center justify-center shadow-2xl
                               active:scale-95 transition-transform disabled:opacity-50"
                    aria-label="Capturar foto"
                  >
                    <OrientationIcon isLandscape={isLandscape} />
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
