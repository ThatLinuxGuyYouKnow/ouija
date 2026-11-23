import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import {
  append, authors, bytesToHex, chainOf, createIdentity, decode, emptyStore, encode, hexToBytes, merge, storeOf,
  verifyEntry, verifyStore,
  type Entry, type Store, type Value,
} from "@seance/core";
import { arbMask, arbOps, arbTriple, buildStore, idents, ids, independentEntryValid, mutations, prefixes, subset, tamper } from "./helpers.js";

const opts = { numRuns: runs(200) };

describe("slice 5 on top of slices 1..4", () => {
  it("P3: merging two clean, prefix-closed stores gives a clean store", () => {
    fc.assert(
      fc.property(arbOps, fc.array(fc.nat(10), { minLength: 3, maxLength: 3 }), fc.array(fc.nat(10), { minLength: 3, maxLength: 3 }), (ops, ca, cb) => {
        const u = buildStore(ops);
        const a = prefixes(u, ca);
        const b = prefixes(u, cb);
        expect(verifyStore(a)).toEqual([]);
        expect(verifyStore(b)).toEqual([]);
        const m = merge(a, b);
        expect(m.rejected).toEqual([]);
        expect(verifyStore(m.store)).toEqual([]);
      }),
      opts,
    );
  });

  it("merging two prefixes of one history reconstructs the longer one", () => {
    fc.assert(
      fc.property(arbOps, fc.array(fc.nat(10), { minLength: 3, maxLength: 3 }), fc.array(fc.nat(10), { minLength: 3, maxLength: 3 }), (ops, ca, cb) => {
        const u = buildStore(ops);
        const cuts = ca.map((c, i) => Math.max(c, cb[i]!));
        expect(merge(prefixes(u, ca), prefixes(u, cb)).store.entries).toEqual(prefixes(u, cuts).entries);
      }),
      opts,
    );
  });

  it("agrees with an independent oracle (plain union of entries that pass raw-primitive checks) on tampered inputs", () => {
    fc.assert(
      fc.property(arbOps, arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), fc.boolean(), (o1, o2, t, m, pos, rehash) => {
        const a = tamper(buildStore(o1), t, m, pos, rehash);
        const b = buildStore(o2);
        const oracle = new Map<string, Entry>();
        for (const src of [a, b]) for (const [k, e] of src.entries) if (independentEntryValid(k, e)) oracle.set(e.id, e);
        expect(ids(merge(a, b).store)).toEqual([...oracle.keys()].sort());
      }),
      opts,
    );
  });

  it("merging stores that crossed the wire (encode/decode) equals merging the originals", () => {
    fc.assert(
      fc.property(arbTriple, ([a, b]) => {
        const over = (s: Store) =>
          storeOf(decode(encode([...s.entries.values()] as unknown as Value)) as unknown as Entry[]);
        expect(merge(over(a), over(b)).store.entries).toEqual(merge(a, b).store.entries);
      }),
      opts,
    );
  });

  it("offline round trip: two devices work apart, merge both ways, then append with cross-author deps", () => {
    const [alice, bob] = [idents[0]!, idents[1]!];
    const hlc = (n: number) => ({ wall: n, counter: 0 });
    const base = append(emptyStore(), alice, { kind: "claim", body: Uint8Array.of(1), hlc: hlc(1) });

    const onAlice = append(base.store, alice, { kind: "claim", body: Uint8Array.of(2), hlc: hlc(2) });
    const onBob = append(base.store, bob, { kind: "ack", body: Uint8Array.of(3), hlc: hlc(3), deps: { [alice.id]: base.entry.id } });

    // Bob cannot reference Alice's newer head until he has merged it.
    expect(() => append(onBob.store, bob, { kind: "ack", body: Uint8Array.of(4), hlc: hlc(4), deps: { [alice.id]: onAlice.entry.id } })).toThrow();

    const atAlice = merge(onAlice.store, onBob.store).store;
    const atBob = merge(onBob.store, onAlice.store).store;
    expect(atAlice.entries).toEqual(atBob.entries);
    expect(verifyStore(atAlice)).toEqual([]);

    const next = append(atBob, bob, { kind: "ack", body: Uint8Array.of(4), hlc: hlc(4), deps: { [alice.id]: onAlice.entry.id } });
    expect(next.entry.seq).toBe(1);
    expect(next.entry.deps).toEqual({ [alice.id]: onAlice.entry.id });
    expect(verifyStore(next.store)).toEqual([]);
    expect(chainOf(next.store, alice.id).map((e) => e.seq)).toEqual([0, 1]);
  });
});
