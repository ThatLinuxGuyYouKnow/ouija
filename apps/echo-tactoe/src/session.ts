/**
 * A two-player game over any `Transport`. Turn-based, so only one device
 * speaks at a time (the acoustic channel is half duplex).
 *
 * Messages are 2-4 byte frame payloads, msgId "tt":
 *   INVITE(gid)  host -> everyone listening      ACCEPT(gid)    joiner -> host
 *   MOVE(gid, seq, cell)                         ACK(gid, seq)
 * INVITE and MOVE are resent until answered, because sound gets lost. A
 * resent message that was already handled is acknowledged again, not
 * applied twice. The host is X and moves first.
 */
import type { Frame, Transport } from "@ouija/transports";
import { applyMove, emptyBoard, outcome, turnAfter, winningLine, type Board, type Mark, type Outcome } from "./game.js";

const INVITE = 1;
const ACCEPT = 2;
const MOVE = 3;
const ACK = 4;
export const MSG_ID = "tt";

export type Phase = "idle" | "inviting" | "listening" | "playing" | "over";

export interface GameView {
  phase: Phase;
  me: Mark | null;
  board: Board;
  turn: Mark;
  outcome: Outcome;
  line: readonly [number, number, number] | null;
  /** My last move is still waiting for the other phone to confirm it heard it. */
  unconfirmed: boolean;
  /** Set when the other phone stopped answering. */
  error: string | null;
  /** Last message heard or spoken, for the UI log. */
  lastHeard: string | null;
}

export interface SessionOptions {
  /** Random 1..255 game id. Injected so tests are deterministic. */
  newGameId: () => number;
  /** Milliseconds to wait for an answer before repeating a message. */
  retryMs: number;
  /** Repeats before giving up. */
  maxRetries: number;
}

const msg = (...bytes: number[]): Frame => ({ msgId: MSG_ID, index: 0, total: 1, payload: Uint8Array.from(bytes) });

export class Session {
  private view: GameView = {
    phase: "idle", me: null, board: emptyBoard(), turn: "X", outcome: null, line: null,
    unconfirmed: false, error: null, lastHeard: null,
  };
  private gid = 0;
  private moves = 0;
  private pending: Frame | null = null;
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(v: GameView) => void>();
  private closed = false;

  constructor(private readonly transport: Transport, private readonly opts: SessionOptions) {
    void this.listen();
  }

  get state(): GameView {
    return this.view;
  }

  onChange(cb: (v: GameView) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Start (or restart) a game as X and keep inviting until someone answers. */
  host(): void {
    this.gid = this.opts.newGameId();
    this.moves = 0;
    this.set({ phase: "inviting", me: "X", board: emptyBoard(), turn: "X", outcome: null, line: null, unconfirmed: false, error: null });
    this.speak(msg(INVITE, this.gid), true);
  }

  /** Wait for a host's invitation; play as O. */
  join(): void {
    this.cancelRetry();
    this.pending = null;
    this.set({ phase: "listening", me: "O", board: emptyBoard(), turn: "X", outcome: null, line: null, unconfirmed: false, error: null });
  }

  /** Play `cell` if it is my turn and legal. Returns whether the move was accepted. */
  play(cell: number): boolean {
    const v = this.view;
    if (v.phase !== "playing" || v.me !== v.turn || v.unconfirmed) return false;
    const board = applyMove(v.board, cell, v.me);
    if (!board) return false;
    const seq = this.moves++;
    this.applied(board, "me " + cell);
    this.set({ unconfirmed: true });
    this.speak(msg(MOVE, this.gid, seq, cell), true);
    return true;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.cancelRetry();
    await this.transport.close();
  }

  private applied(board: Board, heard: string): void {
    const out = outcome(board);
    this.set({
      board, turn: turnAfter(this.moves), outcome: out, line: winningLine(board), lastHeard: heard,
      phase: out ? "over" : "playing",
    });
  }

  private set(patch: Partial<GameView>): void {
    this.view = { ...this.view, ...patch };
    for (const cb of this.listeners) cb(this.view);
  }

  private cancelRetry(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Send `f`. With `retry`, repeat it until `answered()` clears `pending`. */
  private speak(f: Frame, retry: boolean): void {
    if (retry) {
      this.pending = f;
      this.retries = 0;
    }
    this.transmit(f);
  }

  private transmit(f: Frame): void {
    this.cancelRetry();
    this.transport.send(f).then(
      () => {
        if (this.closed || this.pending !== f) return;
        this.timer = setTimeout(() => {
          if (this.pending !== f || this.closed) return;
          if (++this.retries > this.opts.maxRetries) {
            this.pending = null;
            this.set({ error: "The other phone stopped answering. Move closer and turn the volume up." });
            return;
          }
          this.transmit(f);
        }, this.opts.retryMs);
      },
      () => {},
    );
  }

  private answered(): void {
    this.pending = null;
    this.cancelRetry();
  }

  private async listen(): Promise<void> {
    try {
      for await (const f of this.transport.receive()) {
        if (f.msgId === MSG_ID) this.hear(f.payload);
      }
    } catch {
      /* transport closed */
    }
  }

  private hear(p: Uint8Array): void {
    const [type, gid, seq, cell] = p;
    const v = this.view;
    if (type === INVITE && p.length === 2 && gid) {
      if (v.phase === "listening" || v.phase === "over" || (v.phase === "playing" && gid === this.gid)) {
        if (gid !== this.gid) {
          this.gid = gid;
          this.moves = 0;
          this.answered();
          this.set({ phase: "playing", me: "O", board: emptyBoard(), turn: "X", outcome: null, line: null, unconfirmed: false, error: null, lastHeard: "invite" });
        }
        this.speak(msg(ACCEPT, gid), false);
      }
    } else if (type === ACCEPT && p.length === 2 && v.phase === "inviting" && gid === this.gid) {
      this.answered();
      this.set({ phase: "playing", lastHeard: "accepted" });
    } else if (type === MOVE && p.length === 4 && gid === this.gid && seq !== undefined && cell !== undefined) {
      if (v.phase === "inviting") return;
      if (seq < this.moves) {
        this.speak(msg(ACK, this.gid, seq), false); // already applied: my ACK was lost
      } else if (seq === this.moves && v.phase === "playing" && v.turn !== v.me && v.me) {
        const board = applyMove(v.board, cell, v.turn);
        if (!board) return;
        this.moves++;
        this.applied(board, "them " + cell);
        this.speak(msg(ACK, this.gid, seq), false);
      }
    } else if (type === ACK && p.length === 3 && gid === this.gid && seq === this.moves - 1 && this.pending) {
      this.answered();
      this.set({ unconfirmed: false });
    }
  }
}
