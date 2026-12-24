import React, { useState, useMemo, useEffect } from 'react';
import { asignacionesService } from '../../services/asignaciones.service.js';
import { trabajosService } from '../../services/trabajos.service.js';
import { useNotification } from '../../context/NotificationContext.jsx';
import CameraCapture from '../../components/camera/CameraCapture.jsx';
import { formatDateTime } from '../../utils/dateUtils.js';
import { parseKm, formatKm, saltoKm } from '../../utils/kmUtils.js';
import ConfirmDialog from '../../components/common/ConfirmDialog.jsx';
import { errorMotivo } from '../../utils/motivo.js';
import { finEventoPrevisto } from '../../utils/trabajos.js';
import PasoMaterialCierre, { gastoCierreListo } from '../../components/asignaciones/PasoMaterialCierre.jsx';
import useGastoAsignacion from '../../hooks/useGastoAsignacion.js';
import { SIN_GASTO, textoGasto, cuerpoGastoCierre } from '../../utils/gastoServicio.js';
import RevisionMaterial from '../../components/asignaciones/RevisionMaterial.jsx';
import OmitirFotos from '../../components/asignaciones/OmitirFotos.jsx';
import ComprobacionesFin from '../../components/asignaciones/ComprobacionesFin.jsx';
import { COMPROBACIONES_VACIAS, comprobacionesListas, cuerpoComprobaciones } from '../../utils/comprobacionesFin.js';
import {
  revisionVacia, revisionLista, cuerpoRevision, faltanDe, revisionInicioPendiente,
} from '../../utils/revisionMaterial.js';
import { esFalloDeRed, mensajeFalloSubida, DURACION_AVISO_FALLO_SUBIDA_MS } from '../../utils/subidaFotos.js';
import {
  IMAGEN_TIPOS_FIN,
  IMAGEN_TIPOS_FIN_EXTERIOR,
  IMAGEN_TIPO_CUENTAKILOMETROS,
} from '../../utils/constants.js';

/**
 * El trabajo de la asignación, solo si está pendiente de cierre y este usuario
 * puede cerrarlo. Un fallo al leerlo no importa: la asignación ya está cerrada
 * y se sale como siempre.
 */
async function trabajoQuePuedoCerrar(trabajoId) {
  if (!trabajoId) return null;
  try {
    const t = await trabajosService.get(trabajoId);
    return t?.estado === 'pendiente_cierre' && t.puede_cerrar ? t : null;
  } catch {
    return null;
  }
}

/**
 * Wizard de CIERRE de servicio — coherente con el de inicio.
 *
 * Secciones (SECCIONES, extensible igual que en InicioAsignacion):
 *   1. material — material gastado en el servicio (obligatorio): revisar lo
 *                 apuntado por tandas durante el servicio y añadir más (v67,
 *                 PasoMaterialCierre); sin nada apuntado, «No» o «Sí»
 *   2. revision — revisión de material (v50): casillas de lo que queda en la
 *                 ambulancia, nota si falta algo. Solo si la asignación la
 *                 exige (con ambulancia, no «Logística nave»). Va dentro del
 *                 cuerpo de `finalizar`: así no queda una revisión de fin
 *                 colgando de una asignación sin cerrar.
 *   3. exterior — 4 caras del vehículo (orden libre)
 *   4. km       — foto del cuadro + kilómetros finales
 *   4b. comprobaciones — al dejar la ambulancia (v62): basura, luces,
 *                 climatización, nave/calle y enchufada/cortacorrientes.
 *                 Todas marcadas para seguir. Solo con ambulancia.
 *   5. incidencias — golpes o siniestros NUEVOS durante el trabajo (fotos
 *                 opcionales + descripción), como el último paso del inicio.
 *                 Solo con ambulancia. Lo ya reseñado al inicio no se repite.
 *   6. motivo   — solo si es anticipada y no hay motivo guardado
 *   7. confirm  — resumen y envío
 *
 * El motivo de fin anticipado se pide en «Fin evento/servicio»
 * (AsignacionDetalle), que es lo que de verdad termina antes de tiempo. Aquí
 * solo como red, si no quedó motivo (botón olvidado, fecha_fin ampliada…).
 *
 * El material va primero, antes de las fotos de fin: decisión de negocio.
 *
 * Al confirmar sube las fotos de fin (momento='fin'), las de la incidencia
 * (momento='general') y la registra, y por último llama a /finalizar. La
 * incidencia va ANTES del cierre porque `uploadEvidencia` corta en
 * `finalizada`. Si el cierre falla después, el reintento no la duplica
 * (`incidenciaHecha`) ni resube sus fotos (`subidasInc`).
 *
 * Si era la última ambulancia del trabajo y quien finaliza puede cerrarlo
 * (coordinador o gestión: `puede_cerrar` de la API), en vez de salir enseña
 * «Cerrar trabajo» ahí mismo (2026-11-22): muchos cerraban su ambulancia y no
 * volvían al trabajo a cerrarlo. Si sale sin cerrarlo, el cron se lo recuerda
 * (`vigilancia.revisarTrabajosSinCerrar`).
 *
 * CONTINUAR SIN FOTOS (v77). Con `puedeOmitirFotos`, las de fin se pueden
 * saltar tras confirmarlo; la omisión viaja en `/finalizar`
 * (`omitir_fotos_fin`) y solo si de verdad falta alguna. Los km siguen.
 *
 * Props: asignacion (con progreso.inicio), puedeOmitirFotos, onDone(), onCancel()
 */
