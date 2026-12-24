import React, { useState } from 'react';
import ConfirmDialog from '../common/ConfirmDialog.jsx';

/**
 * «Continuar sin fotos» (v77), de los dos asistentes: botón y aviso que hay que
 * confirmar. Quién lo ve lo dice el backend (`puede_omitir_fotos`: el permiso
 * yendo en la asignación, o un trabajo con fotos opcionales) y lo vuelve a
 * exigir al guardar. No es el atajo de fotos de prueba de local
 * (`CameraCapture`).
 *
 * Props: momento ('inicio' | 'fin'), ocupado, onConfirmar() → true/false (con
 * false el aviso sigue abierto para reintentar).
 */
export default function OmitirFotos({ onConfirmar, momento, ocupado = false }) {
  const [abierto, setAbierto] = useState(false);

  const confirmar = async () => {
    if (await onConfirmar()) setAbierto(false);
  };

  return (
    <>
      <button type="button" onClick={() => setAbierto(true)} className="btn-secondary w-full">
        Continuar sin fotos
      </button>
      <ConfirmDialog
        isOpen={abierto}
        onClose={() => setAbierto(false)}
        onConfirm={confirmar}
        title="¿Continuar sin fotos?"
        message={`Vas a saltarte las fotos del vehículo al ${momento === 'fin' ? 'finalizar' : 'iniciar'} la asignación. `
          + 'No quedará constancia de su estado y se guardará que las has omitido tú.'}
        confirmText="Sí, continuar sin fotos"
        cancelText="Volver"
        loading={ocupado}
      />
    </>
  );
}
