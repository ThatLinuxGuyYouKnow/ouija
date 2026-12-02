import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  GHOST_ALPHA, RUN_KIND, GHOST_COLOR, PLAYER_W, PLAYER_Y, SimError, deriveMatch, drawGhost, ghostAt, ghostFrames, hashState, initialState,
  parseRunBody, pickGhost, replay, rleDecode, rleEncode, runBodyFor, totalTicks, type CanvasLike,
} from "../src/index.js";
import { runs } from "./config.js";
import { alice, bob, botLog, carol, forge, newMatch, play, seedFrom } from "./helpers.js";

const seeds = fc.integer({ min: 0, max: 2 ** 32 - 1 });

function recorder() {
  const calls: { color: string; alpha: number; x: number; y: number; w: number; h: number }[] = [];
  const ctx: CanvasLike = {
    fillStyle: "",
    globalAlpha: 1,
    fillText() {},
    fillRect(x, y, w, h) {
      calls.push({ color: ctx.fillStyle, alpha: ctx.globalAlpha, x, y, w, h });
    },
  };
  return { ctx, calls };
}

describe("slice 9: ghost frames", () => {
  it("frame 0 is the initial state and there is one frame per tick", () => {
    const log = botLog(7, 1, 120);
    const f = ghostFrames(7, log);
    expect(f[0]).toEqual(initialState(7));
    expect(f).toHaveLength(totalTicks(log) + 1);
  });

  it("an empty log gives just the initial state", () => {
    expect(ghostFrames(3, [])).toEqual([initialState(3)]);
  });

  it("ghostAt clamps before the start and after the end", () => {
    const f = ghostFrames(7, botLog(7, 1, 50));
    expect(ghostAt(f, -5)).toBe(f[0]);
    expect(ghostAt(f, 10_000)).toBe(f[f.length - 1]);
    expect(ghostAt(f, 3)).toBe(f[3]);
  });

  it("rejects input after the wave ended, like replay", () => {
    expect(() => ghostFrames(1, [[1800, 0], [1, 0]])).toThrow();
    expect(() => ghostFrames(1, [[1, 9]])).toThrow();
  });

  it("drawGhost paints a translucent ship at the state's position and restores alpha", () => {
    const { ctx, calls } = recorder();
    ctx.globalAlpha = 0.9;
    drawGhost(ctx, { ...initialState(1), px: 30, shot: [34, 80] });
    expect(ctx.globalAlpha).toBe(0.9);
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.alpha === GHOST_ALPHA && c.color === GHOST_COLOR)).toBe(true);
    expect(calls[0]).toMatchObject({ x: 30, y: PLAYER_Y, w: PLAYER_W });
    expect(calls[1]).toMatchObject({ x: 34, y: 80 });
  });

  it("drawGhost draws no invaders or bombs", () => {
    const { ctx, calls } = recorder();
    drawGhost(ctx, { ...initialState(1), bombs: [[1, 1]] });
    expect(calls).toHaveLength(1);
  });
});

