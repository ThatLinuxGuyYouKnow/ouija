/**
 * A reliable way to move a byte blob across a lossy, half-duplex `Transport`
 * (sound). The blob is cut into frames. The sender plays them all, then waits.
 * The listener answers with a bitmap of the frames it holds (an ack), as soon
 * as the last frame of a burst arrives, when the blob is complete, when it
 * hears a frame it already has, or after the channel has been quiet for
 * `idleMs`. The sender then replays only the frames the bitmap lacks. If no
 * ack comes (a dropped sound), the sender replays the last frame as a poll,
 * which makes the listener answer again.
 *
 * Blobs are numbered. A peer that starts sending blob n+1 has finished
 * receiving blob n, so that also counts as an ack. Speaks only `Transport`
 * frames: msgId = "d"|"e"|"a" + blob number ("e" marks the last frame of a
 * burst, "a" is an ack whose payload is the bitmap).
 */
import { frame, type Frame } from "@ouija/sync";
import { TransportClosedError, type Transport } from "@ouija/transports";

export interface LinkOptions {
  /** Payload bytes per frame. Smaller frames lose less when one sound is dropped. */
  payloadBytes: number;
  /** Listener: quiet time before it answers with what it has. */
  idleMs: number;
  /** Sender: how long to wait for an ack before polling. */
  ackWaitMs: number;
  /** Sender: consecutive unanswered waits before giving up. */
  maxPolls: number;
  /** Listener: give up on a blob after this long with nothing heard. */
  listenMs: number;
  /** Randomness for poll timing. Injected so tests are deterministic. */
  random: () => number;
  onProgress?: (p: LinkProgress) => void;
}

export type LinkProgress =
  | { type: "send"; blob: number; frames: number; total: number; round: number }
  | { type: "acked"; blob: number; have: number; total: number }
  | { type: "poll"; blob: number; polls: number }
  | { type: "receive"; blob: number; have: number; total: number }
  | { type: "sent"; blob: number; bytes: number; rounds: number }
  | { type: "received"; blob: number; bytes: number };

export class LinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkError";
  }
}

export const DEFAULT_LINK: LinkOptions = {
  payloadBytes: 96,
  idleMs: 2500,
  ackWaitMs: 6000,
  maxPolls: 6,
  listenMs: 90_000,
  random: Math.random,
};

const MAX_FRAMES = 1024;

interface Incoming {
  total: number;
  parts: Map<number, Uint8Array>;
  done: Uint8Array | null;
  idle: ReturnType<typeof setTimeout> | null;
}

const bitmapOf = (total: number, have: Iterable<number>): Uint8Array => {
  const b = new Uint8Array(Math.ceil(total / 8));
  for (const i of have) b[i >> 3]! |= 1 << (i & 7);
  return b;
};

export class SoundLink {
  private readonly o: LinkOptions;
  private readonly incoming = new Map<number, Incoming>();
  /** blob -> bitmap of frames the peer says it holds, and how many acks have arrived. */
  private readonly acks = new Map<number, { bitmap: Uint8Array; count: number }>();
  private waiters = new Set<() => void>();
  private closed = false;

  constructor(private readonly transport: Transport, options: Partial<LinkOptions> = {}) {
    this.o = { ...DEFAULT_LINK, ...options };
    void this.pump();
  }

  /** Forgets every blob heard or acknowledged so far. Call before starting a new sync on a link that has been used. */
  reset(): void {
    for (const s of this.incoming.values()) if (s.idle) clearTimeout(s.idle);
    this.incoming.clear();
    this.acks.clear();
    this.wake();
  }

  /** Stops timers. The caller still owns (and closes) the transport. */
  close(): void {
    this.closed = true;
    for (const s of this.incoming.values()) if (s.idle) clearTimeout(s.idle);
    this.wake();
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = new Set();
    for (const f of w) f();
  }

