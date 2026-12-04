import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const p = (s: string) => fileURLToPath(new URL(s, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@ouija/core": p("./packages/core/src/index.ts"),
      "@ouija/sync": p("./packages/sync/src/index.ts"),
      "@ouija/transports": p("./packages/transports/src/index.ts"),
    },
  },
  test: { include: ["packages/*/test/**/*.test.ts", "examples/*/test/**/*.test.ts", "template/test/**/*.test.ts"] },
});