describe("slice 9 on top of 1..8", () => {
  it("frame t equals an independent replay of the first t ticks of the log", () => {
    fc.assert(
      fc.property(seeds, fc.integer({ min: 0, max: 99 }), (seed, p) => {
        const log = botLog(seed, p, 150);
        const masks = rleDecode(log);
        const f = ghostFrames(seed, log);
        for (const t of [0, 1, masks.length >> 1, masks.length]) {
          expect(f[t]).toEqual(replay(seed, rleEncode(masks.slice(0, t))).state);
        }
      }),
      { numRuns: runs(40) },
    );
  });

  it("the last frame hashes to replay's stateHash and carries its score", () => {
    const log = botLog(11, 4, 600);
    const f = ghostFrames(11, log);
    const r = replay(11, log);
    expect(hashState(f[f.length - 1]!)).toBe(r.stateHash);
    expect(f[f.length - 1]!.score).toBe(r.score);
  });

  it("every ghost frame is a pure function of seed and inputs: two derivations agree", () => {
    const log = botLog(5, 2, 200);
    expect(ghostFrames(5, log)).toEqual(ghostFrames(5, log));
  });

  it("pickGhost: nothing before the opponent has played", () => {
    const g = newMatch(3);
    expect(pickGhost(g.store, deriveMatch(g.store, g.matchId), alice.id, 0)).toBeNull();
  });

  it("pickGhost: the opponent's run for the same round when it is imported", () => {
    let g = newMatch(3);
    g = play(g, "alice", 0);
    const v = deriveMatch(g.store, g.matchId);
    // Bob has not played yet (guest unknown) but is a would-be guest: he is not host, so no guest slot filled.
    expect(pickGhost(g.store, v, bob.id, 0)).toBeNull();
    g = play(g, "bob", 0);
    const v2 = deriveMatch(g.store, g.matchId);
    const ghost = pickGhost(g.store, v2, bob.id, 0)!;
    expect(ghost.round).toBe(0);
    expect(ghost.author).toBe(alice.id);
    expect(ghost.frames[ghost.frames.length - 1]!.score).toBe(v2.scores[0]![0]);
  });

  it("pickGhost: falls back to the previous round, and moves up once the new round's run arrives", () => {
    let g = newMatch(3);
    g = play(g, "alice", 0);
    g = play(g, "bob", 0);
    const before = pickGhost(g.store, deriveMatch(g.store, g.matchId), bob.id, 1)!;
    expect(before.round).toBe(0);
    g = play(g, "alice", 1);
    const v = deriveMatch(g.store, g.matchId);
    const after = pickGhost(g.store, v, bob.id, 1)!;
    expect(after.round).toBe(1);
    expect(after.frames[after.frames.length - 1]!.score).toBe(v.scores[1]![0]);
  });

  it("pickGhost works from the host's side too", () => {
    let g = newMatch(2);
    g = play(g, "alice", 0);
    g = play(g, "bob", 0);
    const v = deriveMatch(g.store, g.matchId);
    const ghost = pickGhost(g.store, v, alice.id, 0)!;
    expect(ghost.author).toBe(bob.id);
    expect(ghost.frames[ghost.frames.length - 1]!.score).toBe(v.scores[0]![1]);
  });

  it("pickGhost: a ghost is replayed from the signed entry's inputs on the derived seed", () => {
    let g = newMatch(2);
    g = play(g, "alice", 0);
    const seed = seedFrom(g, 0);
    const alRun = [...g.store.entries.values()].find((e) => e.author === alice.id && e.kind === RUN_KIND)!;
    const body = parseRunBody(alRun.body);
    g = play(g, "bob", 0);
    const ghost = pickGhost(g.store, deriveMatch(g.store, g.matchId), bob.id, 0)!;
    expect(ghost.frames).toEqual(ghostFrames(seed, body.inputs));
    expect(hashState(ghost.frames[ghost.frames.length - 1]!)).toBe(body.stateHash);
  });

  it("pickGhost: ignores an illegal run (lying score), and a retry never replaces the counted run", () => {
    let g = newMatch(2);
    g = play(g, "alice", 0);
    const seed = seedFrom(g, 0);
    const honest = runBodyFor(g.matchId, 0, seed, botLog(seed, 9));
    g = forge(g, "bob", { ...honest, score: honest.score + 500 });
    const lied = pickGhost(g.store, deriveMatch(g.store, g.matchId), alice.id, 0);
    expect(lied).toBeNull();

    let h = newMatch(2);
    h = play(h, "alice", 0);
    h = play(h, "bob", 0, botLog(seedFrom(h, 0), 1));
    const first = pickGhost(h.store, deriveMatch(h.store, h.matchId), alice.id, 0)!;
    h = play(h, "bob", 0, botLog(seedFrom(h, 0), 2, 50));
    const after = pickGhost(h.store, deriveMatch(h.store, h.matchId), alice.id, 0)!;
    expect(after.frames).toEqual(first.frames);
  });

  it("pickGhost: a bystander gets no ghost", () => {
    let g = newMatch(2);
    g = play(g, "alice", 0);
    g = play(g, "bob", 0);
    expect(pickGhost(g.store, deriveMatch(g.store, g.matchId), carol.id, 0)).toBeNull();
  });
});
