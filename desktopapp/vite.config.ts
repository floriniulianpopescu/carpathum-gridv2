import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Tauri expects a fixed dev port and serves the built files from dist/.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  // Desktop loads from local disk: one ~1.8 MB bundle (MapLibre + bundled coastline) is fine.
  build: { target: "es2022", outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 2500 },
  test: { environment: "jsdom", globals: false },
});
