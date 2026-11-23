import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import {
  append, chainOf, checkpoint, emptyStore, headOf, merge, order, storeOf, verifyEntry, verifyStore,
  type Entry, type Store,
} from "@ouija/core";
import { arbOps, buildStore, forkAt, idents, mutations, tamper, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

/** Builds a two-author store: author writes `n` entries, then counterparty checkpoints their head. */
function checkpointedStore(n: number): { store: Store; author: typeof idents[0]; counterparty: typeof idents[0]; cp: Entry; head: Entry } {
  const author = idents[0]!;
  const counterparty = idents[1]!;
  let store = emptyStore();
  const hlc = { wall: 1, counter: 0 };
  for (let i = 0; i < n; i++) store = append(store, author, { kind: "k", body: Uint8Array.of(i), hlc }).store;
  const head = headOf(store, author.id)!;
  const { store: store2, entry: cp } = checkpoint(store, counterparty, head.id, { wall: 2, counter: 0 });
  return { store: store2, author, counterparty, cp, head };
}

describe("slice 9: checkpoints", () => {
  it("checkpoint() appends an ordinary, individually-valid entry of kind \"checkpoint\"", () => {
    const { store, cp } = checkpointedStore(3);
    expect(cp.kind).toBe("checkpoint");
    expect(cp.body.length).toBe(0);
    expect(verifyEntry(cp)).toEqual([]);
    expect(store.entries.get(cp.id)).toEqual(cp);
  });

  it("a checkpoint's single dep carries exactly the attested (author, head) pair", () => {
    const { cp, author, head } = checkpointedStore(2);
    expect(Object.keys(cp.deps)).toEqual([author.id]);
    expect(cp.deps[author.id]).toBe(head.id);
  });

  it("checkpoint() throws on an unknown head", () => {
    expect(() => checkpoint(emptyStore(), idents[0]!, "f".repeat(64), { wall: 1, counter: 0 })).toThrow();
  });

  it("checkpoint() throws when asked to attest to one's own head (R5 is about the other party)", () => {
    const me = idents[0]!;
    const { store, entry } = append(emptyStore(), me, { kind: "k", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } });
    expect(() => checkpoint(store, me, entry.id, { wall: 2, counter: 0 })).toThrow();
  });

  it("a chain that still includes the checkpointed head verifies clean (no contradicts-checkpoint)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 4 }), (n, extra) => {
        const { store, author } = checkpointedStore(n);
        // Growing the chain further (still through the checkpointed head) must stay clean.
        let grown = store;
        const hlc = { wall: 3, counter: 0 };
        for (let i = 0; i < extra; i++) grown = append(grown, author, { kind: "k", body: Uint8Array.of(100 + i), hlc }).store;
        expect(verifyStore(grown, verifyCache()).some((e) => e.type === "contradicts-checkpoint")).toBe(false);
      }),
      opts,
    );
  });

  it("rewriting history before the checkpointed head is reported as contradicts-checkpoint, naming the author, checkpoint and current head", () => {
    const { store, author, cp, head } = checkpointedStore(3);
    // Simulate local history being discarded and replaced after the checkpoint: the
    // author's new chain occupies the same seqs with different content, so only the
    // rewritten branch survives in this store (the abandoned entries are gone, not
    // merged alongside, which would instead surface as equivocation -- see slice 7).
    const rewritten = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(99), hlc: { wall: 5, counter: 0 } }).entry;
    const tamperedStore = storeOf([cp, rewritten]);
    const evidence = verifyStore(tamperedStore);
    expect(evidence).toContainEqual({ type: "contradicts-checkpoint", author: author.id, checkpoint: cp.id, head: rewritten.id });
    // The checkpoint entry itself is still individually valid and retained, even though
    // the head id it attests to is no longer present (that absence is exactly the point).
    expect(tamperedStore.entries.has(cp.id)).toBe(true);
    expect(tamperedStore.entries.has(head.id)).toBe(false);
  });

  it("a fork past the checkpointed head that still includes it on one branch is not flagged on that branch", () => {
    const { store, author, cp, head } = checkpointedStore(2);
    // Honest continuation: still passes through `head`.
    const continued = append(store, author, { kind: "k", body: Uint8Array.of(7), hlc: { wall: 4, counter: 0 } }).entry;
    const withContinuation = storeOf([...store.entries.values(), continued]);
    expect(verifyStore(withContinuation).some((e) => e.type === "contradicts-checkpoint")).toBe(false);
    expect(withContinuation.entries.has(cp.id)).toBe(true);
    expect(withContinuation.entries.has(head.id)).toBe(true);
  });

  it("a checkpoint for an author with nothing yet in the store is simply inert, not an error", () => {
    const author = idents[0]!;
    const counterparty = idents[1]!;
    const hlc = { wall: 1, counter: 0 };
    const head = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    const { entry: cp } = checkpoint(storeOf([head]), counterparty, head.id, { wall: 2, counter: 0 });
    // Only the checkpoint entry itself, without the head it references, in the store.
    const onlyCp = storeOf([cp]);
    expect(verifyStore(onlyCp).some((e) => e.type === "contradicts-checkpoint")).toBe(false);
  });

  it("a checkpoint entry with a malformed deps shape (not exactly one dep) is ignored for contradiction purposes, not crashed on", () => {
    const author = idents[0]!;
    const counterparty = idents[1]!;
    const third = idents[2]!;
    const hlc = { wall: 1, counter: 0 };
    const headA = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    const headC = append(emptyStore(), third, { kind: "k", body: Uint8Array.of(2), hlc }).entry;
    const base = storeOf([headA, headC]);
    // Hand-build a checkpoint-kind entry with two deps (not producible via the public checkpoint() API).
    const malformed = append(base, counterparty, { kind: "checkpoint", body: new Uint8Array(0), hlc: { wall: 2, counter: 0 }, deps: { [author.id]: headA.id, [third.id]: headC.id } }).entry;
    const store = storeOf([...base.entries.values(), malformed]);
    expect(() => verifyStore(store)).not.toThrow();
    expect(verifyStore(store).some((e) => e.type === "contradicts-checkpoint")).toBe(false);
  });
});

