import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { deflateSync } from "fflate";
import { runs } from "./config.js";
import { encode } from "@ouija/core";
import {
  assertMessage, crc32Hex, decodeToken, deltaMessage, encodeToken, frame, FrameError, PROTOCOL_VERSION,
  Reassembler, summaryMessage, TokenError, toBase64Url, UnsupportedVersionError,
} from "@ouija/sync";
import { arbOps, buildStore, dup } from "./helpers.js";

const opts = { numRuns: runs(200) };

describe("slice 5: error handling for bad version / corrupt input", () => {
  it("assertMessage rejects every non-object input (null, arrays, primitives) with its own TypeError message, not an incidental property-access error", () => {
    for (const bad of [null, undefined, 1, "x", true]) {
      expect(() => assertMessage(bad)).toThrow(/message must be an object/);
    }
    // Arrays are typeof "object" but still not a valid message shape; the explicit v/type check below catches them.
    for (const bad of [[], [1, 2]]) {
      expect(() => assertMessage(bad)).toThrow();
    }
  });

  it("assertMessage reports the exact unrecognized version on UnsupportedVersionError, for arbitrary version values (R1.3)", () => {
    fc.assert(
      fc.property(fc.anything().filter((v) => v !== PROTOCOL_VERSION), (badVersion) => {
        try {
          assertMessage({ v: badVersion, type: "summary" });
          // only reachable if badVersion happened to equal PROTOCOL_VERSION under loose comparison; it can't, filter excludes it exactly
          throw new Error("expected assertMessage to throw");
        } catch (e) {
          expect(e).toBeInstanceOf(UnsupportedVersionError);
          expect((e as UnsupportedVersionError).version).toBe(badVersion);
        }
      }),
      opts,
    );
  });

  it("decodeToken rejects a token whose decompressed payload is valid canonical data but not an object at all", () => {
    // Build a token by hand: skip encodeToken (which only ever accepts a well-typed Message) and
    // construct the OUIJA1.<payload>.<checksum> shape around a canonically-encoded bare string instead.
    const bytes = encode("just a string, not a message");
    const compressed = deflateSync(bytes);
    const payload = toBase64Url(compressed);
    const token = `OUIJA${PROTOCOL_VERSION}.${payload}.${crc32Hex(new TextEncoder().encode(payload))}`;
    expect(() => decodeToken(token)).toThrow(TokenError);
  });

  it("decodeToken never throws anything but TokenError, even for payloads engineered to look almost valid", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(`OUIJA${PROTOCOL_VERSION}..`),
          fc.constant(`OUIJA${PROTOCOL_VERSION}.AAAA.00000000`),
          fc.constant(`OUIJA${PROTOCOL_VERSION}.`),
          fc.string({ maxLength: 40 }).map((s) => `OUIJA${PROTOCOL_VERSION}.${s}.${s}`),
        ),
        (candidate) => {
          try {
            decodeToken(candidate);
          } catch (e) {
            expect(e).toBeInstanceOf(TokenError);
          }
        },
      ),
      opts,
    );
  });

  it("Reassembler throws FrameError (a RangeError) on a frame whose total disagrees with an already in-flight frame for the same msgId", () => {
    const frames = frame(new Uint8Array([1, 2, 3, 4, 5]), 2, "m");
    const r = new Reassembler();
    r.add(frames[0]!);
    const conflicting = { ...frames[1]!, total: frames[1]!.total + 1 };
    expect(() => r.add(conflicting)).toThrow(FrameError);
    expect(() => r.add(conflicting)).toThrow(RangeError);
  });

  it("Reassembler accepts a fresh total for a msgId again once that msgId has fully completed and been evicted", () => {
    const r = new Reassembler();
    const first = frame(new Uint8Array([1, 2, 3]), 2, "m");
    let result: Uint8Array | null = null;
    for (const f of first) result = r.add(f) ?? result;
    expect(result).toEqual(new Uint8Array([1, 2, 3]));
    // Re-use "m" for an unrelated, differently-sized message: this must not be treated as a conflict,
    // since the first "m" already resolved and its bookkeeping was evicted.
    const second = frame(new Uint8Array([9, 9, 9, 9, 9, 9, 9]), 2, "m");
    let result2: Uint8Array | null = null;
    for (const f of second) result2 = r.add(f) ?? result2;
    expect(result2).toEqual(new Uint8Array([9, 9, 9, 9, 9, 9, 9]));
  });

  it("a shrunk regression: duplicating the very first frame before any conflicting total arrives must not itself look like a conflict", () => {
    const frames = frame(new Uint8Array([7, 7, 7]), 1, "m");
    const r = new Reassembler();
    const noisy = dup(frames, [0, 0]);
    let result: Uint8Array | null = null;
    for (const f of noisy) result = r.add(f) ?? result;
    expect(result).toEqual(new Uint8Array([7, 7, 7]));
  });
});

describe("slice 5 on top of 1..4: malformed/corrupt input never escapes as an unhandled error anywhere in the pipeline", () => {
  it("framing a real token, corrupting one frame's total mid-stream, is reported as FrameError rather than silently reassembling garbage", () => {
    fc.assert(
      fc.property(arbOps, fc.integer({ min: 0, max: 10_000 }), (ops, seed) => {
        const store = buildStore(ops);
        const token = encodeToken(summaryMessage(store));
        const blob = new TextEncoder().encode(token);
        const frames = frame(blob, 8, "tok");
        if (frames.length < 2) return; // need at least two frames to have a "conflicting second frame"
        const r = new Reassembler();
        r.add(frames[0]!);
        const conflicting = { ...frames[1]!, total: frames[1]!.total + ((seed % 3) + 1) };
        expect(() => r.add(conflicting)).toThrow(FrameError);
      }),
      opts,
    );
  });

  it("decodeToken(garbage) and assertMessage(garbage) compose: garbage that happens to decode never produces anything decodeToken itself didn't already validate", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (garbage) => {
        let decoded;
        try {
          decoded = decodeToken(garbage);
        } catch (e) {
          expect(e).toBeInstanceOf(TokenError);
          return;
        }
        expect(() => assertMessage(decoded)).not.toThrow();
      }),
      opts,
    );
  });

  it("an empty delta message's token, with every character in turn flipped to one wrong char, never throws anything but TokenError (regression breadth check alongside slice 2's own)", () => {
    const token = encodeToken(deltaMessage([]));
    for (let i = 0; i < token.length; i++) {
      if (token[i] === ".") continue;
      const flipped = token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
      try {
        decodeToken(flipped);
      } catch (e) {
        expect(e).toBeInstanceOf(TokenError);
      }
    }
  });
});
