import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
// Fuentes servidas desde la propia app (T6 hardening): nada sale a Google Fonts,
// van en el precache y se ven sin conexión. Solo subconjunto latino y los pesos
// que se usan; añadir un peso = importar su latin-NNN.css aquí.
import '@fontsource/inter/latin-300.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import './index.css';
import { instalarReporteDeErrores } from './utils/reporteErrores.js';
import { instalarColaGasto } from './utils/colaGasto.js';
import { getItem } from './utils/sessionStorage.js';
import { aplicarTema, leerTema } from './utils/tema.js';
import { instalarRecargaPorChunkViejo } from './utils/appDesactualizada.js';

// Errores de JS, de red y de proxy → panel Errores del superadmin. Antes de
// montar React, para no perder un fallo del primer render.
instalarReporteDeErrores();
// Tandas de material gastado apuntadas sin red (v67): se mandan solas al volver
instalarColaGasto(() => {
  try { return JSON.parse(getItem('user') || 'null')?.id ?? null; } catch { return null; }
});

// Pantalla lazy con el hash de antes del último deploy → recargar con la
// versión nueva en vez de dejar la pantalla en blanco.
instalarRecargaPorChunkViejo();

// Tema guardado en este dispositivo, antes del primer render: mientras carga
// se ve el splash, así que no hay parpadeo del tema claro.
aplicarTema(leerTema());

// Capturar beforeinstallprompt ANTES de que React monte.
// El evento puede dispararse antes de que useEffect registre su listener.
window.__pwaInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__pwaInstallPrompt = e;
  // Notificar a cualquier listener que ya esté activo
  window.dispatchEvent(new Event('pwaPromptReady'));
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
