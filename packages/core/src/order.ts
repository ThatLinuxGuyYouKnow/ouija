import type { Hex } from "./crypto.js";
import type { Entry, Store } from "./entry.js";

/** (hlc, id) tie-break used when multiple entries are simultaneously ready. */
function byHlcThenId(a: Entry, b: Entry): number {
  if (a.hlc.wall !== b.hlc.wall) return a.hlc.wall - b.hlc.wall;
  if (a.hlc.counter !== b.hlc.counter) return a.hlc.counter - b.hlc.counter;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Edges this entry depends on that are actually present in the store (dangling refs are ignored here; that is verifyStore's job). */
function parentsOf(store: Store, e: Entry): Hex[] {
  const parents: Hex[] = [];
  if (e.prev !== null && store.entries.has(e.prev)) parents.push(e.prev);
  for (const dep of Object.values(e.deps)) if (store.entries.has(dep)) parents.push(dep);
  return parents;
}

/**
 * A deterministic total order over every entry in the store, consistent with
 * the causal partial order given by `prev` (same-author predecessor) and
 * `deps` (other authors' heads referenced at write time): an entry never
 * appears before anything it points to.
 *
 * Among entries with no remaining unplaced causal parent, ties break by
 * (hlc.wall, hlc.counter, id), so the result depends only on store content,
 * never on map iteration order, local wall-clock time, or which replica
 * computed it.
 *
 * Malformed references (e.g. a `prev` or `deps` entry missing from the
 * store) are treated as having no such parent for ordering purposes;
 * reporting that as evidence is verifyStore's job, not order's.
 */
export function order(store: Store): Entry[] {
  const remaining = new Map<Hex, number>(); // id -> count of causal parents not yet placed
  const children = new Map<Hex, Hex[]>(); // id -> ids that depend on it
  for (const [id, e] of store.entries) {
    const parents = parentsOf(store, e);
    remaining.set(id, parents.length);
    for (const p of parents) {
      const list = children.get(p);
      if (list) list.push(id);
      else children.set(p, [id]);
    }
  }

  const ready: Entry[] = [];
  for (const [id, count] of remaining) if (count === 0) ready.push(store.entries.get(id)!);
  ready.sort(byHlcThenId);

  const out: Entry[] = [];
  while (ready.length > 0) {
    const next = ready.shift()!;
    out.push(next);
    for (const childId of children.get(next.id) ?? []) {
      const left = remaining.get(childId)! - 1;
      remaining.set(childId, left);
      if (left === 0) {
        const child = store.entries.get(childId)!;
        const insertAt = lowerBound(ready, child);
        ready.splice(insertAt, 0, child);
      }
    }
  }

  // A cycle (only possible from forged prev/deps; verifyStore would flag the
  // entries involved) would otherwise leave some entries permanently stuck
  // at remaining > 0. order() still must return every entry exactly once, so
  // anything never placed is appended last, in the same deterministic order.
  if (out.length < store.entries.size) {
    const placed = new Set(out.map((e) => e.id));
    const stuck = [...store.entries.values()].filter((e) => !placed.has(e.id)).sort(byHlcThenId);
    out.push(...stuck);
  }
  return out;
}

/** Index of the first element not ordered before `e`, for inserting into a sorted array. */
function lowerBound(sorted: Entry[], e: Entry): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (byHlcThenId(sorted[mid]!, e) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
