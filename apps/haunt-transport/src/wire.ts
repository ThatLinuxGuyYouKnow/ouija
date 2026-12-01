/**
 * Haunt wire format: one droplet per QR code, as QR *alphanumeric-mode* text.
 *
 * Alphanumeric mode spends 5.5 bits per character versus 8 for byte mode.
 * The old base64url-in-byte-mode payload carried 6 data bits per 8 spent
 * (75%); base44 below carries 16 data bits per 16.5 spent (97%), and the
 * 36-char msgId + "OUIJA-QR" + hex CRC text header is replaced by a 13-byte
 * binary header. Same bytes per spell, far fewer modules (bigger, easier
 * to catch), or more bytes per spell at the same module size.
 *
 * Packet bytes: `02 | id u32 | k u16 | n u16 | len u32 | chunk | crc32 u32`
 * (big endian, CRC over everything before it).
 */
import { crc32Hex } from "@ouija/sync";

/** QR alphanumeric charset minus space (a trailing space would be eaten by paste/trim). */
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ$%*+-./:";
const BASE = ALPHABET.length; // 44; 44^3 = 85184 >= 65536 so 2 bytes -> 3 chars
const INDEX = new Map([...ALPHABET].map((c, i) => [c, i]));

export const WIRE_VERSION = 2;
export const WIRE_HEADER_BYTES = 13;
export const WIRE_CRC_BYTES = 4;

export function toBase44(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const v = (bytes[i]! << 8) | bytes[i + 1]!;
    out += ALPHABET[v % BASE]! + ALPHABET[Math.floor(v / BASE) % BASE]! + ALPHABET[Math.floor(v / (BASE * BASE))]!;
  }
  if (bytes.length % 2 === 1) {
    const v = bytes[bytes.length - 1]!;
    out += ALPHABET[v % BASE]! + ALPHABET[Math.floor(v / BASE)]!;
  }
  return out;
}

/** Returns null for any character outside the alphabet or impossible length/value. */
export function fromBase44(text: string): Uint8Array | null {
  const rem = text.length % 3;
  if (rem === 1) return null;
  const out = new Uint8Array(Math.floor(text.length / 3) * 2 + (rem === 2 ? 1 : 0));
  let o = 0;
  const digit = (i: number) => INDEX.get(text[i]!);
  for (let i = 0; i + 2 < text.length; i += 3) {
    const a = digit(i);
    const b = digit(i + 1);
    const c = digit(i + 2);
    if (a === undefined || b === undefined || c === undefined) return null;
    const v = a + b * BASE + c * BASE * BASE;
    if (v > 0xffff) return null;
    out[o++] = v >> 8;
    out[o++] = v & 0xff;
  }
  if (rem === 2) {
    const a = digit(text.length - 2);
    const b = digit(text.length - 1);
    if (a === undefined || b === undefined) return null;
    const v = a + b * BASE;
    if (v > 0xff) return null;
    out[o] = v;
  }
  return out;
}

export interface Droplet {
  id: number;
  k: number;
  n: number;
  len: number;
  chunk: Uint8Array;
}

const crc = (bytes: Uint8Array): number => parseInt(crc32Hex(bytes), 16) >>> 0;

export function encodeDroplet(d: Droplet): string {
  const body = new Uint8Array(WIRE_HEADER_BYTES + d.chunk.length);
  const v = new DataView(body.buffer);
  body[0] = WIRE_VERSION;
  v.setUint32(1, d.id >>> 0);
  v.setUint16(5, d.k);
  v.setUint16(7, d.n);
  v.setUint32(9, d.len);
  body.set(d.chunk, WIRE_HEADER_BYTES);
  const out = new Uint8Array(body.length + WIRE_CRC_BYTES);
  out.set(body);
  new DataView(out.buffer).setUint32(body.length, crc(body));
  return toBase44(out);
}

/** null for anything that is not an intact haunt droplet (misread, calibration spell, foreign QR). */
export function decodeDroplet(text: string): Droplet | null {
  const bytes = fromBase44(text);
  if (!bytes || bytes.length <= WIRE_HEADER_BYTES + WIRE_CRC_BYTES || bytes[0] !== WIRE_VERSION) return null;
  const body = bytes.subarray(0, bytes.length - WIRE_CRC_BYTES);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(body.length) !== crc(body)) return null;
  const k = v.getUint16(5);
  if (k < 1) return null;
  return {
    id: v.getUint32(1),
    k,
    n: v.getUint16(7),
    len: v.getUint32(9),
    chunk: body.slice(WIRE_HEADER_BYTES),
  };
}
