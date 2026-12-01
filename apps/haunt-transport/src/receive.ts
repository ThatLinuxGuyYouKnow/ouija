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
 */
import { HauntReceiver, type HauntFile } from "./haunt.js";

export interface JsQrResult {
  data: string;
}

export type JsQrDecode = (pixels: Uint8ClampedArray, width: number, height: number) => JsQrResult | null;

function globalJsQr(): JsQrDecode | null {
  const g = globalThis as unknown as { jsQR?: JsQrDecode };
  return typeof g.jsQR === "function" ? g.jsQR : null;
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
    hit = fn(pixels, width, height);
  } catch {
    return null; // detector hiccup; next poll retries
  }
  if (!hit) return null;
  return receiver.addPayload(hit.data);
}

export interface HauntCameraHandle {
  stop(): void;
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
  options?: { pollMs?: number; facingMode?: string },
): Promise<HauntCameraHandle> {
  const pollMs = options?.pollMs ?? 250;
  const facingMode = options?.facingMode ?? "environment";
  if (!("mediaDevices" in navigator) || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("camera unavailable: this browser/context exposes no getUserMedia (try localhost, or paste mode below)");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode }, audio: false });
  video.setAttribute("playsinline", "true");
  video.srcObject = stream;
  await video.play();

  const receiver = new HauntReceiver();
  const ctx = scratch.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("haunt receive: 2d canvas context unavailable");
  }
  let stopped = false;
  const poll = () => {
    if (stopped) return;
    try {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (w > 0 && h > 0) {
        if (scratch.width !== w || scratch.height !== h) {
          scratch.width = w;
          scratch.height = h;
        }
        ctx.drawImage(video, 0, 0, w, h);
        const img = ctx.getImageData(0, 0, w, h);
        const file = scanPixels(img.data, w, h, receiver);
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
  };
  const timer = setInterval(poll, pollMs);
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
      stream.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
    },
  };
}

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
