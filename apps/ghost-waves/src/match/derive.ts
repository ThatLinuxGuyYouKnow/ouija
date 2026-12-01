/**
 * `deriveMatch`: a pure function from a Store to everything the UI needs to
 * know about one match. Nothing is cached or kept between calls, and the result
 * depends only on the set of entries, never on insertion order.
 */
import { CHECKPOINT_KIND, verifyStore, type Entry, type Evidence, type Hex, type Store, type VerifyCache } from "@ouija/core";
import { SimError, replay } from "../sim/sim.js";
import { BodyError, MATCH_KIND, RUN_KIND, parseMatchBody, parseRunBody, seedFor, type CountedRun, type RunBody } from "./entries.js";

export class MatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MatchError";
  }
}

export type RunFlag = "ok" | "retry" | "illegal-run";

export interface RunView {
  readonly id: Hex;
  readonly author: Hex;
  readonly seq: number;
  readonly round: number;
  /** True for the author's first run (lowest seq, then lowest id) for this round, if it is in range. */
  readonly counted: boolean;
  readonly flag: RunFlag;
  /** Why a run is `illegal-run`. */
  readonly reason?: string;
  /** Replayed score for a counted legal run, else 0. */
  readonly score: number;
}

/** One player's counter-signed checkpoint over the other player's head, made after the match finished. */
export interface SealView {
  readonly id: Hex;
  readonly seq: number;
  /** The opponent head the checkpoint attests to. */
  readonly head: Hex;
}

