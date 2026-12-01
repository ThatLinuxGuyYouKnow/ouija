/**
 * Haunt transport: multimedia files over the Ouija skeleton's offline
 * animated-QR channel.
 *
 * This module is PURE (no DOM, no camera, no network): it packs an arbitrary
 * file (name + mime + bytes) into one opaque blob, splits it into fountain
 * droplets (`fountain.ts`: any K+~2 droplets rebuild it, in any order) and
 * encodes each droplet as compact QR alphanumeric text (`wire.ts`).
 * Receiving is the exact inverse. Only the CRC32 helper comes from the
 * skeleton (`@ouija/sync`); nothing in the skeleton is modified.
 */
import { crc32Hex } from "@ouija/sync";
import { chunkBlob, FountainDecoder, makeDroplet } from "./fountain.js";
import { decodeDroplet, encodeDroplet } from "./wire.js";

/** A multimedia file in transit. `bytes` are the raw file bytes. */
export interface HauntFile {
  /** Original file name (basename only, no path). */
  name: string;
  /** MIME type as reported by the file picker (may be empty). */
  mime: string;
  bytes: Uint8Array;
}

/** Thrown for any malformed packed blob or invalid haunt input. Never anything else from `unpack`. */
export class HauntError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "HauntError";
  }
}

/** Magic bytes every packed blob starts with, so a random QR scan is never mistaken for a haunt file. */
const HAUNT_MAGIC = "HAUNT1";
const MAGIC_BYTES = new TextEncoder().encode(HAUNT_MAGIC);

/** Upper bound on raw file bytes accepted. Animated QR is a ~2KB/s channel;
 *  beyond this a transfer loop takes minutes. Callers should warn well before it. */
export const MAX_HAUNT_BYTES = 200_000;

/** Smallest frame payload worth putting on a QR code (header overhead dominates below this). */
export const MIN_PAYLOAD_BYTES = 16;

function newMsgId(): string {
  try {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
  } catch {
    // fall through to Math.random fallback (e.g. non-secure contexts)
  }
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)];
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
}

/**
 * Packs a file into one opaque blob:
 * `HAUNT1 | u32BE(headerLen) | UTF-8 JSON {n, t} | raw bytes`.
 * The blob is what gets framed, so one reassembly yields everything the
 * receiver needs (name, type, bytes) with no side channel.
 */
export function packHauntFile(file: HauntFile): Uint8Array {
  if (file.name.length === 0) throw new HauntError("file name must not be empty");
  if (file.name.length > 255) throw new HauntError("file name too long (max 255 chars)");
  if (file.mime.length > 128) throw new HauntError("mime type too long (max 128 chars)");
  if (file.bytes.length > MAX_HAUNT_BYTES) {
    throw new HauntError(`file too large for animated QR (${file.bytes.length} bytes > ${MAX_HAUNT_BYTES})`);
  }
  const header = JSON.stringify({ n: file.name, t: file.mime });
  const headerBytes = new TextEncoder().encode(header);
  const out = new Uint8Array(MAGIC_BYTES.length + 4 + headerBytes.length + file.bytes.length);
  out.set(MAGIC_BYTES, 0);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(MAGIC_BYTES.length, headerBytes.length, false);
  out.set(headerBytes, MAGIC_BYTES.length + 4);
  out.set(file.bytes, MAGIC_BYTES.length + 4 + headerBytes.length);
  return out;
}

/** Inverse of `packHauntFile`. Throws `HauntError` for anything malformed. */
export function unpackHauntFile(blob: Uint8Array): HauntFile {
  if (blob.length < MAGIC_BYTES.length + 4) throw new HauntError("blob too short to be a haunt file");
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (blob[i] !== MAGIC_BYTES[i]) throw new HauntError("not a haunt file (bad magic)");
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const headerLen = view.getUint32(MAGIC_BYTES.length, false);
  if (headerLen > 1024) throw new HauntError("haunt header implausibly large");
  const headerStart = MAGIC_BYTES.length + 4;
  if (blob.length < headerStart + headerLen) throw new HauntError("haunt blob truncated in header");
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(blob.slice(headerStart, headerStart + headerLen)));
  } catch (cause) {
    throw new HauntError("haunt header is not valid JSON", { cause });
  }
  if (typeof header !== "object" || header === null) throw new HauntError("haunt header must be an object");
  const n = (header as { n?: unknown }).n;
  const t = (header as { t?: unknown }).t;
  if (typeof n !== "string" || n.length === 0 || n.length > 255) throw new HauntError("haunt header has a bad file name");
  if (typeof t !== "string" || t.length > 128) throw new HauntError("haunt header has a bad mime type");
  return { name: n, mime: t, bytes: blob.slice(headerStart + headerLen) };
}

