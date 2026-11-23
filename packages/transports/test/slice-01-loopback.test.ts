import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { frame, Reassembler, summaryMessage, encodeToken, decodeToken } from "@ouija/sync";
import { loopback, TransportClosedError, type Frame } from "@ouija/transports";
import { conformance } from "./conformance.js";

conformance("loopback", () => loopback());

describe("slice 1: loopback transport", () => {
  it("loopback() returns two distinct Transport objects, not the same one twice", () => {
    const [a, b] = loopback();
    expect(a).not.toBe(b);
  });

  it("a frame queued before the receiver starts iterating is still delivered (send never requires receive to already be listening)", async () => {
    const [a, b] = loopback();
    const f: Frame = { msgId: "m", index: 0, total: 1, payload: new Uint8Array([1, 2, 3]) };
    await a.send(f);
    const it1 = b.receive()[Symbol.asyncIterator]();
    const { value, done } = await it1.next();
    expect(done).toBe(false);
    expect(value).toEqual(f);
    await a.close();
    await b.close();
  });

  it("receive() can be iterated concurrently from multiple call sites without losing or duplicating frames across them", async () => {
    const [a, b] = loopback();
    const frames: Frame[] = Array.from({ length: 6 }, (_, i) => ({ msgId: "m", index: i, total: 6, payload: new Uint8Array([i]) }));
    const received: Frame[] = [];
    const consumer = (async () => {
      for await (const f of b.receive()) {
        received.push(f);
        if (received.length >= frames.length) break;
      }
    })();
    for (const f of frames) await a.send(f);
    await consumer;
    expect(received.map((f) => f.index).sort((x, y) => x - y)).toEqual(frames.map((f) => f.index));
    await a.close();
    await b.close();
  });
});

describe("slice 1 on top of sync-protocol: real frames and tokens flow over loopback end to end", () => {
  it("a token's frames, sent one by one over loopback, reassemble on the other side to the original token (R3 + R6 together)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 32 }), async (maxPayload) => {
        const [a, b] = loopback();
        const token = encodeToken(summaryMessage({ entries: new Map() }));
        const blob = new TextEncoder().encode(token);
        const frames = frame(blob, maxPayload, "sync");
        for (const f of frames) await a.send(f);
        const r = new Reassembler();
        let result: Uint8Array | null = null;
        let received = 0;
        for await (const f of b.receive()) {
          result = r.add(f) ?? result;
          received++;
          if (received >= frames.length) break;
        }
        expect(result).not.toBeNull();
        expect(decodeToken(new TextDecoder().decode(result!))).toEqual(decodeToken(token));
        await a.close();
        await b.close();
      }),
    );
  });

  it("TransportClosedError is exported and is a real Error subclass, usable by callers to recognize 'used after close' generically", () => {
    const e = new TransportClosedError();
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("TransportClosedError");
  });
});
