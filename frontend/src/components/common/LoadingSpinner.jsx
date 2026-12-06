import React from 'react';

export function PageLoading() {
  return (
    <div className="flex items-center justify-center py-20">
      <div className="flex flex-col items-center gap-3">
        <div className="w-10 h-10 spinner" />
        <p className="text-sm text-neutral-400">Cargando...</p>
      </div>
    </div>
  );
}
