import { describe, it, expect } from "vitest";
import fc from "fast-check";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex as rawHex, hexToBytes as rawBytes } from "@noble/hashes/utils";
import { emptyStore, merge, storeOf, verifyStore, encode, checkpoint, type Store } from "@ouija/core";
import { runs } from "./config.js";
import { alice, bob, carol, mergeAll, play, ticker, type Op } from "./helpers.js";
import { addAck, addClaim, addDispute, balance, deriveClaims, nextHlc, readClaim, readResponse, claimBody, ackBody, disputeBody } from "../src/index.js";

const opts = { numRuns: runs(200) };
const arbOp: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ who: fc.nat(2), type: fc.constant("claim" as const), amount: fc.nat(100000), note: fc.string({ maxLength: 20 }), to: fc.boolean() }),
  fc.record({ who: fc.nat(2), type: fc.constantFrom("ack" as const, "dispute" as const), pick: fc.nat(20) }),
  fc.record({ who: fc.nat(2), type: fc.constant("checkpoint" as const) }),
);
const arbOps = fc.array(arbOp, { maxLength: 25 });
const view = (s: Store) => JSON.stringify(deriveClaims(s));

describe("slice 1: entry kinds and derived state", () => {
  it("a claim is pending until the other person acks it, then agreed", () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 5000, note: "10 units", to: null }, now());
    expect(deriveClaims(c.store).map((x) => x.status)).toEqual(["pending"]);
    const a = addAck(c.store, bob, c.entry.id, now());
    const [v] = deriveClaims(a.store);
    expect(v).toMatchObject({ status: "agreed", amount: 5000, note: "10 units", author: alice.id, counterparty: bob.id, ackedBy: [bob.id] });
  });

  it("a dispute marks the claim disputed, and both entries stay", () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 700, note: "x", to: null }, now());
    const d = addDispute(c.store, bob, c.entry.id, "only 5 arrived", now());
    expect(deriveClaims(d.store)[0]).toMatchObject({ status: "disputed", disputedBy: [{ author: bob.id, reason: "only 5 arrived" }] });
    expect(d.store.entries.size).toBe(2);
    expect(d.store.entries.get(c.entry.id)).toBe(c.entry);
  });

  it("a responder can change their mind: their latest answer counts, earlier ones stay", () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 1, note: "", to: null }, now());
    const d = addDispute(c.store, bob, c.entry.id, "wrong", now());
    const a = addAck(d.store, bob, c.entry.id, now());
    expect(deriveClaims(a.store)[0]!.status).toBe("agreed");
    expect(a.store.entries.size).toBe(3);
  });

  it("answers that do not count: your own, from a key other than `to`, for an unknown claim", () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 9, note: "", to: bob.id }, now());
    expect(() => addAck(c.store, alice, c.entry.id, now())).toThrow(/own claim/);
    const byCarol = addAck(c.store, carol, c.entry.id, now());
    expect(deriveClaims(byCarol.store)[0]!.status).toBe("pending");
    expect(() => addAck(c.store, bob, "00".repeat(32), now())).toThrow(/no such claim/);
    const byBob = addAck(byCarol.store, bob, c.entry.id, now());
    expect(deriveClaims(byBob.store)[0]).toMatchObject({ status: "agreed", ackedBy: [bob.id] });
  });

  it("the balance counts agreed claims only", () => {
    const now = ticker();
    let s = emptyStore();
    const c1 = addClaim(s, alice, { amount: 100, note: "agreed", to: null }, now());
    const c2 = addClaim(c1.store, alice, { amount: 40, note: "pending", to: null }, now());
    const c3 = addClaim(c2.store, alice, { amount: 7, note: "disputed", to: null }, now());
    const c4 = addClaim(c3.store, bob, { amount: 30, note: "bob's, agreed", to: null }, now());
    s = addAck(c4.store, bob, c1.entry.id, now()).store;
    s = addDispute(s, bob, c3.entry.id, "no", now()).store;
    s = addAck(s, alice, c4.entry.id, now()).store;
    const claims = deriveClaims(s);
    expect(balance(claims, alice.id)).toEqual({ owedToMe: 100, iOwe: 30, net: 70, byPeer: { [bob.id]: 70 } });
    expect(balance(claims, bob.id)).toEqual({ owedToMe: 30, iOwe: 100, net: -70, byPeer: { [alice.id]: -70 } });
    expect(balance(claims, carol.id).net).toBe(0);
  });

  it("bodies reject what is not a claim, an ack or a dispute", () => {
    expect(readClaim(claimBody({ amount: 5, note: "n", to: bob.id }))).toEqual({ amount: 5, note: "n", to: bob.id });
    expect(readClaim(encode({ a: 5, n: 7 }))).toBeNull();
    expect(readClaim(encode({ a: 5, n: "x", t: new Uint8Array(3) }))).toBeNull();
    expect(readResponse("ack", ackBody("ab".repeat(32)))).toEqual({ claim: "ab".repeat(32), reason: "" });
    expect(readResponse("dispute", disputeBody("ab".repeat(32), "why"))?.reason).toBe("why");
    expect(readResponse("ack", disputeBody("ab".repeat(32), "why"))).toBeNull();
    expect(() => claimBody({ amount: 1.5, note: "", to: null })).toThrow();
    expect(() => claimBody({ amount: -1, note: "", to: null })).toThrow();
  });

  it("the clock moves forward for one author even when the wall clock goes back", () => {
    const a = addClaim(emptyStore(), alice, { amount: 1, note: "", to: null }, 5000);
    expect(nextHlc(a.store, alice, 10)).toEqual({ wall: 5000, counter: 1 });
    expect(nextHlc(a.store, alice, 6000)).toEqual({ wall: 6000, counter: 0 });
  });

  it("property: readClaim and readResponse never throw on arbitrary bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 120 }), (b) => {
        readClaim(b);
        readResponse("ack", b);
        readResponse("dispute", b);
      }),
      opts,
    );
  });

  it("property: the balance counts agreed claims only (dropping every non-agreed claim changes nothing)", () => {
    fc.assert(
      fc.property(arbOps, fc.nat(2), (ops, who) => {
        const { store } = play(ops);
        const claims = deriveClaims(store);
        const me = [alice, bob, carol][who]!.id;
        const agreedOnly = claims.filter((c) => c.status === "agreed");
        expect(balance(claims, me)).toEqual(balance(agreedOnly, me));
        const sum = agreedOnly.filter((c) => c.author === me).reduce((n, c) => n + c.amount, 0);
        expect(balance(claims, me).owedToMe).toBe(sum);
      }),
      opts,
    );
  });

  it("property: with two people the balances mirror each other (net of one is minus the other)", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const { store } = play(ops, [alice, bob]);
        const claims = deriveClaims(store);
        expect(balance(claims, alice.id).net + balance(claims, bob.id).net).toBe(0);
      }),
      opts,
    );
  });

  it("property: derived state does not depend on the order entries arrive or merge", () => {
    fc.assert(
      fc.property(arbOps, fc.integer(), (ops, k) => {
        const { store, entries } = play(ops);
        const shuffled = [...entries].sort((a, b) => ((a.id.charCodeAt(k & 7) ^ k) % 7) - ((b.id.charCodeAt(k & 7) ^ k) % 7));
        expect(view(storeOf(shuffled))).toBe(view(store));
        const half = Math.floor(entries.length / 2);
        const l = storeOf(entries.slice(0, half));
        const r = storeOf(entries.slice(half));
        expect(view(merge(l, r).store)).toBe(view(merge(r, l).store));
        expect(view(merge(l, r).store)).toBe(view(store));
      }),
      opts,
    );
  });

  it("property: nothing is ever deleted (every earlier claim is still listed, with its text, after any further entry)", () => {
    fc.assert(
      fc.property(arbOps, arbOps, (first, second) => {
        const a = play(first);
        const before = deriveClaims(a.store);
        const more = play([...first, ...second]);
        const after = new Map(deriveClaims(more.store).map((c) => [c.id, c]));
        for (const c of before) {
          expect(after.get(c.id)).toBeDefined();
          expect(after.get(c.id)!.note).toBe(c.note);
          expect(after.get(c.id)!.amount).toBe(c.amount);
        }
        for (const id of a.store.entries.keys()) expect(more.store.entries.has(id)).toBe(true);
      }),
      opts,
    );
  });

  it("property: checkpoints change neither the claims nor the balance", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const { store } = play(ops);
        const head = [...store.entries.values()].filter((e) => e.author === bob.id).pop();
        fc.pre(head !== undefined);
        const withCp = checkpoint(store, alice, head!.id, { wall: 9_999_999, counter: 0 }).store;
        expect(view(withCp)).toBe(view(store));
      }),
      opts,
    );
  });

  it("property: a claim is agreed only if someone other than its author, and the named counterparty if any, answered with an ack", () => {
    fc.assert(
      fc.property(arbOps, (ops) => {
        const { store } = play(ops);
        for (const c of deriveClaims(store)) {
          if (c.status !== "agreed") continue;
          expect(c.ackedBy.length).toBeGreaterThan(0);
          for (const k of c.ackedBy) {
            expect(k).not.toBe(c.author);
            const acks = [...store.entries.values()].filter((e) => e.kind === "ack" && e.author === k);
            expect(acks.some((e) => readResponse("ack", e.body)?.claim === c.id)).toBe(true);
          }
        }
      }),
      opts,
    );
  });
});

