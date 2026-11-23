/**
 * Base64url (RFC 4648 §5), no padding. Implemented directly over bytes so
 * this works the same in Node and a browser, without depending on Node's
 * `Buffer` (the rest of this package, like `core`, avoids runtime-specific
 * APIs where a portable one is easy).
 */
const CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const CHAR_INDEX = new Map(Array.from(CHARS, (c, i) => [c, i] as const));

export function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += CHARS[b0 >> 2];
    out += CHARS[((b0 & 0b11) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 !== undefined) out += CHARS[((b1 & 0b1111) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 !== undefined) out += CHARS[b2 & 0b111111];
  }
  return out;
}

/** Throws a plain Error on any character outside the base64url alphabet; never silently drops bytes. */
export function fromBase64Url(text: string): Uint8Array {
  const clean = text.replace(/=+$/, "");
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of clean) {
    const value = CHAR_INDEX.get(ch);
    if (value === undefined) throw new Error(`invalid base64url character: ${JSON.stringify(ch)}`);
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}
