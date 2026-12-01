/**
 * The game. Pure and integer-only: no floats, no negatives, no clock, no
 * randomness except the seeded PRNG threaded through the state. Every field of
 * `State` is a uint or an array of uints, so the state can be encoded by core's
 * canonical encoding and hashed.
 */
import { encode, hashHex, type Value } from "@ouija/core";
import { FIRE, LEFT, MAX_TICKS, RIGHT, checkRuns, type Runs } from "./inputs.js";
import { rngInt, rngSeed, type RngState } from "./prng.js";

export const W = 160;
export const H = 120;
export const COLS = 8;
export const ROWS = 4;
export const CELL_W = 16;
export const CELL_H = 12;
export const INV_W = 8;
export const INV_H = 6;
export const PLAYER_W = 8;
export const PLAYER_Y = 110;
export const PLAYER_H = 6;
export const PLAYER_SPEED = 2;
export const SHOT_SPEED = 4;
export const BOMB_SPEED = 2;
export const MAX_BOMBS = 3;
/** A bomb drops with probability 1/BOMB_ODDS per tick while fewer than MAX_BOMBS are in flight. */
export const BOMB_ODDS = 40;
export const FORMATION_START_X = 20;
export const FORMATION_MAX_X = W - ((COLS - 1) * CELL_W + INV_W);
export const FORMATION_START_Y = 10;
export const FORMATION_STEP = 2;
export const FORMATION_DROP = 4;
export const START_LIVES = 3;
export const KILL_POINTS = 10;
export const LIFE_BONUS = 50;

export const PLAYING = 0;
export const CLEARED = 1;
export const DEAD = 2;
export const INVADED = 3;
export const TIMEOUT = 4;
export type Phase = typeof PLAYING | typeof CLEARED | typeof DEAD | typeof INVADED | typeof TIMEOUT;

export interface State {
  readonly tick: number;
  readonly phase: Phase;
  /** Left edge of the player ship. */
  readonly px: number;
  readonly lives: number;
  readonly score: number;
  /** Formation origin. Always within 0..FORMATION_MAX_X and 0..H. */
  readonly fx: number;
  readonly fy: number;
  /** 0 = moving right, 1 = moving left. */
  readonly dir: 0 | 1;
  /** Bit (row * COLS + col) is set while that invader lives. */
  readonly alive: number;
  readonly rng: RngState;
  /** [] when no player shot is in flight, else [x, y]. */
  readonly shot: readonly number[];
  /** Flat [x, y] pairs, oldest first. */
  readonly bombs: readonly (readonly number[])[];
}

export class SimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SimError";
  }
}

const ALL_ALIVE = 0xffffffff >>> 0;

export function popcount(n: number): number {
  let c = 0;
  for (let v = n >>> 0; v; v &= v - 1) c++;
  return c;
}

export function initialState(seed: number): State {
  return {
    tick: 0,
    phase: PLAYING,
    px: (W - PLAYER_W) / 2,
    lives: START_LIVES,
    score: 0,
    fx: FORMATION_START_X,
    fy: FORMATION_START_Y,
    dir: 0,
    alive: ALL_ALIVE,
    rng: rngSeed(seed),
    shot: [],
    bombs: [],
  };
}

/** Ticks between formation moves; shrinks as invaders die. */
export function formationPeriod(alive: number): number {
  return 2 + Math.floor(popcount(alive) / 4);
}

function bitAt(alive: number, row: number, col: number): boolean {
  return ((alive >>> (row * COLS + col)) & 1) === 1;
}

function lowestAliveRow(alive: number, col: number): number {
  for (let row = ROWS - 1; row >= 0; row--) if (bitAt(alive, row, col)) return row;
  return -1;
}

function lowestRowOf(alive: number): number {
  for (let row = ROWS - 1; row >= 0; row--) if ((alive >>> (row * COLS)) & 0xff) return row;
  return 0;
}

