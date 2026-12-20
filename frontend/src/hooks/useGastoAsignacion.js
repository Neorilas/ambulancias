import { useState, useEffect, useCallback, useRef } from 'react';
import { asignacionesService } from '../services/asignaciones.service.js';
import { getItem } from '../utils/sessionStorage.js';
import {
  EVENTO_COLA_GASTO, encolar, pendientesDe, enviarPendientes, descartar as descartarDeCola,
  guardarMedicacion, leerMedicacion,
} from '../utils/colaGasto.js';

export const MSG_SIN_CONEXION = 'Necesitas conexión para esto';

/**
 * El gasto por tandas de una asignación (v67, MAPA_CODIGO.md §2.10): lo
 * guardado en el servidor, lo que espera en la cola del móvil y, si se pide,
 * la medicación de la ambulancia (con su copia para usarla sin red).
 *
 * «Guardar» siempre pasa por la cola (utils/colaGasto.js): con red llega en
 * el acto; sin red se queda «Pendiente de enviar» y sale sola al volver.
 * Corregir un texto o quitar una medicación necesitan red: son correcciones
 * y no merece la pena encolarlas.
 */
export default function useGastoAsignacion(asignacionId, { conMedicacion = false, activo = true } = {}) {
  // El usuario de la sesión, como la cola de main.jsx (con «Ver como», el visto)
  const [user] = useState(() => { try { return JSON.parse(getItem('user') || 'null'); } catch { return null; } });
  const userId = user?.id ?? null;
  const nombreUsuario = [user?.nombre, user?.apellidos].filter(Boolean).join(' ') || user?.username || null;
  const [gasto, setGasto] = useState(null);
  const [estado, setEstado] = useState('cargando');
  const [pendientes, setPendientes] = useState(() => pendientesDe(userId, asignacionId));
  const [medicacion, setMedicacion] = useState(null);
  const vivo = useRef(true);
  // Se reactiva al montar: StrictMode (dev) monta, desmonta y vuelve a montar
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);

  const cargar = useCallback(async () => {
    try {
      const g = await asignacionesService.gasto(asignacionId);
      if (vivo.current) { setGasto(g); setEstado('ok'); }
    } catch {
      if (vivo.current) setEstado('error');
    }
  }, [asignacionId]);

  const cargarMedicacion = useCallback(async () => {
    try {
      const d = await asignacionesService.medicacionDisponible(asignacionId);
      guardarMedicacion(asignacionId, d);
      if (vivo.current) setMedicacion({ ...d, sinConexion: false });
    } catch (err) {
      const copia = leerMedicacion(asignacionId);
      if (!vivo.current) return;
      if (!err?.response && copia) setMedicacion({ ...copia, sinConexion: true });
      else setMedicacion({ lotes: [], motivo: err?.response ? 'error' : 'sin_conexion', sinConexion: !err?.response });
    }
  }, [asignacionId]);

  useEffect(() => {
    if (!activo || !asignacionId) return;
    // Al abrir: lo que quedara en la cola de esta asignación sale primero
    enviarPendientes(userId, { asignacionId }).catch(() => {}).finally(cargar);
    if (conMedicacion) cargarMedicacion();
  }, [activo, asignacionId, userId, conMedicacion, cargar, cargarMedicacion]);

  // Si la cola se vacía sola (reintento en segundo plano), lo enviado ya está
  // en el servidor: se recarga, o el cierre volvería a preguntar «¿Has gastado
  // material?» sin enseñar la tanda recién llegada.
  const nPendientes = useRef(pendientes.length);
  useEffect(() => {
    const refrescar = () => {
      const p = pendientesDe(userId, asignacionId);
      if (p.length < nPendientes.current && activo && asignacionId) cargar();
      nPendientes.current = p.length;
      setPendientes(p);
    };
    refrescar();
    window.addEventListener(EVENTO_COLA_GASTO, refrescar);
    return () => window.removeEventListener(EVENTO_COLA_GASTO, refrescar);
  }, [userId, asignacionId, activo, cargar]);

  /** Mete la tanda en la cola e intenta mandarla. Devuelve el resumen del envío. */
  const guardarTanda = useCallback(async ({
    material, medicacion: lineas = [], botiquin_id = null, botiquin_nombre = null, botiquin = [], momento = 'servicio',
  }) => {
    encolar(userId, {
      asignacion_id: asignacionId, material, medicacion: lineas, botiquin_id, botiquin_nombre, botiquin,
      momento, usuario: nombreUsuario,
    });
    const r = await enviarPendientes(userId, { asignacionId });
    if (r.enviadas) {
      await cargar();
      if (conMedicacion) cargarMedicacion();
    }
    return r;
  }, [userId, asignacionId, nombreUsuario, cargar, cargarMedicacion, conMedicacion]);

  const reintentar = useCallback(async () => {
    const r = await enviarPendientes(userId, { asignacionId });
    await cargar();
    if (conMedicacion && r.enviadas) cargarMedicacion();
    return r;
  }, [userId, asignacionId, cargar, cargarMedicacion, conMedicacion]);

  const conRed = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      throw err?.response ? err : new Error(MSG_SIN_CONEXION);
    }
  };

  const corregirTexto = useCallback((tandaId, material) => conRed(async () => {
    const g = await asignacionesService.corregirTandaGasto(asignacionId, tandaId, material);
    if (vivo.current) setGasto(g);
  }), [asignacionId]);

  const quitarLinea = useCallback((lineaId) => conRed(async () => {
    const g = await asignacionesService.quitarMedicacionGasto(asignacionId, lineaId);
    if (vivo.current) setGasto(g);
    if (conMedicacion) cargarMedicacion();
  }), [asignacionId, conMedicacion, cargarMedicacion]);

  const quitarLineaBotiquin = useCallback((lineaId) => conRed(async () => {
    const g = await asignacionesService.quitarBotiquinGasto(asignacionId, lineaId);
    if (vivo.current) setGasto(g);
    if (conMedicacion) cargarMedicacion();
  }), [asignacionId, conMedicacion, cargarMedicacion]);

  const descartar = useCallback((clienteId) => descartarDeCola(userId, clienteId), [userId]);

  return {
    gasto, estado, pendientes, medicacion, tandas: gasto?.tandas || [],
    cargar, cargarMedicacion, guardarTanda, reintentar, corregirTexto, quitarLinea, quitarLineaBotiquin, descartar,
  };
}
