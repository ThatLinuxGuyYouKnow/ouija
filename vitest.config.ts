import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const p = (s: string) => fileURLToPath(new URL(s, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@seance/core": p("./packages/core/src/index.ts"),
      "@seance/sync": p("./packages/sync/src/index.ts"),
      "@seance/transports": p("./packages/transports/src/index.ts"),
    },
  },
  test: { include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"] },
});
