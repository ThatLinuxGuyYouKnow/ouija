/**
 * Integer-only seeded PRNG (mulberry32). Pure: the state is a plain uint32 that
 * the caller threads through, so there is no hidden mutable state.
 */
export type RngState = number;

const INC = 0x6d2b79f5;
const TWO32 = 4294967296;

/** Normalizes any integer seed to a uint32 state. Throws on non-integers. */
export function rngSeed(seed: number): RngState {
  if (!Number.isInteger(seed)) throw new RangeError("seed must be an integer");
  return seed >>> 0;
}

/** Returns the next uint32 value and the next state. */
export function rngNext(state: RngState): [value: number, next: RngState] {
  const next = (state + INC) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [(t ^ (t >>> 14)) >>> 0, next];
}

/** Uniform integer in [0, bound), without modulo bias. `bound` is 1..2^32. */
export function rngInt(state: RngState, bound: number): [value: number, next: RngState] {
  if (!Number.isInteger(bound) || bound < 1 || bound > TWO32) throw new RangeError("bound must be an integer in 1..2^32");
  const limit = TWO32 - (TWO32 % bound);
  let s = state;
  for (;;) {
    const [v, n] = rngNext(s);
    if (v < limit) return [v % bound, n];
    s = n;
  }
}
