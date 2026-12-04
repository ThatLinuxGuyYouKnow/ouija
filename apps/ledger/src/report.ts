/**
 * Verification report for one sync, and the counter-signed checkpoint step.
 *
 * What it can show (and nothing more):
 *  - entries refused because the id or signature does not match their content
 *    (altered or forged; the sender may only have relayed them),
 *  - two different signed entries at the same (author, seq): equivocation,
 *  - chains with a missing predecessor,
 *  - an author whose chain no longer passes through a head someone counter-signed.
 * It cannot show an author rewriting their own log before anyone saw it, and
 * the clocks in it are not real time.
 */
import { CHECKPOINT_KIND, chainOf, checkpoint, merge, storeOf, verifyStore, evidenceKey, type Entry, type Evidence, type Hex, type Identity, type Store, type VerifyCache } from "@ouija/core";
import { nextHlc } from "./kinds.js";

export type FindingKind = "tampered" | "equivocation" | "missing-link" | "rewrote-history";

export interface Finding {
  kind: FindingKind;
  evidence: Evidence;
  /** The key the evidence points at, when the evidence itself says (equivocation, rewritten history). */
  culprit: Hex | null;
}

export interface SyncReport {
  peer: { key: Hex; name: string };
  /** Entries this sync added to my store. */
  added: number;
  findings: Finding[];
  /** Checkpoints I wrote in this sync (entry ids). */
  checkpoints: Hex[];
  /** Counter-signed checkpoints by the peer that covered my head (entry ids). */
  counterSigned: Hex[];
  bytesSent: number;
  bytesReceived: number;
  /** HLC wall value of my clock when the report was made. Informational. */
  at: number;
}

export function classify(ev: Evidence): Finding {
  switch (ev.type) {
    case "equivocation":
      return { kind: "equivocation", evidence: ev, culprit: ev.author };
    case "contradicts-checkpoint":
      return { kind: "rewrote-history", evidence: ev, culprit: ev.author };
    case "broken-link":
      return { kind: "missing-link", evidence: ev, culprit: null };
    default:
      return { kind: "tampered", evidence: ev, culprit: null };
  }
}

/** Everything wrong that is visible now: what merges refused, plus what the merged store shows. */
export function findings(store: Store, rejected: Evidence[], cache?: VerifyCache): Finding[] {
  const all = new Map<string, Evidence>();
  for (const ev of [...rejected, ...verifyStore(store, cache)]) all.set(evidenceKey(ev), ev);
  return [...all.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, ev]) => classify(ev));
}

/**
 * `identity` counter-signs the newest real (non-checkpoint) entry of `peer`'s
 * that I hold. Checkpoints are not attested in turn, otherwise every sync
 * would add two more entries forever, and a head with nothing real after it
 * adds nothing to attest. Returns the store unchanged and `entry: null` when
 * the peer has no such entry, or I already attested exactly that one.
 */
export function sealPeer(store: Store, identity: Identity, peer: Hex, wallNow: number): { store: Store; entry: Entry | null } {
  const theirs = chainOf(store, peer).filter((e) => e.kind !== CHECKPOINT_KIND);
  const head = theirs[theirs.length - 1];
  if (!head) return { store, entry: null };
  const done = chainOf(store, identity.id).some((e) => e.kind === CHECKPOINT_KIND && e.deps[peer] === head.id);
  if (done) return { store, entry: null };
  return checkpoint(store, identity, head.id, nextHlc(store, identity, wallNow));
}

/** Merge helper that keeps the evidence of refused entries. */
export function accept(store: Store, entries: Entry[], cache?: VerifyCache): { store: Store; rejected: Evidence[]; added: number } {
  const r = merge(store, storeOf(entries), cache);
  return { store: r.store, rejected: r.rejected, added: r.store.entries.size - store.entries.size };
}

/** One plain-language line per finding. `label` turns a key into a name. */
export function describe(f: Finding, label: (key: Hex) => string): string {
  const ev = f.evidence;
  switch (ev.type) {
    case "equivocation":
      return `${label(ev.author)} signed two different entries at position ${ev.seq}. Both are kept as proof.`;
    case "contradicts-checkpoint":
      return `${label(ev.author)}'s log no longer contains a head that was counter-signed earlier. History was rewritten after that point.`;
    case "broken-link":
      return `Entry ${ev.id.slice(0, 8)} points at a predecessor that is missing.`;
    case "bad-signature":
      return `Entry ${ev.id.slice(0, 8)} was refused: its signature does not match its content. It was altered or forged.`;
    case "bad-id":
      return `Entry ${ev.id.slice(0, 8)} was refused: it does not match its own id, so it was altered or is malformed.`;
  }
}
