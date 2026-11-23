/**
 * CRC32 (the standard IEEE 802.3 polynomial, as used by zlib/gzip). This is
 * a checksum for catching accidental corruption in a copy-pasted or
 * scanned token, not a security primitive: it is not in `.kiro/steering/tech.md`'s
 * "only @noble/*" rule, which is about things that need to resist a
 * motivated attacker. A table-based CRC32 is a standard, widely-published
 * algorithm with no room for a subtly wrong implementation to look correct
 * in tests, which is the actual risk that rule guards against for hashes
 * and signatures.
 */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of bytes) crc = TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, "0");
}
