import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const katexCssPath = createRequire(
  realpathSync(
    path.resolve(
      import.meta.dirname,
      "node_modules/@streamdown/math/package.json",
    ),
  ),
).resolve("katex/dist/katex.min.css");

const apiTarget =
  process.env.OKF_API_URL ||
  process.env.API_URL ||
  process.env.VITE_API_PROXY_TARGET ||
  "http://127.0.0.1:3100";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      "katex/dist/katex.min.css": katexCssPath,
    },
  },
  server: {
    port: Number(process.env.PORT) || 5173,
    host: process.env.HOST || undefined,
    allowedHosts: true,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/mcp": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/health": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/openapi.json": {
        target: apiTarget,
        changeOrigin: true,
      },
      "/docs": {
        target: apiTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              tags: ["$initial"],
              priority: 30,
            },
            {
              name: "vendor-ui-sdk",
              test: /[\\/]node_modules[\\/]@ui-sdk[\\/]/,
              tags: ["$initial"],
              priority: 20,
            },
            {
              name: "vendor-query",
              test: /[\\/]node_modules[\\/]@tanstack[\\/]/,
              tags: ["$initial"],
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
