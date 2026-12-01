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
 * - Poll FAST (100 ms default) against a sender flipping every 250–500 ms.
 *   Polling at the same period as the flip aliases: the camera phase-locks
 *   onto mid-flip blended frames and systematically misses spells.
 * - Decode a CENTRE-CROPPED, DOWNSCALED frame (max 640 px), never the raw
 *   1080p feed: jsQR on full-res frames is slow enough to collapse the
 *   effective sample rate, and the spell is centred by design anyway.
 * - `inversionAttempts: "attemptBoth"` so inverted/glare-flipped codes
 *   still decode.
 */
import { HauntReceiver, type HauntFile } from "./haunt.js";
import {
  CALIBRATION_PAYLOAD,
  CalibrationTracker,
  type CalibrationState,
  type QrCorners,
} from "./calibration.js";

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

const DECODE_OPTIONS: JsQrOptions = { inversionAttempts: "attemptBoth" };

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
): HauntFile | null {
  const fn = decode ?? globalJsQr();
  if (!fn) throw new Error("haunt receive: jsQR library not loaded (vendor/jsQR.js must load before the bundle)");
  let hit: JsQrResult | null;
  try {
    hit = fn(pixels, width, height, DECODE_OPTIONS);
  } catch {
    return null; // detector hiccup; next poll retries
  }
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
    hit = fn(pixels, width, height, DECODE_OPTIONS);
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
  grab(): { data: Uint8ClampedArray; width: number; height: number } | null;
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
    grab() {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w <= 0 || h <= 0) return null;
      const crop = computeFrameCrop(w, h);
      if (scratch.width !== crop.outW || scratch.height !== crop.outH) {
        scratch.width = crop.outW;
        scratch.height = crop.outH;
      }
      ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.outW, crop.outH);
      const img = ctx.getImageData(0, 0, crop.outW, crop.outH);
      return { data: img.data, width: crop.outW, height: crop.outH };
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
  const pollMs = options?.pollMs ?? 100;
  const session = await openCameraSession(video, scratch, options?.facingMode ?? "environment");
  const receiver = options?.receiver ?? new HauntReceiver();
  let stopped = false;
  const poll = () => {
    if (stopped) return;
    try {
      const frame = session.grab();
      if (!frame) return;
      const file = scanPixels(frame.data, frame.width, frame.height, receiver);
      if (file) {
        events.onFile(file);
        receiver.reset();
      } else {
        const p = receiver.progress();
        if (p) events.onProgress?.(p.received, p.total);
      }
    } catch (e) {
      events.onError?.(e);
    }
  };
  const timer = setInterval(poll, pollMs);
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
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
