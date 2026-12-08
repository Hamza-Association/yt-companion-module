import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// One test run for every package. The only setting is the dashboard's `@/` import alias (the
// shadcn/ui convention, set in packages/web/vite.config.ts and tsconfig.json), so web tests resolve
// the same paths the build does. It matches `@/…` only, never a scoped package like `@app/shared`.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./packages/web/src", import.meta.url)) },
  },
});
