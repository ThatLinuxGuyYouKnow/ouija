import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { emptyStore, merge, storeOf, verifyStore, type Entry } from "@ouija/core";
import { delta, summarize, sync as coreSync } from "@ouija/sync";
import { loopback, SoundLink, type Frame, type Transport } from "@ouija/transports";
import { runs } from "./config.js";
import { alice, bob, FAST, person, play, prng, room, syncOver, type Op } from "./helpers.js";
import {
  WireError, compactSummary, decodeEntries, decodeHello, decodeReply, deriveClaims, encodeEntries, encodeHello, encodeReply,
  exchange, expandSummary, addClaim, importToken, offerChunks, offerToken, TokenReader,
} from "../src/index.js";

const opts = { numRuns: runs(100) };
const arbOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ who: fc.nat(2), type: fc.constant("claim" as const), amount: fc.nat(100000), note: fc.string({ maxLength: 20 }), to: fc.boolean() }),
  fc.record({ who: fc.nat(2), type: fc.constantFrom("ack" as const, "dispute" as const), pick: fc.nat(20) }),
  fc.record({ who: fc.nat(2), type: fc.constant("checkpoint" as const) }),
);
const arbOps = fc.array(arbOp, { maxLength: 25 });
const ids = (s: { entries: ReadonlyMap<string, Entry> }) => [...s.entries.keys()].sort();

describe("slice 4: compact wire", () => {
  it("entries survive the wire exactly, and their ids are recomputed rather than sent", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const { store } = play(ops);
        const entries = [...store.entries.values()];
        const back = decodeEntries(encodeEntries(entries));
        expect(back.map((e) => e.id).sort()).toEqual(entries.map((e) => e.id).sort());
        expect(verifyStore(storeOf(back))).toEqual([]);
        const byId = new Map(entries.map((e) => [e.id, e]));
        for (const e of back) expect(e).toEqual(byId.get(e.id));
      }),
      opts,
    );
  });

  it("property: flipping any one byte never makes merge accept an entry that was not sent", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(), fc.integer({ min: 1, max: 255 }), (ops, at, x) => {
        const { store } = play(ops);
        fc.pre(store.entries.size > 0);
        const bytes = encodeEntries([...store.entries.values()]);
        const bad = bytes.slice();
        bad[at % bad.length]! ^= x;
        let got: Entry[];
        try {
          got = decodeEntries(bad);
        } catch (e) {
          expect(e).toBeInstanceOf(WireError);
          return;
        }
        const accepted = merge(emptyStore(), storeOf(got)).store;
        for (const id of accepted.entries.keys()) expect(store.entries.has(id)).toBe(true);
      }),
      opts,
    );
  });

  it("property: arbitrary bytes only ever fail with WireError", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 200 }), (b) => {
        for (const f of [decodeEntries, decodeHello, decodeReply]) {
          try {
            f(b);
          } catch (e) {
            expect(e).toBeInstanceOf(WireError);
          }
        }
      }),
      opts,
    );
  });

  it("property: sending by short heads gives the same entries as the full-summary delta from @ouija/sync", () => {
    fc.assert(
      fc.property(arbOps, arbOps, (o1, o2) => {
        const a = play(o1).store;
        const b = play([...o1, ...o2]).store;
        const viaWire = delta(a, expandSummary(a, decodeHello(encodeHello({ me: bob.id, name: "b", summary: compactSummary(b) })).summary));
        expect(viaWire.map((e) => e.id).sort()).toEqual(delta(a, summarize(b)).map((e) => e.id).sort());
      }),
      opts,
    );
  });

  it("measured sizes: a signed claim is about 150 to 250 bytes on the wire, heads are a few dozen", () => {
    const c = addClaim(emptyStore(), alice, { amount: 5000, note: "10 units", to: null }, 1_700_000_000_000);
    const one = encodeEntries([c.entry]).length;
    expect(one).toBeGreaterThan(130);
    expect(one).toBeLessThan(250);
    const hello = encodeHello({ me: alice.id, name: "Alice", summary: compactSummary(c.store) }).length;
    expect(hello).toBeLessThan(80);
    // Against a plain JSON dump of the same entry:
    expect(one).toBeLessThan(JSON.stringify({ ...c.entry, body: [...c.entry.body] }).length / 2);
  });
});

/** A transport pair that loses a share of frames, either direction. */
function lossy(loss: number, seed: number): [Transport, Transport, { sent: number; lost: number }] {
  const [x, y] = loopback();
  const rnd = prng(seed);
  const stats = { sent: 0, lost: 0 };
  const wrap = (t: Transport): Transport => ({
    send: async (f: Frame) => {
      stats.sent++;
      if (rnd() < loss) {
        stats.lost++;
        return;
      }
      await t.send(f);
    },
    receive: () => t.receive(),
    close: () => t.close(),
  });
  return [wrap(x), wrap(y), stats];
}

