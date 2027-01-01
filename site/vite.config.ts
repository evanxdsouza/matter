import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@matter/protocol": here("../packages/protocol/src/index.ts"),
      "@matter/runtime": here("../packages/runtime/src/index.ts"),
    },
    // live.html runs the desktop app's own source. A deploy installs only the site's packages, so
    // the app's imports have to resolve here and not in the workspace's node_modules.
    dedupe: ["react", "react-dom", "@xyflow/react", "@tauri-apps/api", "pdfjs-dist", "@cfworker/json-schema", "quickjs-emscripten-core", "@jitl/quickjs-singlefile-mjs-release-sync"],
  },
  build: { rollupOptions: { input: [here("index.html"), here("live.html")] } },
});
