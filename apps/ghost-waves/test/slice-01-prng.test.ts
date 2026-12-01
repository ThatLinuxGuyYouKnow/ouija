import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { rngInt, rngNext, rngSeed } from "../src/index.js";
import { runs } from "./config.js";

/** Independent reference: mulberry32 written with BigInt, no Math.imul. */
function refMulberry(state: bigint): [bigint, bigint] {
  const M = (1n << 32n) - 1n;
  const mul = (a: bigint, b: bigint) => (a * b) & M;
  const next = (state + 0x6d2b79f5n) & M;
  let t = next;
  t = mul(t ^ (t >> 15n), t | 1n);
  t = (t ^ ((t + mul(t ^ (t >> 7n), t | 61n)) & M)) & M;
  return [(t ^ (t >> 14n)) & M, next];
}

function take(seed: number, n: number): number[] {
  let s = rngSeed(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const [v, next] = rngNext(s);
    out.push(v);
    s = next;
  }
  return out;
}

describe("slice 1: integer PRNG", () => {
  it("known vector: seed 0 stream is pinned", () => {
    // Values from the BigInt reference below, pinned so a change to the stream is loud.
    expect(take(0, 3)).toEqual([1144304738, 1416247, 958946056]);
  });

  it("rngSeed rejects non-integers and wraps to uint32", () => {
    expect(() => rngSeed(1.5)).toThrow(RangeError);
    expect(() => rngSeed(NaN)).toThrow(RangeError);
    expect(rngSeed(-1)).toBe(4294967295);
    expect(rngSeed(2 ** 32 + 5)).toBe(5);
  });

  it("rngInt rejects bad bounds", () => {
    for (const b of [0, -1, 1.5, 2 ** 32 + 1, NaN]) expect(() => rngInt(0, b)).toThrow(RangeError);
  });

  it("rngInt with bound 1 is always 0", () => {
    expect(rngInt(123, 1)[0]).toBe(0);
  });

  it("same seed gives the same sequence", () => {
    fc.assert(
      fc.property(fc.integer({ min: -(2 ** 31), max: 2 ** 32 }), (seed) => {
        expect(take(seed, 20)).toEqual(take(seed, 20));
      }),
      { numRuns: runs(200) },
    );
  });

  it("every output and state is a uint32 integer, never a float", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 32 - 1 }), (seed) => {
        let s = rngSeed(seed);
        for (let i = 0; i < 50; i++) {
          const [v, n] = rngNext(s);
          for (const x of [v, n]) {
            expect(Number.isInteger(x)).toBe(true);
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x).toBeLessThan(2 ** 32);
          }
          s = n;
        }
      }),
      { numRuns: runs(200) },
    );
  });

  it("rngInt stays in [0, bound) for any bound", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 32 - 1 }), fc.integer({ min: 1, max: 2 ** 32 }), (seed, bound) => {
        let s = rngSeed(seed);
        for (let i = 0; i < 20; i++) {
          const [v, n] = rngInt(s, bound);
          expect(Number.isInteger(v) && v >= 0 && v < bound).toBe(true);
          s = n;
        }
      }),
      { numRuns: runs(200) },
    );
  });

  it("rngInt is roughly uniform over a small bound", () => {
    const counts = [0, 0, 0, 0, 0, 0];
    let s = rngSeed(7);
    for (let i = 0; i < 6000; i++) {
      const [v, n] = rngInt(s, 6);
      counts[v]!++;
      s = n;
    }
    for (const c of counts) {
      expect(c).toBeGreaterThan(850);
      expect(c).toBeLessThan(1150);
    }
  });

  it("does not mutate or depend on anything but its argument", () => {
    const a = rngNext(42);
    rngNext(7);
    expect(rngNext(42)).toEqual(a);
  });
});

describe("slice 1 on top of nothing (first slice): cross-check against an independent oracle", () => {
  it("matches a BigInt reference mulberry32 for any seed", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 32 - 1 }), (seed) => {
        let s = rngSeed(seed);
        let r = BigInt(seed);
        for (let i = 0; i < 30; i++) {
          const [v, n] = rngNext(s);
          const [rv, rn] = refMulberry(r);
          expect(BigInt(v)).toBe(rv);
          expect(BigInt(n)).toBe(rn);
          s = n;
          r = rn;
        }
      }),
      { numRuns: runs(200) },
    );
  });
});
