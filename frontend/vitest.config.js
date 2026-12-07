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
      // Suelo acordado (plan docs/planes/cobertura-frontend-90.md), no lo medido.
      // Todo el frontend cuenta, también pantallas y componentes. La CI mide
      // cobertura (`npm run test:coverage`) y para el deploy si baja. Bajarlo
      // para que pase un cambio no vale: el que añade una pantalla añade su test.
      thresholds: {
        statements: 90,
        branches: 80,
        functions: 90,
        lines: 90,
      },
    },
  },
});
