import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex as rawHex } from "@noble/hashes/utils";
import { encode, decode, DecodeError, hashHex, type Value } from "@seance/core";

const arbValue: fc.Arbitrary<Value> = fc.letrec<{ v: Value }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small", maxDepth: 4 },
    fc.constant(null),
    fc.nat(),
    fc.maxSafeNat(),
    fc.string({ unit: "binary" }),
    fc.uint8Array({ maxLength: 40 }),
    fc.array(tie("v"), { maxLength: 5 }),
    fc.dictionary(fc.string({ maxLength: 8 }), tie("v"), { maxKeys: 5 }),
  ),
})).v;

const opts = { numRuns: 300 };

describe("slice 1: canonical encoding and hashing", () => {
  it("decode(encode(v)) equals v", () => {
    fc.assert(
      fc.property(arbValue, (v) => {
        expect(decode(encode(v))).toEqual(v);
      }),
      opts,
    );
  });

  it("encode is independent of map key insertion order", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 6 }), fc.nat(), { minKeys: 2 }), (d) => {
        const rev = Object.fromEntries(Object.entries(d).reverse());
        expect(encode(rev)).toEqual(encode(d));
      }),
      opts,
    );
  });

  it("encode(decode(b)) equals b for any bytes that decode (canonical form is unique)", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 24 }), (b) => {
        let v: Value;
        try {
          v = decode(b);
        } catch (e) {
          expect(e).toBeInstanceOf(DecodeError);
          return;
        }
        expect(encode(v)).toEqual(b);
      }),
      { numRuns: 2000 },
    );
  });

  it("rejects trailing bytes", () => {
    fc.assert(
      fc.property(arbValue, fc.uint8Array({ minLength: 1, maxLength: 4 }), (v, extra) => {
        const b = encode(v);
        const joined = new Uint8Array(b.length + extra.length);
        joined.set(b);
        joined.set(extra, b.length);
        expect(() => decode(joined)).toThrow(DecodeError);
      }),
      opts,
    );
  });

  it("rejects truncated input", () => {
    fc.assert(
      fc.property(arbValue, fc.nat(), (v, cut) => {
        const b = encode(v);
        fc.pre(b.length > 1);
        expect(() => decode(b.subarray(0, cut % (b.length - 1)))).toThrow(DecodeError);
      }),
      opts,
    );
  });

  it("rejects non-minimal varints and unsorted map keys", () => {
    expect(() => decode(Uint8Array.of(1, 0x80, 0x00))).toThrow(DecodeError);
    // map {b:null, a:null} in the wrong order
    expect(() => decode(Uint8Array.of(5, 2, 3, 1, 98, 0, 3, 1, 97, 0))).toThrow(DecodeError);
    // duplicate keys
    expect(() => decode(Uint8Array.of(5, 2, 3, 1, 97, 0, 3, 1, 97, 0))).toThrow(DecodeError);
  });

  it("refuses floats and negatives", () => {
    expect(() => encode(1.5)).toThrow(TypeError);
    expect(() => encode(-1)).toThrow(TypeError);
    expect(() => encode(Number.MAX_SAFE_INTEGER + 1)).toThrow(TypeError);
  });

  it("handles keys like __proto__ as plain data", () => {
    const v = JSON.parse('{"__proto__": 1}') as Value;
    expect(decode(encode(v))).toEqual(v);
  });

  it("hashHex matches the SHA-256 test vector for 'abc' and equals raw noble on any input", () => {
    expect(hashHex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 100 }), (b) => {
        expect(hashHex(b)).toBe(rawHex(sha256(b)));
      }),
      opts,
    );
  });

  it("equal values hash equal; different values hash different", () => {
    fc.assert(
      fc.property(arbValue, arbValue, (a, b) => {
        const same = rawHex(encode(a)) === rawHex(encode(b));
        expect(hashHex(encode(a)) === hashHex(encode(b))).toBe(same);
      }),
      opts,
    );
  });
});
