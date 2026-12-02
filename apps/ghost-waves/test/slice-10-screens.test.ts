import { describe, expect, it } from "vitest";
import { chainOf, headOf, storeOf, type Entry } from "@ouija/core";
import {
  appendRun, deriveMatch, describeEvidence, matchIds, nextAction, opponentHead, parseRunBody, resultModel, runBodyFor, sealMatch, short,
} from "../src/index.js";
import { alice, bob, carol, forge, fullMatch, newMatch, play, seedFrom, withEntry, type Game } from "./helpers.js";

/** Bob's honest seq-0 run is in `g`; add a different entry at the same (author, seq) built off an empty chain. */
function forkBob(g: Game): Game {
  const without: Game = { ...g, store: storeOf([...g.store.entries.values()].filter((e) => e.author !== bob.id)) };
  const alt = forge(without, "bob", runBodyFor(g.matchId, 0, seedFrom(g, 0), [[250, 4]]));
  return { ...g, store: withEntry(g.store, chainOf(alt.store, bob.id)[0]!) };
}

describe("slice 10: screen models", () => {
  it("matchIds lists match entries only, and ignores a match entry with a bad body", () => {
    const g = newMatch(2);
    expect(matchIds(g.store)).toEqual([g.matchId]);
    const junk: Entry = { ...[...g.store.entries.values()][0]!, kind: "match", body: new Uint8Array([1, 2, 3]), id: "ab".repeat(32) };
    expect(matchIds(withEntry(g.store, junk))).toEqual([g.matchId]);
  });

  it("nextAction walks a match through play, wait, seal and done", () => {
    let g = newMatch(1);
    const view = () => deriveMatch(g.store, g.matchId);
    expect(nextAction(view(), alice.id)).toEqual({ kind: "play", round: 0 });
    expect(nextAction(view(), bob.id)).toEqual({ kind: "play", round: 0 });
    g = play(g, "alice", 0);
    expect(nextAction(view(), alice.id)).toEqual({ kind: "wait", round: 0 });
    expect(nextAction(view(), bob.id)).toEqual({ kind: "play", round: 0 });
    g = play(g, "bob", 0);
    expect(nextAction(view(), alice.id)).toEqual({ kind: "seal" });
    expect(nextAction(view(), carol.id)).toEqual({ kind: "spectate" });
    g = { ...g, store: sealMatch(g.store, alice, g.matchId, { wall: 9, counter: 0 }).store };
    expect(nextAction(view(), alice.id)).toEqual({ kind: "done" });
    expect(nextAction(view(), bob.id)).toEqual({ kind: "seal" });
  });

  it("a third player cannot play once the guest slot is taken", () => {
    const g = play(play(newMatch(1), "alice", 0), "bob", 0);
    expect(nextAction(deriveMatch(g.store, g.matchId), carol.id)).toEqual({ kind: "spectate" });
  });

  it("resultModel shows each side's scores from that side's point of view", () => {
    const g = fullMatch(3);
    const v = deriveMatch(g.store, g.matchId);
    const a = resultModel(g.store, g.matchId, alice.id);
    const b = resultModel(g.store, g.matchId, bob.id);
    expect(a.rows.map((r) => [r.mine, r.theirs])).toEqual(v.scores.map((s) => [s[0], s[1]]));
    expect(b.rows.map((r) => [r.mine, r.theirs])).toEqual(v.scores.map((s) => [s[1], s[0]]));
    expect(a.totals).toEqual({ mine: v.totals[0], theirs: v.totals[1] });
    expect(b.totals).toEqual({ mine: v.totals[1], theirs: v.totals[0] });
    expect(a.winner === "me").toBe(b.winner === "them");
    expect(a.cheaters).toEqual([]);
    expect(a.evidence).toEqual([]);
  });

  it("resultModel reports seals per side", () => {
    let g = fullMatch(1);
    expect(resultModel(g.store, g.matchId, alice.id).sealed).toEqual({ mine: false, theirs: false });
    g = { ...g, store: sealMatch(g.store, bob, g.matchId, { wall: 9, counter: 0 }).store };
    expect(resultModel(g.store, g.matchId, bob.id).sealed).toEqual({ mine: true, theirs: false });
    expect(resultModel(g.store, g.matchId, alice.id).sealed).toEqual({ mine: false, theirs: true });
  });

  it("a lying score shows as an illegal-run flag with its reason, on the right side", () => {
    let g = play(newMatch(1), "alice", 0);
    const honest = runBodyFor(g.matchId, 0, seedFrom(g, 0), [[30, 4]]);
    g = forge(g, "bob", { ...honest, score: honest.score + 100 });
    const m = resultModel(g.store, g.matchId, alice.id);
    expect(m.rows[0]!.flags).toEqual([{ who: "them", flag: "illegal-run", reason: "score does not match replay" }]);
    expect(m.rows[0]!.theirs).toBe(0);
  });

  it("a second run for the same round shows as retry", () => {
    let g = play(newMatch(1), "alice", 0);
    g = play(g, "alice", 0, [[10, 0]]);
    expect(resultModel(g.store, g.matchId, alice.id).rows[0]!.flags.map((f) => [f.who, f.flag])).toEqual([["me", "retry"]]);
  });

  it("equivocation produces a cheater model naming the author and both entries", () => {
    const g = forkBob(play(play(newMatch(1), "alice", 0), "bob", 0));
    const m = resultModel(g.store, g.matchId, alice.id);
    expect(m.cheaters).toHaveLength(1);
    const c = m.cheaters[0]!;
    expect(c.author).toBe(bob.id);
    expect(c.entries).toHaveLength(2);
    expect(new Set(c.entries.map((e) => e.id)).size).toBe(2);
    expect(c.entries.every((e) => e.author === bob.id && e.seq === c.seq && e.kind === "run")).toBe(true);
    const bodies = c.entries.map((e) => parseRunBody(g.store.entries.get(e.id)!.body));
    expect(c.entries.map((e) => e.score)).toEqual(bodies.map((x) => x.score));
    expect(c.entries.map((e) => e.round)).toEqual(bodies.map((x) => x.round));
    expect(m.evidence.some((e) => e.type === "equivocation" && e.text.startsWith("CHEATER"))).toBe(true);
  });

  it("every evidence type has a plain sentence that names the short id", () => {
    const id = "ab".repeat(32);
    const lines = [
      describeEvidence({ type: "equivocation", author: id, seq: 2, ids: [id, id] }),
      describeEvidence({ type: "broken-link", id }),
      describeEvidence({ type: "bad-signature", id }),
      describeEvidence({ type: "bad-id", id }),
      describeEvidence({ type: "contradicts-checkpoint", author: id, checkpoint: id, head: id }),
    ];
    expect(lines.map((l) => l.type)).toEqual(["equivocation", "broken-link", "bad-signature", "bad-id", "contradicts-checkpoint"]);
    expect(lines.every((l) => l.text.includes(short(id)))).toBe(true);
  });

  it("opponentHead points at the other player's newest entry, or nothing before they have one", () => {
    let g = newMatch(1);
    expect(opponentHead(g.store, deriveMatch(g.store, g.matchId), bob.id)).toEqual({ [alice.id]: headOf(g.store, alice.id)!.id });
    g = play(g, "bob", 0);
    expect(opponentHead(g.store, deriveMatch(g.store, g.matchId), alice.id)).toEqual({ [bob.id]: headOf(g.store, bob.id)!.id });
  });
});

