import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { append, computeId, createIdentity, emptyStore, verifyEntry, hexToBytes, bytesToHex, type Entry, type Store, type Identity } from "@seance/core";

const arbSeed = fc.uint8Array({ minLength: 32, maxLength: 32 });
const arbHlc = fc.record({ wall: fc.maxSafeNat(), counter: fc.nat(1000) });
const arbInput = fc.record({
  kind: fc.string({ maxLength: 12 }),
  body: fc.uint8Array({ maxLength: 64 }),
  hlc: arbHlc,
});
const opts = { numRuns: 200 };

function build(id: Identity, inputs: Array<{ kind: string; body: Uint8Array; hlc: { wall: number; counter: number } }>) {
  let store: Store = emptyStore();
  const entries: Entry[] = [];
  for (const i of inputs) {
    const r = append(store, id, i);
    store = r.store;
    entries.push(r.entry);
  }
  return { store, entries };
}

describe("identity", () => {
  it("is deterministic and sign/verify round-trips", () => {
    fc.assert(
      fc.property(arbSeed, fc.uint8Array({ maxLength: 50 }), (seed, msg) => {
        const a = createIdentity(seed);
        const b = createIdentity(seed);
        expect(a.id).toBe(b.id);
        expect(a.id).toMatch(/^[0-9a-f]{64}$/);
        expect(a.sign(msg)).toBe(b.sign(msg));
      }),
      { numRuns: 50 },
    );
  });

  it("rejects bad seed length", () => {
    expect(() => createIdentity(new Uint8Array(31))).toThrow(RangeError);
  });
});

describe("append", () => {
  it("builds a linked chain with seq 0..n-1 and valid entries", () => {
    fc.assert(
      fc.property(arbSeed, fc.array(arbInput, { minLength: 1, maxLength: 8 }), (seed, inputs) => {
        const { entries } = build(createIdentity(seed), inputs);
        entries.forEach((e, i) => {
          expect(e.seq).toBe(i);
          expect(e.prev).toBe(i === 0 ? null : entries[i - 1]!.id);
          expect(verifyEntry(e)).toEqual([]);
        });
      }),
      opts,
    );
  });

  it("does not mutate the input store or the caller's body bytes", () => {
    fc.assert(
      fc.property(arbSeed, arbInput, (seed, input) => {
        const id = createIdentity(seed);
        const s0 = emptyStore();
        const bodyCopy = input.body.slice();
        const { store, entry } = append(s0, id, input);
        expect(s0.entries.size).toBe(0);
        expect(store.entries.get(entry.id)).toBe(entry);
        input.body.fill(7);
        expect(entry.body).toEqual(bodyCopy);
      }),
      opts,
    );
  });

  it("is deterministic: same seed and inputs give identical entries", () => {
    fc.assert(
      fc.property(arbSeed, fc.array(arbInput, { minLength: 1, maxLength: 5 }), (seed, inputs) => {
        const a = build(createIdentity(seed), inputs).entries;
        const b = build(createIdentity(seed), inputs).entries;
        expect(a).toEqual(b);
      }),
      opts,
    );
  });

  it("records deps on other authors' heads and rejects unknown or own-author deps", () => {
    const alice = createIdentity(new Uint8Array(32).fill(1));
    const bob = createIdentity(new Uint8Array(32).fill(2));
    const hlc = { wall: 1, counter: 0 };
    const a = append(emptyStore(), alice, { kind: "x", body: new Uint8Array(), hlc });
    const b = append(a.store, bob, { kind: "y", body: new Uint8Array(), hlc, deps: { [alice.id]: a.entry.id } });
    expect(b.entry.deps).toEqual({ [alice.id]: a.entry.id });
    expect(verifyEntry(b.entry)).toEqual([]);

    const bogus = "0".repeat(64);
    expect(() => append(a.store, bob, { kind: "y", body: new Uint8Array(), hlc, deps: { [alice.id]: bogus } })).toThrow();
    expect(() => append(a.store, bob, { kind: "y", body: new Uint8Array(), hlc, deps: { [bob.id]: a.entry.id } })).toThrow();
  });
});

describe("verifyEntry", () => {
  const base = () => {
    const id = createIdentity(new Uint8Array(32).fill(9));
    const first = append(emptyStore(), id, { kind: "k", body: Uint8Array.of(1, 2, 3), hlc: { wall: 5, counter: 1 } });
    const second = append(first.store, id, { kind: "k", body: Uint8Array.of(4), hlc: { wall: 6, counter: 0 } });
    return second.entry;
  };

  it("any change to a content field is detected", () => {
    const e = base();
    const mutants: Entry[] = [
      { ...e, seq: e.seq + 1 },
      { ...e, prev: "f".repeat(64) },
      { ...e, kind: e.kind + "!" },
      { ...e, body: Uint8Array.of(...e.body, 0) },
      { ...e, hlc: { ...e.hlc, wall: e.hlc.wall + 1 } },
      { ...e, hlc: { ...e.hlc, counter: e.hlc.counter + 1 } },
      { ...e, deps: { ["a".repeat(64)]: "b".repeat(64) } },
      { ...e, author: createIdentity(new Uint8Array(32).fill(3)).id },
    ];
    for (const m of mutants) expect(verifyEntry(m).length).toBeGreaterThan(0);
  });

  it("any single bit flip in body or sig is detected", () => {
    const e = base();
    fc.assert(
      fc.property(fc.nat(), fc.integer({ min: 0, max: 7 }), (pos, bit) => {
        const body = e.body.slice();
        body[pos % body.length]! ^= 1 << bit;
        expect(verifyEntry({ ...e, body })).not.toEqual([]);

        const sig = hexToBytes(e.sig);
        sig[pos % sig.length]! ^= 1 << bit;
        expect(verifyEntry({ ...e, sig: bytesToHex(sig) })).toContainEqual({ type: "bad-signature", id: e.id });
      }),
      opts,
    );
  });

  it("re-hashing a tampered entry still fails the signature", () => {
    const e = base();
    const forged = { ...e, kind: "forged" };
    // Attacker recomputes id but cannot re-sign.
    forged.id = computeId(forged);
    expect(verifyEntry(forged)).toContainEqual({ type: "bad-signature", id: forged.id });
  });

  it("never throws on garbage", () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(() => verifyEntry(x as Entry)).not.toThrow();
        expect(verifyEntry(x as Entry).length).toBeGreaterThan(0);
      }),
      opts,
    );
  });

  it("flags seq/prev inconsistency", () => {
    const e = base();
    const forged = { ...e, prev: null };
    expect(verifyEntry(forged).some((x) => x.type === "broken-link")).toBe(true);
  });
});
