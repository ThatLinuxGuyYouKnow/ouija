import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { emptyStore, verifyStore, headOf, chainOf, merge, append, storeOf, type Store, type Evidence } from "@ouija/core";
import { runs } from "./config.js";
import { alice, bob, person, play, room, syncOver, ticker, type Op } from "./helpers.js";
import { addAck, addClaim, classify, describe as say, deriveClaims, findings, importToken, offerToken, sealPeer, TokenReader, claimBody, CLAIM, encodeEntries, encodeHello, soundSync } from "../src/index.js";

const label = (k: string) => (k === alice.id ? "Alice" : k === bob.id ? "Bob" : k.slice(0, 6));
const arbOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ who: fc.nat(1), type: fc.constant("claim" as const), amount: fc.nat(1000), note: fc.string({ maxLength: 10 }), to: fc.boolean() }),
  fc.record({ who: fc.nat(1), type: fc.constantFrom("ack" as const, "dispute" as const), pick: fc.nat(20) }),
);

describe("slice 5: report and counter-signed checkpoints", () => {
  it("a checkpoint attests the newest real entry of the other side, once", () => {
    const now = ticker();
    const c1 = addClaim(emptyStore(), alice, { amount: 1, note: "a", to: null }, now());
    const c2 = addClaim(c1.store, alice, { amount: 2, note: "b", to: null }, now());
    const s = sealPeer(c2.store, bob, alice.id, now());
    expect(s.entry).toMatchObject({ kind: "checkpoint", author: bob.id, deps: { [alice.id]: c2.entry.id } });
    expect(sealPeer(s.store, bob, alice.id, now()).entry).toBeNull();
    expect(sealPeer(emptyStore(), bob, alice.id, now()).entry).toBeNull();
    const c3 = addClaim(s.store, alice, { amount: 3, note: "c", to: null }, now());
    expect(sealPeer(c3.store, bob, alice.id, now()).entry!.deps[alice.id]).toBe(c3.entry.id);
  });

  it("another person's checkpoints are not attested in turn, so syncing again adds nothing", () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 1, note: "a", to: null }, now());
    const bobSeals = sealPeer(c.store, bob, alice.id, now());
    expect(sealPeer(bobSeals.store, alice, bob.id, now()).entry).toBeNull();
  });

  it("two signed entries at one position are reported as equivocation naming the author", () => {
    const now = ticker();
    const x = addClaim(emptyStore(), alice, { amount: 100, note: "", to: null }, now());
    const y = addClaim(emptyStore(), alice, { amount: 900, note: "", to: null }, now());
    const both = merge(x.store, y.store).store;
    const f = findings(both, []);
    expect(f.map((x) => x.kind)).toContain("equivocation");
    const eq = f.find((x) => x.kind === "equivocation")!;
    expect(eq.culprit).toBe(alice.id);
    expect(say(eq, label)).toMatch(/Alice signed two different entries at position 0/);
  });

  it("history rewritten after a counter-signature is reported", () => {
    const now = ticker();
    const c1 = addClaim(emptyStore(), alice, { amount: 100, note: "", to: null }, now());
    const sealed = sealPeer(c1.store, bob, alice.id, now()).store;
    // Alice's log without c1, replaced by a different history of the same length.
    const alt0 = addClaim(emptyStore(), alice, { amount: 1, note: "alt", to: null }, now());
    const alt1 = addClaim(alt0.store, alice, { amount: 2, note: "alt2", to: null }, now());
    const view = merge(sealed, alt1.store).store;
    const kinds = findings(view, []).map((f) => f.kind);
    expect(kinds).toContain("equivocation");
    expect(kinds).toContain("rewrote-history");
  });

  it("every kind of evidence gets one plain sentence and a class", () => {
    const evs: Evidence[] = [
      { type: "bad-signature", id: "ab".repeat(32) },
      { type: "bad-id", id: "ab".repeat(32) },
      { type: "broken-link", id: "ab".repeat(32) },
      { type: "equivocation", author: alice.id, seq: 3, ids: ["a".repeat(64), "b".repeat(64)] },
      { type: "contradicts-checkpoint", author: bob.id, checkpoint: "c".repeat(64), head: "d".repeat(64) },
    ];
    expect(evs.map((e) => classify(e).kind)).toEqual(["tampered", "tampered", "missing-link", "equivocation", "rewrote-history"]);
    for (const e of evs) expect(say(classify(e), label).length).toBeGreaterThan(20);
  });

  it("property: an honest history of two people never produces a finding", () => {
    fc.assert(
      fc.property(fc.array(arbOp, { maxLength: 25 }), (ops) => {
        const { store } = play(ops, [alice, bob]);
        expect(findings(store, [])).toEqual([]);
        const sealedA = sealPeer(store, alice, bob.id, 1e9).store;
        const sealedB = sealPeer(sealedA, bob, alice.id, 1e9).store;
        expect(findings(sealedB, [])).toEqual([]);
        expect(verifyStore(sealedB)).toEqual([]);
      }),
      { numRuns: runs(100) },
    );
  });
});

