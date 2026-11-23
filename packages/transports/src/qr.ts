/**
 * QR payload encoding: pure functions only (design.md). Rendering a QR
 * code to canvas and scanning one from a camera are DOM/device concerns
 * kept out of this package entirely (a later, thin layer in the apps);
 * this module only turns one `Frame` (already split to QR-sized pieces by
 * whoever calls `frame()` from `@ouija/sync`, using a `maxPayload` sized
 * for QR capacity) into one scannable text payload, and back.
 *
 * A camera scan is noisier than copy/paste: partial frames, misreads, and
 * out-of-order or repeated scans of the same code in a looping animated
 * sequence are all normal, not exceptional, so every payload here carries
 * its own checksum and the decoder is built to be fed scans in any order,
 * including duplicates, just like `Reassembler` already tolerates for byte
 * frames.
 */
import { crc32Hex, toBase64Url, fromBase64Url, type Frame } from "@ouija/sync";

/** Literal prefix every QR payload starts with, so a payload from this package is never confused with a token or a chunk string from `src/token.ts` (different prefixes, different formats). */
const QR_PREFIX = "OUIJA-QR";

/** Thrown by `qrPayloadToFrame` for any malformed, truncated, or checksum-mismatched scan. Always this type; a camera misread never escapes as `TypeError`/`RangeError`/`SyntaxError` from whatever happened to break first. */
export class QrPayloadError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "QrPayloadError";
  }
}

/**
 * Encodes each of `frames` as one scannable text payload:
 * `OUIJA-QR.<msgId>.<index>.<total>.<base64url payload>.<crc32 of everything before it, hex>`.
 *
 * The checksum covers the whole payload up to that point (header and
 * body), not just the body, so a misread anywhere in the string — not only
 * in the base64url section — is caught before `qrPayloadToFrame` ever
 * tries to interpret the frame's own fields.
 */
export function framesToQrPayloads(frames: Frame[]): string[] {
  return frames.map((f) => {
    const body = `${QR_PREFIX}.${f.msgId}.${f.index}.${f.total}.${toBase64Url(f.payload)}`;
    return `${body}.${crc32Hex(new TextEncoder().encode(body))}`;
  });
}

/**
 * Inverse of `framesToQrPayloads`, one scan at a time. Never throws
 * anything but `QrPayloadError`.
 */
export function qrPayloadToFrame(payload: string): Frame {
  const lastDot = payload.lastIndexOf(".");
  if (lastDot === -1) throw new QrPayloadError("malformed QR payload: no checksum separator found");
  const body = payload.slice(0, lastDot);
  const checksum = payload.slice(lastDot + 1);
  let expectedChecksum: string;
  try {
    expectedChecksum = crc32Hex(new TextEncoder().encode(body));
  } catch (cause) {
    throw new QrPayloadError("could not checksum payload", { cause });
  }
  if (checksum !== expectedChecksum) {
    throw new QrPayloadError("checksum mismatch: QR scan is corrupted or misread");
  }
  const parts = body.split(".");
  if (parts.length < 5) {
    throw new QrPayloadError(`malformed QR payload: expected at least 5 dot-separated header parts, got ${parts.length}`);
  }
  // msgId may itself contain dots, so only the prefix (first field) and the
  // three trailing fields (index, total, payload) have fixed positions;
  // everything in between is the msgId, rejoined.
  const prefix = parts[0]!;
  const payloadText = parts.at(-1)!;
  const totalText = parts.at(-2)!;
  const indexText = parts.at(-3)!;
  const msgId = parts.slice(1, -3).join(".");
  if (prefix !== QR_PREFIX) throw new QrPayloadError(`unrecognized QR payload prefix: ${JSON.stringify(prefix)}`);
  const index = Number(indexText);
  const total = Number(totalText);
  if (!Number.isInteger(index) || !Number.isInteger(total)) {
    throw new QrPayloadError("QR payload index/total must be integers");
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(payloadText);
  } catch (cause) {
    throw new QrPayloadError("invalid base64url QR payload", { cause });
  }
  return { msgId, index, total, payload: bytes };
}
