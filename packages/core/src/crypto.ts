import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

export type Hex = string;

/**
 * noble-ed25519's sync sign/verify require `etc.sha512Sync` to be set once,
 * process-wide, before first use; there is no per-call alternative in this
 * API. We do not do this as an import-time side effect, because that would
 * silently reconfigure a third-party module whenever anything merely
 * *imports* this package, even without calling it, and would clobber a
 * different sha512Sync another module may have already installed.
 *
 * Instead the hook is installed lazily, on first actual use, and only if
 * nothing else has installed one yet. Once set it is never reassigned, so
 * repeated calls are idempotent and the behavior of ed.sign/ed.verify never
 * changes mid-process based on call order.
 */
function ensureSyncHasher(): void {
  if (ed.etc.sha512Sync === undefined) {
    ed.etc.sha512Sync = (...m: Uint8Array[]) => sha512(ed.etc.concatBytes(...m));
  }
}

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
  ensureSyncHasher();
  const secret = seed.slice();
  const id = bytesToHex(ed.getPublicKey(secret));
  return { id, sign: (m) => bytesToHex(ed.sign(m, secret)) };
}

/**
 * Never throws; malformed input is simply invalid.
 *
 * Holds no cache: the same inputs are reverified from scratch every call, so
 * the answer can never depend on anything this module has seen before.
 * Callers that re-verify the same (sig, author, message) often (e.g. merge
 * re-checking entries on every sync) should memoize at the call site; see
 * `verifyStore`'s `cache` option.
 */
export function verifySignature(sigHex: Hex, message: Uint8Array, authorHex: Hex): boolean {
  if (!HEX_SIG.test(sigHex) || !HEX_ID.test(authorHex)) return false;
  ensureSyncHasher();
  try {
    return ed.verify(hexToBytes(sigHex), message, hexToBytes(authorHex));
  } catch {
    return false;
  }
}

export { hexToBytes, bytesToHex };
