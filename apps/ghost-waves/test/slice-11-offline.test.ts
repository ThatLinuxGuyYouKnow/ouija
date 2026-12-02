/**
 * Serves the app over http://127.0.0.1 (a secure context, so the service worker runs),
 * lets the worker install, goes offline, reloads and plays a bit. Needs the global
 * `playwright` and a Chromium; skipped otherwise.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png" };

interface Page {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  click(sel: string): Promise<void>;
  title(): Promise<string>;
  textContent(sel: string): Promise<string | null>;
  evaluate<T>(fn: () => T | Promise<T>): Promise<T>;
  waitForFunction(fn: () => unknown): Promise<unknown>;
  locator(sel: string): { waitFor(): Promise<void> };
}
interface Ctx {
  newPage(): Promise<Page>;
  setOffline(v: boolean): Promise<void>;
}
interface Browser {
  newContext(): Promise<Ctx>;
  close(): Promise<void>;
}

function loadPlaywright(): { chromium: { launch(): Promise<Browser> } } | null {
  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return createRequire(join(root, "x.js"))("playwright");
  } catch {
    return null;
  }
}

const pw = loadPlaywright();
let browser: Browser | null = null;
let server: Server | null = null;
let base = "";

beforeAll(async () => {
  if (!pw) return;
  execFileSync("node", ["build.mjs"], { cwd: appDir });
  server = createServer((req, res) => {
    const path = normalize(decodeURIComponent((req.url ?? "/").split("?")[0]!)).replace(/^(\.\.[/\\])+/, "");
    try {
      const file = join(appDir, path.endsWith("/") ? path + "index.html" : path);
      if (!file.startsWith(appDir)) throw new Error("outside");
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((ok) => server!.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  try {
    browser = await pw.chromium.launch();
  } catch {
    browser = null;
  }
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.close();
});

(pw ? describe : describe.skip)("slice 11: offline", () => {
  it("installs the service worker, then loads and plays with the network off", async (ctx) => {
    if (!browser) return ctx.skip();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(base);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
    const caches = await page.evaluate(async () => (await window.caches.keys()).filter((k) => k.startsWith("ghost-waves-")));
    expect(caches).toHaveLength(1);

    await context.setOffline(true);
    await page.reload();
    expect(await page.title()).toBe("Ghost Waves");
    await page.click("[data-testid=new-match]");
    expect(await page.textContent("[data-testid=notice]")).toContain("Match created");
    await page.click("[data-testid=nav-result]");
    await page.click("[data-testid=play]");
    await page.locator("[data-testid=canvas]").waitFor();
  }, 60_000);
});
