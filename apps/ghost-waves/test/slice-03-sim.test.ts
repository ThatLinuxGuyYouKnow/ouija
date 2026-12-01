import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { decode, encode, type Value } from "@ouija/core";
import {
  BOMB_ODDS, CLEARED, COLS, DEAD, FIRE, FORMATION_MAX_X, H, INVADED, LEFT, MAX_TICKS, PLAYER_W, PLAYER_Y, PLAYING, RIGHT, ROWS, SimError, TIMEOUT, W,
  formationPeriod, hashState, initialState, popcount, replay, rleDecode, rleEncode, rngInt, rngSeed, step, type State,
} from "../src/index.js";
import { runs } from "./config.js";

const seeds = fc.integer({ min: 0, max: 2 ** 32 - 1 });
const mask = fc.integer({ min: 0, max: 7 });

function deepFreeze<T>(x: T): T {
  if (x && typeof x === "object") for (const v of Object.values(x)) deepFreeze(v), Object.freeze(x);
  return x;
}

/** Plays masks until the wave ends or they run out; returns the masks actually consumed and every state. */
function play(seed: number, masks: readonly number[]): { used: number[]; states: State[] } {
  let s = initialState(seed);
  const states = [s];
  const used: number[] = [];
  for (const m of masks) {
    if (s.phase !== PLAYING) break;
    s = step(s, m);
    states.push(s);
    used.push(m);
  }
  return { used, states };
}

/** A pseudo-random player built on the slice 1 PRNG, holding keys for a while like a human. */
function bursty(seed: number, ticks: number): number[] {
  let s = rngSeed(seed ^ 0x9e3779b9);
  const out: number[] = [];
  let held = 0;
  for (let i = 0; i < ticks; i++) {
    let r: number;
    [r, s] = rngInt(s, 12);
    if (r === 0) [held, s] = rngInt(s, 8);
    out.push(held | (r % 3 === 1 ? FIRE : 0));
  }
  return out;
}

const withState = (patch: Partial<State>): State => ({ ...initialState(1), ...patch });

function allInts(x: unknown): boolean {
  if (typeof x === "number") return Number.isInteger(x) && x >= 0 && x < 2 ** 32;
  if (Array.isArray(x)) return x.every(allInts);
  if (x && typeof x === "object") return Object.values(x).every(allInts);
  return false;
}

