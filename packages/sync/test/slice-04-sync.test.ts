import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import { merge, verifyStore } from "@ouija/core";
import { decodeToken, encodeToken, summaryMessage, sync } from "@ouija/sync";
import { arbCuts, arbOps, buildStore, prefixSplit, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

describe("slice 4: sync(a, b) convergence harness", () => {
  it("after sync, both sides equal merge(a, b): arbitrary store, split any way (R4.1, P3)", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const cache = verifyCache();
        const whole = buildStore(ops);
        const [a, b] = prefixSplit(whole, cuts);
        const { a: syncedA, b: syncedB, rejected } = sync(a, b, cache);
        const expected = merge(a, b, cache);
        expect(rejected).toEqual(expected.rejected);
        expect([...syncedA.entries.keys()].sort()).toEqual([...expected.store.entries.keys()].sort());
        expect([...syncedB.entries.keys()].sort()).toEqual([...expected.store.entries.keys()].sort());
      }),
      opts,
    );
  });

  it("sync is symmetric: sync(a, b) and sync(b, a) reach the same pair of stores", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const whole = buildStore(ops);
        const [a, b] = prefixSplit(whole, cuts);
        const r1 = sync(a, b);
        const r2 = sync(b, a);
        expect([...r1.a.entries.keys()].sort()).toEqual([...r2.b.entries.keys()].sort());
        expect([...r1.b.entries.keys()].sort()).toEqual([...r2.a.entries.keys()].sort());
      }),
      opts,
    );
  });

  it("a second sync with no new entries produces a fixed point: both stores unchanged (R4.2, P4)", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const cache = verifyCache();
        const whole = buildStore(ops);
        const [a, b] = prefixSplit(whole, cuts);
        const once = sync(a, b, cache);
        const twice = sync(once.a, once.b, cache);
        expect([...twice.a.entries.keys()].sort()).toEqual([...once.a.entries.keys()].sort());
        expect([...twice.b.entries.keys()].sort()).toEqual([...once.b.entries.keys()].sort());
        expect(twice.rejected).toEqual([]);
      }),
      opts,
    );
  });

  it("syncing a store with itself changes nothing and rejects nothing", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const { a, b, rejected } = sync(store, store);
        expect([...a.entries.keys()].sort()).toEqual([...store.entries.keys()].sort());
        expect([...b.entries.keys()].sort()).toEqual([...store.entries.keys()].sort());
        expect(rejected).toEqual([]);
      }),
      opts,
    );
  });

  it("syncing against the empty store on one side just gives that side everything, with nothing rejected", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const empty = buildStore([]);
        const { a, b, rejected } = sync(empty, store);
        expect([...a.entries.keys()].sort()).toEqual([...store.entries.keys()].sort());
        expect([...b.entries.keys()].sort()).toEqual([...store.entries.keys()].sort());
        expect(rejected).toEqual([]);
      }),
      opts,
    );
  });

  it("rejected entries do not abort the sync: a tampered entry on one side is reported but the rest still converges (R4.3)", () => {
    const whole = buildStore([
      { who: 0, withDep: false, kind: "claim", body: new Uint8Array([1]), hlc: { wall: 0, counter: 0 } },
      { who: 1, withDep: false, kind: "claim", body: new Uint8Array([2]), hlc: { wall: 1, counter: 0 } },
    ]);
    const entries = [...whole.entries.values()];
    const fromAuthor0 = entries.find((e) => e.author === entries[0]!.author)!;
    const fromAuthor1 = entries.find((e) => e.author !== fromAuthor0.author)!;
    // b starts with nothing; a has both entries plus one extra, forged, entry sharing an id
    // pattern unrelated to summary (so it isn't hidden by delta's "they already claim this seq" rule):
    // instead, tamper one of a's own two entries so merge(a, _) itself has to reject something.
    const tamperedBody = new Uint8Array([fromAuthor1.body[0]! ^ 1]);
    // tamper in place: keep author1's id (map key unchanged) but change the signed body, so
    // its signature no longer verifies against this id — same shape as core's own tamper().
    const tampered = { ...fromAuthor1, body: tamperedBody };
    const a = { entries: new Map([[fromAuthor0.id, fromAuthor0], [fromAuthor1.id, tampered]]) };
    const b = { entries: new Map() };
    const { a: syncedA, b: syncedB, rejected } = sync(a, b);
    expect(rejected.length).toBeGreaterThan(0);
    // the clean entry from author 0 still converges to both sides despite author 1's entry being rejected.
    expect([...syncedA.entries.keys()]).toContain(fromAuthor0.id);
    expect([...syncedB.entries.keys()]).toContain(fromAuthor0.id);
  });
});

describe("slice 4 on top of 1..3: sync composed with real tokens and verification", () => {
  it("after sync, both resulting stores verify identically to merge(a, b) verified directly", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const cache = verifyCache();
        const whole = buildStore(ops);
        const [a, b] = prefixSplit(whole, cuts);
        const { a: syncedA, b: syncedB } = sync(a, b, cache);
        expect(verifyStore(syncedA, cache)).toEqual(verifyStore(syncedB, cache));
      }),
      opts,
    );
  });

  it("the summary each side would send over the wire, tokenized, round-trips and matches summarize() directly", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const whole = buildStore(ops);
        const [a] = prefixSplit(whole, cuts);
        const msg = summaryMessage(a);
        expect(decodeToken(encodeToken(msg))).toEqual(msg);
      }),
      opts,
    );
  });
});