export interface MatchView {
  readonly matchId: Hex;
  readonly rounds: number;
  readonly host: Hex;
  /** The lowest-keyed other author with a run in this match, or null before anyone joined. */
  readonly guest: Hex | null;
  /** Other authors with runs in this match. Ignored. */
  readonly extraPlayers: readonly Hex[];
  /** Every run entry for this match, ordered by (round, author, seq, id). */
  readonly runs: readonly RunView[];
  /** Run entries whose body does not parse. Not tied to any match. */
  readonly malformed: readonly { id: Hex; author: Hex; reason: string }[];
  /** `scores[round][i]` for i = 0 host, 1 guest. null = no counted run yet. */
  readonly scores: readonly (readonly [number | null, number | null])[];
  readonly totals: readonly [number, number];
  /** Seed for each round, or null until that round is open. Index = round. */
  readonly seeds: readonly (number | null)[];
  /** First round that lacks a counted run from either player; equals `rounds` when finished. */
  readonly openRound: number;
  /** Set once every round is finished: the winner's key, or "tie". */
  readonly winner: Hex | "tie" | null;
  /**
   * `seals[i]` for i = 0 host, 1 guest: that player's first checkpoint made after their own final run
   * that covers the opponent's final counted run. Always [null, null] until the match is finished.
   */
  readonly seals: readonly [SealView | null, SealView | null];
  /** True when both players have sealed. */
  readonly sealed: boolean;
  /** Authors with equivocation evidence. */
  readonly cheaters: readonly Hex[];
  /** Everything verifyStore reports for the whole store, sorted. */
  readonly evidence: readonly Evidence[];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function judge(body: RunBody, seed: number | null, rounds: number): string | undefined {
  if (body.round >= rounds) return "round out of range";
  if (seed === null) return "round not open";
  try {
    const r = replay(seed, body.inputs);
    if (r.score !== body.score) return "score does not match replay";
    if (r.stateHash !== body.stateHash) return "state hash does not match replay";
  } catch (e) {
    if (e instanceof SimError) return e.message;
    throw e;
  }
  return undefined;
}

export function deriveMatch(store: Store, matchId: Hex, cache?: VerifyCache): MatchView {
  const evidence = verifyStore(store, cache);
  // Entries that fail their own id or signature check carry no authority.
  const untrusted = new Set<Hex>();
  for (const ev of evidence) if (ev.type === "bad-id" || ev.type === "bad-signature") untrusted.add(ev.id);
  const entries = [...store.entries.values()].filter((e) => !untrusted.has(e.id)).sort((a, b) => cmp(a.id, b.id));

  const matchEntry = entries.find((e) => e.id === matchId && e.kind === MATCH_KIND);
  if (!matchEntry) throw new MatchError("match entry not found");
  let rounds: number;
  try {
    rounds = parseMatchBody(matchEntry.body).rounds;
  } catch (e) {
    if (e instanceof BodyError) throw new MatchError(`bad match entry: ${e.message}`);
    throw e;
  }
  const host = matchEntry.author;

  const malformed: { id: Hex; author: Hex; reason: string }[] = [];
  const parsed: { id: Hex; author: Hex; seq: number; body: RunBody }[] = [];
  for (const e of entries) {
    if (e.kind !== RUN_KIND) continue;
    try {
      const body = parseRunBody(e.body);
      if (body.match === matchId) parsed.push({ id: e.id, author: e.author, seq: e.seq, body });
    } catch (err) {
      if (!(err instanceof BodyError)) throw err;
      malformed.push({ id: e.id, author: e.author, reason: err.message });
    }
  }

  const others = [...new Set(parsed.map((p) => p.author).filter((a) => a !== host))].sort(cmp);
  const guest = others[0] ?? null;
  const players = guest ? [host, guest] : [host];
  const mine = parsed.filter((p) => players.includes(p.author));

  // Counted run per (player, round): lowest seq, then lowest id. `mine` is already ordered by id.
  const counted = new Map<string, (typeof parsed)[number]>();
  for (const p of mine) {
    if (p.body.round >= rounds) continue;
    const key = `${p.author}|${p.body.round}`;
    const cur = counted.get(key);
    if (!cur || p.seq < cur.seq) counted.set(key, p);
  }
  const countedOf = (author: Hex, round: number) => counted.get(`${author}|${round}`);

  const seedOf = (round: number): number | null => {
    if (round === 0) return seedFor(matchId, 0);
    if (!guest) return null;
    const a = countedOf(host, round - 1);
    const b = countedOf(guest, round - 1);
    if (!a || !b) return null;
    const prev: CountedRun[] = [{ author: host, id: a.id }, { author: guest, id: b.id }];
    return seedFor(matchId, round, prev);
  };

  const runs: RunView[] = mine.map((p) => {
    const isCounted = counted.get(`${p.author}|${p.body.round}`)?.id === p.id;
    if (p.body.round >= rounds) return { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: false, flag: "illegal-run", reason: "round out of range", score: 0 };
    if (!isCounted) return { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: false, flag: "retry", score: 0 };
    const reason = judge(p.body, seedOf(p.body.round), rounds);
    return reason
      ? { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: true, flag: "illegal-run", reason, score: 0 }
      : { id: p.id, author: p.author, seq: p.seq, round: p.body.round, counted: true, flag: "ok", score: p.body.score };
  });
  runs.sort((a, b) => a.round - b.round || cmp(a.author, b.author) || a.seq - b.seq || cmp(a.id, b.id));

  const scores: [number | null, number | null][] = [];
  const totals: [number, number] = [0, 0];
  let openRound = rounds;
  for (let r = 0; r < rounds; r++) {
    const row: [number | null, number | null] = [null, null];
    players.forEach((author, i) => {
      const c = countedOf(author, r);
      if (!c) return;
      const view = runs.find((v) => v.id === c.id)!;
      row[i] = view.score;
      totals[i] = (totals[i] ?? 0) + view.score;
    });
    scores.push(row);
    if ((row[0] === null || row[1] === null) && openRound === rounds) openRound = r;
  }

  // Seals: only meaningful once every round has a counted run from both players.
  const seals: [SealView | null, SealView | null] = [null, null];
  if (openRound === rounds && guest) {
    const byId = new Map(entries.map((e) => [e.id, e] as const));
    const chainIncludes = (from: Entry | undefined, target: Entry): boolean => {
      for (let e = from; e && e.author === target.author && e.seq >= target.seq; e = e.prev ? byId.get(e.prev) : undefined) if (e.id === target.id) return true;
      return false;
    };
    players.forEach((author, i) => {
      const opponent = players[1 - i]!;
      const ownFinal = byId.get(countedOf(author, rounds - 1)!.id)!;
      const theirFinal = byId.get(countedOf(opponent, rounds - 1)!.id)!;
      const cps = entries
        .filter((e) => e.author === author && e.kind === CHECKPOINT_KIND && e.seq > ownFinal.seq)
        .sort((a, b) => a.seq - b.seq || cmp(a.id, b.id));
      for (const cp of cps) {
        const deps = Object.entries(cp.deps);
        if (deps.length !== 1 || deps[0]![0] !== opponent) continue;
        if (chainIncludes(byId.get(deps[0]![1]), theirFinal)) {
          seals[i] = { id: cp.id, seq: cp.seq, head: deps[0]![1] };
          break;
        }
      }
    });
  }

  const winner = openRound < rounds ? null : totals[0] === totals[1] ? "tie" : totals[0] > totals[1] ? host : (guest as Hex);
  const cheaters = [...new Set(evidence.flatMap((ev) => (ev.type === "equivocation" ? [ev.author] : [])))].sort(cmp);

  const seeds = Array.from({ length: rounds }, (_, r) => seedOf(r));

  return { matchId, rounds, host, guest, extraPlayers: others.slice(1), runs, malformed, scores, totals, seeds, openRound, winner, seals, sealed: seals[0] !== null && seals[1] !== null, cheaters, evidence };
}