describe("slice 3: simulation", () => {
  it("initial state: full formation, centred ship, 3 lives", () => {
    const s = initialState(5);
    expect(popcount(s.alive)).toBe(COLS * ROWS);
    expect(s).toMatchObject({ tick: 0, phase: PLAYING, px: 76, lives: 3, score: 0, shot: [], bombs: [] });
    expect(allInts(s)).toBe(true);
  });

  it("popcount matches a naive bit count", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 32 - 1 }), (n) => {
        expect(popcount(n)).toBe(n.toString(2).split("").filter((c) => c === "1").length);
      }),
      { numRuns: runs(200) },
    );
  });

  it("left and right move 2 units, clamp at the walls, and cancel when both are held", () => {
    let s = initialState(1);
    expect(step(s, LEFT).px).toBe(74);
    expect(step(s, RIGHT).px).toBe(78);
    expect(step(s, LEFT | RIGHT).px).toBe(76);
    s = withState({ px: 1 });
    expect(step(s, LEFT).px).toBe(0);
    s = withState({ px: W - PLAYER_W - 1 });
    expect(step(s, RIGHT).px).toBe(W - PLAYER_W);
  });

  it("fire spawns one shot at the ship's centre, which rises 4 per tick and expires at the top", () => {
    let s = step(initialState(1), FIRE);
    expect(s.shot).toEqual([80, PLAYER_Y - 2]);
    s = step(s, FIRE); // still one shot: held fire does not add another
    expect(s.shot).toEqual([80, PLAYER_Y - 2 - 4]);
    let guard = 0;
    while (s.shot.length) {
      s = step(s, 0);
      if (++guard > 100) throw new Error("shot never expired");
    }
    expect(s.score).toBe(0);
  });

  it("formation moves every formationPeriod ticks, bounces off the right wall and drops", () => {
    expect(formationPeriod(0xffffffff)).toBe(10);
    expect(formationPeriod(1)).toBe(2);
    let s = initialState(1);
    for (let i = 0; i < 9; i++) s = step(s, 0);
    expect(s.fx).toBe(20);
    s = step(s, 0);
    expect(s.fx).toBe(22);
    s = withState({ fx: FORMATION_MAX_X, tick: 9 });
    s = step(s, 0);
    expect(s).toMatchObject({ fx: FORMATION_MAX_X, fy: 14, dir: 1 });
    s = withState({ fx: 0, dir: 1, tick: 9 });
    expect(step(s, 0)).toMatchObject({ fx: 0, fy: 14, dir: 0 });
  });

  it("a shot kills the invader it lands on and scores 10", () => {
    // invader row 3, col 0 occupies x 20..27, y 46..51 at the start.
    const s = step(withState({ shot: [24, 54] }), 0);
    expect(s.score).toBe(10);
    expect(s.shot).toEqual([]);
    expect(popcount(s.alive)).toBe(31);
    expect((s.alive >>> 24) & 1).toBe(0);
  });

  it("a shot through the gap between invaders passes", () => {
    const s = step(withState({ shot: [30, 54] }), 0);
    expect(s.score).toBe(0);
    expect(s.shot).toEqual([30, 50]);
  });

  it("a bomb that reaches the ship costs a life and clears all bombs", () => {
    const s = step(withState({ bombs: [[80, 108], [10, 50]] }), 0);
    expect(s.lives).toBe(2);
    expect(s.bombs).toEqual([]);
    expect(step(withState({ bombs: [[80, 100]] }), 0).lives).toBe(3);
    expect(step(withState({ bombs: [[90, 108]] }), 0).lives).toBe(3); // beside the ship
  });

  it("a bomb that misses leaves the screen", () => {
    let s = withState({ bombs: [[10, 110]], alive: 0xffffffff });
    for (let i = 0; i < 6; i++) s = step(s, 0);
    expect(s.bombs.every((b) => b[1]! < H)).toBe(true);
    expect(s.bombs.some((b) => b[0] === 10)).toBe(false);
  });

  it("losing the last life ends the wave as DEAD", () => {
    const s = step(withState({ lives: 1, bombs: [[80, 108]] }), 0);
    expect(s).toMatchObject({ phase: DEAD, lives: 0 });
  });

  it("killing the last invader clears the wave with time and life bonuses", () => {
    // one invader left at row 0, col 0: x 20..27, y 10..15; the formation does not move on tick 1.
    const s = step(withState({ alive: 1, shot: [24, 18] }), 0);
    expect(s.phase).toBe(CLEARED);
    expect(s.score).toBe(10 + Math.floor((MAX_TICKS - 1) / 10) + 50 * 3);
  });

  it("invaders reaching the ship line ends the wave as INVADED", () => {
    expect(step(withState({ fy: 66 }), 0).phase).toBe(INVADED);
    expect(step(withState({ fy: 65 }), 0).phase).toBe(PLAYING);
  });

  it("the tick cap ends the wave as TIMEOUT", () => {
    expect(step(withState({ tick: MAX_TICKS - 1 }), 0).phase).toBe(TIMEOUT);
    expect(step(withState({ tick: MAX_TICKS - 2 }), 0).phase).toBe(PLAYING);
  });

  it("step refuses a finished wave and bad masks", () => {
    expect(() => step(withState({ phase: DEAD }), 0)).toThrow(SimError);
    for (const m of [-1, 8, 1.5, NaN]) expect(() => step(initialState(1), m)).toThrow(SimError);
  });

  it("step never mutates its input", () => {
    const s = deepFreeze(withState({ shot: [24, 54], bombs: [[80, 108]] }));
    expect(() => step(s, LEFT | FIRE)).not.toThrow();
  });

  it("replay rejects inputs after the wave ended and non-canonical logs", () => {
    // Idle ship: bombs or invaders end the wave long before the cap. Ask for the full cap.
    const idle = play(1, Array(MAX_TICKS).fill(0));
    expect(idle.states.at(-1)!.phase).not.toBe(PLAYING);
    expect(() => replay(1, [[idle.used.length + 1, 0]])).toThrow(SimError);
    expect(replay(1, [[idle.used.length, 0]]).phase).toBe(idle.states.at(-1)!.phase);
    expect(() => replay(1, [[2, 1], [3, 1]])).toThrow();
  });

  it("replay of an empty log is the initial state", () => {
    const r = replay(9, []);
    expect(r.state).toEqual(initialState(9));
    expect(r.ticks).toBe(0);
  });

  it("regression: idle play with seed 1 has a pinned outcome", () => {
    const idle = play(1, Array(MAX_TICKS).fill(0));
    const last = idle.states.at(-1)!;
    expect({ tick: last.tick, phase: last.phase, score: last.score }).toMatchInlineSnapshot(`
      {
        "phase": 2,
        "score": 0,
        "tick": 1304,
      }
    `);
  });
});