describe("slice 1 on top of the core", () => {
  it("every entry the ledger writes has the id and signature an independent noble check expects", async () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 5000, note: "10 units", to: bob.id }, now());
    const a = addAck(c.store, bob, c.entry.id, now());
    for (const e of a.store.entries.values()) {
      const unsigned = encode({ author: e.author, seq: e.seq, prev: e.prev, deps: e.deps, kind: e.kind, body: e.body, hlc: { wall: e.hlc.wall, counter: e.hlc.counter } });
      expect(rawHex(sha256(unsigned))).toBe(e.id);
      expect(await ed.verifyAsync(rawBytes(e.sig), rawBytes(e.id), rawBytes(e.author))).toBe(true);
    }
    expect(verifyStore(a.store)).toEqual([]);
  });

  it("two phones that wrote separately merge to the same agreed state either way round", () => {
    const now = ticker();
    const onA = addClaim(emptyStore(), alice, { amount: 250, note: "eggs", to: null }, now());
    const onB = mergeAll(onA.store);
    const acked = addAck(onB, bob, onA.entry.id, now());
    const m1 = mergeAll(onA.store, acked.store);
    const m2 = mergeAll(acked.store, onA.store);
    expect(view(m1)).toBe(view(m2));
    expect(deriveClaims(m1)[0]!.status).toBe("agreed");
    expect(verifyStore(m1)).toEqual([]);
  });

  it("an edited claim body is not accepted by merge, so it cannot change a balance", () => {
    const now = ticker();
    const c = addClaim(emptyStore(), alice, { amount: 100, note: "", to: null }, now());
    const forged = { ...c.entry, body: claimBody({ amount: 1_000_000, note: "", to: null }) };
    const r = merge(emptyStore(), { entries: new Map([[forged.id, forged]]) });
    expect(r.store.entries.size).toBe(0);
    expect(r.rejected.length).toBeGreaterThan(0);
  });
});
