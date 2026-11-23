import { encode, type Value } from "./encoding.js";
import { HEX_ID, HEX_SIG, hashHex, hexToBytes, verifySignature, type Hex, type Identity } from "./crypto.js";
import type { Memo } from "./memo.js";

/**
 * Optional cache for repeated signature checks, e.g. merge/verifyStore
 * re-verifying entries already seen in a previous sync. Keyed only on
 * (sig, author, message), so a hit is always correct, never a guess.
 * Nothing in this package creates one implicitly; the core holds no cache
 * of its own, so verification never depends on prior calls unless the
 * caller explicitly opts in by passing the same Memo again.
 */
export type VerifyCache = Memo<boolean>;

function cachedVerifySignature(sigHex: Hex, message: Uint8Array, authorHex: Hex, cache?: VerifyCache): boolean {
  if (!cache) return verifySignature(sigHex, message, authorHex);
  const key = `${sigHex}|${authorHex}|${bytesToHex(message)}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const ok = verifySignature(sigHex, message, authorHex);
  cache.set(key, ok);
  return ok;
}

function bytesToHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export interface Hlc {
  wall: number;
  counter: number;
}

export interface Entry {
  /** Author public key (Ed25519, lowercase hex). */
  author: Hex;
  /** 0-based position in the author's own chain. */
  seq: number;
  /** id of the author's previous entry, or null when seq is 0. */
  prev: Hex | null;
  /** Causal parents: other authors' heads seen at write time (author -> entry id). */
  deps: Record<Hex, Hex>;
  /** Application-defined type tag. */
  kind: string;
  /** Application payload; opaque to the core. */
  body: Uint8Array;
  /** Hybrid logical clock. Informational; never trusted for security. */
  hlc: Hlc;
  /** sha256(canonical(entry without id and sig)), hex. */
  id: Hex;
  /** Ed25519 signature over the raw id bytes, hex. */
  sig: Hex;
}

export type Evidence =
  | { type: "equivocation"; author: Hex; seq: number; ids: [Hex, Hex] }
  | { type: "broken-link"; id: Hex }
  | { type: "bad-signature"; id: Hex }
  | { type: "bad-id"; id: Hex }
  | { type: "contradicts-checkpoint"; author: Hex; checkpoint: Hex; head: Hex };

export interface Store {
  readonly entries: ReadonlyMap<Hex, Entry>;
}

export function emptyStore(): Store {
  return { entries: new Map() };
}

export type UnsignedEntry = Omit<Entry, "id" | "sig">;

/** The canonical bytes that are hashed to produce `id`. */
export function signingBytes(e: UnsignedEntry): Uint8Array {
  return encode({
    author: e.author,
    seq: e.seq,
    prev: e.prev,
    deps: e.deps as { [k: string]: Value },
    kind: e.kind,
    body: e.body,
    hlc: { wall: e.hlc.wall, counter: e.hlc.counter },
  });
}

export function computeId(e: UnsignedEntry): Hex {
  return hashHex(signingBytes(e));
}

/** Latest entry by this author in the store. Ties (forks) resolve to the lowest id. */
export function headOf(store: Store, author: Hex): Entry | undefined {
  let best: Entry | undefined;
  for (const e of store.entries.values()) {
    if (e.author !== author) continue;
    if (!best || e.seq > best.seq || (e.seq === best.seq && e.id < best.id)) best = e;
  }
  return best;
}

export interface AppendInput {
  kind: string;
  body: Uint8Array;
  hlc: Hlc;
  /** Heads of other authors to reference. Each must already be in the store. */
  deps?: Record<Hex, Hex>;
}

/** Append a signed entry to the identity's chain. Returns a new store; input is untouched. */
export function append(store: Store, identity: Identity, input: AppendInput): { store: Store; entry: Entry } {
  const head = headOf(store, identity.id);
  const deps: Record<Hex, Hex> = {};
  for (const [author, id] of Object.entries(input.deps ?? {})) {
    const dep = store.entries.get(id);
    if (!dep || dep.author !== author) throw new Error(`unknown dependency ${author}:${id}`);
    if (author === identity.id) throw new Error("deps must reference other authors");
    deps[author] = id;
  }
  const unsigned: UnsignedEntry = {
    author: identity.id,
    seq: head ? head.seq + 1 : 0,
    prev: head ? head.id : null,
    deps,
    kind: input.kind,
    body: input.body.slice(),
    hlc: { wall: input.hlc.wall, counter: input.hlc.counter },
  };
  const id = computeId(unsigned);
  const entry: Entry = { ...unsigned, id, sig: identity.sign(hexToBytes(id)) };
  const entries = new Map(store.entries);
  entries.set(id, entry);
  return { store: { entries }, entry };
}

/** Reserved `kind` for checkpoint entries. Apps must not use this kind for their own data. */
export const CHECKPOINT_KIND = "checkpoint";

/**
 * Appends a checkpoint: `identity` attests, at `hlc`, that it has seen
 * `theirHead` as the current head of whichever author wrote it. A checkpoint
 * is an ordinary signed entry (kind `"checkpoint"`, empty body) whose single
 * `deps` entry carries the attested (author, head) pair, the same mechanism
 * `append`'s `deps` already uses for causal parents. No new wire shape.
 *
 * `theirHead` must already be in the store and must not belong to `identity`
 * (mirrors `append`'s existing deps validation; counter-signing your own
 * head would prove nothing, R5 is specifically about the *other* party).
 */
export function checkpoint(store: Store, identity: Identity, theirHead: Hex, hlc: Hlc): { store: Store; entry: Entry } {
  const head = store.entries.get(theirHead);
  if (!head) throw new Error(`unknown head ${theirHead}`);
  if (head.author === identity.id) throw new Error("checkpoint must reference another author's head");
  return append(store, identity, { kind: CHECKPOINT_KIND, body: new Uint8Array(0), hlc, deps: { [head.author]: theirHead } });
}

const isUint = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function wellFormed(e: Entry): boolean {
  if (!isUint(e.seq) || typeof e.kind !== "string" || !(e.body instanceof Uint8Array)) return false;
  if (!e.hlc || !isUint(e.hlc.wall) || !isUint(e.hlc.counter)) return false;
  if (!HEX_ID.test(e.author) || !HEX_ID.test(e.id) || !HEX_SIG.test(e.sig)) return false;
  if (e.prev !== null && !HEX_ID.test(e.prev)) return false;
  if (!e.deps || typeof e.deps !== "object") return false;
  return Object.entries(e.deps).every(([a, d]) => HEX_ID.test(a) && HEX_ID.test(d));
}

/**
 * Checks everything verifiable from one entry alone: id matches content,
 * signature matches author, and prev/seq are locally consistent.
 * Cross-entry link checks belong to verifyStore. Never throws.
 *
 * `cache`, if given, is consulted and updated for the signature check only.
 * Omit it for a plain, state-free verification.
 */
export function verifyEntry(e: Entry, cache?: VerifyCache): Evidence[] {
  const out: Evidence[] = [];
  const id = typeof e?.id === "string" ? e.id : "";
  let ok: boolean;
  try {
    ok = wellFormed(e);
  } catch {
    ok = false;
  }
  if (!ok) return [{ type: "bad-id", id }];
  if (computeId(e) !== e.id) out.push({ type: "bad-id", id: e.id });
  if (!cachedVerifySignature(e.sig, hexToBytes(e.id), e.author, cache)) out.push({ type: "bad-signature", id: e.id });
  if ((e.seq === 0) !== (e.prev === null)) out.push({ type: "broken-link", id: e.id });
  return out;
}
