import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  acousticPair,
  AcousticDemodulator,
  AcousticTransport,
  modulateFrame,
  acousticDuration,
  loopback,
  type Frame,
} from "@ouija/transports";
import { frame, Reassembler } from "@ouija/sync";
import { conformance } from "./conformance.js";
import { runs } from "./config.js";

conformance("acoustic (in-memory room)", () => {
  const [x, y] = acousticPair();
  return [new AcousticTransport(x), new AcousticTransport(y)];
});

const f1: Frame = { msgId: "t", index: 1, total: 3, payload: new Uint8Array([1, 2, 3, 250]) };

/** Deterministic noise (mulberry32) so failures reproduce. */
function noisy(seed: number, amp: number) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (s: Float32Array) => s.map((v) => v * 0.3 + (rnd() * 2 - 1) * amp);
}

describe("slice 8: acoustic modem", () => {
  it("modulated audio stays within [-1, 1] and its length matches acousticDuration", () => {
    const s = modulateFrame(f1, 44100);
    expect(Math.max(...s.map(Math.abs))).toBeLessThanOrEqual(1);
    expect(Math.abs(s.length / 44100 - acousticDuration(f1))).toBeLessThan(0.001);
  });

  it("a tiny move frame takes under 1.5 seconds of sound", () => {
    expect(acousticDuration({ msgId: "t", index: 0, total: 1, payload: new Uint8Array(3) })).toBeLessThan(1.5);
  });

  it("demodulating at 44.1k and 48k recovers the frame: modulate then demodulate is identity", () => {
    for (const rate of [44100, 48000]) {
      const got = new AcousticDemodulator(rate).push(modulateFrame(f1, rate));
      expect(got).toEqual([f1]);
    }
  });

  it("pure silence and pure noise yield no frames", () => {
    expect(new AcousticDemodulator(44100).push(new Float32Array(44100))).toEqual([]);
    expect(new AcousticDemodulator(44100).push(noisy(1, 0.5)(new Float32Array(44100 * 2)))).toEqual([]);
  });

  it("a frame is found no matter where in the stream it starts (arbitrary offset and block size)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5000 }), fc.integer({ min: 100, max: 4096 }), (offset, block) => {
        const s = modulateFrame(f1, 44100);
        const stream = new Float32Array(offset + s.length + 4000);
        stream.set(s, offset);
        const d = new AcousticDemodulator(44100);
        const got: Frame[] = [];
        for (let i = 0; i < stream.length; i += block) got.push(...d.push(stream.slice(i, i + block)));
        expect(got).toEqual([f1]);
      }),
      { numRuns: runs(24) },
    );
  });

  it("a corrupted packet is dropped, never delivered wrong", () => {
    const s = modulateFrame(f1, 44100);
    const bad = s.slice();
    // overwrite the middle of the payload symbols with a wrong tone
    for (let i = 20000; i < 22000; i++) bad[i] = 0.8 * Math.sin((2 * Math.PI * 3100 * i) / 44100);
    const got = new AcousticDemodulator(44100).push(bad);
    for (const g of got) expect(g).toEqual(f1);
  });

  it("two frames back to back are both delivered in order", () => {
    const f2: Frame = { msgId: "t", index: 0, total: 1, payload: new Uint8Array([9]) };
    const a = modulateFrame(f1, 44100);
    const b = modulateFrame(f2, 44100);
    const both = new Float32Array(a.length + b.length);
    both.set(a);
    both.set(b, a.length);
    expect(new AcousticDemodulator(44100).push(both)).toEqual([f1, f2]);
  });

  it("rejects frames that cannot fit the 255-byte body", () => {
    expect(() => modulateFrame({ msgId: "t", index: 0, total: 1, payload: new Uint8Array(300) }, 44100)).toThrow(RangeError);
  });
});

describe("slice 8 on top of 1..7", () => {
  it("survives a quiet speaker plus room noise (attenuated to 0.3, noise amplitude 0.05)", async () => {
    const [x, y] = acousticPair({ channel: noisy(7, 0.05) });
    const a = new AcousticTransport(x);
    const b = new AcousticTransport(y);
    await a.send(f1);
    const it = b.receive()[Symbol.asyncIterator]();
    expect((await it.next()).value).toEqual(f1);
    await a.close();
    await b.close();
  });

  it("a transport does not hear its own speaker", async () => {
    // peer pair where a's own mic is wired to a's speaker too
    const [x, y] = acousticPair();
    const a = new AcousticTransport(x);
    const heardSelf: Frame[] = [];
    const un = y.onSamples(() => {});
    const b = new AcousticTransport(y);
    void (async () => { for await (const f of a.receive()) heardSelf.push(f); })();
    await a.send(f1);
    await new Promise((r) => setTimeout(r, 20));
    expect(heardSelf).toEqual([]);
    un();
    await a.close();
    await b.close();
  });

  it("sync framing + Reassembler over sound: a 100-byte blob split in frames reassembles on the other side", async () => {
    const blob = Uint8Array.from({ length: 100 }, (_, i) => (i * 37) & 0xff);
    const frames = frame(blob, 40, "blob");
    const [x, y] = acousticPair();
    const a = new AcousticTransport(x);
    const b = new AcousticTransport(y);
    for (const f of frames) await a.send(f);
    const r = new Reassembler();
    let done: Uint8Array | null = null;
    for await (const f of b.receive()) {
      done = r.add(f);
      if (done) break;
    }
    expect(done).toEqual(blob);
    await a.close();
    await b.close();
  });

  it("same frames through acoustic and loopback arrive identically (cross-check against slice 1)", async () => {
    const frames = frame(Uint8Array.from([5, 4, 3, 2, 1, 0, 9, 8]), 3, "x");
    const [la, lb] = loopback();
    const [x, y] = acousticPair();
    const aa = new AcousticTransport(x);
    const ab = new AcousticTransport(y);
    for (const f of frames) {
      await la.send(f);
      await aa.send(f);
    }
    const take = async (t: { receive(): AsyncIterable<Frame> }) => {
      const out: Frame[] = [];
      for await (const f of t.receive()) {
        out.push(f);
        if (out.length === frames.length) break;
      }
      return out;
    };
    expect(await take(ab)).toEqual(await take(lb));
    await Promise.all([la.close(), lb.close(), aa.close(), ab.close()]);
  });
});
