import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Dev UI on 127.0.0.1:1420; /api goes to the local Bun server (server.ts, port 8787).
export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 1420,
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
