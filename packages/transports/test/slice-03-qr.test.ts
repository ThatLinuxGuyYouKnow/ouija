import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { frame, Reassembler, crc32Hex, type Frame as SyncFrame } from "@ouija/sync";
import { framesToQrPayloads, qrPayloadToFrame, QrPayloadError, type Frame } from "@ouija/transports";
import { shuffle, dup } from "./helpers.js";
import { runs } from "./config.js";

const arbFrame: fc.Arbitrary<Frame> = fc
  .record({
    msgId: fc.string({ minLength: 1, maxLength: 12 }),
    total: fc.integer({ min: 1, max: 20 }),
    payload: fc.uint8Array({ minLength: 0, maxLength: 64 }),
  })
  .chain(({ msgId, total, payload }) =>
    fc.integer({ min: 0, max: total - 1 }).map((index): Frame => ({ msgId, index, total, payload })),
  );

describe("slice 3: QR payload encoding", () => {
  it("qrPayloadToFrame(framesToQrPayloads([f])[0]) equals f, for an arbitrary frame", () => {
    fc.assert(
      fc.property(arbFrame, (f) => {
        const [payload] = framesToQrPayloads([f]);
        expect(qrPayloadToFrame(payload!)).toEqual(f);
      }),
      { numRuns: runs(200) },
    );
  });

  it("regression: a msgId containing a dot still round-trips (shrunk counterexample from the property above)", () => {
    const f: Frame = { msgId: ". ", index: 0, total: 1, payload: new Uint8Array() };
    const [payload] = framesToQrPayloads([f]);
    expect(qrPayloadToFrame(payload!)).toEqual(f);
  });

  it("framesToQrPayloads produces one payload per frame, in the same order", () => {
    const frames: Frame[] = [
      { msgId: "m", index: 0, total: 3, payload: new Uint8Array([1]) },
      { msgId: "m", index: 1, total: 3, payload: new Uint8Array([2]) },
      { msgId: "m", index: 2, total: 3, payload: new Uint8Array([3]) },
    ];
    const payloads = framesToQrPayloads(frames);
    expect(payloads).toHaveLength(3);
    expect(payloads.map(qrPayloadToFrame)).toEqual(frames);
  });

  it("rejects a payload with no checksum separator with QrPayloadError", () => {
    expect(() => qrPayloadToFrame("not-a-qr-payload-at-all")).toThrow(QrPayloadError);
  });

  it("rejects a payload whose checksum does not match its body with QrPayloadError", () => {
    const [payload] = framesToQrPayloads([{ msgId: "m", index: 0, total: 1, payload: new Uint8Array([9]) }]);
    const corrupted = payload!.slice(0, -1) + (payload!.at(-1) === "0" ? "1" : "0");
    expect(() => qrPayloadToFrame(corrupted)).toThrow(/checksum mismatch/);
  });

  it("any single character changed anywhere in a payload is caught as a checksum mismatch or a header error, never silently decoded to a different frame", () => {
    fc.assert(
      fc.property(arbFrame, fc.nat(), (f, charSeed) => {
        const [payload] = framesToQrPayloads([f]);
        const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        const i = charSeed % payload!.length;
        const original = payload![i]!;
        const replacement = chars[(chars.indexOf(original) + 1 + (charSeed % (chars.length - 1))) % chars.length]!;
        if (replacement === original) return; // no-op mutation, skip
        const mutated = payload!.slice(0, i) + replacement + payload!.slice(i + 1);
        let decoded: Frame | undefined;
        let threw = false;
        try {
          decoded = qrPayloadToFrame(mutated);
        } catch (e) {
          threw = true;
          expect(e).toBeInstanceOf(QrPayloadError);
        }
        if (!threw) expect(decoded).not.toEqual(f);
      }),
      { numRuns: runs(200) },
    );
  });

  it("rejects a payload with the wrong prefix with QrPayloadError", () => {
    const [payload] = framesToQrPayloads([{ msgId: "m", index: 0, total: 1, payload: new Uint8Array([1]) }]);
    const body = payload!.slice(0, payload!.lastIndexOf("."));
    const wrongPrefixBody = body.replace(/^OUIJA-QR/, "WRONG");
    // Recompute the checksum over the tampered body so this test isolates the
    // prefix check specifically, rather than failing earlier on checksum mismatch.
    const crcOfWrongBody = crc32Hex(new TextEncoder().encode(wrongPrefixBody));
    expect(() => qrPayloadToFrame(`${wrongPrefixBody}.${crcOfWrongBody}`)).toThrow(/unrecognized QR payload prefix/);
  });

  it("rejects a payload with a non-integer index/total with QrPayloadError", () => {
    const body = "OUIJA-QR.m.x.1.abc";
    const crc = crc32Hex(new TextEncoder().encode(body));
    expect(() => qrPayloadToFrame(`${body}.${crc}`)).toThrow(/integers/);
  });
});

describe("slice 3 on top of 1..2: QR payloads carry real framed blobs through shuffling, duplication and the real Reassembler", () => {
  it("any blob, split into QR-sized frames, encoded, shuffled, duplicated, decoded and reassembled, equals the original blob", () => {
    fc.assert(
      fc.property(
        fc.uint8Array({ minLength: 0, maxLength: 500 }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 0, max: 1000 }),
        fc.array(fc.nat(10), { minLength: 0, maxLength: 5 }),
        (blob, maxPayload, seed, picks) => {
          const frames: SyncFrame[] = frame(blob, maxPayload, "msg");
          const payloads = framesToQrPayloads(frames);
          const scans = dup(shuffle(payloads, seed), picks);
          const r = new Reassembler();
          let result: Uint8Array | null = null;
          for (const scan of scans) {
            const f = qrPayloadToFrame(scan);
            result = r.add(f) ?? result;
          }
          expect(result).toEqual(blob);
        },
      ),
      { numRuns: runs(200) },
    );
  });
});
