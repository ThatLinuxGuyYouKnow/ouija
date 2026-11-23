import { describe, it, expect } from "vitest";
import fc from "fast-check";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex as rawHex } from "@noble/hashes/utils";
import { createIdentity, verifySignature, encode, decode, hashHex, hexToBytes, type Value } from "@seance/core";

const arbSeed = fc.uint8Array({ minLength: 32, maxLength: 32 });
const opts = { numRuns: 100 };

describe("slice 2: identity", () => {
  it("same seed gives same id and signature; id is 64 lowercase hex", () => {
    fc.assert(
      fc.property(arbSeed, fc.uint8Array({ maxLength: 50 }), (seed, msg) => {
        const a = createIdentity(seed);
        const b = createIdentity(seed);
        expect(a.id).toBe(b.id);
        expect(a.id).toMatch(/^[0-9a-f]{64}$/);
        expect(a.sign(msg)).toBe(b.sign(msg));
      }),
      opts,
    );
  });

  it("signature verifies for the right key and message only", () => {
    fc.assert(
      fc.property(arbSeed, arbSeed, fc.uint8Array({ maxLength: 50 }), (s1, s2, msg) => {
        fc.pre(rawHex(s1) !== rawHex(s2));
        const a = createIdentity(s1);
        const other = createIdentity(s2);
        const sig = a.sign(msg);
        expect(verifySignature(sig, msg, a.id)).toBe(true);
        expect(verifySignature(sig, msg, other.id)).toBe(false);
        expect(verifySignature(sig, Uint8Array.of(...msg, 1), a.id)).toBe(false);
      }),
      opts,
    );
  });

  it("verifySignature returns false (never throws) on malformed hex", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (sig, author) => {
        expect(verifySignature(sig, new Uint8Array(), author)).toBe(false);
      }),
      opts,
    );
  });

  it("rejects wrong seed length", () => {
    expect(() => createIdentity(new Uint8Array(31))).toThrow(RangeError);
    expect(() => createIdentity(new Uint8Array(33))).toThrow(RangeError);
  });
});

describe("slice 2 on top of slice 1 (encoding + hashing)", () => {
  it("hashHex(encode(v)) equals raw sha256 over the same bytes", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 6 }), fc.nat(), { maxKeys: 5 }), (v) => {
        expect(hashHex(encode(v as Value))).toBe(rawHex(sha256(encode(v as Value))));
      }),
      opts,
    );
  });

  it("a signature over encoded bytes is accepted by raw noble and survives an encode/decode round trip", () => {
    fc.assert(
      fc.property(arbSeed, fc.dictionary(fc.string({ maxLength: 6 }), fc.nat(), { maxKeys: 5 }), (seed, v) => {
        const id = createIdentity(seed);
        const bytes = encode(v as Value);
        const sig = id.sign(bytes);
        expect(ed.verify(hexToBytes(sig), bytes, hexToBytes(id.id))).toBe(true);
        // decoding then re-encoding yields the same bytes, so the same signature stays valid
        expect(verifySignature(sig, encode(decode(bytes)), id.id)).toBe(true);
      }),
      opts,
    );
  });

  it("signing the hash of an encoding binds the signature to the whole value", () => {
    const id = createIdentity(new Uint8Array(32).fill(4));
    const h = (v: Value) => hexToBytes(hashHex(encode(v)));
    const sig = id.sign(h({ a: 1, b: "x" }));
    expect(verifySignature(sig, h({ b: "x", a: 1 }), id.id)).toBe(true); // key order irrelevant
    expect(verifySignature(sig, h({ a: 2, b: "x" }), id.id)).toBe(false);
  });
});
