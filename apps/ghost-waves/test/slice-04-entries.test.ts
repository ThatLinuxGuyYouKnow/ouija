import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import { createIdentity, encode, order, verifyStore, type Value } from "@ouija/core";
import {
  BodyError, GAME, MATCH_KIND, MAX_ROUNDS, RUN_KIND, appendMatch, appendRun, encodeMatchBody, encodeRunBody, initialState, parseMatchBody,
  parseRunBody, replay, rleEncode, runBodyFor, seedFor, seedHash, type RunBody,
} from "../src/index.js";
import { FIRE, LEFT, RIGHT } from "../src/index.js";
import { runs } from "./config.js";

const hex64 = fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => bytesToHex(b));
const inputsArb = fc
  .array(fc.tuple(fc.integer({ min: 1, max: 30 }), fc.integer({ min: 0, max: 7 })), { maxLength: 30 })
  .map((rs) => rleEncode(rs.flatMap(([n, m]) => Array<number>(n).fill(m))));
const runBodyArb: fc.Arbitrary<RunBody> = fc.record({
  match: hex64,
  round: fc.integer({ min: 0, max: MAX_ROUNDS - 1 }),
  inputs: inputsArb,
  score: fc.integer({ min: 0, max: 5000 }),
  stateHash: hex64,
});

/** Hand-built canonical bytes: tag 5 map, tag 3 string, tag 1 uint, tag 4 array (single-byte varints only). */
const str = (s: string) => [3, s.length, ...utf8ToBytes(s)];

const A = "a".repeat(64);
const B = "b".repeat(64);
const M = "1".repeat(64);

