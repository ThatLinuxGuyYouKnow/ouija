/**
 * Shared offline bundler for every Ouija PWA (ledger, haunt, echo-tactoe, ghost-waves).
 *
 * Bundles the app entry and the skeleton packages into one file named by content hash
 * (build/<bundleName>.<8hex>.js), points index.html at it, and stamps sw.js with the release
 * (`<package version>+<hash>`) so the service worker changes whenever the code does and
 * browsers install the new worker by themselves. Same source gives the same bytes.
 * Prefers an installed esbuild, else the copy vitest already pulled into the pnpm store.
 *
 * An app's sw.js carries two marker lines, which this script rewrites:
 *   const <TAG>_RELEASE = "..."; // <TAG>-RELEASE: rewritten by build.mjs
 *   "./build/<bundleName>.<hash>.js", // <TAG>-BUNDLE: rewritten by build.mjs
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const pkgs = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadEsbuild(appDir) {
  try {
    return createRequire(join(appDir, "package.json"))("esbuild");
  } catch {
    /* fall back to the pnpm store */
  }
  const store = join(appDir, "..", "..", "node_modules", ".pnpm");
  const hit = readdirSync(store).find((d) => d === "esbuild" || d.startsWith("esbuild@"));
  if (!hit) throw new Error("esbuild not found: run `npx -y esbuild --version` once, then re-run.");
  const p = join(store, hit, "node_modules", "esbuild");
  return createRequire(join(p, "package.json"))(p);
}

/**
 * @param {object} o
 * @param {string} o.appDir     absolute path of the app folder
 * @param {string} o.bundleName bundle file prefix, e.g. "ledger" gives build/ledger.<hash>.js
 * @param {string} o.tag        marker prefix used in sw.js, e.g. "LG"
 * @param {string} o.label      name printed in the final log line
 * @param {string} [o.entry]    entry file relative to appDir
 * @param {string[]} [o.vendor] files copied from packages/transports/vendor into <appDir>/vendor
 */
export async function buildApp({ appDir, bundleName, tag, label, entry = "src/app/main.ts", vendor = [] }) {
  if (vendor.length > 0) {
    // The QR libraries live in packages/transports/vendor (single source of truth);
    // copy them next to index.html so the static page can load them offline.
    mkdirSync(join(appDir, "vendor"), { recursive: true });
    for (const f of vendor) copyFileSync(join(pkgs, "transports", "vendor", f), join(appDir, "vendor", f));
  }

  const result = await loadEsbuild(appDir).build({
    entryPoints: [join(appDir, entry)],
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
  const file = `${bundleName}.${hash}.js`;
  const buildDir = join(appDir, "build");
  mkdirSync(buildDir, { recursive: true });
  // Skip the write when it is already there: parallel test files run this script, and a rewrite would briefly truncate the file.
  if (!existsSync(join(buildDir, file)) || readFileSync(join(buildDir, file), "utf8") !== js) writeFileSync(join(buildDir, file), js);
  const hashed = new RegExp(`^${bundleName}\\.[0-9a-f]{8}\\.js$`);
  for (const f of readdirSync(buildDir)) if (hashed.test(f) && f !== file) rmSync(join(buildDir, f));

  const rewrite = (path, fn) => {
    const before = readFileSync(path, "utf8");
    const after = fn(before);
    if (after !== before) writeFileSync(path, after);
    return after;
  };
  const html = rewrite(join(appDir, "index.html"), (t) =>
    t.replace(new RegExp(`\\./build/${bundleName}(\\.[0-9a-f]{8})?\\.js`), `./build/${file}`),
  );
  if (!html.includes(file)) throw new Error("could not point index.html at the new bundle");

  const version = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8")).version;
  const sw = rewrite(join(appDir, "sw.js"), (t) =>
    t
      .replace(
        new RegExp(`^const ${tag}_RELEASE = ".*"; // ${tag}-RELEASE:.*$`, "m"),
        `const ${tag}_RELEASE = "${version}+${hash}"; // ${tag}-RELEASE: rewritten by build.mjs`,
      )
      .replace(
        new RegExp(`^(\\s*)"\\./build/${bundleName}(\\.[0-9a-f]{8})?\\.js", // ${tag}-BUNDLE:.*$`, "m"),
        `$1"./build/${file}", // ${tag}-BUNDLE: rewritten by build.mjs`,
      ),
  );
  if (!sw.includes(`"${version}+${hash}"`) || !sw.includes(`"./build/${file}"`)) {
    throw new Error("could not stamp sw.js (marker lines missing?)");
  }

  console.log(`${label} ${version}+${hash}: ${js.length} bytes, index.html and sw.js stamped`);
}
