/**
 * QR matrix encoding for the haunt send mode.
 *
 * The skeleton (`@ouija/transports` `qr-dom.ts`) deliberately bundles no QR
 * matrix generator: the caller injects `encodeQrMatrix(text) -> boolean[][]`.
 * This module is that injection, backed by the vendored offline
 * `qrcode-generator` build (`vendor/qrcode.js`, MIT) loaded as a classic
 * script — no network, no bundler needed for it.
 *
 * The factory parameter keeps this testable without a DOM or the vendor
 * script (tests inject a stub; production omits it and uses the global).
 */

export interface QrInstance {
  addData(text: string, mode?: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
}

export type QrFactory = (typeNumber: number, errorCorrectionLevel: string) => QrInstance;

function globalFactory(): QrFactory | null {
  const g = globalThis as unknown as { qrcode?: QrFactory };
  return typeof g.qrcode === "function" ? g.qrcode : null;
}

const ALNUM = /^[0-9A-Z $%*+\-./:]+$/;

/**
 * Renders one QR payload string to a dark-module matrix (true = dark).
 * `typeNumber 0` lets the library pick the smallest QR version that fits;
 * error correction "M" balances density against screen-to-camera noise.
 */
export function encodeQrMatrix(text: string, factory?: QrFactory): boolean[][] {
  const make = factory ?? globalFactory();
  if (!make) throw new Error("qr-matrix: qrcode library not loaded (vendor/qrcode.js must load before the bundle)");
  const qr = make(0, "M");
  // Alphanumeric mode (5.5 bits/char vs 8) when the text allows it: haunt droplets always do.
  qr.addData(text, ALNUM.test(text) ? "Alphanumeric" : "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const matrix: boolean[][] = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    matrix.push(row);
  }
  return matrix;
}