export default function FinalizacionAsignacion({ asignacion, puedeOmitirFotos = false, onDone, onCancel }) {
  const { notify } = useNotification();
  // Se decide UNA vez al abrir: si se recalculara en cada render, al pasar
  // la hora con el asistente abierto cambiaría el número de pasos bajo `step`.
  // La hora es el fin del evento si el trabajo lo tiene (v42), como el backend.
  const [pideMotivo, setPideMotivo] = useState(
    () => !asignacion?.motivo_fin && new Date() < new Date(finEventoPrevisto(asignacion))
  );

  const [step,   setStep]   = useState(0);
  const [fotos,  setFotos]  = useState({});   // { tipoKey: File } (fin)
  const [omitirFin, setOmitirFin] = useState(false);
  const faltanFotosFin = IMAGEN_TIPOS_FIN.some(t => !fotos[t.key]);
  const [kmFin,  setKmFin]  = useState('');
  // Salto de km grande (B2): la cifra que el usuario ha dado por buena —si la
  // cambia, se vuelve a preguntar— y el aviso abierto ({ texto, alEnviar }).
  const [kmConfirmado, setKmConfirmado] = useState(null);
  const [avisoKm, setAvisoKm] = useState(null);
  const [motivo, setMotivo] = useState('');
  // Aviso del motivo: solo tras intentar seguir, nunca mientras se escribe.
  const [avisoMotivo, setAvisoMotivo] = useState(null);
  // Material gastado (v67): las tandas apuntadas durante el servicio, leídas
  // al abrir (y con la medicación de la ambulancia, para «Añadir más»). Aquí
  // y no en el paso: el resumen de «Confirmar» también las necesita.
  const gasto = useGastoAsignacion(asignacion?.id, { conMedicacion: true });
  const [gastoCierre, setGastoCierre] = useState({ revisado: false, sinGasto: null });
  const materialListo = gastoCierreListo(gasto, gastoCierre);
  const hayTandas = gasto.tandas.length > 0;
  const resumenMaterial = hayTandas ? (textoGasto(gasto.tandas) || SIN_GASTO) : (gastoCierre.sinGasto === 'no' ? SIN_GASTO : '');
  // Revisión de material (v50)
  const conRevision = !!asignacion?.revision_material?.exigida;
  const [revision, setRevision] = useState(revisionVacia);
  const [productosRev, setProductosRev] = useState([]);
  const [intentoRev, setIntentoRev] = useState(false);
  const revisionOk = !conRevision || revisionLista(revision, productosRev);
  // Comprobaciones al dejar la ambulancia (v62)
  const [comprobaciones, setComprobaciones] = useState(COMPROBACIONES_VACIAS);
  const [uploading, setUploading] = useState(false);
  const [progress,  setProgress]  = useState({});
  // Fotos ya subidas, guardadas por File. Si el cierre falla a mitad (red mala,
  // 429) el reintento manda sólo las que faltan; y si el técnico repite una
  // foto, el File es otro y vuelve a subirse.
  const [subidas,   setSubidas]   = useState({});
  // Incidencia nueva durante el trabajo (como en InicioAsignacion)
  const [hayInc,    setHayInc]    = useState(false);
  const [incFotos,  setIncFotos]  = useState([]);          // File[]
  const [incDesc,   setIncDesc]   = useState('');
  const [subidasInc, setSubidasInc] = useState(() => new Set());
  const [incidenciaHecha, setIncidenciaHecha] = useState(false);
  // Tras finalizar: el trabajo que queda por cerrar (ver arriba)
  const [porCerrar, setPorCerrar] = useState(null);
  const [cerrando,  setCerrando]  = useState(false);

  // Cámara
  const [showCamera, setShowCamera] = useState(false);
  const [camTipos,   setCamTipos]   = useState([]);
  const [camIndex,   setCamIndex]   = useState(0);
  const [camTarget,  setCamTarget]  = useState('fin'); // 'fin' | 'incidencia'

  // Previews
  const previews = useMemo(() => {
    const map = {};
    for (const [k, f] of Object.entries(fotos)) if (f) map[k] = URL.createObjectURL(f);
    return map;
  }, [fotos]);
  useEffect(() => () => Object.values(previews).forEach(URL.revokeObjectURL), [previews]);
  const incPreviews = useMemo(() => incFotos.map(f => URL.createObjectURL(f)), [incFotos]);
  useEffect(() => () => incPreviews.forEach(URL.revokeObjectURL), [incPreviews]);

  // Solo personal (v43): sin ambulancia no hay fotos de fin ni km
  const sinAmbulancia = !!asignacion?.solo_personal;

  // ── Secciones (motivo condicional) ──────────────────────────
  const secciones = useMemo(() => {
    const base = [
      { id: 'material', tipo: 'material', titulo: 'Material utilizado',
        subtitulo: 'Qué se ha gastado durante el servicio' },
    ];
    if (conRevision) base.push(
      { id: 'revision', tipo: 'revision', titulo: 'Revisión de material',
        subtitulo: 'Marca lo que queda en la ambulancia' },
    );
    if (!sinAmbulancia) base.push(
      { id: 'exterior', tipo: 'photos', titulo: 'Estado exterior',
        subtitulo: 'Las cuatro caras del vehículo (orden libre)', fotos: IMAGEN_TIPOS_FIN_EXTERIOR },
      { id: 'km', tipo: 'km', titulo: 'Kilometraje',
        subtitulo: 'Foto del cuadro y kilómetros finales' },
      { id: 'comprobaciones', tipo: 'comprobaciones', titulo: 'Al dejar la ambulancia',
        subtitulo: 'Marca lo que ya está hecho' },
      { id: 'incidencias', tipo: 'incidencias', titulo: 'Incidencias',
        subtitulo: 'Golpes o siniestros nuevos durante este trabajo' },
    );
    if (pideMotivo) base.push({ id: 'motivo', tipo: 'motivo', titulo: 'Motivo de finalización anticipada' });
    base.push({ id: 'confirm', tipo: 'confirm', titulo: 'Confirmar finalización' });
    return base;
  }, [pideMotivo, sinAmbulancia, conRevision]);

  const seccion = secciones[step];

  // ── Cámara ──────────────────────────────────────────────────
  const openCamera = (tipos, index, target = 'fin') => {
    setCamTipos(tipos); setCamIndex(index); setCamTarget(target); setShowCamera(true);
  };
  const handleCameraComplete = (captures) => {
    setShowCamera(false);
    if (camTarget === 'incidencia') {
      setIncFotos(prev => [...prev, ...captures.map(c => c.file)]);
      return;
    }
    setFotos(prev => {
      const next = { ...prev };
      captures.forEach(c => { next[c.tipo] = c.file; });
      return next;
    });
  };

  // ── Bloqueo: inicio incompleto ──────────────────────────────
  const inicioIncompleto = asignacion?.progreso?.inicio && !asignacion.progreso.inicio.completo;
  // Falta la revisión de material de inicio: hacerla ahora la falsearía (el
  // material de la salida ya no se puede ver), así que no se ofrece aquí.
  if (!inicioIncompleto && revisionInicioPendiente(asignacion)) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-neutral-900">Finalizar asignación</h2>
        <div className="card bg-warn-50 border border-warn-200 space-y-2" data-testid="falta-revision-inicio">
          <p className="text-warn-700 font-medium">Falta la revisión de material de inicio</p>
          <p className="text-warn-600 text-sm">
            No puedes finalizar hasta hacerla.
          </p>
          <p className="text-warn-600 text-xs">
            Cierra esta ventana y pulsa <strong>«Revisar material»</strong> en el detalle de la asignación.
          </p>
        </div>
        <button onClick={onCancel} className="btn-secondary w-full">Volver</button>
      </div>
    );
  }
  if (inicioIncompleto) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-neutral-900">Finalizar asignación</h2>
        <div className="card bg-warn-50 border border-warn-200 space-y-2">
          <p className="text-warn-700 font-medium">Faltan las fotos de inicio</p>
          <p className="text-warn-600 text-sm">
            No puedes finalizar hasta completar la revisión de inicio
            ({asignacion.progreso.inicio.completado}/{asignacion.progreso.inicio.total} fotos).
          </p>
          <p className="text-warn-600 text-xs">
            Cierra esta ventana y pulsa <strong>"Inicio de la asignación"</strong> en el detalle.
          </p>
        </div>
        <button onClick={onCancel} className="btn-secondary w-full">Volver</button>
      </div>
    );
  }

  // ── Envío final ─────────────────────────────────────────────
  const handleFinalizar = async (kmOk = kmConfirmado) => {
    const km = parseKm(kmFin);
    setUploading(true);
    // Cuenta local para el mensaje de error: el estado `subidas` no se ve
    // actualizado dentro de esta misma ejecución.
    const conFoto = IMAGEN_TIPOS_FIN.filter(t => fotos[t.key]);
    const reportaInc = hayInc && !sinAmbulancia && !incidenciaHecha;
    const incPendientes = reportaInc ? incFotos : [];
    let enServidor = conFoto.filter(t => subidas[t.key] === fotos[t.key]).length
      + incPendientes.filter(f => subidasInc.has(f)).length;
    const totalFotos = conFoto.length + incPendientes.length;
    try {
      for (const tipo of IMAGEN_TIPOS_FIN) {
        const file = fotos[tipo.key];
        if (!file) continue;
        if (subidas[tipo.key] === file) continue;   // ya está en el servidor
        setProgress(p => ({ ...p, [tipo.key]: 'Subiendo…' }));
        const fd = new FormData();
        fd.append('image', file);
        fd.append('tipo_imagen', tipo.key);
        fd.append('momento', 'fin');
        await asignacionesService.uploadEvidencia(asignacion.id, fd);
        enServidor++;
        setSubidas(s => ({ ...s, [tipo.key]: file }));
        setProgress(p => ({ ...p, [tipo.key]: 'Subida' }));
      }
      // Incidencia nueva: antes del cierre (con la asignación finalizada ya
      // no se aceptan fotos). Queda en el historial del vehículo.
      if (reportaInc) {
        for (const file of incPendientes) {
          if (subidasInc.has(file)) continue;
          const fd = new FormData();
          fd.append('image', file);
          fd.append('tipo_imagen', 'danos');
          fd.append('momento', 'general');
          await asignacionesService.uploadEvidencia(asignacion.id, fd);
          enServidor++;
          setSubidasInc(s => new Set(s).add(file));
        }
        const descripcion = incDesc.trim() || 'Incidencia nueva reportada al finalizar la asignación (ver fotos).';
        await asignacionesService.crearIncidencia(asignacion.id, { descripcion });
        setIncidenciaHecha(true);
      }
      await asignacionesService.finalizar(asignacion.id, {
        km_fin:     sinAmbulancia ? null : km,
        ...(!sinAmbulancia && kmOk != null && kmOk === km ? { km_confirmado: true } : {}),
        motivo_fin: pideMotivo ? motivo.trim() : null,
        ...(omitirFin && faltanFotosFin ? { omitir_fotos_fin: true } : {}),
        ...cuerpoGastoCierre({ hayTandas, revisado: gastoCierre.revisado, sinGasto: gastoCierre.sinGasto === 'no' }),
        ...(conRevision ? { revision_material: cuerpoRevision(revision, productosRev) } : {}),
        ...(sinAmbulancia ? {} : { comprobaciones_fin: cuerpoComprobaciones(comprobaciones) }),
      });
      notify.success('Asignación finalizada correctamente');
      const trabajo = await trabajoQuePuedoCerrar(asignacion.trabajo_id);
      if (trabajo) { setPorCerrar(trabajo); return; }
      onDone?.();
    } catch (err) {
      const pideKm = err.response?.data?.errors?.find(e => e.field === 'km_confirmado');
      if (pideKm) {
        // El contador ha cambiado con el asistente abierto: el backend ve un
        // salto que el paso de km no vio. Se confirma aquí y se reenvía.
        setAvisoKm({ texto: pideKm.msg, alEnviar: true });
      } else if (!pideMotivo && err.response?.data?.errors?.some(e => e.field === 'motivo_fin')) {
        // El reloj del servidor dice que aún es antes de la hora prevista. Se
        // añade el paso del motivo justo antes de «Confirmar», así que `step`
        // (que apuntaba a «Confirmar») pasa a apuntar a él. Las fotos ya
        // subidas no se repiten (`subidas`).
        setPideMotivo(true);
        notify.error(err.response.data.message);
      } else if (err.response?.status === 409 && /material gastado/.test(err.response?.data?.message || '')) {
        // Alguien de la ambulancia apuntó una tanda con el asistente abierto:
        // se vuelve al paso del material para revisarla
        notify.error(err.response.data.message);
        setGastoCierre({ revisado: false, sinGasto: null });
        gasto.cargar();
        setStep(0);
      } else if (esFalloDeRed(err)) {
        notify.error(mensajeFalloSubida({ subidas: enServidor, total: totalFotos, boton: 'Finalizar asignación' }), DURACION_AVISO_FALLO_SUBIDA_MS);
      } else {
        notify.error(err.response?.data?.message || err.message);
      }
    } finally {
      setUploading(false);
    }
  };

  const cerrarTrabajo = async () => {
    setCerrando(true);
    try {
      await trabajosService.cerrar(porCerrar.id);
      notify.success('Trabajo cerrado');
      onDone?.();
    } catch (err) {
      notify.error(err.response?.data?.message || 'No se pudo cerrar el trabajo');
    } finally {
      setCerrando(false);
    }
  };

  // ── Asignación cerrada: queda el trabajo ────────────────────
  if (porCerrar) {
    return (
      <div className="space-y-6" data-testid="cerrar-trabajo-tras-fin">
        <div className="card bg-ok-50 border border-ok-200">
          <p className="font-medium text-ok-700">Asignación finalizada</p>
        </div>
        <div className="card bg-warn-50 border-warn-200 border-2 space-y-3">
          <p className="font-semibold text-warn-700">
            Todas las ambulancias de «{porCerrar.nombre}» han terminado
          </p>
          <p className="text-sm text-warn-700">
            Falta cerrar el trabajo. Mientras no se cierre sigue abierto en la portada de
            quienes han ido. Al cerrarlo ya no se puede modificar.
          </p>
          <button onClick={cerrarTrabajo} disabled={cerrando} className="btn-primary w-full">
            {cerrando ? 'Cerrando…' : 'Cerrar trabajo'}
          </button>
        </div>
        <button onClick={() => onDone?.()} disabled={cerrando} className="btn-secondary w-full">
          Ahora no
        </button>
      </div>
    );
  }

  // ── Cámara a pantalla completa ──────────────────────────────
  if (showCamera) {
    return (
      <CameraCapture
        tipos={camTipos}
        onComplete={handleCameraComplete}
        onCancel={() => setShowCamera(false)}
        initialIndex={camIndex}
      />
    );
  }

  const dialogoKm = (
    <ConfirmDialog
      isOpen={!!avisoKm}
      onClose={() => setAvisoKm(null)}
      onConfirm={() => {
        const km = parseKm(kmFin);
        const { alEnviar } = avisoKm;
        setKmConfirmado(km);
        setAvisoKm(null);
        if (alEnviar) handleFinalizar(km);
        else setStep(step + 1);
      }}
      title="¿Son correctos los km?"
      message={avisoKm ? `${avisoKm.texto} Compruébalo en el cuentakilómetros: ¿seguro que es correcto?` : ''}
      confirmText="Sí, es correcto"
      cancelText="Revisar"
    />
  );

  // ── Cabecera con progreso ───────────────────────────────────
  const Header = () => (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        {secciones.map((s, i) => (
          <div key={s.id} className={`h-1.5 flex-1 rounded-full transition-colors ${
            i < step ? 'bg-ok-500' : i === step ? 'bg-primary-500' : 'bg-neutral-200'
          }`} />
        ))}
      </div>
      <div>
        <p className="text-xs text-neutral-400">
          Paso {step + 1} de {secciones.length} — {sinAmbulancia ? 'Solo personal' : asignacion.vehiculo_alias}
        </p>
        <h2 className="text-lg font-semibold text-neutral-900">{seccion.titulo}</h2>
        {seccion.subtitulo && <p className="text-sm text-neutral-500">{seccion.subtitulo}</p>}
      </div>
    </div>
  );

  // En el primer paso «volver» es salir del asistente; en los demás, retroceder.
  const BotonVolver = () => step === 0
    ? <button onClick={onCancel} className="btn-secondary flex-1">Cancelar</button>
    : <button onClick={() => setStep(step - 1)} className="btn-secondary flex-1">← Atrás</button>;

  // ── Sección: fotos exteriores ───────────────────────────────
  if (seccion.tipo === 'photos') {
    const tipos = seccion.fotos;
    const done  = tipos.filter(t => fotos[t.key]).length;
    const completa = done === tipos.length;
    return (
      <div className="space-y-6">
        <Header />
        <div className="flex items-center justify-between">
          <button onClick={() => openCamera(tipos, 0)} className="btn-secondary text-sm">Cámara guiada</button>
          <span className="text-xs text-neutral-500">{done}/{tipos.length} fotos</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {tipos.map((tipo, index) => {
            const file = fotos[tipo.key];
            const preview = previews[tipo.key];
            return (
              <div key={tipo.key} className="space-y-1">
                <p className="text-xs font-medium text-neutral-600">{tipo.label}</p>
                <div
                  className={`relative aspect-[4/3] rounded-xl overflow-hidden border-2 cursor-pointer transition-colors
                    ${file ? 'border-ok-500 bg-ok-50' : 'border-dashed border-neutral-300 bg-neutral-50 hover:border-primary-400'}`}
                  onClick={() => openCamera(tipos, index)}
                >
                  {preview ? (
                    <img src={preview} alt={tipo.label} className="w-full h-full object-cover" />
                  ) : (
                    <div className="flex flex-col items-center justify-center h-full gap-2 text-neutral-300 p-2">
                      <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                      </svg>
                      <span className="text-xs text-neutral-400 text-center">{tipo.instruccion}</span>
                    </div>
                  )}
                  {file && (
                    <div className="absolute top-1 right-1 w-6 h-6 bg-ok-500 rounded-full flex items-center justify-center shadow">
                      <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {puedeOmitirFotos && !omitirFin && !completa && (
          <OmitirFotos momento="fin" onConfirmar={() => { setOmitirFin(true); setStep(step + 1); return true; }} />
        )}
        <div className="flex gap-3">
          <BotonVolver />
          <button onClick={() => setStep(step + 1)} disabled={!completa && !omitirFin} className="btn-primary flex-1">Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: kilometraje (foto cuadro + km) ─────────────────
  if (seccion.tipo === 'km') {
    const ckm = IMAGEN_TIPO_CUENTAKILOMETROS;
    const file = fotos[ckm.key];
    const preview = previews[ckm.key];
    // El mínimo real es el mayor entre el km de inicio de ESTA asignación y el
    // km actual del vehículo (puede haber avanzado por otra asignación desde
    // entonces): bajarlo de ahí lo rechaza el backend, y aquí se avisa antes.
    const kmMinimo = Math.max(asignacion.km_inicio || 0, asignacion.vehiculo_km_actual || 0);
    const kmFinParsed = parseKm(kmFin);
    const kmPorDebajoDelMinimo = kmFinParsed != null && kmFinParsed < kmMinimo;
    const { salto, nivel } = saltoKm(kmFinParsed, asignacion);
    const kmExcesivos = nivel === 'bloqueo';
    const puedeSeguir = (!!file || omitirFin) && kmFinParsed != null && !kmPorDebajoDelMinimo && !kmExcesivos;
    const seguir = () => {
      if (nivel === 'aviso' && kmConfirmado !== kmFinParsed) {
        setAvisoKm({ texto: `Has puesto ${formatKm(kmFinParsed)}: son ${formatKm(salto)} más que la última lectura (${formatKm(kmMinimo)}).` });
      } else {
        setStep(step + 1);
      }
    };
    return (
      <div className="space-y-6">
        {dialogoKm}
        <Header />
        <div>
          <p className="text-xs font-medium text-neutral-600 mb-1">{ckm.label}</p>
          <div
            className={`relative aspect-[4/3] rounded-xl overflow-hidden border-2 cursor-pointer transition-colors
              ${file ? 'border-ok-500 bg-ok-50' : 'border-dashed border-neutral-300 bg-neutral-50 hover:border-primary-400'}`}
            onClick={() => openCamera([ckm], 0)}
          >
            {preview ? (
              <img src={preview} alt={ckm.label} className="w-full h-full object-cover" />
            ) : (
              <div className="flex flex-col items-center justify-center h-full gap-2 text-neutral-300 p-2">
                <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                <span className="text-xs text-neutral-400 text-center">{ckm.instruccion}</span>
              </div>
            )}
          </div>
          {omitirFin && !file && <p className="text-xs text-warn-600 mt-1">Foto omitida</p>}
        </div>
        {puedeOmitirFotos && !omitirFin && !file && (
          // Sin avanzar de paso: faltan los km
          <OmitirFotos momento="fin" onConfirmar={() => { setOmitirFin(true); return true; }} />
        )}
        <div>
          <label className="label">Kilómetros finales <span className="text-bad-500">*</span></label>
          <input
            type="number" min={kmMinimo || 0} className={`input ${kmPorDebajoDelMinimo || kmExcesivos ? 'input-error' : ''}`}
            placeholder={kmMinimo ? `Mín. ${kmMinimo}` : 'Introduce los km actuales'}
            value={kmFin} onChange={e => setKmFin(e.target.value)}
          />
          {kmPorDebajoDelMinimo ? (
            <p className="field-error">
              No puede ser menor que los km actuales del vehículo ({kmMinimo.toLocaleString()} km)
            </p>
          ) : kmExcesivos ? (
            <p className="field-error" data-testid="km-excesivos">
              {kmMinimo > 0
                ? `Son ${formatKm(salto)} más que la última lectura (${formatKm(kmMinimo)}). Revisa el cuentakilómetros. Si el dato es correcto, avisa a la oficina para que corrija los km en la ficha del vehículo.`
                : 'Esa cifra no es un kilometraje válido. Revisa el cuentakilómetros.'}
            </p>
          ) : asignacion.km_inicio != null && (
            <p className="text-xs text-neutral-400 mt-1">Km inicio: {asignacion.km_inicio.toLocaleString()} km</p>
          )}
        </div>
        <div className="flex gap-3">
          <button onClick={() => setStep(step - 1)} className="btn-secondary flex-1">← Atrás</button>
          <button onClick={seguir} disabled={!puedeSeguir} className="btn-primary flex-1">Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: comprobaciones al dejar la ambulancia (v62) ────
  if (seccion.tipo === 'comprobaciones') {
    return (
      <div className="space-y-6">
        <Header />
        <ComprobacionesFin valor={comprobaciones} onChange={setComprobaciones} />
        <div className="flex gap-3">
          <BotonVolver />
          <button
            onClick={() => setStep(step + 1)} disabled={!comprobacionesListas(comprobaciones)}
            className="btn-primary flex-1"
          >Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: incidencias nuevas ─────────────────────────────
  // Igual que el último paso del inicio, pero solo para lo que ha pasado
  // DURANTE el trabajo: lo reseñado al inicio ya está registrado.
  if (seccion.tipo === 'incidencias') {
    return (
      <div className="space-y-6">
        <Header />
        <p className="text-sm text-neutral-500">
          ¿Habéis dado algún golpe a la ambulancia o habéis tenido algún siniestro durante este trabajo?
        </p>
        <div className="card bg-neutral-50 text-xs text-neutral-600" data-testid="aviso-incidencias-nuevas">
          Solo incidencias <strong>nuevas</strong>. Si ya lo reseñaste al inicio de la
          asignación, no hace falta repetirlo.
        </div>

        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => setHayInc(false)}
            disabled={incidenciaHecha}
            className={`card text-sm font-medium py-4 border-2 ${!hayInc ? 'border-ok-500 bg-ok-50 text-ok-600' : 'border-neutral-200 text-neutral-600'}`}
          >
            No hay incidencias nuevas
          </button>
          <button
            onClick={() => setHayInc(true)}
            disabled={incidenciaHecha}
            className={`card text-sm font-medium py-4 border-2 ${hayInc ? 'border-warn-500 bg-warn-50 text-warn-600' : 'border-neutral-200 text-neutral-600'}`}
          >
            Reportar incidencia
          </button>
        </div>

        {incidenciaHecha ? (
          <p className="text-xs text-ok-600">Incidencia ya registrada.</p>
        ) : hayInc && (
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="label mb-0">Fotos de la incidencia</label>
                <button
                  onClick={() => openCamera([{ key: 'danos', label: 'Daños / Incidencias', instruccion: 'Fotografía el golpe o el daño', landscape: false, multiple: true }], 0, 'incidencia')}
                  className="btn-secondary text-xs"
                >
                  Añadir foto
                </button>
              </div>
              {incFotos.length === 0 ? (
                <p className="text-xs text-neutral-400">Aún no has añadido fotos (opcional).</p>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {incPreviews.map((src, i) => (
                    <div key={i} className="relative aspect-square rounded-lg overflow-hidden border border-neutral-200">
                      <img src={src} alt={`Incidencia ${i + 1}`} className="w-full h-full object-cover" />
                      <button
                        onClick={() => setIncFotos(prev => prev.filter((_, j) => j !== i))}
                        className="absolute top-0.5 right-0.5 w-5 h-5 bg-black/60 text-white rounded-full text-xs flex items-center justify-center"
                      >✕</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <label className="label">Qué ha pasado</label>
              <textarea
                className="input resize-none" rows={4}
                placeholder="Describe el golpe, el siniestro o el daño…"
                value={incDesc}
                onChange={e => setIncDesc(e.target.value)}
              />
            </div>
          </div>
        )}

        <div className="flex gap-3">
          <BotonVolver />
          <button onClick={() => setStep(step + 1)} className="btn-primary flex-1">Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: motivo (anticipada sin «Fin evento/servicio») ──
  if (seccion.tipo === 'motivo') {
    return (
      <div className="space-y-6">
        <Header />
        <p className="text-sm text-warn-600">
          Estaba previsto hasta el {formatDateTime(asignacion.fecha_fin)} y no se marcó
          «Fin evento/servicio». Explica por qué termina antes.
        </p>
        <div>
          <label className="label">Motivo <span className="text-bad-500">*</span></label>
          <textarea
            className="input resize-none" rows={5}
            placeholder="Explica el motivo por el que finalizas antes de lo previsto"
            value={motivo} onChange={e => { setMotivo(e.target.value); setAvisoMotivo(null); }}
          />
          {avisoMotivo && <p className="text-xs text-bad-500 mt-1">{avisoMotivo}</p>}
        </div>
        <div className="flex gap-3">
          <button onClick={() => setStep(step - 1)} className="btn-secondary flex-1">← Atrás</button>
          <button
            onClick={() => { const fallo = errorMotivo(motivo); if (fallo) setAvisoMotivo(fallo); else setStep(step + 1); }}
            disabled={!motivo.trim()} className="btn-primary flex-1"
          >Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: revisión de material (v50) ─────────────────────
  if (seccion.tipo === 'revision') {
    return (
      <div className="space-y-6">
        <Header />
        <RevisionMaterial
          valor={revision} onChange={setRevision} onProductos={setProductosRev}
          mostrarError={intentoRev}
        />
        <div className="flex gap-3">
          <BotonVolver />
          <button
            onClick={() => { setIntentoRev(true); if (revisionOk) setStep(step + 1); }}
            disabled={!productosRev.length} className="btn-primary flex-1"
          >Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: material utilizado ─────────────────────────────
  // Obligatoria siempre, también cuando no se gastó nada: «No» guarda «Sin
  // gasto de material», que dice que se revisó; un campo en blanco no dice
  // nada. Desde la v67, arriba lo apuntado durante el servicio por tandas.
  if (seccion.tipo === 'material') {
    return (
      <div className="space-y-6">
        <Header />
        {/* Trabajos encadenados (v61): el material de toda la salida se declara aquí */}
        {(asignacion?.tramos || []).length > 0 && (
          <p className="text-sm text-neutral-600" data-testid="nota-material-cadena">
            Incluye lo gastado en {asignacion.tramos.map(t => t.identificador).filter(Boolean).join(', ')}.
          </p>
        )}
        <PasoMaterialCierre g={gasto} valor={gastoCierre} onChange={setGastoCierre}
          ambulancia={sinAmbulancia ? null : asignacion?.vehiculo_alias} />
        <div className="flex gap-3">
          <BotonVolver />
          <button onClick={() => setStep(step + 1)} disabled={!materialListo} className="btn-primary flex-1">Siguiente →</button>
        </div>
      </div>
    );
  }

  // ── Sección: confirmar ──────────────────────────────────────
  const recorrido = saltoKm(parseKm(kmFin), asignacion);
  return (
    <div className="space-y-6">
      {dialogoKm}
      <Header />
      <div className="card bg-neutral-50 space-y-3 text-sm">
        {sinAmbulancia ? (
          <p className="text-neutral-600" data-testid="cierre-solo-personal">Solo personal, sin ambulancia: no lleva fotos ni km.</p>
        ) : (<>
        <div className="flex justify-between">
          <span className="text-neutral-500">Vehículo</span>
          <span className="font-medium">
            {asignacion.vehiculo_alias}
            <span className="data font-normal text-neutral-500 ml-2">{asignacion.matricula}</span>
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-neutral-500">Km finales</span>
          <span className="font-medium">{parseKm(kmFin) != null ? `${parseKm(kmFin).toLocaleString()} km` : '—'}</span>
        </div>
        {recorrido.salto != null && (
          <div className="flex justify-between">
            <span className="text-neutral-500">Desde la última lectura</span>
            <span className={`font-medium ${recorrido.nivel === 'ok' ? '' : 'text-warn-600'}`} data-testid="resumen-recorrido">
              +{formatKm(recorrido.salto)}
            </span>
          </div>
        )}
        <div className="flex justify-between">
          <span className="text-neutral-500">Fotos</span>
          {omitirFin && faltanFotosFin ? (
            <span className="font-medium data text-warn-600">
              Omitidas ({IMAGEN_TIPOS_FIN.filter(t => fotos[t.key]).length} / {IMAGEN_TIPOS_FIN.length})
            </span>
          ) : (
            <span className="font-medium data text-ok-600">
              {IMAGEN_TIPOS_FIN.filter(t => fotos[t.key]).length} / {IMAGEN_TIPOS_FIN.length}
            </span>
          )}
        </div>
        <div className="flex justify-between">
          <span className="text-neutral-500">Aparcada</span>
          <span className="font-medium" data-testid="resumen-aparcada">
            {comprobaciones.aparcada === 'nave' ? 'en la nave' : comprobaciones.aparcada === 'calle' ? 'en la calle' : '—'}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-neutral-500">Incidencias nuevas</span>
          <span className={`font-medium ${hayInc ? 'text-warn-600' : ''}`} data-testid="resumen-incidencia">
            {hayInc ? `sí${incFotos.length ? ` (${incFotos.length} foto${incFotos.length === 1 ? '' : 's'})` : ''}` : 'no'}
          </span>
        </div>
        </>)}
        {pideMotivo && (
          <div>
            <span className="text-neutral-500 block mb-1">Motivo anticipado</span>
            <p className="text-neutral-700 italic">{motivo.trim() || '—'}</p>
          </div>
        )}
        {conRevision && (
          <div className="flex justify-between">
            <span className="text-neutral-500">Material</span>
            <span className="font-medium" data-testid="resumen-revision-material">
              {faltanDe(revision, productosRev).length
                ? `faltan ${faltanDe(revision, productosRev).length}`
                : 'todo presente'}
            </span>
          </div>
        )}
        <div>
          <span className="text-neutral-500 block mb-1">Material utilizado</span>
          <p className="text-neutral-700 whitespace-pre-line" data-testid="resumen-material">{resumenMaterial || '—'}</p>
        </div>
      </div>
      <div className="flex gap-3">
        <button onClick={() => setStep(step - 1)} className="btn-secondary flex-1" disabled={uploading}>← Atrás</button>
        <button onClick={() => handleFinalizar()} className="btn-primary flex-1" disabled={uploading || !materialListo || !revisionOk || (!sinAmbulancia && !comprobacionesListas(comprobaciones))}>
          {uploading ? 'Enviando…' : 'Finalizar asignación'}
        </button>
      </div>
    </div>
  );
}
