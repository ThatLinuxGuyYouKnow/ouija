/**
 * Haunt RECEIVE mode: watches a camera (or pasted text) for the looping
 * animated QR and reassembles the multimedia file.
 *
 * Decoding mirrors the skeleton's `scanQrLoop()` polling shape from
 * `@ouija/transports` (`qr-dom.ts`), but feeds the haunt envelope
 * (`HauntReceiver`) instead of the skeleton's `Message`/`decodeToken` path —
 * haunt carries arbitrary files, not sync messages. QR detection itself comes
 * from the vendored offline `jsQR` build (`vendor/jsQR.js`, MIT) loaded as a
 * classic script; the injectable `decode` parameter keeps the scan step
 * testable without a camera.
 *
 * Catchability (why this file polls the way it does):
 * - Poll FAST (self-rescheduling, 40 ms minimum gap) against a sender
 *   flipping every 125–500 ms. Polling at the same period as the flip
 *   aliases: the camera phase-locks onto mid-flip blended frames and
 *   systematically misses spells. Decode time itself jitters the period.
 * - After a hit, decode only a region around the code (`computeRoi`), which
 *   is proportionally cheaper; fall back to the whole frame after misses.
 * - Decode a CENTRE-CROPPED, DOWNSCALED frame (max 640 px), never the raw
 *   1080p feed: jsQR on full-res frames is slow enough to collapse the
 *   effective sample rate, and the spell is centred by design anyway.
 * - Inverted reads are tried only after a run of misses: the sender is
 *   always black-on-white, and the inverted pass makes every miss slower.
 */
import { HauntReceiver, type HauntFile } from "./haunt.js";
import {
  CALIBRATION_PAYLOAD,
  CalibrationTracker,
  type CalibrationState,
  type QrCorners,
} from "./qr-calibration.js";

export interface JsQrResult {
  data: string;
  location?: QrCorners;
}

export interface JsQrOptions {
  inversionAttempts?: string;
}

export type JsQrDecode = (
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  options?: JsQrOptions,
) => JsQrResult | null;

function globalJsQr(): JsQrDecode | null {
  const g = globalThis as unknown as { jsQR?: JsQrDecode };
  return typeof g.jsQR === "function" ? g.jsQR : null;
}

/** The sender always paints black-on-white, so the fast path skips the inverted pass (a miss costs ~40% less). */
const FAST_OPTIONS: JsQrOptions = { inversionAttempts: "dontInvert" };
const SLOW_OPTIONS: JsQrOptions = { inversionAttempts: "attemptBoth" };
const DECODE_OPTIONS = FAST_OPTIONS;

/** After this many consecutive misses, try an inverted/glare-flipped read before giving up on the frame. */
export const INVERT_AFTER_MISSES = 12;
/** After this many consecutive misses, drop the zoomed-in region and search the whole frame again. */
export const ROI_MISSES_BEFORE_RESET = 3;

