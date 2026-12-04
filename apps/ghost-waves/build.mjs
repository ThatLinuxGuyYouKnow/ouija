/**
 * Bundles src/app/main.ts into one offline file (build/ghost-waves.<8hex>.js), points index.html at it and stamps sw.js.
 * The work is shared: see packages/transports/scripts/build-app.mjs.
 * Run: node build.mjs   (or pnpm --filter @ouija/ghost-waves build)
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../../packages/transports/scripts/build-app.mjs";

await buildApp({
  appDir: dirname(fileURLToPath(import.meta.url)),
  bundleName: "ghost-waves",
  tag: "GW",
  label: "ghost-waves",
});
