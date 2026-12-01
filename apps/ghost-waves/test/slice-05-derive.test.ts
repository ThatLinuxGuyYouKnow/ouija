import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { boundedMemo, chainOf, encode, merge, storeOf, verifyStore, type Entry, type Hex, type Value } from "@ouija/core";
import { MatchError, deriveMatch, encodeRunBody, parseRunBody, replay, runBodyFor, seedFor, type RunBody } from "../src/index.js";
import { alice, append, bob, carol, forge, fullMatch, newMatch, play, seedFrom, withEntry, type Game } from "./helpers.js";
import { runs } from "./config.js";

const bodyOf = (g: Game, id: Hex): RunBody => parseRunBody(g.store.entries.get(id)!.body);
const firstId = (g: Game, who: "alice" | "bob", round: number) => g.first.get(`${who}|${round}`)!.id;

describe("slice 5: deriveMatch", () => {
  it("a fresh match has a host, no guest, and round 0 open", () => {
    const g = newMatch(3);
    const v = deriveMatch(g.store, g.matchId);
    expect(v).toMatchObject({ host: alice.id, guest: null, rounds: 3, openRound: 0, winner: null, evidence: [], runs: [], totals: [0, 0] });
    expect(v.scores).toEqual([[null, null], [null, null], [null, null]]);
  });

  it("the host's run alone leaves the guest slot empty and round 0 open", () => {
    const g = play(newMatch(), "alice", 0);
    const v = deriveMatch(g.store, g.matchId);
    expect(v.guest).toBeNull();
    expect(v.openRound).toBe(0);
    expect(v.scores[0]![0]).toBe(replay(seedFrom(g, 0), bodyOf(g, firstId(g, "alice", 0)).inputs).score);
    expect(v.scores[0]![1]).toBeNull();
  });

  it("an honest 3-round match: scores equal replays, winner is the higher total", () => {
    const g = fullMatch(3);
    const v = deriveMatch(g.store, g.matchId);
    expect(v.guest).toBe(bob.id);
    expect(v.openRound).toBe(3);
    expect(v.seeds).toEqual([0, 1, 2].map((r) => seedFrom(g, r)));
    expect(v.evidence).toEqual([]);
    expect(v.runs.every((r) => r.counted && r.flag === "ok")).toBe(true);
    const expectTotal = (who: "alice" | "bob") =>
      [0, 1, 2].reduce((sum, r) => sum + replay(seedFrom(g, r), bodyOf(g, firstId(g, who, r)).inputs).score, 0);
    expect(v.totals).toEqual([expectTotal("alice"), expectTotal("bob")]);
    expect(v.winner).toBe(v.totals[0] === v.totals[1] ? "tie" : v.totals[0] > v.totals[1] ? alice.id : bob.id);
  });

  it("round 1 is open only when both round 0 runs exist", () => {
    let g = play(newMatch(), "alice", 0);
    expect(deriveMatch(g.store, g.matchId).openRound).toBe(0);
    g = play(g, "bob", 0);
    expect(deriveMatch(g.store, g.matchId).openRound).toBe(1);
    g = play(g, "alice", 1);
    expect(deriveMatch(g.store, g.matchId).openRound).toBe(1);
  });

  it("a second run for a round is a retry: flagged, not counted, and does not change the next seed", () => {
    let g = play(newMatch(), "alice", 0, undefined, 1);
    const retry = forge(g, "alice", runBodyFor(g.matchId, 0, seedFrom(g, 0), [[300, 4]]));
    g = play(retry, "bob", 0);
    const v = deriveMatch(g.store, g.matchId);
    const flags = v.runs.filter((r) => r.author === alice.id).map((r) => [r.seq, r.counted, r.flag]);
    expect(flags).toEqual([[1, true, "ok"], [2, false, "retry"]]);
    expect(v.scores[0]![0]).toBe(v.runs.find((r) => r.author === alice.id && r.counted)!.score);
    // Round 1 still validates against the seed built from the first runs only.
    g = play(g, "alice", 1);
    expect(deriveMatch(g.store, g.matchId).runs.filter((r) => r.round === 1)[0]).toMatchObject({ flag: "ok", counted: true });
  });

  it("a claimed score that differs from replay is illegal and scores 0", () => {
    const g0 = newMatch();
    const honest = runBodyFor(g0.matchId, 0, seedFrom(g0, 0), [[200, 4]]);
    const g = forge(g0, "alice", { ...honest, score: honest.score + 500 });
    const v = deriveMatch(g.store, g.matchId);
    expect(v.runs[0]).toMatchObject({ flag: "illegal-run", counted: true, reason: "score does not match replay", score: 0 });
    expect(v.totals[0]).toBe(0);
    // The same body with the true score is fine.
    expect(deriveMatch(forge(g0, "alice", honest).store, g0.matchId).runs[0]).toMatchObject({ flag: "ok", score: honest.score });
  });

  it("a wrong state hash, a run on the wrong seed, and inputs past the end are illegal", () => {
    const base = newMatch();
    const seed = seedFrom(base, 0);
    const log = [[60, 4]] as const;
    const ok = runBodyFor(base.matchId, 0, seed, log);
    const cases: [RegExp, RunBody][] = [
      [/state hash does not match replay/, { ...ok, stateHash: "0".repeat(64) }],
      [/does not match replay/, runBodyFor(base.matchId, 0, seed + 1, [[400, 0]])], // played on another seed
      [/after the wave ended/, { ...ok, inputs: [[1800, 0]], score: 0 }],
    ];
    for (const [reason, body] of cases) {
      const v = deriveMatch(forge(base, "alice", body).store, base.matchId);
      expect(v.runs[0], String(reason)).toMatchObject({ flag: "illegal-run", score: 0 });
      expect(v.runs[0]!.reason).toMatch(reason);
    }
  });

  it("a run for a round that is not open, or beyond the match, is illegal", () => {
    let g = play(newMatch(), "alice", 0);
    g = forge(g, "alice", runBodyFor(g.matchId, 1, 12345, [[10, 0]])); // round 1 before bob has played round 0
    g = forge(g, "alice", runBodyFor(g.matchId, 7, 12345, [[10, 0]])); // beyond 3 rounds
    const v = deriveMatch(g.store, g.matchId);
    expect(v.runs.map((r) => [r.round, r.flag, r.reason])).toEqual([
      [0, "ok", undefined],
      [1, "illegal-run", "round not open"],
      [7, "illegal-run", "round out of range"],
    ]);
    expect(v.runs[2]!.counted).toBe(false);
  });

  it("an illegal counted run still feeds the next seed, so play can continue", () => {
    let g = newMatch();
    const honest = runBodyFor(g.matchId, 0, seedFrom(g, 0), [[200, 0]]);
    g = forge(g, "alice", { ...honest, score: honest.score + 1 });
    g = play(g, "bob", 0);
    g = play(g, "alice", 1);
    g = play(g, "bob", 1);
    const v = deriveMatch(g.store, g.matchId);
    expect(v.runs.find((r) => r.round === 0 && r.author === alice.id)!.flag).toBe("illegal-run");
    expect(v.runs.filter((r) => r.round === 1).every((r) => r.flag === "ok")).toBe(true);
    expect(v.openRound).toBe(2);
  });

  it("an extra author is ignored and listed; the guest is the lowest other key", () => {
    let g = play(newMatch(), "alice", 0);
    g = play(g, "bob", 0);
    g = forge(g, "carol", runBodyFor(g.matchId, 0, seedFrom(g, 0), [[10, 0]]));
    const v = deriveMatch(g.store, g.matchId);
    const [lo, hi] = [bob.id, carol.id].sort();
    expect(v.guest).toBe(lo);
    expect(v.extraPlayers).toEqual([hi]);
    expect(v.runs.some((r) => r.author === hi)).toBe(false);
  });

  it("unparseable run bodies are listed as malformed and do not count", () => {
    const g = newMatch();
    const junk = append(g.store, alice, { kind: "run", body: Uint8Array.from([9, 9, 9]), hlc: { wall: 9, counter: 0 } });
    const v = deriveMatch(junk.store, g.matchId);
    expect(v.malformed).toHaveLength(1);
    expect(v.malformed[0]).toMatchObject({ id: junk.entry.id, author: alice.id });
    expect(v.runs).toHaveLength(0);
    expect(v.openRound).toBe(0);
  });

  it("runs from a different match in the same store are ignored", () => {
    const g1 = play(newMatch(), "alice", 0);
    const other = fullMatch(1);
    const merged = merge(g1.store, other.store).store;
    const v = deriveMatch(merged, g1.matchId);
    expect(v.runs).toHaveLength(1);
    expect(v.guest).toBeNull();
    expect(deriveMatch(merged, other.matchId).guest).toBe(bob.id);
  });

  it("a missing, non-match or malformed match entry throws MatchError", () => {
    const g = play(newMatch(), "alice", 0);
    expect(() => deriveMatch(g.store, "f".repeat(64))).toThrow(MatchError);
    expect(() => deriveMatch(g.store, firstId(g, "alice", 0))).toThrow(MatchError);
  });

  it("deriveMatch does not mutate the store", () => {
    const g = fullMatch(2);
    const before = [...g.store.entries.keys()];
    deriveMatch(g.store, g.matchId);
    expect([...g.store.entries.keys()]).toEqual(before);
  });
});

