import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  CELL_H, CELL_W, DRACULA, FIRE, H, InputRecorder, LEFT, MAX_TICKS, PLAYER_Y, PLAYING, RIGHT, W,
  checkRuns, drawActors, drawFrame, initialState, keyBit, popcount, replay, rleDecode, rleEncode, step,
  type CanvasLike, type State,
} from "../src/index.js";
import { runs } from "./config.js";
import { botLog } from "./helpers.js";

type Call = { op: "rect"; color: string; x: number; y: number; w: number; h: number; alpha: number } | { op: "text"; color: string; text: string; x: number; y: number };

function fakeCanvas(): CanvasLike & { calls: Call[] } {
  const calls: Call[] = [];
  const ctx = {
    fillStyle: "#000",
    globalAlpha: 1,
    calls,
    fillRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: "rect", color: ctx.fillStyle, x, y, w, h, alpha: ctx.globalAlpha });
    },
    fillText(text: string, x: number, y: number) {
      calls.push({ op: "text", color: ctx.fillStyle, text, x, y });
    },
  };
  return ctx;
}

const rectsOf = (calls: Call[], color: string) => calls.filter((c): c is Extract<Call, { op: "rect" }> => c.op === "rect" && c.color === color);

function frame(s: State) {
  const ctx = fakeCanvas();
  drawFrame(ctx, s);
  return ctx.calls;
}

describe("slice 8: renderer", () => {
  it("draws the background first, covering the whole grid", () => {
    const calls = frame(initialState(1));
    expect(calls[0]).toMatchObject({ op: "rect", color: DRACULA.bg, x: 0, y: 0, w: W, h: H });
  });

  it("draws 32 invaders at hand-computed positions in the initial state", () => {
    const s = initialState(1);
    const inv = rectsOf(frame(s), DRACULA.invader);
    expect(inv).toHaveLength(32);
    expect(inv[0]).toMatchObject({ x: 20, y: 10, w: 8, h: 6 });
    expect(inv[31]).toMatchObject({ x: 20 + 7 * 16, y: 10 + 3 * 12 });
  });

  it("skips dead invaders", () => {
    const s: State = { ...initialState(1), alive: 0b101 };
    expect(rectsOf(frame(s), DRACULA.invader).map((r) => r.x)).toEqual([s.fx, s.fx + 2 * CELL_W]);
  });

  it("draws player, shot and bombs where the state says", () => {
    const s: State = { ...initialState(1), px: 40, shot: [44, 90], bombs: [[10, 20], [30, 50]] };
    const calls = frame(s);
    expect(rectsOf(calls, DRACULA.player)[0]).toMatchObject({ x: 40, y: PLAYER_Y });
    expect(rectsOf(calls, DRACULA.shot)).toMatchObject([{ x: 44, y: 90 }]);
    expect(rectsOf(calls, DRACULA.bomb)).toMatchObject([{ x: 10, y: 20 }, { x: 30, y: 50 }]);
  });

  it("draws score text and one life icon per life", () => {
    const s: State = { ...initialState(1), score: 120, lives: 2 };
    const calls = frame(s);
    expect(calls.find((c) => c.op === "text")).toMatchObject({ text: "120" });
    // player ship + 2 life icons
    expect(rectsOf(calls, DRACULA.player)).toHaveLength(3);
  });

  it("drawActors alone paints no background and no text", () => {
    const ctx = fakeCanvas();
    drawActors(ctx, initialState(1));
    expect(ctx.calls.some((c) => c.op === "text" || (c.op === "rect" && c.color === DRACULA.bg))).toBe(false);
  });

  it("resets globalAlpha so a ghost pass cannot leak into the live frame", () => {
    const ctx = fakeCanvas();
    ctx.globalAlpha = 0.3;
    drawFrame(ctx, initialState(1));
    expect(ctx.calls.every((c) => c.op !== "rect" || c.alpha === 1)).toBe(true);
  });

  it("does not mutate the state it draws", () => {
    const s = Object.freeze({ ...initialState(1), shot: Object.freeze([1, 2]), bombs: Object.freeze([]) }) as State;
    expect(() => frame(s)).not.toThrow();
  });
});

