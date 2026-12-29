import { configDefaults, defineConfig } from 'vitest/config';

const installed = 'src/installed.spec.ts';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/e2e/asyncapi-e2e',
  test: {
    watch: false,
    globals: true,
    environment: 'node',
    reporters: ['default'],
    // The installation suite runs many nested Nx commands. Give it the
    // runner before the compatibility fixtures start their own workspaces.
    projects: [
      {
        extends: true,
        test: {
          name: 'asyncapi-e2e:installed',
          include: [installed],
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'asyncapi-e2e',
          include: [
            '{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
          ],
          exclude: [...configDefaults.exclude, installed],
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
}));
