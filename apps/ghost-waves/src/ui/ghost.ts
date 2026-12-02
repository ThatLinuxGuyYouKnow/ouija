/**
 * Ghosts: the opponent's signed run, replayed tick by tick beside your own.
 * Frames come from the sim itself, so a ghost can never disagree with the
 * score the match derived from the same log.
 */
import type { Hex, Store } from "@ouija/core";
import { parseRunBody } from "../match/entries.js";
import type { MatchView } from "../match/derive.js";
import { checkRuns, rleDecode, type Runs } from "../sim/inputs.js";
import { PLAYER_H, PLAYER_W, PLAYER_Y, initialState, step, type State } from "../sim/sim.js";
import type { CanvasLike } from "./render.js";

export const GHOST_COLOR = "#8be9fd";
export const GHOST_ALPHA = 0.4;

/** `frames[t]` is the state after t ticks, so frames[0] is the initial state. Throws like `replay` on a bad log. */
export function ghostFrames(seed: number, inputs: Runs): State[] {
  checkRuns(inputs);
  const frames = [initialState(seed)];
  for (const mask of rleDecode(inputs)) frames.push(step(frames[frames.length - 1]!, mask));
  return frames;
}

/** The frame at `tick`; after the run ends the ghost stays on its last frame. */
export function ghostAt(frames: readonly State[], tick: number): State {
  return frames[Math.min(Math.max(0, tick), frames.length - 1)]!;
}

export interface Ghost {
  /** Round the ghost's run was played in. */
  readonly round: number;
  readonly author: Hex;
  readonly frames: readonly State[];
}

/**
 * Picks the ghost for `round`: the opponent's counted, legal run for this round if it has been
 * imported, else their run for the round before. null when there is nothing to show.
 */
export function pickGhost(store: Store, view: MatchView, me: Hex, round: number): Ghost | null {
  const opponent = me === view.host ? view.guest : me === view.guest ? view.host : null;
  if (opponent === null) return null;
  for (const r of [round, round - 1]) {
    if (r < 0 || r >= view.rounds) continue;
    const seed = view.seeds[r];
    const run = view.runs.find((x) => x.author === opponent && x.round === r && x.counted && x.flag === "ok");
    const entry = run && store.entries.get(run.id);
    if (seed == null || !entry) continue;
    return { round: r, author: opponent, frames: ghostFrames(seed, parseRunBody(entry.body).inputs) };
  }
  return null;
}

/** Translucent ship and shot only. Restores globalAlpha. */
export function drawGhost(ctx: CanvasLike, s: State): void {
  const before = ctx.globalAlpha;
  ctx.globalAlpha = GHOST_ALPHA;
  ctx.fillStyle = GHOST_COLOR;
  ctx.fillRect(s.px, PLAYER_Y, PLAYER_W, PLAYER_H);
  if (s.shot.length === 2) ctx.fillRect(s.shot[0]!, s.shot[1]!, 1, 4);
  ctx.globalAlpha = before;
}
