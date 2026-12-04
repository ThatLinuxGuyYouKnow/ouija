/**
 * Offline bundler for the haunt app — and the heart of its no-reinstall
 * update story.
 *
 * 1. Bundles `src/main.ts` + the skeleton packages it imports
 *    (`@ouija/sync`, `@ouija/transports`, and their deps) into ONE local file
 *    so `index.html` runs with zero network.
 * 2. Names the bundle by content hash (`haunt-bundle.<8hex>.js`) and rewrites
 *    the `<script>` tag in `index.html`, so browsers/CDNs can never serve a
 *    stale bundle after a release.
 * 3. Stamps `sw.js` with `HAUNT_RELEASE = "<pkg version>+<hash>"` plus the
 *    fresh bundle path, so the service worker byte-changes on every real
 *    release → the browser installs it in the background, it skips waiting,
 *    claims clients, purges the old cache, and the page offers a one-tap
 *    reload. Nobody deletes or reinstalls anything.
 *
 * Run: `node build.mjs` (from this folder) or `pnpm --filter @ouija/haunt-transport build`.
 * Prefers an installed `esbuild`; falls back to the copy already vendored
 * inside the repo's pnpm store (vitest depends on vite → esbuild), so this
 * script itself never needs a network fetch or a lockfile change.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));

function loadEsbuild() {
  try {
    return createRequire(join(here, "package.json"))("esbuild");
  } catch {
    // fall through to the pnpm-store fallback below
  }
  const store = join(here, "..", "..", "node_modules", ".pnpm");
  const hit = readdirSync(store).find((d) => d === "esbuild" || d.startsWith("esbuild@"));
  if (!hit) throw new Error("esbuild not found: run `npx -y esbuild --version` once, then re-run this build.");
  const p = join(store, hit, "node_modules", "esbuild");
  return createRequire(join(p, "package.json"))(p);
}

const esbuild = loadEsbuild();

// The QR libraries live in packages/transports/vendor (single source of truth);
// copy them next to index.html so the static page can load them offline.
mkdirSync(join(here, "vendor"), { recursive: true });
for (const f of ["qrcode.js", "jsQR.js", "README.md"]) {
  copyFileSync(join(here, "..", "..", "packages", "transports", "vendor", f), join(here, "vendor", f));
}

const result = await esbuild.build({
  entryPoints: [join(here, "src", "main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: false,
  sourcemap: false,
  write: false,
  alias: {
    "@ouija/sync": join(here, "..", "..", "packages", "sync", "src", "index.ts"),
    "@ouija/transports": join(here, "..", "..", "packages", "transports", "src", "index.ts"),
    "@ouija/core": join(here, "..", "..", "packages", "core", "src", "index.ts"),
  },
  logLevel: "warning",
});

const js = result.outputFiles?.[0]?.text;
if (!js) throw new Error("build produced no output");
if (/https?:\/\//.test(js)) throw new Error("bundle must not contain remote URLs (offline guarantee)");

const hash = createHash("sha256").update(js).digest("hex").slice(0, 8);
const fileName = `haunt-bundle.${hash}.js`;
const buildDir = join(here, "build");
writeFileSync(join(buildDir, fileName), js);

// Drop superseded hashed bundles so stale code can't linger on disk.
for (const f of readdirSync(buildDir)) {
  if (/^haunt-bundle\.[0-9a-f]{8}\.js$/.test(f) && f !== fileName) rmSync(join(buildDir, f));
}

// Point index.html at the fresh bundle.
const htmlPath = join(here, "index.html");
const html = readFileSync(htmlPath, "utf8");
const next = html.replace(/(\.\/build\/haunt-bundle\.)[0-9a-f]{8}(\.js)|(\.\/build\/haunt-bundle)(\.js)/, `./build/${fileName}`);
if (!next.includes(fileName)) throw new Error("could not rewrite bundle script tag in index.html");
writeFileSync(htmlPath, next);

// Stamp the service worker so its bytes change with every real release.
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const swPath = join(here, "sw.js");
let sw = readFileSync(swPath, "utf8");
sw = sw.replace(/^const HAUNT_RELEASE = ".*"; \/\/ HAUNT-RELEASE:.*$/m, `const HAUNT_RELEASE = "${pkg.version}+${hash}"; // HAUNT-RELEASE: rewritten by build.mjs`);
sw = sw.replace(/^(\s*)"\.\/build\/haunt-bundle(\.[0-9a-f]{8})?\.js", \/\/ HAUNT-BUNDLE:.*$/m, `$1"./build/${fileName}", // HAUNT-BUNDLE: rewritten by build.mjs`);
if (!sw.includes(`"${pkg.version}+${hash}"`) || !sw.includes(fileName)) {
  throw new Error("could not stamp release into sw.js (marker lines missing?)");
}
writeFileSync(swPath, sw);

console.log(`haunt ${pkg.version}+${hash}: bundle + sw stamped (offline, no CDN references).`);
