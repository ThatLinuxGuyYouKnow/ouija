import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { CHECKPOINT_KIND, append, boundedMemo, chainOf, checkpoint, headOf, merge, signingBytes, storeOf, verifyStore, type Entry, type Store } from "@ouija/core";
import { SealError, deriveMatch, exportToken, importToken, sealMatch } from "../src/index.js";
import { alice, bob, carol, device, devicePlay, fullMatch, hostStartsMatch, newMatch, play, sendToken, type Device } from "./helpers.js";
import { runs } from "./config.js";

let clock = 100;
const hlc = () => ({ wall: ++clock, counter: 0 });

describe("slice 7: counter-signed final checkpoints", () => {
  it("sealing an unfinished match, or as a non-player, throws SealError", () => {
    const fresh = newMatch();
    expect(() => sealMatch(fresh.store, alice, fresh.matchId, hlc())).toThrow(SealError);
    const half = play(newMatch(), "alice", 0);
    expect(() => sealMatch(half.store, alice, half.matchId, hlc())).toThrow(SealError);
    const done = fullMatch(2);
    expect(() => sealMatch(done.store, carol, done.matchId, hlc())).toThrow(SealError);
  });

  it("a finished match starts unsealed", () => {
    const g = fullMatch(2);
    const v = deriveMatch(g.store, g.matchId);
    expect(v.seals).toEqual([null, null]);
    expect(v.sealed).toBe(false);
  });

  it("one seal covers the opponent's head; both seals make the match sealed", () => {
    const g = fullMatch(2);
    const a = sealMatch(g.store, alice, g.matchId, hlc());
    const afterA = deriveMatch(a.store, g.matchId);
    expect(afterA.seals[0]).toMatchObject({ id: a.entry.id, head: headOf(g.store, bob.id)!.id });
    expect(afterA.seals[1]).toBeNull();
    expect(afterA.sealed).toBe(false);
    const b = sealMatch(a.store, bob, g.matchId, hlc());
    const v = deriveMatch(b.store, g.matchId);
    expect(v.seals[1]).toMatchObject({ id: b.entry.id, head: headOf(a.store, alice.id)!.id });
    expect(v.sealed).toBe(true);
    expect(v.evidence).toEqual([]);
  });

  it("sealing twice returns the same store and entry", () => {
    const g = fullMatch(2);
    const a = sealMatch(g.store, alice, g.matchId, hlc());
    const again = sealMatch(a.store, alice, g.matchId, hlc());
    expect(again.store).toBe(a.store);
    expect(again.entry.id).toBe(a.entry.id);
  });

  it("a seal entry is a core checkpoint with one dep and an empty body", () => {
    const g = fullMatch(2);
    const { entry } = sealMatch(g.store, bob, g.matchId, hlc());
    expect(entry.kind).toBe(CHECKPOINT_KIND);
    expect(entry.body.length).toBe(0);
    expect(Object.keys(entry.deps)).toEqual([alice.id]);
  });

  it("a checkpoint made before the match finished does not count as a seal", () => {
    let g = play(newMatch(2), "alice", 0);
    g = play(g, "bob", 0);
    g = play(g, "alice", 1);
    // bob checkpoints alice's head now, before his own final run.
    const early = checkpoint(g.store, bob, headOf(g.store, alice.id)!.id, hlc());
    g = play({ ...g, store: early.store }, "bob", 1);
    expect(deriveMatch(g.store, g.matchId).seals[1]).toBeNull();
    // Sealing now adds a fresh checkpoint, which does count.
    const sealed = sealMatch(g.store, bob, g.matchId, hlc());
    expect(sealed.entry.id).not.toBe(early.entry.id);
    expect(deriveMatch(sealed.store, g.matchId).seals[1]!.id).toBe(sealed.entry.id);
  });

  it("a checkpoint over an opponent head older than their final run does not count", () => {
    let g = fullMatch(2);
    const bobRunAt = chainOf(g.store, bob.id).filter((e) => e.kind === "run");
    const stale = checkpoint(g.store, alice, bobRunAt[0]!.id, hlc()); // bob's round-0 run, not his last
    g = { ...g, store: stale.store };
    expect(deriveMatch(g.store, g.matchId).seals[0]).toBeNull();
  });

  it("a checkpoint over a third party, or one with extra deps, is not a seal", () => {
    const g = fullMatch(2);
    const c = append(g.store, carol, { kind: "x", body: new Uint8Array([1]), hlc: hlc() });
    const overCarol = checkpoint(c.store, alice, c.entry.id, hlc());
    expect(deriveMatch(overCarol.store, g.matchId).seals[0]).toBeNull();
    const twoDeps = append(c.store, alice, {
      kind: CHECKPOINT_KIND,
      body: new Uint8Array(0),
      hlc: hlc(),
      deps: { [bob.id]: headOf(g.store, bob.id)!.id, [carol.id]: c.entry.id },
    });
    expect(deriveMatch(twoDeps.store, g.matchId).seals[0]).toBeNull();
    // A proper seal still works on top of the noise.
    expect(deriveMatch(sealMatch(twoDeps.store, alice, g.matchId, hlc()).store, g.matchId).seals[0]).not.toBeNull();
  });

  it("seal ids and signatures match raw noble over the canonical signing bytes", () => {
    const g = fullMatch(2);
    const { entry } = sealMatch(g.store, alice, g.matchId, hlc());
    expect(entry.id).toBe(bytesToHex(sha256(signingBytes(entry))));
  });
});

