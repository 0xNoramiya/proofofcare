import { defineConfig } from "vite";

// `npm run dev -w web` serves the UI with hot reload and proxies /api to the
// console server. The normal path (`make dev`) builds the UI and lets the
// server serve it on one origin, which is what WebAuthn needs.
export default defineConfig({
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
});
