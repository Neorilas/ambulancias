// Montaje común de la ficha del vehículo (VehicleHistory) para sus tests por
// pestaña. Los `vi.mock` de los servicios van en cada test (se elevan por fichero).
import React from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { NotificationProvider } from '../../context/NotificationContext.jsx';
import { AuthProvider } from '../../context/AuthContext.jsx';
import { FeaturesProvider } from '../../context/FeaturesContext.jsx';
import VehicleHistory from '../../pages/vehicles/VehicleHistory.jsx';
import { Avisos, Donde } from './montar.jsx';

export const VEHICULO = {
  id: 7, matricula: '1234BCD', alias: 'Ambulancia 3',
  kilometros_actuales: 120000, fecha_matriculacion: '2019-01-10',
  fecha_itv: '2026-01-10', fecha_its: '2026-03-01',
  fecha_tarjeta_transporte: '2027-01-01', fecha_ultimo_servicio: '2026-09-01',
  images: [],
  asignaciones: { total: 12, activa: null },
};

export function montarFicha(entradas = ['/vehiculos/7']) {
  return render(
    <NotificationProvider>
      <AuthProvider>
        <FeaturesProvider>
          <MemoryRouter initialEntries={entradas} initialIndex={entradas.length - 1}>
            <Routes>
              <Route path="/vehiculos" element={<p>listado de vehículos</p>} />
              <Route path="/vehiculos/:id" element={<VehicleHistory />} />
              <Route path="/vehiculos/:id/historial" element={<VehicleHistory />} />
            </Routes>
            <Donde />
          </MemoryRouter>
        </FeaturesProvider>
      </AuthProvider>
      <Avisos />
    </NotificationProvider>
  );
}
