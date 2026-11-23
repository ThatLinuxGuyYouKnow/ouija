import { describe, it, expect } from "vitest";
import fc from "fast-check";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex as rawHex } from "@noble/hashes/utils";
import {
  append, authors, chainOf, computeId, createIdentity, decode, emptyStore, encode, hexToBytes, bytesToHex,
  storeOf, verifyEntry, verifyStore, verifySignature,
  type Entry, type Identity, type Store, type Value,
} from "@seance/core";

const opts = { numRuns: 60 };
const idents: Identity[] = [1, 2, 3].map((n) => createIdentity(new Uint8Array(32).fill(n)));

const arbOp = fc.record({
  who: fc.integer({ min: 0, max: 2 }),
  withDep: fc.boolean(),
  kind: fc.string({ maxLength: 8 }),
  body: fc.uint8Array({ minLength: 1, maxLength: 16 }),
  hlc: fc.record({ wall: fc.maxSafeNat(), counter: fc.nat(100) }),
});
const arbOps = fc.array(arbOp, { minLength: 2, maxLength: 9 });

/** Builds one shared store as if three authors had already synced. */
type Op = typeof arbOp extends fc.Arbitrary<infer T> ? T : never;
function buildStore(ops: Op[]): Store {
  let store = emptyStore();
  for (const op of ops) {
    const me = idents[op.who]!;
    const deps: Record<string, string> = {};
    if (op.withDep) {
      const other = idents[(op.who + 1) % 3]!;
      const head = chainOf(store, other.id).at(-1);
      if (head) deps[other.id] = head.id;
    }
    store = append(store, me, { kind: op.kind, body: op.body, hlc: op.hlc, deps }).store;
  }
  return store;
}

type Mutation = "kind" | "body" | "seq" | "wall" | "prev" | "deps" | "sig" | "author";
const mutations: Mutation[] = ["kind", "body", "seq", "wall", "prev", "deps", "sig", "author"];

function mutate(e: Entry, m: Mutation, pos: number): Entry {
  switch (m) {
    case "kind": return { ...e, kind: e.kind + "!" };
    case "body": return { ...e, body: Uint8Array.of(...e.body, 1) };
    case "seq": return { ...e, seq: e.seq + 1 };
    case "wall": return { ...e, hlc: { ...e.hlc, wall: e.hlc.wall + 1 } };
    case "prev": return { ...e, prev: e.prev === null ? "f".repeat(64) : e.prev.replace(/./, (c) => (c === "0" ? "1" : "0")) };
    case "deps": return { ...e, deps: { ...e.deps, ["a".repeat(64)]: "b".repeat(64) } };
    case "sig": {
      const s = hexToBytes(e.sig);
      s[pos % s.length]! ^= 1;
      return { ...e, sig: bytesToHex(s) };
    }
    case "author": return { ...e, author: idents.find((i) => i.id !== e.author)!.id };
  }
}

/** Replace one entry in place (store key unchanged), or re-key it under a recomputed id. */
function tamper(store: Store, target: number, m: Mutation, pos: number, rehash: boolean): Store {
  const all = [...store.entries.entries()];
  const [key, e] = all[target % all.length]!;
  let changed = mutate(e, m, pos);
  const m2 = new Map(store.entries);
  if (rehash && m !== "sig") {
    m2.delete(key);
    changed = { ...changed, id: computeId(changed) };
    m2.set(changed.id, changed);
  } else {
    m2.set(key, changed);
  }
  return { entries: m2 };
}

const shuffle = <T,>(xs: T[], seed: number): T[] =>
  xs.map((x, i) => ({ x, k: Math.sin(seed + i * 12.9898) })).sort((a, b) => a.k - b.k).map((o) => o.x);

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

/** Independent re-implementation using only raw primitives and hand-built bytes. */
function independentlyValid(store: Store): boolean {
  for (const [key, e] of store.entries) {
    if (key !== e.id) return false;
    const bytes = encode({
      author: e.author, seq: e.seq, prev: e.prev, deps: e.deps, kind: e.kind, body: e.body,
      hlc: { wall: e.hlc.wall, counter: e.hlc.counter },
    } as Value);
    if (rawHex(sha256(bytes)) !== e.id) return false;
    try {
      if (!ed.verify(hexToBytes(e.sig), hexToBytes(e.id), hexToBytes(e.author))) return false;
    } catch {
      return false;
    }
    if (e.seq === 0) {
      if (e.prev !== null) return false;
    } else {
      const p = e.prev === null ? undefined : store.entries.get(e.prev);
      if (!p || p.author !== e.author || p.seq !== e.seq - 1) return false;
    }
  }
  return true;
}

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
