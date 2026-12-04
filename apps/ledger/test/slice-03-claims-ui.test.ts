import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { verifyStore } from "@ouija/core";
import { runs } from "./config.js";
import { person, seedOf, ticker } from "./helpers.js";
import { balanceLines, claimRows, Ledger, importToken, offerToken, TokenReader, type KeyValue } from "../src/index.js";

const memory = (): KeyValue => {
  const d = new Map<string, string>();
  return { getItem: (k) => d.get(k) ?? null, setItem: (k, v) => void d.set(k, v) };
};
const pair = () => {
  const a = person(1, "Alice");
  const b = person(2, "Bob");
  const carry = (from: Ledger, to: Ledger) => to.adopt(importToken(to, new TokenReader().add(offerToken(from))!));
  return { a, b, carry };
};

describe("slice 3: claim, ack and dispute screens", () => {
  it("a claim I make is pending and offers me no buttons; the other person sees Acknowledge and Dispute", () => {
    const { a, b, carry } = pair();
    a.claim(5000, "10 units");
    expect(claimRows(a)).toMatchObject([{ who: "You", amount: 5000, note: "10 units", status: "pending", canAck: false, canDispute: false }]);
    carry(a, b);
    expect(claimRows(b)).toMatchObject([{ who: expect.stringContaining("Alice"), status: "pending", canAck: true, canDispute: true }]);
  });

  it("acknowledging turns the claim agreed on both sides and moves the balance, nothing else does", () => {
    const { a, b, carry } = pair();
    a.claim(5000, "10 units");
    a.claim(300, "extra");
    carry(a, b);
    const first = claimRows(b).find((r) => r.note === "10 units")!;
    expect(balanceLines(b).total).toBe("Balance 0 (agreed claims only)");
    b.ack(first.id);
    carry(b, a);
    expect(balanceLines(b).total).toBe("Balance -5000 (agreed claims only)");
    expect(balanceLines(a).total).toBe("Balance +5000 (agreed claims only)");
    expect(claimRows(a).map((r) => r.status).sort()).toEqual(["agreed", "pending"]);
    expect(claimRows(b).find((r) => r.id === first.id)).toMatchObject({ statusLabel: expect.stringMatching(/^Agreed/), canAck: false, canDispute: true });
    expect(balanceLines(a).peers[0]).toMatch(/owes you 5000/);
  });

  it("a dispute keeps the claim on the list, shows the reason, and leaves the balance alone", () => {
    const { a, b, carry } = pair();
    a.claim(700, "crates");
    carry(a, b);
    b.dispute(claimRows(b)[0]!.id, "only 5 arrived");
    carry(b, a);
    const row = claimRows(a)[0]!;
    expect(row).toMatchObject({ status: "disputed", amount: 700, disputes: ["only 5 arrived"] });
    expect(balanceLines(a).total).toBe("Balance 0 (agreed claims only)");
    expect(a.store.entries.size).toBeGreaterThanOrEqual(2);
  });

  it("refuses what is not allowed with a plain message", () => {
    const { a, b, carry } = pair();
    expect(() => a.claim(-5, "x")).toThrow(/whole number/);
    expect(() => a.claim(1.5, "x")).toThrow(/whole number/);
    expect(() => a.claim(1, "x".repeat(81))).toThrow(/longer than 80/);
    a.claim(1, "mine");
    expect(() => a.ack(claimRows(a)[0]!.id)).toThrow(/own claim/);
    expect(() => b.ack("ab".repeat(32))).toThrow(/no such claim/);
    carry(a, b);
  });

  it("property: the list never loses a row, whatever is added; every row keeps its text", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom("claim", "ack", "dispute"), fc.nat(100000), fc.nat(10)), { maxLength: 15 }), (steps) => {
        const { a, b, carry } = pair();
        let seen = new Map<string, string>();
        for (const [t, n, k] of steps) {
          const [me, other] = k % 2 === 0 ? [a, b] : [b, a];
          try {
            if (t === "claim") me.claim(n, `n${n}`);
            else {
              const rows = claimRows(me);
              const r = rows[k % Math.max(1, rows.length)];
              if (r) t === "ack" ? me.ack(r.id) : me.dispute(r.id, "no");
            }
          } catch {
            /* not allowed */
          }
          carry(me, other);
          const now = new Map(claimRows(a).map((r) => [r.id, r.note]));
          for (const [id, note] of seen) expect(now.get(id)).toBe(note);
          seen = now;
        }
        expect(claimRows(a).length).toBe(claimRows(b).length);
        expect(verifyStore(a.store)).toEqual([]);
        expect(a.balance().net + b.balance().net).toBe(0);
      }),
      { numRuns: runs(40) },
    );
  });
});

describe("slice 3 on top of 1..2", () => {
  it("the list and the balance survive closing and reopening the app", () => {
    const kv = memory();
    const l = Ledger.create(() => seedOf(1), "Alice", ticker());
    l.claim(250, "eggs");
    l.claim(10, "milk");
    l.save(kv);
    const back = Ledger.load(kv, ticker())!;
    expect(claimRows(back)).toEqual(claimRows(l));
    expect(balanceLines(back)).toEqual(balanceLines(l));
    back.claim(5, "bread");
    expect(claimRows(back)).toHaveLength(3);
  });
});
