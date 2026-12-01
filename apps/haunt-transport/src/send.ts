/**
 * Haunt SEND mode: flashes QR payload strings on a <canvas> in a loop.
 *
 * Draws through the skeleton's own `drawQrMatrix()` from
 * `@ouija/transports` (same primitive the skeleton's `renderQrLoop` uses),
 * but with frame-index reporting so the UI can show "SPELL 3 / 12" progress.
 * The Halloween look (pumpkin glow border, torch flicker, spell counter) lives
 * entirely in CSS around the canvas — the QR modules themselves stay
 * high-contrast black-on-white so phones and the receive mode keep scanning.
 */
import { drawQrMatrix, type QrCanvas } from "@ouija/transports";
import { encodeQrMatrix } from "./qr-matrix.js";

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
    drawQrMatrix(canvas, encodeQrMatrix(payloads[i % payloads.length] as string));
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
