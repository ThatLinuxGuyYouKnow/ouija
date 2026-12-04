/**
 * Tests for the haunt multimedia transport.
 * Pure offline round-trips through the skeleton's own frame/QR codec:
 * no DOM, no camera, no network. Camera/QR-library seams are covered with
 * injected stubs (same injection style the skeleton's qr-dom layer uses).
 */
import { describe, it, expect } from "vitest";
import {
  packHauntFile,
  unpackHauntFile,
  encodeHauntFile,
  countHauntFrames,
  HauntReceiver,
  HauntError,
  MAX_HAUNT_BYTES,
  type HauntFile,
} from "../src/haunt.js";
import { encodeQrMatrix } from "../src/qr-matrix.js";
import { paintHauntQr, HAUNT_QUIET_MODULES, startHauntSend } from "../src/qr-send.js";
import { computeFrameCrop, scanCalibrationPixels, scanPixels } from "../src/qr-receive.js";
import {
  CALIBRATION_HITS_NEEDED,
  CALIBRATION_PAYLOAD,
  CalibrationTracker,
  judgeCalibrationHit,
  type QrCorners,
} from "../src/qr-calibration.js";

function shuffled<T>(arr: T[], seed: number): T[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const pngBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  // fake PNG header + deterministic body
  const head = [137, 80, 78, 71, 13, 10, 26, 10];
  head.forEach((v, i) => {
    b[i] = v;
  });
  for (let i = head.length; i < n; i++) b[i] = (i * 31 + 7) % 256;
  return b;
};

describe("pack/unpack envelope", () => {
  it("round-trips name, mime and bytes", () => {
    const f: HauntFile = { name: "pumpkin.png", mime: "image/png", bytes: pngBytes(200) };
    expect(unpackHauntFile(packHauntFile(f))).toEqual(f);
  });

  it("round-trips empty bytes and empty mime", () => {
    const f: HauntFile = { name: "empty.bin", mime: "", bytes: new Uint8Array(0) };
    expect(unpackHauntFile(packHauntFile(f))).toEqual(f);
  });

  it("rejects empty names and oversize files", () => {
    expect(() => packHauntFile({ name: "", mime: "x", bytes: new Uint8Array(1) })).toThrow(HauntError);
    expect(() =>
      packHauntFile({ name: "big.bin", mime: "x", bytes: new Uint8Array(MAX_HAUNT_BYTES + 1) }),
    ).toThrow(HauntError);
  });

  it("rejects non-haunt blobs, truncation and bad headers", () => {
    expect(() => unpackHauntFile(new TextEncoder().encode("hello"))).toThrow(HauntError);
    const good = packHauntFile({ name: "a.png", mime: "image/png", bytes: pngBytes(50) });
    const badMagic = Uint8Array.from(good);
    badMagic[0] = 88;
    expect(() => unpackHauntFile(badMagic)).toThrow(HauntError);
    expect(() => unpackHauntFile(good.slice(0, 8))).toThrow(HauntError);
    expect(() => unpackHauntFile(good.slice(0, good.length - 1).length === 0 ? good : good.slice(0, 10))).toThrow(
      HauntError,
    );
  });
});

describe("animated-QR round trip (skeleton codec)", () => {
  const file: HauntFile = { name: "ghost-song.mp3", mime: "audio/mpeg", bytes: pngBytes(3000) };

  it("payload count matches estimate", () => {
    for (const chunk of [320, 512, 768]) {
      expect(encodeHauntFile(file, chunk, "fixed-id").length).toBe(countHauntFrames(file, chunk));
    }
  });

  it("reassembles after shuffle + duplication (any order, like a looping scan)", () => {
    const payloads = encodeHauntFile(file, 512, "song-1");
    const noisy = [...shuffled(payloads, 42), ...shuffled(payloads, 7)];
    const rx = new HauntReceiver();
    let done: HauntFile | null = null;
    for (const p of noisy) {
      const out = rx.addPayload(p);
      if (out) done = out;
    }
    expect(done).toEqual(file);
    expect(rx.progress()).toBeNull(); // completed transfers evict
  });

  it("reports progress while partial", () => {
    const payloads = encodeHauntFile(file, 512, "song-2");
    const rx = new HauntReceiver();
    expect(rx.progress()).toBeNull();
    expect(rx.addPayload(payloads[0] as string)).toBeNull();
    const p = rx.progress();
    expect(p).not.toBeNull();
    expect(p?.total).toBe(payloads.length);
    expect(p?.received).toBe(1);
  });

  it("swallows a corrupted scan and still completes via the looping repeat", () => {
    const payloads = encodeHauntFile(file, 512, "song-3");
    const rx = new HauntReceiver();
    const corrupt = payloads.map((p, i) => (i === 0 ? p.slice(0, -2) + (p.endsWith("A") ? "BB" : "AA") : p));
    for (const p of corrupt) expect(rx.addPayload(p)).toBeNull(); // one bad scan swallowed
    expect(rx.progress()?.received).toBe(payloads.length - 1);
    expect(rx.addPayload(payloads[0] as string)).toEqual(file); // the loop repeats it
  });

  it("rejects nonsense chunk sizes", () => {
    expect(() => encodeHauntFile(file, 0)).toThrow(HauntError);
    expect(() => encodeHauntFile(file, 8)).toThrow(HauntError);
  });
});

