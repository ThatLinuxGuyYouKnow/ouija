import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex as rawHex } from "@noble/hashes/utils";
import { createIdentity, verifySignature, encode, decode, hashHex, hexToBytes, type Value } from "@seance/core";

const arbSeed = fc.uint8Array({ minLength: 32, maxLength: 32 });
const opts = { numRuns: runs(200) };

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

import { boundedMemo } from "@seance/core";

describe("slice 2 follow-up: bounded memo and cached verification", () => {
  it("memo never exceeds its bound and evicts the least recently used key", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), fc.array(fc.string({ maxLength: 3 }), { maxLength: 60 }), (max, keys) => {
        const m = boundedMemo<number>(max);
        keys.forEach((k, i) => {
          m.set(k, i);
          expect(m.size).toBeLessThanOrEqual(max);
          expect(m.get(k)).toBe(i); // the key just written is always present
        });
      }),
      opts,
    );
    const m = boundedMemo<number>(2);
    m.set("a", 1);
    m.set("b", 2);
    m.get("a"); // a is now most recent
    m.set("c", 3);
    expect(m.get("b")).toBeUndefined();
    expect(m.get("a")).toBe(1);
    expect(m.get("c")).toBe(3);
    expect(() => boundedMemo(0)).toThrow(RangeError);
  });

  it("verifySignature gives the same answer cold and hot, for valid and invalid input", () => {
    fc.assert(
      fc.property(arbSeed, fc.uint8Array({ maxLength: 80 }), fc.nat(), (seed, msg, pos) => {
        const id = createIdentity(seed);
        const sig = id.sign(msg);
        const bad = hexToBytes(sig);
        bad[pos % bad.length]! ^= 1;
        const badHex = Array.from(bad, (b) => b.toString(16).padStart(2, "0")).join("");
        for (let i = 0; i < 3; i++) {
          expect(verifySignature(sig, msg, id.id)).toBe(true);
          expect(verifySignature(badHex, msg, id.id)).toBe(false);
          expect(verifySignature(sig, Uint8Array.of(...msg, 0), id.id)).toBe(false);
        }
      }),
      { numRuns: runs(80) },
    );
  });
});
