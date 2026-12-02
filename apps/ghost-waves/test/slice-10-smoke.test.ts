/**
 * Headless-Chromium smoke test: two real browser contexts play a match by pasting
 * tokens, then a Node-side "mallory" feeds forged tokens into a page.
 * Needs the `playwright` package and a Chromium it can launch; skipped otherwise.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chainOf, createIdentity, emptyStore, type Store } from "@ouija/core";
import { appendRun, deriveMatch, exportToken, importToken, matchIds, opponentHead, runBodyFor, seedFor } from "../src/index.js";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

interface Pw {
  chromium: { launch(o?: object): Promise<Browser> };
}
interface Browser {
  newContext(): Promise<{ newPage(): Promise<Page> }>;
  close(): Promise<void>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  click(sel: string): Promise<void>;
  fill(sel: string, v: string): Promise<void>;
  selectOption(sel: string, v: string): Promise<unknown>;
  inputValue(sel: string): Promise<string>;
  textContent(sel: string): Promise<string | null>;
  locator(sel: string): { count(): Promise<number>; allTextContents(): Promise<string[]>; waitFor(o?: object): Promise<void> };
  waitForTimeout(ms: number): Promise<void>;
  keyboard: { down(k: string): Promise<void>; up(k: string): Promise<void> };
  on(ev: string, cb: (e: unknown) => void): void;
}

function loadPlaywright(): Pw | null {
  try {
    const root = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
    return createRequire(join(root, "x.js"))("playwright") as Pw;
  } catch {
    return null;
  }
}

const pw = loadPlaywright();
let browser: Browser | null = null;
const t = (id: string) => `[data-testid=${id}]`;

beforeAll(async () => {
  if (!pw) return;
  execFileSync("node", ["build.mjs"], { cwd: appDir });
  try {
    browser = await pw.chromium.launch();
  } catch {
    browser = null;
  }
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

async function open(): Promise<Page> {
  const ctx = await browser!.newContext();
  const page = await ctx.newPage();
  const errors: unknown[] = [];
  page.on("pageerror", (e) => errors.push(e));
  (page as unknown as { errors: unknown[] }).errors = errors;
  await page.goto(pathToFileURL(join(appDir, "index.html")).href);
  return page;
}
const errorsOf = (p: Page) => (p as unknown as { errors: unknown[] }).errors;

async function playRun(p: Page): Promise<void> {
  await p.click(t("play"));
  await p.locator(t("canvas")).waitFor();
  await p.keyboard.down("ArrowRight");
  await p.keyboard.down("Space");
  await p.waitForTimeout(500);
  await p.keyboard.up("ArrowRight");
  await p.keyboard.up("Space");
  await p.waitForTimeout(200);
  await p.click(t("finish"));
}
const token = (p: Page) => p.inputValue(t("token"));
async function paste(p: Page, tok: string): Promise<void> {
  await p.click(t("nav-send"));
  await p.fill(t("import-text"), tok);
  await p.click(t("import"));
}

const suite = pw ? describe : describe.skip;

suite("slice 10: browser smoke", () => {
  const live = (name: string, fn: () => Promise<void>) => it(name, async (ctx) => (browser ? fn() : ctx.skip()), 60_000);

  live("two browsers play a one-round match over pasted tokens and seal it", async () => {
    const a = await open();
    const b = await open();
    await a.selectOption(t("rounds"), "1");
    await a.click(t("new-match"));
    const invite = await token(a);

    await b.fill(t("import-text"), invite);
    await b.click(t("import"));
    expect(await b.textContent(t("status"))).toContain("your move");

    await playRun(b);
    expect(await b.textContent(t("notice"))).toContain("Run saved");
    await paste(a, await token(b));
    expect(await a.textContent(t("status"))).toContain("your move");

    await playRun(a); // a now has b's ghost
    await paste(b, await token(a));
    expect(await b.textContent(t("status"))).toContain("Seal");

    await b.click(t("nav-result"));
    await b.click(t("seal"));
    await paste(a, await token(b));
    await a.click(t("seal"));
    await paste(b, await token(a));
    expect(await b.textContent(t("winner"))).toContain("Seals: you yes, them yes");
    await a.click(t("nav-result"));
    expect(await a.textContent(t("winner"))).toContain("Seals: you yes, them yes");
    expect(await b.locator(t("cheater")).count()).toBe(0);
    expect(errorsOf(a)).toEqual([]);
    expect(errorsOf(b)).toEqual([]);
  });

  /** Mallory is a Node-side player who joins the match shown in page `a`. */
  async function malloryJoins(a: Page) {
    await a.selectOption(t("rounds"), "1");
    await a.click(t("new-match"));
    const invite = await token(a);
    let store: Store = importToken(emptyStore(), invite).store;
    const matchId = matchIds(store)[0]!;
    const mallory = createIdentity(new Uint8Array(32).fill(77));
    const seed = seedFor(matchId, 0);
    const view = deriveMatch(store, matchId);
    return { store, matchId, mallory, seed, deps: opponentHead(store, view, mallory.id) };
  }

  live("a forked run (same seq, two bodies) shows the CHEATER screen with both entries", async () => {
    const a = await open();
    const { store, matchId, mallory, seed, deps } = await malloryJoins(a);
    const honest = appendRun(store, mallory, runBodyFor(matchId, 0, seed, [[40, 6]]), { wall: 2, counter: 0 }, deps);
    const forked = appendRun(store, mallory, runBodyFor(matchId, 0, seed, [[90, 4]]), { wall: 3, counter: 0 }, deps);
    expect(chainOf(honest.store, mallory.id)[0]!.id).not.toBe(chainOf(forked.store, mallory.id)[0]!.id);
    await paste(a, exportToken(honest.store, mallory.id));
    expect(await a.locator(t("cheater")).count()).toBe(0);
    await paste(a, exportToken(forked.store, mallory.id));
    await a.click(t("nav-result"));
    expect(await a.locator(t("cheater")).count()).toBe(1);
    expect(await a.textContent(t("cheater"))).toContain("CHEATER");
    const shown = (await a.locator(t("cheater-entry")).allTextContents()).join("\n");
    expect(shown).toContain(chainOf(honest.store, mallory.id)[0]!.id);
    expect(shown).toContain(chainOf(forked.store, mallory.id)[0]!.id);
    expect(errorsOf(a)).toEqual([]);
  });

  live("a run with a lying score is flagged illegal-run and scores 0", async () => {
    const a = await open();
    const { store, matchId, mallory, seed, deps } = await malloryJoins(a);
    const body = runBodyFor(matchId, 0, seed, [[40, 6]]);
    const lie = appendRun(store, mallory, { ...body, score: body.score + 999 }, { wall: 2, counter: 0 }, deps);
    await paste(a, exportToken(lie.store, mallory.id));
    await a.click(t("nav-result"));
    const table = (await a.locator(t("scores")).allTextContents()).join(" ");
    expect(table).toContain("illegal-run");
    expect(table).not.toContain("999");
    expect(await a.locator(t("cheater")).count()).toBe(0);
  });

  live("a token with a character changed is refused or its entries are rejected, never accepted silently", async () => {
    const a = await open();
    const { store, matchId, mallory, seed, deps } = await malloryJoins(a);
    const run = appendRun(store, mallory, runBodyFor(matchId, 0, seed, [[40, 6]]), { wall: 2, counter: 0 }, deps);
    const good = exportToken(run.store, mallory.id);
    const mid = Math.floor(good.length / 2);
    const bad = good.slice(0, mid) + (good[mid] === "A" ? "B" : "A") + good.slice(mid + 1);
    await paste(a, bad);
    const note = (await a.textContent(t("notice"))) ?? "";
    expect(note).toMatch(/Could not import|refused|Imported 0/);
    await a.click(t("nav-result"));
    expect((await a.locator(t("scores")).allTextContents()).join(" ")).not.toContain("illegal-run");
  });
});
