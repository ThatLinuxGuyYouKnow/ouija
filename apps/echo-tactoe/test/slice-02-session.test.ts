import { describe, it, expect } from "vitest";
import { acousticPair, AcousticTransport, loopback, type Transport } from "@ouija/transports";
import { Session, type GameView } from "../src/index.js";

const opts = (ids: number[]) => ({ newGameId: () => ids.shift() ?? 7, retryMs: 20, maxRetries: 6 });

const until = async (pred: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

async function game(a: Session, b: Session, cells: number[]) {
  // a is host (X), b is joiner (O). cells alternate X, O, X...
  b.join();
  a.host();
  await until(() => a.state.phase === "playing" && b.state.phase === "playing");
  for (let i = 0; i < cells.length; i++) {
    const mover = i % 2 === 0 ? a : b;
    const other = i % 2 === 0 ? b : a;
    await until(() => mover.state.turn === mover.state.me && !mover.state.unconfirmed);
    expect(mover.play(cells[i]!)).toBe(true);
    await until(() => other.state.board[cells[i]!] !== null && !mover.state.unconfirmed);
  }
}

describe("slice 2: session over a Transport", () => {
  it("host is X, joiner is O, and a full game ends in agreement on both sides (loopback)", async () => {
    const [ta, tb] = loopback();
    const a = new Session(ta, opts([5]));
    const b = new Session(tb, opts([]));
    await game(a, b, [0, 3, 1, 4, 2]);
    expect(a.state.outcome).toBe("X");
    expect(b.state.outcome).toBe("X");
    expect(a.state.board).toEqual(b.state.board);
    expect(a.state.line).toEqual([0, 1, 2]);
    await a.close();
    await b.close();
  });

  it("refuses a move out of turn, on a taken cell, or before a game exists", async () => {
    const [ta, tb] = loopback();
    const a = new Session(ta, opts([5]));
    const b = new Session(tb, opts([]));
    expect(a.play(0)).toBe(false);
    b.join();
    a.host();
    await until(() => a.state.phase === "playing" && b.state.phase === "playing");
    expect(b.play(0)).toBe(false); // O may not open
    expect(a.play(4)).toBe(true);
    expect(a.play(0)).toBe(false); // already moved, awaiting O
    await until(() => b.state.board[4] === "X");
    expect(b.play(4)).toBe(false); // taken
    await a.close();
    await b.close();
  });

  it("a lost message is repeated until heard, and a repeated message is applied once", async () => {
    const sent: number[] = [];
    const [ta, tb] = loopback();
    let n = 0;
    const lossy: Transport = {
      ...ta,
      send: async (f) => {
        sent.push(f.payload[0]!);
        if (n++ % 2 === 0) return; // drop every other message sent by a
        return ta.send(f);
      },
      receive: () => ta.receive(),
      close: () => ta.close(),
    };
    const a = new Session(lossy, opts([9]));
    const b = new Session(tb, opts([]));
    await game(a, b, [4, 0, 8]);
    expect(b.state.board.filter((c) => c === "X").length).toBe(2);
    expect(a.state.board).toEqual(b.state.board);
    expect(sent.length).toBeGreaterThan(3);
    await a.close();
    await b.close();
  });

  it("reports an error instead of hanging when the other phone never answers", async () => {
    const [ta, tb] = loopback();
    const a = new Session(ta, { newGameId: () => 3, retryMs: 5, maxRetries: 3 });
    a.host();
    await until(() => a.state.error !== null);
    expect(a.state.phase).toBe("inviting");
    await a.close();
    await tb.close();
  });
});

describe("slice 2 on top of acoustic transport (slice 8 of transports)", () => {
  it("two phones play a full game as sound through the real modem, with 1 of every 3 sounds lost", async () => {
    let plays = 0;
    const [x, y] = acousticPair({ channel: (s) => (plays++ % 3 === 1 ? new Float32Array(s.length) : s) });
    const a = new Session(new AcousticTransport(x), { newGameId: () => 42, retryMs: 400, maxRetries: 8 });
    const b = new Session(new AcousticTransport(y), { newGameId: () => 0, retryMs: 400, maxRetries: 8 });
    const views: GameView[] = [];
    b.onChange((v) => views.push(v));
    await game(a, b, [4, 0, 8, 2, 0 + 6]);
    // 4(X) 0(O) 8(X) 2(O) 6(X): X holds 4,8,6 -> line 2,4,6 is blocked by O at 2; no win yet
    expect(a.state.board).toEqual(b.state.board);
    expect(views.some((v) => v.phase === "playing")).toBe(true);
    await a.close();
    await b.close();
  }, 120000);
});
