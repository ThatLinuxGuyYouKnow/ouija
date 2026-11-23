import { merge, storeOf, type Evidence, type Store, type VerifyCache } from "@ouija/core";
import { delta, summarize } from "./summary.js";

/**
 * One full two-peer sync, computed locally over two stores (see design.md's
 * flow: A->B summary; B->A delta+summary; A->B delta — here both summaries
 * and both deltas are available up front, so the three one-way messages
 * collapse into one function call; a transport replays the same three
 * steps as actual messages).
 *
 * Each side ends up with `merge(a, b)`: the union of everything both sides
 * held, with whatever either side's own `merge` would have rejected
 * reported separately rather than silently dropped (R4.3). A second call
 * with the same two stores is a no-op: both deltas come back empty and the
 * returned stores equal the inputs (R4.2, P4).
 *
 * `cache`, if given, is forwarded to the two underlying `merge` calls so a
 * caller re-syncing the same entries repeatedly (e.g. in a test loop) can
 * skip redundant signature checks; omitting it keeps `sync` itself
 * state-free, matching `merge`'s own contract.
 */
export interface SyncResult {
  /** `a`'s store after applying what it was missing from `b`. */
  a: Store;
  /** `b`'s store after applying what it was missing from `a`. */
  b: Store;
  /** Entries `a` sent that `b` rejected, plus entries `b` sent that `a` rejected. */
  rejected: Evidence[];
}

export function sync(a: Store, b: Store, cache?: VerifyCache): SyncResult {
  const summaryA = summarize(a);
  const summaryB = summarize(b);

  // What each side sends the other: exactly what the other's summary says it's missing.
  const aToB = delta(a, summaryB);
  const bToA = delta(b, summaryA);

  const forB = merge(b, storeOf(aToB), cache);
  const forA = merge(a, storeOf(bToA), cache);

  return { a: forA.store, b: forB.store, rejected: [...forA.rejected, ...forB.rejected] };
}
