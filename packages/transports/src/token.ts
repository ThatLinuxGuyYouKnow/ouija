/**
 * Token "transport": not a `Transport` (design.md — "text in/out helpers
 * around the sync codec; no async channel needed"). Copy/paste is manual
 * and one-shot, so there is no `send`/`receive`/`close` to implement; R1's
 * "all transports SHALL implement Transport" is satisfied by loopback, QR
 * and LAN, not this module.
 *
 * `encodeToken`/`decodeToken` in `@ouija/sync` already turn one `Message`
 * into one token string. This module's only job is what happens when that
 * one string is longer than a user can comfortably copy/paste in one go:
 * split it into several shorter chunks, and reassemble them in any order.
 */
import {
  frame,
  Reassembler,
  FrameError,
  encodeToken,
  decodeToken,
  toBase64Url,
  fromBase64Url,
  type Message,
} from "@ouija/sync";

/** Literal prefix every chunk starts with, distinct from `OUIJA...` tokens so a bare (unchunked) token is never mistaken for one chunk of a split one, and vice versa. */
const CHUNK_PREFIX = "OUIJA-CHUNK";

/**
 * Splits `encodeToken(msg)` into one or more paste-able chunks, each at
 * most `maxChars` characters. A token that already fits in one chunk is
 * still returned as a single-element array of a *chunk*, not the bare
 * token string, so callers never need to guess which shape a given string
 * is: anything from `tokenChunks` round-trips only through `fromTokenChunks`.
 *
 * Framing happens over the encoded token's own text bytes (not the
 * pre-compression `Message`), so splitting and reassembly never depend on
 * anything about the message's shape, only on how long its token text is.
 */
export function tokenChunks(msg: Message, maxChars: number): string[] {
  if (maxChars < 1) throw new RangeError("maxChars must be at least 1");
  const token = encodeToken(msg);
  const bytes = new TextEncoder().encode(token);
  // Each chunk's own header/footer (prefix, msgId, index/total, payload) costs
  // some characters too, so split the underlying bytes into pieces comfortably
  // smaller than maxChars rather than exactly maxChars.
  const msgId = crypto.randomUUID();
  const overhead = `${CHUNK_PREFIX}.${msgId}.9999.9999.`.length + 16; // generous fixed estimate, covers index/total up to 4 digits
  const maxPayloadChars = Math.max(1, maxChars - overhead);
  // payload is raw bytes re-encoded as base64url text (4/3 expansion), so cap
  // the byte count per frame accordingly.
  const maxPayloadBytes = Math.max(1, Math.floor((maxPayloadChars * 3) / 4));
  const frames = frame(bytes, maxPayloadBytes, msgId);
  return frames.map((f) => {
    const payload = toBase64Url(f.payload);
    return `${CHUNK_PREFIX}.${f.msgId}.${f.index}.${f.total}.${payload}`;
  });
}

/**
 * Inverse of `tokenChunks`, fed one chunk at a time (e.g. as a user pastes
 * each one in). Returns the reassembled `Message` once every chunk for that
 * batch has been seen, and `null` while still waiting on more — mirroring
 * `Reassembler.add`'s own partial/complete shape, since that's exactly what
 * this wraps. Chunks may arrive in any order or be duplicated; see
 * `Reassembler` for those guarantees. Every failure mode, including a
 * `FrameError` from the underlying `Reassembler` (e.g. a chunk disagreeing
 * on `total` for an in-flight `msgId`), surfaces as `TokenChunkError`, so a
 * caller only ever needs to catch one error type from `add`.
 */
export class TokenChunkAssembler {
  private readonly reassembler = new Reassembler();

  add(chunk: string): Message | null {
    const parts = chunk.split(".");
    if (parts.length !== 5) {
      throw new TokenChunkError(`malformed chunk: expected 5 dot-separated parts, got ${parts.length}`);
    }
    const [prefix, msgId, indexText, totalText, payloadText] = parts as [string, string, string, string, string];
    if (prefix !== CHUNK_PREFIX) throw new TokenChunkError(`unrecognized chunk prefix: ${JSON.stringify(prefix)}`);
    const index = Number(indexText);
    const total = Number(totalText);
    if (!Number.isInteger(index) || !Number.isInteger(total)) {
      throw new TokenChunkError("chunk index/total must be integers");
    }
    let payload: Uint8Array;
    try {
      payload = fromBase64Url(payloadText);
    } catch (cause) {
      throw new TokenChunkError("invalid base64url chunk payload", { cause });
    }
    let bytes: Uint8Array | null;
    try {
      bytes = this.reassembler.add({ msgId, index, total, payload });
    } catch (cause) {
      if (cause instanceof FrameError) throw new TokenChunkError(cause.message, { cause });
      throw cause;
    }
    if (bytes === null) return null;
    const token = new TextDecoder().decode(bytes);
    return decodeToken(token);
  }
}

/** Thrown for any malformed or corrupted chunk; `TokenChunkAssembler.add` never throws anything else. */
export class TokenChunkError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TokenChunkError";
  }
}