/** Repair droplets appended after the K systematic ones: 50% extra, at least 4. Costs nothing on a clean pass. */
export function defaultRepair(k: number): number {
  return Math.max(4, Math.ceil(k / 2));
}

const idFromString = (s: string): number => parseInt(crc32Hex(new TextEncoder().encode(s)), 16) >>> 0;

/**
 * Full send-side encode: file -> packed blob -> K systematic droplets plus
 * `repair` extra XOR droplets -> one QR text per animated frame. Receivers
 * finish after any K+~2 distinct droplets, so a missed spell is covered by
 * the next one instead of a whole extra loop.
 * `msgId` defaults to a fresh random id per file.
 */
export function encodeHauntFile(file: HauntFile, maxPayloadBytes: number, msgId?: string, repair = 0): string[] {
  if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes < MIN_PAYLOAD_BYTES) {
    throw new HauntError(`maxPayloadBytes must be an integer >= ${MIN_PAYLOAD_BYTES}`);
  }
  if (!Number.isInteger(repair) || repair < 0) throw new HauntError("repair must be a non-negative integer");
  const blob = packHauntFile(file);
  const id = idFromString(msgId ?? newMsgId());
  const chunks = chunkBlob(blob, maxPayloadBytes);
  if (chunks.length + repair > 0xffff) throw new HauntError("too many spells for one transfer");
  const out: string[] = [];
  for (let n = 0; n < chunks.length + repair; n++) {
    out.push(encodeDroplet({ id, k: chunks.length, n, len: blob.length, chunk: makeDroplet(chunks, id, n) }));
  }
  return out;
}

/** How many QR frames `encodeHauntFile` will produce, without encoding. */
export function countHauntFrames(file: HauntFile, maxPayloadBytes: number, repair = 0): number {
  return Math.max(1, Math.ceil(packHauntFile(file).length / maxPayloadBytes)) + repair;
}

interface Transfer {
  dec: FountainDecoder;
  len: number;
}

const MAX_IN_FLIGHT = 4;

/**
 * Receive-side accumulator. Feed it one scanned QR text at a time (in any
 * order, duplicates fine); it returns the complete `HauntFile` once enough
 * droplets of one transfer have been seen, else `null` while still partial.
 *
 * Camera misreads (bad checksum), the calibration spell and foreign QR codes
 * are swallowed as `null`. A droplet that passes its CRC but contradicts an
 * earlier one for the same transfer id throws `HauntError`, as does a corrupt
 * envelope after a complete reassembly.
 */
export class HauntReceiver {
  private readonly transfers = new Map<number, Transfer>();

  addPayload(text: string): HauntFile | null {
    const d = decodeDroplet(text);
    if (!d) return null;
    let t = this.transfers.get(d.id);
    if (!t) {
      if (this.transfers.size >= MAX_IN_FLIGHT) this.transfers.delete(this.transfers.keys().next().value as number);
      t = { dec: new FountainDecoder(d.k, d.chunk.length, d.id), len: d.len };
      this.transfers.set(d.id, t);
    }
    if (t.dec.k !== d.k || t.dec.chunkBytes !== d.chunk.length || t.len !== d.len || d.len > d.k * d.chunk.length) {
      throw new HauntError("conflicting haunt frames for the same transfer");
    }
    if (!t.dec.add(d.n, d.chunk)) return null;
    this.transfers.delete(d.id);
    return unpackHauntFile(t.dec.solve().subarray(0, t.len));
  }

  /** Best-effort progress of the most complete in-flight transfer, or null when idle. */
  progress(): { msgId: string; received: number; total: number } | null {
    let best: { msgId: string; received: number; total: number } | null = null;
    for (const [id, t] of this.transfers) {
      const cand = { msgId: String(id), received: t.dec.rank, total: t.dec.k };
      if (!best || cand.received / cand.total > best.received / best.total) best = cand;
    }
    return best;
  }

  reset(): void {
    this.transfers.clear();
  }
}