export interface Roi {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Square region of interest around a decoded code (in the coordinates of the
 * frame it was found in), grown by `margin` per side and clamped to the
 * frame. Decoding only this region makes the next jsQR pass proportionally
 * cheaper, which is what lets a slow phone sample the loop more often.
 */
export function computeRoi(loc: QrCorners, width: number, height: number, margin = 0.35): Roi {
  const xs = [loc.topLeftCorner.x, loc.topRightCorner.x, loc.bottomRightCorner.x, loc.bottomLeftCorner.x];
  const ys = [loc.topLeftCorner.y, loc.topRightCorner.y, loc.bottomRightCorner.y, loc.bottomLeftCorner.y];
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const side = Math.min(
    Math.min(width, height),
    Math.ceil(Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * (1 + 2 * margin)),
  );
  const x = Math.max(0, Math.min(width - side, Math.round(cx - side / 2)));
  const y = Math.max(0, Math.min(height - side, Math.round(cy - side / 2)));
  return { x, y, w: side, h: side };
}

/** Longest edge (px) of the frame handed to jsQR. */
export const SCAN_MAX_DIM = 640;

export interface FrameCrop {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  outW: number;
  outH: number;
}

/**
 * Centre square-ish crop of the camera frame, downscaled so its longest
 * edge is at most `maxDim`. Pure — the geometry is unit-tested.
 */
export function computeFrameCrop(width: number, height: number, maxDim: number = SCAN_MAX_DIM): FrameCrop {
  const side = Math.min(width, height);
  const sx = Math.floor((width - side) / 2);
  const sy = Math.floor((height - side) / 2);
  const scale = side > maxDim ? maxDim / side : 1;
  const out = Math.max(1, Math.round(side * scale));
  return { sx, sy, sw: side, sh: side, outW: out, outH: out };
}

export interface HauntReceiveEvents {
  onFile(file: HauntFile): void;
  onProgress?(received: number, total: number): void;
  /** Non-fatal problems (camera misread storms are swallowed; conflicts and corrupt envelopes land here). */
  onError?(error: unknown): void;
}

/**
 * One decode attempt from raw camera pixels. Returns the completed file the
 * moment the final missing frame arrives, else null. Never throws for camera
 * noise (no QR found / bad checksum); throws only when jsQR itself is missing
 * or the receiver reports conflicting data.
 *
 * NOTE on order: frames may arrive in ANY order, with duplicates — the
 * skeleton's Reassembler collects indices until the set is complete.
 * Nothing needs to be caught in sequence.
 */
export function scanPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  receiver: HauntReceiver,
  decode?: JsQrDecode,
  scan?: { tryInverted?: boolean; onLocation?: (loc: QrCorners | null) => void },
): HauntFile | null {
  const fn = decode ?? globalJsQr();
  if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
  let hit: JsQrResult | null;
  try {
    hit = fn(pixels, width, height, scan?.tryInverted ? SLOW_OPTIONS : DECODE_OPTIONS);
  } catch {
    scan?.onLocation?.(null);
    return null; // detector hiccup; next poll retries
  }
  scan?.onLocation?.(hit?.location ?? null);
  if (!hit) return null;
  return receiver.addPayload(hit.data);
}

/**
 * One calibration decode attempt: feeds the tracker with whatever jsQR
 * saw (calibration spell, a transfer spell, or nothing) and returns the
 * fresh calibration state. A calibration payload fed to HauntReceiver
 * would be swallowed as a misread, so calibration can run safely even
 * while a sender is already looping.
 */
export function scanCalibrationPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  tracker: CalibrationTracker,
  decode?: JsQrDecode,
): CalibrationState {
  const fn = decode ?? globalJsQr();
  if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
  let hit: JsQrResult | null = null;
  try {
    hit = fn(pixels, width, height, SLOW_OPTIONS);
  } catch {
    hit = null; // detector hiccup counts as a miss
  }
  return tracker.observe(hit?.data ?? null, hit?.location, width, height);
}

export interface HauntCameraHandle {
  stop(): void;
}

interface CameraSession {
  stream: MediaStream;
  ctx: CanvasRenderingContext2D;
  grab(roi?: Roi | null): { data: Uint8ClampedArray; width: number; height: number; roi: Roi | null } | null;
  stop(): void;
}

async function openCameraSession(
  video: HTMLVideoElement,
  scratch: HTMLCanvasElement,
  facingMode: string,
): Promise<CameraSession> {
  if (!("mediaDevices" in navigator) || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("camera unavailable: this browser/context exposes no getUserMedia (try localhost, or paste mode below)");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.setAttribute("playsinline", "true");
  video.srcObject = stream;
  await video.play();
  const ctx = scratch.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("haunt receive: 2d canvas context unavailable");
  }
  return {
    stream,
    ctx,
    grab(roi) {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w <= 0 || h <= 0) return null;
      const crop = computeFrameCrop(w, h);
      if (scratch.width !== crop.outW || scratch.height !== crop.outH) {
        scratch.width = crop.outW;
        scratch.height = crop.outH;
      }
      ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.outW, crop.outH);
      const r = roi && roi.x + roi.w <= crop.outW && roi.y + roi.h <= crop.outH ? roi : null;
      const img = r ? ctx.getImageData(r.x, r.y, r.w, r.h) : ctx.getImageData(0, 0, crop.outW, crop.outH);
      return { data: img.data, width: img.width, height: img.height, roi: r };
    },
    stop() {
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    },
  };
}

/**
 * Opens the camera, polls frames, and delivers the reassembled file.
 * Must run in a secure context (localhost or https) for `getUserMedia`;
 * over plain `file://` use `addPastedPayloads()` below instead — the whole
 * pipeline stays offline either way.
 */
