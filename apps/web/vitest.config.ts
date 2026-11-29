import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

// Config vitest de l'app web. Tests unitaires des modules purs (schémas zod miroir des DTO) et de quelques
// composants rendus en HTML statique par react-dom/server, sans DOM ni Testing Library (environnement node).
// Les interactions restent couvertes par les UAT Playwright. Alias alignés sur vite.config.ts.
export default defineConfig({
  test: {
    name: "web",
    environment: "node",
    include: ["src/**/*.spec.ts", "src/**/*.spec.tsx"],
    setupFiles: ["./src/test-setup.ts"],
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
      "@kessel/shared": resolve(__dirname, "../../packages/shared/src/index.ts"),
    },
  },
});
