import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { ByteReader, ByteWriter } from "../src/index.js";

describe("slice 9: byte codec", () => {
  it("varint matches hand-built LEB128 bytes", () => {
    const w = new ByteWriter();
    for (const n of [0, 127, 128, 300, 16384]) w.varint(n);
    expect([...w.done()]).toEqual([0, 127, 0x80, 0x01, 0xac, 0x02, 0x80, 0x80, 0x01]);
  });
  it("rejects negative, fractional and unsafe varints", () => {
    for (const n of [-1, 1.5, 2 ** 53]) expect(() => new ByteWriter().varint(n)).toThrow(RangeError);
  });
  it("truncated input throws the injected error type", () => {
    class Boom extends Error {}
    const r = new ByteReader(Uint8Array.of(0x80), (m) => new Boom(m));
    expect(() => r.varint()).toThrow(Boom);
  });
  it("count larger than the rest of the buffer is rejected", () => {
    expect(() => new ByteReader(Uint8Array.of(9, 1)).count()).toThrow("count larger");
  });
});

describe("slice 9 on top of 1..8", () => {
  it("property: any sequence of varints and strings reads back exactly what was written", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.nat({ max: Number.MAX_SAFE_INTEGER }), fc.string())), (items) => {
        const w = new ByteWriter();
        for (const [n, s] of items) {
          w.varint(n);
          w.string(s);
        }
        const r = new ByteReader(w.done());
        for (const [n, s] of items) {
          expect(r.varint()).toBe(n);
          expect(r.string()).toBe(s);
        }
        expect(r.done).toBe(true);
      }),
    );
  });
});
