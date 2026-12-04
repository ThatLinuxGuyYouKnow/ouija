/**
 * The ledger on one device: identity, local name, the log, derived views, and
 * save/load. Holds the only mutable state; the clock and the randomness are
 * injected. Nothing is ever deleted: every action appends an entry.
 */
import { boundedMemo, bytesToHex, emptyStore, hexToBytes, createIdentity, type Hex, type Identity, type Store, type VerifyCache } from "@ouija/core";
import { fromBase64Url, toBase64Url } from "@ouija/sync";
import { balance, deriveClaims, type Balance, type ClaimView } from "./derive.js";
import { addAck, addClaim, addDispute } from "./kinds.js";
import { accept, classify, findings, type Finding, type SyncReport } from "./report.js";
import type { Party } from "./sync.js";
import { decodeEntries, encodeEntries } from "./wire.js";

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const STORAGE_KEY = "ouija-ledger-v1";
const MAX_REPORTS = 20;

export class Ledger implements Party {
  readonly identity: Identity;
  store: Store = emptyStore();
  /** Names peers told us about. Not authenticated: the key is the identity. */
  peers: Record<Hex, string> = {};
  /** Newest first. Kept so evidence survives after the offending entries were refused. */
  reports: SyncReport[] = [];
  readonly cache: VerifyCache = boundedMemo<boolean>(4096);
  private readonly listeners = new Set<() => void>();

  constructor(private readonly seed: Uint8Array, public name: string, readonly now: () => number) {
    this.identity = createIdentity(seed);
  }

  /** A new identity. `randomBytes` is injected (browser: crypto.getRandomValues). */
  static create(randomBytes: (n: number) => Uint8Array, name: string, now: () => number): Ledger {
    const clean = name.trim();
    if (!clean) throw new RangeError("a name is required");
    return new Ledger(randomBytes(32), clean.slice(0, 24), now);
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private changed(): void {
    for (const cb of this.listeners) cb();
  }

  claims(): ClaimView[] {
    return deriveClaims(this.store);
  }

  balance(): Balance {
    return balance(this.claims(), this.identity.id);
  }

  label(key: Hex): string {
    if (key === this.identity.id) return `${this.name} (you)`;
    return this.peers[key] ? `${this.peers[key]} (${key.slice(0, 6)})` : key.slice(0, 8);
  }

  /** Everything wrong with the log as it stands now. */
  check(): Finding[] {
    return findings(this.store, [], this.cache);
  }

  claim(amount: number, note: string, to: Hex | null = null): void {
    this.store = addClaim(this.store, this.identity, { amount, note: note.trim(), to }, this.now()).store;
    this.changed();
  }

  ack(claimId: Hex): void {
    this.store = addAck(this.store, this.identity, claimId, this.now()).store;
    this.changed();
  }

  dispute(claimId: Hex, reason: string): void {
    this.store = addDispute(this.store, this.identity, claimId, reason.trim(), this.now()).store;
    this.changed();
  }

  /** Takes the result of a sync. */
  adopt(result: { store: Store; report: SyncReport }): void {
    this.store = result.store;
    this.peers[result.report.peer.key] = result.report.peer.name;
    this.reports = [result.report, ...this.reports].slice(0, MAX_REPORTS);
    this.changed();
  }

  save(kv: KeyValue): void {
    kv.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 1,
        seed: bytesToHex(this.seed),
        name: this.name,
        entries: toBase64Url(encodeEntries([...this.store.entries.values()])),
        peers: this.peers,
        reports: this.reports,
      }),
    );
  }

  /**
   * Restores a saved ledger, or null when nothing is saved. Entries go back
   * through `merge`, so one edited on disk is refused and shows up as a
   * "this device" report instead of being used.
   */
  static load(kv: KeyValue, now: () => number): Ledger | null {
    const raw = kv.getItem(STORAGE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw) as { v: number; seed: string; name: string; entries: string; peers: Record<Hex, string>; reports: SyncReport[] };
    if (j.v !== 1) throw new Error("unsupported saved ledger version");
    const l = new Ledger(hexToBytes(j.seed), j.name, now);
    l.peers = j.peers ?? {};
    l.reports = j.reports ?? [];
    const got = accept(l.store, decodeEntries(fromBase64Url(j.entries)), l.cache);
    l.store = got.store;
    if (got.rejected.length > 0) {
      l.reports = [
        {
          peer: { key: l.identity.id, name: "this device" },
          added: 0,
          findings: got.rejected.map(classify),
          checkpoints: [],
          counterSigned: [],
          bytesSent: 0,
          bytesReceived: 0,
          at: now(),
        },
        ...l.reports,
      ].slice(0, MAX_REPORTS);
    }
    return l;
  }
}
