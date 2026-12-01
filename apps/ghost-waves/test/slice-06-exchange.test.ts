import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha256";
import { boundedMemo, chainOf, encode, merge, storeOf, verifyStore, type Entry, type Store, type Value } from "@ouija/core";
import { decodeToken, encodeToken, fullMessage } from "@ouija/sync";
import {
  ChunkImporter, ExchangeError, MAX_TOKEN_CHARS, deriveMatch, encodeRunBody, exportChunks, exportToken, importMessage, importToken, parseRunBody, replay,
  runBodyFor, seedFor,
} from "../src/index.js";
import { alice, bob, botLog, device, devicePlay, fullMatch, hostStartsMatch, play, newMatch, sendToken, withEntry, type Device } from "./helpers.js";
import { runs } from "./config.js";

const ownChain = (g: { store: Parameters<typeof chainOf>[0] }, who: typeof alice) => chainOf(g.store, who.id);
const idsOf = (es: Entry[]) => es.map((e) => e.id).sort();
const emptyStore = (): Store => ({ entries: new Map<string, Entry>() });

describe("slice 6: token exchange", () => {
  const g = fullMatch(3);

  it("a token carries exactly the sender's own chain", () => {
    const t = exportToken(g.store, alice.id);
    const r = importToken(emptyStore(), t);
    expect(r.added).toEqual(idsOf(ownChain(g, alice)));
    expect(r.rejected).toEqual([]);
    expect([...r.store.entries.values()].every((e) => e.author === alice.id)).toBe(true);
  });

  it("alreadySent leaves out entries the peer has", () => {
    const sent = storeOf(ownChain(g, alice).slice(0, 2));
    const r = importToken(emptyStore(), exportToken(g.store, alice.id, sent));
    expect(r.added).toEqual(idsOf(ownChain(g, alice).slice(2)));
    expect(importToken(emptyStore(), exportToken(g.store, alice.id, storeOf(ownChain(g, alice)))).added).toEqual([]);
  });

  it("importing the same token twice changes nothing the second time", () => {
    const t = exportToken(g.store, bob.id);
    const once = importToken(emptyStore(), t);
    const twice = importToken(once.store, t);
    expect(twice.added).toEqual([]);
    expect([...twice.store.entries.keys()].sort()).toEqual([...once.store.entries.keys()].sort());
  });

  it("a summary message and non-token text are refused with ExchangeError", () => {
    expect(() => importToken(emptyStore(), "hello")).toThrow(ExchangeError);
    expect(() => importToken(emptyStore(), "")).toThrow(ExchangeError);
    expect(() => importToken(emptyStore(), "x".repeat(MAX_TOKEN_CHARS + 1))).toThrow(ExchangeError);
    expect(() => importMessage(emptyStore(), { v: 1, type: "summary", summary: {} })).toThrow(ExchangeError);
  });

  it("surrounding whitespace from copy/paste is tolerated", () => {
    expect(importToken(emptyStore(), `  \n${exportToken(g.store, alice.id)}\n `).added.length).toBeGreaterThan(0);
  });

  it("importToken throws only ExchangeError on arbitrary text", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120 }), (text) => {
        try {
          importToken(emptyStore(), text);
        } catch (e) {
          expect(e).toBeInstanceOf(ExchangeError);
        }
      }),
      { numRuns: runs(200) },
    );
  });

  it("any single changed character in a token is rejected", () => {
    const t = exportToken(g.store, alice.id);
    fc.assert(
      fc.property(fc.nat(t.length - 1), fc.constantFrom(..."ABCxyz019-_"), (at, ch) => {
        fc.pre(t[at] !== ch);
        expect(() => importToken(emptyStore(), t.slice(0, at) + ch + t.slice(at + 1))).toThrow(ExchangeError);
      }),
      { numRuns: runs(200) },
    );
  });

  it("a message whose entries are junk is refused with ExchangeError, never a crash", () => {
    const junk: unknown[] = [[null], [{}], [1, 2], [{ id: "x", author: 5 }], "nope", { a: 1 }];
    for (const entries of junk) {
      const t = encodeToken({ v: 1, type: "delta", entries } as never);
      try {
        const r = importToken(emptyStore(), t);
        expect(r.store.entries.size).toBe(0);
      } catch (e) {
        expect(e).toBeInstanceOf(ExchangeError);
      }
    }
  });

  it("chunks reassemble in any order, with duplicates, to the same result as the plain token", () => {
    const plain = importToken(emptyStore(), exportToken(g.store, alice.id));
    fc.assert(
      fc.property(fc.integer({ min: 150, max: 600 }), fc.nat(1000), (maxChars, salt) => {
        const chunks = exportChunks(g.store, alice.id, maxChars);
        expect(chunks.length).toBeGreaterThan(1);
        expect(chunks.every((c) => c.length <= maxChars)).toBe(true);
        const order = [...chunks, chunks[salt % chunks.length]!].sort((a, b) => ((a + salt).charCodeAt(5) % 7) - ((b + salt).charCodeAt(5) % 7) || (a < b ? -1 : 1));
        const imp = new ChunkImporter();
        let result = null;
        for (const c of order) result = imp.add(emptyStore(), c) ?? result;
        expect(result && [...result.store.entries.keys()].sort()).toEqual([...plain.store.entries.keys()].sort());
      }),
      { numRuns: runs(50) },
    );
  });

  it("a garbled chunk is refused with ExchangeError", () => {
    const imp = new ChunkImporter();
    expect(() => imp.add(emptyStore(), "OUIJA-CHUNK.x.y")).toThrow(ExchangeError);
    expect(() => imp.add(emptyStore(), "nonsense")).toThrow(ExchangeError);
  });

  it("a full-length bursty run token stays under the 2 KB budget", () => {
    const m = newMatch();
    const seed = seedFor(m.matchId, 0);
    const log = botLog(seed, 3, 1800);
    const only = play(m, "alice", 0, log);
    // Delta for just the run entry: the match entry was already shared with the invite.
    const sent = storeOf(ownChain(m, alice));
    const t = exportToken(only.store, alice.id, sent);
    expect(t.length).toBeLessThan(2048);
  });
});

