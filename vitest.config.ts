import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

// One test run for every package. The `@/` alias is the dashboard's import alias (the shadcn/ui
// convention, set in packages/web/vite.config.ts and tsconfig.json), so web tests resolve the same
// paths the build does. It matches `@/…` only, never a scoped package like `@app/shared`.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./packages/web/src", import.meta.url)) },
  },
  test: {
    // Vitest 4 excludes only node_modules and .git by default. These are the Vitest 2 defaults it
    // dropped (per its migration guide); without `dist` the compiled copies in
    // packages/shared/dist/*.test.js run a second time after `npm run build:shared`.
    exclude: [
      ...configDefaults.exclude,
      "**/dist/**",
      // Agent worktrees live under .claude/worktrees; a local run must not execute their tests.
      "**/.claude/**",
      "**/cypress/**",
      "**/.{idea,git,cache,output,temp}/**",
      "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
    ],
  },
});