describe("slice 8: input capture", () => {
  it("maps keys to bits and ignores the rest", () => {
    expect(keyBit("ArrowLeft")).toBe(LEFT);
    expect(keyBit("KeyD")).toBe(RIGHT);
    expect(keyBit("Space")).toBe(FIRE);
    expect(keyBit("Enter")).toBe(0);
    expect(keyBit("constructor")).toBe(0);
    expect(keyBit("__proto__")).toBe(0);
  });

  it("holds a key until it is released", () => {
    const r = new InputRecorder();
    r.keyDown("ArrowLeft");
    expect([r.sample(), r.sample()]).toEqual([LEFT, LEFT]);
    r.keyUp("ArrowLeft");
    expect(r.sample()).toBe(0);
  });

  it("combines keys and on-screen buttons", () => {
    const r = new InputRecorder();
    r.keyDown("ArrowRight");
    r.press(FIRE, true);
    expect(r.sample()).toBe(RIGHT | FIRE);
    r.press(FIRE, false);
    expect(r.sample()).toBe(RIGHT);
  });

  it("ignores press() with a bit that is not a button", () => {
    const r = new InputRecorder();
    r.press(8, true);
    r.press(3, true);
    expect(r.sample()).toBe(0);
  });

  it("releaseAll clears stuck keys", () => {
    const r = new InputRecorder();
    r.keyDown("Space");
    r.releaseAll();
    expect(r.sample()).toBe(0);
  });

  it("stops recording at MAX_TICKS", () => {
    const r = new InputRecorder();
    for (let i = 0; i < MAX_TICKS + 50; i++) r.sample();
    expect(r.ticks).toBe(MAX_TICKS);
    checkRuns(r.runs());
  });

  it("runs() is the RLE of the sampled masks", () => {
    const r = new InputRecorder();
    r.keyDown("ArrowLeft");
    r.sample(); r.sample();
    r.keyUp("ArrowLeft");
    r.sample();
    expect(r.runs()).toEqual([[2, LEFT], [1, 0]]);
  });

  it("any event sequence records a log that passes checkRuns, and replays to the same masks", () => {
    const ev = fc.oneof(
      fc.constantFrom("ArrowLeft", "ArrowRight", "Space", "KeyA", "Enter").map((c) => ["down", c] as const),
      fc.constantFrom("ArrowLeft", "ArrowRight", "Space", "KeyA", "Enter").map((c) => ["up", c] as const),
      fc.constantFrom(LEFT, RIGHT, FIRE, 0, 9).chain((b) => fc.boolean().map((d) => ["btn", b, d] as const)),
      fc.constant(["tick"] as const),
      fc.constant(["blur"] as const),
    );
    fc.assert(
      fc.property(fc.array(ev, { maxLength: 200 }), (events) => {
        const r = new InputRecorder();
        const masks: number[] = [];
        for (const e of events) {
          if (e[0] === "down") r.keyDown(e[1]);
          else if (e[0] === "up") r.keyUp(e[1]);
          else if (e[0] === "btn") r.press(e[1], e[2]);
          else if (e[0] === "blur") r.releaseAll();
          else masks.push(r.sample());
        }
        expect(masks.every((m) => m >= 0 && m <= 7)).toBe(true);
        checkRuns(r.runs());
        expect(rleDecode(r.runs())).toEqual(masks);
      }),
      { numRuns: runs(200) },
    );
  });
});

describe("slice 8 on top of 1..7", () => {
  it("a recorded play session replays to the same state as stepping the masks directly", () => {
    const seed = 12345;
    const log = botLog(seed, 7, 500);
    const r = new InputRecorder();
    let live = initialState(seed);
    for (const m of rleDecode(log)) {
      // drive the recorder to produce mask m
      r.releaseAll();
      for (const b of [LEFT, RIGHT, FIRE]) if (m & b) r.press(b, true);
      const got = r.sample();
      expect(got).toBe(m);
      live = step(live, got);
    }
    expect(r.runs()).toEqual(rleEncode(rleDecode(log)));
    expect(replay(seed, r.runs()).state).toEqual(live);
  });

  it("headless render of every replayed frame: counts and bounds match the state", () => {
    const seed = 99;
    let s = initialState(seed);
    const masks = rleDecode(botLog(seed, 3, 600));
    for (const m of masks) {
      if (s.phase !== PLAYING) break;
      s = step(s, m);
      const calls = frame(s);
      expect(rectsOf(calls, DRACULA.invader)).toHaveLength(popcount(s.alive));
      expect(rectsOf(calls, DRACULA.bomb)).toHaveLength(s.bombs.length);
      expect(rectsOf(calls, DRACULA.shot)).toHaveLength(s.shot.length / 2);
      for (const c of calls) {
        if (c.op !== "rect" || c.color === DRACULA.bg) continue;
        expect(c.x).toBeGreaterThanOrEqual(0);
        expect(c.x + c.w).toBeLessThanOrEqual(W);
        expect(c.y).toBeGreaterThanOrEqual(0);
        expect(c.y).toBeLessThan(H);
      }
    }
  });

  it("same inputs and seed give identical draw calls; a different seed does not", () => {
    const log = botLog(5, 1, 300);
    const a = frame(replay(5, log).state);
    const b = frame(replay(5, log).state);
    expect(a).toEqual(b);
    const c = frame(replay(6, log).state);
    expect(c).not.toEqual(a);
  });

  it("formation rows sit on the CELL_H grid relative to fy", () => {
    const s = replay(1, [[20, 0]]).state;
    for (const r of rectsOf(frame(s), DRACULA.invader)) expect((r.y - s.fy) % CELL_H).toBe(0);
  });
});
