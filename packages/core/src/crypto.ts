import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { boundedMemo } from "./memo.js";

// noble-ed25519 needs a sync SHA-512 supplied once. Pure, no I/O.
ed.etc.sha512Sync = (...m: Uint8Array[]) => sha512(ed.etc.concatBytes(...m));

export type Hex = string;

export const HEX_ID = /^[0-9a-f]{64}$/;
export const HEX_SIG = /^[0-9a-f]{128}$/;

export function hashHex(data: Uint8Array): Hex {
  return bytesToHex(sha256(data));
}

export interface Identity {
  /** Ed25519 public key, lowercase hex (64 chars). Used as the author id. */
  readonly id: Hex;
  /** Sign a message; returns lowercase hex signature (128 chars). */
  sign(message: Uint8Array): Hex;
}

/** Deterministic identity from a 32-byte seed. Caller supplies the randomness. */
export function createIdentity(seed: Uint8Array): Identity {
  if (seed.length !== 32) throw new RangeError("seed must be 32 bytes");
  const secret = seed.slice();
  const id = bytesToHex(ed.getPublicKey(secret));
  return { id, sign: (m) => bytesToHex(ed.sign(m, secret)) };
}

// Ed25519 verification costs ~4x signing, and merge/verifyStore re-check the same
// entries on every sync. The result depends only on (sig, author, message), so a
// bounded memo is safe. Only short messages (entry ids are 32 bytes) are cached.
const verifyMemo = boundedMemo<boolean>(4096);
const MEMO_MAX_MESSAGE = 64;

/** Never throws; malformed input is simply invalid. */
export function verifySignature(sigHex: Hex, message: Uint8Array, authorHex: Hex): boolean {
  if (!HEX_SIG.test(sigHex) || !HEX_ID.test(authorHex)) return false;
  const key = message.length <= MEMO_MAX_MESSAGE ? `${sigHex}${authorHex}${bytesToHex(message)}` : null;
  if (key !== null) {
    const hit = verifyMemo.get(key);
    if (hit !== undefined) return hit;
  }
  let ok: boolean;
  try {
    ok = ed.verify(hexToBytes(sigHex), message, hexToBytes(authorHex));
  } catch {
    ok = false;
  }
  if (key !== null) verifyMemo.set(key, ok);
  return ok;
}

export { hexToBytes, bytesToHex };
