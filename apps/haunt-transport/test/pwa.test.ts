/**
 * PWA / no-reinstall-update plumbing tests.
 *
 * Guards the mechanism that lets users receive new releases WITHOUT
 * deleting/reinstalling anything:
 *  - the JS bundle filename is content-hashed and index.html points at the
 *    exact file on disk (stale caches can never shadow a release);
 *  - sw.js carries the current package version + bundle hash, so its bytes
 *    change with every real release and the browser auto-installs it;
 *  - the manifest + icons needed for installability exist and parse.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(appRoot, p), "utf8");

describe("no-reinstall update plumbing", () => {
  it("index.html references the exact hashed bundle on disk", () => {
    const html = read("index.html");
    const m = html.match(/\.\/build\/(haunt-bundle\.[0-9a-f]{8}\.js)/);
    expect(m, "index.html must reference a content-hashed bundle").not.toBeNull();
    expect(existsSync(join(appRoot, "build", m![1] as string))).toBe(true);
  });

  it("sw.js release stamp tracks package.json version + bundle hash", () => {
    const pkg = JSON.parse(read("package.json")) as { version: string };
    const sw = read("sw.js");
    const m = sw.match(/const HAUNT_RELEASE = "([^"]+)";/);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(new RegExp(`^${pkg.version.replace(/\./g, "\\.")}\\+[0-9a-f]{8}$`));
    const bundle = sw.match(/"\.\/build\/(haunt-bundle\.[0-9a-f]{8}\.js)"/);
    expect(bundle, "sw precache list must name the hashed bundle").not.toBeNull();
    expect(existsSync(join(appRoot, "build", bundle![1] as string))).toBe(true);
  });

  it("manifest is valid and icons exist", () => {
    const manifest = JSON.parse(read("manifest.webmanifest")) as {
      icons: Array<{ src: string; sizes: string }>;
      start_url: string;
    };
    expect(manifest.start_url).toBe("./index.html");
    expect(manifest.icons.length).toBeGreaterThan(0);
    for (const icon of manifest.icons) {
      const rel = icon.src.replace(/^\.\//, "");
      expect(existsSync(join(appRoot, rel)), `missing ${icon.src}`).toBe(true);
    }
    expect(read("index.html")).toContain("manifest.webmanifest");
    expect(read("index.html")).toContain('id="update-banner"');
  });

  it("shell files stay offline (no remote fetches)", () => {
    for (const f of ["index.html", "sw.js", "build/" + (read("index.html").match(/haunt-bundle\.[0-9a-f]{8}\.js/) as RegExpMatchArray)[0]]) {
      const body = read(f);
      const urls = body.match(/https?:\/\/[^"' \n]+/g) ?? [];
      const inert = urls.filter(
        (u) => !u.includes("www.w3.org/2000/svg") && !u.includes("jsdelivr.com/using-sri"),
      );
      expect(inert, `${f} fetches remote URLs: ${inert.join(", ")}`).toEqual([]);
    }
  });
});
