import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const bundles = () => readdirSync(join(root, "build")).filter((f) => /^ghost-waves\.[0-9a-f]{8}\.js$/.test(f));

describe("slice 11: shipping files", () => {
  it("index.html points at the one hashed bundle on disk", () => {
    const m = read("index.html").match(/\.\/build\/(ghost-waves\.[0-9a-f]{8}\.js)/);
    expect(m, "index.html must name a hashed bundle").not.toBeNull();
    expect(bundles()).toEqual([m![1]]);
  });

  it("the bundle's name is the first 8 hex of the sha256 of its bytes", () => {
    const [name] = bundles();
    const sum = createHash("sha256").update(readFileSync(join(root, "build", name!))).digest("hex");
    expect(name).toBe(`ghost-waves.${sum.slice(0, 8)}.js`);
  });

  it("sw.js carries package version + bundle hash and precaches files that exist", () => {
    const pkg = JSON.parse(read("package.json")) as { version: string };
    const sw = read("sw.js");
    const [name] = bundles();
    const hash = name!.match(/\.([0-9a-f]{8})\.js$/)![1];
    expect(sw).toContain(`const GW_RELEASE = "${pkg.version}+${hash}";`);
    const list = sw.match(/const ASSETS = \[([\s\S]*?)\];/)![1]!;
    const assets = [...list.matchAll(/"\.\/([^"]*)"/g)].map((m) => m[1]!);
    expect(assets).toEqual(expect.arrayContaining(["index.html", "styles.css", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", `build/${name}`]));
    for (const a of assets) if (a) expect(existsSync(join(root, a)), `missing ${a}`).toBe(true);
  });

  it("manifest is valid and its icons are real PNGs of the stated size", () => {
    const manifest = JSON.parse(read("manifest.webmanifest")) as { start_url: string; icons: { src: string; sizes: string }[] };
    expect(manifest.start_url).toBe("./index.html");
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const png = readFileSync(join(root, icon.src));
      expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    expect(read("index.html")).toContain("manifest.webmanifest");
  });

  it("nothing in the shell or bundle fetches from the network", () => {
    const [name] = bundles();
    for (const f of ["index.html", "sw.js", "styles.css", `build/${name}`]) {
      const urls = read(f).match(/https?:\/\/[^"' \n)]+/g) ?? [];
      expect(urls.filter((u) => !u.includes("www.w3.org")), `${f} references remote URLs`).toEqual([]);
    }
  });

  it("the README and the page footer state the honest limits and claim no real-world time", () => {
    const readme = read("README.md");
    for (const phrase of ["No real-world time", "Private practice is invisible", "send only your best run", "Guest slot"]) expect(readme).toContain(phrase);
    for (const g of ["Tamper-evidence", "Attribution", "Equivocation detection", "Backdating resistance"]) expect(readme).toContain(g);
    expect(readme).not.toMatch(/trustless|unhackable|cannot cheat|proves? (the )?time|secure timestamp/i);
    const html = read("index.html");
    expect(html).toContain("not clock time");
    expect(html).toContain("send only your best run");
  });
});

describe("slice 11 on top of 1..10", () => {
  it("the bundle holds the app: match kind, CHEATER screen, ghost and renderer code", () => {
    const js = read(`build/${bundles()[0]!}`);
    for (const s of ["ghost-waves/1", "CHEATER", "drawGhost", "illegal-run", "serviceWorker"]) expect(js).toContain(s);
  });

  it("rebuilding from unchanged source changes no file", () => {
    const files = ["index.html", "sw.js", `build/${bundles()[0]!}`];
    const before = files.map(read);
    execFileSync("node", ["build.mjs"], { cwd: root });
    expect(files.map(read)).toEqual(before);
    expect(bundles()).toHaveLength(1);
  });
});
