import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import { append, chainOf, emptyStore, merge, storeOf, verifyStore, type Entry, type Store } from "@ouija/core";
import {
  PROTOCOL_VERSION, UnsupportedVersionError, assertMessage, deltaMessage, fullMessage, summarize, summaryMessage,
  delta, type Summary,
} from "@ouija/sync";
import { arbCuts, arbMask, arbOps, buildStore, idents, ids, prefixSplit, split, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

describe("slice 1: message types and summary/delta", () => {
  it("summaryMessage/deltaMessage/fullMessage all carry the current protocol version and their own type tag", () => {
    const store = buildStore([]);
    expect(summaryMessage(store)).toMatchObject({ v: PROTOCOL_VERSION, type: "summary" });
    expect(deltaMessage([])).toMatchObject({ v: PROTOCOL_VERSION, type: "delta", entries: [] });
    expect(fullMessage(store)).toMatchObject({ v: PROTOCOL_VERSION, type: "full" });
  });

  it("assertMessage accepts well-formed messages of the current version and rejects everything else", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        expect(() => assertMessage(summaryMessage(store))).not.toThrow();
        expect(() => assertMessage(deltaMessage([...store.entries.values()]))).not.toThrow();
        expect(() => assertMessage(fullMessage(store))).not.toThrow();
      }),
      opts,
    );
    expect(() => assertMessage(null)).toThrow();
    expect(() => assertMessage(42)).toThrow();
    expect(() => assertMessage({})).toThrow(UnsupportedVersionError);
    expect(() => assertMessage({ v: PROTOCOL_VERSION + 1, type: "summary", summary: {} })).toThrow(UnsupportedVersionError);
    expect(() => assertMessage({ v: PROTOCOL_VERSION, type: "nonsense" })).toThrow(TypeError);
  });

  it("summarize(store) reports, per author, the max seq and every id reached at that seq", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const summary = summarize(store);
        for (const author of idents.map((i) => i.id)) {
          const chain = chainOf(store, author);
          if (chain.length === 0) {
            expect(summary[author]).toBeUndefined();
            continue;
          }
          const maxSeq = chain[chain.length - 1]!.seq;
          const frontier = chain.filter((e) => e.seq === maxSeq).map((e) => e.id).sort();
          expect(summary[author]).toEqual({ seq: maxSeq, ids: frontier });
        }
      }),
      opts,
    );
  });

  it("delta(store, summarize(store)) is empty: a peer never needs anything it already fully summarized", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        expect(delta(store, summarize(store))).toEqual([]);
      }),
      opts,
    );
  });

  it("delta(store, {}) is every entry in the store: an empty summary means the peer has nothing", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const d = delta(store, {});
        expect(d.map((e) => e.id).sort()).toEqual(ids(store));
      }),
      opts,
    );
  });

  it("delta is exactly what the peer is missing: applying it via merge reconstructs the sender's store (R1.2)", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const cache = verifyCache();
        const whole = buildStore(ops);
        const [mine, theirs] = prefixSplit(whole, cuts);
        const d = delta(mine, summarize(theirs));
        const { store: reconstructed, rejected } = merge(theirs, storeOf(d), cache);
        expect(rejected).toEqual([]);
        expect(ids(reconstructed)).toEqual(ids(merge(mine, theirs, cache).store));
      }),
      opts,
    );
  });

  it("delta never includes anything already implied by the peer's summarized frontier", () => {
    fc.assert(
      fc.property(arbOps, arbMask, (ops, mask) => {
        const whole = buildStore(ops);
        const [mine, theirs] = split(whole, mask);
        const theirSummary = summarize(theirs);
        const d = delta(mine, theirSummary);
        for (const e of d) {
          const theirFrontier = theirSummary[e.author];
          if (!theirFrontier) continue;
          const redundant = e.seq < theirFrontier.seq || (e.seq === theirFrontier.seq && theirFrontier.ids.includes(e.id));
          expect(redundant).toBe(false);
        }
      }),
      opts,
    );
  });

  it("a fork sibling at the peer's exact frontier seq is still sent if the peer's summary does not already list its id", () => {
    const author = idents[0]!;
    const hlc = { wall: 1, counter: 0 };
    const a = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    const b = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(2), hlc }).entry;
    const whole = storeOf([a, b]);
    const theirSummary: Summary = { [author.id]: { seq: 0, ids: [a.id] } }; // peer only knows about `a`
    const d = delta(whole, theirSummary);
    expect(d.map((e) => e.id)).toEqual([b.id]);
  });

  it("entries strictly behind the peer's frontier seq are never resent, even for an author with a fork further back", () => {
    const author = idents[0]!;
    const hlc = { wall: 1, counter: 0 };
    const e0 = append(emptyStore(), author, { kind: "k", body: Uint8Array.of(0), hlc }).entry;
    const e1 = append(storeOf([e0]), author, { kind: "k", body: Uint8Array.of(1), hlc }).entry;
    const store = storeOf([e0, e1]);
    const theirSummary: Summary = { [author.id]: { seq: 1, ids: [e1.id] } };
    expect(delta(store, theirSummary)).toEqual([]);
  });
});

describe("slice 1 on top of core: summary/delta is built from the real append/merge/verifyStore, never a mock", () => {
  it("a store built, summarized and delta'd across an arbitrary prefix split always verifies clean after reconstruction when the whole store was clean", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const cache = verifyCache();
        const whole = buildStore(ops);
        expect(verifyStore(whole, cache)).toEqual([]);
        const [mine, theirs] = prefixSplit(whole, cuts);
        const d = delta(mine, summarize(theirs));
        const { store: reconstructed, rejected } = merge(theirs, storeOf(d), cache);
        expect(rejected).toEqual([]);
        expect(verifyStore(reconstructed, cache)).toEqual([]);
      }),
      opts,
    );
  });

  it("summarizing the empty store gives an empty summary, and delta from it against anything is everything (base case)", () => {
    const store = buildStore([{ who: 0, withDep: false, kind: "k", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } }]);
    expect(summarize(emptyStore())).toEqual({});
    expect(delta(store, summarize(emptyStore())).map((e: Entry) => e.id).sort()).toEqual(ids(store));
  });

  it("delta is stable under store insertion-order shuffling (cross-checks core's own order-independence claim)", () => {
    const whole = buildStore([
      { who: 0, withDep: false, kind: "a", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } },
      { who: 1, withDep: true, kind: "b", body: Uint8Array.of(2), hlc: { wall: 2, counter: 0 } },
    ]);
    const entries = [...whole.entries.values()];
    const shuffled: Store = { entries: new Map([...entries].reverse().map((e) => [e.id, e])) };
    expect(summarize(whole)).toEqual(summarize(shuffled));
    expect(delta(whole, {}).map((e) => e.id).sort()).toEqual(delta(shuffled, {}).map((e) => e.id).sort());
  });
});
