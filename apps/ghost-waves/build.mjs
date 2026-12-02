/**
 * Bundles src/app/main.ts and the skeleton packages into one offline file named by content hash
 * (build/ghost-waves.<8hex>.js), points index.html at it, and stamps sw.js with the release
 * (`<package version>+<hash>`) so the service worker changes whenever the code does.
 * Same source gives the same bytes, so rebuilding changes nothing.
 * Prefers an installed esbuild, else the copy vitest already pulled into the pnpm store.
 * Run: node build.mjs   (or pnpm --filter @ouija/ghost-waves build)
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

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
const hash = createHash("sha256").update(js).digest("hex").slice(0, 8);
const file = `ghost-waves.${hash}.js`;
const buildDir = join(here, "build");
mkdirSync(buildDir, { recursive: true });
// Skip the write when it is already there: parallel test files run this script, and a rewrite would briefly truncate the file.
if (!existsSync(join(buildDir, file)) || readFileSync(join(buildDir, file), "utf8") !== js) writeFileSync(join(buildDir, file), js);
for (const f of readdirSync(buildDir)) if (/^ghost-waves\.[0-9a-f]{8}\.js$/.test(f) && f !== file) rmSync(join(buildDir, f));

const rewrite = (path, fn) => {
  const before = readFileSync(path, "utf8");
  const after = fn(before);
  if (after !== before) writeFileSync(path, after);
  return after;
};
const html = rewrite(join(here, "index.html"), (t) => t.replace(/\.\/build\/ghost-waves(\.[0-9a-f]{8})?\.js/, `./build/${file}`));
if (!html.includes(file)) throw new Error("could not point index.html at the new bundle");

const version = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version;
const sw = rewrite(join(here, "sw.js"), (t) =>
  t
    .replace(/^const GW_RELEASE = ".*"; \/\/ GW-RELEASE:.*$/m, `const GW_RELEASE = "${version}+${hash}"; // GW-RELEASE: rewritten by build.mjs`)
    .replace(/^(\s*)"\.\/build\/ghost-waves\.[0-9a-f]{8}\.js", \/\/ GW-BUNDLE:.*$/m, `$1"./build/${file}", // GW-BUNDLE: rewritten by build.mjs`),
);
if (!sw.includes(`"${version}+${hash}"`) || !sw.includes(`"./build/${file}"`)) throw new Error("could not stamp sw.js (marker lines missing?)");

console.log(`ghost-waves ${version}+${hash}: ${js.length} bytes, index.html and sw.js stamped`);
