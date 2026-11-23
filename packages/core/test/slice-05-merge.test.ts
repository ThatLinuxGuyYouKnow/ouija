import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  append, authors, bytesToHex, chainOf, createIdentity, decode, emptyStore, encode, hexToBytes, merge, storeOf,
  verifyEntry, verifyStore,
  type Entry, type Store, type Value,
} from "@seance/core";
import { arbOps, buildStore, idents, independentEntryValid, mutations, tamper, type Op } from "./helpers.js";

const opts = { numRuns: 60 };

const arbMask = fc.array(fc.boolean(), { maxLength: 12 });
const subset = (s: Store, mask: boolean[]): Store =>
  storeOf([...s.entries.values()].filter((_, i) => mask[i] ?? false));

/** Entries kept by index; chains are cut at a random length so each result is prefix-closed per author. */
const prefixes = (s: Store, cuts: number[]): Store =>
  storeOf(authors(s).flatMap((a, i) => chainOf(s, a).filter((e) => e.seq < (cuts[i] ?? 0))));

/** Either subsets of one shared history, or independent histories by the same authors (which fork). */
const arbTriple = fc
  .record({
    mode: fc.constantFrom("subset", "divergent"),
    a: arbOps, b: arbOps, c: arbOps,
    ma: arbMask, mb: arbMask, mc: arbMask,
  })
  .map(({ mode, a, b, c, ma, mb, mc }): [Store, Store, Store] => {
    if (mode === "divergent") return [buildStore(a), buildStore(b), buildStore(c)];
    const u = buildStore(a);
    return [subset(u, ma), subset(u, mb), subset(u, mc)];
  });

const ids = (s: Store) => [...s.entries.keys()].sort();

describe("slice 5: merge", () => {
  it("merge is commutative (store and rejected)", () => {
    fc.assert(
      fc.property(arbTriple, ([a, b]) => {
        const ab = merge(a, b);
        const ba = merge(b, a);
        expect(ab.store.entries).toEqual(ba.store.entries);
        expect(ab.rejected).toEqual(ba.rejected);
      }),
      opts,
    );
  });

  it("merge is associative", () => {
    fc.assert(
      fc.property(arbTriple, ([a, b, c]) => {
        const left = merge(merge(a, b).store, c).store;
        const right = merge(a, merge(b, c).store).store;
        expect(left.entries).toEqual(right.entries);
      }),
      opts,
    );
  });

  it("merge is idempotent: merge(a, a) equals a, and re-merging an input changes nothing", () => {
    fc.assert(
      fc.property(arbTriple, ([a, b]) => {
        expect(merge(a, a).store.entries).toEqual(a.entries);
        const ab = merge(a, b).store;
        expect(merge(ab, a).store.entries).toEqual(ab.entries);
        expect(merge(ab, b).store.entries).toEqual(ab.entries);
        expect(merge(ab, ab).store.entries).toEqual(ab.entries);
      }),
      opts,
    );
  });

  it("the empty store is the identity", () => {
    fc.assert(
      fc.property(arbTriple, ([a]) => {
        expect(merge(a, emptyStore()).store.entries).toEqual(a.entries);
        expect(merge(emptyStore(), a).store.entries).toEqual(a.entries);
      }),
      opts,
    );
  });

  it("result is exactly the union of entry ids, ordered by id", () => {
    fc.assert(
      fc.property(arbTriple, ([a, b]) => {
        const { store, rejected } = merge(a, b);
        expect([...store.entries.keys()]).toEqual([...new Set([...a.entries.keys(), ...b.entries.keys()])].sort());
        expect(rejected).toEqual([]);
      }),
      opts,
    );
  });

  it("does not modify its inputs and returns a new map", () => {
    fc.assert(
      fc.property(arbTriple, ([a, b]) => {
        const sa = [...a.entries.entries()];
        const sb = [...b.entries.entries()];
        const out = merge(a, b).store;
        expect([...a.entries.entries()]).toEqual(sa);
        expect([...b.entries.entries()]).toEqual(sb);
        expect(out.entries).not.toBe(a.entries);
        expect(out.entries).not.toBe(b.entries);
      }),
      opts,
    );
  });

  it("every tampered entry is rejected with evidence, never silently dropped or admitted", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), fc.boolean(), (ops, t, m, pos, rehash) => {
        const clean = buildStore(ops);
        const bad = tamper(clean, t, m, pos, rehash);
        const { store, rejected } = merge(bad, emptyStore());
        expect(rejected.length).toBeGreaterThan(0);
        expect(store.entries.size).toBe(clean.entries.size - 1);
        for (const e of store.entries.values()) expect(verifyEntry(e)).toEqual([]);
        // same answer with the bad side on the right
        expect(merge(emptyStore(), bad)).toEqual(merge(bad, emptyStore()));
      }),
      opts,
    );
  });

  it("a forged copy sharing a valid entry's id cannot displace it, in either order", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.nat(), (ops, t, pos) => {
        const good = buildStore(ops);
        const e = [...good.entries.values()][t % good.entries.size]!;
        const sig = hexToBytes(e.sig);
        sig[pos % sig.length]! ^= 1;
        const forged = storeOf([{ ...e, sig: bytesToHex(sig) }]);
        for (const [x, y] of [[good, forged], [forged, good]] as const) {
          const { store, rejected } = merge(x, y);
          expect(store.entries.get(e.id)).toBe(e);
          expect(rejected).toContainEqual({ type: "bad-signature", id: e.id });
        }
      }),
      opts,
    );
  });

  it("rejects an entry stored under the wrong key", () => {
    const e = append(emptyStore(), idents[0]!, { kind: "k", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } }).entry;
    const key = "c".repeat(64);
    const r = merge({ entries: new Map([[key, e]]) }, emptyStore());
    expect(r.store.entries.size).toBe(0);
    expect(r.rejected).toEqual([{ type: "bad-id", id: key }]);
  });

  it("keeps both branches of a fork (equivocation evidence is added in a later slice)", () => {
    const me = idents[0]!;
    const hlc = { wall: 1, counter: 0 };
    const x = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(1), hlc });
    const y = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(2), hlc });
    const { store } = merge(x.store, y.store);
    expect(ids(store)).toEqual([x.entry.id, y.entry.id].sort());
  });
});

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
