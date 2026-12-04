import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createIdentity, verifyStore } from "@ouija/core";
import { runs } from "./config.js";
import { alice, bob, play, seedOf, ticker, type Op } from "./helpers.js";
import { fromBase64Url, toBase64Url } from "@ouija/sync";
import { claimBody, decodeEntries, deriveClaims, encodeEntries, Ledger, STORAGE_KEY, type KeyValue } from "../src/index.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const memory = (): KeyValue & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
};

describe("slice 2: identity, storage, offline shell", () => {
  it("a new identity comes from injected randomness and carries the name the person typed", () => {
    const l = Ledger.create(() => seedOf(9), "  Ada  ", ticker());
    expect(l.name).toBe("Ada");
    expect(l.identity.id).toBe(createIdentity(seedOf(9)).id);
    expect(() => Ledger.create(() => seedOf(9), "   ", ticker())).toThrow(/name/);
    expect(Ledger.create(() => seedOf(9), "x".repeat(60), ticker()).name).toHaveLength(24);
  });

  it("a saved ledger comes back with the same key, name, entries, peers and reports", () => {
    const kv = memory();
    const l = Ledger.create(() => seedOf(1), "Alice", ticker());
    l.claim(5000, "10 units");
    l.peers[bob.id] = "Bob";
    l.save(kv);
    const back = Ledger.load(kv, ticker())!;
    expect(back.identity.id).toBe(l.identity.id);
    expect(back.name).toBe("Alice");
    expect([...back.store.entries.keys()]).toEqual([...l.store.entries.keys()]);
    expect(back.peers).toEqual({ [bob.id]: "Bob" });
    expect(back.claims()).toEqual(l.claims());
  });

  it("nothing saved means no ledger yet", () => {
    expect(Ledger.load(memory(), ticker())).toBeNull();
  });

  it("an entry edited in storage is refused on load and reported, not used", () => {
    const kv = memory();
    const l = Ledger.create(() => seedOf(1), "Alice", ticker());
    l.claim(100, "honest");
    l.claim(200, "second");
    l.save(kv);
    const saved = JSON.parse(kv.data.get(STORAGE_KEY)!) as { entries: string };
    // Someone edits the amount inside the second claim in storage, leaving its signature alone.
    const stored = decodeEntries(fromBase64Url(saved.entries));
    const second = stored.find((e) => e.seq === 1)!;
    second.body = claimBody({ amount: 9_999_999, note: "second", to: null });
    saved.entries = toBase64Url(encodeEntries(stored));
    kv.setItem(STORAGE_KEY, JSON.stringify(saved));
    const back = Ledger.load(kv, ticker())!;
    expect(back.claims().map((c) => c.amount)).toEqual([100]);
    expect(verifyStore(back.store)).toEqual([]);
    expect(back.reports[0]!.peer.name).toBe("this device");
    expect(back.reports[0]!.findings.map((f) => f.kind)).toEqual(["tampered"]);
  });

  it("the page, the service worker and the bundle agree, and the bundle holds no remote URL", () => {
    const m = read("index.html").match(/\.\/build\/(ledger\.([0-9a-f]{8})\.js)/);
    expect(m).not.toBeNull();
    expect(existsSync(join(root, "build", m![1]!))).toBe(true);
    const sw = read("sw.js");
    const version = (JSON.parse(read("package.json")) as { version: string }).version;
    expect(sw).toContain(`"${version}+${m![2]}"`);
    expect(sw).toContain(`./build/${m![1]}`);
    const js = read(`build/${m![1]}`);
    expect(js).not.toMatch(/https?:\/\//);
    expect(js).toContain("AcousticDemodulator");
  });

  it("every file the service worker precaches exists, and the manifest installs standalone", () => {
    const list = [...read("sw.js").matchAll(/^\s*"\.\/([^"]*)",/gm)].map((x) => x[1]!).filter((p) => p);
    expect(list.length).toBeGreaterThan(4);
    for (const p of list) expect(existsSync(join(root, p)), p).toBe(true);
    const manifest = JSON.parse(read("manifest.webmanifest")) as { display: string; start_url: string; icons: { src: string }[] };
    expect(manifest.display).toBe("standalone");
    for (const i of manifest.icons) expect(existsSync(join(root, i.src))).toBe(true);
  });

  it("the page states the guarantees and the things it does not guarantee", () => {
    const html = read("index.html");
    expect(html).toMatch(/Not guaranteed: real-world time/);
    expect(html).toMatch(/before anyone saw it/);
  });
});

const arbOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ who: fc.nat(1), type: fc.constant("claim" as const), amount: fc.nat(1000), note: fc.string({ maxLength: 10 }), to: fc.boolean() }),
  fc.record({ who: fc.nat(1), type: fc.constantFrom("ack" as const, "dispute" as const), pick: fc.nat(20) }),
  fc.record({ who: fc.nat(1), type: fc.constant("checkpoint" as const) }),
);

describe("slice 2 on top of 1", () => {
  it("property: whatever was written, save then load gives the same derived claims and a clean verification", () => {
    fc.assert(
      fc.property(fc.array(arbOp, { maxLength: 20 }), (ops) => {
        const kv = memory();
        const l = Ledger.create(() => seedOf(1), "A", ticker());
        l.store = play(ops, [alice, bob]).store;
        l.save(kv);
        const back = Ledger.load(kv, ticker())!;
        expect(JSON.stringify(deriveClaims(back.store))).toBe(JSON.stringify(deriveClaims(l.store)));
        expect(back.store.entries.size).toBe(l.store.entries.size);
        expect(verifyStore(back.store)).toEqual([]);
        expect(back.reports).toEqual([]);
      }),
      { numRuns: runs(60) },
    );
  });
});
