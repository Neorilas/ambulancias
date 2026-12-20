import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Versión que enseña la app en el pie del menú. Sale de package.json y se
 * sube a mano en el mismo commit que el cambio, según su tamaño (regla en
 * CLAUDE.md → «Versión»): feature gorda → mayor, implementación pequeña →
 * menor, fix → parche.
 */
const VERSION = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')).version;

/**
 * Sustituye los marcadores __BASE_PATH__ del .htaccess que Vite copia de
 * public/ a dist/.
 *
 * PRE y producción comparten hosting y se distinguen solo por la carpeta
 * (/app-pre/ y /app/). El .htaccess lleva esa ruta dentro dos veces
 * —RewriteBase y Service-Worker-Allowed— y si no coincide con la carpeta real
 * se rompen el fallback de la SPA y el alcance del service worker.
 *
 * Va como plugin y no como script de postbuild a propósito: aquí el valor de
 * `base` es el que Vite ha usado de verdad. Un script aparte tendría que
 * adivinarlo desde process.env, donde Vite no lo publica.
 *
 * También rellena la API en la CSP (__API_ORIGIN__ y __API_URL__). Con una
 * VITE_API_URL relativa (dev) el origen queda vacío y la CSP se queda en
 * 'self', que es lo correcto: la API va por el mismo origen.
 */
