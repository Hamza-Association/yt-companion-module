import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));

// Dev server proxies /api, /docs, /guide and /theme (the doc sites' shared look) to the Express
// backend: :8080 unless API_ORIGIN names another (e.g. API_ORIGIN=http://localhost:18081 for the
// fake-YouTube dev server).
const api = process.env.API_ORIGIN ?? "http://localhost:8080";
const ws = api.replace(/^http/, "ws");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // shadcn/ui's documented Vite setup: `@/` is `src/`. Mirrored in tsconfig.json and in the
    // root vitest.config.ts, so the tests resolve the same imports.
    alias: { "@": path.resolve(here, "./src") },
  },
  server: {
    port: 5173,
    proxy: {
      // WebSocket push must be listed before "/api" and flagged ws:true so the upgrade is
      // forwarded rather than swallowed by the HTTP proxy.
      "/api/dashboard/ws": { target: ws, ws: true },
      "/api/feedback/ws": { target: ws, ws: true },
      "/api": api,
      "/docs": api,
      "/guide": api,
      "/theme": api,
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // Pages are split by route (app/routes.tsx). The libraries every page shares are split
        // here, by package, so no one chunk carries them all (rollupjs.org, output.manualChunks).
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) return "react";
          if (/node_modules\/(radix-ui|@radix-ui)\//.test(id)) return "radix";
          if (/node_modules\/zod\//.test(id)) return "zod";
          return undefined;
        },
      },
    },
  },
});
