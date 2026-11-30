import React, { useEffect } from 'react';
import { DIRECCION_NUEVA, darDeBajaServiceWorker } from '../../utils/direccionAntigua.js';

/**
 * Lo único que enseña la app en su dirección antigua (vapss.net/app/): no deja
 * entrar y manda a app.vapss.net. Ver utils/direccionAntigua.js.
 */
export default function AvisoNuevaDireccion() {
  useEffect(() => { darDeBajaServiceWorker(); }, []);

  return (
    <div className="min-h-dvh flex flex-col items-center justify-center bg-primary-600 pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))] pt-[max(1rem,var(--safe-top))] pb-[max(1rem,var(--safe-bottom))]">
      <img
        src={`${import.meta.env.BASE_URL}logo-vapss.svg`}
        alt="VAPSS"
        className="h-16 mx-auto mb-6 object-contain brightness-0 invert drop-shadow-lg"
      />
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl p-6 animate-slide-up" role="alert">
        <h1 className="text-xl font-semibold text-neutral-900 mb-3 text-center">
          La app ha cambiado de dirección
        </h1>
        <p className="text-sm text-neutral-700 text-center mb-5">
          Esta versión ya no funciona. Tienes que descargar la nueva desde{' '}
          <strong className="font-mono">app.vapss.net</strong>.
        </p>
        <a href={DIRECCION_NUEVA} className="btn-primary btn-full">
          Abrir app.vapss.net
        </a>
        <ol className="mt-5 space-y-2 text-sm text-neutral-700 list-decimal pl-5">
          <li>Entra con tu mismo usuario y contraseña.</li>
          <li>Instálala en la pantalla de inicio del móvil.</li>
          <li>Activa los avisos en tu perfil.</li>
          <li>Después puedes borrar la app antigua.</li>
        </ol>
      </div>
    </div>
  );
}
