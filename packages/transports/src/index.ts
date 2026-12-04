/** Transports move frames. They know nothing about entries or logs. */
import type { Frame } from "@ouija/sync";
export type { Frame } from "@ouija/sync";
export * from "./token.js";
export * from "./qr.js";
export * from "./qr-dom.js";
export * from "./lan.js";
export * from "./fountain.js";
export * from "./wire.js";
export * from "./haunt.js";
export * from "./acoustic.js";
export * from "./qr-matrix.js";
export * from "./qr-calibration.js";
export * from "./qr-send.js";
export * from "./qr-receive.js";
export * from "./app-shell.js";
export * from "./audio-device.js";
export * from "./byte-codec.js";
export * from "./link.js";

export interface Transport {
  send(frame: Frame): Promise<void>;
  receive(): AsyncIterable<Frame>;
  close(): Promise<void>;
}

/**
 * Thrown by a transport's `send`/`receive` once it has been `close`d. Every
 * transport in this package throws this specific error for "used after
 * close", rather than hanging, silently dropping the frame, or throwing
 * some transport-specific error type a caller can't recognize generically.
 */
export class TransportClosedError extends Error {
  constructor(message = "transport is closed") {
    super(message);
    this.name = "TransportClosedError";
  }
}

/**
 * An in-process, in-memory pair of connected transports: whatever is sent
 * into one side's `send` becomes available from the other side's
 * `receive`, in send order, with no serialization or network involved.
 * Exists for tests and demos that want a real `Transport` without a real
 * channel (R6).
 *
 * Each side buffers frames it has received but the consumer hasn't yet
 * pulled from `receive()` yet, so `send` never blocks on the other side
 * actually iterating.
 */
export function loopback(): [Transport, Transport] {
  const a = new LoopbackTransport();
  const b = new LoopbackTransport();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

/** One side of a loopback pair. Not exported; use `loopback()`. */
class LoopbackTransport implements Transport {
  peer!: LoopbackTransport;
  private closed = false;
  private readonly queue: Frame[] = [];
  private waiters: Array<(frame: Frame | null) => void> = [];

  /** Called by the peer side's `send`, never directly by a caller. */
  private deliver(frame: Frame): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter(frame);
    } else {
      this.queue.push(frame);
    }
  }

  async send(frame: Frame): Promise<void> {
    if (this.closed) throw new TransportClosedError();
    this.peer.deliver(frame);
  }

  receive(): AsyncIterable<Frame> {
    const self = this;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<Frame>> {
            if (self.closed && self.queue.length === 0) return { value: undefined, done: true };
            const queued = self.queue.shift();
            if (queued) return { value: queued, done: false };
            const frame = await new Promise<Frame | null>((resolve) => {
              self.waiters.push(resolve);
            });
            if (frame === null) return { value: undefined, done: true };
            return { value: frame, done: false };
          },
        };
      },
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter(null);
  }
}
