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
          // Exact package names: a prefix match would also pull react-markdown, which
          // belongs to the lazily loaded Ask Penge route, into this eagerly loaded chunk.
          if (
            /node_modules\/(?:react|react-dom|react-is|react-router|react-transition-group|@tanstack\/react-query)\//.test(
              id,
            )
          ) {
            return "react";
          }
          return undefined;
        },
      },
    },
  },
}));
