/**
 * View-models for the screens. Pure functions from a Store to plain data, so the
 * screens can be tested without a DOM and the DOM code only has to print them.
 */
import { headOf, type Entry, type Evidence, type Hex, type Store } from "@ouija/core";
import { deriveMatch, type MatchView, type RunFlag } from "../match/derive.js";
import { MATCH_KIND, RUN_KIND, parseMatchBody, parseRunBody } from "../match/entries.js";

export const short = (id: string): string => id.slice(0, 8);

/** Ids of every well-formed match entry in the store, host first-seen order by id. */
export function matchIds(store: Store): Hex[] {
  const out: Hex[] = [];
  for (const e of store.entries.values()) {
    if (e.kind !== MATCH_KIND) continue;
    try {
      parseMatchBody(e.body);
      out.push(e.id);
    } catch {
      /* not ours */
    }
  }
  return out.sort();
}

export type Next =
  | { kind: "play"; round: number }
  | { kind: "wait"; round: number }
  | { kind: "seal" }
  | { kind: "done" }
  | { kind: "spectate" };

/** What `me` should do next in this match. */
export function nextAction(view: MatchView, me: Hex): Next {
  const i = me === view.host ? 0 : me === view.guest ? 1 : null;
  const isGuestCandidate = i === null && view.guest === null;
  if (i === null && !isGuestCandidate) return { kind: "spectate" };
  const slot = i ?? 1;
  if (view.openRound >= view.rounds) {
    if (i === null) return { kind: "spectate" };
    return view.seals[slot] ? { kind: "done" } : { kind: "seal" };
  }
  const r = view.openRound;
  const mine = view.scores[r]![slot];
  return mine === null ? { kind: "play", round: r } : { kind: "wait", round: r };
}

export interface RoundRow {
  readonly round: number;
  readonly mine: number | null;
  readonly theirs: number | null;
  readonly flags: readonly { who: "me" | "them"; flag: RunFlag; reason?: string }[];
}

export interface EntrySummary {
  readonly id: Hex;
  readonly author: Hex;
  readonly seq: number;
  readonly kind: string;
  /** For run entries. */
  readonly round?: number;
  readonly score?: number;
}

export interface EvidenceLine {
  readonly type: Evidence["type"];
  readonly text: string;
}

export interface CheaterModel {
  readonly author: Hex;
  readonly seq: number;
  readonly entries: readonly EntrySummary[];
}

export interface ResultModel {
  readonly matchId: Hex;
  readonly rounds: number;
  readonly rows: readonly RoundRow[];
  readonly totals: { mine: number; theirs: number };
  readonly winner: "me" | "them" | "tie" | null;
  readonly sealed: { mine: boolean; theirs: boolean };
  readonly next: Next;
  readonly evidence: readonly EvidenceLine[];
  readonly cheaters: readonly CheaterModel[];
}

function summarize(e: Entry): EntrySummary {
  const base = { id: e.id, author: e.author, seq: e.seq, kind: e.kind };
  if (e.kind !== RUN_KIND) return base;
  try {
    const b = parseRunBody(e.body);
    return { ...base, round: b.round, score: b.score };
  } catch {
    return base;
  }
}

export function describeEvidence(ev: Evidence): EvidenceLine {
  switch (ev.type) {
    case "equivocation":
      return { type: ev.type, text: `CHEATER: ${short(ev.author)} signed two different entries at seq ${ev.seq} (${short(ev.ids[0])}, ${short(ev.ids[1])}).` };
    case "broken-link":
      return { type: ev.type, text: `Broken link at ${short(ev.id)}: an earlier entry of this author is missing or was changed.` };
    case "bad-signature":
      return { type: ev.type, text: `Bad signature on ${short(ev.id)}. The entry is ignored.` };
    case "bad-id":
      return { type: ev.type, text: `Entry ${short(ev.id)} does not match its own id. It was edited. The entry is ignored.` };
    case "contradicts-checkpoint":
      return { type: ev.type, text: `${short(ev.author)} rewrote history: the log no longer matches checkpoint ${short(ev.checkpoint)}.` };
  }
}

export function resultModel(store: Store, matchId: Hex, me: Hex): ResultModel {
  const view = deriveMatch(store, matchId);
  const slot = me === view.host ? 0 : 1;
  const other = 1 - slot;
  const rows: RoundRow[] = view.scores.map((s, round) => ({
    round,
    mine: s[slot]!,
    theirs: s[other]!,
    flags: view.runs
      .filter((r) => r.round === round && r.flag !== "ok")
      .map((r) => ({ who: r.author === me ? ("me" as const) : ("them" as const), flag: r.flag, ...(r.reason ? { reason: r.reason } : {}) })),
  }));
  const winner = view.winner === null ? null : view.winner === "tie" ? "tie" : view.winner === me ? "me" : "them";
  const cheaters: CheaterModel[] = view.evidence.flatMap((ev) =>
    ev.type === "equivocation"
      ? [{ author: ev.author, seq: ev.seq, entries: ev.ids.map((id) => store.entries.get(id)).filter((e): e is Entry => !!e).map(summarize) }]
      : [],
  );
  return {
    matchId,
    rounds: view.rounds,
    rows,
    totals: { mine: view.totals[slot]!, theirs: view.totals[other]! },
    winner,
    sealed: { mine: view.seals[slot] !== null, theirs: view.seals[other] !== null },
    next: nextAction(view, me),
    evidence: view.evidence.map(describeEvidence),
    cheaters,
  };
}

/** The head of `me`'s opponent in this match, for the `deps` of a new run. */
export function opponentHead(store: Store, view: MatchView, me: Hex): Record<Hex, Hex> | undefined {
  const opp = me === view.host ? view.guest : view.host;
  const head = opp ? headOf(store, opp) : undefined;
  return head && opp ? { [opp]: head.id } : undefined;
}

/**
 * One plain sentence about what an import changed in `matchId`, from `me`'s point of view,
 * so the player does not have to compare score tables to see what arrived.
 */
export function describeArrival(before: Store, after: Store, matchId: Hex, me: Hex): string {
  let b: MatchView | null = null;
  try {
    b = deriveMatch(before, matchId);
  } catch {
    /* match was not in the store before */
  }
  let a: MatchView;
  try {
    a = deriveMatch(after, matchId);
  } catch {
    return "Nothing new for this match.";
  }
  const parts: string[] = [];
  const slot = me === a.host ? 0 : 1;
  const other = 1 - slot;
  if (!b) parts.push("Match joined.");
  for (let r = 0; r < a.scores.length; r++) {
    const now = a.scores[r]![other];
    if (now !== null && now !== undefined && b?.scores[r]?.[other] == null) parts.push(`Opponent's round ${r + 1} run arrived: ${now} points.`);
  }
  if (b && a.seals[other] && !b.seals[other]) parts.push("Opponent sealed the match.");
  if (!parts.length) return "Nothing new for this match. You may already have this token.";
  const n = nextAction(a, me);
  parts.push(
    n.kind === "play" ? `Your move: play round ${n.round + 1}.`
    : n.kind === "wait" ? `Round ${n.round + 1}: waiting for your opponent.`
    : n.kind === "seal" ? "Seal the match."
    : "",
  );
  return parts.filter(Boolean).join(" ");
}
