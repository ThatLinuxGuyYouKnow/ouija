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
 * Halloween designs. Each is a pixel-art character stamped in the centre of the
 * code on a white knockout, over ordinary square modules. Everything stays pure
 * black on white and is drawn with `fillRect` only (all the skeleton's canvas
 * shape offers). The data modules are untouched, so scan speed matches `plain`;
 * the covered modules (under 5%) are recovered by QR error correction (level M
 * repairs up to 15%). Small codes (the calibration spell) never get an emblem.
 */
export const QR_STYLES = ["plain", "skeleton", "frankenstein", "pumpkin"] as const;
export type QrStyle = (typeof QR_STYLES)[number];

/** 11x11 emblems, `X` = dark. */
export const EMBLEMS: Record<Exclude<QrStyle, "plain">, readonly string[]> = {
  skeleton: [
    "..XXXXXXX..",
    ".XXXXXXXXX.",
    "XXXXXXXXXXX",
    "XX..XXX..XX",
    "XX..XXX..XX",
    "XXXXX.XXXXX",
    ".XXXXXXXXX.",
    "..XXXXXXX..",
    "..X.X.X.X..",
    "..X.X.X.X..",
    "...XXXXX...",
  ],
  frankenstein: [
    "XXXXXXXXXXX",
    "XXXXXXXXXXX",
    "X.X.X.X.X.X",
    "X.XXX.XXX.X",
    "X.X.X.X.X.X",
    "XX...X...XX",
    "XX.......XX",
    "X.XXXXXXX.X",
    "X.X.X.X.X.X",
    ".X.......X.",
    "..XXXXXXX..",
  ],
  pumpkin: [
    "....XXX....",
    ".....X.....",
    "..XXXXXXX..",
    ".XXXXXXXXX.",
    "XX..XXX..XX",
    "XXX.XXX.XXX",
    "XXXXX.XXXXX",
    "XXXXXXXXXXX",
    "XX.X.X.X.XX",
    ".XXX...XXX.",
    "..XXXXXXX..",
  ],
};
export const EMBLEM_SIZE = 11;
/** Smallest code (modules per side) that gets an emblem: (11+2)^2 = 169 modules, under 5% of 61^2. */
export const EMBLEM_MIN_MODULES = 61;

/**
 * Paints a QR matrix centered on `canvas` with a white quiet zone.
 * Pure black (#000) modules on pure white (#fff) — never themed in colour —
 * so jsQR and phone cameras decode reliably against the dark Halloween stage.
 */
export function paintHauntQr(canvas: QrCanvas, matrix: boolean[][], style: QrStyle = "plain"): void {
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
  const emblem = style !== "plain" && n >= EMBLEM_MIN_MODULES ? EMBLEMS[style] : null;
  const knock = emblem ? Math.floor((n - EMBLEM_SIZE) / 2) : -1;
  const covered = (r: number, c: number) =>
    emblem !== null && r >= knock - 1 && r <= knock + EMBLEM_SIZE && c >= knock - 1 && c <= knock + EMBLEM_SIZE;

  ctx.fillStyle = "#000";
  for (let y = 0; y < n; y++) {
    const row = matrix[y]!;
    for (let x = 0; x < row.length; x++) {
      if (row[x] && !covered(y, x)) ctx.fillRect(ox + x * cell, oy + y * cell, cell, cell);
    }
  }
  if (emblem) {
    for (let r = 0; r < EMBLEM_SIZE; r++) {
      for (let c = 0; c < EMBLEM_SIZE; c++) {
        if (emblem[r]![c] === "X") ctx.fillRect(ox + (knock + c) * cell, oy + (knock + r) * cell, cell, cell);
      }
    }
  }
}

export interface HauntSendOptions {
  /** Ms per animated frame. Default 250 (4 fps). */
  intervalMs?: number;
  /** Module design. Default `plain`. */
  style?: QrStyle;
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
    paintHauntQr(canvas, encodeQrMatrix(payloads[i % payloads.length] as string), options?.style);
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
