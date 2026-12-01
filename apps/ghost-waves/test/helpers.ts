import { append, createIdentity, merge, storeOf, type Entry, type Hex, type Identity, type Store } from "@ouija/core";
import { FIRE, PLAYING, deriveMatch, exportToken, importToken, appendMatch, appendRun, encodeRunBody, initialState, rleEncode, rngInt, rngSeed, runBodyFor, seedFor, step, type CountedRun, type RunBody, type Runs } from "../src/index.js";

export const alice: Identity = createIdentity(new Uint8Array(32).fill(1));
export const bob: Identity = createIdentity(new Uint8Array(32).fill(2));
export const carol: Identity = createIdentity(new Uint8Array(32).fill(3));
export type Who = "alice" | "bob" | "carol";
const ids: Record<Who, Identity> = { alice, bob, carol };

/** A hand-tracked match. `first` records each player's first submitted run per round, independent of deriveMatch. */
export interface Game {
  readonly store: Store;
  readonly matchId: Hex;
  readonly rounds: number;
  readonly first: ReadonlyMap<string, CountedRun>;
  readonly clock: number;
}

export function newMatch(rounds = 3): Game {
  const m = appendMatch({ entries: new Map() }, alice, rounds, { wall: 1, counter: 0 });
  return { store: m.store, matchId: m.entry.id, rounds, first: new Map(), clock: 1 };
}

/** The seed a player should use for `round`, computed from the harness's own record. */
export function seedFrom(g: Game, round: number): number {
  if (round === 0) return seedFor(g.matchId, 0);
  const a = g.first.get(`alice|${round - 1}`);
  const b = g.first.get(`bob|${round - 1}`);
  if (!a || !b) throw new Error("round not open in harness");
  return seedFor(g.matchId, round, [a, b]);
}

/** A pseudo-random player that holds keys for a while, cut where the wave ends. */
export function botLog(seed: number, pseed: number, ticks = 400): Runs {
  let s = rngSeed(pseed ^ 0x9e3779b9);
  let st = initialState(seed);
  const used: number[] = [];
  let held = 0;
  for (let i = 0; i < ticks && st.phase === PLAYING; i++) {
    let r: number;
    [r, s] = rngInt(s, 12);
    if (r === 0) [held, s] = rngInt(s, 8);
    const m = held | (r % 3 === 1 ? FIRE : 0);
    used.push(m);
    st = step(st, m);
  }
  return rleEncode(used);
}

function submitBody(g: Game, who: Who, body: RunBody): Game {
  const other = who === "alice" ? bob : alice;
  const head = [...g.store.entries.values()].filter((e) => e.author === other.id).sort((a, b) => b.seq - a.seq)[0];
  const clock = g.clock + 1;
  const out = appendRun(g.store, ids[who], body, { wall: clock, counter: 0 }, head ? { [other.id]: head.id } : undefined);
  const first = new Map(g.first);
  const key = `${who}|${body.round}`;
  if (!first.has(key)) first.set(key, { author: ids[who].id, id: out.entry.id });
  return { ...g, store: out.store, first, clock };
}

/** An honest run: play `log` (default: a bot) on the right seed. */
export function play(g: Game, who: Who, round: number, log?: Runs, pseed = 1): Game {
  const seed = seedFrom(g, round);
  return submitBody(g, who, runBodyFor(g.matchId, round, seed, log ?? botLog(seed, pseed + who.length + round)));
}

/** A signed run with whatever body you give it. */
export function forge(g: Game, who: Who, body: RunBody): Game {
  return submitBody(g, who, body);
}

export function fullMatch(rounds = 3): Game {
  let g = newMatch(rounds);
  for (let r = 0; r < rounds; r++) {
    g = play(g, "alice", r, undefined, 10 + r);
    g = play(g, "bob", r, undefined, 20 + r);
  }
  return g;
}

export function withEntry(store: Store, e: Entry): Store {
  return { entries: new Map(store.entries).set(e.id, e) };
}

export { append, encodeRunBody };

// ---- two-device simulation over tokens (slice 6) ----

export interface Device {
  readonly identity: Identity;
  store: Store;
  /** Entries this device has already put in a token. */
  sent: Store;
}

export const device = (identity: Identity): Device => ({ identity, store: { entries: new Map() }, sent: { entries: new Map() } });

export function hostStartsMatch(d: Device, rounds = 3): Hex {
  const m = appendMatch(d.store, d.identity, rounds, { wall: 1, counter: 0 });
  d.store = m.store;
  return m.entry.id;
}

/** Plays the lowest round that is open and not yet played by this device. Returns false if none. */
export function devicePlay(d: Device, matchId: Hex, pseed: number, clock: number): boolean {
  const v = deriveMatch(d.store, matchId);
  const me = d.identity.id === v.host ? 0 : 1;
  for (let r = 0; r < v.rounds; r++) {
    const seed = v.seeds[r];
    if (seed === null || seed === undefined || v.scores[r]![me] !== null) continue;
    const opp = [...d.store.entries.values()].filter((e) => e.author !== d.identity.id).sort((a, b) => b.seq - a.seq)[0];
    const body = runBodyFor(matchId, r, seed, botLog(seed, pseed + r));
    d.store = appendRun(d.store, d.identity, body, { wall: clock, counter: 0 }, opp ? { [opp.author]: opp.id } : undefined).store;
    return true;
  }
  return false;
}

/** `from` sends a token to `to`. Returns the token text. */
export function sendToken(from: Device, to: Device): string {
  const token = exportToken(from.store, from.identity.id, from.sent);
  to.store = importToken(to.store, token).store;
  from.sent = merge(from.sent, storeOf([...from.store.entries.values()].filter((e) => e.author === from.identity.id))).store;
  return token;
}
