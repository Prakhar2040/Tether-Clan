import { defineConfig } from 'vitest/config'

/* Only the runner's own tests. The dashboard (bots/dashboard) and the Lovable UI (bots/ui)
   are separate packages with their own dependencies and their own test commands; without
   this, `vitest run` here walks into them and fails to load their files. */
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'dashboard/**', 'ui/**'],
  },
})