function htaccessConBase(base, apiUrl) {
  let apiOrigin = '';
  try { apiOrigin = new URL(apiUrl).origin; } catch { /* relativa: mismo origen */ }
  const apiBase = (apiUrl || '/api/v1').replace(/\/+$/, '');
  // La carpeta de salida real (la de config.build.outDir, por si se pasa
  // --outDir).
  let outDir = resolve(process.cwd(), 'dist');
  return {
    name: 'htaccess-con-base',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const destino = resolve(outDir, '.htaccess');
      if (!existsSync(destino)) {
        this.error('No se ha generado dist/.htaccess (¿sigue en public/?)');
      }
      const contenido = readFileSync(destino, 'utf8')
        .replaceAll('__BASE_PATH__', base)
        .replaceAll('__API_ORIGIN__', apiOrigin)
        .replaceAll('__API_URL__', apiBase);
      if (/__(BASE_PATH|API_ORIGIN|API_URL)__/.test(contenido)) {
        this.error('Han quedado marcadores sin sustituir en el .htaccess');
      }
      writeFileSync(destino, contenido, 'utf8');
      this.info(`.htaccess generado para base "${base}"`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env  = loadEnv(mode, process.cwd(), '');
  const BASE    = env.VITE_BASE_PATH || '/';
  const APP_ENV = env.VITE_APP_ENV    || 'produccion';
  const ES_PRE  = APP_ENV === 'pre';

  // PRE y PRODUCCIÓN comparten el dominio vapss.net y se distinguen solo por
  // la carpeta (/app-pre/ y /app/). Cambiar el nombre y el color del manifest
  // hace que se instalen como dos apps distintas en el móvil del técnico y que
  // no haya forma de confundirlas.
  const NOMBRE      = ES_PRE ? 'VAPSS PRE · Operaciones' : 'VAPSS · Gestión Operaciones';
  const NOMBRE_CORT = ES_PRE ? 'VAPSS PRE'               : 'VAPSS';
  const COLOR_TEMA  = ES_PRE ? '#b45309'                 : '#2563eb';

  return {
    base: BASE,
    // Lo lee src/utils/version.js; ver VERSION arriba.
    define: {
      __APP_VERSION__: JSON.stringify(VERSION),
    },
    plugins: [
      react(),
      htaccessConBase(BASE, env.VITE_API_URL),
      VitePWA({
        registerType:   'autoUpdate',
        includeAssets:  ['favicon.ico', 'apple-touch-icon.png', 'masked-icon.svg'],
        // Los avisos push necesitan handlers `push` y `notificationclick`, y
        // eso no se declara en configuración: hay que escribir el service
        // worker. Por eso esto ya no es `generateSW`. El precio es que lo que
        // el plugin añadía solo (skipWaiting, clientsClaim, el fallback de la
        // SPA, cleanupOutdatedCaches y las dos reglas de runtimeCaching) pasa
        // a estar en src/sw.js, que es quien manda ahora.
        strategies: 'injectManifest',
        srcDir:     'src',
        filename:   'sw.js',
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          // TensorFlow (chunk `deteccion`) solo lo necesita quien abre la
          // cámara para fotos exteriores. Precacheado, lo bajaría TODO el que
          // instala o actualiza la app. Lo cachea src/sw.js en el primer uso.
          // Postulantes (CV de rrhh@) igual que Facturas: solo administración.
          // Su vista previa de CV carga pdf.js con import() al pulsar «Ver CV»:
          // la librería sale como `pdf-<hash>.js` (ya cubierto por `**/pdf-*.js`,
          // que nombra el chunk de jsPDF; ojo, el nombre sale del fichero
          // pdf.mjs de pdfjs-dist) y el worker como `pdf.worker.min-*.mjs` (no
          // entra en globPatterns) más un puente `pdf.worker.min-*.js` de 70
          // bytes con su URL, que sí hay que ignorar.
          // Facturas (lazy en App.jsx) es solo de administración: que no la
          // baje al móvil el resto de la plantilla; ni su popup de subida
          // (`SubirFactura-*`, lazy también desde la ficha del vehículo para
          // las facturas de mantenimiento). Lo mismo el PDF de
          // Informes (chunks `pdf-*`, ~800 kB con lo que jsPDF carga por su
          // cuenta): solo lo usa quien lo descarga.
          globIgnores:  ['**/deteccion-*.js', '**/Facturas-*.js', '**/Postulantes-*.js', '**/Almacen-*.js', '**/Reposicion-*.js', '**/Botiquines-*.js', '**/BotiquinDetalle-*.js', '**/SubirFactura-*.js', '**/pdf-*.js', '**/pdf.worker*', '**/pdfInformeTecnico-*.js', '**/Presupuesto*-*.js', '**/pdfPresupuesto-*.js'],
        },
        devOptions: {
          enabled: true,   // habilitar SW en desarrollo para testing
          // El SW de src/ usa imports ESM. En `generateSW` el plugin servía un
          // SW clásico; aquí hay que pedir 'module' o el navegador no lo carga
          // en `npm run dev`.
          type:    'module',
        },
        manifest: {
          name:             NOMBRE,
          short_name:       NOMBRE_CORT,
          description:      'Sistema interno de operaciones · V.A.P Servicios Sanitarios',
          theme_color:      COLOR_TEMA,
          background_color: '#ffffff',
          display:          'standalone',
          orientation:      'any',
          start_url:        `${BASE}`,
          scope:            `${BASE}`,
          lang:             'es',
          categories:       ['medical', 'business'],
          icons: [
            { src: `${BASE}icons/icon-72x72.png`,   sizes: '72x72',   type: 'image/png' },
            { src: `${BASE}icons/icon-96x96.png`,   sizes: '96x96',   type: 'image/png' },
            { src: `${BASE}icons/icon-128x128.png`, sizes: '128x128', type: 'image/png' },
            { src: `${BASE}icons/icon-144x144.png`, sizes: '144x144', type: 'image/png' },
            { src: `${BASE}icons/icon-152x152.png`, sizes: '152x152', type: 'image/png' },
            { src: `${BASE}icons/icon-192x192.png`, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
            { src: `${BASE}icons/icon-384x384.png`, sizes: '384x384', type: 'image/png' },
            { src: `${BASE}icons/icon-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
          ],
          shortcuts: [
            {
              name:       'Mis Trabajos',
              short_name: 'Mis Trabajos',
              url:        `${BASE}mis-trabajos`,
              icons:      [{ src: `${BASE}icons/icon-96x96.png`, sizes: '96x96' }],
            },
          ],
        },
      }),
    ],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target:    'http://localhost:3001',
          changeOrigin: true,
        },
        '/uploads': {
          target:    'http://localhost:3001',
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir:     'dist',
      sourcemap:  false,
      rollupOptions: {
        output: {
          // El PDF de Informes (jsPDF y lo que él carga con import():
          // html2canvas, DOMPurify, canvg) sale con prefijo `pdf-` para
          // dejarlo fuera del precache (arriba). NO va en manualChunks: ahí
          // se lleva también módulos que comparte con la app y el `index` lo
          // importaba de forma estática, o sea, para todos.
          chunkFileNames: (chunk) => (
            chunk.moduleIds.some(id => /node_modules\/(jspdf|jspdf-autotable|html2canvas|dompurify|canvg)\//.test(id))
              ? 'assets/pdf-[name]-[hash].js'
              : 'assets/[name]-[hash].js'
          ),
          manualChunks: {
            vendor:    ['react', 'react-dom', 'react-router-dom'],
            utils:     ['axios', 'date-fns'],
            // Leaflet solo lo usa /flota (superadmin), pero el precache del
            // PWA se lo lleva igual porque `globPatterns` coge todos los .js.
            // En chunk aparte al menos no se reinvalida en el navegador cada
            // vez que se toca código de la app, que son ~43 kB gzip.
            mapa:      ['leaflet'],
            // Detector de encuadre de CameraCapture; solo se carga con import()
            // dinámico. Nombre fijo para poder excluirlo del precache (arriba).
            deteccion: [
              '@tensorflow/tfjs-core',
              '@tensorflow/tfjs-converter',
              '@tensorflow/tfjs-backend-webgl',
              '@tensorflow/tfjs-backend-cpu',
              '@tensorflow-models/coco-ssd',
            ],
          },
        },
      },
    },
  };
});
