/**
 * Bundles src/main.ts into one offline file (build/haunt-bundle.<8hex>.js), points index.html at it and stamps sw.js.
 * The work is shared: see packages/transports/scripts/build-app.mjs.
 * Run: node build.mjs   (or pnpm --filter @ouija/haunt-transport build)
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../../packages/transports/scripts/build-app.mjs";

await buildApp({
  appDir: dirname(fileURLToPath(import.meta.url)),
  bundleName: "haunt-bundle",
  tag: "HAUNT",
  label: "haunt",
  entry: "src/main.ts",
  vendor: ["qrcode.js", "jsQR.js", "README.md"],
});
