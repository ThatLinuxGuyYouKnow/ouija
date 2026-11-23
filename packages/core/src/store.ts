import type { Hex } from "./crypto.js";
import { CHECKPOINT_KIND, headOf, verifyEntry, type Entry, type Evidence, type Store, type VerifyCache } from "./entry.js";

/** Build a store from entries, keyed by each entry's id. */
export function storeOf(entries: Iterable<Entry>): Store {
  const m = new Map<Hex, Entry>();
  for (const e of entries) m.set(e.id, e);
  return { entries: m };
}

/** All authors present in the store, sorted. */
export function authors(store: Store): Hex[] {
  return [...new Set([...store.entries.values()].map((e) => e.author))].sort();
}

/** One author's entries ordered by (seq, id). Forked chains list every branch. */
export function chainOf(store: Store, author: Hex): Entry[] {
  return [...store.entries.values()]
    .filter((e) => e.author === author)
    .sort((a, b) => a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Stable identity of a piece of evidence, for dedup and ordering. */
export function evidenceKey(ev: Evidence): string {
  return ev.type === "equivocation"
    ? `equivocation|${ev.author}|${ev.seq}|${ev.ids.join(",")}`
    : ev.type === "contradicts-checkpoint"
      ? `contradicts-checkpoint|${ev.author}|${ev.checkpoint}|${ev.head}`
      : `${ev.type}|${ev.id}`;
}

/** True when `e` claims a predecessor that the store does not hold in the right place. */
function linkBroken(store: Store, e: Entry): boolean {
  if (typeof e.author !== "string" || typeof e.seq !== "number" || typeof e.prev !== "string") return false;
  const p = store.entries.get(e.prev);
  return !p || p.id !== e.prev || p.author !== e.author || p.seq + 1 !== e.seq;
}

/**
 * Entries that are each individually valid but share an (author, seq) with a
 * different id: proof the author signed two different entries at the same
 * position in their chain. One evidence item per colliding pair, with ids in
 * sorted order so it is stable regardless of insertion order or which side
 * of a merge an entry came from.
 */
function equivocations(valid: Entry[]): Evidence[] {
  const bySeq = new Map<string, Entry[]>();
  for (const e of valid) {
    const key = `${e.author}|${e.seq}`;
    const group = bySeq.get(key);
    if (group) group.push(e);
    else bySeq.set(key, [e]);
  }
  const out: Evidence[] = [];
  for (const group of bySeq.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        out.push({ type: "equivocation", author: sorted[i]!.author, seq: sorted[i]!.seq, ids: [sorted[i]!.id, sorted[j]!.id] });
      }
    }
  }
  return out;
}

/**
 * True when walking `prev` from `from` (inclusive) ever reaches `target`,
 * using only the valid entries supplied (a broken or missing link just means
 * the walk stops, same as a chain that does not include the target).
 */
function chainIncludes(byId: Map<Hex, Entry>, from: Hex, target: Hex): boolean {
  let cur: Hex | null | undefined = from;
  while (cur) {
    if (cur === target) return true;
    cur = byId.get(cur)?.prev;
  }
  return false;
}

/**
 * For every valid checkpoint entry (kind "checkpoint", one dep carrying the
 * attested (author, head) pair), checks whether that author's *current*
 * chain, as seen in this store, still passes through the attested head.
 * If the current head for that author is not a descendant of H (walking
 * `prev` back from it never reaches H), something was rewritten after the
 * checkpoint was made: report `contradicts-checkpoint` naming the offending
 * author, the checkpoint that was violated, and the head it attested to (R5.2).
 *
 * Only individually-valid entries are considered, on both sides: a forged
 * checkpoint or a forged chain entry is caught by bad-id/bad-signature, not
 * miscategorized as a checkpoint contradiction.
 */
function contradictsCheckpoint(valid: Entry[]): Evidence[] {
  const byId = new Map(valid.map((e) => [e.id, e] as const));
  const validStore: Store = { entries: byId };
  const out: Evidence[] = [];
  for (const e of valid) {
    if (e.kind !== CHECKPOINT_KIND) continue;
    const entries = Object.entries(e.deps);
    if (entries.length !== 1) continue; // malformed checkpoint shape; not our job to flag that here
    const [author, head] = entries[0]!;
    const currentHead = headOf(validStore, author);
    if (!currentHead) continue; // nothing of that author's is in this store (yet)
    if (!chainIncludes(byId, currentHead.id, head)) {
      out.push({ type: "contradicts-checkpoint", author, checkpoint: e.id, head: currentHead.id });
    }
  }
  return out;
}

/**
 * Verifies every entry on its own (id, signature, local seq/prev rules),
 * every prev link across the store (present, same author, seq - 1), flags
 * any (author, seq) claimed by two different valid entries as equivocation,
 * and flags any author whose current chain no longer passes through a head
 * that someone previously counter-signed in a checkpoint.
 *
 * Limits: a store that lost only its newest entries still verifies. That is
 * caught by comparing against a head someone saw earlier, not by this function.
 *
 * `cache`, if given, lets repeated signature checks across calls (e.g. the
 * same entries re-verified on every sync) skip redundant Ed25519 work. The
 * cache is owned by the caller; verifyStore never creates or keeps one of
 * its own, so results never depend on anything but the store passed in.
 */
export function verifyStore(store: Store, cache?: VerifyCache): Evidence[] {
  const found = new Map<string, Evidence>();
  const add = (ev: Evidence) => found.set(evidenceKey(ev), ev);
  const valid: Entry[] = [];
  for (const [key, e] of store.entries) {
    if (!e || key !== e.id) {
      add({ type: "bad-id", id: key });
      continue;
    }
    const problems = verifyEntry(e, cache);
    for (const ev of problems) add(ev);
    if (linkBroken(store, e)) add({ type: "broken-link", id: e.id });
    // Equivocation only means something between entries that are each
    // individually trustworthy: a forged entry sharing a seq proves nothing
    // about the real author, so it is excluded here rather than added as a
    // false accusation.
    if (problems.length === 0) valid.push(e);
  }
  for (const ev of equivocations(valid)) add(ev);
  for (const ev of contradictsCheckpoint(valid)) add(ev);
  return [...found.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
}