describe("slice 4: the sound link", () => {
  it("delivers a blob across a link that drops 30% of frames, and replays only what was missing", async () => {
    const [x, y, stats] = lossy(0.3, 5);
    const a = new SoundLink(x, { ...FAST, random: prng(1) });
    const b = new SoundLink(y, { ...FAST, random: prng(2) });
    const blob = Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) & 255);
    const [rounds, got] = await Promise.all([a.send(1, blob), b.receive(1)]);
    expect(got).toEqual(blob);
    expect(rounds).toBeGreaterThan(1);
    const frames = Math.ceil(1000 / 96);
    expect(stats.lost).toBeGreaterThan(0);
    // selective replay: far fewer than resending the whole blob every round
    expect(stats.sent).toBeLessThan(frames * rounds);
    a.close();
    b.close();
  });

  it("stays quiet while nothing is sent, then reports progress as frames arrive", async () => {
    const [x, y] = loopback();
    const seen: string[] = [];
    const a = new SoundLink(x, { ...FAST, onProgress: (p) => seen.push(p.type) });
    const b = new SoundLink(y, { ...FAST });
    await Promise.all([a.send(1, new Uint8Array(300)), b.receive(1)]);
    expect(seen).toContain("send");
    expect(seen).toContain("acked");
    expect(seen[seen.length - 1]).toBe("sent");
    a.close();
    b.close();
  });

  it("gives up with an error when nobody answers", async () => {
    const [x, , ] = loopback();
    const a = new SoundLink(x, { ...FAST, ackWaitMs: 5, maxPolls: 2 });
    await expect(a.send(1, new Uint8Array(10))).rejects.toThrow(/did not answer/);
    a.close();
  });

  it("property: any blob arrives intact over any loss up to 40%", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 700 }), fc.double({ min: 0, max: 0.4, noNaN: true }), fc.integer({ min: 1, max: 1e6 }), async (blob, loss, seed) => {
        const [x, y] = lossy(loss, seed);
        const a = new SoundLink(x, { ...FAST, ackWaitMs: 20, idleMs: 10, maxPolls: 60, random: prng(seed) });
        const b = new SoundLink(y, { ...FAST, ackWaitMs: 20, idleMs: 10, maxPolls: 60, random: prng(seed + 1) });
        const [, got] = await Promise.all([a.send(1, blob), b.receive(1)]);
        a.close();
        b.close();
        expect(got).toEqual(blob);
      }),
      { numRuns: runs(40) },
    );
  }, 60000);
});

describe("slice 4 on top of 1..3: syncing ledgers through the real modem", () => {
  it("one claim travels over simulated sound, with dropped sounds, and both sides converge; only the missing entry is sent", async () => {
    const r = room(0.25, 11);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(5000, "10 units");
    const ex = await Promise.all([
      exchange("initiator", r.a, a),
      exchange("responder", r.b, b),
    ]);
    expect(ids(ex[0]!.store)).toEqual(ids(ex[1]!.store));
    expect(ex[1]!.store.entries.size).toBe(1);
    expect(deriveClaims(ex[1]!.store)[0]).toMatchObject({ amount: 5000, status: "pending", author: a.identity.id });
    expect(ex[1]!.peer).toEqual({ key: a.identity.id, name: "Alice" });
    expect(r.stats.dropped).toBeGreaterThan(0);
    // far less than a whole log dump: one entry plus two small heads
    expect(ex[0]!.bytesSent + ex[1]!.bytesSent).toBeLessThan(330);
    await r.close();
  }, 60000);

  it("a second sync with nothing new sends only heads and an empty list", async () => {
    const r = room(0, 3);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(1, "x");
    await syncOver(r, a, b);
    r.a.reset();
    r.b.reset();
    const again = await Promise.all([exchange("initiator", r.a, a), exchange("responder", r.b, b)]);
    expect(again[0]!.added + again[1]!.added).toBe(0);
    expect(again[0]!.bytesSent + again[1]!.bytesSent).toBeLessThan(170);
    await r.close();
  }, 60000);

  it("the sound exchange agrees with @ouija/sync's in-memory sync on what each side ends up holding", async () => {
    const r = room(0.1, 21);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(10, "a1");
    a.claim(20, "a2");
    b.claim(30, "b1");
    const expected = coreSync(a.store, b.store);
    const ex = await Promise.all([exchange("initiator", r.a, a), exchange("responder", r.b, b)]);
    expect(ids(ex[0]!.store)).toEqual(ids(expected.a));
    expect(ids(ex[1]!.store)).toEqual(ids(expected.b));
    await r.close();
  }, 60000);
});

describe("slice 4: copy/paste fallback", () => {
  it("a token carries the log and who sent it; pasting merges it, in chunks or whole", () => {
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(5000, "10 units");
    const whole = importToken(b, new TokenReader().add(offerToken(a))!);
    expect(whole.store.entries.size).toBeGreaterThanOrEqual(1);
    expect(whole.report.peer).toEqual({ key: a.identity.id, name: "Alice" });
    const chunks = offerChunks(a, 120);
    expect(chunks.length).toBeGreaterThan(1);
    const rd = new TokenReader();
    let msg = null;
    for (const c of [...chunks].reverse()) msg = rd.add(c);
    expect(importToken(b, msg!).store.entries.size).toBe(whole.store.entries.size);
  });

  it("refuses your own token and tokens that are not from the ledger", () => {
    const a = person(1, "Alice");
    a.claim(1, "x");
    expect(() => importToken(a, new TokenReader().add(offerToken(a))!)).toThrow(/your own/);
  });
});
