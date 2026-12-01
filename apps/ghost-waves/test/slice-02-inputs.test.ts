import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { decode, encode, type Value } from "@ouija/core";
import { FIRE, InputLogError, LEFT, MASK_MAX, MAX_TICKS, RIGHT, checkRuns, parseRuns, rleDecode, rleEncode, rngInt, rngSeed, totalTicks, type Run } from "../src/index.js";
import { runs } from "./config.js";

const masks = (max = 300) => fc.array(fc.integer({ min: 0, max: MASK_MAX }), { maxLength: max });
/** Bursty logs, like real play: few distinct masks held for a while. */
const burstyMasks = fc
  .array(fc.tuple(fc.integer({ min: 1, max: 40 }), fc.constantFrom(0, LEFT, RIGHT, FIRE, LEFT | FIRE, RIGHT | FIRE)), { maxLength: 40 })
  .map((rs) => rs.flatMap(([n, m]) => Array<number>(n).fill(m)));

/** Naive reference encoder, written differently from the code under test. */
function refEncode(ms: number[]): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  while (i < ms.length) {
    let j = i;
    while (j < ms.length && ms[j] === ms[i]) j++;
    out.push([j - i, ms[i]!]);
    i = j;
  }
  return out;
}

describe("slice 2: input log run-length encoding", () => {
  it("bit values are distinct single bits", () => {
    expect([LEFT, RIGHT, FIRE]).toEqual([1, 2, 4]);
    expect(LEFT | RIGHT | FIRE).toBe(MASK_MAX);
  });

  it("example: hand-built runs", () => {
    expect(rleEncode([0, 0, 0, 1, 1, 5, 0])).toEqual([[3, 0], [2, 1], [1, 5], [1, 0]]);
    expect(rleDecode([[2, 4], [1, 0]])).toEqual([4, 4, 0]);
    expect(rleEncode([])).toEqual([]);
    expect(rleDecode([])).toEqual([]);
  });

  it("rle encode then decode returns the same per-tick masks", () => {
    fc.assert(
      fc.property(masks(), (ms) => {
        expect(rleDecode(rleEncode(ms))).toEqual(ms);
      }),
      { numRuns: runs(200) },
    );
  });

  it("tick totals are preserved by encoding", () => {
    fc.assert(
      fc.property(masks(), (ms) => {
        expect(totalTicks(rleEncode(ms))).toBe(ms.length);
      }),
      { numRuns: runs(200) },
    );
  });

  it("encoder output is always canonical (passes checkRuns)", () => {
    fc.assert(
      fc.property(masks(), (ms) => {
        checkRuns(rleEncode(ms));
      }),
      { numRuns: runs(200) },
    );
  });

  it("encoder matches a naive reference encoder", () => {
    fc.assert(
      fc.property(masks(), (ms) => {
        expect(rleEncode(ms)).toEqual(refEncode(ms));
      }),
      { numRuns: runs(200) },
    );
  });

  it("encoding never produces more runs than ticks", () => {
    fc.assert(
      fc.property(masks(), (ms) => {
        expect(rleEncode(ms).length).toBeLessThanOrEqual(ms.length);
      }),
      { numRuns: runs(200) },
    );
  });

  it("rejects bad masks when encoding", () => {
    for (const m of [-1, 8, 1.5, NaN]) expect(() => rleEncode([m])).toThrow(InputLogError);
  });

  it("rejects non-canonical or invalid runs", () => {
    const bad: unknown[] = [
      [[0, 1]], // zero ticks
      [[-1, 1]],
      [[1.5, 1]],
      [[1, 8]],
      [[1, -1]],
      [[1, 1.5]],
      [[2, 1], [3, 1]], // adjacent equal masks
      [[MAX_TICKS, 0], [1, 1]], // too long
      [[1]], // wrong arity
      [[1, 2, 3]],
      [1],
      "x",
      null,
      {},
    ];
    for (const b of bad) expect(() => parseRuns(b), JSON.stringify(b)).toThrow(InputLogError);
  });

  it("accepts a log of exactly MAX_TICKS", () => {
    expect(parseRuns([[MAX_TICKS, 3]])).toEqual([[MAX_TICKS, 3]]);
  });

  it("rleDecode refuses huge logs instead of allocating them", () => {
    expect(() => rleDecode([[1e9, 1]])).toThrow(InputLogError);
  });

  it("parseRuns on arbitrary junk either returns canonical runs or throws InputLogError", () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        try {
          checkRuns(parseRuns(x));
        } catch (e) {
          expect(e).toBeInstanceOf(InputLogError);
        }
      }),
      { numRuns: runs(200) },
    );
  });
});

describe("slice 2 on top of 1: PRNG-driven input logs and core's canonical encoding", () => {
  /** A deterministic pseudo-random player, built from slice 1. */
  function playerFrom(seed: number, ticks: number): number[] {
    let s = rngSeed(seed);
    const out: number[] = [];
    let held = 0;
    for (let i = 0; i < ticks; i++) {
      let r: number;
      [r, s] = rngInt(s, 10);
      if (r === 0) [held, s] = rngInt(s, MASK_MAX + 1);
      out.push(held);
    }
    return out;
  }

  it("a PRNG-driven player log round-trips and is identical on every run", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2 ** 32 - 1 }), fc.integer({ min: 0, max: MAX_TICKS }), (seed, n) => {
        const a = rleEncode(playerFrom(seed, n));
        expect(rleEncode(playerFrom(seed, n))).toEqual(a);
        expect(rleDecode(a)).toEqual(playerFrom(seed, n));
      }),
      { numRuns: runs(100) },
    );
  });

  it("runs encode to hand-built canonical bytes", () => {
    // array(2) of array(2){uint,uint}: tag 4 count 2, then [4,2,1,3,1,1] and [4,2,1,1,1,0]
    const bytes = encode([[3, 1], [1, 0]] as Value);
    expect(Array.from(bytes)).toEqual([4, 2, 4, 2, 1, 3, 1, 1, 4, 2, 1, 1, 1, 0]);
  });

  it("runs survive core encode/decode and parseRuns accepts the result", () => {
    fc.assert(
      fc.property(masks(), (ms) => {
        const r = rleEncode(ms);
        const back = decode(encode(r as unknown as Value));
        expect(back).toEqual(r);
        expect(rleDecode(parseRuns(back))).toEqual(ms);
      }),
      { numRuns: runs(200) },
    );
  });

  it("a full-length bursty wave encodes well under the 2 KB token budget", () => {
    fc.assert(
      fc.property(burstyMasks, (ms) => {
        const bytes = encode(rleEncode(ms.slice(0, MAX_TICKS)) as unknown as Value);
        expect(bytes.length).toBeLessThan(2048);
      }),
      { numRuns: runs(100) },
    );
  });

  it("equal logs give equal bytes, different logs give different bytes", () => {
    fc.assert(
      fc.property(masks(60), masks(60), (a, b) => {
        const ea = encode(rleEncode(a) as unknown as Value);
        const eb = encode(rleEncode(b) as unknown as Value);
        expect(Buffer.from(ea).equals(Buffer.from(eb))).toBe(JSON.stringify(a) === JSON.stringify(b));
      }),
      { numRuns: runs(200) },
    );
  });

  it("an edited tick count or mask in a decoded log changes the replayed masks", () => {
    const r = rleEncode([1, 1, 2, 2, 2, 0]);
    const edited: Run[] = r.map((x, i) => (i === 1 ? ([x[0] + 1, x[1]] as Run) : x));
    expect(rleDecode(edited)).not.toEqual(rleDecode(r));
  });
});
