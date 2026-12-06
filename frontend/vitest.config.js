import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Módulo virtual de vite-plugin-pwa: en vitest no existe (ver el stub)
      'virtual:pwa-register/react': fileURLToPath(new URL('./src/__tests__/stubs/pwa-register-react.js', import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/__tests__/setup.js'],
    include: ['src/__tests__/**/*.test.{js,jsx}'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx}'],
      exclude: [
        'src/__tests__/**',
        'src/main.jsx',
        // El service worker no se puede montar en jsdom: no hay `self`, ni
        // registration, ni PushEvent. Sus dos piezas con lógica de verdad
        // (leer el payload del push y componer la ruta del aviso) viven a
        // propósito en utils/swAvisos.js, que sí se prueba.
        'src/sw.js',
        'src/index.css',
      ],
      // Trinquete: sube con cada tanda del plan docs/planes/cobertura-frontend-90.md
      // hasta 90/90/90/80. Todo el frontend cuenta, también pantallas y componentes.
      thresholds: {
        statements: 77,
        branches: 71,
        functions: 73,
        lines: 78,
      },
    },
  },
});