describe("slice 5 on top of 1..4: real keys, signed entries, tampering, merge", () => {
  const g = fullMatch(3);

  it("scores match an independent seed derivation (raw noble over hand-encoded preimage) and replay", () => {
    const v = deriveMatch(g.store, g.matchId);
    for (let r = 0; r < 3; r++) {
      const pre: Value = r === 0 ? { match: g.matchId, round: 0 } : { match: g.matchId, round: r, prev: [alice, bob].sort((x, y) => (x.id < y.id ? -1 : 1)).map((p) => firstId(g, p === alice ? "alice" : "bob", r - 1)) };
      const seed = new DataView(sha256(encode(pre)).buffer).getUint32(0, false);
      for (const [i, who] of (["alice", "bob"] as const).entries()) {
        expect(v.scores[r]![i]).toBe(replay(seed, bodyOf(g, firstId(g, who, r)).inputs).score);
      }
    }
  });

  it("a body edited without re-signing is caught by core and its run drops out of the match", () => {
    const victim = g.store.entries.get(firstId(g, "bob", 1))!;
    const forged: Entry = { ...victim, body: encodeRunBody({ ...parseRunBody(victim.body), score: 99999 }) };
    const v = deriveMatch(withEntry(g.store, forged), g.matchId);
    expect(v.evidence.some((e) => e.type === "bad-id" || e.type === "bad-signature")).toBe(true);
    expect(v.runs.find((r) => r.id === victim.id)).toBeUndefined();
    expect(v.scores[1]![1]).toBeNull();
    expect(v.openRound).toBe(1);
  });

  it("two different runs at the same (author, seq) raise equivocation, name the cheater, and count deterministically", () => {
    const base = play(newMatch(), "alice", 0);
    const honest = play(base, "bob", 0);
    // bob forks: a second round 0 run at the same seq 0 with a different body.
    const fork = forgeAtSeq0(honest);
    const v = deriveMatch(fork.store, fork.matchId);
    expect(v.evidence.some((e) => e.type === "equivocation" && e.author === bob.id)).toBe(true);
    expect(v.cheaters).toEqual([bob.id]);
    const bobRuns = v.runs.filter((r) => r.author === bob.id);
    expect(bobRuns).toHaveLength(2);
    expect(bobRuns.filter((r) => r.counted)).toHaveLength(1);
    const lowest = [...bobRuns].sort((a, b) => (a.id < b.id ? -1 : 1))[0]!;
    expect(bobRuns.find((r) => r.counted)!.id).toBe(lowest.id);
  });

  it("a match derived from a store passed through core merge equals the original view", () => {
    const entries = [...g.store.entries.values()];
    const half = Math.floor(entries.length / 2);
    const a = storeOf(entries.slice(0, half));
    const b = storeOf(entries.slice(half - 1));
    expect(deriveMatch(merge(a, b).store, g.matchId)).toEqual(deriveMatch(g.store, g.matchId));
    expect(verifyStore(merge(a, b).store)).toEqual([]);
  });

  it("deriveMatch is the same for any merge order of the same entries", () => {
    const entries = [...g.store.entries.values()];
    const reference = deriveMatch(g.store, g.matchId);
    fc.assert(
      fc.property(fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }), fc.nat(entries.length), (shuffled, cut) => {
        const cache = boundedMemo<boolean>(1000);
        expect(deriveMatch(storeOf(shuffled), g.matchId, cache)).toEqual(reference);
        const a = storeOf(shuffled.slice(0, cut));
        const b = storeOf(shuffled.slice(Math.max(0, cut - 2)));
        expect(deriveMatch(merge(a, b).store, g.matchId, cache)).toEqual(reference);
        expect(deriveMatch(merge(b, a).store, g.matchId)).toEqual(reference);
      }),
      { numRuns: runs(40) },
    );
  });

  it("any subset of the chain either derives a self-consistent view or throws MatchError", () => {
    const entries = [...g.store.entries.values()];
    fc.assert(
      fc.property(fc.shuffledSubarray(entries), (subset) => {
        try {
          const v = deriveMatch(storeOf(subset), g.matchId);
          expect(v.openRound).toBeLessThanOrEqual(3);
          expect(v.totals[0]).toBe(v.scores.reduce((s, r) => s + (r[0] ?? 0), 0));
          expect(v.totals[1]).toBe(v.scores.reduce((s, r) => s + (r[1] ?? 0), 0));
          for (const r of v.runs) if (r.flag !== "ok") expect(r.score).toBe(0);
        } catch (e) {
          expect(e).toBeInstanceOf(MatchError);
        }
      }),
      { numRuns: runs(60) },
    );
  });

  it("a verify cache does not change the result", () => {
    const cache = boundedMemo<boolean>(1000);
    expect(deriveMatch(g.store, g.matchId, cache)).toEqual(deriveMatch(g.store, g.matchId));
    expect(deriveMatch(g.store, g.matchId, cache)).toEqual(deriveMatch(g.store, g.matchId));
  });

  it("seeds from deriveMatch's view agree with seedFor over the harness's records for every round", () => {
    const v = deriveMatch(g.store, g.matchId);
    for (let r = 1; r < 3; r++) {
      const seed = seedFor(g.matchId, r, [{ author: alice.id, id: firstId(g, "alice", r - 1) }, { author: bob.id, id: firstId(g, "bob", r - 1) }]);
      expect(seed).toBe(seedFrom(g, r));
      expect(v.runs.filter((x) => x.round === r).every((x) => x.flag === "ok")).toBe(true);
    }
  });
});

/** Bob's honest seq-0 run is already in `g`; add a second, different entry with seq 0 by building it off an empty chain. */
function forgeAtSeq0(g: Game): Game {
  const without: Game = { ...g, store: storeOf([...g.store.entries.values()].filter((e) => e.author !== bob.id)) };
  const alt = forge(without, "bob", runBodyFor(g.matchId, 0, seedFrom(g, 0), [[250, 4]]));
  const bobAlt = chainOf(alt.store, bob.id)[0]!;
  return { ...g, store: withEntry(g.store, bobAlt) };
}
