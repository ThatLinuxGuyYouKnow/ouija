import { authors, chainOf, type Entry, type Hex, type Store } from "@ouija/core";

/**
 * What one peer already has, per author: the max `seq` it has seen for that
 * author, plus the ids of every entry it holds at that seq (usually one, but
 * more than one when the peer has already observed a fork at its own
 * frontier). An author missing from `Summary` entirely means "I have
 * nothing of theirs".
 *
 * This is deliberately *not* just a single head id: a single id cannot
 * distinguish "I have exactly this frontier" from "I have this frontier and
 * also a sibling fork of it", and a peer missing a genuine fork sibling
 * would never discover equivocation evidence it hadn't already produced
 * itself. Carrying every id at the frontier seq costs nothing in the common
 * (fork-free) case and avoids that gap in the forked one.
 */
export type Summary = Record<Hex, { seq: number; ids: Hex[] }>;

/** Entries at the maximum seq this author reaches in `store`. Usually one; more under a fork. */
function frontier(store: Store, author: Hex): Entry[] {
  const chain = chainOf(store, author);
  if (chain.length === 0) return [];
  const maxSeq = chain[chain.length - 1]!.seq;
  return chain.filter((e) => e.seq === maxSeq);
}

/**
 * Builds a summary of everything in `store`: for each author present, the
 * seq reached and the (sorted, deduplicated) ids of every entry at that seq.
 * Pure function of `store`'s content; does not look at validity, so a
 * summary can be built and sent even from a store nobody has verified yet
 * (verification is the receiving side's job, same as elsewhere in Ouija).
 */
export function summarize(store: Store): Summary {
  const out: Summary = {};
  for (const author of authors(store)) {
    const front = frontier(store, author);
    if (front.length === 0) continue;
    out[author] = { seq: front[0]!.seq, ids: front.map((e) => e.id).sort() };
  }
  return out;
}

/**
 * Entries in `store` that `theirSummary` does not already account for:
 * anything from an author absent from the summary, anything past the
 * summary's seq for that author, or anything *at* the summary's seq whose
 * id isn't already in the summary's frontier set (a fork sibling they
 * don't have yet). This is exactly the minimal set a peer needs to reach
 * at least the sender's view (R1.2).
 *
 * Entries strictly *before* an author's summarized seq are never included:
 * if the peer's frontier for that author is at seq N, every entry at
 * seq < N is implied already reachable by walking that frontier's `prev`
 * chain backward, whether or not the peer's local store still happens to
 * hold them under this id (that is a liveness/storage question, not this
 * function's job, and assuming otherwise would make delta's size depend on
 * things summary intentionally does not carry).
 */
export function delta(store: Store, theirSummary: Summary): Entry[] {
  const out: Entry[] = [];
  for (const author of authors(store)) {
    const mine = frontier(store, author);
    if (mine.length === 0) continue;
    const theirs = theirSummary[author];
    for (const e of chainOf(store, author)) {
      if (!theirs) {
        out.push(e);
      } else if (e.seq > theirs.seq) {
        out.push(e);
      } else if (e.seq === theirs.seq && !theirs.ids.includes(e.id)) {
        out.push(e);
      }
    }
  }
  return out;
}
