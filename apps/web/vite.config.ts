import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  resolve: {
    alias:
      mode === "e2e"
        ? [
            {
              find: "./ask-penge/AskPengeE2EEntry",
              replacement: fileURLToPath(
                new URL("./src/ask-penge/AskPengeE2EHarness.tsx", import.meta.url),
              ),
            },
          ]
        : [],
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/ask/api": {
        target: `http://127.0.0.1:${process.env.PENGE_CHAT_HTTP_PORT ?? "3000"}`,
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/ask\/api/, "") || "/",
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Keep the charting engine and framework in cacheable vendor chunks.
        manualChunks(id) {
          if (id.includes("node_modules/echarts")) {
            return "echarts";
          }
          if (
            id.includes("node_modules/react") ||
            id.includes("node_modules/react-dom") ||
            id.includes("node_modules/react-router") ||
            id.includes("node_modules/@tanstack/react-query")
          ) {
            return "react";
          }
          return undefined;
        },
      },
    },
  },
}));
