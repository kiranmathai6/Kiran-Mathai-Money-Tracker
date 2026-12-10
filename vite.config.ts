import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// base './' keeps asset paths relative so the app works on GitHub Pages
// (served from /<repo>/) as well as any other static host.
export default defineConfig({
  base: './',
  plugins: [preact()],
  build: { target: 'es2020', sourcemap: true },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
} as any);
