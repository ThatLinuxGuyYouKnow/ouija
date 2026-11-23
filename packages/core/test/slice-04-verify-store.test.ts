import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  append, authors, chainOf, computeId, createIdentity, decode, emptyStore, encode, hexToBytes,
  storeOf, verifyEntry, verifyStore, verifySignature,
  type Entry, type Identity, type Store, type Value,
} from "@seance/core";
import { arbOps, buildStore, idents, independentlyValid, mutations, shuffle, tamper } from "./helpers.js";

const opts = { numRuns: 60 };

describe("slice 4: verifyStore", () => {
  it("a store built only with append has no evidence", () => {
    fc.assert(fc.property(arbOps, (ops) => { expect(verifyStore(buildStore(ops))).toEqual([]); }), opts);
  });

  it("evidence does not depend on insertion order", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, seed, target, m, pos) => {
        const bad = tamper(buildStore(ops), target, m, pos, false);
        const shuffled = storeOf(shuffle([...bad.entries.values()], seed));
        expect(verifyStore(shuffled)).toEqual(verifyStore(bad));
      }),
      opts,
    );
  });

  it("any single-field tamper, in place, is detected", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, target, m, pos) => {
        expect(verifyStore(tamper(buildStore(ops), target, m, pos, false)).length).toBeGreaterThan(0);
      }),
      opts,
    );
  });

  it("any tamper with a recomputed id is detected (bad signature, or broken link on the successor)", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, target, m, pos) => {
        expect(verifyStore(tamper(buildStore(ops), target, m, pos, true)).length).toBeGreaterThan(0);
      }),
      opts,
    );
  });

  it("removing a non-final entry leaves a broken link on its successor", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), (ops, pick) => {
        const store = buildStore(ops);
        const withSuccessor = [...store.entries.values()].filter((e) =>
          [...store.entries.values()].some((s) => s.prev === e.id),
        );
        fc.pre(withSuccessor.length > 0);
        const gone = withSuccessor[pick % withSuccessor.length]!;
        const next = [...store.entries.values()].find((s) => s.prev === gone.id)!;
        const m = new Map(store.entries);
        m.delete(gone.id);
        expect(verifyStore({ entries: m })).toContainEqual({ type: "broken-link", id: next.id });
      }),
      opts,
    );
  });

  it("a self-signed entry that skips a seq or points at the wrong prev is a broken link", () => {
    const me = idents[0]!;
    const hlc = { wall: 1, counter: 0 };
    let s = emptyStore();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = append(s, me, { kind: "k", body: Uint8Array.of(i), hlc });
      s = r.store;
      ids.push(r.entry.id);
    }
    const unsigned = { author: me.id, seq: 3, prev: ids[0]!, deps: {}, kind: "k", body: Uint8Array.of(9), hlc };
    const id = computeId(unsigned);
    const forged: Entry = { ...unsigned, id, sig: me.sign(hexToBytes(id)) };
    expect(verifyEntry(forged)).toEqual([]); // valid on its own
    const store = storeOf([...s.entries.values(), forged]);
    expect(verifyStore(store)).toEqual([{ type: "broken-link", id }]);
  });

  it("a prev that points at another author's entry is a broken link", () => {
    const [a, b] = idents as [Identity, Identity];
    const hlc = { wall: 1, counter: 0 };
    const ea = append(emptyStore(), a, { kind: "k", body: Uint8Array.of(1), hlc });
    const unsigned = { author: b.id, seq: 1, prev: ea.entry.id, deps: {}, kind: "k", body: Uint8Array.of(2), hlc };
    const id = computeId(unsigned);
    const forged: Entry = { ...unsigned, id, sig: b.sign(hexToBytes(id)) };
    expect(verifyStore(storeOf([ea.entry, forged]))).toEqual([{ type: "broken-link", id }]);
  });

  it("a store key that differs from the entry id is bad-id", () => {
    const e = append(emptyStore(), idents[0]!, { kind: "k", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } }).entry;
    const key = "c".repeat(64);
    expect(verifyStore({ entries: new Map([[key, e]]) })).toEqual([{ type: "bad-id", id: key }]);
  });

  it("dropping the newest entries is NOT visible from the store alone, but the earlier-seen head is missing", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const author = idents[ops[0]!.who]!.id;
        const head = chainOf(store, author).at(-1)!;
        const m = new Map(store.entries);
        m.delete(head.id);
        const truncated = { entries: m };
        const dependents = [...m.values()].some((e) => e.prev === head.id);
        fc.pre(!dependents);
        expect(verifyStore(truncated)).toEqual([]);
        expect(truncated.entries.has(head.id)).toBe(false); // detectable by whoever remembers `head.id`
      }),
      opts,
    );
  });

  it("authors and chainOf index the store", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const as = authors(store);
        expect(as).toEqual([...as].sort());
        expect(new Set(as).size).toBe(as.length);
        let total = 0;
        for (const a of as) {
          const chain = chainOf(store, a);
          total += chain.length;
          chain.forEach((e, i) => { expect(e.seq).toBe(i); });
        }
        expect(total).toBe(store.entries.size);
      }),
      opts,
    );
  });
});

describe("slice 4 on top of slices 1..3", () => {
  it("verifyStore agrees with an independent raw-noble/raw-sha256 checker on clean and tampered stores", () => {
    fc.assert(
      fc.property(arbOps, fc.boolean(), fc.nat(), fc.constantFrom(...mutations), fc.nat(), fc.boolean(), (ops, doTamper, t, m, pos, rehash) => {
        const base = buildStore(ops);
        const store = doTamper ? tamper(base, t, m, pos, rehash) : base;
        expect(verifyStore(store).length === 0).toBe(independentlyValid(store));
      }),
      opts,
    );
  });

  it("every per-entry evidence from slice 3 also appears in verifyStore", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, t, m, pos) => {
        const store = tamper(buildStore(ops), t, m, pos, false);
        const all = verifyStore(store);
        for (const e of store.entries.values()) {
          for (const ev of verifyEntry(e)) expect(all).toContainEqual(ev);
        }
      }),
      opts,
    );
  });

  it("a whole store survives an encode/decode round trip and still verifies clean", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const wire = decode(encode([...store.entries.values()] as unknown as Value)) as unknown as Entry[];
        expect(verifyStore(storeOf(wire))).toEqual([]);
        expect(wire.every((e) => verifySignature(e.sig, hexToBytes(e.id), e.author))).toBe(true);
      }),
      opts,
    );
  });

  it("a signature copied onto a different entry never validates (slice 2 binding)", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const es = [...buildStore(ops).entries.values()];
        const [a, b] = [es[0]!, es[1]!];
        expect(verifySignature(a.sig, hexToBytes(b.id), b.author)).toBe(false);
      }),
      opts,
    );
  });
});
