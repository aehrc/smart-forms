import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.tsx'],
    setupFiles: ['./test/setup.ts'],
    testTimeout: 40000,
    server: {
      deps: {
        // Externalised, the renderer fails in Node on its `import '@fontsource/inter'` (a .css
        // file). Inlined, Vite handles it.
        inline: [/@aehrc\//]
      }
    }
  }
});