describe("qr-matrix injection seam", () => {
  it("builds a dark-module matrix through an injected factory", () => {
    const m = encodeQrMatrix("OUIJA-QR.test.0.1.aGVsbG8.deadbeef", () => ({
      addData() {},
      make() {},
      getModuleCount: () => 3,
      isDark: (r: number, c: number) => (r + c) % 2 === 0,
    }));
    expect(m).toEqual([
      [true, false, true],
      [false, true, false],
      [true, false, true],
    ]);
  });

  it("throws a clear error when the vendor script never loaded", () => {
    expect(() => encodeQrMatrix("x")).toThrow(/qrcode library not loaded/);
  });
});

describe("send loop (skeleton draw + stub matrix lib)", () => {
  it("paints frames in a loop with index reporting, pause/step/stop", () => {
    const stubFactory = () => ({
      addData() {},
      make() {},
      getModuleCount: () => 2,
      isDark: () => true,
    });
    (globalThis as unknown as { qrcode: unknown }).qrcode = stubFactory;

    const paints: number[] = [];
    const fakeCanvas = {
      width: 100,
      height: 100,
      getContext: () => ({ fillStyle: "", fillRect() {} }),
    };
    const timers = new Map<number, () => void>();
    let nextId = 1;
    const handle = startHauntSend(
      fakeCanvas as never,
      ["AAA", "BBB", "CCC"],
      { intervalMs: 50, onFrame: (i) => paints.push(i) },
      ((cb: () => void) => {
        const id = nextId++;
        timers.set(id, cb);
        return id as never;
      }) as unknown as typeof setInterval,
      ((id: number) => {
        timers.delete(id);
      }) as typeof clearInterval,
    );
    expect(paints).toEqual([0]); // first paint is synchronous
    const tick = [...timers.values()][0] as () => void;
    tick();
    tick();
    tick();
    expect(paints).toEqual([0, 1, 2, 0]); // loops
    handle.pause();
    expect(timers.size).toBe(0);
    handle.stepNext();
    expect(paints.at(-1)).toBe(1);
    handle.stepPrev();
    expect(paints.at(-1)).toBe(0);
    handle.stop();
    delete (globalThis as unknown as { qrcode?: unknown }).qrcode;
  });
});

describe("scanPixels seam", () => {
  it("delivers the file once the stub detector replays every payload", () => {
    const file: HauntFile = { name: "bat.gif", mime: "image/gif", bytes: pngBytes(900) };
    const payloads = encodeHauntFile(file, 320, "bat-1");
    const rx = new HauntReceiver();
    const queue = [...payloads];
    const fake = new Uint8ClampedArray(4);
    let done: HauntFile | null = null;
    while (queue.length > 0) {
      const out = scanPixels(fake, 1, 1, rx, () => ({ data: queue.shift() as string }));
      if (out) done = out;
    }
    expect(done).toEqual(file);
  });

  it("returns null when no QR is in view", () => {
    const rx = new HauntReceiver();
    expect(scanPixels(new Uint8ClampedArray(4), 1, 1, rx, () => null)).toBeNull();
    expect(rx.progress()).toBeNull();
  });
});

describe("calibration (starting spell)", () => {
  const corners = (cx: number, cy: number, half: number): QrCorners => ({
    topLeftCorner: { x: cx - half, y: cy - half },
    topRightCorner: { x: cx + half, y: cy - half },
    bottomRightCorner: { x: cx + half, y: cy + half },
    bottomLeftCorner: { x: cx - half, y: cy + half },
  });

  it("judges distance and centring from the decoded corners", () => {
    expect(judgeCalibrationHit(corners(320, 320, 60), 640, 640).guidance).toBe("TOO_FAR");
    expect(judgeCalibrationHit(corners(320, 320, 310), 640, 640).guidance).toBe("TOO_CLOSE");
    expect(judgeCalibrationHit(corners(120, 320, 160), 640, 640).guidance).toBe("OFF_CENTER");
    expect(judgeCalibrationHit(corners(320, 320, 160), 640, 640).guidance).toBe("HOLD_STEADY");
  });

  it("locks only after consecutive well-framed calibration hits; a miss resets", () => {
    const t = new CalibrationTracker();
    const good = corners(320, 320, 160);
    for (let i = 0; i < CALIBRATION_HITS_NEEDED - 1; i++) {
      expect(t.observe(CALIBRATION_PAYLOAD, good, 640, 640).locked).toBe(false);
    }
    expect(t.observe(null, undefined, 640, 640).streak).toBe(0); // miss breaks the streak
    let s = t.state();
    for (let i = 0; i < CALIBRATION_HITS_NEEDED; i++) s = t.observe(CALIBRATION_PAYLOAD, good, 640, 640);
    expect(s.locked).toBe(true);
    expect(s.guidance).toBe("LOCKED");
    expect(s.hits).toBeGreaterThan(0);
  });

  it("bad geometry never locks, and transfer spells do not forge calibration", () => {
    const t = new CalibrationTracker();
    for (let i = 0; i < 10; i++) {
      expect(t.observe(CALIBRATION_PAYLOAD, corners(320, 320, 40), 640, 640).locked).toBe(false);
    }
    for (let i = 0; i < 10; i++) {
      expect(t.observe("OUIJA-QR.whatever", corners(320, 320, 160), 640, 640).locked).toBe(false);
    }
  });

  it("calibration payload is swallowed by HauntReceiver (cannot start/corrupt a transfer)", () => {
    const rx = new HauntReceiver();
    expect(rx.addPayload(CALIBRATION_PAYLOAD)).toBeNull();
    expect(rx.progress()).toBeNull();
  });

  it("scanCalibrationPixels feeds hits and misses to the tracker", () => {
    const t = new CalibrationTracker();
    const fake = new Uint8ClampedArray(4);
    const good = corners(320, 320, 160);
    let calls = 0;
    const decode = () => (++calls <= 2 ? null : { data: CALIBRATION_PAYLOAD, location: good });
    let s = scanCalibrationPixels(fake, 640, 640, t, decode);
    expect(s.guidance).toBe("NO_CODE");
    s = scanCalibrationPixels(fake, 640, 640, t, decode);
    s = scanCalibrationPixels(fake, 640, 640, t, decode);
    expect(s.streak).toBe(1);
    expect(s.attempts).toBe(3);
  });
});

