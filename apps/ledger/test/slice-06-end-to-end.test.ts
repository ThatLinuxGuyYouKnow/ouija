import { describe, it, expect } from "vitest";
import { chainOf } from "@ouija/core";
import { person, room, syncOver } from "./helpers.js";
import { runDemo, claimRows, CLAIM, balanceLines } from "../src/index.js";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("slice 6: demo script, end to end through the real modem", () => {
  it("claim, sync, ack, sync, then two tamper attempts: converges, writes checkpoints, and the reports catch both", async () => {
    const lines: string[] = [];
    const d = await runDemo({ loss: 0.2, seed: 4, log: (l) => lines.push(l) });
    const [s1, s2, s3, s4] = d.runs;
    const dropped = d.runs.reduce((n, r) => n + r.dropped, 0);
    expect(dropped).toBeGreaterThan(0); // sounds really were lost and replayed

    // Sync 1: Bob has the pending claim and counter-signed it; Alice had nothing of Bob's to sign yet.
    expect(s1!.b.added).toBe(1);
    expect(s1!.b.checkpoints).toHaveLength(1);
    expect(s1!.a.checkpoints).toHaveLength(0);
    expect(s1!.ids.alice).toEqual(s1!.ids.bob);

    // Sync 2: converged on claim, ack and two checkpoints; agreed; balances mirror.
    expect(s2!.ids.alice).toEqual(s2!.ids.bob);
    expect(s2!.ids.alice).toHaveLength(4);
    expect(s2!.a.checkpoints).toHaveLength(1);
    expect(s2!.a.findings).toEqual([]);
    expect(s2!.b.findings).toEqual([]);

    // Sync 3: Bob's edited copy is refused and shown in his report; the genuine claim comes back and the log is whole again.
    expect(s3!.b.findings.map((f) => f.kind)).toContain("tampered");
    expect(s3!.bobClaims).toEqual([{ amount: 5000, status: "agreed" }]);
    expect(s3!.ids.bob).toEqual(s2!.ids.bob);

    // Sync 4: Alice's rewrite shows up on both phones as equivocation by Alice.
    for (const rep of [s4!.a, s4!.b]) {
      const eq = rep.findings.filter((f) => f.kind === "equivocation");
      expect(eq.map((f) => f.culprit)).toEqual([d.alice.identity.id]);
    }
    expect(chainOf(d.bob.store, d.alice.identity.id).filter((e) => e.seq === 0 && e.kind === CLAIM)).toHaveLength(2);
    expect(lines.join("\n")).toMatch(/signed two different entries/);
  }, 300000);

  it("measured cost of the typical session: one claim, one ack, two checkpoints", async () => {
    const r = room(0, 5);
    const a = person(1, "Alice");
    const b = person(2, "Bob");
    a.claim(5000, "10 units");
    const s1 = await syncOver(r, a, b);
    b.ack(claimRows(b)[0]!.id);
    const s2 = await syncOver(r, a, b);
    const bytes = [s1, s2].reduce((n, s) => n + s.a.bytesSent + s.b.bytesSent, 0);
    // No dropped sounds: this is the floor. The numbers go in the README.
    expect(a.store.entries.size).toBe(4);
    expect(bytes).toBeLessThan(1000);
    expect(r.stats.dropped).toBe(0);
    expect(r.stats.seconds).toBeGreaterThan(60);
    expect(r.stats.seconds).toBeLessThan(180);
    expect(balanceLines(a).total).toBe("Balance +5000 (agreed claims only)");
    await r.close();
  }, 120000);

  it("property: for several seeds and up to 30% lost sounds, the two phones end up holding the same entries", async () => {
    for (const [loss, seed] of [[0.1, 31], [0.2, 32], [0.3, 33]] as const) {
      const r = room(loss, seed);
      const a = person(1, "Alice");
      const b = person(2, "Bob");
      a.claim(10, "x");
      b.claim(20, "y");
      await syncOver(r, a, b);
      a.ack(claimRows(a).find((c) => c.who !== "You")!.id);
      await syncOver(r, a, b);
      expect([...a.store.entries.keys()].sort()).toEqual([...b.store.entries.keys()].sort());
      expect(claimRows(a).map((c) => c.status)).toEqual(claimRows(b).map((c) => c.status));
      await r.close();
    }
  }, 300000);

  it("the README states what is and is not guaranteed", () => {
    const md = readFileSync(join(root, "README.md"), "utf8");
    for (const must of ["Tamper-evidence", "Attribution", "Equivocation", "counter-signed", "Not guaranteed", "real-world time", "rewriting their own log", "not been tested on real phones"]) {
      expect(md.toLowerCase()).toContain(must.toLowerCase());
    }
  });
});
