/**
 * Bundles src/app/main.ts into one offline file (build/template.<8hex>.js), points index.html at it and stamps sw.js.
 * The work is shared: see packages/transports/scripts/build-app.mjs.
 * Run: node build.mjs   (or pnpm --filter @ouija/template build)
 * Copied to examples/<name>/? Change the import below to "../../packages/...", and rename bundleName and tag.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "../packages/transports/scripts/build-app.mjs";

await buildApp({
  appDir: dirname(fileURLToPath(import.meta.url)),
  bundleName: "template",
  tag: "TP",
  label: "template",
});
