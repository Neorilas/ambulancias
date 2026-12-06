/**
 * components/common/PasosDesbloqueoCamara.jsx
 * Los pasos para quitar el bloqueo de la cámara, según el navegador.
 *
 * Solo instrucciones: la app no puede cambiar el permiso ella misma
 * (utils/permisos.js). Se usa en el perfil (PermisoCamara) y en la pantalla de
 * error de la cámara (CameraCapture), que es negra: de ahí `oscuro`.
 */

import React from 'react';

const HOST = typeof window !== 'undefined' ? window.location.host : 'app.vapss.net';

export default function PasosDesbloqueoCamara({ navegador, oscuro = false }) {
  const texto  = oscuro ? 'text-white/75' : 'text-neutral-500';
  const fuerte = oscuro ? 'font-medium text-white' : 'font-medium text-neutral-700';
  const titulo = oscuro ? 'text-[12.5px] font-medium text-white' : 'text-[12.5px] font-medium text-neutral-700';
  const lista  = `text-[12.5px] ${texto} list-decimal pl-5 space-y-1 mt-1 text-left`;
  const B = ({ children }) => <span className={fuerte}>{children}</span>;

  if (navegador === 'ios') {
    return (
      <div className="space-y-3 text-left">
        <div>
          <p className={titulo}>En el iPhone</p>
          <ol className={lista}>
            <li>Abre los <B>Ajustes</B> del iPhone.</li>
            <li>Entra en <B>Apps</B> → <B>Safari</B> (en iOS antiguos, Safari está directamente en Ajustes).</li>
            <li>Baja hasta <B>Cámara</B> y elige <B>Preguntar</B> o <B>Permitir</B>.</li>
            <li>Vuelve a la app y pulsa <B>Reintentar</B>.</li>
          </ol>
        </div>
        <p className={`text-[12.5px] ${texto}`}>
          Desde Safari también se puede: toca <B>aA</B> junto a la dirección → <B>Ajustes del sitio web</B> → <B>Cámara</B> → <B>Permitir</B>.
        </p>
      </div>
    );
  }

  const samsung  = navegador === 'samsung';
  const nombre   = samsung ? 'Samsung Internet' : 'Chrome';

  return (
    <div className="space-y-3 text-left">
      <div>
        <p className={titulo}>1. Dar permiso a la web</p>
        <ol className={lista}>
          <li>Abre <B>{nombre}</B> y entra en <B>{HOST}</B>.</li>
          {samsung ? (
            <li>Toca el menú <B>☰</B> → <B>Ajustes</B> → <B>Sitios y descargas</B> → <B>Permisos de sitios</B> → <B>Cámara</B>.</li>
          ) : (
            <li>Toca el icono a la izquierda de la dirección (un candado o unas rayitas) → <B>Permisos</B>.</li>
          )}
          <li>En <B>Cámara</B>, elige <B>Permitir</B>.</li>
          <li>Vuelve a la app y pulsa <B>Reintentar</B>.</li>
        </ol>
        {!samsung && (
          <p className={`text-[12.5px] ${texto} mt-1.5`}>
            Si no sale «Cámara»: menú <B>⋮</B> → <B>Configuración</B> → <B>Configuración de sitios</B> → <B>Cámara</B> → toca <B>{HOST}</B> → <B>Permitir</B>.
          </p>
        )}
      </div>
      <div>
        <p className={titulo}>2. Si sigue sin ir, dar permiso a {nombre}</p>
        <ol className={lista}>
          <li>Abre los <B>Ajustes</B> del teléfono → <B>Aplicaciones</B> → <B>{nombre}</B>.</li>
          <li><B>Permisos</B> → <B>Cámara</B> → <B>Permitir solo mientras se usa la app</B>.</li>
        </ol>
      </div>
      <p className={`text-[12.5px] ${texto}`}>
        Si usas la app desde el icono de la pantalla de inicio, vale igual: usa los permisos de {nombre}.
        {navegador === 'otro' && ' Si usas otro navegador, los pasos son parecidos en sus ajustes de sitios.'}
      </p>
    </div>
  );
}