describe("slice 6 on top of 1..5: two devices, real keys, a whole match over tokens", () => {
  function fullMatchOverTokens(): { host: Device; guest: Device; matchId: string; tokens: string[] } {
    const host = device(alice);
    const guest = device(bob);
    const tokens: string[] = [];
    const matchId = hostStartsMatch(host);
    tokens.push(sendToken(host, guest)); // invite
    expect(devicePlay(guest, matchId, 100, 2)).toBe(true); // guest joins by playing round 0
    tokens.push(sendToken(guest, host));
    expect(devicePlay(host, matchId, 200, 3)).toBe(true);
    tokens.push(sendToken(host, guest));
    for (let clock = 4; clock < 20; clock++) {
      const mover = clock % 2 === 0 ? guest : host;
      if (devicePlay(mover, matchId, 300 + clock, clock)) tokens.push(sendToken(mover, mover === guest ? host : guest));
    }
    return { host, guest, matchId, tokens };
  }

  it("both devices end with the same finished, clean match", () => {
    const { host, guest, matchId } = fullMatchOverTokens();
    const vh = deriveMatch(host.store, matchId);
    const vg = deriveMatch(guest.store, matchId);
    expect(vh).toEqual(vg);
    expect(vh.openRound).toBe(3);
    expect(vh.winner).not.toBeNull();
    expect(vh.evidence).toEqual([]);
    expect(vh.runs.every((r) => r.flag === "ok" && r.counted)).toBe(true);
    expect(verifyStore(host.store)).toEqual([]);
    expect([...host.store.entries.keys()].sort()).toEqual([...guest.store.entries.keys()].sort());
  });

  it("every run token in the whole match is under 2 KB", () => {
    const { tokens } = fullMatchOverTokens();
    expect(Math.max(...tokens.map((t) => t.length))).toBeLessThan(2048);
  });

  it("scores equal replays on seeds derived independently with raw noble", () => {
    const { host, matchId } = fullMatchOverTokens();
    const v = deriveMatch(host.store, matchId);
    const runIds = (who: string, r: number) => v.runs.find((x) => x.author === who && x.round === r && x.counted)!.id;
    for (let r = 0; r < 3; r++) {
      const [lo, hi] = [alice.id, bob.id].sort();
      const pre: Value = r === 0 ? { match: matchId, round: 0 } : { match: matchId, round: r, prev: [runIds(lo!, r - 1), runIds(hi!, r - 1)] };
      const seed = new DataView(sha256(encode(pre)).buffer).getUint32(0, false);
      expect(v.seeds[r]).toBe(seed);
      const body = parseRunBody(host.store.entries.get(runIds(alice.id, r))!.body);
      expect(v.scores[r]![0]).toBe(replay(seed, body.inputs).score);
    }
  });

  it("tokens arriving out of order or twice converge to the same store", () => {
    const { host, guest, matchId, tokens } = fullMatchOverTokens();
    fc.assert(
      fc.property(fc.shuffledSubarray(tokens, { minLength: tokens.length, maxLength: tokens.length }), (shuffled) => {
        let s = emptyStore();
        for (const t of [...shuffled, ...shuffled]) s = importToken(s, t, boundedMemo<boolean>(500)).store;
        expect(deriveMatch(s, matchId)).toEqual(deriveMatch(host.store, matchId));
        expect(verifyStore(s)).toEqual([]);
      }),
      { numRuns: runs(30) },
    );
    expect(guest.store.entries.size).toBe(host.store.entries.size);
  });

  it("a run whose score is edited in transit (token re-encoded with a valid checksum) is refused and does not count", () => {
    const host = device(alice);
    const guest = device(bob);
    const matchId = hostStartsMatch(host);
    sendToken(host, guest);
    devicePlay(guest, matchId, 5, 2);
    const token = exportToken(guest.store, bob.id, guest.sent);
    const msg = decodeToken(token);
    if (msg.type === "summary") throw new Error("unexpected");
    const tampered = msg.entries.map((e) => (e.kind === "run" ? { ...e, body: encodeRunBody({ ...parseRunBody(e.body), score: 99999 }) } : e));
    const forgedToken = encodeToken({ ...msg, entries: tampered });
    const r = importToken(host.store, forgedToken);
    expect(r.rejected.some((e) => e.type === "bad-id")).toBe(true);
    const v = deriveMatch(r.store, matchId);
    expect(v.runs).toHaveLength(0);
    expect(v.guest).toBeNull();
  });

  it("a host who gives each side a different round-0 run is caught when the two branches meet", () => {
    const host = device(alice);
    const guest = device(bob);
    const matchId = hostStartsMatch(host);
    sendToken(host, guest);
    // Branch X and branch Y: two different round-0 runs, both signed by the host at the same seq.
    const base = host.store;
    const seed = seedFor(matchId, 0);
    const runX = appendRunOn(base, matchId, seed, botLog(seed, 1));
    const runY = appendRunOn(base, matchId, seed, botLog(seed, 2));
    expect(runX.seq).toBe(runY.seq);
    expect(runX.id).not.toBe(runY.id);
    // The guest hears only X; a third phone hears only Y; neither alone sees a problem.
    const guestStore = importToken(guest.store, exportToken(withEntry(base, runX), alice.id, base)).store;
    const phoneStore = importToken(emptyStore(), exportToken(withEntry(base, runY), alice.id)).store;
    expect(deriveMatch(guestStore, matchId).cheaters).toEqual([]);
    expect(deriveMatch(phoneStore, matchId).cheaters).toEqual([]);
    // When they compare, the fork shows up as evidence naming the host.
    const met = importToken(guestStore, exportToken(phoneStore, alice.id)).store;
    const v = deriveMatch(met, matchId);
    expect(v.cheaters).toEqual([alice.id]);
    expect(v.evidence.some((e) => e.type === "equivocation")).toBe(true);
  });

  it("export and import never mutate the stores they are given", () => {
    const g = fullMatch(2);
    const before = [...g.store.entries.keys()];
    const t = exportToken(g.store, alice.id);
    importToken(g.store, t);
    expect([...g.store.entries.keys()]).toEqual(before);
    expect(merge(g.store, g.store).store.entries.size).toBe(before.length);
  });
});

import { appendRun as coreAppendRun } from "../src/index.js";
function appendRunOn(store: Store, matchId: string, seed: number, log: ReturnType<typeof botLog>): Entry {
  return coreAppendRun(store, alice, runBodyFor(matchId, 0, seed, log), { wall: 5, counter: 0 }).entry;
}