describe("slice 10 screens on top of 1..9", () => {
  it("rewriting a run after sealing shows up in the model as a rewrite-of-history line", () => {
    let g = fullMatch(1);
    g = { ...g, store: sealMatch(g.store, alice, g.matchId, { wall: 9, counter: 0 }).store };
    // Bob forks his chain after Alice's checkpoint covered his head.
    const fork = forkBob({ ...g, store: g.store });
    const m = resultModel(fork.store, fork.matchId, alice.id);
    expect(m.evidence.length).toBeGreaterThan(0);
    expect(m.cheaters.some((c) => c.author === bob.id)).toBe(true);
  });

  it("model output is plain data: it survives a JSON round trip unchanged", () => {
    const g = fullMatch(2);
    const m = resultModel(g.store, g.matchId, bob.id);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });

  it("appendRun with opponentHead deps keeps the match view identical to the harness's", () => {
    const g = play(newMatch(1), "alice", 0);
    const v = deriveMatch(g.store, g.matchId);
    const body = runBodyFor(g.matchId, 0, seedFrom(g, 0), [[20, 4]]);
    const out = appendRun(g.store, bob, body, { wall: 5, counter: 0 }, opponentHead(g.store, v, bob.id));
    expect(deriveMatch(out.store, g.matchId).scores[0]![1]).toBe(body.score);
  });
});
