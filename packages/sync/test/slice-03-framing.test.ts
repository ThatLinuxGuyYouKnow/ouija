import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { runs } from "./config.js";
import { decodeToken, deltaMessage, encodeToken, frame, Reassembler, summaryMessage, type Frame } from "@ouija/sync";
import { arbOps, buildStore, dup, shuffle } from "./helpers.js";

const opts = { numRuns: runs(200) };

const arbBlob = fc.uint8Array({ minLength: 0, maxLength: 500 });
const arbMaxPayload = fc.integer({ min: 1, max: 64 });
const arbMsgId = fc.string({ minLength: 1, maxLength: 8 });

describe("slice 3: framer/reassembler", () => {
  it("frame splits any blob into at most ceil(len/maxPayload) frames, each within maxPayload bytes (R3.1)", () => {
    fc.assert(
      fc.property(arbBlob, arbMaxPayload, arbMsgId, (blob, maxPayload, msgId) => {
        const frames = frame(blob, maxPayload, msgId);
        expect(frames.length).toBe(Math.max(1, Math.ceil(blob.length / maxPayload)));
        for (const f of frames) {
          expect(f.payload.length).toBeLessThanOrEqual(maxPayload);
          expect(f.msgId).toBe(msgId);
          expect(f.total).toBe(frames.length);
        }
      }),
      opts,
    );
  });

  it("frame indices are 0-based and contiguous", () => {
    fc.assert(
      fc.property(arbBlob, arbMaxPayload, arbMsgId, (blob, maxPayload, msgId) => {
        const frames = frame(blob, maxPayload, msgId);
        expect(frames.map((f) => f.index)).toEqual(frames.map((_, i) => i));
      }),
      opts,
    );
  });

  it("the empty blob still produces exactly one frame, so completion never needs a zero-frame special case", () => {
    const frames = frame(new Uint8Array(0), 16, "m");
    expect(frames).toEqual([{ msgId: "m", index: 0, total: 1, payload: new Uint8Array(0) }]);
  });

  it("frame throws on a non-positive maxPayload", () => {
    expect(() => frame(new Uint8Array([1]), 0, "m")).toThrow(RangeError);
    expect(() => frame(new Uint8Array([1]), -1, "m")).toThrow(RangeError);
  });

  it("Reassembler reassembles frames fed in order, one message at a time", () => {
    const blob = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);
    const frames = frame(blob, 3, "m");
    const r = new Reassembler();
    let result: Uint8Array | null = null;
    for (const f of frames) result = r.add(f) ?? result;
    expect(result).toEqual(blob);
  });

  it("Reassembler returns null until the last frame of a message arrives", () => {
    const frames = frame(new Uint8Array([1, 2, 3, 4, 5]), 2, "m");
    const r = new Reassembler();
    for (const f of frames.slice(0, -1)) {
      expect(r.add(f)).toBeNull();
    }
    expect(r.add(frames.at(-1)!)).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });

  it("Reassembler throws on a frame with an out-of-range index or non-positive total", () => {
    const r = new Reassembler();
    expect(() => r.add({ msgId: "m", index: -1, total: 1, payload: new Uint8Array() })).toThrow(RangeError);
    expect(() => r.add({ msgId: "m", index: 1, total: 1, payload: new Uint8Array() })).toThrow(RangeError);
    expect(() => r.add({ msgId: "m", index: 0, total: 0, payload: new Uint8Array() })).toThrow(RangeError);
  });

  it("reassemble(shuffle(dup(frame(blob)))) == blob, for arbitrary blobs, orderings and duplicate frames (R3.2, P2)", () => {
    fc.assert(
      fc.property(
        arbBlob,
        arbMaxPayload,
        arbMsgId,
        fc.integer({ min: 0, max: 10_000 }),
        fc.array(fc.nat(50), { minLength: 0, maxLength: 10 }),
        (blob, maxPayload, msgId, seed, picks) => {
          const frames = frame(blob, maxPayload, msgId);
          const noisy = shuffle(dup(frames, picks), seed);
          const r = new Reassembler();
          let result: Uint8Array | null = null;
          for (const f of noisy) result = r.add(f) ?? result;
          expect(result).toEqual(blob);
        },
      ),
      opts,
    );
  });

  it("frames from different msgIds never mix, even when interleaved and shuffled together (R3.3)", () => {
    fc.assert(
      fc.property(
        arbBlob, arbMaxPayload, arbBlob, arbMaxPayload, fc.integer({ min: 0, max: 10_000 }),
        (blobA, maxA, blobB, maxB, seed) => {
          const framesA = frame(blobA, maxA, "A");
          const framesB = frame(blobB, maxB, "B");
          const interleaved = shuffle([...framesA, ...framesB], seed);
          const r = new Reassembler();
          const results: Record<string, Uint8Array> = {};
          for (const f of interleaved) {
            const done = r.add(f);
            if (done) results[f.msgId] = done;
          }
          expect(results.A).toEqual(blobA);
          expect(results.B).toEqual(blobB);
        },
      ),
      opts,
    );
  });

  it("a completed message is evicted: feeding one more duplicate frame for it never changes the outcome or leaks memory across msgIds", () => {
    const blob = new Uint8Array([9, 8, 7]);
    const frames = frame(blob, 2, "m");
    const r = new Reassembler();
    for (const f of frames) r.add(f);
    // Re-feeding the whole message again (same msgId) must reassemble it again cleanly, not get stuck
    // thinking it's "already done" from stale partial state.
    let result: Uint8Array | null = null;
    for (const f of frames) result = r.add(f) ?? result;
    expect(result).toEqual(blob);
  });

  it("a completed message is evicted from internal state: re-sending just its last frame alone does not re-complete it", () => {
    const blob = new Uint8Array([9, 8, 7]);
    const frames = frame(blob, 2, "m");
    const r = new Reassembler();
    for (const f of frames) r.add(f);
    // Only the final frame again, with no fresh copies of the earlier frames: a reassembler that
    // never evicted completed state would wrongly believe it still has every part from before and
    // "complete" again; one that evicted correctly now has only this single frame and must wait.
    expect(r.add(frames.at(-1)!)).toBeNull();
  });

  it("a shrunk regression: a single-frame blob duplicated many times still reassembles to itself", () => {
    const blob = new Uint8Array([42]);
    const frames = frame(blob, 16, "m");
    const r = new Reassembler();
    const noisy = dup(frames, [0, 0, 0, 0, 0]);
    let result: Uint8Array | null = null;
    for (const f of noisy) result = r.add(f) ?? result;
    expect(result).toEqual(blob);
  });
});

