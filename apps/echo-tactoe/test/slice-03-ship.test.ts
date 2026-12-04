import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AcousticTransport, acousticPair } from "@ouija/transports";
import { Session } from "../src/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("slice 3: offline shell", () => {
  it("index.html points at the hashed bundle on disk, and sw.js carries the same hash and package version", () => {
    const m = read("index.html").match(/\.\/build\/(echo-tactoe\.([0-9a-f]{8})\.js)/);
    expect(m).not.toBeNull();
    expect(existsSync(join(root, "build", m![1]!))).toBe(true);
    const sw = read("sw.js");
    const version = (JSON.parse(read("package.json")) as { version: string }).version;
    expect(sw).toContain(`"${version}+${m![2]}"`);
    expect(sw).toContain(`./build/${m![1]}`);
  });

  it("the bundle has no remote URLs and contains the acoustic transport from @ouija/transports", () => {
    const m = read("index.html").match(/\.\/build\/(echo-tactoe\.[0-9a-f]{8}\.js)/)!;
    const js = read(`build/${m[1]}`);
    expect(js).not.toMatch(/https?:\/\//);
    expect(js).toContain("AcousticDemodulator");
  });

  it("every file the service worker precaches exists", () => {
    const list = [...read("sw.js").matchAll(/^\s*"\.\/([^"]*)",/gm)].map((x) => x[1]!).filter((p) => p);
    expect(list.length).toBeGreaterThan(4);
    for (const p of list) expect(existsSync(join(root, p)), p).toBe(true);
  });
});

describe("slice 3 on top of 1..2", () => {
  it("a game that ends in a draw is agreed by both phones over the real modem", async () => {
    const [x, y] = acousticPair();
    const a = new Session(new AcousticTransport(x), { newGameId: () => 3, retryMs: 500, maxRetries: 4 });
    const b = new Session(new AcousticTransport(y), { newGameId: () => 0, retryMs: 500, maxRetries: 4 });
    const waitFor = async (p: () => boolean) => { for (let i = 0; i < 4000 && !p(); i++) await new Promise((r) => setTimeout(r, 5)); expect(p()).toBe(true); };
    b.join();
    a.host();
    await waitFor(() => a.state.phase === "playing" && b.state.phase === "playing");
    // X O X / X O O / O X X  -> draw, order below alternates X,O
    const order = [0, 1, 2, 4, 3, 5, 7, 6, 8];
    for (let i = 0; i < order.length; i++) {
      const mover = i % 2 === 0 ? a : b;
      await waitFor(() => mover.state.turn === mover.state.me && !mover.state.unconfirmed);
      expect(mover.play(order[i]!)).toBe(true);
    }
    await waitFor(() => a.state.phase === "over" && b.state.phase === "over" && !a.state.unconfirmed);
    expect(a.state.outcome).toBe("draw");
    expect(b.state.board).toEqual(a.state.board);
    await a.close();
    await b.close();
  }, 120000);
});
