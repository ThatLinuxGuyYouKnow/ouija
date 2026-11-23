import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import { emptyStore, merge, storeOf, verifyStore } from "@ouija/core";
import {
  PROTOCOL_VERSION, TokenError, assertMessage, crc32, crc32Hex, decodeToken, deltaMessage, delta as deltaOf, encodeToken,
  fromBase64Url, fullMessage, summarize, summaryMessage, toBase64Url, type Message,
} from "@ouija/sync";
import { arbCuts, arbOps, buildStore, prefixSplit, verifyCache } from "./helpers.js";

const opts = { numRuns: runs(200) };

/** Arbitrary well-formed Message, built from arbitrary store-building ops so every field type is exercised. */
const arbMessage: fc.Arbitrary<Message> = arbOps.chain((ops) => {
  const store = buildStore(ops);
  return fc.constantFrom<Message>(summaryMessage(store), deltaMessage([...store.entries.values()]), fullMessage(store));
});

describe("slice 2: token codec", () => {
  it("decodeToken(encodeToken(m)) equals m, for arbitrary messages (R2.3, P1)", () => {
    fc.assert(
      fc.property(arbMessage, (msg) => {
        expect(decodeToken(encodeToken(msg))).toEqual(msg);
      }),
      opts,
    );
  });

  it("every token starts with the literal protocol prefix and has exactly three dot-separated parts", () => {
    const token = encodeToken(deltaMessage([]));
    const parts = token.split(".");
    expect(parts.length).toBe(3);
    expect(parts[0]).toBe(`OUIJA${PROTOCOL_VERSION}`);
  });

  it("base64url round-trips arbitrary bytes, and only ever emits the RFC 4648 §5 alphabet", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 64 }), (bytes) => {
        const text = toBase64Url(bytes);
        expect(text).toMatch(/^[A-Za-z0-9_-]*$/);
        expect(fromBase64Url(text)).toEqual(bytes);
      }),
      opts,
    );
  });

  it("crc32/crc32Hex agree with each other and are sensitive to every byte", () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 32 }), fc.nat(), (bytes, pos) => {
        expect(crc32Hex(bytes)).toBe(crc32(bytes).toString(16).padStart(8, "0"));
        const flipped = bytes.slice();
        const idx = pos % flipped.length;
        flipped[idx] = (flipped[idx]! ^ 1) & 0xff;
        expect(crc32(flipped)).not.toBe(crc32(bytes));
      }),
      opts,
    );
  });

  it("decodeToken never throws anything but TokenError, for arbitrary garbage strings (R2.2, P5)", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (garbage) => {
        try {
          decodeToken(garbage);
        } catch (e) {
          expect(e).toBeInstanceOf(TokenError);
          return;
        }
        // If it didn't throw, the garbage happened to decode to something valid; that's fine too.
      }),
      opts,
    );
  });

  it("decodeToken rejects a token truncated at any prefix length, always as a TokenError (P5)", () => {
    fc.assert(
      fc.property(arbMessage, fc.nat(), (msg, cut) => {
        const token = encodeToken(msg);
        const truncated = token.slice(0, cut % (token.length + 1));
        if (truncated === token) return; // the untruncated case is covered by the round-trip test
        expect(() => decodeToken(truncated)).toThrow(TokenError);
      }),
      opts,
    );
  });

  it("decodeToken rejects a token with any single character changed in its payload or checksum (P5)", () => {
    fc.assert(
      fc.property(arbMessage, fc.nat(), fc.nat(25), (msg, pos, shift) => {
        const token = encodeToken(msg);
        const [prefix, payload, checksum] = token.split(".") as [string, string, string];
        const bodyIndex = pos % (payload.length + checksum.length);
        const mutate = (s: string, i: number): string => {
          const code = s.charCodeAt(i);
          const base = code >= 97 ? 97 : code >= 65 ? 65 : 48;
          const span = code >= 97 || code >= 65 ? 26 : 10;
          const newChar = String.fromCharCode(base + (((code - base + 1 + shift) % span) + span) % span);
          return s.slice(0, i) + newChar + s.slice(i + 1);
        };
        let mutatedPayload = payload;
        let mutatedChecksum = checksum;
        if (bodyIndex < payload.length) {
          if (!/[A-Za-z0-9]/.test(payload[bodyIndex]!)) return; // only mutate alnum positions; -/_ have no "next char" cycle here
          mutatedPayload = mutate(payload, bodyIndex);
        } else {
          const i = bodyIndex - payload.length;
          mutatedChecksum = mutate(checksum, i);
        }
        if (mutatedPayload === payload && mutatedChecksum === checksum) return;
        const tampered = `${prefix}.${mutatedPayload}.${mutatedChecksum}`;
        expect(() => decodeToken(tampered)).toThrow(TokenError);
      }),
      opts,
    );
  });

  it("decodeToken rejects an unrecognized version prefix as a TokenError, without attempting to decompress", () => {
    const token = encodeToken(deltaMessage([]));
    const [, payload, checksum] = token.split(".") as [string, string, string];
    expect(() => decodeToken(`OUIJA999.${payload}.${checksum}`)).toThrow(TokenError);
  });

  it("assertMessage checks only v/type, by design: field-level shape validation is each message's own problem, not a second schema to keep in sync", () => {
    // `assertMessage` deliberately does not check `summary`/`entries` are well-shaped; TypeScript already
    // enforces that for anything built through summaryMessage/deltaMessage/fullMessage, and re-validating
    // decoded JSON-shaped data field by field here would duplicate rules that live with each type instead.
    expect(() => assertMessage({ v: PROTOCOL_VERSION, type: "summary" })).not.toThrow();
    expect(() => assertMessage({ v: PROTOCOL_VERSION, type: "not-a-type" })).toThrow();
  });
});

describe("slice 2 on top of 1: tokens survive real summary/delta traffic between two stores", () => {
  it("a summary token round-trips through encode/decode and still drives a correct delta computation", () => {
    fc.assert(
      fc.property(arbOps, arbCuts, (ops, cuts) => {
        const cache = verifyCache();
        const whole = buildStore(ops);
        const [sender, behind] = prefixSplit(whole, cuts);
        const msg = summaryMessage(behind);
        const roundTripped = decodeToken(encodeToken(msg));
        expect(roundTripped).toEqual(msg);
        if (roundTripped.type !== "summary") throw new Error("unreachable");
        const d = deltaOf(sender, roundTripped.summary);
        const { store: reconstructed, rejected } = merge(behind, storeOf(d), cache);
        expect(rejected).toEqual([]);
        expect(verifyStore(reconstructed, cache)).toEqual(verifyStore(sender, cache));
      }),
      opts,
    );
  });

  it("a full message for the empty store round-trips to an empty-entries full message", () => {
    const msg = fullMessage(emptyStore());
    expect(decodeToken(encodeToken(msg))).toEqual(msg);
  });

  it("summarize(store) itself is unaffected by token round-tripping of unrelated messages (no shared/leaked state)", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const store = buildStore(ops);
        const before = summarize(store);
        encodeToken(fullMessage(store));
        decodeToken(encodeToken(summaryMessage(store)));
        expect(summarize(store)).toEqual(before);
      }),
      opts,
    );
  });
});