describe("receive frame crop (downscale for jsQR)", () => {
  it("centre-crops to a square and caps the longest edge at 640", () => {
    const c = computeFrameCrop(1920, 1080);
    expect(c).toEqual({ sx: 420, sy: 0, sw: 1080, sh: 1080, outW: 640, outH: 640 });
  });

  it("never upscales a small frame", () => {
    const c = computeFrameCrop(320, 240);
    expect(c.outW).toBe(240);
    expect(c.sw).toBe(240);
  });
});

describe("paintHauntQr (centered + quiet zone)", () => {
  function recordingCanvas(w: number, h: number) {
    const rects: Array<{ style: string; x: number; y: number; w: number; h: number }> = [];
    let style = "";
    return {
      rects,
      canvas: {
        width: w,
        height: h,
        getContext: () => ({
          get fillStyle() {
            return style;
          },
          set fillStyle(v: string) {
            style = v;
          },
          fillRect(x: number, y: number, rw: number, rh: number) {
            rects.push({ style, x, y, w: rw, h: rh });
          },
        }),
      } as never,
    };
  }

  it("clears white, centers, and keeps a 4-module quiet zone on all sides", () => {
    const W = 360;
    const H = 360;
    const n = 21; // typical QR version-1-ish size
    const matrix = Array.from({ length: n }, () => Array.from({ length: n }, () => true));
    const { rects, canvas } = recordingCanvas(W, H);
    paintHauntQr(canvas, matrix);

    // First paint is the full-canvas white clear.
    expect(rects[0]).toEqual({ style: "#fff", x: 0, y: 0, w: W, h: H });

    const dark = rects.slice(1);
    expect(dark.length).toBe(n * n);
    expect(new Set(dark.map((r) => r.style))).toEqual(new Set(["#000"]));

    const cell = Math.floor(Math.min(W, H) / (n + HAUNT_QUIET_MODULES * 2));
    const quiet = HAUNT_QUIET_MODULES * cell;
    const minX = Math.min(...dark.map((r) => r.x));
    const minY = Math.min(...dark.map((r) => r.y));
    const maxR = Math.max(...dark.map((r) => r.x + r.w));
    const maxB = Math.max(...dark.map((r) => r.y + r.h));

    // Quiet zone intact on every side (dark modules never touch the edge).
    expect(minX).toBeGreaterThanOrEqual(quiet);
    expect(minY).toBeGreaterThanOrEqual(quiet);
    expect(W - maxR).toBeGreaterThanOrEqual(quiet);
    expect(H - maxB).toBeGreaterThanOrEqual(quiet);

    // Centered: leftover slack split evenly (within one cell of rounding).
    expect(Math.abs(minX - (W - maxR))).toBeLessThanOrEqual(cell);
    expect(Math.abs(minY - (H - maxB))).toBeLessThanOrEqual(cell);

    // Regression: the old edge-to-edge draw started at (0,0) — never again.
    expect(minX).toBeGreaterThan(0);
    expect(minY).toBeGreaterThan(0);
  });

  it("stays in bounds on a non-square canvas and clears an empty matrix", () => {
    const { rects, canvas } = recordingCanvas(360, 300);
    paintHauntQr(canvas, []);
    expect(rects).toEqual([{ style: "#fff", x: 0, y: 0, w: 360, h: 300 }]);

    const m = [
      [true, false],
      [false, true],
    ];
    const r2 = recordingCanvas(360, 300);
    paintHauntQr(r2.canvas, m);
    for (const r of r2.rects.slice(1)) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(360);
      expect(r.y + r.h).toBeLessThanOrEqual(300);
    }
  });
});
