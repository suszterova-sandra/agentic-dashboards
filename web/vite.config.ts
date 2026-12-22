import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// ../server.py (port 8769) holds the API token and proxies GoodData.
const backend = "http://127.0.0.1:8769";

export default defineConfig({
  // GitHub Pages serves the site from /<repo>/; the workflow sets VITE_BASE
  base: process.env.VITE_BASE || "/",
  plugins: [react()],
  server: {
    port: 5179,
    strictPort: true,
    proxy: { "/gd": backend, "/app": backend },
  },
  build: { chunkSizeWarningLimit: 12000 },
});
