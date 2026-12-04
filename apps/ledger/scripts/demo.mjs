/**
 * Runs the scripted demo (claim, sync, ack, sync, tampering) over the simulated room.
 * Bundles src/demo.ts with esbuild into a temp file, then runs it.
 *   node scripts/demo.mjs [lossPercent] [seed]
 */
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
function loadEsbuild() {
  try {
    return createRequire(join(here, "package.json"))("esbuild");
  } catch {
    /* fall back to the pnpm store */
  }
  const store = join(here, "..", "..", "node_modules", ".pnpm");
  const hit = readdirSync(store).find((d) => d === "esbuild" || d.startsWith("esbuild@"));
  if (!hit) throw new Error("esbuild not found in the pnpm store");
  const p = join(store, hit, "node_modules", "esbuild");
  return createRequire(join(p, "package.json"))(p);
}
const pkgs = join(here, "..", "..", "packages");
const out = await loadEsbuild().build({
  entryPoints: [join(here, "src", "demo.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  write: false,
  alias: {
    "@ouija/core": join(pkgs, "core", "src", "index.ts"),
    "@ouija/sync": join(pkgs, "sync", "src", "index.ts"),
    "@ouija/transports": join(pkgs, "transports", "src", "index.ts"),
  },
  logLevel: "warning",
});
const file = join(mkdtempSync(join(tmpdir(), "ledger-demo-")), "demo.mjs");
writeFileSync(file, out.outputFiles[0].text);
const { runDemo } = await import(pathToFileURL(file).href);
const loss = process.argv[2] === undefined ? 0.2 : Number(process.argv[2]) / 100;
const result = await runDemo({ loss, seed: process.argv[3] === undefined ? 4 : Number(process.argv[3]), log: console.log });
console.log("\nSound time per sync (simulated room):");
for (const r of result.runs) console.log(`  ${r.label}: ${r.a.bytesSent + r.b.bytesSent} bytes, ${r.sounds} sounds, ${Math.round(r.seconds)} s`);
console.log(`  total: ${Math.round(result.runs.reduce((s, r) => s + r.seconds, 0))} s`);
