/**
 * Framing is the only thing transports see (see design.md): a `Frame` is a
 * numbered chunk of an opaque byte blob, small enough for a QR code or a
 * single LAN packet. `@ouija/transports` depends on this shape without
 * depending on how framing works.
 */
export interface Frame {
  /** Identifies which blob this frame belongs to; frames from different msgIds never mix. */
  msgId: string;
  /** 0-based position of this frame among `total`. */
  index: number;
  /** Total number of frames the blob was split into. */
  total: number;
  payload: Uint8Array;
}

/**
 * Splits `blob` into frames of at most `maxPayload` bytes each, all sharing one `msgId`.
 * The empty blob still produces exactly one frame (total=1, empty payload), so a reassembler
 * never needs to special-case "zero frames" as "complete".
 */
export function frame(blob: Uint8Array, maxPayload: number, msgId: string): Frame[] {
  if (maxPayload < 1) throw new RangeError("maxPayload must be at least 1");
  const total = Math.max(1, Math.ceil(blob.length / maxPayload));
  const frames: Frame[] = [];
  for (let index = 0; index < total; index++) {
    const start = index * maxPayload;
    frames.push({ msgId, index, total, payload: blob.slice(start, start + maxPayload) });
  }
  return frames;
}

/**
 * Accepts frames for possibly many in-flight messages, in any order, tolerating duplicates
 * (by index, last write wins — duplicates of the same index are expected to carry the same
 * payload anyway) and never mixing frames from different `msgId`s. `add` returns the
 * reassembled blob once a given `msgId` is complete, and `null` while it's still partial.
 * Completed/invalid message ids are evicted from memory as soon as they resolve, so a
 * long-lived Reassembler fed from a noisy channel doesn't grow unbounded on stale ids.
 */
export class Reassembler {
  private readonly pending = new Map<string, Map<number, Uint8Array>>();

  add(f: Frame): Uint8Array | null {
    if (!Number.isInteger(f.total) || f.total < 1) throw new RangeError("Frame.total must be a positive integer");
    if (!Number.isInteger(f.index) || f.index < 0 || f.index >= f.total) {
      throw new RangeError("Frame.index must be in [0, total)");
    }
    let parts = this.pending.get(f.msgId);
    if (!parts) {
      parts = new Map();
      this.pending.set(f.msgId, parts);
    }
    parts.set(f.index, f.payload);
    if (parts.size < f.total) return null;
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < f.total; i++) {
      const chunk = parts.get(i);
      if (!chunk) return null; // shouldn't happen given the size check above, but stay defensive
      chunks.push(chunk);
    }
    this.pending.delete(f.msgId);
    const length = chunks.reduce((n, c) => n + c.length, 0);
    const out = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}
