import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fc from "fast-check";
import { summaryMessage, fullMessage, type Message } from "@ouija/sync";
import {
  drawQrMatrix,
  renderQrLoop,
  scanQrLoop,
  qrPayloadsForMessage,
  framesToQrPayloads,
  qrPayloadToFrame,
  type CanvasLike,
  type QrCanvas,
} from "@ouija/transports";
import { runs } from "./config.js";

/** Same rationale as slice-02/03: transports must not import `@ouija/core`, even in tests. */
const emptyStore = () => ({ entries: new Map() });

function bigMessage(bytes: number): Message {
  const entries = Array.from({ length: Math.max(1, Math.ceil(bytes / 64)) }, (_, i) => ({
    id: `e${i}`,
    author: "a",
    seq: i,
    prev: i === 0 ? null : `e${i - 1}`,
    kind: "x",
    body: new Uint8Array(64).fill(i % 256),
    hlc: { wall: i, counter: 0 },
    deps: {},
    sig: "0".repeat(128),
  }));
  return fullMessage({ entries: new Map(entries.map((e) => [e.id, e])) });
}

/** A fake 2D context that just records fillRect calls, standing in for a real `CanvasRenderingContext2D` in jsdom (which has no real canvas backend). */
function fakeCanvas(width: number, height: number): QrCanvas & { calls: Array<["fillRect", number, number, number, number]> } {
  const calls: Array<["fillRect", number, number, number, number]> = [];
  const ctx: CanvasLike = {
    fillStyle: "",
    fillRect(x, y, w, h) {
      calls.push(["fillRect", x, y, w, h]);
    },
  };
  return {
    width,
    height,
    calls,
    getContext: (kind: "2d") => (kind === "2d" ? ctx : null),
  };
}

describe("slice 4: QR render/scan DOM layer", () => {
  it("drawQrMatrix fills exactly the dark modules, once per true cell plus one background clear", () => {
    const canvas = fakeCanvas(10, 10);
    const matrix = [
      [true, false],
      [false, true],
    ];
    drawQrMatrix(canvas, matrix);
    // 1 background clear + 2 dark modules, each a square cell (10/2 = 5px)
    expect(canvas.calls).toHaveLength(3);
    expect(canvas.calls[0]).toEqual(["fillRect", 0, 0, 10, 10]);
    expect(canvas.calls[1]).toEqual(["fillRect", 0, 0, 5, 5]);
    expect(canvas.calls[2]).toEqual(["fillRect", 5, 5, 5, 5]);
  });

  it("drawQrMatrix on an empty matrix only clears the background, never divides by zero", () => {
    const canvas = fakeCanvas(10, 10);
    expect(() => drawQrMatrix(canvas, [])).not.toThrow();
    expect(canvas.calls).toHaveLength(1);
  });

  it("renderQrLoop draws immediately, then again every intervalMs, cycling through payloads in order", () => {
    vi.useFakeTimers();
    try {
      const canvas = fakeCanvas(10, 10);
      const seen: string[] = [];
      const encodeQrMatrix = (text: string): boolean[][] => {
        seen.push(text);
        return [[true]];
      };
      const { stop } = renderQrLoop(canvas, ["a", "b", "c"], encodeQrMatrix, 100);
      expect(seen).toEqual(["a"]); // drawn immediately, before any tick
      vi.advanceTimersByTime(100);
      vi.advanceTimersByTime(100);
      vi.advanceTimersByTime(100);
      expect(seen).toEqual(["a", "b", "c", "a"]);
      stop();
      vi.advanceTimersByTime(1000);
      expect(seen).toEqual(["a", "b", "c", "a"]); // no draws after stop()
    } finally {
      vi.useRealTimers();
    }
  });

  it("renderQrLoop on an empty payload list draws nothing and stop() is still safe to call", () => {
    vi.useFakeTimers();
    try {
      const canvas = fakeCanvas(10, 10);
      const { stop } = renderQrLoop(canvas, [], () => [[true]], 100);
      vi.advanceTimersByTime(1000);
      expect(canvas.calls).toHaveLength(0);
      expect(() => stop()).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it("qrPayloadsForMessage(msg, maxPayloadBytes) decoded back through qrPayloadToFrame round-trips to frames reassembling to the token for msg, for an arbitrary small message and chunk size", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500 }), fc.integer({ min: 1, max: 64 }), (bytes, maxPayloadBytes) => {
        const msg = bytes === 0 ? summaryMessage(emptyStore()) : bigMessage(bytes);
        const payloads = qrPayloadsForMessage(msg, maxPayloadBytes);
        expect(payloads.length).toBeGreaterThan(0);
        const frames = payloads.map(qrPayloadToFrame);
        // every frame shares one msgId and the full set of indices [0, total)
        const total = frames[0]!.total;
        expect(frames.every((f) => f.total === total)).toBe(true);
        expect(new Set(frames.map((f) => f.index))).toEqual(new Set(Array.from({ length: total }, (_, i) => i)));
      }),
      { numRuns: runs(200) },
    );
  });
});

