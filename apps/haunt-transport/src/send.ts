/**
 * Haunt SEND mode: flashes QR payload strings on a <canvas> in a loop.
 *
 * Frame splitting / payload checksums are the skeleton's own codec
 * (`frame` / `framesToQrPayloads` from `@ouija/sync` / `@ouija/transports`) —
 * this module only owns the animation loop (with frame-index reporting so the
 * UI can show "SPELL 3 / 12" progress) and the canvas paint.
 *
 * Paint note: we deliberately do NOT use the skeleton's `drawQrMatrix()` here.
 * It fills edge-to-edge from the top-left with no quiet zone, so the top/left
 * modules touch the canvas edge — and our Halloween stage around the canvas
 * is black, which jsQR reads as merged dark modules. `paintHauntQr()` below
 * instead centers the matrix with a spec 4-module white quiet zone, keeping
 * modules pure black-on-white. The Halloween look (pumpkin glow border, torch
 * flicker, spell counter) lives entirely in CSS around the canvas — never on
 * the modules themselves, so phones and receive mode keep scanning.
 */
import type { QrCanvas } from "@ouija/transports";
import { encodeQrMatrix } from "./qr-matrix.js";
import { CALIBRATION_PAYLOAD } from "./calibration.js";

export { CALIBRATION_PAYLOAD };

/**
 * Paints the static calibration spell ("starting spell"): one unchanging,
 * low-density QR the receiver trains its camera on before the loop starts.
 * Hold this on screen while the receiver reports LOCKED.
 */
export function paintCalibrationQr(canvas: QrCanvas): void {
  paintHauntQr(canvas, encodeQrMatrix(CALIBRATION_PAYLOAD));
}

/** White margin around the QR, in modules (QR spec minimum). */
export const HAUNT_QUIET_MODULES = 4;

/**
 * Paints a QR matrix centered on `canvas` with a white quiet zone.
 * Pure black (#000) modules on pure white (#fff) — never themed — so jsQR
 * and phone cameras decode reliably against the dark Halloween stage.
 */
export function paintHauntQr(canvas: QrCanvas, matrix: boolean[][]): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("haunt send: canvas 2D context unavailable");
  const n = matrix.length;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (n === 0) return;
  const span = n + HAUNT_QUIET_MODULES * 2;
  const cell = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / span));
  const total = cell * span;
  // Center the whole (quiet-zone-inclusive) block; fractional leftovers stay
  // white, keeping the quiet zone intact on all four sides.
  const ox = Math.floor((canvas.width - total) / 2) + HAUNT_QUIET_MODULES * cell;
  const oy = Math.floor((canvas.height - total) / 2) + HAUNT_QUIET_MODULES * cell;
  ctx.fillStyle = "#000";
  for (let y = 0; y < n; y++) {
    const row = matrix[y]!;
    for (let x = 0; x < row.length; x++) {
      if (row[x]) ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
    }
  }
}

export interface HauntSendOptions {
  /** Ms per animated frame. Default 250 (4 fps). */
  intervalMs?: number;
  /** Called after every frame flip (including the first paint). */
  onFrame?: (index: number, total: number) => void;
}

export interface HauntSendHandle {
  readonly total: number;
  stop(): void;
  pause(): void;
  resume(): void;
  stepNext(): void;
  stepPrev(): void;
}

export function startHauntSend(
  canvas: QrCanvas,
  payloads: string[],
  options?: HauntSendOptions,
  setIntervalFn: typeof setInterval = setInterval,
  clearIntervalFn: typeof clearInterval = clearInterval,
): HauntSendHandle {
  if (payloads.length === 0) throw new Error("haunt send: nothing to send (empty payload list)");
  const intervalMs = options?.intervalMs ?? 250;
  const onFrame = options?.onFrame;
  let i = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const paint = () => {
    paintHauntQr(canvas, encodeQrMatrix(payloads[i % payloads.length] as string));
    onFrame?.(i % payloads.length, payloads.length);
  };
  const tick = () => {
    i = (i + 1) % payloads.length;
    paint();
  };

  paint();
  timer = setIntervalFn(tick, intervalMs);

  return {
    total: payloads.length,
    stop: () => {
      if (timer !== null) clearIntervalFn(timer);
      timer = null;
    },
    pause: () => {
      if (timer !== null) clearIntervalFn(timer);
      timer = null;
    },
    resume: () => {
      if (timer !== null) return;
      timer = setIntervalFn(tick, intervalMs);
    },
    stepNext: () => tick(),
    stepPrev: () => {
      i = (i - 1 + payloads.length) % payloads.length;
      paint();
    },
  };
}
