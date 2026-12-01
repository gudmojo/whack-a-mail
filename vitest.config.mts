import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.{ts,tsx}',
        'src/renderer/src/test-setup.ts',
        // Composition roots: wired together and exercised by the Playwright E2E suite instead.
        'src/main/index.ts',
        'src/main/labels/label-worker.ts',
        'src/preload/index.ts',
        'src/renderer/src/main.tsx',
      ],
    },
    projects: [
      {
        test: {
          name: 'main',
          environment: 'node',
          include: ['src/main/**/*.test.ts', 'src/shared/**/*.test.ts', 'test-support/**/*.test.ts'],
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'renderer',
          environment: 'jsdom',
          include: ['src/renderer/**/*.test.{ts,tsx}'],
          setupFiles: ['src/renderer/src/test-setup.ts'],
          // Stylesheets are not applied in jsdom, but `?raw` imports of them must still work.
          css: true,
        },
      },
    ],
  },
});
