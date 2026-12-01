/**
 * Entry kinds and seed derivation. Bodies are core's canonical encoding of
 * plain maps, so one body has exactly one byte form. Parsers are strict:
 * unknown keys, wrong types, non-canonical runs and bad hex are all rejected.
 */
import { append, decode, encode, hashHex, hexToBytes, HEX_ID, type Entry, type Hlc, type Hex, type Identity, type Store, type Value } from "@ouija/core";
import { parseRuns, type Runs } from "../sim/inputs.js";
import { replay } from "../sim/sim.js";

export const GAME = "ghost-waves/1";
export const MATCH_KIND = "match";
export const RUN_KIND = "run";
export const MAX_ROUNDS = 16;

export interface MatchBody {
  readonly game: string;
  readonly rounds: number;
}

export interface RunBody {
  /** Id of the `match` entry. */
  readonly match: Hex;
  readonly round: number;
  readonly inputs: Runs;
  /** Claimed. The importer replays `inputs` and compares. */
  readonly score: number;
  /** Claimed sha256 of the final state, hex. */
  readonly stateHash: Hex;
}

export class BodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BodyError";
  }
}

function decodeMap(bytes: Uint8Array, keys: readonly string[]): Record<string, Value> {
  let v: Value;
  try {
    v = decode(bytes);
  } catch (e) {
    throw new BodyError(`not canonical encoding: ${(e as Error).message}`);
  }
  if (v === null || typeof v !== "object" || Array.isArray(v) || v instanceof Uint8Array) throw new BodyError("body must be a map");
  const got = Object.keys(v).sort();
  if (got.length !== keys.length || got.some((k, i) => k !== [...keys].sort()[i])) throw new BodyError(`body keys must be exactly ${keys.join(", ")}`);
  return v;
}

function uint(v: Value | undefined, name: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > max) throw new BodyError(`${name} must be an integer in 0..${max}`);
  return v;
}

function hex64(v: Value | undefined, name: string): Hex {
  if (typeof v !== "string" || !HEX_ID.test(v)) throw new BodyError(`${name} must be 64 lowercase hex chars`);
  return v;
}

export function encodeMatchBody(b: MatchBody): Uint8Array {
  return encode({ game: b.game, rounds: b.rounds });
}

export function parseMatchBody(bytes: Uint8Array): MatchBody {
  const m = decodeMap(bytes, ["game", "rounds"]);
  if (m.game !== GAME) throw new BodyError(`unknown game: ${String(m.game)}`);
  const rounds = uint(m.rounds, "rounds", MAX_ROUNDS);
  if (rounds < 1) throw new BodyError("rounds must be at least 1");
  return { game: GAME, rounds };
}

export function encodeRunBody(b: RunBody): Uint8Array {
  return encode({ match: b.match, round: b.round, inputs: b.inputs as unknown as Value, score: b.score, stateHash: b.stateHash });
}

export function parseRunBody(bytes: Uint8Array): RunBody {
  const m = decodeMap(bytes, ["match", "round", "inputs", "score", "stateHash"]);
  let inputs;
  try {
    inputs = parseRuns(m.inputs);
  } catch (e) {
    throw new BodyError((e as Error).message);
  }
  return {
    match: hex64(m.match, "match"),
    round: uint(m.round, "round", MAX_ROUNDS - 1),
    inputs,
    score: uint(m.score, "score", 2 ** 31),
    stateHash: hex64(m.stateHash, "stateHash"),
  };
}

export interface CountedRun {
  readonly author: Hex;
  readonly id: Hex;
}

/**
 * sha256 of the canonical seed preimage, hex. Round 0 hashes `{match, round}`.
 * Later rounds also hash the ids of both players' counted runs from the round
 * before, ordered by author key, so nobody can know the seed until both have played.
 */
export function seedHash(match: Hex, round: number, prev?: readonly CountedRun[]): Hex {
  if (!HEX_ID.test(match)) throw new RangeError("match must be 64 lowercase hex chars");
  if (!Number.isInteger(round) || round < 0 || round >= MAX_ROUNDS) throw new RangeError("round out of range");
  if (round === 0) {
    if (prev !== undefined) throw new RangeError("round 0 takes no previous runs");
    return hashHex(encode({ match, round }));
  }
  if (!prev || prev.length !== 2 || prev[0]!.author === prev[1]!.author) throw new RangeError("rounds after 0 need one run from each of two players");
  for (const p of prev) if (!HEX_ID.test(p.id) || !HEX_ID.test(p.author)) throw new RangeError("bad run reference");
  const ids = [...prev].sort((a, b) => (a.author < b.author ? -1 : 1)).map((p) => p.id);
  return hashHex(encode({ match, round, prev: ids }));
}

/** The PRNG seed: first four bytes of `seedHash`, big-endian. */
export function seedFor(match: Hex, round: number, prev?: readonly CountedRun[]): number {
  const b = hexToBytes(seedHash(match, round, prev));
  return ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0;
}

export function appendMatch(store: Store, identity: Identity, rounds: number, hlc: Hlc): { store: Store; entry: Entry } {
  return append(store, identity, { kind: MATCH_KIND, body: encodeMatchBody({ game: GAME, rounds }), hlc });
}

/** Plays `inputs` on the round's seed and fills in the claimed score and state hash. */
export function runBodyFor(match: Hex, round: number, seed: number, inputs: Runs): RunBody {
  const r = replay(seed, inputs);
  return { match, round, inputs, score: r.score, stateHash: r.stateHash };
}

/** `deps` should hold the opponent's head, so core's ordering reflects what you had seen. */
export function appendRun(store: Store, identity: Identity, body: RunBody, hlc: Hlc, deps?: Record<Hex, Hex>): { store: Store; entry: Entry } {
  return append(store, identity, { kind: RUN_KIND, body: encodeRunBody(body), hlc, deps });
}
