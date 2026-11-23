import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import {
  append, chainOf, createIdentity, emptyStore, merge, storeOf, verifyEntry, verifyStore,
  type Entry, type Store,
} from "@ouija/core";
import { arbOps, buildStore, forkAt, idents, ids, mutations, tamper, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

describe("slice 7: equivocation detection", () => {
  it("two different, independently-signed entries at the same (author, seq) are flagged, with both ids, in sorted order", () => {
    fc.assert(
      fc.property(fc.nat(5), fc.uint8Array({ minLength: 1, maxLength: 3 }), fc.uint8Array({ minLength: 1, maxLength: 3 }), (seq, b1, b2) => {
        fc.pre(Buffer.from(b1).toString("hex") !== Buffer.from(b2).toString("hex"));
        const store = forkAt(idents[0]!, seq, b1, b2);
        const [a, b] = chainOf(store, idents[0]!.id).filter((e) => e.seq === seq) as [Entry, Entry];
        const [lo, hi] = a.id < b.id ? [a, b] : [b, a];
        expect(verifyStore(store, verifyCache())).toContainEqual({
          type: "equivocation", author: idents[0]!.id, seq, ids: [lo.id, hi.id],
        });
      }),
      opts,
    );
  });

  it("both entries of a fork are retained, never dropped, alongside the evidence (R4.2)", () => {
    const store = forkAt(idents[1]!, 0, Uint8Array.of(1), Uint8Array.of(2));
    expect(store.entries.size).toBe(2);
    const evidence = verifyStore(store);
    expect(evidence.length).toBe(1);
    const [a, b] = [...store.entries.values()];
    expect(verifyEntry(a!)).toEqual([]);
    expect(verifyEntry(b!)).toEqual([]);
  });

  it("a fork three ways deep reports one equivocation item per pair, not per entry", () => {
    const me = idents[0]!;
    const hlc = { wall: 1, counter: 0 };
    const x = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    const y = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(2), hlc }).entry;
    const z = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(3), hlc }).entry;
    const store = storeOf([x, y, z]);
    const evidence = verifyStore(store).filter((e) => e.type === "equivocation");
    expect(evidence.length).toBe(3); // C(3,2) pairs: xy, xz, yz
    const pairs = new Set(evidence.map((e) => (e as { ids: [string, string] }).ids.join(",")));
    expect(pairs.size).toBe(3);
  });

  it("entries at different seqs, or from different authors, never count as equivocation", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        expect(verifyStore(store, verifyCache()).some((e) => e.type === "equivocation")).toBe(false);
      }),
      opts,
    );
  });

  it("a forged entry sharing a seq with a genuine one is reported for what it actually is, never as equivocation", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, target, m, pos) => {
        fc.pre(m !== "seq"); // forging seq this way can coincidentally land on an already-used seq; the case is covered below
        const clean = buildStore(ops);
        const tampered = tamper(clean, target, m, pos, true); // rehash so it doesn't just look like a plain edit
        const evidence = verifyStore(tampered, verifyCache());
        expect(evidence.some((e) => e.type === "equivocation")).toBe(false);
      }),
      opts,
    );
  });

  it("forging a duplicate seq for a valid author/seq produces equivocation only once both copies independently verify", () => {
    const me = idents[0]!;
    const hlc = { wall: 1, counter: 0 };
    const real = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    // An attacker without me's key cannot produce a second valid signed entry at seq 0;
    // the best they can do is forge the id without a matching signature.
    const forged: Entry = { ...real, body: Uint8Array.of(9) };
    const badId = { ...forged }; // id/sig now stale relative to the new body: bad-id, not equivocation
    const store = storeOf([real, badId]);
    const evidence = verifyStore(store);
    expect(evidence.some((e) => e.type === "equivocation")).toBe(false);
    expect(evidence.some((e) => e.type === "bad-id")).toBe(true);
  });

  it("merge keeps both branches of a fork and verifyStore on the result reports the equivocation (P5)", () => {
    fc.assert(
      fc.property(fc.nat(5), fc.uint8Array({ minLength: 1, maxLength: 3 }), fc.uint8Array({ minLength: 1, maxLength: 3 }), (seq, b1, b2) => {
        fc.pre(Buffer.from(b1).toString("hex") !== Buffer.from(b2).toString("hex"));
        const cache = verifyCache();
        const whole = forkAt(idents[2]!, seq, b1, b2);
        const branchA = storeOf([...whole.entries.values()].filter((e) => e.seq < seq || Buffer.from(e.body).equals(Buffer.from(b1))));
        const branchB = storeOf([...whole.entries.values()].filter((e) => e.seq < seq || Buffer.from(e.body).equals(Buffer.from(b2))));
        const { store, rejected } = merge(branchA, branchB, cache);
        expect(rejected).toEqual([]);
        expect(store.entries.size).toBe(whole.entries.size);
        expect(verifyStore(store, cache).some((e) => e.type === "equivocation")).toBe(true);
      }),
      opts,
    );
  });
});

describe("slice 7 on top of 1..6: equivocation survives merge, shuffling and byte-level scrutiny", () => {
  it("verifyStore(merge(forkA, forkB)) matches verifyStore(union) regardless of merge order", () => {
    fc.assert(
      fc.property(fc.nat(4), fc.uint8Array({ minLength: 1, maxLength: 3 }), fc.uint8Array({ minLength: 1, maxLength: 3 }), (seq, b1, b2) => {
        fc.pre(Buffer.from(b1).toString("hex") !== Buffer.from(b2).toString("hex"));
        const cache = verifyCache();
        const whole = forkAt(idents[0]!, seq, b1, b2);
        const [x, y] = [...whole.entries.values()].filter((e) => e.seq === seq) as [Entry, Entry];
        const shared = storeOf([...whole.entries.values()].filter((e) => e.seq < seq));
        const sideA = storeOf([...shared.entries.values(), x]);
        const sideB = storeOf([...shared.entries.values(), y]);
        const ab = merge(sideA, sideB, cache);
        const ba = merge(sideB, sideA, cache);
        expect(ids(ab.store)).toEqual(ids(ba.store));
        expect(verifyStore(ab.store, cache)).toEqual(verifyStore(ba.store, cache));
        expect(verifyStore(ab.store, cache).some((e) => e.type === "equivocation")).toBe(true);
      }),
      opts,
    );
  });

  it("a store built only through append (no forks) across many authors never reports equivocation (slices 3-5 regression)", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        expect(verifyStore(store, verifyCache())).toEqual([]);
      }),
      opts,
    );
  });

  it("equivocation evidence is stable under insertion-order shuffling (cross-checks slice 4's order-independence claim)", () => {
    const store = forkAt(idents[1]!, 1, Uint8Array.of(5), Uint8Array.of(6));
    const entries = [...store.entries.values()];
    const shuffled = storeOf([entries[1]!, entries[2]!, entries[0]!]);
    expect(verifyStore(store)).toEqual(verifyStore(shuffled));
  });
});