  /** Resolves true once `pred` holds, false after `ms` without it. */
  private async until(pred: () => boolean, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (!pred()) {
      if (this.closed) throw new TransportClosedError();
      const left = end - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        const t = setTimeout(done, left);
        const self = this;
        function done() {
          clearTimeout(t);
          self.waiters.delete(done);
          resolve();
        }
        this.waiters.add(done);
      });
    }
    return true;
  }

  private async pump(): Promise<void> {
    try {
      for await (const f of this.transport.receive()) this.hear(f);
    } catch {
      /* transport closed */
    }
  }

  private hear(f: Frame): void {
    const kind = f.msgId[0];
    const blob = Number(f.msgId.slice(1));
    if (!Number.isInteger(blob) || blob < 0) return;
    if (kind === "a") {
      const prev = this.acks.get(blob);
      const merged = new Uint8Array(Math.max(prev?.bitmap.length ?? 0, f.payload.length));
      merged.set(prev?.bitmap ?? []);
      f.payload.forEach((b, i) => (merged[i]! |= b));
      this.acks.set(blob, { bitmap: merged, count: (prev?.count ?? 0) + 1 });
      this.wake();
    } else if (kind === "d" || kind === "e") {
      this.hearData(blob, f, kind === "e");
    }
  }

  private hearData(blob: number, f: Frame, endOfBurst: boolean): void {
    if (f.total < 1 || f.total > MAX_FRAMES || f.index >= f.total) return;
    let st = this.incoming.get(blob);
    if (!st) this.incoming.set(blob, (st = { total: f.total, parts: new Map(), done: null, idle: null }));
    if (st.total !== f.total) return;
    const dup = st.parts.has(f.index);
    if (!dup) st.parts.set(f.index, f.payload);
    if (st.idle) clearTimeout(st.idle);
    st.idle = null;
    this.o.onProgress?.({ type: "receive", blob, have: st.parts.size, total: st.total });
    const complete = st.parts.size === st.total;
    if (complete && !st.done) {
      const chunks = [...st.parts.entries()].sort(([a], [b]) => a - b).map(([, p]) => p);
      const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      st.done = out;
      this.o.onProgress?.({ type: "received", blob, bytes: out.length });
    }
    if (complete || endOfBurst || dup) {
      this.answer(blob, st);
    } else {
      const s = st;
      st.idle = setTimeout(() => {
        s.idle = null;
        this.answer(blob, s);
      }, this.o.idleMs);
    }
    this.wake();
  }

  private answer(blob: number, st: Incoming): void {
    if (this.closed) return;
    const payload = bitmapOf(st.total, st.parts.keys());
    this.transport.send({ msgId: `a${blob}`, index: 0, total: 1, payload }).catch(() => {});
  }

  private peerPast(blob: number): boolean {
    for (const b of this.incoming.keys()) if (b > blob) return true;
    for (const b of this.acks.keys()) if (b > blob) return true;
    return false;
  }

  /**
   * Sends `bytes` as blob `blob` until the listener holds every frame.
   * Returns the number of rounds used. Throws LinkError after `maxPolls`
   * unanswered waits.
   */
  async send(blob: number, bytes: Uint8Array): Promise<number> {
    const frames = frame(bytes, this.o.payloadBytes, `d${blob}`);
    if (frames.length > MAX_FRAMES) throw new LinkError("message too large for the sound link; use a token");
    let want = frames.map((f) => f.index);
    let polls = 0;
    let round = 0;
    for (;;) {
      const before = this.acks.get(blob)?.count ?? 0;
      let n = 0;
      for (const i of want) {
        const f = frames[i]!;
        const last = n === want.length - 1;
        await this.transport.send({ ...f, msgId: `${last ? "e" : "d"}${blob}` });
        this.o.onProgress?.({ type: "send", blob, frames: ++n, total: want.length, round });
      }
      const wait = this.o.ackWaitMs * (1 + this.o.random() / 2);
      const answered = await this.until(() => (this.acks.get(blob)?.count ?? 0) > before || this.peerPast(blob), wait);
      if (this.peerPast(blob)) {
        this.o.onProgress?.({ type: "sent", blob, bytes: bytes.length, rounds: round + 1 });
        return round + 1;
      }
      if (!answered) {
        if (++polls > this.o.maxPolls) throw new LinkError("the other phone did not answer");
        this.o.onProgress?.({ type: "poll", blob, polls });
        want = [want[want.length - 1]!];
        round++;
        continue;
      }
      polls = 0;
      const bitmap = this.acks.get(blob)!.bitmap;
      const missing = frames.map((f) => f.index).filter((i) => !((bitmap[i >> 3] ?? 0) & (1 << (i & 7))));
      this.o.onProgress?.({ type: "acked", blob, have: frames.length - missing.length, total: frames.length });
      if (missing.length === 0) {
        this.o.onProgress?.({ type: "sent", blob, bytes: bytes.length, rounds: round + 1 });
        return round + 1;
      }
      want = missing;
      round++;
    }
  }

  /** Waits for blob `blob` to arrive complete. Throws LinkError after `listenMs` of silence. */
  async receive(blob: number): Promise<Uint8Array> {
    for (;;) {
      const st = this.incoming.get(blob);
      if (st?.done) return st.done;
      const had = st?.parts.size ?? 0;
      const advanced = await this.until(() => (this.incoming.get(blob)?.parts.size ?? 0) > had, this.o.listenMs);
      if (!advanced) throw new LinkError("nothing heard from the other phone");
    }
  }
}
