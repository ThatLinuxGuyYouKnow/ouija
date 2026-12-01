/**
 * Canvas renderer. Pure drawing: reads a sim `State` and issues draw calls.
 * It decides nothing about the game. The canvas is the sim grid (W x H) scaled
 * by an integer factor chosen by the caller via ctx.scale or the canvas size.
 */
import { COLS, CELL_H, CELL_W, H, INV_H, INV_W, PLAYER_H, PLAYER_W, PLAYER_Y, ROWS, W, type State } from "../sim/sim.js";

/** The slice of CanvasRenderingContext2D we use, so tests can pass a recorder. */
export interface CanvasLike {
  fillStyle: string;
  globalAlpha: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
}

export interface Palette {
  readonly bg: string;
  readonly invader: string;
  readonly player: string;
  readonly shot: string;
  readonly bomb: string;
  readonly text: string;
}

export const DRACULA: Palette = {
  bg: "#15101c",
  invader: "#bd93f9",
  player: "#50fa7b",
  shot: "#f8f8f2",
  bomb: "#ff5555",
  text: "#f8f8f2",
};

function rect(ctx: CanvasLike, color: string, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

/** Draws the playfield, without background or HUD. Used for live play and for ghosts. */
export function drawActors(ctx: CanvasLike, s: State, p: Palette = DRACULA): void {
  for (let row = 0; row < ROWS; row++)
    for (let col = 0; col < COLS; col++)
      if (((s.alive >>> (row * COLS + col)) & 1) === 1)
        rect(ctx, p.invader, s.fx + col * CELL_W, s.fy + row * CELL_H, INV_W, INV_H);
  rect(ctx, p.player, s.px, PLAYER_Y, PLAYER_W, PLAYER_H);
  if (s.shot.length === 2) rect(ctx, p.shot, s.shot[0]!, s.shot[1]!, 1, 4);
  for (const b of s.bombs) rect(ctx, p.bomb, b[0]!, b[1]!, 1, 4);
}

/** One full frame: background, actors, then score and lives. */
export function drawFrame(ctx: CanvasLike, s: State, p: Palette = DRACULA): void {
  ctx.globalAlpha = 1;
  rect(ctx, p.bg, 0, 0, W, H);
  drawActors(ctx, s, p);
  ctx.fillStyle = p.text;
  ctx.fillText(`${s.score}`, 2, 8);
  for (let i = 0; i < s.lives; i++) rect(ctx, p.player, W - 10 * (i + 1), 2, PLAYER_W, 3);
}
