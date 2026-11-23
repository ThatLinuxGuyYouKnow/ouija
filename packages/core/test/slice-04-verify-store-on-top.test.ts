import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import {
  append, authors, chainOf, computeId, createIdentity, decode, emptyStore, encode, hexToBytes,
  storeOf, verifyEntry, verifyStore, verifySignature,
  type Entry, type Identity, type Store, type Value,
} from "@ouija/core";
import { arbOps, buildStore, idents, independentlyValid, mutations, shuffle, tamper, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

describe("slice 4 on top of slices 1..3", () => {
  it("verifyStore agrees with an independent raw-noble/raw-sha256 checker on clean and tampered stores", () => {
    fc.assert(
      fc.property(arbOps, fc.boolean(), fc.nat(), fc.constantFrom(...mutations), fc.nat(), fc.boolean(), (ops, doTamper, t, m, pos, rehash) => {
        const base = buildStore(ops);
        const store = doTamper ? tamper(base, t, m, pos, rehash) : base;
        expect(verifyStore(store, verifyCache()).length === 0).toBe(independentlyValid(store));
      }),
      opts,
    );
  });

  it("every per-entry evidence from slice 3 also appears in verifyStore", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, t, m, pos) => {
        const cache = verifyCache();
        const store = tamper(buildStore(ops), t, m, pos, false);
        const all = verifyStore(store, cache);
        for (const e of store.entries.values()) {
          for (const ev of verifyEntry(e, cache)) expect(all).toContainEqual(ev);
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
        expect(verifyStore(storeOf(wire), verifyCache())).toEqual([]);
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
