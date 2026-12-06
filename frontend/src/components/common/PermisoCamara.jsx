/**
 * components/common/PermisoCamara.jsx
 * «Cámara de este dispositivo» en el perfil: si la app puede usar la cámara y,
 * si no, cómo arreglarlo.
 *
 * Estados:
 *   cargando     · consultando
 *   granted      · permitida
 *   prompt       · sin decidir: el botón saca el aviso del navegador
 *   denied       · bloqueada: solo la desbloquea el usuario (pasos en pantalla)
 *   desconocido  · el navegador no deja consultarlo (Firefox, Safari antiguo);
 *                  probar la cámara es lo que da la respuesta
 *   sin-camara   · el dispositivo no tiene
 *
 * No toca el backend: habla del dispositivo, así que se enseña también
 * impersonando.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { estadoCamara, vigilarCamara, pedirCamara, navegadorActual } from '../../utils/permisos.js';
import PasosDesbloqueoCamara from './PasosDesbloqueoCamara.jsx';

const CHIP = {
  granted:      ['green', 'Permitida'],
  prompt:       ['gray',  'Sin decidir'],
  denied:       ['red',   'Bloqueada'],
  desconocido:  ['gray',  'Sin comprobar'],
  'sin-camara': ['gray',  'Sin cámara'],
};

export default function PermisoCamara() {
  const [estado,  setEstado]  = useState('cargando');
  const [ocupado, setOcupado] = useState(false);
  const [aviso,   setAviso]   = useState(null);

  const revisar = useCallback(async () => {
    const e = await estadoCamara();
    // Lo ya averiguado probando la cámara (Firefox, Safari antiguo) no lo
    // deshace una consulta que no lo sabe.
    setEstado((prev) => (prev !== 'cargando' && e === 'desconocido' ? prev : e));
  }, []);

  useEffect(() => {
    revisar();
    return vigilarCamara(revisar);
  }, [revisar]);

  const probar = async () => {
    setOcupado(true);
    setAviso(null);
    const r = await pedirCamara();
    setOcupado(false);
    if (r === 'error') {
      setAviso('No se ha podido abrir la cámara. Si otra app la está usando, ciérrala y vuelve a probar.');
      return;
    }
    setEstado(r);
  };

  const comprobar = async () => {
    setOcupado(true);
    setAviso(null);
    const e = await estadoCamara();
    // Si la consulta no lo sabe, se pregunta a la cámara.
    const r = e === 'desconocido' ? await pedirCamara() : e;
    setOcupado(false);
    if (r === 'denied') setAviso('Sigue bloqueada. Revisa los pasos de arriba; a veces hace falta recargar la página.');
    if (r !== 'error') setEstado(r);
  };

  const chip = CHIP[estado];

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="text-[15px] font-semibold text-neutral-900">Cámara de este dispositivo</h2>
          <p className="text-[12.5px] text-neutral-500 mt-0.5">
            La app la necesita para las fotos del vehículo al iniciar y al terminar un servicio.
          </p>
        </div>
        {chip && <span className={`badge-${chip[0]}`}>{chip[1]}</span>}
      </div>

      {estado === 'cargando' && (
        <p className="text-[13.5px] text-neutral-500">Comprobando…</p>
      )}

      {estado === 'granted' && (
        <p className="text-[13.5px] text-neutral-600">La app puede usar la cámara para las fotos.</p>
      )}

      {estado === 'prompt' && (
        <div className="space-y-3">
          <p className="text-[13.5px] text-neutral-600">
            Todavía no has dado permiso. Al pulsar el botón, el móvil te preguntará:
            elige <span className="font-medium text-neutral-800">Permitir</span>.
          </p>
          <button className="btn-primary btn-full sm:w-auto" onClick={probar} disabled={ocupado}>
            {ocupado ? 'Esperando respuesta…' : 'Permitir cámara'}
          </button>
        </div>
      )}

      {estado === 'desconocido' && (
        <div className="space-y-3">
          <p className="text-[13.5px] text-neutral-600">
            Este navegador no deja consultarlo. Prueba la cámara para saber si funciona;
            si el móvil pregunta, elige <span className="font-medium text-neutral-800">Permitir</span>.
          </p>
          <button className="btn-secondary" onClick={probar} disabled={ocupado}>
            {ocupado ? 'Probando…' : 'Probar la cámara'}
          </button>
        </div>
      )}

      {estado === 'denied' && (
        <div className="space-y-3">
          <p className="text-[13.5px] text-neutral-600">
            La cámara está bloqueada para esta app, así que no podrás hacer las fotos.
            La app no puede desbloquearla sola: tienes que hacerlo tú así.
          </p>
          <PasosDesbloqueoCamara navegador={navegadorActual()} />
          <div className="flex flex-col sm:flex-row gap-2">
            <button className="btn-primary" onClick={comprobar} disabled={ocupado}>
              {ocupado ? 'Comprobando…' : 'Ya lo he cambiado, comprobar'}
            </button>
            <button className="btn-secondary" onClick={() => window.location.reload()}>
              Recargar la página
            </button>
          </div>
        </div>
      )}

      {estado === 'sin-camara' && (
        <p className="text-[13.5px] text-neutral-600">Este dispositivo no tiene cámara.</p>
      )}

      {aviso && <p className="text-[13px] text-red-700 mt-3">{aviso}</p>}
    </section>
  );
}