describe("slice 4: entry bodies and seed derivation", () => {
  it("kinds are not the reserved checkpoint kind", () => {
    expect([MATCH_KIND, RUN_KIND]).toEqual(["match", "run"]);
  });

  it("match body encodes to hand-built canonical bytes and parses back", () => {
    const expected = Uint8Array.from([5, 2, ...str("game"), ...str(GAME), ...str("rounds"), 1, 3]);
    const bytes = encodeMatchBody({ game: GAME, rounds: 3 });
    expect(Array.from(bytes)).toEqual(Array.from(expected));
    expect(parseMatchBody(bytes)).toEqual({ game: GAME, rounds: 3 });
  });

  it("match body rejects an unknown game, zero or too many rounds, and extra or missing keys", () => {
    const bad: Value[] = [
      { game: "other/1", rounds: 3 },
      { game: GAME, rounds: 0 },
      { game: GAME, rounds: MAX_ROUNDS + 1 },
      { game: GAME },
      { game: GAME, rounds: 3, extra: 1 },
      { game: GAME, rounds: "3" },
      [GAME, 3],
      null,
    ];
    for (const b of bad) expect(() => parseMatchBody(encode(b)), JSON.stringify(b)).toThrow(BodyError);
  });

  it("run body round-trips for any valid body", () => {
    fc.assert(
      fc.property(runBodyArb, (b) => {
        expect(parseRunBody(encodeRunBody(b))).toEqual(b);
      }),
      { numRuns: runs(200) },
    );
  });

  it("any byte flip in a run body is rejected or parses to a different body", () => {
    fc.assert(
      fc.property(runBodyArb, fc.nat(), fc.integer({ min: 1, max: 255 }), (b, at, x) => {
        const bytes = encodeRunBody(b).slice();
        bytes[at % bytes.length]! ^= x;
        try {
          expect(parseRunBody(bytes)).not.toEqual(b);
        } catch (e) {
          expect(e).toBeInstanceOf(BodyError);
        }
      }),
      { numRuns: runs(200) },
    );
  });

  it("parsers throw BodyError (nothing else) on arbitrary bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 80 }), (bytes) => {
        for (const parse of [parseMatchBody, parseRunBody]) {
          try {
            parse(bytes);
          } catch (e) {
            expect(e).toBeInstanceOf(BodyError);
          }
        }
      }),
      { numRuns: runs(200) },
    );
  });

  it("run body rejects bad fields", () => {
    const ok = { match: M, round: 0, inputs: [[3, 1]], score: 0, stateHash: A } as unknown as Record<string, Value>;
    expect(() => parseRunBody(encode(ok))).not.toThrow();
    const bad: Record<string, Value>[] = [
      { ...ok, match: "AB".repeat(32) }, // uppercase hex
      { ...ok, match: "ab" }, // short
      { ...ok, stateHash: 5 },
      { ...ok, round: MAX_ROUNDS },
      { ...ok, inputs: [[2, 1], [3, 1]] }, // non-canonical runs
      { ...ok, inputs: [[0, 1]] },
      { ...ok, inputs: "x" },
      { ...ok, score: "9" },
      { ...ok, extra: 1 },
      { match: M, round: 0, inputs: [], score: 0 },
    ];
    for (const b of bad) expect(() => parseRunBody(encode(b)), JSON.stringify(b)).toThrow(BodyError);
  });

  it("round 0 seed hashes hand-built bytes {match, round: 0}", () => {
    const bytes = Uint8Array.from([5, 2, ...str("match"), ...str(M), ...str("round"), 1, 0]);
    expect(seedHash(M, 0)).toBe(bytesToHex(sha256(bytes)));
    const first4 = sha256(bytes).slice(0, 4);
    expect(seedFor(M, 0)).toBe(((first4[0]! << 24) | (first4[1]! << 16) | (first4[2]! << 8) | first4[3]!) >>> 0);
  });

  it("later seeds hash hand-built bytes {match, prev: [ids by author order], round}", () => {
    const bytes = Uint8Array.from([5, 3, ...str("match"), ...str(M), ...str("prev"), 4, 2, ...str("c".repeat(64)), ...str("d".repeat(64)), ...str("round"), 1, 1]);
    const expected = bytesToHex(sha256(bytes));
    // author "a…" sorts before "b…", so the run ids appear as c then d regardless of argument order.
    const ra = { author: A, id: "c".repeat(64) };
    const rb = { author: B, id: "d".repeat(64) };
    expect(seedHash(M, 1, [ra, rb])).toBe(expected);
    expect(seedHash(M, 1, [rb, ra])).toBe(expected);
  });

  it("seed arguments are validated", () => {
    const ra = { author: A, id: "c".repeat(64) };
    const rb = { author: B, id: "d".repeat(64) };
    expect(() => seedHash(M, 0, [ra, rb])).toThrow(RangeError);
    expect(() => seedHash(M, 1)).toThrow(RangeError);
    expect(() => seedHash(M, 1, [ra])).toThrow(RangeError);
    expect(() => seedHash(M, 1, [ra, ra])).toThrow(RangeError);
    expect(() => seedHash(M, 1, [ra, { author: B, id: "zz" }])).toThrow(RangeError);
    expect(() => seedHash("nope", 0)).toThrow(RangeError);
    for (const r of [-1, 1.5, MAX_ROUNDS]) expect(() => seedHash(M, r)).toThrow(RangeError);
  });

  it("seed hash changes when the match, round or any counted run id changes", () => {
    fc.assert(
      fc.property(hex64, hex64, hex64, hex64, hex64, (m, a, b, other, author2) => {
        fc.pre(a !== b && other !== a && other !== b && author2 !== A && author2 !== B);
        const base = seedHash(m, 1, [{ author: A, id: a }, { author: B, id: b }]);
        expect(seedHash(m, 2, [{ author: A, id: a }, { author: B, id: b }])).not.toBe(base);
        expect(seedHash(m, 1, [{ author: A, id: other }, { author: B, id: b }])).not.toBe(base);
        expect(seedHash(m, 1, [{ author: A, id: a }, { author: B, id: other }])).not.toBe(base);
        expect(seedHash(m, 1, [{ author: A, id: b }, { author: B, id: a }])).not.toBe(base);
        expect(seedHash(other, 1, [{ author: A, id: a }, { author: B, id: b }])).not.toBe(base);
      }),
      { numRuns: runs(200) },
    );
  });

  it("seed hash does not depend on argument order", () => {
    fc.assert(
      fc.property(hex64, hex64, hex64, (m, a, b) => {
        const ra = { author: A, id: a };
        const rb = { author: B, id: b };
        expect(seedHash(m, 3, [ra, rb])).toBe(seedHash(m, 3, [rb, ra]));
      }),
      { numRuns: runs(200) },
    );
  });

  it("seedFor is a uint32 and equals the first four hash bytes", () => {
    fc.assert(
      fc.property(hex64, (m) => {
        const s = seedFor(m, 0);
        expect(Number.isInteger(s) && s >= 0 && s < 2 ** 32).toBe(true);
        expect(s.toString(16).padStart(8, "0")).toBe(seedHash(m, 0).slice(0, 8));
      }),
      { numRuns: runs(200) },
    );
  });
});