/** Advances one tick. Never mutates `s`. Throws once the wave is over. */
export function step(s: State, mask: number): State {
  if (s.phase !== PLAYING) throw new SimError("wave is over");
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new SimError(`bad mask: ${mask}`);

  const tick = s.tick + 1;
  let { px, lives, score, fx, fy, dir, alive, rng } = s;
  let shot = s.shot;
  let bombs = s.bombs;

  // Player move. Left and right together cancel out.
  const left = (mask & LEFT) !== 0;
  const right = (mask & RIGHT) !== 0;
  if (left && !right) px = Math.max(0, px - PLAYER_SPEED);
  else if (right && !left) px = Math.min(W - PLAYER_W, px + PLAYER_SPEED);

  // Formation move.
  if (tick % formationPeriod(alive) === 0) {
    if (dir === 0) {
      if (fx + FORMATION_STEP > FORMATION_MAX_X) [fy, dir] = [fy + FORMATION_DROP, 1];
      else fx += FORMATION_STEP;
    } else if (fx < FORMATION_STEP) [fy, dir] = [fy + FORMATION_DROP, 0];
    else fx -= FORMATION_STEP;
  }

  // Player shot: advance, hit-test, then maybe fire a new one.
  if (shot.length === 2) {
    const sy = shot[1]! - SHOT_SPEED;
    shot = sy < SHOT_SPEED ? [] : [shot[0]!, sy];
  }
  if (shot.length === 2) {
    const rx = shot[0]! - fx;
    const ry = shot[1]! - fy;
    if (rx >= 0 && ry >= 0) {
      const col = Math.floor(rx / CELL_W);
      const row = Math.floor(ry / CELL_H);
      if (col < COLS && row < ROWS && rx % CELL_W < INV_W && ry % CELL_H < INV_H && bitAt(alive, row, col)) {
        alive = (alive & ~(1 << (row * COLS + col))) >>> 0;
        score += KILL_POINTS;
        shot = [];
      }
    }
  }
  if (shot.length === 0 && (mask & FIRE) !== 0) shot = [px + PLAYER_W / 2, PLAYER_Y - 2];

  // Bombs: maybe drop one, advance, hit-test against the player.
  if (bombs.length < MAX_BOMBS && alive !== 0) {
    let r: number;
    [r, rng] = rngInt(rng, BOMB_ODDS);
    if (r === 0) {
      const cols: number[] = [];
      for (let c = 0; c < COLS; c++) if (lowestAliveRow(alive, c) >= 0) cols.push(c);
      let pick: number;
      [pick, rng] = rngInt(rng, cols.length);
      const col = cols[pick]!;
      bombs = [...bombs, [fx + col * CELL_W + INV_W / 2, fy + lowestAliveRow(alive, col) * CELL_H + INV_H]];
    }
  }
  const nextBombs: (readonly number[])[] = [];
  let hit = false;
  for (const b of bombs) {
    const by = b[1]! + BOMB_SPEED;
    if (by >= PLAYER_Y && by < PLAYER_Y + PLAYER_H && b[0]! >= px && b[0]! < px + PLAYER_W) hit = true;
    else if (by < H) nextBombs.push([b[0]!, by]);
  }
  bombs = hit ? [] : nextBombs;
  if (hit) lives -= 1;

  // End conditions, in priority order.
  let phase: Phase = PLAYING;
  if (alive === 0) {
    phase = CLEARED;
    score += Math.floor((MAX_TICKS - tick) / 10) + LIFE_BONUS * lives;
  } else if (lives === 0) phase = DEAD;
  else if (fy + lowestRowOf(alive) * CELL_H + INV_H >= PLAYER_Y - 2) phase = INVADED;
  else if (tick >= MAX_TICKS) phase = TIMEOUT;

  return { tick, phase, px, lives, score, fx, fy, dir, alive, rng, shot, bombs };
}

/** sha256 over core's canonical encoding of the state. */
export function hashState(s: State): string {
  return hashHex(encode(s as unknown as Value));
}

export interface Replay {
  readonly state: State;
  readonly score: number;
  readonly ticks: number;
  readonly phase: Phase;
  readonly stateHash: string;
}

/**
 * Plays `inputs` from `seed`. Throws SimError if the log has ticks after the
 * wave ended, so one game has exactly one valid log. A log that ends while the
 * wave is still running is fine: the player simply stopped.
 */
export function replay(seed: number, inputs: Runs): Replay {
  checkRuns(inputs);
  let state = initialState(seed);
  for (const [ticks, mask] of inputs) {
    for (let i = 0; i < ticks; i++) {
      if (state.phase !== PLAYING) throw new SimError("input after the wave ended");
      state = step(state, mask);
    }
  }
  return { state, score: state.score, ticks: state.tick, phase: state.phase, stateHash: hashState(state) };
}