describe("slice 3 on top of 1..2: PRNG, input logs and core encoding", () => {
  it("replay is deterministic for any seed and input log", () => {
    fc.assert(
      fc.property(seeds, seeds, fc.integer({ min: 0, max: 900 }), (seed, pseed, n) => {
        const log = rleEncode(play(seed, bursty(pseed, n)).used);
        const a = replay(seed, log);
        const b = replay(seed, log);
        expect(a).toEqual(b);
        expect(a.stateHash).toBe(b.stateHash);
      }),
      { numRuns: runs(100) },
    );
  });

  it("replay equals folding step over the decoded masks", () => {
    fc.assert(
      fc.property(seeds, seeds, (seed, pseed) => {
        const { used, states } = play(seed, bursty(pseed, 600));
        const log = rleEncode(used);
        expect(rleDecode(log)).toEqual(used);
        expect(replay(seed, log).state).toEqual(states.at(-1));
      }),
      { numRuns: runs(100) },
    );
  });

  it("state holds only non-negative integers, in bounds, at every tick", () => {
    fc.assert(
      fc.property(seeds, seeds, (seed, pseed) => {
        for (const s of play(seed, bursty(pseed, 900)).states) {
          expect(allInts(s)).toBe(true);
          expect(s.px).toBeLessThanOrEqual(W - PLAYER_W);
          expect(s.fx).toBeLessThanOrEqual(FORMATION_MAX_X);
          expect(s.tick).toBeLessThanOrEqual(MAX_TICKS);
          for (const b of s.bombs) expect(b[1]).toBeLessThan(H);
        }
      }),
      { numRuns: runs(100) },
    );
  });

  it("tick rises by one, lives never rise, score never falls, dead invaders stay dead", () => {
    fc.assert(
      fc.property(seeds, seeds, (seed, pseed) => {
        const { states } = play(seed, bursty(pseed, 900));
        for (let i = 1; i < states.length; i++) {
          const a = states[i - 1]!;
          const b = states[i]!;
          expect(b.tick).toBe(a.tick + 1);
          expect(b.lives).toBeLessThanOrEqual(a.lives);
          expect(b.score).toBeGreaterThanOrEqual(a.score);
          expect((b.alive & ~a.alive) >>> 0).toBe(0);
          expect(b.shot.length === 0 || b.shot.length === 2).toBe(true);
          expect(b.bombs.length).toBeLessThanOrEqual(3);
        }
      }),
      { numRuns: runs(100) },
    );
  });

  it("while the wave is running, score is exactly 10 per dead invader", () => {
    fc.assert(
      fc.property(seeds, seeds, (seed, pseed) => {
        for (const s of play(seed, bursty(pseed, 900)).states) {
          if (s.phase === PLAYING) expect(s.score).toBe(10 * (COLS * ROWS - popcount(s.alive)));
        }
      }),
      { numRuns: runs(100) },
    );
  });

  it("ship position matches an independent clamped-sum model", () => {
    fc.assert(
      fc.property(seeds, fc.array(mask, { maxLength: 300 }), (seed, masks) => {
        const { used, states } = play(seed, masks);
        let px = 76;
        used.forEach((m, i) => {
          const l = m & 1;
          const r = (m >> 1) & 1;
          px = Math.min(152, Math.max(0, px + 2 * (r - l)));
          expect(states[i + 1]!.px).toBe(px);
        });
      }),
      { numRuns: runs(100) },
    );
  });

  it("the state's canonical encoding round-trips and hashes like raw noble sha256", () => {
    fc.assert(
      fc.property(seeds, seeds, (seed, pseed) => {
        const s = replay(seed, rleEncode(play(seed, bursty(pseed, 300)).used)).state;
        const bytes = encode(s as unknown as Value);
        expect(decode(bytes)).toEqual(JSON.parse(JSON.stringify(s)));
        expect(hashState(s)).toBe(bytesToHex(sha256(bytes)));
      }),
      { numRuns: runs(100) },
    );
  });

  it("changing one input tick changes the replayed state hash (example)", () => {
    expect(replay(3, [[1, 0]]).stateHash).not.toBe(replay(3, [[1, LEFT]]).stateHash);
    expect(replay(3, [[1, 0]]).stateHash).not.toBe(replay(4, [[1, 0]]).stateHash);
  });

  it("different seeds give different bomb patterns", () => {
    const hashes = new Set([1, 2, 3, 4, 5, 6].map((sd) => replay(sd, [[Math.min(play(sd, Array(400).fill(0)).used.length, 400), 0]]).stateHash));
    expect(hashes.size).toBe(6);
  });

  it(`bombs actually drop: some bomb appears within a few hundred idle ticks (1 in ${BOMB_ODDS} per tick)`, () => {
    for (const sd of [1, 2, 3]) expect(play(sd, Array(300).fill(0)).states.some((s) => s.bombs.length > 0)).toBe(true);
  });
});
