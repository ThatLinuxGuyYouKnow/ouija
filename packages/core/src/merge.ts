import type { Hex } from "./crypto.js";
import { verifyEntry, type Entry, type Evidence, type Store, type VerifyCache } from "./entry.js";
import { evidenceKey } from "./store.js";

export interface MergeResult {
  /** Union of every entry from both inputs that passes verifyEntry. */
  store: Store;
  /** Evidence for each entry that was refused, sorted and deduplicated. */
  rejected: Evidence[];
}

/**
 * Set union keyed by entry id.
 *
 * Only entry-local checks (id, signature, seq/prev shape) can reject an entry.
 * Cross-entry link checks are deliberately left to verifyStore: whether a
 * predecessor is present depends on what else gets merged later, and rejecting
 * on it would make merge order-dependent and break associativity.
 *
 * Invalid entries are rejected before de-duplication, so a forged copy with the
 * same id as a valid entry can never displace it, whichever side it came from.
 * If two valid copies share an id (only the signature bytes can differ), the
 * smaller signature wins so that merge(a, b) equals merge(b, a).
 *
 * Pure: inputs are not modified. The output map is ordered by id.
 *
 * `cache`, if given, is forwarded to verifyEntry so repeated syncs of the
 * same entries can skip redundant signature checks. Merge creates no cache
 * of its own; omit the argument for a plain, state-free merge.
 */
export function merge(a: Store, b: Store, cache?: VerifyCache): MergeResult {
  const accepted = new Map<Hex, Entry>();
  const rejected = new Map<string, Evidence>();
  const reject = (ev: Evidence) => rejected.set(evidenceKey(ev), ev);

  for (const src of [a, b]) {
    for (const [key, e] of src.entries) {
      if (!e || key !== e.id) {
        reject({ type: "bad-id", id: key });
        continue;
      }
      const problems = verifyEntry(e, cache);
      if (problems.length > 0) {
        problems.forEach(reject);
        continue;
      }
      const have = accepted.get(e.id);
      if (!have || e.sig < have.sig) accepted.set(e.id, e);
    }
  }

  const ids = [...accepted.keys()].sort();
  const entries = new Map<Hex, Entry>(ids.map((id) => [id, accepted.get(id)!]));
  const sortedEvidence = [...rejected.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([, v]) => v);
  return { store: { entries }, rejected: sortedEvidence };
}
