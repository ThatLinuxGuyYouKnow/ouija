import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { summaryMessage, fullMessage, type Message } from "@ouija/sync";
import { tokenChunks, TokenChunkAssembler, TokenChunkError, loopback, type Frame } from "@ouija/transports";
import { shuffle, dup } from "./helpers.js";
import { runs } from "./config.js";

const arbMaxChars = fc.integer({ min: 40, max: 4000 });

/** `summaryMessage`/`fullMessage` only need the `entries` map shape, so build it directly rather than depending on `@ouija/core` (R5: transports must not import core, even in tests). */
const emptyStore = () => ({ entries: new Map() });

/** Builds a Message with a body of roughly `bytes` bytes, so tests can force multi-chunk splits deterministically. */
function bigMessage(bytes: number): Message {
  const entries = Array.from({ length: Math.max(1, Math.ceil(bytes / 64)) }, (_, i) => ({
    id: `e${i}`,
    author: "a",
    seq: i,
    prev: i === 0 ? null : `e${i - 1}`,
    kind: "x",
    body: new Uint8Array(64).fill(i % 256),
    hlc: { wall: i, counter: 0 },
    deps: {},
    sig: "0".repeat(128),
  }));
  return fullMessage({ entries: new Map(entries.map((e) => [e.id, e])) });
}

describe("slice 2: token transport helpers", () => {
  it("a message that fits in one chunk round-trips through a single chunk", () => {
    const msg = summaryMessage(emptyStore());
    const chunks = tokenChunks(msg, 4000);
    expect(chunks).toHaveLength(1);
    const assembler = new TokenChunkAssembler();
    const result = assembler.add(chunks[0]!);
    expect(result).toEqual(msg);
  });

  it("every chunk is well under maxChars (chunking actually respects the limit it was given)", () => {
    const msg = bigMessage(5000);
    const maxChars = 200;
    const chunks = tokenChunks(msg, maxChars);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(maxChars);
  });

  it("feeding chunks one at a time returns null until the last one, then the original message", () => {
    const msg = bigMessage(3000);
    const chunks = tokenChunks(msg, 150);
    expect(chunks.length).toBeGreaterThan(1);
    const assembler = new TokenChunkAssembler();
    for (let i = 0; i < chunks.length - 1; i++) {
      expect(assembler.add(chunks[i]!)).toBeNull();
    }
    const result = assembler.add(chunks.at(-1)!);
    expect(result).toEqual(msg);
  });

  it("rejects a malformed chunk (wrong part count) with TokenChunkError, not a generic error", () => {
    const assembler = new TokenChunkAssembler();
    expect(() => assembler.add("not-a-real-chunk")).toThrow(TokenChunkError);
  });

  it("rejects a chunk with the wrong prefix with TokenChunkError", () => {
    const assembler = new TokenChunkAssembler();
    expect(() => assembler.add("WRONG.m.0.1.abc")).toThrow(/unrecognized chunk prefix/);
  });

  it("rejects a chunk with a non-integer index/total with TokenChunkError", () => {
    const assembler = new TokenChunkAssembler();
    expect(() => assembler.add("OUIJA-CHUNK.m.x.1.abc")).toThrow(/integers/);
  });

  it("rejects a chunk with an invalid base64url payload with TokenChunkError", () => {
    const assembler = new TokenChunkAssembler();
    expect(() => assembler.add("OUIJA-CHUNK.m.0.1.not valid base64!")).toThrow(TokenChunkError);
  });

  it("rejects a chunk that disagrees on total for an in-flight msgId with TokenChunkError, not the underlying FrameError", () => {
    const assembler = new TokenChunkAssembler();
    assembler.add("OUIJA-CHUNK.m.0.2.abc");
    expect(() => assembler.add("OUIJA-CHUNK.m.1.3.def")).toThrow(TokenChunkError);
  });

  it("property: any message, split into chunks at any maxChars >= 40, reassembles to the original message", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20 }), arbMaxChars, (n, maxChars) => {
        const msg = bigMessage(n * 64);
        const chunks = tokenChunks(msg, maxChars);
        const assembler = new TokenChunkAssembler();
        let result: Message | null = null;
        for (const chunk of chunks) result = assembler.add(chunk) ?? result;
        expect(result).toEqual(msg);
      }),
      { numRuns: runs(200) },
    );
  });

  it("property: chunks fed in any shuffled order, with duplicates, still reassemble to the original message", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 40, max: 300 }),
        fc.integer({ min: 0, max: 1000 }),
        fc.array(fc.nat(10), { minLength: 0, maxLength: 5 }),
        (n, maxChars, seed, picks) => {
          const msg = bigMessage(n * 64);
          const chunks = tokenChunks(msg, maxChars);
          const mixed = dup(shuffle(chunks, seed), picks);
          const assembler = new TokenChunkAssembler();
          let result: Message | null = null;
          for (const chunk of mixed) result = assembler.add(chunk) ?? result;
          expect(result).toEqual(msg);
        },
      ),
      { numRuns: runs(200) },
    );
  });

  it("maxChars below 1 throws RangeError", () => {
    expect(() => tokenChunks(summaryMessage(emptyStore()), 0)).toThrow(RangeError);
  });
});

describe("slice 2 on top of 1: token chunks can also be carried over a real Transport (loopback), one chunk per frame", () => {
  it("chunks sent as loopback frame payloads reassemble on the other side to the original message", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 15 }), fc.integer({ min: 40, max: 300 }), async (n, maxChars) => {
        const [a, b] = loopback();
        const msg = bigMessage(n * 64);
        const chunks = tokenChunks(msg, maxChars);
        for (let i = 0; i < chunks.length; i++) {
          const f: Frame = { msgId: "chunks", index: i, total: chunks.length, payload: new TextEncoder().encode(chunks[i]!) };
          await a.send(f);
        }
        const assembler = new TokenChunkAssembler();
        let result: Message | null = null;
        let received = 0;
        for await (const f of b.receive()) {
          result = assembler.add(new TextDecoder().decode(f.payload)) ?? result;
          received++;
          if (received >= chunks.length) break;
        }
        expect(result).toEqual(msg);
        await a.close();
        await b.close();
      }),
      { numRuns: runs(50) },
    );
  });
});
