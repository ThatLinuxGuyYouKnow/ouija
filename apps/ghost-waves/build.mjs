/**
 * Bundles src/app/main.ts and the skeleton packages into build/ghost-waves.js, one file, no network.
 * Prefers an installed esbuild, else the copy vitest already pulled into the pnpm store.
 * Run: node build.mjs
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
function loadEsbuild() {
  try {
    return createRequire(join(here, "package.json"))("esbuild");
  } catch {
    /* fall back to the pnpm store */
  }
  const store = join(here, "..", "..", "node_modules", ".pnpm");
  const hit = readdirSync(store).find((d) => d === "esbuild" || d.startsWith("esbuild@"));
  if (!hit) throw new Error("esbuild not found: run `npx -y esbuild --version` once, then re-run.");
  const p = join(store, hit, "node_modules", "esbuild");
  return createRequire(join(p, "package.json"))(p);
}

const pkgs = join(here, "..", "..", "packages");
const result = await loadEsbuild().build({
  entryPoints: [join(here, "src", "app", "main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  write: false,
  alias: {
    "@ouija/core": join(pkgs, "core", "src", "index.ts"),
    "@ouija/sync": join(pkgs, "sync", "src", "index.ts"),
    "@ouija/transports": join(pkgs, "transports", "src", "index.ts"),
  },
  logLevel: "warning",
});
const js = result.outputFiles?.[0]?.text;
if (!js) throw new Error("build produced no output");
if (/https?:\/\//.test(js)) throw new Error("bundle must not contain remote URLs (offline guarantee)");
mkdirSync(join(here, "build"), { recursive: true });
writeFileSync(join(here, "build", "ghost-waves.js"), js);
console.log(`ghost-waves bundle: ${js.length} bytes`);
