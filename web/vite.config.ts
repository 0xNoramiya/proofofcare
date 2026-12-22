import { defineConfig } from "vite";
import { landing } from "./src/landing.ts";

// A public origin is optional. Local previews must not advertise a made-up host.
const origin = process.env.PUBLIC_SITE_ORIGIN ? new URL(process.env.PUBLIC_SITE_ORIGIN).origin : "";

export default defineConfig({
  plugins: [
    {
      name: "public-page",
      transformIndexHtml: {
        order: "pre",
        handler: (html) =>
          html
            .replace("<!--public-page-->", () => landing("en"))
            .replace('content="/art/share.jpg"', () => `content="${origin}/art/share.jpg"`),
      },
    },
  ],
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
  preview: { proxy: {} },
});