describe("slice 4 on top of 1..3: real identities, signed entries, replayed runs", () => {
  const alice = createIdentity(new Uint8Array(32).fill(1));
  const bob = createIdentity(new Uint8Array(32).fill(2));
  const hlc = { wall: 1, counter: 0 };

  function startMatch() {
    const m = appendMatch({ entries: new Map() }, alice, 3, hlc);
    return { store: m.store, matchId: m.entry.id };
  }

  it("a match entry is a signed core entry whose body parses back", () => {
    const { store, matchId } = startMatch();
    const e = store.entries.get(matchId)!;
    expect(e).toMatchObject({ kind: "match", author: alice.id, seq: 0 });
    expect(parseMatchBody(e.body)).toEqual({ game: GAME, rounds: 3 });
    expect(verifyStore(store)).toEqual([]);
  });

  it("a run body made from replay carries the replayed score and hash, and signs and verifies", () => {
    const { store, matchId } = startMatch();
    const seed = seedFor(matchId, 0);
    const log = rleEncode([...Array(40).fill(RIGHT), ...Array(30).fill(FIRE), ...Array(20).fill(LEFT | FIRE)]);
    const body = runBodyFor(matchId, 0, seed, log);
    const r = replay(seed, log);
    expect(body).toMatchObject({ score: r.score, stateHash: r.stateHash, round: 0, match: matchId });
    const out = appendRun(store, alice, body, hlc);
    expect(verifyStore(out.store)).toEqual([]);
    expect(parseRunBody(out.entry.body)).toEqual(body);
    expect(out.entry.seq).toBe(1);
  });

  it("changing one input tick changes the run entry id", () => {
    const { store, matchId } = startMatch();
    const seed = seedFor(matchId, 0);
    const a = appendRun(store, alice, runBodyFor(matchId, 0, seed, [[10, 0]]), hlc).entry.id;
    const b = appendRun(store, alice, runBodyFor(matchId, 0, seed, [[9, 0], [1, LEFT]]), hlc).entry.id;
    expect(a).not.toBe(b);
  });

  it("two players' round-0 runs seed round 1, and the seed depends on both", () => {
    const { store: s0, matchId } = startMatch();
    const seed0 = seedFor(matchId, 0);
    const runA = appendRun(s0, alice, runBodyFor(matchId, 0, seed0, [[20, RIGHT]]), hlc);
    const runB = appendRun(runA.store, bob, runBodyFor(matchId, 0, seed0, [[20, LEFT]]), hlc, { [alice.id]: runA.entry.id });
    expect(verifyStore(runB.store)).toEqual([]);
    expect(order(runB.store).map((e) => e.id).indexOf(runA.entry.id)).toBeLessThan(order(runB.store).map((e) => e.id).indexOf(runB.entry.id));

    const prev = [{ author: bob.id, id: runB.entry.id }, { author: alice.id, id: runA.entry.id }];
    const seed1 = seedFor(matchId, 1, prev);
    expect(seed1).not.toBe(seed0);
    // Independent derivation with raw noble over core's encoding of the map.
    const ids = alice.id < bob.id ? [runA.entry.id, runB.entry.id] : [runB.entry.id, runA.entry.id];
    expect(seedHash(matchId, 1, prev)).toBe(bytesToHex(sha256(encode({ match: matchId, round: 1, prev: ids }))));

    // Bob playing a different round 0 gives a different round 1 seed.
    const runB2 = appendRun(runA.store, bob, runBodyFor(matchId, 0, seed0, [[21, LEFT]]), hlc, { [alice.id]: runA.entry.id });
    expect(seedFor(matchId, 1, [{ author: alice.id, id: runA.entry.id }, { author: bob.id, id: runB2.entry.id }])).not.toBe(seed1);
  });

  it("the derived seed drives the simulation: same seed, same replay; different match, different game", () => {
    const m1 = seedFor("1".repeat(64), 0);
    const m2 = seedFor("2".repeat(64), 0);
    expect(initialState(m1).rng).toBe(m1);
    const log = [[300, 0]] as const;
    expect(replay(m1, log).stateHash).toBe(replay(m1, log).stateHash);
    expect(replay(m1, log).stateHash).not.toBe(replay(m2, log).stateHash);
  });

  it("a signed run body tampered after signing is caught by core, not by the body parser alone", () => {
    const { store, matchId } = startMatch();
    const { store: s, entry } = appendRun(store, alice, runBodyFor(matchId, 0, seedFor(matchId, 0), [[5, 0]]), hlc);
    const forged = { ...entry, body: encodeRunBody({ ...parseRunBody(entry.body), score: 9999 }) };
    const tampered = { entries: new Map(s.entries).set(entry.id, forged) };
    expect(parseRunBody(forged.body).score).toBe(9999); // body is well-formed...
    expect(verifyStore(tampered).length).toBeGreaterThan(0); // ...but the id no longer matches.
  });
});
