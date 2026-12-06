import { useEffect, useState } from 'react';
import {
  appDesactualizada, recargarConVersionNueva, EVENTO_APP_DESACTUALIZADA,
} from '../../utils/appDesactualizada.js';

/**
 * Pantalla «Hay una versión nueva» cuando el backend contesta 426
 * APP_DESACTUALIZADA (utils/appDesactualizada.js). Tapa la app porque con la
 * versión vieja ninguna petición va a salir; no cierra la sesión. Normalmente
 * no llega a verse mucho: el SW encuentra la versión nueva y `SWUpdater`
 * recarga solo.
 */
export default function AvisoAppDesactualizada() {
  const [visible, setVisible] = useState(appDesactualizada);
  const [recargando, setRecargando] = useState(false);

  useEffect(() => {
    const mostrar = () => setVisible(true);
    window.addEventListener(EVENTO_APP_DESACTUALIZADA, mostrar);
    // Por si el 426 llegó antes de montar el componente
    if (appDesactualizada()) setVisible(true);
    return () => window.removeEventListener(EVENTO_APP_DESACTUALIZADA, mostrar);
  }, []);

  if (!visible) return null;

  const recargar = () => {
    setRecargando(true);
    recargarConVersionNueva();
  };

  return (
    <div
      role="alertdialog"
      aria-labelledby="aviso-version-titulo"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 pt-[var(--safe-top)]"
    >
      <div className="w-full max-w-sm rounded-xl bg-superficie p-6 text-center shadow-xl">
        <h2 id="aviso-version-titulo" className="text-lg font-semibold text-gray-900">
          Hay una versión nueva de la app
        </h2>
        <p className="mt-2 text-sm text-gray-600">
          Esta versión ya no es compatible. Recarga para seguir; no se cierra la sesión.
        </p>
        <button type="button" className="btn-primary mt-5 w-full" onClick={recargar} disabled={recargando}>
          {recargando ? 'Recargando…' : 'Recargar'}
        </button>
      </div>
    </div>
  );
}