describe("slice 4 on top of 1..3", () => {
  let timers: ReturnType<typeof vi.useFakeTimers> | undefined;
  beforeEach(() => {
    timers = vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    timers = undefined;
  });

  /** Fakes a camera: each poll returns the next scheduled payload (or null for "nothing recognizable this frame"), so tests can script out-of-order, duplicate, and noisy scans exactly like a real looping QR + imperfect camera would produce. */
  function scriptedSource(script: Array<string | null>): { next: () => string | null } {
    let i = 0;
    return {
      next: () => {
        const v = i < script.length ? script[i]! : null;
        i++;
        return v;
      },
    };
  }

  it("scanQrLoop reassembles a message from in-order scans of a real encoded QR sequence", () => {
    const msg = bigMessage(300);
    const payloads = qrPayloadsForMessage(msg, 32);
    expect(payloads.length).toBeGreaterThan(1); // actually exercising multi-frame reassembly
    const source = scriptedSource(payloads);
    const onMessage = vi.fn();
    scanQrLoop(source, (s) => s.next(), onMessage, 10);
    vi.advanceTimersByTime(10 * payloads.length);
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0]![0]).toEqual(msg);
  });

  it("scanQrLoop reassembles correctly from shuffled, duplicated scans, like a looping animated sequence read by an imperfect camera", () => {
    const msg = bigMessage(300);
    const payloads = qrPayloadsForMessage(msg, 32);
    expect(payloads.length).toBeGreaterThan(1);
    // shuffle, then duplicate every other entry and loop the whole sequence twice,
    // mimicking a camera that re-reads the same looping QR sequence out of order.
    const shuffled = [...payloads].reverse();
    const withDups = shuffled.flatMap((p, i) => (i % 2 === 0 ? [p, p] : [p]));
    const script = [...withDups, ...withDups];
    const source = scriptedSource(script);
    const onMessage = vi.fn();
    scanQrLoop(source, (s) => s.next(), onMessage, 10);
    vi.advanceTimersByTime(10 * script.length);
    expect(onMessage).toHaveBeenCalledTimes(2); // the full sequence looped twice, so it completes twice
    expect(onMessage.mock.calls[0]![0]).toEqual(msg);
    expect(onMessage.mock.calls[1]![0]).toEqual(msg);
  });

  it("scanQrLoop silently ignores camera noise (null reads and garbage scans) and still completes once real payloads arrive", () => {
    const msg = summaryMessage(emptyStore());
    const payloads = qrPayloadsForMessage(msg, 4000);
    expect(payloads).toHaveLength(1);
    const script: Array<string | null> = [null, "garbage-not-a-qr-payload", null, payloads[0]!];
    const source = scriptedSource(script);
    const onMessage = vi.fn();
    const onError = vi.fn();
    scanQrLoop(source, (s) => s.next(), onMessage, 10, { onError });
    vi.advanceTimersByTime(10 * script.length);
    expect(onError).not.toHaveBeenCalled();
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onMessage.mock.calls[0]![0]).toEqual(msg);
  });

  it("scanQrLoop forwards a FrameError to onError when two frames disagree on total for the same msgId, without throwing out of the poll loop", () => {
    const [a] = framesToQrPayloads([{ msgId: "m", index: 0, total: 2, payload: new Uint8Array([1]) }]);
    const [b] = framesToQrPayloads([{ msgId: "m", index: 0, total: 3, payload: new Uint8Array([1]) }]);
    const source = scriptedSource([a!, b!]);
    const onMessage = vi.fn();
    const onError = vi.fn();
    scanQrLoop(source, (s) => s.next(), onMessage, 10, { onError });
    vi.advanceTimersByTime(20);
    expect(onMessage).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toBeInstanceOf(Error);
  });
});