export async function startHauntCamera(
  video: HTMLVideoElement,
  scratch: HTMLCanvasElement,
  events: HauntReceiveEvents,
  options?: { pollMs?: number; facingMode?: string; receiver?: HauntReceiver },
): Promise<HauntCameraHandle> {
  // Minimum gap between decodes. The loop reschedules itself AFTER each decode
  // finishes, so a slow phone never queues overlapping jsQR passes.
  const pollMs = options?.pollMs ?? 40;
  const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
  const receiver = options?.receiver ?? new HauntReceiver();
  let stopped = false;
  let roi: Roi | null = null;
  let misses = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const poll = () => {
    if (stopped) return;
    const started = performance.now();
    try {
      const frame = session.grab(roi);
      if (frame) {
        const origin = frame.roi;
        let full = { w: frame.width, h: frame.height };
        if (origin) full = { w: scratch.width, h: scratch.height };
        const file = scanPixels(frame.data, frame.width, frame.height, receiver, undefined, {
          tryInverted: misses >= INVERT_AFTER_MISSES && misses % INVERT_AFTER_MISSES === 0,
          onLocation: (loc) => {
            if (!loc) {
              misses++;
              if (roi && misses % ROI_MISSES_BEFORE_RESET === 0) roi = null;
              return;
            }
            misses = 0;
            const ox = origin?.x ?? 0;
            const oy = origin?.y ?? 0;
            const shift = (p: { x: number; y: number }) => ({ x: p.x + ox, y: p.y + oy });
            roi = computeRoi(
              {
                topLeftCorner: shift(loc.topLeftCorner),
                topRightCorner: shift(loc.topRightCorner),
                bottomRightCorner: shift(loc.bottomRightCorner),
                bottomLeftCorner: shift(loc.bottomLeftCorner),
              },
              full.w,
              full.h,
            );
          },
        });
        if (file) {
          events.onFile(file);
          receiver.reset();
        } else {
          const p = receiver.progress();
          if (p) events.onProgress?.(p.received, p.total);
        }
      }
    } catch (e) {
      events.onError?.(e);
    }
    if (!stopped) timer = setTimeout(poll, Math.max(0, pollMs - (performance.now() - started)));
  };
  timer = setTimeout(poll, 0);
  return {
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      session.stop();
    },
  };
}

export interface HauntCalibrationEvents {
  onState(state: CalibrationState): void;
  onError?(error: unknown): void;
}

/**
 * Calibration mode: opens the same camera, but only watches for the
 * sender's static calibration spell and reports live training guidance.
 * Call `stop()` on the returned handle, then `startHauntCamera()` to
 * begin catching for real.
 */
export async function startHauntCalibration(
  video: HTMLVideoElement,
  scratch: HTMLCanvasElement,
  events: HauntCalibrationEvents,
  options?: { pollMs?: number; facingMode?: string },
): Promise<HauntCameraHandle> {
  const pollMs = options?.pollMs ?? 100;
  const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
  const tracker = new CalibrationTracker();
  let stopped = false;
  const poll = () => {
    if (stopped) return;
    try {
      const frame = session.grab();
      if (!frame) return;
      events.onState(scanCalibrationPixels(frame.data, frame.width, frame.height, tracker));
    } catch (e) {
      events.onError?.(e);
    }
  };
  const timer = setInterval(poll, pollMs);
  events.onState(tracker.state());
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
      session.stop();
    },
  };
}

export { CALIBRATION_PAYLOAD };

/**
 * Camera-free fallback (and the path tests exercise): feed pasted QR payload
 * lines — one `OUIJA-QR...` string per line — through the same receiver.
 * Returns the completed file if the pasted batch finishes it.
 */
export function addPastedPayloads(text: string, receiver: HauntReceiver, events: HauntReceiveEvents): HauntFile | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) throw new Error("paste box is empty");
  let done: HauntFile | null = null;
  try {
    for (const line of lines) {
      const file = receiver.addPayload(line);
      if (file) {
        done = file;
        receiver.reset();
        break;
      }
    }
  } catch (e) {
    events.onError?.(e);
    throw e;
  }
  const p = receiver.progress();
  if (p) events.onProgress?.(p.received, p.total);
  if (done) events.onFile(done);
  return done;
}
