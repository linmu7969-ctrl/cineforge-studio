import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const fromRoot = filename => fileURLToPath(new URL(filename, import.meta.url));

export default defineConfig({
  base: '/',
  resolve: {
    alias: {
      '@': fromRoot('./src'),
      'next/image': fromRoot('./src/lib/CanvasImage.tsx'),
      'next/link': fromRoot('./src/lib/CanvasLink.tsx'),
      'next/navigation': fromRoot('./src/lib/canvasNavigation.ts'),
    },
  },
  build: { target: 'es2022' },
});
