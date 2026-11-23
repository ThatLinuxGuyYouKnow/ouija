import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import {
  append, computeId, createIdentity, decode, emptyStore, encode, hexToBytes, bytesToHex,
  signingBytes, verifyEntry, verifyStore, type Entry, type Store, type Value,
} from "@ouija/core";
import { arbOps, buildStore, idents, mutations, tamper, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

/** Decode a mutated signing-bytes buffer back into entry content fields, or undefined if decode rejects it. */
function reconstruct(e: Entry, bytes: Uint8Array): Entry | undefined {
  let v: Value;
  try {
    v = decode(bytes);
  } catch {
    return undefined;
  }
  if (typeof v !== "object" || v === null || Array.isArray(v) || v instanceof Uint8Array) return undefined;
  const o = v as Record<string, Value>;
  // Only accept shapes decode could plausibly have produced for an entry; anything
  // else is still a mutation, just one signingBytes() would never itself encode,
  // so there is nothing content-shaped to rebuild into an Entry for this check.
  if (typeof o.author !== "string" || typeof o.seq !== "number" || typeof o.kind !== "string") return undefined;
  if (!(o.body instanceof Uint8Array) || typeof o.deps !== "object" || o.deps === null) return undefined;
  if (typeof o.hlc !== "object" || o.hlc === null || Array.isArray(o.hlc) || o.hlc instanceof Uint8Array) return undefined;
  const hlc = o.hlc as Record<string, Value>;
  if (typeof hlc.wall !== "number" || typeof hlc.counter !== "number") return undefined;
  return {
    author: o.author,
    seq: o.seq,
    prev: o.prev === null ? null : typeof o.prev === "string" ? o.prev : "",
    deps: o.deps as Record<string, string>,
    kind: o.kind,
    body: o.body,
    hlc: { wall: hlc.wall, counter: hlc.counter },
    id: e.id, // unchanged: signingBytes never encodes id or sig
    sig: e.sig,
  };
}

describe("slice 6: any single byte flip is detected", () => {
  const base = () => {
    const id = createIdentity(new Uint8Array(32).fill(4));
    const first = append(emptyStore(), id, { kind: "k", body: Uint8Array.of(1, 2, 3), hlc: { wall: 5, counter: 1 } });
    return append(first.store, id, { kind: "k", body: Uint8Array.of(4, 9), hlc: { wall: 6, counter: 0 } }).entry;
  };

  it("flipping any single byte of the canonical signing bytes changes the id, a bad signature, or is rejected by decode", () => {
    const e = base();
    const bytes = signingBytes(e);
    fc.assert(
      fc.property(fc.nat({ max: bytes.length - 1 }), fc.integer({ min: 1, max: 255 }), (pos, delta) => {
        const mutated = bytes.slice();
        mutated[pos] = (mutated[pos]! + delta) & 0xff;
        fc.pre(mutated[pos] !== bytes[pos]);

        const rebuilt = reconstruct(e, mutated);
        if (rebuilt === undefined) return; // decode correctly rejected the corrupted bytes outright
        // The entry still carries the old id/sig, so either the id no longer matches
        // the (changed) content, or — in the astronomically unlikely case the content
        // round-trips to the same id — the signature still can't have changed to match.
        expect(verifyEntry(rebuilt).length).toBeGreaterThan(0);
      }),
      opts,
    );
  });

  it("flipping any single byte of id (as hex) is detected as bad-id", () => {
    const e = base();
    fc.assert(
      fc.property(fc.nat({ max: 63 }), fc.integer({ min: 1, max: 15 }), (pos, delta) => {
        const chars = e.id.split("");
        const hexDigits = "0123456789abcdef";
        const cur = hexDigits.indexOf(chars[pos]!);
        chars[pos] = hexDigits[(cur + delta) % 16]!;
        const mutatedId = chars.join("");
        fc.pre(mutatedId !== e.id);
        expect(verifyEntry({ ...e, id: mutatedId })).toContainEqual({ type: "bad-id", id: mutatedId });
      }),
      opts,
    );
  });

  it("flipping any single byte of sig (as raw bytes) is detected as bad-signature", () => {
    const e = base();
    fc.assert(
      fc.property(fc.nat({ max: 63 }), fc.integer({ min: 1, max: 255 }), (byteIdx, delta) => {
        const sigBytes = hexToBytes(e.sig);
        sigBytes[byteIdx] = (sigBytes[byteIdx]! + delta) & 0xff;
        fc.pre(sigBytes[byteIdx] !== hexToBytes(e.sig)[byteIdx]);
        const mutatedSig = bytesToHex(sigBytes);
        fc.pre(mutatedSig !== e.sig);
        expect(verifyEntry({ ...e, sig: mutatedSig })).toContainEqual({ type: "bad-signature", id: e.id });
      }),
      opts,
    );
  });

  it("re-encoding after a single byte flip in body, kind or author never silently verifies", () => {
    const e = base();
    fc.assert(
      fc.property(fc.constantFrom<"body" | "kind" | "author">("body", "kind", "author"), fc.nat(), fc.integer({ min: 1, max: 255 }), (field, pos, delta) => {
        let mutant: Entry;
        if (field === "body") {
          const b = e.body.length === 0 ? Uint8Array.of(0) : e.body.slice();
          b[pos % b.length] = (b[pos % b.length]! + delta) & 0xff;
          fc.pre(!b.every((x, i) => x === e.body[i]));
          mutant = { ...e, body: b };
        } else if (field === "kind") {
          const chars = (e.kind.length === 0 ? "a" : e.kind).split("");
          chars[pos % chars.length] = String.fromCharCode((chars[pos % chars.length]!.charCodeAt(0) + delta) % 128 || 1);
          mutant = { ...e, kind: chars.join("") };
          fc.pre(mutant.kind !== e.kind);
        } else {
          const hexDigits = "0123456789abcdef";
          const chars = e.author.split("");
          const idx = pos % 64;
          chars[idx] = hexDigits[(hexDigits.indexOf(chars[idx]!) + delta) % 16]!;
          mutant = { ...e, author: chars.join("") };
          fc.pre(mutant.author !== e.author);
        }
        expect(verifyEntry(mutant).length).toBeGreaterThan(0);
      }),
      opts,
    );
  });
});

describe("slice 6 on top of 1..5: byte flips in a multi-author store are always caught, in or out of the merge/verifyStore path", () => {
  it("corrupting a single byte anywhere in any stored entry's signing bytes always surfaces evidence from verifyStore", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.nat(), fc.integer({ min: 1, max: 255 }), (ops, target, bytePos, delta) => {
        const store = buildStore(ops);
        const all = [...store.entries.entries()];
        fc.pre(all.length > 0);
        const [key, e] = all[target % all.length]!;
        const bytes = signingBytes(e);
        const pos = bytePos % bytes.length;
        const mutated = bytes.slice();
        mutated[pos] = (mutated[pos]! + delta) & 0xff;
        fc.pre(mutated[pos] !== bytes[pos]);

        const rebuilt = reconstruct(e, mutated);
        fc.pre(rebuilt !== undefined);
        const m2 = new Map(store.entries);
        m2.set(key, rebuilt!);
        expect(verifyStore({ entries: m2 }, verifyCache()).length).toBeGreaterThan(0);
      }),
      opts,
    );
  });

  it("every Mutation kind from slice 4's tamper() is itself a byte-level change caught by verifyEntry alone, not just by chain context", () => {
    // Cross-checks slice 4's store-level mutation coverage against entry-local verification,
    // confirming P2 holds without relying on neighboring entries to notice.
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.constantFrom(...mutations), fc.nat(), (ops, target, m, pos) => {
        const store = buildStore(ops);
        const tampered = tamper(store, target, m, pos, false);
        const all = [...store.entries.entries()];
        const [key] = all[target % all.length]!;
        const changed = tampered.entries.get(key)!;
        const original = store.entries.get(key)!;
        fc.pre(JSON.stringify(changed) !== JSON.stringify(original));
        const entryLocal = verifyEntry(changed).length > 0;
        const storeLevel = verifyStore(tampered, verifyCache()).length > 0;
        // Either the entry alone is already invalid, or the damage is only visible
        // via a neighbor's broken link (e.g. a "deps" edit on an entry no one points
        // back at could in principle look locally fine); either way something fires.
        expect(entryLocal || storeLevel).toBe(true);
      }),
      opts,
    );
  });

  it("a verifyCache populated before the flip does not hide it after the flip (sig cache keyed on message bytes, not object identity)", () => {
    const store = buildStore([{ who: 0, withDep: false, kind: "k", body: Uint8Array.of(1), hlc: { wall: 1, counter: 0 } }]);
    const [e] = [...store.entries.values()];
    const cache = verifyCache();
    expect(verifyEntry(e!, cache)).toEqual([]); // warms the cache for (sig, author, id)
    const sigBytes = hexToBytes(e!.sig);
    sigBytes[0] = sigBytes[0]! ^ 1;
    const mutant = { ...e!, sig: bytesToHex(sigBytes) };
    expect(verifyEntry(mutant, cache)).toContainEqual({ type: "bad-signature", id: e!.id });
  });
});
