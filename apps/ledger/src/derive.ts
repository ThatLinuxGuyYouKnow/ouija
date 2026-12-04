/**
 * Derived state: a pure function of the set of entries. Nothing is stored,
 * nothing is deleted; every status is recomputed from the entries.
 *
 * Rules:
 *  - A response (ack or dispute) counts only if its author is not the claim's
 *    author, and, when the claim names a counterparty `to`, only if it is `to`.
 *  - Each responder has one current answer: their latest entry (highest seq)
 *    about that claim. So someone can ack, then dispute later; both entries stay.
 *  - disputed if any responder's current answer is a dispute; else agreed if
 *    any is an ack; else pending.
 * Call it on a store that went through `merge`, which keeps only entries with
 * valid ids and signatures.
 */
import { order, type Entry, type Hex, type Store } from "@ouija/core";
import { ACK, CLAIM, DISPUTE, readClaim, readResponse } from "./kinds.js";

export type ClaimStatus = "pending" | "agreed" | "disputed";

export interface ClaimView {
  id: Hex;
  author: Hex;
  /** The counterparty the claim names, if any. */
  to: Hex | null;
  /** Who is on the other side: the named `to`, else the lowest key among the ackers, else null. */
  counterparty: Hex | null;
  amount: number;
  note: string;
  status: ClaimStatus;
  ackedBy: Hex[];
  disputedBy: { author: Hex; reason: string }[];
  hlc: { wall: number; counter: number };
}

export function deriveClaims(store: Store): ClaimView[] {
  const claims = new Map<Hex, { entry: Entry; body: NonNullable<ReturnType<typeof readClaim>> }>();
  for (const e of store.entries.values()) {
    if (e.kind !== CLAIM) continue;
    const body = readClaim(e.body);
    if (body) claims.set(e.id, { entry: e, body });
  }
  // claim id -> responder -> latest answer
  const latest = new Map<Hex, Map<Hex, { seq: number; id: Hex; kind: string; reason: string }>>();
  for (const e of store.entries.values()) {
    if (e.kind !== ACK && e.kind !== DISPUTE) continue;
    const r = readResponse(e.kind, e.body);
    const c = r && claims.get(r.claim);
    if (!r || !c || e.author === c.entry.author) continue;
    if (c.body.to !== null && e.author !== c.body.to) continue;
    let byAuthor = latest.get(r.claim);
    if (!byAuthor) latest.set(r.claim, (byAuthor = new Map()));
    const cur = byAuthor.get(e.author);
    // Same author, same claim, same seq cannot happen in an honest chain; if it does (a fork), the lower id wins so the result stays deterministic.
    if (!cur || e.seq > cur.seq || (e.seq === cur.seq && e.id < cur.id)) {
      byAuthor.set(e.author, { seq: e.seq, id: e.id, kind: e.kind, reason: r.reason });
    }
  }
  const position = new Map(order(store).map((e, i) => [e.id, i] as const));
  const out: ClaimView[] = [];
  for (const { entry, body } of claims.values()) {
    const answers = [...(latest.get(entry.id) ?? new Map()).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    const ackedBy = answers.filter(([, a]) => a.kind === ACK).map(([k]) => k);
    const disputedBy = answers.filter(([, a]) => a.kind === DISPUTE).map(([k, a]) => ({ author: k, reason: a.reason }));
    out.push({
      id: entry.id,
      author: entry.author,
      to: body.to,
      counterparty: body.to ?? ackedBy[0] ?? disputedBy[0]?.author ?? null,
      amount: body.amount,
      note: body.note,
      status: disputedBy.length > 0 ? "disputed" : ackedBy.length > 0 ? "agreed" : "pending",
      ackedBy,
      disputedBy,
      hlc: { wall: entry.hlc.wall, counter: entry.hlc.counter },
    });
  }
  return out.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
}

export interface Balance {
  /** Agreed claims I made: what others owe me. */
  owedToMe: number;
  /** Agreed claims others made against me. */
  iOwe: number;
  net: number;
  /** Net per counterparty key (positive: they owe me). */
  byPeer: Record<Hex, number>;
}

/**
 * The balance from `me`'s point of view. Only agreed claims count. A claim
 * counts for `me` when I wrote it, or when I am its counterparty (`to`, or
 * the lowest-key acker when `to` is not set).
 */
export function balance(claims: ClaimView[], me: Hex): Balance {
  let owedToMe = 0;
  let iOwe = 0;
  const byPeer: Record<Hex, number> = {};
  for (const c of claims) {
    if (c.status !== "agreed") continue;
    if (c.author === me && c.counterparty !== null) {
      owedToMe += c.amount;
      byPeer[c.counterparty] = (byPeer[c.counterparty] ?? 0) + c.amount;
    } else if (c.counterparty === me) {
      iOwe += c.amount;
      byPeer[c.author] = (byPeer[c.author] ?? 0) - c.amount;
    }
  }
  return { owedToMe, iOwe, net: owedToMe - iOwe, byPeer };
}