describe("slice 5 on top of 1..4: sync, report, checkpoints", () => {
  it("over sound with dropped sounds: both sides converge, write counter-signed checkpoints, and report a clean sync", async () => {
    const r = room(0.2, 7);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(5000, "10 units");
    const first = await syncOver(r, a, b);
    // Bob had nothing for Alice to sign yet; Bob signs Alice's claim.
    expect(first.a.checkpoints).toHaveLength(0);
    expect(first.b.checkpoints).toHaveLength(1);
    expect(first.a.counterSigned).toHaveLength(1);
    expect(first.b.added).toBe(1);
    const claim = deriveClaims(a.store)[0]!;
    b.ack(claim.id);
    const second = await syncOver(r, a, b);
    expect(second.a.checkpoints).toHaveLength(1);
    expect(second.b.checkpoints).toHaveLength(0); // Bob already signed Alice's newest real entry
    expect(second.a.findings).toEqual([]);
    expect(second.b.findings).toEqual([]);
    expect([...a.store.entries.keys()].sort()).toEqual([...b.store.entries.keys()].sort());
    expect(a.store.entries.size).toBe(4); // claim, ack, two checkpoints
    expect(deriveClaims(a.store)[0]!.status).toBe("agreed");
    expect(a.balance().net).toBe(5000);
    expect(b.balance().net).toBe(-5000);
    // Each checkpoint names the other's real head and verifies.
    const cps = [...a.store.entries.values()].filter((e) => e.kind === "checkpoint");
    expect(cps.map((e) => e.author).sort()).toEqual([a.identity.id, b.identity.id].sort());
    const ackEntry = headOf(a.store, b.identity.id)!;
    expect(chainOf(a.store, b.identity.id).some((e) => e.kind === "ack")).toBe(true);
    expect(cps.find((e) => e.author === a.identity.id)!.deps[b.identity.id]).toBe(chainOf(a.store, b.identity.id).find((e) => e.kind === "ack")!.id);
    expect(ackEntry).toBeDefined();
    expect(verifyStore(a.store)).toEqual([]);
    expect(r.stats.dropped).toBeGreaterThan(0);
    await r.close();
  }, 120000);

  it("an entry edited in your own stored log is refused at the next sync and reported to you; the other side never sees it", async () => {
    const r = room(0.1, 9);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(100, "honest");
    a.claim(200, "to be altered");
    const second = chainOf(a.store, a.identity.id)[1]!;
    const entries = new Map(a.store.entries);
    entries.set(second.id, { ...second, body: claimBody({ amount: 2_000_000, note: "to be altered", to: null }) });
    a.store = { entries };
    expect(verifyStore(a.store).map((e) => e.type)).toContain("bad-id");
    const rep = await syncOver(r, a, b);
    expect(rep.a.findings.map((f) => f.kind)).toContain("tampered");
    expect(rep.b.findings).toEqual([]);
    expect(b.claims().map((c) => c.amount)).toEqual([100]);
    expect(rep.b.checkpoints).toHaveLength(1);
    await r.close();
  }, 120000);

  it("a modified app that sends an altered entry over sound is caught in the receiver's report, and the honest entry still gets counter-signed", async () => {
    const r = room(0.15, 13);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(100, "honest");
    a.claim(200, "to be altered");
    const [, second] = chainOf(a.store, a.identity.id);
    const lie = { ...second!, body: claimBody({ amount: 2_000_000, note: "to be altered", to: null }) };
    const honest = chainOf(a.store, a.identity.id)[0]!;
    r.a.reset();
    r.b.reset();
    const mallory = (async () => {
      await r.a.send(1, encodeHello({ me: a.identity.id, name: "Alice", summary: [] }));
      await r.a.receive(2);
      await r.a.send(3, encodeEntries([honest, lie]));
      await r.a.send(4, encodeEntries([]));
      await r.a.receive(5);
    })();
    const [, rep] = await Promise.all([mallory, soundSync("responder", r.b, b)]);
    expect(rep.report.findings.map((f) => f.kind)).toContain("tampered");
    expect(rep.report.findings.some((f) => say(f, label).includes("altered or forged"))).toBe(true);
    expect(rep.store.entries.has(second!.id)).toBe(false);
    expect([...rep.store.entries.values()].some((e) => e.author === a.identity.id && e.kind === CLAIM && e.seq === 1)).toBe(false);
    expect(rep.report.checkpoints).toHaveLength(1);
    expect([...rep.store.entries.values()].find((e) => e.kind === "checkpoint")!.deps[a.identity.id]).toBe(honest.id);
    await r.close();
  }, 120000);

  it("a token exchange gives the same result as sound: same entries, same checkpoints", () => {
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(5000, "10 units");
    const read = (t: string) => new TokenReader().add(t)!;
    const atB = importToken(b, read(offerToken(a)));
    b.adopt(atB);
    b.ack(b.claims()[0]!.id);
    const atA = importToken(a, read(offerToken(b)));
    a.adopt(atA);
    const backAtB = importToken(b, read(offerToken(a)));
    b.adopt(backAtB);
    expect([...a.store.entries.keys()].sort()).toEqual([...b.store.entries.keys()].sort());
    expect(a.store.entries.size).toBe(4);
    expect(a.claims()[0]!.status).toBe("agreed");
    expect(atA.report.findings).toEqual([]);
    expect(atB.report.checkpoints).toHaveLength(1);
  });
});