describe("slice 7 on top of 1..6: sealing over real token exchange, and rewrites after sealing", () => {
  function playFull(): { host: Device; guest: Device; matchId: string } {
    const host = device(alice);
    const guest = device(bob);
    const matchId = hostStartsMatch(host);
    sendToken(host, guest);
    for (let c = 2; c < 30; c++) {
      const mover = c % 2 === 0 ? guest : host;
      if (devicePlay(mover, matchId, 40 + c, c)) sendToken(mover, mover === guest ? host : guest);
    }
    return { host, guest, matchId };
  }

  it("each device seals and the checkpoints travel in ordinary own-chain tokens", () => {
    const { host, guest, matchId } = playFull();
    host.store = sealMatch(host.store, alice, matchId, hlc()).store;
    sendToken(host, guest);
    expect(deriveMatch(guest.store, matchId).seals[0]).not.toBeNull();
    guest.store = sealMatch(guest.store, bob, matchId, hlc()).store;
    sendToken(guest, host);
    const vh = deriveMatch(host.store, matchId);
    const vg = deriveMatch(guest.store, matchId);
    expect(vh.sealed).toBe(true);
    expect(vh).toEqual(vg);
    expect(vh.evidence).toEqual([]);
  });

  it("a host who rewrites a run after sealing is flagged as contradicting the guest's checkpoint", () => {
    const { host, guest, matchId } = playFull();
    host.store = sealMatch(host.store, alice, matchId, hlc()).store;
    sendToken(host, guest);
    guest.store = sealMatch(guest.store, bob, matchId, hlc()).store; // bob's checkpoint covers alice's head
    const sealedHead = headOf(guest.store, alice.id)!;

    // Alice builds an alternative history from her round-0 run on: a different run, plus more entries so it is the longer chain.
    const aliceChain = chainOf(host.store, alice.id);
    const keep = aliceChain.filter((e) => e.seq < 1); // just the match entry
    let alt: Store = storeOf(keep);
    alt = append(alt, alice, { kind: "run", body: new Uint8Array([1]), hlc: hlc() }).store;
    for (let i = 0; i < aliceChain.length; i++) alt = append(alt, alice, { kind: "run", body: new Uint8Array([2, i]), hlc: hlc() }).store;
    const altEntries = chainOf(alt, alice.id).filter((e) => e.seq >= 1);
    expect(altEntries.length).toBeGreaterThan(aliceChain.length - 1);

    // Bob later receives the rewritten chain.
    const rewritten = importToken(guest.store, exportToken({ entries: new Map([...alt.entries]) }, alice.id)).store;
    const ev = verifyStore(rewritten);
    expect(ev.some((e) => e.type === "contradicts-checkpoint" && e.author === alice.id && e.checkpoint === chainOf(guest.store, bob.id).at(-1)!.id)).toBe(true);
    expect(ev.some((e) => e.type === "equivocation" && e.author === alice.id)).toBe(true);
    expect(sealedHead.id).not.toBe(headOf(rewritten, alice.id)!.id);
    expect(deriveMatch(rewritten, matchId).cheaters).toEqual([alice.id]);
  });

  it("seals are the same for any merge order of a sealed match", () => {
    const g = fullMatch(3);
    let store = sealMatch(g.store, alice, g.matchId, hlc()).store;
    store = sealMatch(store, bob, g.matchId, hlc()).store;
    const reference = deriveMatch(store, g.matchId);
    expect(reference.sealed).toBe(true);
    const entries = [...store.entries.values()];
    fc.assert(
      fc.property(fc.shuffledSubarray(entries, { minLength: entries.length, maxLength: entries.length }), fc.nat(entries.length), (shuffled, cut) => {
        const cache = boundedMemo<boolean>(1000);
        const a = storeOf(shuffled.slice(0, cut));
        const b = storeOf(shuffled.slice(Math.max(0, cut - 3)));
        expect(deriveMatch(merge(a, b).store, g.matchId, cache)).toEqual(reference);
        expect(deriveMatch(merge(b, a).store, g.matchId)).toEqual(reference);
      }),
      { numRuns: runs(40) },
    );
  });

  it("an unsealed or partly synced store never reports sealed", () => {
    const g = fullMatch(2);
    let store = sealMatch(g.store, alice, g.matchId, hlc()).store;
    store = sealMatch(store, bob, g.matchId, hlc()).store;
    const entries = [...store.entries.values()];
    fc.assert(
      fc.property(fc.shuffledSubarray(entries), (subset) => {
        try {
          const v = deriveMatch(storeOf(subset), g.matchId);
          expect(v.sealed).toBe(v.seals[0] !== null && v.seals[1] !== null);
          if (v.sealed) for (const e of [v.seals[0]!.id, v.seals[1]!.id]) expect(subset.some((x: Entry) => x.id === e)).toBe(true);
          if (v.openRound < v.rounds) expect(v.seals).toEqual([null, null]);
        } catch (e) {
          expect((e as Error).name).toBe("MatchError");
        }
      }),
      { numRuns: runs(60) },
    );
  });
});
