/** Seance core: per-author signed, hash-linked append-only logs + merge. */

export type Hex = string;

export interface Entry {
  /** Author public key (Ed25519, hex). */
  author: Hex;
  /** 0-based position in the author's own chain. */
  seq: number;
  /** Hash of the author's previous entry, or null for seq 0. */
  prev: Hex | null;
  /** Causal parents: heads of other authors' chains seen at write time. */
  deps: Record<Hex, Hex>;
  /** Application payload (opaque bytes to the core). */
  kind: string;
  body: Uint8Array;
  /** Hybrid logical clock; informational, never trusted for security. */
  hlc: { wall: number; counter: number };
  /** hash(canonical(entry without sig)). */
  id: Hex;
  sig: Hex;
}

export interface Store {
  readonly entries: ReadonlyMap<Hex, Entry>;
}

export type Evidence =
  | { type: "equivocation"; author: Hex; seq: number; ids: [Hex, Hex] }
  | { type: "broken-link"; id: Hex }
  | { type: "bad-signature"; id: Hex }
  | { type: "bad-id"; id: Hex };
