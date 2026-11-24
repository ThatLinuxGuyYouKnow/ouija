/**
 * Thin DOM layer for QR, per design.md: `src/qr.ts` holds the pure
 * payload encode/decode; this module only wires those strings to a
 * `<canvas>` (render, looping) and a video element / camera frame source
 * (scan), per R3 ("looping animated QR sequence", "decoded from camera
 * input in any order").
 *
 * This package deliberately does not bundle a QR matrix generator or a
 * camera-frame QR decoder — neither is a transport concern, both are
 * sizable third-party choices, and `transports` SHALL NOT gain a new
 * runtime dependency just to draw boxes on a canvas. Callers (the apps)
 * inject:
 *   - `encodeQrMatrix(text) -> boolean[][]`: true = dark module.
 *   - `decodeQrFromImage(source) -> string | null`: one scan attempt.
 * This module owns only the loop timing, the canvas draw, and feeding
 * decoded text through `qrPayloadToFrame` + `Reassembler`.
 */
import { Reassembler, decodeToken, encodeToken, frame as splitFrame, type Frame, type Message, FrameError } from "@ouija/sync";
import { framesToQrPayloads, qrPayloadToFrame, QrPayloadError } from "./qr.js";

/**
 * Encodes `msg` as a looping QR sequence's payloads, mirroring
 * `token.ts`'s `tokenChunks`: frames carry an `encodeToken` token's own
 * UTF-8 text bytes, split to at most `maxPayloadBytes` per frame (pick
 * this for the QR version/capacity in use), each wrapped into one
 * scannable string by `framesToQrPayloads`. `scanQrLoop`'s `onMessage`
 * delivers the inverse.
 */
export function qrPayloadsForMessage(msg: Message, maxPayloadBytes: number): string[] {
  const token = encodeToken(msg);
  const bytes = new TextEncoder().encode(token);
  const msgId = crypto.randomUUID();
  const frames = splitFrame(bytes, maxPayloadBytes, msgId);
  return framesToQrPayloads(frames);
}

/** Draws a QR matrix (true = dark module) onto `canvas`, filling it edge to edge. */
export function drawQrMatrix(canvas: { width: number; height: number; getContext(kind: "2d"): CanvasLike | null }, matrix: boolean[][]): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("qr-dom: canvas 2D context unavailable");
  const size = matrix.length;
  const cell = size > 0 ? Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / size)) : 0;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000";
  for (let y = 0; y < size; y++) {
    const row = matrix[y]!;
    for (let x = 0; x < row.length; x++) {
      if (row[x]) ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
}

/** Minimal shape of a 2D canvas context this module needs; satisfied by both a real `CanvasRenderingContext2D` and a test fake. */
export interface CanvasLike {
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
}

export interface QrCanvas {
  width: number;
  height: number;
  getContext(kind: "2d"): CanvasLike | null;
}

/**
 * Renders `payloads` on `canvas` in a loop, one every `intervalMs`, until
 * `stop()` is called. `encodeQrMatrix` is injected (see module docs).
 * Returns `stop` rather than a token/handle, so callers can't forget to
 * stop it with the wrong id.
 */
export function renderQrLoop(
  canvas: QrCanvas,
  payloads: string[],
  encodeQrMatrix: (text: string) => boolean[][],
  intervalMs: number,
  setIntervalFn: typeof setInterval = setInterval,
  clearIntervalFn: typeof clearInterval = clearInterval,
): { stop: () => void } {
  if (payloads.length === 0) return { stop: () => {} };
  let i = 0;
  const draw = () => {
    drawQrMatrix(canvas, encodeQrMatrix(payloads[i % payloads.length]!));
    i++;
  };
  draw();
  const handle = setIntervalFn(draw, intervalMs);
  return {
    stop: () => clearIntervalFn(handle),
  };
}

/**
 * Pulls frames from repeated calls to `decodeQrFromImage(source)` (one
 * attempt per `pollMs`) and feeds whatever decodes into a `Reassembler`,
 * calling `onMessage` once a full `Message` is reassembled. Reassembled
 * bytes are the UTF-8 text of an `encodeToken` token (mirroring
 * `token.ts`'s chunk convention: frames carry a token's own text bytes,
 * never the pre-compression `Message`), so the final step back to a
 * `Message` is `decodeToken`, same as `TokenChunkAssembler.add` does.
 *
 * Malformed or mid-read scans (bad checksum, partial frame, camera noise)
 * are expected — they're swallowed here, not reported as errors, since the
 * same QR keeps looping and a later scan will succeed (R3: "decoded from
 * camera input in any order"). A `FrameError` from the `Reassembler`
 * itself (frames disagreeing on `total`) is forwarded to `onError`, since
 * that indicates corrupted/conflicting source data, not a transient
 * misread. Returns `stop`.
 */
export function scanQrLoop<Source>(
  source: Source,
  decodeQrFromImage: (source: Source) => string | null,
  onMessage: (message: Message) => void,
  pollMs: number,
  options?: {
    onError?: (error: unknown) => void;
    reassembler?: Reassembler;
    setIntervalFn?: typeof setInterval;
    clearIntervalFn?: typeof clearInterval;
  },
): { stop: () => void } {
  const reassembler = options?.reassembler ?? new Reassembler();
  const setIntervalFn = options?.setIntervalFn ?? setInterval;
  const clearIntervalFn = options?.clearIntervalFn ?? clearInterval;
  const poll = () => {
    let text: string | null;
    try {
      text = decodeQrFromImage(source);
    } catch {
      return; // camera read failed this tick; try again next tick
    }
    if (text === null) return;
    let frame: Frame;
    try {
      frame = qrPayloadToFrame(text);
    } catch (e) {
      if (e instanceof QrPayloadError) return; // misread; the sequence loops, so just wait
      throw e;
    }
    let bytes: Uint8Array | null;
    try {
      bytes = reassembler.add(frame);
    } catch (e) {
      if (e instanceof FrameError) {
        options?.onError?.(e);
        return;
      }
      throw e;
    }
    if (bytes === null) return;
    const message = decodeToken(new TextDecoder().decode(bytes));
    onMessage(message);
  };
  const handle = setIntervalFn(poll, pollMs);
  return { stop: () => clearIntervalFn(handle) };
}
