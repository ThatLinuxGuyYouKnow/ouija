import { deflateSync, inflateSync } from "fflate";
import { decode, encode, type Value } from "@ouija/core";
import { crc32Hex } from "./crc32.js";
import { toBase64Url, fromBase64Url } from "./base64url.js";
import { assertMessage, PROTOCOL_VERSION, type Message } from "./message.js";

/** Literal prefix every token starts with. Carries the protocol version so a future, incompatible token format is rejected up front, before any decompression is attempted. */
const TOKEN_PREFIX = `OUIJA${PROTOCOL_VERSION}`;

/** Thrown by `decodeToken` for any malformed, truncated or corrupted input. Always this type; never an unhandled error from inflate or JSON-like parsing escapes. */
export class TokenError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TokenError";
  }
}

/**
 * `OUIJA<version>.<base64url(deflate(canonical(msg)))>.<crc32 of the base64url text, hex>`
 *
 * The checksum covers the base64url text (not the raw compressed bytes), so
 * a single mistyped or mis-scanned character in the payload is caught by
 * comparing checksums alone, without needing to attempt inflate first.
 */
export function encodeToken(msg: Message): string {
  const bytes = encode(msg as unknown as Value);
  const compressed = deflateSync(bytes);
  const payload = toBase64Url(compressed);
  return `${TOKEN_PREFIX}.${payload}.${crc32Hex(new TextEncoder().encode(payload))}`;
}

/**
 * Inverse of `encodeToken`. Never throws anything but `TokenError`: every
 * failure mode (wrong prefix, bad checksum, truncated base64url, corrupt
 * deflate stream, a value that decodes but isn't a valid `Message`) is
 * caught and reported through one typed error (R2.2).
 */
export function decodeToken(text: string): Message {
  const parts = text.split(".");
  if (parts.length !== 3) throw new TokenError(`malformed token: expected 3 dot-separated parts, got ${parts.length}`);
  const [prefix, payload, checksum] = parts as [string, string, string];
  if (prefix !== TOKEN_PREFIX) throw new TokenError(`unrecognized token prefix: ${JSON.stringify(prefix)}`);
  let expectedChecksum: string;
  try {
    expectedChecksum = crc32Hex(new TextEncoder().encode(payload));
  } catch (cause) {
    throw new TokenError("could not checksum payload", { cause });
  }
  if (checksum !== expectedChecksum) throw new TokenError("checksum mismatch: token is corrupted or truncated");
  let compressed: Uint8Array;
  try {
    compressed = fromBase64Url(payload);
  } catch (cause) {
    throw new TokenError("invalid base64url payload", { cause });
  }
  let bytes: Uint8Array;
  try {
    bytes = inflateSync(compressed);
  } catch (cause) {
    throw new TokenError("payload did not inflate to a valid deflate stream", { cause });
  }
  let value: Value;
  try {
    value = decode(bytes);
  } catch (cause) {
    throw new TokenError("inflated payload is not valid canonical encoding", { cause });
  }
  try {
    return assertMessage(value);
  } catch (cause) {
    throw new TokenError("decoded value is not a valid message", { cause });
  }
}
