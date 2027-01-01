import { defineConfig } from "vite-plus";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [solid(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/v1": {
        target: "http://127.0.0.1:9490",
        changeOrigin: false,
      },
      "/metrics": {
        target: "http://127.0.0.1:9490",
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "esnext",
    minify: true,
    cssMinify: true,
    sourcemap: false,
    reportCompressedSize: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "vendor-virtual", test: /node_modules\/@tanstack\/(solid-virtual|virtual-core)/ },
            { name: "vendor-db", test: /node_modules\/@tanstack\/db/ },
            { name: "vendor-router", test: /node_modules\/@tanstack\/(solid-router|router-core|history)/ },
            { name: "vendor-kobalte", test: /node_modules\/@kobalte/ },
            { name: "vendor-solid", test: /node_modules\/(solid-js|@solidjs)/ },
          ],
        },
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
  lint: {
    ignorePatterns: ["dist/**"],
    options: {
      denyWarnings: true,
    },
  },
});