describe("slice 3 on top of 1..2: real tokens survive framing and reassembly", () => {
  it("encodeToken's output, framed at any size, shuffled and duplicated, reassembles back to the exact token bytes", () => {
    fc.assert(
      fc.property(arbOps, arbMaxPayload, fc.integer({ min: 0, max: 10_000 }), fc.array(fc.nat(30), { maxLength: 8 }), (ops, maxPayload, seed, picks) => {
        const store = buildStore(ops);
        const token = encodeToken(summaryMessage(store));
        const blob = new TextEncoder().encode(token);
        const frames: Frame[] = frame(blob, maxPayload, "tok");
        const noisy = shuffle(dup(frames, picks), seed);
        const r = new Reassembler();
        let result: Uint8Array | null = null;
        for (const f of noisy) result = r.add(f) ?? result;
        expect(result).not.toBeNull();
        const reassembledToken = new TextDecoder().decode(result!);
        expect(reassembledToken).toBe(token);
        expect(decodeToken(reassembledToken)).toEqual(decodeToken(token));
      }),
      opts,
    );
  });

  it("an empty delta message, framed and reassembled, still decodes to the same message", () => {
    const token = encodeToken(deltaMessage([]));
    const frames = frame(new TextEncoder().encode(token), 8, "tok");
    const r = new Reassembler();
    let result: Uint8Array | null = null;
    for (const f of frames) result = r.add(f) ?? result;
    expect(new TextDecoder().decode(result!)).toBe(token);
  });
});
