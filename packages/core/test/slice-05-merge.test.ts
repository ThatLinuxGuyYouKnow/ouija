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
