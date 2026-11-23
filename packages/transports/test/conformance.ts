import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { Frame, Transport } from "@ouija/transports";
import { TransportClosedError } from "@ouija/transports";

const arbFrame: fc.Arbitrary<Frame> = fc.record({
  msgId: fc.string({ minLength: 1, maxLength: 8 }),
  index: fc.nat(5),
  total: fc.integer({ min: 1, max: 6 }),
  payload: fc.uint8Array({ minLength: 0, maxLength: 32 }),
}).map((r) => ({ ...r, index: r.index % r.total }));

const arbFrames = fc.array(arbFrame, { minLength: 0, maxLength: 8 });

/** Pulls exactly `n` frames from `t.receive()`, then stops (does not exhaust the iterator). */
async function take(t: Transport, n: number): Promise<Frame[]> {
  const out: Frame[] = [];
  if (n === 0) return out;
  for await (const f of t.receive()) {
    out.push(f);
    if (out.length >= n) break;
  }
  return out;
}

/**
 * Behavioral contract every `Transport` implementation must satisfy,
 * regardless of what's underneath (in-memory loopback, token round trip,
 * QR frame stream, WebRTC data channel). Call this once per transport
 * pair constructor with a short, descriptive `name`; it registers its own
 * `describe` block (slice-testing rule 7: real implementations, no mocks).
 *
 * `makePair()` must return two connected transports where frames sent into
 * one arrive, eventually, from the other's `receive()`, in send order.
 */
export function conformance(name: string, makePair: () => [Transport, Transport] | Promise<[Transport, Transport]>): void {
  describe(`transport conformance: ${name}`, () => {
    it("a single frame sent on one side arrives on the other, unchanged", async () => {
      await fc.assert(
        fc.asyncProperty(arbFrame, async (f) => {
          const [a, b] = await makePair();
          await a.send(f);
          const [received] = await take(b, 1);
          expect(received).toEqual(f);
          await a.close();
          await b.close();
        }),
      );
    });

    it("multiple frames sent on one side arrive on the other in send order", async () => {
      await fc.assert(
        fc.asyncProperty(arbFrames, async (frames) => {
          const [a, b] = await makePair();
          for (const f of frames) await a.send(f);
          const received = await take(b, frames.length);
          expect(received).toEqual(frames);
          await a.close();
          await b.close();
        }),
      );
    });

    it("both directions work independently on the same pair", async () => {
      await fc.assert(
        fc.asyncProperty(arbFrame, arbFrame, async (fAB, fBA) => {
          const [a, b] = await makePair();
          await a.send(fAB);
          await b.send(fBA);
          expect(await take(b, 1)).toEqual([fAB]);
          expect(await take(a, 1)).toEqual([fBA]);
          await a.close();
          await b.close();
        }),
      );
    });

    it("sending after close is rejected with TransportClosedError, never left hanging or silently dropped", async () => {
      const [a, b] = await makePair();
      await a.close();
      await expect(a.send({ msgId: "m", index: 0, total: 1, payload: new Uint8Array() })).rejects.toThrow(TransportClosedError);
      await b.close();
    });

    it("closing a transport twice is a no-op, not an error", async () => {
      const [a, b] = await makePair();
      await a.close();
      await expect(a.close()).resolves.toBeUndefined();
      await b.close();
    });

    it("receive() on a closed transport with nothing queued ends the iteration instead of hanging", async () => {
      const [a, b] = await makePair();
      await a.close();
      const out: Frame[] = [];
      for await (const f of a.receive()) out.push(f);
      expect(out).toEqual([]);
      await b.close();
    });

    it("a receive() already waiting for a frame is released, not left hanging, when the transport closes", async () => {
      const [a, b] = await makePair();
      const iterator = a.receive()[Symbol.asyncIterator]();
      const pending = iterator.next();
      await a.close();
      const { done } = await pending;
      expect(done).toBe(true);
      await b.close();
    });
  });
}
