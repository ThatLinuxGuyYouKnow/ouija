/**
 * Ledger entry kinds and their bodies. Bodies use the core's canonical
 * encoding (sorted keys, integers only), kept tiny because every byte costs
 * about 80 ms of sound.
 *
 *   claim       {a: amount (uint), n: note, t?: counterparty key (32 bytes)}
 *   ack         {c: claim id (32 bytes)}
 *   dispute     {c: claim id (32 bytes), r: reason}
 *   checkpoint  core's own kind: no body, one dep naming the attested head
 */
import {
  append,
  decode,
  encode,
  hexToBytes,
  bytesToHex,
  CHECKPOINT_KIND,
  headOf,
  type Entry,
  type Hex,
  type Hlc,
  type Identity,
  type Store,
  type Value,
} from "@ouija/core";

export const CLAIM = "claim";
export const ACK = "ack";
export const DISPUTE = "dispute";
export { CHECKPOINT_KIND };

export const MAX_NOTE = 80;
export const MAX_REASON = 80;

export interface ClaimBody {
  amount: number;
  note: string;
  /** Intended counterparty. When set, only that key's ack/dispute counts. */
  to: Hex | null;
}

const isId = (v: unknown): v is Uint8Array => v instanceof Uint8Array && v.length === 32;
const isAmount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function claimBody(b: ClaimBody): Uint8Array {
  if (!isAmount(b.amount)) throw new RangeError("amount must be a non-negative whole number");
  if (b.note.length > MAX_NOTE) throw new RangeError(`note is longer than ${MAX_NOTE} characters`);
  const v: { [k: string]: Value } = { a: b.amount, n: b.note };
  if (b.to !== null) v.t = hexToBytes(b.to);
  return encode(v);
}

function parse(body: Uint8Array): { [k: string]: Value } | null {
  try {
    const v = decode(body);
    return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array) ? v : null;
  } catch {
    return null;
  }
}

/** Null when the body is not a well-formed claim. Never throws. */
export function readClaim(body: Uint8Array): ClaimBody | null {
  const v = parse(body);
  if (!v || !isAmount(v.a) || typeof v.n !== "string" || v.n.length > MAX_NOTE) return null;
  if (v.t !== undefined && !isId(v.t)) return null;
  return { amount: v.a, note: v.n, to: v.t === undefined ? null : bytesToHex(v.t as Uint8Array) };
}

export function ackBody(claimId: Hex): Uint8Array {
  return encode({ c: hexToBytes(claimId) });
}

export function disputeBody(claimId: Hex, reason: string): Uint8Array {
  if (reason.length > MAX_REASON) throw new RangeError(`reason is longer than ${MAX_REASON} characters`);
  return encode({ c: hexToBytes(claimId), r: reason });
}

/** The claim id an ack or dispute points at, plus the reason for a dispute. Null when malformed. */
export function readResponse(kind: string, body: Uint8Array): { claim: Hex; reason: string } | null {
  const v = parse(body);
  if (!v || !isId(v.c)) return null;
  if (kind === ACK) return Object.keys(v).length === 1 ? { claim: bytesToHex(v.c), reason: "" } : null;
  if (kind === DISPUTE) return typeof v.r === "string" && v.r.length <= MAX_REASON ? { claim: bytesToHex(v.c), reason: v.r } : null;
  return null;
}

/**
 * The next hybrid logical clock value for `identity`. Informational only: it
 * orders this author's own entries and nothing proves it matches real time.
 */
export function nextHlc(store: Store, identity: Identity, wallNow: number): Hlc {
  const wall0 = Math.max(0, Math.floor(wallNow));
  const last = headOf(store, identity.id);
  if (!last || wall0 > last.hlc.wall) return { wall: wall0, counter: 0 };
  return { wall: last.hlc.wall, counter: last.hlc.counter + 1 };
}

export interface Appended {
  store: Store;
  entry: Entry;
}

export function addClaim(store: Store, me: Identity, body: ClaimBody, wallNow: number): Appended {
  return append(store, me, { kind: CLAIM, body: claimBody(body), hlc: nextHlc(store, me, wallNow) });
}

function requireClaim(store: Store, claimId: Hex): Entry {
  const c = store.entries.get(claimId);
  if (!c || c.kind !== CLAIM || !readClaim(c.body)) throw new Error("no such claim");
  return c;
}

/** Acknowledge someone else's claim. Throws for an unknown claim or your own. */
export function addAck(store: Store, me: Identity, claimId: Hex, wallNow: number): Appended {
  const c = requireClaim(store, claimId);
  if (c.author === me.id) throw new Error("you cannot acknowledge your own claim");
  return append(store, me, { kind: ACK, body: ackBody(claimId), hlc: nextHlc(store, me, wallNow) });
}

/** Dispute someone else's claim. The claim stays; a dispute entry is added next to it. */
export function addDispute(store: Store, me: Identity, claimId: Hex, reason: string, wallNow: number): Appended {
  const c = requireClaim(store, claimId);
  if (c.author === me.id) throw new Error("you cannot dispute your own claim");
  return append(store, me, { kind: DISPUTE, body: disputeBody(claimId, reason), hlc: nextHlc(store, me, wallNow) });
}
