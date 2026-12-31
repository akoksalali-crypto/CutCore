import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1430,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const p = id.replace(/\\/g, "/");
          if (!p.includes("/node_modules/")) return;
          if (p.includes("/node_modules/konva/") || p.includes("/node_modules/react-konva/")) {
            return "vendor-konva";
          }
          if (p.includes("/node_modules/lucide-react/")) return "vendor-icons";
          if (
            p.includes("/node_modules/react/") ||
            p.includes("/node_modules/react-dom/") ||
            p.includes("/node_modules/scheduler/") ||
            p.includes("/node_modules/zustand/")
          ) {
            return "vendor-react";
          }
        },
      },
    },
  },
});