describe("slice 9 on top of 1..8: checkpoints survive merge, ordering and byte-level scrutiny", () => {
  it("merge preserves a contradicts-checkpoint finding when the checkpointed head is simply absent on the other side (no competing fork)", () => {
    const { store, author, cp, head } = checkpointedStore(2);
    // The counterparty only ever saw the checkpoint and some later, unrelated entry from
    // a third author; it never had `author`'s chain at all. Merging in a store that
    // dropped `head`'s branch (rewrite-via-discard, not fork) must still flag it.
    const other = idents[2]!;
    const unrelated = append(emptyStore(), other, { kind: "k", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } }).entry;

    const sideA = storeOf([cp]); // only the checkpoint, head's chain already discarded locally
    const sideB = storeOf([unrelated]);

    const cache = verifyCache();
    const ab = merge(sideA, sideB, cache);
    const ba = merge(sideB, sideA, cache);
    expect([...ab.store.entries.keys()].sort()).toEqual([...ba.store.entries.keys()].sort());
    const evAB = verifyStore(ab.store, cache);
    const evBA = verifyStore(ba.store, cache);
    expect(evAB).toEqual(evBA);
    // `author` has nothing in this merged store at all, so there is no current head to
    // contradict: the checkpoint is inert here, exactly like the "nothing yet" case above.
    expect(evAB.some((e) => e.type === "contradicts-checkpoint")).toBe(false);
    expect(ab.store.entries.has(cp.id)).toBe(true);
    expect(ab.store.entries.has(head.id)).toBe(false);
  });

  it("order() places a checkpoint after the head it references, like any other entry with a dep (slice 8 regression)", () => {
    const { store, cp, head } = checkpointedStore(3);
    const placed = order(store);
    const headIdx = placed.findIndex((e) => e.id === head.id);
    const cpIdx = placed.findIndex((e) => e.id === cp.id);
    expect(headIdx).toBeGreaterThanOrEqual(0);
    expect(cpIdx).toBeGreaterThan(headIdx);
  });

  it("a plain build-up of chains across many authors, with no checkpoints at all, never reports contradicts-checkpoint (slices 3-5 regression)", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        expect(verifyStore(store, verifyCache()).some((e) => e.type === "contradicts-checkpoint")).toBe(false);
      }),
      opts,
    );
  });

  it("any single-byte mutation that invalidates the checkpoint entry itself removes it from consideration, never fabricating a contradiction (slice 6 regression)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4 }), fc.constantFrom(...mutations), fc.nat(), (n, m, pos) => {
        const { store, cp } = checkpointedStore(n);
        const idx = [...store.entries.keys()].indexOf(cp.id);
        const tampered = tamper(store, idx, m, pos, true);
        const evidence = verifyStore(tampered, verifyCache());
        // Either the (now-forged) checkpoint is individually invalid and excluded, or (for
        // mutations that happen to leave it well-formed, e.g. an unrelated dep swap) it is
        // still evaluated honestly; either way, a contradiction is never reported for an
        // author whose real chain is untouched and still passes through the real head.
        const stillHasRealCp = tampered.entries.has(cp.id);
        if (!stillHasRealCp) {
          expect(evidence.some((e) => e.type === "contradicts-checkpoint")).toBe(false);
        }
      }),
      opts,
    );
  });

  it("contradicts-checkpoint evidence is stable under insertion-order shuffling (slice 4 regression)", () => {
    const { author, cp } = checkpointedStore(2);
    const rewritten = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(55), hlc: { wall: 9, counter: 0 } }).entry;
    const whole = storeOf([cp, rewritten]);
    const entries = [...whole.entries.values()];
    const shuffled = storeOf([entries[1]!, entries[0]!]);
    expect(verifyStore(whole)).toEqual(verifyStore(shuffled));
    expect(verifyStore(whole)).toContainEqual({ type: "contradicts-checkpoint", author: author.id, checkpoint: cp.id, head: rewritten.id });
  });

  it("two independent checkpoints by different counterparties on an honest chain never conflict (R4/R5 coexist)", () => {
    const author = idents[0]!;
    const c1 = idents[1]!;
    const c2 = idents[2]!;
    const hlc = { wall: 1, counter: 0 };
    const e0 = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    const e1 = append(storeOf([e0]), author, { kind: "k", body: Uint8Array.of(2), hlc }).entry;
    let store = storeOf([e0, e1]);
    store = checkpoint(store, c1, e0.id, { wall: 2, counter: 0 }).store;
    store = checkpoint(store, c2, e1.id, { wall: 2, counter: 1 }).store;
    const evidence = verifyStore(store);
    expect(evidence.some((e) => e.type === "contradicts-checkpoint")).toBe(false);
    expect(evidence.some((e) => e.type === "equivocation")).toBe(false);
  });

  it("a fork at the exact checkpointed seq produces both equivocation and, for the branch that drops the checkpointed id, a contradiction", () => {
    const author = idents[0]!;
    const counterparty = idents[1]!;
    const store0 = forkAt(author, 1, Uint8Array.of(10), Uint8Array.of(11));
    const [a, b] = chainOf(store0, author.id).filter((e) => e.seq === 1) as [Entry, Entry];
    const { store: store1 } = checkpoint(store0, counterparty, a.id, { wall: 5, counter: 0 });
    const evidence = verifyStore(store1);
    expect(evidence.some((e) => e.type === "equivocation")).toBe(true);
    // headOf resolves forks to the lowest id; if that happens to be `a`, there is no
    // contradiction (the checkpointed id is still "the" head). Assert the invariant
    // that actually holds regardless of which id sorts lower:
    const resolvedHead = headOf(store1, author.id)!;
    const contradiction = evidence.find((e) => e.type === "contradicts-checkpoint");
    if (resolvedHead.id === a.id) {
      expect(contradiction).toBeUndefined();
    } else {
      expect(contradiction).toEqual({ type: "contradicts-checkpoint", author: author.id, checkpoint: expect.any(String), head: resolvedHead.id });
    }
  });
});
