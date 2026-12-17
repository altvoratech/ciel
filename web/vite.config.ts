import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Uma origem só: `vite build --watch` grava em web/dist e o ciel-server serve
// o resultado em 127.0.0.1, com as mesmas regras de Host/Origin da produção.
export default defineConfig({
  root: "client",
  base: "/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2022",
    // Nenhum script inline, compatível com `script-src 'self'`.
    modulePreload: { polyfill: false },
  },
  test: {
    environment: "happy-dom",
    include: ["app/**/*.test.tsx"],
    setupFiles: ["app/test-setup.ts"],
    restoreMocks: true,
  },
});
